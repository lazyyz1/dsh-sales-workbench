import test from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:sqlite';
import { createWorkbench } from '../sales-inbox/store/index.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { mobileAuth } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { teamCohortEnabled } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { createTeamCohortRoutes } from '../sales-inbox/modules/team-cohort/routes.mjs';
import { collectSalesCohort } from '../sales-inbox/platform/sales-cohort.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';

const path = '/sales/m-api/team-cohort/history';
const day1 = '2026-12-08', day2 = '2026-12-09', range = '?from=' + day1 + '&to=' + day2;
const a = 'team-a', b = 'team-b';

function setup(t, enabled = true) {
  const env = enabled ? {DSH_SALES_TEAM_COHORT:'1'} : {};
  const f = fixture(t, { env });
  const { seller, manager, boss, corp, sessions, write } = f;
  const peer = f.employee('peer', 'sales_rep'), other = f.employee('otherManager', 'sales_manager');
  f.office.employeeRoles[boss.id].sales = 'admin';
  const teams = (who, ids) => write(db => db.prepare('UPDATE people_access SET teams=? WHERE person_id=?')
    .run(JSON.stringify(ids), who.id));
  teams(manager,[a]);
  teams(seller,[a]);
  teams(other,[b]);
  teams(peer,[b]);
  const issue = who => sessions.issue(who.id, who === boss ? {sessionKind:'boss_feishu'}
    : {sessionKind:'sales_wecom', corpId:corp, userId:who.name}).token;
  assert.equal(routeFor(path).path, path);
  const core = f.core.routes.get(path);
  async function read(who = manager, suffix = '', status = 200, {handler=core, token=issue(who), method='GET', headers}={}) {
    const response = await handler(new Request('https://offline.invalid' + path + suffix,
      {method, headers:{authorization:'Bearer ' + token, ...headers}}));
    const data = await response.json();
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.status, status, JSON.stringify(data));
    if (status === 400) assert.equal(data.code,'INVALID_ARGUMENT');
    return data;
  }
  return {...f, env, teams, peer, other, issue, read};
}

