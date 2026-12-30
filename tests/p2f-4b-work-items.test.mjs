import test from 'node:test';
import assert from 'node:assert/strict';
import { constants as sql, DatabaseSync } from 'node:sqlite';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createSalesReadTools } from '../sales-inbox/modules/read-tools/index.mjs';
import { execute } from '../sales-inbox/modules/read-tools/tools/work-items.mjs';
import { project } from '../sales-inbox/modules/read-tools/projections/work-items.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { ensureAccountHealthSchema } from '../sales-inbox/modules/evidence-guard/account-health.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { planInputs } from '../sales-inbox/modules/mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../sales-inbox/modules/mobile-api/followup-plan-logic.mjs';

const path = '/sales/m-api/read-tools/sales.workItems.v1';
const tenant = 'tenant', day = '2026-12-09', today = '2026-12-10';
const secret = 'F5_SECRET_13912345678';
const stamp = '2026-12-10T01:00:00Z';
const profile = { timezone:'Asia/Shanghai', daily:{ cutoff:'22:00' } };
const clean = value => assert.doesNotMatch(JSON.stringify(value), /F5_SECRET|13912345678|https:|customerId|customerName|ownerId|unassignedCustomers/);

async function setup(t) {
  const env = { DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOL_WORK_ITEMS:'1',
    DSH_SALES_READ_TOOL_TEAM_SCOPE:'1' };
  let calls = 0;
  function offline() { calls++; throw Error(secret); }
  t.mock.method(globalThis,'fetch',offline);
  const f = fixture(t, { env, screenshotFetch:offline, transcribe:offline });
  const { now, office, accounts, core, seller, boss, manager, storage, corp } = f;
  office.employeeRoles[boss.id].sales = 'admin';
  env.DSH_SALES_READ_TOOLS_EMPLOYEES = [manager.id,boss.id].join(',');
  f.write(db => {
    db.prepare('UPDATE people_access SET teams=? WHERE person_id IN (?,?)')
      .run('["east"]', seller.id, manager.id);
  });
  await f.http('pending-calls'); // initialize the real lazy evidence schemas before the probe
  const logs = [];
  const deps = { storage, accounts, now, sourceEnv:env, mobileAuth:core.mobileAuth,
    readTeamSession:core.office.readTeamSession, companyIdentity:() => ({tenantKey:tenant}),
    explicitBoss:id => id === boss.id, readProfile:() => profile, configuredCorps:() => [corp],
    customerAccess:createCustomerAccess({ storage, configuredCorps:() => [corp] }),
    logger:{ info:event => logs.push(event), error:event => logs.push(event) } };
  deps.cohortOptions = at => ({ storage, accounts, profile, at, sourceEnv:env, tenantKey:tenant,
    configuredCorps:[corp], customerAccess:deps.customerAccess, checkpoint:deps.checkpoint });
  const route = new Map(createSalesReadTools(deps).routes).get(path);
  const tickets = new Map();
  async function query(args = {}, who = boss, status = 200, handler = route) {
    if (!tickets.has(who)) {
      const cookie = accounts.loginCompanyFeishu({ appId:'app', tenantKey:tenant,
        userId:who.name, name:who.name, openId:'ou_' + who.name }, {tenantKey:tenant})
        .headers.get('set-cookie').split(';')[0];
      const session = accounts.readTeamSession(cookie, 'app', tenant);
      const {token} = core.mobileLogin.issuePcSession(session, cookie.split('=')[1]);
      tickets.set(who, { cookie, authorization:'Bearer ' + token });
    }
    const response = await handler(new Request('https://offline.invalid' + path, {
      method:'POST', body:JSON.stringify(args), headers:{ ...tickets.get(who), 'content-type':'application/json' },
    }));
    const body = await response.json();
    clean(body);
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    if (status === 200) {
      assert.equal(body.semantics.modelCalls, 0);
      if (args.groupBy !== 'sales') assert.ok(!Object.hasOwn(body.data, 'bySales'));
    }
    return body;
  }
  function scoped(categories, canReviewOwner = () => true, connection) {
    const context = { tenantKey:tenant, profile, businessDate:day, asOf:new Date(now()).toISOString(),
      actor:actorContext(manager.id, ['sales_manager'], () => {}, { tenantId:tenant }),
      personId:manager.id, scopeLevel:'TEAM', allowedPersonIds:new Set([seller.id, manager.id]), canReviewOwner };
    const args = { categories, groupBy:'sales' };
    const run = db => storage.runOn(db, () => {
      const raw = execute({db, context, args, deps});
      clean(raw);
      return project(raw, context, args);
    });
    return connection ? run(connection) : storage.read(run);
  }
  t.after(() => {
    clean(logs);
    assert.ok(logs.every(log => log.modelCalls === 0));
    assert.equal(calls, 0);
  });
  return { ...f, env, deps, query, scoped };
}

