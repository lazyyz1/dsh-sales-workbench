import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { privateReviewEnabled, privateReviewLimits, privateReviewWindows } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { mobileAuth } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createPrivateReviews } from '../sales-inbox/modules/private-review/index.mjs';
import { reviewKey } from '../sales-inbox/modules/private-review/materials.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createScreenshotService } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { speakerReview } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { packSpeakers } from '../mobile-client/src/speaker-review.js';
import { createSalesGateway, desktopSalesRoute } from '../sales-inbox/sales-team-gateway.mjs';
import { PRIVATE_REVIEW_PATH } from '../sales-inbox/modules/shared/contracts.mjs';

const tenant = 'synthetic-sales', corp = 'wwSynthetic';
const path = id => PRIVATE_REVIEW_PATH.replace(':id',id);
const none = {schemaVersion:1,status:'none'};
const secret = { observation:'仅本人可见' };
const on = { DSH_SALES_PRIVATE_REVIEW:'1' };
const write = (f,fn) => f.storage.transaction(() => f.storage.read(fn));
const rows = f => f.storage.read(db => db.prepare('SELECT * FROM sales_private_reviews ORDER BY rowid').all());
const last = f => rows(f).at(-1);
const advanceClaim = f => {
  f.advance(45000);
  const row = f.claimDuePrivateReview(f.now());
  assert.equal(row?.status,'running');
  return row;
};

async function setup(t,options = {}) {
  const f = await createSalesFixture(t,{ salesBoss:true,customerFacts:{mode:'off'}, ...options });
  const { storage,accounts,now,sourceEnv,cookies } = f;
  Object.assign(sourceEnv,on);
  const sessions = createMobileSessions({ storage,accounts,now });
  const tokens = {};
  for (const role of ['seller','peer','admin','unbound']) tokens[role] = (await f.issue(cookies[role])).token;
  const reviewOptions = { storage,accounts,now,sourceEnv,workspaceTenant:()=>tenant,
    customerAccess:createCustomerAccess({storage,now}),
    mobileAuth:req => mobileAuth(req,{sessions,companyIdentity:()=>({tenantKey:tenant}),
      ownerTenantFor:id=>accounts.directory.get(id)?.feishu_tenant}) };
  const reviews = createPrivateReviews(reviewOptions);
  const { mine } = f.ids;
  const proof = (role='seller', cookie=cookies[role]) => new Request(f.origin + path(mine),{
    headers:{cookie,authorization:'Bearer '+tokens[role]} });
  const read = (role='seller',id=mine,token=tokens[role],cookie=cookies[role]) =>
    f.send(path(id),cookie,undefined,{token});
  const note = async (source='paste',action='note',id=mine,role='seller') => {
    const res = await f.send('/sales/m-api/customers/'+id+'/quick-note',cookies[role],
      {version:storage.getCustomer(id).version,source,action,text:'客户确认下周再沟通'}, {token:tokens[role]});
    assert.equal(res.status,200,await res.text());
  };
  const complete = (row,other={}) => reviews.completePrivateReview({reviewId:row.id,lease:row.lease,
    expectedIdempotencyKey:row.idempotency_key,status:'ready',payload:secret,...other});
  t.after(()=>assert.deepEqual([f.stats.external,f.stats.model,f.stats.screenshots,f.stats.harness],[0,0,0,0]));
  return Object.assign(f,reviews,{sessions,tokens,proof,read,note,complete,reviewOptions});
}

test('P1-B 开关、整表、限额与时窗严格解析',()=>{
  for (const v of [1,true,undefined,'true',' 1','0']) assert.equal(privateReviewEnabled({DSH_SALES_PRIVATE_REVIEW:v},'P-1'),false);
  for (const v of ['',null,'P-1,','P-1,x','P-2','P-1,P-'+'x'.repeat(121)])
    assert.equal(privateReviewEnabled({...on,DSH_SALES_PRIVATE_REVIEW_EMPLOYEES:v},'P-1'),false);
  assert.ok(privateReviewEnabled({...on,DSH_SALES_PRIVATE_REVIEW_EMPLOYEES:' P-1, P-2'},'P-1'));
  assert.deepEqual(Object.values(privateReviewLimits()),[12,3]);
  for (const raw of ['','0','-1','1.5',' 1','1e4','9999999999999999999',true])
    assert.deepEqual(Object.values(privateReviewLimits({DSH_SALES_PRIVATE_REVIEW_DAILY_LIMIT:raw,
      DSH_SALES_PRIVATE_REVIEW_CUSTOMER_DAILY_LIMIT:raw})),[0,0]);
  for (const n of [29999,30000,60000,60001])
    assert.equal(privateReviewWindows({DSH_SALES_PRIVATE_REVIEW_DEBOUNCE_MS:String(n)}).debounceMs,
      n===30000 || n===60000 ? n : 45000);
});

