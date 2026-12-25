import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { collectSalesCohort, collectMyCohort, observeCohortSync } from '../sales-inbox/platform/sales-cohort.mjs';

const tenantKey = 'cohort-test', corp = 'wwFixture', appId = 'cli_fixture';
const date = '2026-12-23', at = Date.parse('2026-12-24T10:00:00+08:00');
const entry = '2026-12-23T06:30:00Z', later = '2026-12-23T18:30:00Z', earlier = '2026-12-21T02:30:00Z';
const note = (type = 'follow', occurredAt = later) => ({
  type, source:'note', at:later, occurredAt, recordedAt:later, text:'私密测试金额 333333',
});

function fixture(t, feed = true) {
  const dir = mkdtempSync(join(tmpdir(),'sales-cohort-'));
  const storage = initializeWorkbench(dir);
  t.after(() => { storage.close(); rmSync(dir, {recursive:true, force:true}); });
  const office = {employeeRoles:{}, salesGovernance:{tenantKey}};
  const accounts = createSalesAccounts({ storage, office, tenantKey:()=>tenantKey, now:()=>at });
  const identity = id => ({ tenantKey, appId, userId:id, openId:'ou_'+id, name:'私密员工'+id });
  const add = (id, roles) => {
    const person = accounts.directory.login(identity(id),null,{unassigned:true});
    office.employeeRoles[person.id] = roles;
    return person.id;
  };
  const boss = add('boss',{sales:'admin',boss:'boss'});
  const seller = add('seller',{sales:'sales'}), next = add('next',{sales:'sales'});
  accounts.directory.bind(seller,{corpId:corp,userId:'seller'});
  accounts.directory.bind(next,{corpId:corp,userId:'next'});
  const cookie = accounts.loginCompanyFeishu(identity('boss'), {tenantKey}).headers.get('set-cookie').split(';')[0];
  const actor = accounts.boardActorFor(accounts.teamSession(cookie,appId,tenantKey));
  const customerAccess = createCustomerAccess({storage, configuredCorps:()=>[corp]});
  const options = {storage, accounts, actor, explicitBoss:id=>id===boss, date, at, configuredCorps:[corp],
    tenantKey, customerAccess, profile:{daily:{cutoff:'22:00'}, timezone:'Asia/Shanghai'}};
  const write = fn => storage.transaction(()=>storage.read(fn));
  write(db => {
    ensureEvidenceSchema(db);
    db.exec(`CREATE TABLE intake_consumer_state(source_key TEXT, instance_epoch TEXT,last_seq INTEGER,last_event_key TEXT,last_prefix_hash TEXT);
      INSERT INTO intake_consumer_state VALUES ('default','local',1,'checkpoint','prefix');
      CREATE TABLE intake_consumed_events(seq INTEGER,event_key TEXT);
      INSERT INTO intake_consumed_events VALUES(1,'checkpoint')`);
    options.checkpoint={...db.prepare('SELECT * FROM intake_consumer_state').get(),observed:at};
    if (feed) db.exec(`CREATE TABLE intake_event_facts(event_key TEXT PRIMARY KEY, tenant_key TEXT, corp_id TEXT,
      customer_id TEXT, follow_userid TEXT, owner_id TEXT, event_type TEXT, occurred_at TEXT, business_date TEXT,
      acquisition_kind TEXT, relation_epoch INTEGER, state_changed INTEGER);`);
  });
  let serial = 0;
  function fact(id, time = entry, {member='seller', owner=seller, kind='external', type='added', epoch=1} = {}) {
    write(db => db.prepare('INSERT INTO intake_event_facts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('fact-'+ ++serial,tenantKey,corp,id,member,owner,type,time,date,kind,epoch,1));
  }
  if (feed) {
    fact('start', earlier, {type:'profile_updated'});
    fact('end', later, {type:'profile_updated'});
  }
  function customer(key, {time=entry, owner=seller, events=[], crm={}, tenant=tenantKey, addFact=feed}={}) {
    const id = weComCustomerId(corp,key);
    const lead = { id,name:'私密客户'+key, tenantKey:tenant, enteredAt:time, stage:'待首联', owner:{id:owner},
      wecom:{corpId:corp,memberId:'seller',externalId:key,addWay:1}, events };
    lead.crmV2 = {...legacyToCrmV2({lead,today:date}).crmV2,...crm};
    storage.insertCustomer(lead);
    if (addFact) fact(id,time);
    return id;
  }
  const read = extra => collectSalesCohort({...options,...extra});
  return {read,write,customer,fact,options,boss,seller,next,storage};
}

test('4A 同批归属复用销售看板：22点切日、同户多号、转交、旧客重加和时间待核', t => {
  const f = fixture(t);
  const first = f.customer('first',{events:[note(),note()]});
  f.fact(first,'2026-12-23T07:30:00Z',{member:'next',owner:f.next});
  f.customer('transferred',{owner:f.next,events:[note('attempt')]});
  f.customer('old',{events:[note('follow',earlier)]});
  f.customer('revoked',{events:[{...note(),revokedAt:later}]});
  f.customer('boundary',{time:'2026-12-22T14:00:00Z'});
  f.customer('end',{time:'2026-12-23T14:00:00Z'});
  const readded = f.customer('readd',{time:earlier,events:[{...note(),at:earlier,recordedAt:earlier}]});
  f.fact(readded,entry,{type:'re_added',epoch:2});
  const internal = f.customer('internal',{addFact:false});
  f.fact(internal,entry,{kind:'internal'});
  const tie = f.customer('tie');
  f.fact(tie,entry,{member:'next',owner:f.next});
  const summary = f.read();
  const base = collectSalesBoardV2Signals({...f.options, dates:[date], scoped:()=>true, companyRollup:true});
  assert.equal(base.acquisitions.daily,summary.total);
  assert.equal(base.acquisitions.first,summary.first);
  assert.equal(summary.total,6);
  assert.equal(summary.first,5);
  assert.equal(summary.transferred,1);
  assert.equal(summary.status,'partial');
  assert.deepEqual([summary.followed,summary.attemptOnly,summary.timePending,summary.noEvidence],[1,1,1,3]);
  assert.deepEqual(summary.window,{start:'2026-12-22T14:00:00.000Z',end:'2026-12-23T14:00:00.000Z'});
  assert.doesNotMatch(JSON.stringify(summary),/私密|WECOM-|333333|P-|\bowner\b/);
});

test('4A 勿扰、结案、暂缓、无主和未来计划不列入待复核，查询不会修改客户或授权', t => {
  const f = fixture(t);
  f.customer('stop',{crm:{contactRestricted:true}});
  f.customer('won',{crm:{terminalType:'won'}});
  f.customer('sleep',{crm:{terminalType:'sleeping'}});
  f.customer('free',{owner:'unclaimed-desk'});
  f.customer('future',{crm:{nextFollowAt:'2026-12-28'}});
  const planned = f.customer('later');
  f.storage.doc('a-followup-plans-v1').set(JSON.stringify([tenantKey,corp,planned]),[
    {id:'p',kind:'call',state:'open',origin:'manual',version:1,day:'2026-12-24',start:'17:00'},
  ]);
  f.customer('eligible');
  const before = f.storage.listCustomers();
  const row = f.read();
  assert.equal(row.status,'ok');
  assert.equal(row.total,7);
  assert.deepEqual([row.restricted,row.closed,row.unassigned,row.actionable],[1,1,1,1]);
  assert.deepEqual(f.storage.listCustomers(),before);
  assert.deepEqual(f.read(),row);
});

test('4A 缺少可信进线源绝不报零，不接受非本企业、非老板或只读汇总身份', t => {
  const f = fixture(t,false);
  assert.equal(f.read().total,null);
  assert.equal(f.read().status,'unavailable');
  f.customer('foreign',{tenant:'foreign'});
  assert.equal(f.read().total,null);
  const actor = f.options.actor;
  for (const extra of [{actor:{...actor,tenantId:'foreign'}},{actor:{...actor,roles:['admin']}},
    {actor:{...actor,boardSummaryOnly:true}},{explicitBoss:()=>false},{actor:{...actor,scopeOf:()=> 'TEAM'}}])
    assert.throws(()=>f.read(extra), {status:403});
  for (const invalid of ['2026-12-25','2026-02-31','2026-12-3']) assert.throws(()=>f.read({date:invalid}),{status:400});
  let current = 0;
  assert.throws(()=>f.read({actor:{...actor,assertCurrent(){ if (++current > 1) throw Error('失权'); }}}),/失权/);
});

test('4A 只纳入已确认的新聊天，补传旧图和估计时间待核，撤销与跨企业截图不计', t => {
  const f = fixture(t);
  function shot(key, occurred, estimated, {revoked = null, company = corp, confirmed = true} = {}) {
    const id = f.customer(key);
    f.write(db => {
      db.prepare(`INSERT INTO evidence_messages
        (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
        VALUES (?,?,?,?,'incoming','私密客户材料','screenshot_vlm',?,?,?,?)`)
        .run(key,tenantKey,company,id,key,occurred,later,estimated);
      if (confirmed) db.prepare(`INSERT INTO confirmed_screenshot_batches
        (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,revoked_at) VALUES(?,?,?,?,?,?,?)`)
        .run(key,tenantKey,company,id,JSON.stringify([key]),Date.parse(later),revoked);
    });
  }
  shot('new',later,0);
  shot('old',earlier,0);
  shot('estimated',later,1);
  shot('revoked',later,0,{revoked:at});
  shot('other-company',later,0,{company:'wwOther'});
  shot('draft',later,0,{confirmed:false});
  const row = f.read();
  assert.deepEqual([row.total,row.followed,row.timePending,row.noEvidence],[6,1,2,3]);
  f.write(db => db.prepare("UPDATE evidence_messages SET revoked_at=? WHERE id='new'").run(later));
  assert.equal(f.read().followed,0);
});

test('4A 录音按发生时间而非补传时间，MD 须为当前已核实通话，撤销后重算', t => {
  const f = fixture(t);
  const call = f.customer('audio'), old = f.customer('late-audio'), md = f.customer('md');
  f.write(db => {
    db.exec(`CREATE TABLE phone_recordings(recording_id TEXT PRIMARY KEY,customer_id TEXT,tenant TEXT,
      content_hash TEXT,occurred_at TEXT,body TEXT)`);
    setupSpeakerStore(db);
    for (const [id,occurredAt] of [[call,later],[old,earlier]]) {
      db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run(id,id,tenantKey,id,occurredAt,
        JSON.stringify({uploadedAt:later,occurredAt,businessOwner:f.seller,state:'queued'}));
    }
    db.prepare('INSERT INTO transcript_materials VALUES (?,?,?,?,?,?,?,?,?)')
      .run(tenantKey,corp,md,'doc','fingerprint','私密录音',later,later,f.seller);
    db.prepare('INSERT INTO speaker_reviews VALUES (?,?,?,?,?,?,?,?)')
      .run(tenantKey,corp,md,'doc',1,f.seller,later,JSON.stringify({callFingerprint:'qualified'}));
  });
  const row = f.read();
  assert.deepEqual([row.total,row.followed,row.timePending,row.noEvidence],[3,2,1,0]);
  f.write(db => {
    db.prepare("UPDATE phone_recordings SET body=json_set(body,'$.revokedAt',?) WHERE customer_id=?").run(later,call);
    db.prepare('INSERT INTO speaker_reviews VALUES (?,?,?,?,?,?,?,?)').run(tenantKey,corp,md,'doc',2,f.seller,later,'{}');
  });
  assert.equal(f.read().followed,0);
});

test('4A 购买事项限制独立于聊天评级，不能把受限客户计入可复核提醒', t => {
  const f = fixture(t);
  const id = f.customer('limited');
  f.customer('normal');
  const data = f.read({ratingFor:lead => lead.id === id
    ? {globalStop:true,canProactiveOutreach:false} : {canProactiveOutreach:true}});
  assert.equal(data.total,2);
  assert.equal(data.restricted,1);
  assert.equal(data.actionable,1);
});

test('4A 可信事件覆盖业务日才展示真实零，跨业务日新证据更新原进线批次', t => {
  const f = fixture(t);
  const empty = f.read();
  assert.equal(empty.status,'ok');
  assert.equal(empty.total,0);
  const id = f.customer('promise');
  assert.equal(f.read().noEvidence,1);
  f.storage.updateCustomer(id,lead=>({...lead,events:[note()]}));
  assert.equal(f.read().followed,1);
});

function mine(f, options={}, overrides={}) {
  const {accounts}=f.options;
  const identity={actor:actorContext(f.seller,['sales'],()=>f.seller,{tenantId:tenantKey}),
    session:{origin:'pc',pcSessionKey:'parent',sessionKind:'sales_pc'},
    person:accounts.directory.get(f.seller), workspaceTenant:()=>tenantKey,
    ownerTenantFor:id=>accounts.directory.get(id)?.feishu_tenant,...overrides};
  return collectMyCohort(identity,{DSH_SALES_COHORT_REVIEW:'1'},()=>({...f.options,...options}));
}

test('同批多事项按目标压制，未选仅核实、拒电话保留文字、全面禁止优先',t=>{
  const f=fixture(t);
  const a={id:'A',name:'课程'},b={id:'B',name:'工作台'};
  const rating={items:[a,b],active:null,canProactiveOutreach:false};
  const options={ratingFor:()=>rating};
  const id=f.customer('two');
  const plans=f.storage.doc('a-followup-plans-v1'), key=JSON.stringify([tenantKey,corp,id]);
  const task=(id,purchaseId,day,state='open')=>({id,purchaseId,day,state,origin:'manual',version:1,
    title:'发资料',kind:'message',actionType:'outreach',channel:'wecom_text'});
  const later=task('later','A','2026-12-25'), due=task('now','B','2026-12-24');
  function check(tasks,reason) {
    plans.set(key,tasks);
    const data=mine(f,options);
    assert.equal(data.items[0]?.reason,reason);
    assert.equal(data.actionable,reason?1:0);
    assert.equal(data.actionable,f.read(options).actionable);
  }
  check([],'verifyTarget');
  check([{...due,purchaseId:null}],'verifyTarget');
  check([later]);
  check([later,{...due,purchaseId:'A'}]);
  check([later,due],'noEvidence');
  check([{...later,state:'hold'},due],'noEvidence');
  rating.active=a;
  a.permittedOutreach=false;
  a.restriction={status:'stopped'};
  check([later,due],'noEvidence');
  check([later]);
  rating.globalStop=true;
  check([later,due]);
  rating.globalStop=false;
  rating.active=b;
  rating.canProactiveOutreach=true;
  b.restriction={status:'open',channel:{evidence:{at:earlier}}};
  check([{...due,kind:'call',channel:'phone'},due],'noEvidence');
  f.storage.updateCustomer(id,l=>({...l,contactRestriction:'只接受文字，不要打电话'}));
  check([due],'noEvidence');
  check([{...due,kind:'call',channel:'phone'},due],'noEvidence');
  f.storage.updateCustomer(id,l=>({...l,crmV2:{...l.crmV2,contactRestricted:true}}));
  check([due]);
});

test('本人同户跨号只计一次，转交待核不进入名单，主责变更与返回前失权按最新状态处理',t=>{
  const f=fixture(t);
  const {accounts}=f.options;
  accounts.directory.bind(f.seller,{corpId:corp,userId:'second'});
  assert.equal(accounts.directory.get(f.seller).wecomAccounts.filter(a=>a.status==='active').length,2);
  const first=f.customer('zzz',{time:'2026-12-22T14:00:00Z'});
  f.fact(first,entry,{member:'second'});
  f.customer('aaa');
  f.customer('right',{time:'2026-12-23T14:00:00Z'});
  f.customer('elsewhere',{owner:f.next});
  f.customer('foreign',{tenant:'different'});
  const data=mine(f);
  assert.equal(data.total,2);
  assert.equal(data.items[0].customerId,first);
  f.storage.updateCustomer(first,l=>({...l,wecom:{...l.wecom,transferReview:{reason:'unverified'}}}));
  assert.equal(mine(f).actionable,1);
  assert.equal(f.read().actionable,2);
  for(const session of [{sessionKind:'boss_feishu',origin:'pc',pcSessionKey:'parent'},
    {sessionKind:'sales_wecom',origin:'pc',pcSessionKey:'parent'},
    {sessionKind:'sales_pc',origin:'pc'}, {sessionKind:'sales_wecom',bindingId:1}])
    assert.throws(()=>mine(f,{},{session}),{status:403});
  let checked=0;
  const actor=actorContext(f.seller,['sales'],()=>{if (++checked>1) throw Error('权限变化');},{tenantId:tenantKey});
  assert.throws(()=>mine(f,{},{actor}),/权限变化/);
});

test('进线同步失败、在途或未启动不沿用成功水位，恢复后重新对账',async t=>{
  const f=fixture(t), checkpoint=f.options.checkpoint;
  f.customer('target');
  let fail=false;
  const sync=observeCohortSync({async syncOnce(){if(fail) throw Error('断流');return checkpoint;}},()=>at);
  const query=()=>mine(f,{checkpoint:sync.checkpoint()});
  assert.equal(query().total,null);
  await sync.syncOnce();
  assert.equal(query().total,1);
  fail=true;
  const pending=sync.syncOnce();
  assert.equal(query().total,null);
  await assert.rejects(pending,/断流/);
  assert.equal(query().total,null);
  fail=false;
  await sync.syncOnce();
  assert.equal(query().total,1);
  assert.equal(mine(f,{checkpoint:{...checkpoint,last_seq:2}}).total,null);
});