function history(t) {
  const f = setup(t);
  const { write, seller, peer, corp, now, storage, accounts, sessions, env } = f;
  const checkpoint = write(db => {
    ensureIntakeFacts(db);
    db.exec(`CREATE TABLE intake_consumer_state(source_key TEXT, instance_epoch TEXT,last_seq INTEGER,last_event_key TEXT,last_prefix_hash TEXT);
      INSERT INTO intake_consumer_state VALUES ('default','local',3,'last','prefix');
      CREATE TABLE intake_consumed_events(seq INTEGER,event_key TEXT);
      INSERT INTO intake_consumed_events VALUES(1,'start'),(2,'middle'),(3,'last');
      CREATE TABLE IF NOT EXISTS intake_pauses(resumed_at TEXT)`);
    return {...db.prepare('SELECT * FROM intake_consumer_state').get(), observed:now()};
  });
  function fact(key, id, who, date, time, type='added') {
    write(db => db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,state_changed,created_at,acquisition_kind)
      VALUES (?,'tenant',?,?,?,?,?,?,?,1,?,'external')`).run(key,corp,id,who.name,who.id,type,time,date,time));
  }
  function customer(key, who, date, events=[]) {
    const id = weComCustomerId(corp,key), enteredAt = date+'T02:00:00Z';
    f.customer(id, who, {name:'客户姓名CANARY', events, enteredAt, stage:'待首联',
      wecom:{corpId:corp,memberId:who.name,externalId:key}});
    fact(key,id,who,date,enteredAt);
    return id;
  }
  const after = day1+'T03:00:00Z';
  const one = customer('one',seller,day1,[{type:'follow',source:'note',text:'原文CANARY',
    at:after,occurredAt:after,recordedAt:after,employeeId:seller.id}]);
  const two = customer('two',peer,day1), three = customer('three',seller,day2);
  fact('begin',one,seller,day1,'2026-12-07T14:00:00Z','profile_updated');
  fact('end',one,seller,day2,'2026-12-09T14:00:00Z','profile_updated');
  const options = { storage, accounts, checkpoint, configuredCorps:[corp], tenantKey:'tenant', at:now(), sourceEnv:env,
    customerAccess:createCustomerAccess({storage, configuredCorps:() => [corp]}),
    profile:{daily:{cutoff:'22:00'},timezone:'Asia/Shanghai'} };
  const auth = request => mobileAuth(request,{sessions, companyIdentity:() => ({tenantKey:'tenant'}),
    ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant});
  const routes = (authenticate=auth) => new Map(createTeamCohortRoutes({
    sourceEnv:env, mobileAuth:authenticate, getOptions:() => options,
  })).get(path);
  const handler = routes();
  const get = (who, suffix, status, overrides) => f.read(who, suffix, status, {handler, ...overrides});
  const transfer = (to=peer) => storage.updateCustomer(one, lead => ({...lead,owner:{id:to.id,name:to.name}}),{crmV2Written:true});
  const waive = () => f.http('customers/'+three+'/disposition',
    {body:{action:'waive',reasonCode:'non_buyer',note:'处置备注CANARY'}});
  return {...f, get, options, one, two, three, customer, transfer, fact, waive, auth, routes};
}

function balanced(batch) {
  for (const row of [batch,...batch.byTeam]) {
    for (const counts of [row.acquisitionAttribution,row.handlingAttribution]) {
      assert.equal(counts.total, counts.followed + counts.timePending + counts.attemptOnly + counts.noEvidence);
    }
  }
}

function addScreenshot(f, id) {
  const time = day1+'T04:00:00Z';
  f.write(db=>{
    ensureEvidenceSchema(db);
    db.prepare(`INSERT INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
      VALUES('shot','tenant',?,?,'incoming','聊天原文CANARY','screenshot_vlm','shot',?,?,0)`)
      .run(f.corp,id,time,time);
    db.prepare(`INSERT INTO confirmed_screenshot_batches
      (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at)
      VALUES('shot','tenant',?,?,'["shot"]',?)`).run(f.corp,id,Date.parse(time));
  });
}

test('同户重加时前日截图不会污染次日状态，区间与单日观察逐项一致',async t=>{
  const f = history(t);
  addScreenshot(f,f.two);
  f.fact('again',f.two,f.peer,day2,day2+'T02:05:00Z','re_added');
  const [first,second] = (await f.get(f.other,range)).batches;
  assert.equal(first.acquisitionAttribution.followed,1);
  assert.equal(second.acquisitionAttribution.noEvidence,1);
  assert.deepEqual((await f.get(f.other)).batches,[second]);
});

test('缺少会话复验能力或目录不可用时不返回任何批次，保持私有响应',async t=>{
  const f = history(t);
  const handler = f.routes(request=>{
    const identity = f.auth(request);
    return {...identity,actor:{...identity.actor,assertCurrent:undefined}};
  });
  await f.get(f.manager,range,403,{handler});
  f.options.accounts = {...f.accounts, activeSalesMembers(){ throw new Error('目录错误CANARY'); }};
  const error = await f.get(f.manager,range,503);
  assert.doesNotMatch(JSON.stringify(error),/CANARY|batches|team-a/);
});

test('Core 精确路由默认关闭、严格工号与整表名单、同一张票动态切换，错误也禁止缓存', async t => {
  const {env, manager, issue, read} = setup(t,false);
  const token = issue(manager);
  for (const value of [undefined, '0', 'true', '01', 1, true]) {
    env.DSH_SALES_TEAM_COHORT = value;
    await read(manager,'',404,{token});
  }
  env.DSH_SALES_TEAM_COHORT = '1';
  for (const id of ['',null,1,'P-','abc',manager.id+' ']) assert.equal(teamCohortEnabled(env,id),false);
  for (const list of ['', ' ', [], null, 'P-other', manager.id+',', manager.id+',,P-good', manager.id+',bad']) {
    env.DSH_SALES_TEAM_COHORT_EMPLOYEES = list;
    await read(manager,'',404,{token});
  }
  env.DSH_SALES_TEAM_COHORT_EMPLOYEES = ' P-good, '+manager.id+' ';
  const [batch] = (await read(manager,'',200,{token})).batches;
  assert.equal(batch.status,'unavailable');
  assert.deepEqual([batch.acquisitionAttribution,batch.handlingAttribution,batch.byTeam],[null,null,[]]);
  await read(manager,'',405,{token,method:'POST'});
  for (const headers of [{'content-length':'1'},{'transfer-encoding':'chunked'}]) await read(manager,'',400,{token,headers});
  env.DSH_SALES_TEAM_COHORT = '0';
  await read(manager,'',404,{token,method:'POST'});
});

test('回环 HTTP 经独立销售入口和真实 Core 消费合成进线，开关切换与原 4A 独立',async t=>{
  const f = await createSalesFixture(t, {startAt:Date.parse('2026-12-24T13:59:00Z'),intakeMaster:feed(['mine2'])});
  f.storage.transaction(()=>f.storage.read(db=>db.prepare('UPDATE people_access SET teams=? WHERE person_id=?')
    .run(JSON.stringify([a]),f.people.seller)));
  await f.poll();
  const {token} = await f.issue(f.cookies.admin);
  const request = () => f.send(path+'?teamId='+a,f.cookies.admin,undefined,{token});
  for (const value of ['0','1','0']) {
    f.sourceEnv.DSH_SALES_TEAM_COHORT = value;
    const response = await request();
    const data = await response.json();
    assert.equal(response.status,value==='1'?200:404,JSON.stringify(data));
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    if (value==='1') {
      const [batch] = data.batches;
      assert.equal(batch.status,'ok');
      assert.equal(batch.businessDate,'2026-12-23');
      // The account was bound after this historical event. Do not substitute today's holder.
      assert.equal(batch.acquisitionAttribution.total,0);
      assert.equal(batch.handlingAttribution.total,1);
      assert.deepEqual(batch.byTeam.map(row=>row.teamId),[a]);
    }
  }
  assert.equal(f.stats.model,0);
  assert.equal(f.stats.external,0);
});

test('仅显式主管或有销售资格的老板、管理员可查，拒绝旧角色、空或损坏的团队范围、跨租户和失效票', async t => {
  const f = setup(t);
  for (const p of [f.seller, f.employee('old','owner'), f.employee('legacy','manager')])
    assert.equal((await f.read(p,'',403)).code,'FORBIDDEN_SCOPE');
  for (const ids of [[],[a,''],['bad id'],[a,123],a]) {
    f.teams(f.manager,ids);
    assert.equal((await f.read(f.manager,'',403)).code,'FORBIDDEN_SCOPE');
  }
  f.teams(f.manager,[a]);
  const foreign = f.employee('foreign','sales_manager','other','wwForeign');
  f.teams(foreign,['foreign']);
  const token = f.sessions.issue(foreign.id,{sessionKind:'sales_wecom',corpId:'wwForeign',userId:'foreign'}).token;
  await f.read(foreign,'',403,{token});
  for (const who of [f.admin,f.boss]) await f.read(who,'?teamId=foreign',403);
  const revoked = f.issue(f.manager);
  f.sessions.revoke(revoked);
  await f.read(f.manager,'',401,{token:revoked});
  for (const [person,field] of [[f.manager,'sales_removed'],[f.other,'roster_dismissed']]) {
    const saved = f.issue(person);
    f.write(db=>db.prepare('UPDATE people SET '+field+'=1 WHERE id=?').run(person.id));
    await f.read(person,'',403,{token:saved});
  }
  f.write(db=>db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.boss.id));
  assert.equal((await f.read(f.boss,'',403)).code,'FORBIDDEN_SCOPE');
});

test('个人销售视图不能借用管理身份，无销售资格的老板也拒绝', async t => {
  const f = setup(t);
  const cookie = f.accounts.loginCompanyFeishu({tenantKey:'tenant',appId:'app',userId:'admin',
    name:'admin', openId:'ou_admin'},{tenantKey:'tenant'}).headers.get('set-cookie').split(';')[0];
  const session = f.accounts.teamSession(cookie,'app','tenant');
  f.accounts.setSalesView(session,true);
  const {token} = f.sessions.issue(f.admin.id,{sessionKind:'sales_pc',origin:'pc',pcSessionKey:session.key,
    parentToken:cookie.split('=')[1],salesView:true});
  assert.equal((await f.read(f.admin,'',403,{token})).code,'FORBIDDEN_SCOPE');
  f.office.employeeRoles[f.boss.id].sales = null;
  await f.read(f.boss,'',403);
});

test('只读上个完整业务日，严格日期、闭区间最多 31 日和参数白名单', async t => {
  const f = history(t);
  assert.equal((await f.get()).batches[0].businessDate, day2);
  assert.equal((await f.get(f.manager,'?from=2026-11-09&to='+day2)).batches.length,31);
  for (const query of ['date=', 'date=2026-12-10', 'date=2027-01-01','date=2026-02-29','date=2026-1-01',
    'from='+day1, 'to='+day2, 'from='+day2+'&to='+day1, 'from=2026-11-08&to='+day2,
    'from='+day2+'&to=2026-12-10','date='+day2+'&from='+day1+'&to='+day2, 'date='+day1+'&date='+day1,
    'teamId=', 'teamId='+a+'&teamId='+a,'teamId=abc.def','teamId='+'a'.repeat(65),
    'ownerId=any','teamIds='+a,'scopeVersion=old','batchVersion=old','observedAt=0','tenantKey=other']) {
    await f.get(f.manager,'?'+query,400);
  }
});

test('两日批次按 22 点分桶，转交不改获客，接办按现主责，团队间不泄露名称', async t => {
  const f = history(t);
  const before = (await f.get(f.manager,range)).batches;
  assert.deepEqual(before.map(r=>r.businessDate),[day1,day2]);
  assert.deepEqual(before[0].window,{start:'2026-12-07T14:00:00.000Z',end:'2026-12-08T14:00:00.000Z'});
  assert.equal(before[0].window.end,before[1].window.start);
  for (const batch of before) {
    assert.equal(batch.observedAt,new Date(f.now()).toISOString());
    assert.equal(batch.status,'ok');
    assert.match(batch.batchVersion,/^[a-f0-9]{64}$/);
    assert.deepEqual(batch.byTeam.map(r=>r.teamId),[a]);
    assert.equal(batch.acquisitionAttribution.total,1);
    assert.equal(batch.handlingAttribution.total,1);
    balanced(batch);
  }
  assert.deepEqual((await f.get(f.manager,'?date='+day1)).batches,[before[0]]);
  f.transfer();
  const [left,second] = (await f.get(f.manager,range)).batches;
  const [right] = (await f.get(f.other,range)).batches;
  const acq = left.acquisitionAttribution, hand = right.handlingAttribution;
  assert.deepEqual([acq.total,acq.followed,acq.transferredOut,acq.transferredOutOfScope,left.handlingAttribution.total],[1,1,1,1,0]);
  assert.deepEqual([right.acquisitionAttribution.total,hand.total,hand.transferredIn,hand.transferredInFromOutside],[1,2,1,1]);
  assert.equal(hand.followed,1);
  assert.notEqual(before[0].batchVersion,left.batchVersion);
  assert.deepEqual(second,before[1]);
  assert.doesNotMatch(JSON.stringify(left),/team-b/);
  assert.doesNotMatch(JSON.stringify(right),/team-a/);
  for (const batch of [left,right,second]) balanced(batch);
});

test('实时缩权使旧范围失效，成员变化更新版本，多团队并集去重且内部转交不算跨范围', async t => {
  const f = history(t);
  f.transfer();
  f.teams(f.manager,[b,a]);
  const token = f.issue(f.manager);
  const get = (suffix=range,status=200) => f.get(f.manager,suffix,status,{token});
  const wide = await get();
  const [day] = wide.batches;
  assert.deepEqual(day.byTeam.map(r=>r.teamId),[a,b]);
  assert.equal(day.acquisitionAttribution.transferredOutOfScope,0);
  assert.equal(day.handlingAttribution.transferredInFromOutside,0);
  assert.equal(day.byTeam[0].acquisitionAttribution.transferredOutOfScope,1);
  assert.equal(day.byTeam[1].handlingAttribution.transferredInFromOutside,1);
  assert.deepEqual((await get(range+'&teamId='+a)).batches[0].byTeam,[day.byTeam[0]]);
  f.teams(f.manager,[a]);
  assert.equal((await get('?teamId='+b,403)).code,'FORBIDDEN_SCOPE');
  const narrow = await get();
  assert.notEqual(narrow.scopeVersion,wide.scopeVersion);
  assert.notEqual(narrow.batches[0].batchVersion,day.batchVersion);
  assert.deepEqual(narrow.batches[0].byTeam,[day.byTeam[0]]);
  assert.equal(narrow.batches[0].acquisitionAttribution.total,1);
  assert.doesNotMatch(JSON.stringify(narrow),/team-b|companyTotal|otherTeam|outsideTeam|residual|employee|personId/i);
  // A reassignment wholly outside the remaining grant cannot perturb either version.
  f.teams(f.other,['unrelated']);
  assert.deepEqual(await get(),narrow);
  f.teams(f.other,[b]);
  f.teams(f.peer,[a,b]);
  assert.notEqual((await get()).scopeVersion,narrow.scopeVersion);
  const [both] = (await f.get(f.admin,range)).batches;
  assert.deepEqual(both.byTeam.map(row=>row.acquisitionAttribution.total),[2,1]);
  assert.deepEqual(both.byTeam.map(row=>row.handlingAttribution.total),[2,2]);
  assert.equal(both.acquisitionAttribution.total,2);
  assert.equal(both.handlingAttribution.total,2);
  balanced(both);
});

test('在途撤票、换租户、关停、团队或成员缩权时丢弃旧快照', async t => {
  const f = history(t);
  const writer = createWorkbench(f.folder, null, {sqlite:true});
  writer.open().exec('PRAGMA journal_mode=WAL');
  const sessions = createMobileSessions({storage:writer, accounts:f.accounts, now:f.now});
  const snapshot = f.options.customerAccess.snapshot;
  try {
    for (const change of ['members','teams','gate','session','tenant']) {
      f.teams(f.manager,[a,b]);
      f.teams(f.seller,[a]);
      f.env.DSH_SALES_TEAM_COHORT = '1';
      const token = f.issue(f.manager);
      let changed = false;
      const handler = f.routes(request => ({...f.auth(request),
        workspaceTenant:()=>change==='tenant' && changed ? 'foreign' : 'tenant'}));
      f.options.customerAccess.snapshot = identity => {
        const directory = snapshot(identity);
        // The other connection commits after authorization, while the read is pinned.
        if (change === 'session') sessions.revoke(token);
        if (change === 'gate') f.env.DSH_SALES_TEAM_COHORT = '0';
        if (change === 'members' || change === 'teams') {
          const [id, ids] = change === 'members' ? [f.seller.id,[b]] : [f.manager.id,[a]];
          writer.open().prepare('UPDATE people_access SET teams=? WHERE person_id=?').run(JSON.stringify(ids),id);
        }
        changed = true;
        return directory;
      };
      const expected = change === 'gate' ? 404 : change === 'session' ? 401 : 403;
      const result = await f.get(f.manager,range,expected,{handler,token});
      assert.equal(changed,true);
      assert.equal('batches' in result,false);
    }
  } finally { writer.close(); }
});

test('本次无需上传按当前周期生效，影子与双开优先级、四态和同快照 4A 一致', async t => {
  const f = history(t);
  f.env.DSH_SALES_DISPOSITION = '1';
  await f.waive();
  const [baseline] = (await f.get()).batches;
  assert.equal(baseline.acquisitionAttribution.actionable,1);
  assert.equal('waived' in baseline.handlingAttribution,false);
  const company = () => collectSalesCohort({...f.options,date:day2, explicitBoss:id=>id===f.boss.id,
    actor:actorContext(f.boss.id,'boss',()=>f.boss.id,{tenantId:'tenant'})});
  let previous = baseline.batchVersion;
  for (const apply of [false,true]) {
    f.env.DSH_SALES_DISPOSITION_SHADOW = '1';
    f.env.DSH_SALES_DISPOSITION_APPLY = apply ? '1' : '0';
    const [batch] = (await f.get()).batches;
    assert.notEqual(batch.batchVersion,previous);
    previous = batch.batchVersion;
    balanced(batch);
    const reference = company();
    assert.equal(reference.status,'ok');
    for (const row of [batch,...batch.byTeam]) {
      for (const counts of [row.acquisitionAttribution,row.handlingAttribution]) {
        for (const field of ['total','followed','noEvidence','actionable','waived','actionableRuleVersion','shadowActionable'])
          assert.equal(counts[field],reference[field],field);
        assert.equal(counts.waived,1);
        assert.equal(counts.actionable,apply ? 0 : 1);
        assert.equal(counts.actionableRuleVersion,apply ? 'disposition-v1' : 'legacy-v1');
        assert.equal('shadowActionable' in counts,!apply);
        if (!apply) assert.equal(counts.shadowActionable,0);
      }
    }
  }
});

test('消费暂停、序号缺口、检查点断流或过期时仅报已观察子集，缺源不报零', async t => {
  const f = history(t);
  const status = async expected => {
    const [day] = (await f.get()).batches;
    assert.equal(day.status,expected);
    if (expected === 'unavailable') assert.deepEqual([day.acquisitionAttribution,day.handlingAttribution,day.byTeam],[null,null,[]]);
    else assert.equal(day.acquisitionAttribution.total,1);
    return day.batchVersion;
  };
  const first = await status('ok');
  f.write(db=>db.exec('INSERT INTO intake_pauses(resumed_at) VALUES(NULL)'));
  assert.notEqual(await status('partial'),first);
  assert.equal((await f.get(f.other)).batches[0].status,'unavailable');
  f.write(db=>db.exec("UPDATE intake_pauses SET resumed_at='resumed'; DELETE FROM intake_consumed_events WHERE seq=2"));
  await status('partial');
  f.write(db=>db.exec("INSERT INTO intake_consumed_events VALUES(2,'middle')"));
  const saved = f.options.checkpoint;
  f.options.checkpoint = null;
  await status('partial');
  f.options.checkpoint = {...saved, observed:f.now()-90001};
  await status('partial');
  f.options.checkpoint.observed++;
  assert.equal(await status('ok'),first);
  f.options.checkpoint.last_prefix_hash = 'new';
  await status('partial');
  f.write(db=>db.exec("UPDATE intake_consumer_state SET last_prefix_hash='new'"));
  assert.notEqual(await status('ok'),first);
  f.write(db=>db.exec("DELETE FROM intake_event_facts WHERE event_key='end'"));
  assert.deepEqual((await f.get(f.manager,range)).batches.map(d=>d.status),['ok','partial']);
  f.write(db=>db.exec('DELETE FROM intake_event_facts'));
  await status('unavailable');
});

test('兼容归属与同刻跨号冲突只降级对应日期，重复进线按日重判跟进和未接通',async t=>{
  const f = history(t);
  f.fact('again',f.one,f.seller,day2,day2+'T02:05:00Z','re_added');
  const at = day2+'T03:00:00Z';
  for (const [key,type,timeEstimated] of [['attempt','attempt',false],['estimated','follow',true]])
    f.customer(key,f.seller,day2,[{type,source:'note',text:'合成',at,recordedAt:at,occurredAt:at,timeEstimated}]);
  const [first,second] = (await f.get(f.manager,range)).batches;
  assert.equal(first.handlingAttribution.followed,1);
  const counts = second.handlingAttribution;
  assert.deepEqual([counts.total,counts.followed,counts.noEvidence,counts.attemptOnly,counts.timePending],[4,0,2,1,1]);
  balanced(second);
  f.write(db=>db.exec("UPDATE intake_event_facts SET acquisition_kind=NULL WHERE event_key='one'"));
  assert.deepEqual((await f.get(f.manager,range)).batches.map(d=>d.status),['partial','ok']);
  f.write(db=>db.exec("UPDATE intake_event_facts SET acquisition_kind='external' WHERE event_key='one'"));
  f.fact('tie',f.one,f.peer,day1,day1+'T02:00:00Z');
  assert.deepEqual((await f.get(f.manager,range)).batches.map(d=>d.status),['unavailable','ok']);
  assert.deepEqual((await f.get(f.other,range)).batches.map(d=>d.status),['partial','ok']);
});

test('转入待分配后仅记获客与未分配，不给现主责计办理量',async t=>{
  const f = history(t);
  f.transfer({id:'unclaimed-desk',name:'排队'});
  const [batch] = (await f.get(f.manager,range)).batches;
  assert.equal(batch.acquisitionAttribution.total,1);
  assert.equal(batch.acquisitionAttribution.unassigned,1);
  assert.equal(batch.handlingAttribution.total,0);
  balanced(batch);
});

test('SQLite 授权器拦截五张禁表及写入，主管、老板和管理员均无私评、原文、备注或查看留痕',async t=>{
  const f = history(t);
  f.env.DSH_SALES_DISPOSITION = f.env.DSH_SALES_DISPOSITION_APPLY = '1';
  f.transfer();
  await f.waive();
  addScreenshot(f,f.two);
  const db = f.storage.open();
  f.write(db=>{
    const time = day1+'T04:00:00Z';
    db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run('call',f.one,'tenant','hash',time,
      JSON.stringify({uploadedAt:time,occurredAt:time,businessOwner:f.seller.id,transcript:'录音转写CANARY'}));
    db.prepare(`INSERT INTO sales_private_reviews(id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,
      employment_epoch,owner_relation_version,binding_version,material_version_hash,prompt_version,rule_version,
      knowledge_version,idempotency_key,status,trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,
      payload_json,created_at,updated_at)
      VALUES('test','tenant',?,?,?,?,'epoch','relation','binding','material','prompt','rule','knowledge','unique',
      'ready','paste','source',1,0,1,'{"summary":"私人复盘CANARY"}',1,1)`).run(f.corp,f.three,f.seller.id,f.seller.id);
    db.exec(`INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at)
      VALUES('tenant','case','案例CANARY','author','draft',1,1);
      INSERT INTO sales_tactic_atoms(tenant_key,tactic_id,case_id,tactic_text,status,created_at,updated_at)
      VALUES('tenant','atom','case','招式CANARY','draft',1,1)`);
  });
  const forbidden = new Set(['sales_private_reviews','sales_private_review_sources','sales_private_review_tactics',
    'sales_tactic_atoms','sales_case_cards']);
  const requests = [f.manager,f.other,f.boss,f.admin].map(who=>[who,f.issue(who)]);
  const audit = () => db.prepare('SELECT count(*) n FROM customer_view_audit').get().n;
  assert.equal(audit(),0);
  const denied = [];
  let factReads = 0;
  db.setAuthorizer((action,table) => {
    if (action===constants.SQLITE_READ && table==='intake_event_facts') factReads++;
    if ((action===constants.SQLITE_READ && forbidden.has(table)) ||
        [constants.SQLITE_INSERT,constants.SQLITE_UPDATE,constants.SQLITE_DELETE].includes(action)) {
      denied.push([action,table]);
      return constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  });
  try {
    for (const [who,token] of requests) {
      const data = await f.get(who,range,200,{token});
      assert.doesNotMatch(JSON.stringify(data),/CANARY|WECOM-|P-|note|customer|review|tactic|drill|link|companyTotal|seller|supervisor/i);
      assert.deepEqual(Object.keys(data).sort(),['batches','schemaVersion','scopeVersion']);
      for (const batch of data.batches) {
        assert.equal(batch.status,'ok');
        assert.deepEqual(Object.keys(batch).sort(),['acquisitionAttribution','batchVersion','businessDate','byTeam',
          'handlingAttribution','observedAt','status','window']);
        for (const team of batch.byTeam)
          assert.deepEqual(Object.keys(team).sort(),['acquisitionAttribution','handlingAttribution','teamId']);
        balanced(batch);
      }
    }
  } finally { db.setAuthorizer(null); }
  assert.ok(factReads > 0);
  assert.deepEqual(denied,[]);
  assert.equal(audit(),0);
});