test('P1-B 默认关闭、按人灰度、本人两种电脑票、同事/老板/手机/换父票/跨租户/勿扰',async t=>{
  const f=await setup(t);
  const {sourceEnv:env,ids,people}=f;
  delete env.DSH_SALES_PRIVATE_REVIEW;
  await f.note();
  assert.equal(rows(f).length,0);
  assert.equal((await f.read()).status,404);
  Object.assign(env,on);
  for (const v of ['',people.seller+',',people.peer]) {
    env.DSH_SALES_PRIVATE_REVIEW_EMPLOYEES=v;
    assert.equal((await f.read()).status,404);
    await f.note();
  }
  assert.equal(rows(f).length,0);
  delete env.DSH_SALES_PRIVATE_REVIEW_EMPLOYEES;
  assert.deepEqual(await (await f.read()).json(),none);
  for (const res of [await f.read('peer'),await f.read('admin'),await f.read('seller',ids.mine,f.mobileToken()),
    await f.read('seller',ids.mine,f.mobileToken(),''),
    await f.read('seller',ids.mine,f.tokens.seller,f.cookies.peer),await f.read('peer',ids.foreign)]) {
    assert.equal(res.status,403);
    assert.equal((await res.json()).code,'MOBILE_SCOPE_FORBIDDEN');
  }
  const stop=await f.read('seller',ids.restricted);
  assert.equal(stop.status,409);
  assert.equal((await stop.json()).code,'CONTACT_RESTRICTED');
  await f.note('paste','note',ids.unbound,'unbound');
  assert.equal(last(f).binding_version,'unbound');
  assert.ok(f.complete(advanceClaim(f),{verifyLive:()=>f.proof('unbound'),status:'insufficient'}));
  const result=await f.read('unbound',ids.unbound);
  assert.match(result.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await result.json(),{schemaVersion:1,status:'insufficient',payload:secret});
  f.storage.updateCustomer(ids.mine,lead=>({...lead,wecom:{...lead.wecom,corpId:'foreign'}}));
  assert.equal((await f.read()).status,403);
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM customer_view_audit').get().n),0);
});

test('P1-B Tx B 无浏览器票据写回单号、多号主号和非主号、无绑定电脑销售',async t=>{
  for (const multiAccount of [false,true]) {
    const f=await setup(t,{multiAccount});
    const {session}=f.reviewOptions.mobileAuth(f.proof());
    const bindings=f.storage.read(db=>db.prepare(`SELECT id,user_id,is_primary FROM employee_wecom_accounts
      WHERE employee_id=? ORDER BY is_primary DESC`).all(f.people.seller));
    assert.equal(bindings.length,multiAccount?2:1);
    if (multiAccount) assert.deepEqual(bindings.map(b=>b.is_primary),[1,0]);
    for (const binding of bindings) {
      f.tokens.seller=f.sessions.issue(f.people.seller,{sessionKind:'sales_wecom',origin:'pc',corpId:corp,
        userId:binding.user_id,pcSessionKey:session.pcSessionKey,parentToken:f.cookies.seller.split('=')[1],
        salesView:session.salesView}).token;
      await f.note();
      const job=advanceClaim(f);
      assert.equal(job.binding_version.split(':')[0],String(binding.id));
      assert.ok(f.complete(job));
      assert.deepEqual(await (await f.read()).json(),{...none,status:'ready',payload:secret});
    }
    if (!multiAccount) {
      await f.note('paste','note',f.ids.unbound,'unbound');
      const job=advanceClaim(f);
      assert.equal(job.binding_version,'unbound');
      assert.ok(f.complete(job,{status:'insufficient'}));
      assert.deepEqual(await (await f.read('unbound',f.ids.unbound)).json(),{...none,status:'insufficient',payload:secret});
    }
  }
});

test('P1-B Tx B 无票据时复验开关、名单、主责、联系限制、任期、凭据、工作号和材料版本',async t=>{
  const changeLead=(f,patch)=>f.storage.updateCustomer(f.ids.mine,lead=>({...lead,...patch(lead)}));
  for (const [name,change] of [
    ['关闭',f=>{f.sourceEnv.DSH_SALES_PRIVATE_REVIEW='0';}],
    ['移出名单',f=>{f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_EMPLOYEES=f.people.peer;}],
    ['转交',f=>changeLead(f,()=>({owner:{id:f.people.peer}}))],
    ['移交历史',f=>changeLead(f,l=>({events:[...l.events,{type:'handoff',at:new Date(f.now()).toISOString(),toOwner:l.owner}]}))],
    ['勿扰',f=>changeLead(f,l=>({crmV2:{...l.crmV2,contactRestricted:true}}))],
    ['结案',f=>changeLead(f,()=>({queueOverride:'closed'}))],
    ['解绑',(f,job)=>write(f,db=>db.prepare("UPDATE employee_wecom_accounts SET status='unbound' WHERE id=?")
      .run(job.binding_version.split(':')[0]))],
    ['改主号',f=>f.accounts.directory.primaryWecom(f.people.seller,'seller2',corp)],
    ['任期',f=>write(f,db=>db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(f.people.seller))],
    ['撤凭据',f=>write(f,db=>db.prepare(`INSERT INTO people_events(person_id,type,at,detail)
      VALUES (?,'revoked','now','{"credentialsRevoked":true}')`).run(f.people.seller))],
    ['缺少依赖',(f,job)=>write(f,db=>db.prepare('DELETE FROM sales_private_review_sources WHERE review_id=?').run(job.id))],
    ['幂等维度',f=>write(f,db=>db.exec("UPDATE sales_private_reviews SET rule_version='other'"))],
  ]) await t.test(name,async t=>{
    const f=await setup(t,{multiAccount:true});
    await f.note();
    const job=advanceClaim(f);
    change(f,job);
    assert.equal(f.complete(job),false);
    const row=last(f);
    assert.deepEqual([row.status,row.payload_json,row.lease,row.lease_expires_at],['invalidated',null,null,null]);
  });
});