function message(db, corp, customer, content) {
  db.prepare(`INSERT INTO evidence_messages(id, tenant_key, corp_id, customer_id, direction,
    content, source, occurred_at, observed_at, time_estimated)
    VALUES (?, ?, ?, ?, 'incoming', ?, 'screenshot_vlm', ?, ?, 0)`)
    .run('msg-' + customer, tenant, corp, customer, content, stamp, stamp);
}

function screenshots(f) {
  const { seller, manager, corp, now, directory } = f;
  directory.bind(seller.id, { corpId:corp, userId:'second', name:'副号' });
  directory.bind(seller.id, { corpId:corp, userId:'old', name:'已解绑' });
  directory.bind(seller.id, { corpId:corp, userId:'pending', name:'待验证' });
  f.write(db => {
    const binding = user => String(db.prepare('SELECT id FROM employee_wecom_accounts WHERE user_id=?').get(user).id);
    const first = binding('seller'), second = binding('second');
    const insert = db.prepare(`INSERT INTO pending_screenshot_batches(batch_id,tenant_key,corp_id,customer_id,
      person_id,binding_id,created_at,expires_at,mismatch_reason,payload_json,media_refs_json,upload_json,
      confirmed_at,discarding_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    function pending(id, { who=seller, key=first, customer='mine', org=corp, workspace=tenant,
      expires=now()+3000, risk={}, reason='', confirmed=null, discarding=null } = {}) {
      insert.run(id,workspace,org,customer,who.id,key,now(),expires,reason,secret,secret,JSON.stringify(risk),confirmed,discarding);
    }
    pending('normal');
    pending('high', {key:second, risk:{risk:{highRisk:true}}});
    pending('compat', {reason:'title_mismatch'});
    pending('legacy', {risk:{highRisk:true}});
    pending('expired', {expires:now()});
    pending('confirmed', {confirmed:now()});
    pending('discarded', {discarding:now()});
    pending('old', {key:binding('old')});
    pending('pending', {key:binding('pending')});
    pending('otherBinding', {key:binding('supervisor')});
    pending('otherSubmitter', {key:binding('supervisor'), who:manager});
    pending('otherTenant', {workspace:'other'});
    pending('otherCorp', {org:'other'});
    pending('transferred', {customer:'transferred'});
    pending('closed', {customer:'closed'});
    pending('outside', {who:f.admin, key:binding('admin'), customer:'outside'});
    for (const [id,state,key] of [['q','queued',first],['r','running',second],
      ['f','failed',first],['unbound','queued',binding('old')],['cross','running',binding('admin')]]) {
      db.prepare(`INSERT INTO screenshot_jobs(batch_id,tenant_key,corp_id,customer_id,person_id,binding_id,
        created_at,available_at,state,image_count,input_json,expires_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,NULL)`)
        .run(id,tenant,corp,'mine',seller.id,key,now(),now(),state,secret);
    }
    db.exec("UPDATE employee_wecom_accounts SET binding_status='pending-verify' WHERE user_id='pending'");
  });
  directory.unbindWecom(seller.id, 'old', corp);
}

function speakerMedia(f) {
  const { corp } = f;
  f.write(db => {
    function review(customer, id, primary, version = 1) {
      db.prepare('INSERT INTO speaker_reviews VALUES (?,?,?,?,?,?,?,?)').run(tenant,corp,customer,id,version,
        secret,stamp,JSON.stringify({lines:[{primary,text:secret}]}));
    }
    function version(id, n, editor, speakers=['1','1','2','3']) {
      db.prepare('INSERT INTO audio_transcript_versions VALUES (?,?,?)').run(id,n,JSON.stringify({
        editor,segments:speakers.map(speakerId => ({speakerId,text:secret})),
      }));
    }
    function audio(customer, id, extra={}, speakers) {
      db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run(id,customer,tenant,id,stamp,
        JSON.stringify({id,customerId:customer,corpId:corp,state:'ready',uploadedAt:stamp,note:secret,...extra}));
      version(id,1,'system',speakers);
    }
    function md(customer, id) {
      db.prepare('INSERT INTO transcript_materials VALUES (?,?,?,?,?,?,?,?,?)')
        .run(tenant,corp,customer,id,id,secret,stamp,stamp,secret);
      review(customer,id,false);
    }
    audio('mine','old');
    audio('mine','latest',{uploadedAt:'2026-12-10T01:30:00Z'});
    audio('other','wrongCorp',{corpId:'other'});
    audio('other','revoked',{revokedAt:stamp});
    audio('other','processing',{state:'queued'});
    audio('other','two',{},['1','2','2','',null]);
    audio('other','edited');
    version('edited',2,'human');
    audio('other','done');
    review('other','done',false);
    audio('legacy','noCorp',{corpId:undefined});
    review('legacy','noCorp',true);
    version('noCorp',2,'system');
    md('mine','missing');
    md('mine','primary');
    review('mine','primary',true,2);
    for (const customer of ['restricted','closed','outside','foreign']) {
      audio(customer,'audio-'+customer);
      md(customer,'md-'+customer);
    }
    message(db,corp,'mine','语音通话 ' + secret);
  });
}

test('F5 材料 · 多绑定与解绑、空过期时间、多人按户和 MD 最新核对，零正文列、零私表、零写入', async t => {
  const f = await setup(t);
  f.customer('mine', f.seller, {name:secret,phone:secret});
  f.customer('foreign', f.seller, {tenantKey:'foreign'});
  f.customer('restricted', f.seller, {grade:'D'});
  f.customer('closed', f.seller, {queueOverride:'closed'});
  f.customer('outside', f.admin);
  f.customer('transferred', f.manager);
  f.customer('other');
  f.customer('legacy');
  screenshots(f);
  speakerMedia(f);
  const forbidden = new Set(['sales_private_reviews','sales_private_review_sources','sales_private_review_tactics',
    'sales_case_cards','sales_case_sources','sales_case_audit','sales_tactic_atoms']);
  const blocked = [], reads = new Set(), statements = [];
  const db = new DatabaseSync(f.storage.filename, { readOnly:true });
  try {
    db.exec('PRAGMA query_only=ON');
    const prepare = db.prepare.bind(db);
    db.prepare = statement => { statements.push(statement); return prepare(statement); };
    db.setAuthorizer((action, table, column) => {
      if (action === sql.SQLITE_READ) {
        reads.add(table);
        if (!forbidden.has(table) && !['evidence_messages.content','transcript_materials.raw',
          'pending_screenshot_batches.payload_json','pending_screenshot_batches.media_refs_json',
          'screenshot_jobs.input_json'].includes(table+'.'+column)) return sql.SQLITE_OK;
      }
      if ([sql.SQLITE_SELECT,sql.SQLITE_TRANSACTION,sql.SQLITE_FUNCTION,sql.SQLITE_RECURSIVE].includes(action))
        return sql.SQLITE_OK;
      blocked.push([action,table,column]);
      return sql.SQLITE_DENY;
    });
    db.exec('BEGIN');
    const result = f.scoped(['materialPending'], undefined, db);
    db.exec('ROLLBACK');
    const expected = {pendingScreenshots:4, highRiskScreenshots:3, recognizingScreenshots:2,
      multiSpeakerAudioReviews:2, mdPrimarySpeakerReviews:1, pendingCallSlots:null, gradeBlockingLongAudioReviews:null};
    assert.deepEqual(result.data.materialPending, expected);
    assert.deepEqual(result.data.bySales.find(r => r.personId === f.seller.id).materialPending, expected);
    assert.deepEqual(result.coverage, {materials:'ok',callSlots:'unavailable',gradeBlockingLongAudio:'unavailable'});
    assert.equal(result.status,'partial');
    assert.equal(db.prepare('SELECT total_changes() n').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_view_audit').get().n,0);
    assert.deepEqual(blocked,[]);
    for (const table of ['screenshot_jobs','pending_screenshot_batches','speaker_reviews','audio_transcript_versions'])
      assert.ok(reads.has(table));
    for (const statement of statements) {
      assert.doesNotMatch(statement, /\.text\b|->>?\s*'text'|select\s+(?:\w+\.)?\*|select\s+\w+\.body\b/i);
      if (statement.includes('audio_transcript_versions') || statement.includes('speaker_reviews')) {
        const paths = [...statement.matchAll(/'\$(?:\.[\w]+)+'/g)].map(match => match[0]);
        assert.ok(paths.every(path => !/segments\.|lines\.|transcript\b/.test(path)));
        assert.doesNotMatch(statement, /(?:select|,)\s*[svrlp]\.body\s*(?:,|from|as)\b/i);
      }
    }
    clean(result);
  } finally { db.close(); }
  const response = await f.query({categories:['materialPending'],groupBy:'sales'}, f.manager, 200, f.core.routes.get(path));
  assert.equal(response.data.materialPending.recognizingScreenshots,2);
  assert.equal(response.data.bySales.length,2);
  f.directory.unbindWecom(f.seller.id,'second',f.corp);
  const after = await f.query({categories:['materialPending']},f.manager);
  assert.equal(after.data.materialPending.recognizingScreenshots,1);
  assert.equal(after.data.materialPending.pendingScreenshots,3);
});

test('F5 正式计划 · 投影撤证冻结，过滤建议和旧计划，retry 按日、同户逾期优先，上海自然日', async t => {
  const f = await setup(t);
  const {storage, seller, corp} = f;
  f.advance(Date.parse('2026-12-10T15:15:00Z') - f.now()); // 上海 23:15，已过业务切点
  function plans(id, items, owner = seller, extra={}) {
    f.customer(id,owner,extra);
    storage.transaction(() => storage.doc('a-followup-plans-v1').set(JSON.stringify([tenant,corp,id]),
      items.map((item,i) => ({ id:id+'-'+i, kind:'call', day:today, origin:'manual',
        title:secret, version:1, state:'open', ...item }))));
  }
  plans('both',[{}, {day:day}, {day:day}]);
  plans('clock',[{start:'23:00'}]);
  plans('retry',[{state:'retry',day}]);
  plans('todayRetry',[{state:'retry'}]);
  plans('today',[{},{}]);
  plans('future',[{day:'2026-12-11'}]);
  plans('lostSource',[{origin:'evidence',sourceId:'revoked'}]);
  plans('finished',[{state:'hold'},{state:'cancel'},{state:'done'}]);
  plans('suggestion',[{state:'done'}],seller,{nextAt:day,nextStep:secret});
  plans('blocked',[{}],seller,{grade:'D'});
  plans('closed',[{}],seller,{stage:'已结束'});
  plans('outside',[{}],f.admin);
  plans('foreign',[{}],seller,{tenantKey:'foreign'});
  f.write(db => message(db,corp,'suggestion','今天下午三点给我打电话。明天下午三点给我打电话'));
  storage.read(db => {
    const inputs = planInputs(db,tenant,['lostSource','suggestion'].map(id => storage.getCustomer(id).body));
    assert.equal(projectPlans(inputs.get('lostSource'),f.now()).items[0].state,'hold');
    const {items} = projectPlans(inputs.get('suggestion'),f.now());
    assert.deepEqual(items.filter(item => item.origin === 'evidence').map(item => [item.day,item.state]),
      [['2026-12-11','review']]);
    assert.ok(items.some(item => item.origin === 'legacy'));
  });
  const result = await f.query({categories:['scheduledPlans'], groupBy:'sales'}, f.manager);
  assert.equal(result.status,'ok');
  assert.deepEqual(result.data.scheduledPlans,{overduePlans:2,dueTodayPlans:2});
  assert.deepEqual(result.data.bySales.find(r => r.personId === seller.id).scheduledPlans,result.data.scheduledPlans);
  assert.deepEqual((await f.query({categories:['scheduledPlans']})).data.scheduledPlans,
    {overduePlans:2,dueTodayPlans:3});
  const core = await f.query({categories:['scheduledPlans']},f.manager,200,f.core.routes.get(path));
  assert.deepEqual(core.data.scheduledPlans,result.data.scheduledPlans);
});

test('F5 归属 · 公司池四字段映射，团队默认省略、显式拒绝，按组老板同样受限', async t => {
  const f = await setup(t);
  f.customer('ambiguous');
  const queue = f.directory.leadOwner(f.corp,'queue','待认领');
  for (let i=0; i<5; i++) {
    const externalId = 'slot'+i;
    f.customer(weComCustomerId(f.corp,externalId),i<2 ? queue : {id:'unclaimed-wrong'},{
      tenantKey:undefined,wecom:{corpId:f.corp,memberId:'queue',externalId},
    });
  }
  f.customer('held');
  f.write(db => {
    db.prepare("UPDATE unclaimed_wecom_accounts SET tenant_key=? WHERE user_id='queue'").run(tenant);
    const takeoverId = 'pending-transfer';
    f.storage.doc('wecom-takeovers').set(JSON.stringify([f.corp,f.seller.name]),
      {tenant,employeeId:f.seller.id,takeoverId});
    f.storage.doc('office-offboarding').set(f.seller.id,{tenant,groups:[
      {takeoverId,mode:'reuse',corpId:f.corp,userId:f.seller.name,customerIds:['held']},
    ]});
    ensureIntakeFacts(db);
    db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,created_at,acquisition_kind)
      VALUES ('maybe',?,?,'ambiguous','seller',?,'added',?,?,?,'pending')`)
      .run(tenant,f.corp,f.seller.id,stamp,today,stamp);
  });
  const args = {categories:['ownershipAndIntake']};
  const company = await f.query(args);
  assert.deepEqual(company.data, {ownershipAndIntake:{
    takeoverHeld:1,unclaimedHeld:2,conflictHeld:3,pendingAcquisitions:1,
  }});
  for (const who of [f.manager,f.boss]) {
    const scope = who === f.boss ? {teamId:'east'} : {};
    const result = await f.query(scope,who);
    assert.equal(Object.hasOwn(result.data,'ownershipAndIntake'),false);
    assert.equal(Object.hasOwn(result.coverage,'ownership'),false);
    assert.equal((await f.query({...args,...scope},who,403)).code,'FORBIDDEN_SCOPE');
  }
});