test('P1-B Tx B 先验租约和购买事项，版本不符不调用附加会话校验',async t=>{
  const f=await setup(t);
  await f.note();
  const job=advanceClaim(f);
  let checks=0, sessions=0;
  const service=createPrivateReviews({...f.reviewOptions,ratingFor(){
    checks++;
    return {active:{id:'new-purchase'}};
  }});
  const input={reviewId:job.id,lease:job.lease,expectedIdempotencyKey:job.idempotency_key,
    status:'ready',payload:secret,verifyLive:()=>{sessions++;return f.proof();}};
  assert.equal(service.completePrivateReview({...input,lease:'wrong'}),false);
  assert.equal(checks,0);
  assert.equal(last(f).status,'running');
  assert.equal(service.completePrivateReview(input),false);
  assert.equal(checks,1);
  assert.equal(sessions,0);
  assert.equal(last(f).invalidated_reason,'version_changed');
});

test('P1-B GET none、ready、403、404、409 不开写事务，仅过时行退出读快照后定向清理一次',async t=>{
  const f=await setup(t);
  // Core initializes a separate workbench after the fixture seeds its data.
  const storage=initializeWorkbench(dirname(f.storage.filename));
  const db=storage.open();
  const original=storage.transaction;
  const writes=t.mock.method(storage,'transaction',(...args)=>{
    assert.equal(db.isTransaction,false);
    return original(...args);
  });
  assert.deepEqual(await (await f.read()).json(),none);
  assert.equal((await f.read('peer')).status,403);
  assert.equal((await f.read('seller',f.ids.restricted)).status,409);
  f.sourceEnv.DSH_SALES_PRIVATE_REVIEW='0';
  assert.equal((await f.read()).status,404);
  Object.assign(f.sourceEnv,on);
  assert.equal(writes.mock.callCount(),0);
  await f.note();
  const job=advanceClaim(f);
  assert.ok(f.complete(job));
  writes.mock.resetCalls();
  const writer=new DatabaseSync(f.storage.filename);
  try {
    writer.exec('BEGIN IMMEDIATE');
    assert.deepEqual(await (await f.read()).json(),{...none,status:'ready',payload:secret});
  } finally { writer.close(); }
  assert.equal(writes.mock.callCount(),0);
  write(f,db=>db.prepare('DELETE FROM sales_private_review_sources WHERE review_id=?').run(job.id));
  writes.mock.resetCalls();
  assert.deepEqual(await (await f.read()).json(),none);
  assert.equal(writes.mock.callCount(),1);
  const row=last(f);
  assert.deepEqual([row.id,row.status,row.invalidated_reason,row.payload_json],[job.id,'invalidated','version_changed',null]);
  assert.deepEqual(await (await f.read()).json(),none);
  assert.equal(writes.mock.callCount(),1);
});

test('P1-B 只读库同一快照内两次验电脑票，过时正文隐藏且不写库',async t=>{
  const f=await setup(t);
  await f.note();
  const job=advanceClaim(f);
  assert.ok(f.complete(job,{verifyLive:()=>f.proof()}));
  using db=new DatabaseSync(f.storage.filename,{readOnly:true});
  let checks=0;
  const service=createPrivateReviews({...f.reviewOptions,
    storage:{...f.storage,readOnly:true,read:fn=>fn(db),transaction:()=>assert.fail('只读请求尝试写入')},
    mobileAuth(request){
      assert.equal(db.isTransaction,true);
      assert.equal(f.storage.read(active=>active===db),true);
      checks++;
      return f.reviewOptions.mobileAuth(request);
    }});
  const read=()=>service.readPrivateReview(f.proof(),f.ids.mine);
  assert.deepEqual(read(),{...none,status:'ready',payload:secret});
  assert.equal(db.isTransaction,false);
  write(f,db=>db.prepare('DELETE FROM sales_private_review_sources WHERE review_id=?').run(job.id));
  assert.deepEqual(read(),none);
  assert.equal(db.isTransaction,false);
  db.exec('BEGIN');
  assert.deepEqual(read(),none);
  assert.equal(db.isTransaction,true);
  db.exec('END');
  assert.equal(checks,6);
  assert.equal(last(f).status,'ready');
});

test('P1-B GET 读快照结束后同一队列行合入新材料，不被旧版清理误伤',async t=>{
  const f=await setup(t);
  await f.note();
  const row=last(f);
  const customerId=f.ids.mine;
  f.storage.updateCustomer(customerId,l=>({...l,events:[...l.events,
    {...l.events.find(e=>e.id===row.trigger_source_id),id:'new-paste'}]}));
  const service=createPrivateReviews({...f.reviewOptions,storage:{...f.storage,transaction(work){
    const id=write(f,db=>f.enqueuePrivateReview(db,{kind:'paste',ownerId:f.people.seller,
      customerId,sourceId:'new-paste'}));
    assert.equal(id,row.id);
    return f.storage.transaction(work);
  }}});
  assert.deepEqual(service.readPrivateReview(f.proof(),customerId),none);
  assert.notEqual(last(f).idempotency_key,row.idempotency_key);
  assert.equal(last(f).status,'queued');
  assert.ok(f.complete(advanceClaim(f)));
});

test('P1-B 粘贴入队，过滤手写和未接通，防抖、五分钟合并上界与十二维幂等',async t=>{
  const f=await setup(t);
  await f.note('note');
  await f.note('paste','attempt');
  assert.equal(rows(f).length,0);
  const start=f.now();
  await f.note();
  const first=last(f);
  assert.equal(first.trigger_kind,'paste');
  assert.match(first.binding_version,/^\d+:[a-f0-9]{64}$/);
  assert.equal(first.due_at,start+45000);
  assert.equal(f.claimDuePrivateReview(),null);
  const trigger={kind:'paste',ownerId:f.people.seller,sourceId:first.trigger_source_id,customerId:f.ids.mine};
  assert.equal(write(f,db=>f.enqueuePrivateReview(db,trigger)),first.id);
  assert.equal(reviewKey(first),first.idempotency_key);
  for (const k of ['tenant_key','corp_id','owner_person_id','employment_epoch','customer_id','owner_relation_version',
    'binding_version','purchase_id','material_version_hash','prompt_version','rule_version','knowledge_version'])
    assert.notEqual(reviewKey({...first,[k]:first[k]+'!'}),first.idempotency_key,k);
  for (let i=1;i<=7;i++) {
    f.advance(40000);
    await f.note();
    assert.equal(last(f).due_at,Math.min(start+300000,f.now()+45000));
  }
  assert.equal(rows(f).length,1);
  assert.equal(last(f).id,first.id);
  assert.notEqual(last(f).material_version_hash,first.material_version_hash);
  f.advance(20000);
  const job=f.claimDuePrivateReview();
  assert.equal((await (await f.read()).json()).status,'running');
  assert.equal(f.complete(job),true);
  assert.deepEqual(await (await f.read()).json(),{schemaVersion:1,status:'ready',payload:secret});
  await f.note();
  assert.deepEqual(rows(f).map(r=>r.status),['stale','queued']);
  assert.equal(rows(f)[0].payload_json,null);
  assert.deepEqual(await (await f.read()).json(),{schemaVersion:1,status:'queued'});
});

test('P1-B 网关只匹配 GET，拒绝附加路径、查询和 GET 正文',async t=>{
  const f=await setup(t),url=path(f.ids.mine);
  assert.equal(desktopSalesRoute(url,'GET').mobile,true);
  assert.equal(desktopSalesRoute(url,'POST'),null);
  assert.equal(desktopSalesRoute(url+'/extra','GET'),null);
  assert.equal((await f.send(url,f.cookies.seller,{}, {token:f.tokens.seller})).status,405);
  const bad=await f.send(url+'?id=',f.cookies.seller,undefined,{token:f.tokens.seller});
  assert.equal(bad.status,400);
  assert.equal((await bad.json()).code,'INVALID_ARGUMENT');
  for (const headers of [{'content-length':2},{'transfer-encoding':'chunked'}]) {
    const status=await new Promise((resolve,reject)=>{
      const req=request(new URL(url,f.root),{method:'GET',headers},res=>{res.resume();resolve(res.statusCode);});
      req.on('error',reject);
      req.end('{}');
    });
    assert.equal(status,400);
  }
});

test('P1-B 入队失败只回滚私表保存点，主业务提交且旧正文因新材料自动隐藏',async t=>{
  const f=await setup(t);
  await f.note();
  assert.ok(f.complete(advanceClaim(f)));
  write(f,db=>db.exec(`CREATE TRIGGER reject_review BEFORE INSERT ON sales_private_review_sources
    BEGIN SELECT RAISE(ABORT,'synthetic'); END;`));
  await f.note();
  assert.equal(f.storage.getCustomer(f.ids.mine).body.events.filter(e=>e.source==='paste').length,2);
  assert.equal(rows(f).length,1);
  assert.equal(last(f).status,'ready');
  assert.deepEqual(await (await f.read()).json(),none);
  assert.equal(last(f).status,'invalidated');
  assert.equal(last(f).payload_json,null);
});

test('P1-B A→B→A 任期不复活，转交中的结果不能写回，归属版本随移交历史变化',async t=>{
  const f=await setup(t);
  await f.note();
  const job=advanceClaim(f);
  const transfer=role=>f.storage.updateCustomer(f.ids.mine,lead=>{
    const owner={id:f.people[role]};
    return {...lead,owner,events:[{id:role,type:'handoff',at:new Date(f.now()).toISOString(),
      fromOwner:lead.owner,toOwner:owner},...lead.events]};
  });
  transfer('peer');
  assert.equal(last(f).invalidated_reason,'customer_changed');
  transfer('seller');
  assert.equal(f.complete(job),false);
  assert.deepEqual(await (await f.read()).json(),none);
  assert.throws(()=>write(f,db=>db.exec("UPDATE sales_private_reviews SET status='ready'")),/invalidated/);
  await f.note();
  assert.notEqual(last(f).owner_relation_version,job.owner_relation_version);
  assert.equal(rows(f)[0].status,'invalidated');
  write(f,db=>db.prepare('DELETE FROM customers WHERE id=?').run(f.ids.mine));
  assert.equal(rows(f).length,0);
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM sales_private_review_sources').get().n),0);
});