test('F5 合规 · 逐人授权红线，健康度独立启用，未绑定及范围外风险不计', async t => {
  const f = await setup(t);
  const {seller,manager,admin,corp} = f;
  const categories = ['complianceAndRisk'];
  f.write(db => {
    ensureAccountHealthSchema(db);
    for (const [i,who,level,status,workspace] of [[1,seller,'P0'],[2,seller,'P1'],[3,manager,'P0'],
      [4,admin,'P0'],[5,seller,'P0','resolved'],[6,seller,'P0','open','foreign']]) {
      db.prepare(`INSERT INTO redline_alerts (id,tenant_key,corp_id,customer_id,owner_id,level,category,evidence_id,
        quote_redacted,reason,created_at,status) VALUES (?,?,?,'mine',?,?,'risk',?,?,?,?,?)`)
        .run(String(i),workspace ?? tenant,corp,who.id,level,'ev'+i,secret,secret,stamp,status ?? 'open');
    }
  });
  const before = await f.query({categories},manager);
  assert.deepEqual(before.data.complianceAndRisk,{redlineOpen:3,p0RedlineOpen:2,riskyWecomAccounts:null});
  assert.equal(before.coverage.accountHealth,'disabled');
  f.write(db => {
    for (const [user,status] of [['seller','danger'],['supervisor','healthy'],['admin','warning'],['unknown','danger']])
      db.prepare('INSERT INTO account_health(corp_id,userid,status,updated_at) VALUES(?,?,?,?)')
        .run(corp,user,status,stamp);
  });
  const checked = [];
  const partial = f.scoped(categories,id => { checked.push(id); return id === seller.id; });
  assert.deepEqual(checked,[seller.id,manager.id]);
  assert.equal(partial.coverage.compliance,'partial');
  assert.deepEqual(partial.data.complianceAndRisk,{redlineOpen:2,p0RedlineOpen:1,riskyWecomAccounts:1});
  assert.deepEqual(partial.data.bySales[1].complianceAndRisk,{redlineOpen:null,p0RedlineOpen:null,riskyWecomAccounts:0});
  const denied = f.scoped(categories,() => false);
  assert.equal(denied.coverage.compliance,'disabled');
  assert.equal(denied.coverage.accountHealth,'ok');
  assert.deepEqual(denied.data.complianceAndRisk,{redlineOpen:null,p0RedlineOpen:null,riskyWecomAccounts:1});
  assert.equal((await f.query({categories})).data.complianceAndRisk.riskyWecomAccounts,2);
  f.directory.bind(seller.id,{corpId:corp,userId:'replacement',name:'新工作号'});
  f.directory.unbindWecom(seller.id,'seller',corp);
  assert.equal((await f.query({categories},manager)).data.complianceAndRisk.riskyWecomAccounts,0);
});