test('P1-B 离职、停用、销售资格、任期、凭据和工作号撤销均同事务擦除，恢复不复活',async t=>{
  const f=await setup(t,{multiAccount:true});
  const owner=f.people.seller;
  for (const [table,bad,back] of [
    ['people',"status='disabled'","status='active'"],
    ['people','roster_dismissed=1','roster_dismissed=0'],
    ['people','sales_removed=1','sales_removed=0'],
    ['people','sales_epoch=sales_epoch+1','sales_epoch=sales_epoch-1'],
    ['people',"feishu_tenant='elsewhere'","feishu_tenant='synthetic-sales'"],
    ['employee_wecom_accounts',"status='unbound'","status='active'"],
    ['employee_wecom_accounts',"binding_status='mismatch'","binding_status='verified'"],
    ['employee_wecom_accounts',"user_id='other'","user_id='seller'"],
    ['people_events'],
  ]) {
    await f.note();
    const job=advanceClaim(f);
    assert.ok(f.complete(job));
    write(f,db=>{
      const id=table==='people'?owner:Number(job.binding_version.split(':')[0]);
      if (table==='people_events') db.prepare(`INSERT INTO people_events(person_id,type,at,detail)
        VALUES (?,'revoked','now','{"credentialsRevoked":true}')`).run(owner);
      else db.prepare('UPDATE '+table+' SET '+bad+' WHERE id=?').run(id);
      const row=last(f);
      assert.deepEqual([row.status,row.payload_json,row.lease,row.lease_expires_at],['invalidated',null,null,null]);
      if (back) db.prepare('UPDATE '+table+' SET '+back+' WHERE id=?').run(id);
    });
    assert.equal(last(f).status,'invalidated');
    if (back) assert.deepEqual(await (await f.read()).json(),none);
  }
});

test('P1-B 租约抢占、退避、耗尽、错误键、来源删除、关停、本人票与勿扰拒绝迟到结果',async t=>{
  const f=await setup(t);
  await f.note();
  const first=advanceClaim(f);
  assert.equal(f.complete(first,{expectedIdempotencyKey:'other'}),false);
  assert.equal(f.complete(first,{lease:'other'}),false);
  assert.equal(f.claimDuePrivateReview(),null);
  f.advance(60000);
  assert.equal(f.complete(first),false);
  const next=f.claimDuePrivateReview();
  assert.notEqual(next.lease,first.lease);
  assert.equal(f.complete(first),false);
  assert.ok(f.failPrivateReview({reviewId:next.id,lease:next.lease,error:new Error('私密内容'),retryAfterMs:5000}));
  assert.equal(last(f).last_error,'worker_error');
  assert.equal(f.claimDuePrivateReview(),null);
  f.advance(5000);
  assert.equal(f.claimDuePrivateReview().attempts,3);
  f.advance(60000);
  assert.equal(f.claimDuePrivateReview(),null);
  assert.equal(last(f).status,'failed');
  for (const change of ['source','off','peer','phone','parent','boolean','false','throw','async','promise','stop']) {
    await f.note();
    const job=advanceClaim(f);
    let verifyLive=()=>f.proof();
    if (change==='source') f.storage.updateCustomer(f.ids.mine,l=>({...l,events:l.events.filter(e=>e.id!==job.trigger_source_id)}));
    if (change==='off') f.sourceEnv.DSH_SALES_PRIVATE_REVIEW='0';
    if (change==='peer') verifyLive=()=>f.proof('peer');
    if (change==='phone') {
      const token=f.mobileToken();
      verifyLive=()=>new Request(f.origin,{headers:{cookie:f.cookies.seller,authorization:'Bearer '+token}});
    }
    if (change==='parent') verifyLive=()=>f.proof('seller',f.cookies.peer);
    if (change==='boolean') verifyLive=()=>true;
    if (change==='false') verifyLive=()=>false;
    if (change==='throw') verifyLive=()=>{throw new Error('verification failed');};
    if (change==='async') verifyLive=async()=>f.proof();
    if (change==='promise') verifyLive=()=>Promise.resolve(f.proof());
    if (change==='stop') f.storage.updateCustomer(f.ids.mine,l=>({...l,crmV2:{...l.crmV2,contactRestricted:true}}));
    assert.equal(f.complete(job,{verifyLive}),false,change);
    if (['async','promise'].includes(change)) assert.equal(last(f).invalidated_reason,'invalid_session');
    Object.assign(f.sourceEnv,on);
    assert.equal(last(f).status,'invalidated',change);
    assert.equal(last(f).payload_json,null);
  }
});

test('P1-B 独立日限和每户限额耗尽后，主动军师仍有完整 30 次，自然日重置并清理旧计数',async t=>{
  const f=await setup(t,{startAt:Date.parse('2026-12-24T13:59:59Z')});
  const actor={ realActorId:f.people.seller,assertCurrent:()=>f.people.seller };
  const budget=createMobileAiBudget({storage:f.storage,now:f.now,mobileAi:{enabled:true}});
  const quota={status:429,code:'AI_QUOTA_EXCEEDED'};
  const review=(customerId='first')=>budget.run(actor,()=>1,{category:'private_review',customerId});
  for (let i=0;i<3;i++) await review();
  f.advance(2000);
  await assert.rejects(review(),quota);
  for (let i=0;i<9;i++) await review('other'+i);
  await assert.rejects(review('another'),quota);
  for (let i=0;i<30;i++) assert.equal(await budget.run(actor,()=>1),1);
  await assert.rejects(budget.run(actor,()=>1),quota);
  f.advance(7200000);
  await review();
  await budget.run(actor,()=>1);
  f.advance(8*86400000);
  await review();
  assert.equal(f.storage.read(db=>db.prepare("SELECT count(*) n FROM documents WHERE namespace='private-review-daily-usage'").get().n),2);
  const disabled=createMobileAiBudget({storage:f.storage,now:f.now,mobileAi:{enabled:true},privateReviewAvailable:()=>false});
  await assert.rejects(disabled.run(actor,()=>assert.fail(),{category:'private_review',customerId:'a'}),{code:'AI_DISABLED'});
});

test('P1-B 真实截图确认、共享去重批次撤销与单条证据撤销，私评全程不写公共业务',async t=>{
  const f=await setup(t);
  const db=f.storage.open();
  const customerId=f.ids.mine,personId=f.people.seller;
  const bindingId=db.prepare("SELECT id FROM employee_wecom_accounts WHERE employee_id=?").get(personId).id;
  const actor={tenantId:tenant,corpId:corp,customerId,personId,bindingId};
  const evidence=createEvidenceStore(db,{now:f.now});
  const customer=f.storage.getCustomer(customerId).body;
  let triggers=0;
  const shots=createScreenshotService({db,now:f.now,evidenceStore:evidence,assertCanWrite:()=>customer,
    parseWithVlm:()=>({chatPartnerTitle:customer.name,messages:[{direction:'incoming',content:'客户本人原话'}]}),
    enqueuePrivateReview(...args){ triggers++; return f.enqueuePrivateReview(...args); }});
  const upload=async()=>({...actor,pendingBatchId:(await shots.upload({...actor,customer,
    files:[Buffer.from('89504e470d0a1a0a01','hex')],forceRecognize:true})).pendingBatchId});
  const a=await upload(),b=await upload();
  assert.equal(rows(f).length,0);
  const publicState=()=>({
    docs:db.prepare(`SELECT * FROM documents WHERE namespace LIKE '%followup%' OR namespace LIKE '%feishu%'`).all(),
    audit:db.prepare('SELECT * FROM customer_view_audit').all(),
    customer:f.storage.getCustomer(customerId),
  });
  const before=publicState();
  assert.equal(before.docs.filter(d=>d.namespace.startsWith('customer-followup') || d.namespace==='followup_submissions').length,0);
  assert.equal(before.audit.length,0);
  assert.equal((await shots.confirm(a)).insertedCount,1);
  assert.equal(last(f).trigger_source_id,a.pendingBatchId);
  const first=advanceClaim(f);
  assert.equal((await shots.confirm(b)).insertedCount,0);
  assert.equal(triggers,1);
  assert.equal(rows(f).length,1);
  const refs=db.prepare('SELECT * FROM sales_private_review_sources ORDER BY source_kind').all();
  assert.deepEqual(refs.map(r=>r.source_kind),['evidence_message','screenshot_batch']);
  assert.equal(refs[1].source_id,a.pendingBatchId);
  assert.equal(evidence.revokeByBatchId({...actor,batchId:a.pendingBatchId}),0);
  assert.equal(db.prepare('SELECT revoked_at FROM evidence_messages').get().revoked_at,null);
  assert.equal(last(f).status,'invalidated');
  assert.equal(f.complete(first),false);
  assert.deepEqual(await (await f.read()).json(),none);
  const id=f.enqueuePrivateReview(db,{kind:'screenshot',sourceId:b.pendingBatchId,customerId,ownerId:personId,bindingId});
  assert.ok(id);
  const second=advanceClaim(f);
  assert.ok(f.complete(second));
  assert.deepEqual(await (await f.read()).json(),{schemaVersion:1,status:'ready',payload:secret});
  assert.deepEqual(publicState(),before);
  db.prepare("UPDATE evidence_messages SET native_id='native' WHERE id=?").run(refs[0].source_id);
  assert.equal(evidence.revokeByNativeId({tenantId:tenant,corpId:corp,source:'screenshot_vlm',nativeId:'native'}),1);
  assert.equal(last(f).status,'invalidated');
  assert.equal(last(f).payload_json,null);
  assert.deepEqual(await (await f.read()).json(),none);
});

async function confirmSpeakers(f,material,commitAudio) {
  const scope={tenantId:tenant,corpId:corp,customerId:f.ids.mine};
  const args={db:f.storage.open(),scope,actor:f.people.seller,storage:f.storage,now:f.now,commitAudio,
    authorize:()=>f.storage.getCustomer(f.ids.mine).body,queue(){},enqueuePrivateReview:f.enqueuePrivateReview};
  const preview=await speakerReview({...args,input:{action:'preview',...material}});
  return speakerReview({...args,input:{action:'confirm',...material,token:preview.token,version:preview.version,
    ...packSpeakers(preview.lines),occurredAt:new Date(f.now()).toISOString()}});
}