test('F5 同批 · 公司和团队分别继承开关，跨组转入按现主责、处置与 90 秒降级', async t => {
  const f = await setup(t);
  const {corp, seller, manager, admin, env, now, deps, query} = f;
  const args = {categories:['cohortReview'],groupBy:'sales'};
  for (const who of [f.boss,manager]) {
    const closed = await query(args,who);
    assert.equal(closed.coverage.cohort,'disabled');
    assert.equal(closed.data.cohortReview,null);
  }
  env.DSH_SALES_COHORT = '1';
  const missing = await query(args);
  assert.equal(missing.coverage.cohort,'unavailable');
  assert.equal(missing.data.cohortReview.actionableCount,null);
  assert.equal((await query(args,manager)).coverage.cohort,'disabled');
  env.DSH_SALES_TEAM_COHORT = '1';
  const first = weComCustomerId(corp,'inbound1');
  const enteredAt = day+'T02:00:00Z';
  deps.checkpoint = f.write(db => {
    ensureIntakeFacts(db);
    db.exec(`CREATE TABLE intake_consumer_state(source_key TEXT,instance_epoch TEXT,last_seq INTEGER,
        last_event_key TEXT,last_prefix_hash TEXT);
      INSERT INTO intake_consumer_state VALUES ('default','local',5,'end','prefix');
      CREATE TABLE intake_consumed_events(seq INTEGER,event_key TEXT);
      INSERT INTO intake_consumed_events VALUES (1,'start'),(2,'inbound1'),(3,'inbound2'),(4,'outbound'),(5,'end')`);
    return {...db.prepare('SELECT * FROM intake_consumer_state').get(),observed:now()};
  });
  function fact(key, id, owner, time, type = 'added') {
    f.write(db => db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,state_changed,created_at,acquisition_kind)
      VALUES (?,?,?,?,?,?,?,?,?,1,?,'external')`).run(key,tenant,corp,id,owner.name,owner.id,type,time,day,time));
  }
  // East originally acquired one customer but currently handles two.
  for (const [key,original,current] of [['inbound1',admin,seller],['inbound2',admin,seller],['outbound',seller,admin]]) {
    const id = weComCustomerId(corp,key);
    f.customer(id,current,{initialOwnerId:original.id,enteredAt,stage:'待首联',name:secret,
      wecom:{corpId:corp,memberId:original.name,externalId:key}});
    fact(key,id,original,enteredAt);
  }
  fact('start',first,admin,'2026-12-08T14:00:00Z','profile_updated');
  fact('end',first,admin,'2026-12-09T14:00:00Z','profile_updated');
  const company = await query(args);
  assert.deepEqual(company.data.cohortReview,{businessDate:day,status:'ok',actionableCount:3,waivedCount:null});
  env.DSH_SALES_COHORT = '0';
  const team = await query(args,manager);
  assert.deepEqual(team.data.cohortReview,{businessDate:day,status:'ok',actionableCount:2,waivedCount:null});
  assert.equal(team.data.bySales.find(row => row.personId === seller.id).cohortReview.actionableCount,2);
  assert.equal(team.data.bySales.some(row => row.personId === admin.id),false);
  assert.equal((await query(args)).coverage.cohort,'disabled');
  env.DSH_SALES_DISPOSITION = env.DSH_SALES_DISPOSITION_APPLY = '1';
  await f.http('customers/'+first+'/disposition',{body:{action:'waive',reasonCode:'non_buyer',note:secret}});
  assert.deepEqual((await query(args,manager)).data.cohortReview,
    {businessDate:day,status:'ok',actionableCount:1,waivedCount:1});
  env.DSH_SALES_COHORT = '1';
  assert.deepEqual((await query(args)).data.cohortReview,
    {businessDate:day,status:'ok',actionableCount:2,waivedCount:1});
  deps.checkpoint.observed = now()-90000;
  assert.equal((await query(args,manager)).data.cohortReview.actionableCount,1);
  deps.checkpoint.observed--;
  for (const who of [f.boss,manager]) {
    const partial = await query(args,who);
    assert.equal(partial.coverage.cohort,'partial');
    assert.deepEqual(partial.data.cohortReview,{businessDate:day,status:'partial',actionableCount:null,waivedCount:null});
    assert.ok(partial.data.bySales.every(row => row.cohortReview === null));
  }
});

test('F5 封闭投影 · 拒绝额外分类、跨组人员、非数字计数及降级态伪零', () => {
  const context = {scopeLevel:'TEAM',businessDate:day,allowedPersonIds:new Set(['P-seller'])};
  const args = {groupBy:'sales',categories:['cohortReview','scheduledPlans','ownershipAndIntake']};
  const row = {customerId:secret, title:secret, overduePlans:secret, dueTodayPlans:1};
  const result = project({
    ownershipAndIntake:{takeoverHeld:9}, complianceAndRisk:{redlineOpen:2},
    scheduledPlans:{...row,bySales:new Map([['P-seller',row],[secret,row]])},
    cohortReview:{status:'partial',actionableCount:0,waivedCount:0,customerName:secret},
  },context,args);
  clean(result);
  assert.deepEqual(Object.keys(result.data).sort(),['bySales','cohortReview','scheduledPlans']);
  assert.deepEqual(result.data.scheduledPlans,{overduePlans:null,dueTodayPlans:1});
  assert.deepEqual(result.data.bySales,[{personId:'P-seller',scheduledPlans:result.data.scheduledPlans,cohortReview:null}]);
  assert.deepEqual(result.data.cohortReview,{businessDate:day,status:'partial',actionableCount:null,waivedCount:null});
});