test('P1-B MD 首次确认和说话人修订，旧任务原子作废，删除源后读时失效',async t=>{
  const f=await setup(t);
  const {recordingId}=await confirmSpeakers(f,{markdown:'甲：你好\n乙：谢谢'});
  assert.equal(last(f).trigger_kind,'markdown');
  const job=advanceClaim(f);
  await confirmSpeakers(f,{recordingId});
  assert.deepEqual(rows(f).map(r=>r.status),['invalidated','queued']);
  assert.equal(f.complete(job),false);
  assert.ok(f.complete(advanceClaim(f)));
  write(f,db=>db.prepare('DELETE FROM transcript_materials WHERE id=?').run(recordingId));
  assert.deepEqual(await (await f.read()).json(),none);
  assert.equal(last(f).status,'invalidated');
});

test('P1-B ASR 完成、人工纠错、录音说话人核对与撤销逐版联动，勿扰不入队',async t=>{
  const f=await setup(t);
  const {storage,now,people}=f;
  const getLead=id=>storage.getCustomer(id).body;
  const audio=createRecordings({storage,now,getLead,tenantFor:()=>tenant,enqueuePrivateReview:f.enqueuePrivateReview});
  const segments=[{startSec:1,endSec:4,speaker:'客户',text:'我想了解一下课程安排'},
    {startSec:5,endSec:8,speaker:'销售',text:'好的，您想了解什么课程？'}];
  const finish=(customerId,id)=>{
    const occurredAt=new Date(now()).toISOString();
    write(f,db=>{
      const row={id,customerId,tenant,occurredAt,duration:12,uploadedAt:occurredAt,
        uploadedBy:people.seller,transcriptVersion:0,state:'queued'};
      db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)').run(id,customerId,tenant,id,occurredAt,JSON.stringify(row));
      db.prepare(`INSERT INTO audio_transcription_jobs VALUES(?,?,1,'running','test',?,1,?,NULL)`)
        .run(id,customerId,now()+60000,now());
    });
    audio.finish({recordingId:id,customerId,version:1,handle:'test'},{segments});
  };
  finish(f.ids.restricted,'restricted');
  assert.equal(rows(f).length,0);
  finish(f.ids.mine,'audio1');
  const act=(action,version)=>audio.handle(new Request(f.origin+'/?customerId='+f.ids.mine+'&recordingId=audio1',
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,version,segments,reason:'合成测试'})}),
    people.seller,tenant);
  assert.equal(last(f).trigger_kind,'recording');
  const job=advanceClaim(f);
  await act('correct',1);
  assert.equal(f.complete(job),false);
  assert.deepEqual(rows(f).map(r=>r.status),['invalidated','queued']);
  const corrected=advanceClaim(f);
  await confirmSpeakers(f,{recordingId:'audio1'},audio.commitSpeakers);
  assert.equal(f.complete(corrected),false);
  assert.deepEqual(rows(f).map(r=>r.status),['invalidated','invalidated','queued']);
  const latest=advanceClaim(f);
  await act('revoke',3);
  assert.equal(last(f).status,'invalidated');
  assert.equal(f.complete(latest),false);
});

test('P1-B 销售独立网关仅转发无参数无正文的 GET 和原登录证明',async t=>{
  const origin=new URL('https://sales.example.test');
  const url=path('WECOM-private');
  const cookie='sales_workbench='+'a'.repeat(32);
  const authorization='Bearer dsh_m_'+'b'.repeat(43);
  let forwarded=0;
  const server=createSalesGateway({readConfig:()=>({origin}),fetchImpl:async (target,init)=>{
    forwarded++;
    assert.equal(init.headers.get('cookie'),cookie);
    assert.equal(init.headers.get('authorization'),authorization);
    assert.equal(init.method,'GET');
    return Response.json(none);
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const send=(method='GET',suffix='',body)=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:server.address().port,path:url+suffix,method,
      headers:{host:origin.host,cookie,authorization,...(body && {'content-length':2})}},res=>{
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error',reject);
    req.end(body);
  });
  assert.equal(await send(),200);
  assert.equal(await send('GET','?owner=other'),400);
  assert.equal(await send('GET','','{}'),400);
  assert.equal(await send('POST'),405);
  assert.equal(await send('GET','/extra'),404);
  assert.equal(forwarded,1);
});

test('P1-B 非独立桌面也不经个人实例，资格撤销后无法读取',async t=>{
  const f=await createSalesFixture(t,{standaloneSales:false});
  Object.assign(f.sourceEnv,on);
  const cookie=f.cookies.seller, person=f.people.seller;
  const sessions=createMobileSessions({storage:f.storage,accounts:f.accounts,now:f.now});
  const parentToken=cookie.split('=')[1];
  const pcSessionKey=f.storage.doc('sales-accounts').get(person).sessions[0].key;
  const {token}=sessions.issue(person,{sessionKind:'sales_wecom',corpId:corp,userId:'seller',origin:'pc',pcSessionKey,parentToken});
  const read=()=>f.send(path(f.ids.mine),cookie,undefined,{token});
  assert.deepEqual(await (await read()).json(),none);
  f.revoke();
  assert.equal((await read()).status,403);
  assert.equal(f.stats.harness,0);
});

test('P1-B 真实销售资格撤销、在途材料新增，以及注销电脑父会话均阻断迟到输出',async t=>{
  const f=await setup(t);
  await f.note();
  const job=advanceClaim(f);
  await f.note();
  assert.equal(f.complete(job),false);
  assert.equal(rows(f)[0].status,'stale');
  const current=advanceClaim(f);
  f.accounts.logout(f.accounts.teamSession(f.cookies.seller,'cli_synthetic',tenant),true);
  assert.equal(f.complete(current,{verifyLive:()=>f.proof()}),false);
  f.cookies.seller=f.cookieFor('seller');
  f.tokens.seller=(await f.issue()).token;
  await f.note();
  const revoked=advanceClaim(f);
  f.revoke();
  assert.equal(last(f).status,'invalidated');
  assert.equal(f.complete(revoked),false);
});

test('P1-B 切换主工作号或从无绑定到绑定，保留其他有效工作号并清除旧版',async t=>{
  const f=await setup(t,{multiAccount:true});
  await f.note();
  assert.ok(f.complete(advanceClaim(f)));
  f.accounts.directory.primaryWecom(f.people.seller,'seller2',corp);
  assert.equal(last(f).status,'invalidated');
  assert.equal(last(f).payload_json,null);
  assert.equal(f.accounts.directory.get(f.people.seller).wecomAccounts.length,2);
  await f.note('paste','note',f.ids.unbound,'unbound');
  const job=advanceClaim(f);
  f.accounts.directory.bind(f.people.unbound,{corpId:corp,userId:'new',name:'新工作号'});
  assert.equal(last(f).status,'invalidated');
  assert.equal(f.complete(job,{verifyLive:()=>f.proof('unbound')}),false);
});

test('P1-B 超窗另起任务，旧租约失败不能改写，在准备阶段后仍按独立限额扣减',async t=>{
  const f=await setup(t);
  await f.note();
  f.advance(300001);
  await f.note();
  assert.deepEqual(rows(f).map(x=>x.status),['stale','queued']);
  const job=advanceClaim(f);
  assert.equal(f.failPrivateReview({reviewId:job.id,lease:'wrong'}),false);
  assert.equal(f.failPrivateReview({reviewId:job.id,lease:job.lease,maxAttempts:1}),true);
  assert.equal(last(f).status,'failed');
  const budget=createMobileAiBudget({storage:f.storage,now:f.now,mobileAi:{enabled:true},
    ...privateReviewLimits({DSH_SALES_PRIVATE_REVIEW_DAILY_LIMIT:'1',DSH_SALES_PRIVATE_REVIEW_CUSTOMER_DAILY_LIMIT:'1'})});
  const run=actor=>budget.run({realActorId:actor,assertCurrent:()=>actor},(_,prepared)=>prepared,
    {category:'private_review',customerId:f.ids.mine,prepare:()=>true});
  assert.ok(await run(f.people.seller));
  await assert.rejects(run(f.people.seller),{status:429,code:'AI_QUOTA_EXCEEDED'});
  assert.ok(await run(f.people.peer));
});

test('P1-B 返回前重新核对试点、父票和只读老板标记，评级勿扰同样拦截',async t=>{
  const f=await setup(t);
  await f.note();
  assert.ok(f.complete(advanceClaim(f)));
  for (const change of ['pilot','parent','summary','restricted']) {
    let calls=0;
    const service=createPrivateReviews({...f.reviewOptions,
      ratingFor:()=>({globalStop:change==='restricted' && calls===2}),
      mobileAuth(request){
        const identity=f.reviewOptions.mobileAuth(request);
        if (++calls===2) {
          if (change==='pilot') f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_EMPLOYEES=f.people.peer;
          if (change==='parent') identity.session={...identity.session,pcSessionKey:'other'};
          if (change==='summary') identity.actor={...identity.actor,boardSummaryOnly:true};
        }
        return identity;
      }});
    assert.throws(()=>service.readPrivateReview(f.proof(),f.ids.mine),
      {code:change==='pilot'?'CUSTOMER_NOT_FOUND':change==='restricted'?'CONTACT_RESTRICTED':'MOBILE_SCOPE_FORBIDDEN'});
    assert.equal(calls,2);
    delete f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_EMPLOYEES;
  }
});

test('P1-B 同户来源版本和私表依赖缺失时不返回旧结果，未关联的另一户不受影响',async t=>{
  const f=await setup(t);
  await f.note();
  const first=advanceClaim(f);
  assert.ok(f.complete(first));
  await f.note('paste','note',f.ids.mine2);
  const second=advanceClaim(f);
  assert.ok(f.complete(second));
  write(f,db=>db.prepare('DELETE FROM sales_private_review_sources WHERE review_id=?').run(first.id));
  assert.deepEqual(await (await f.read()).json(),none);
  assert.equal(rows(f)[0].status,'invalidated');
  assert.deepEqual(await (await f.read('seller',f.ids.mine2)).json(),{...none,status:'ready',payload:secret});
  f.storage.updateCustomer(f.ids.mine2,l=>({...l,events:l.events.map(e=>
    e.id===second.trigger_source_id?{...e,revokedAt:new Date(f.now()).toISOString()}:e)}));
  assert.deepEqual(await (await f.read('seller',f.ids.mine2)).json(),none);
  assert.equal(last(f).payload_json,null);
});
