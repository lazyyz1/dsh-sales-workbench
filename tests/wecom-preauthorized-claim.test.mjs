import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, ref } from './fixtures/wecom-claim.mjs';
import { ensureIntakeFacts, recordIntakeFact } from '../sales-inbox/modules/intake-master/facts.mjs';
import { receptionIntakeStorage } from '../sales-inbox/core/reception-intake.mjs';
import { handoffCustomer } from '../sales-inbox/core/customer-handoff.mjs';

test('仅严格 1 开启，销售超管、单号保护、普通预览与浏览器字段白名单',async t=>{
  const f=fixture(t);
  for (const flag of [undefined,'0','true',1]) {
    f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM=flag;
    await f.action('prepare',f.input,f.admin,404);
  }
  f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM='1';
  await f.action('prepare',f.input,f.other,403);
  await f.action('prepare',{...f.input,customers:[]},f.admin,400);
  await f.call('admin/unclaimed/preview',{...f.input,skipBindingCheck:true},f.admin,409);
  f.office.salesGovernance={tenantKey:f.tenantKey};
  for (const key of ['enabled','guardOnly']) {
    f.office.singleReception={[key]:true,employeeIds:[f.other.id]};
    await f.action('prepare',f.input,f.admin,409);
  }
  assert.equal(f.storage.doc('wecom-claim-orders').entries().length,0);
});

test('R49 一次指定和扫码，真实绑定、静默交接、档案待核及空队列清理',async t=>{
  const f=fixture(t);
  const p=await f.prepare();
  assert.equal(p.eligible,2);
  assert.equal(p.customers,undefined);
  const o=await f.action('authorize',ref(p));
  assert.equal((await f.call('me',undefined,f.target)).wecomClaims[0].id,o.id);
  assert.deepEqual((await f.call('me',undefined,f.other)).wecomClaims,[]);
  await f.call('wecom/start',{claim:ref(o)},f.other,403);
  const wrong=await f.callback(o,'wrong');
  assert.match((await wrong()).headers.get('location'),/result=error/);
  const finish=await f.callback(o);
  assert.match((await finish('')).headers.get('location'),/result=error/);
  const result=await finish();
  assert.match(result.headers.get('location'),/result=ok/);
  const done=f.order(o);
  assert.equal(done.status,'completed');
  assert.equal(done.receipt.transferred,2);
  assert.ok(done.bindingId);
  assert.equal(done.version,4);
  assert.equal(f.directory.unclaimed(f.corpId).length,0);
  for(const external of f.ids) {
    const {body,version}=f.storage.getCustomer(f.id(external));
    assert.equal(version,done.customers.find(c=>c.customerId===body.id).customerVersion+1);
    assert.equal(body.owner.id,f.target.id);
    assert.equal(body.wecomOwnerId,f.target.id);
    assert.equal(body.initialOwnerId,f.slot.id);
    assert.equal(body.archiveReview.claimEventId,body.events[0].id);
    assert.equal(body.events[0].handoffKind,'account-inventory-claim');
    assert.equal(body.events[0].fromOwner.id,f.slot.id);
  }
  assert.equal((await f.call('me',undefined,f.target)).wecomClaims[0].transferred,2);
  assert.deepEqual(f.calls.map(x=>x.split('/').at(-1)),['gettoken','getuserinfo','get','getuserinfo','get']);
});

test('R51 整包超过 100 户仍严格冻结，新进线留在队列',async t=>{
  const f=fixture(t,101);
  const o=await f.authorize();
  f.add('extra');
  f.scan();
  const result=await f.orders.execute(f.bind(o));
  assert.equal(result.receipt.transferred,101);
  assert.equal(f.storage.getCustomer(f.id('extra')).owner_id,f.slot.id);
  assert.equal(f.directory.unclaimed(f.corpId)[0].customerCount,1);
});

test('排除成交、人工交接、清理风险、暂停接待和在途截图，逐户保留队列',async t=>{
  const f=fixture(t,7);
  f.storage.doc('customer-deals').set('deal',{customerId:f.id('x0'),status:'confirmed'});
  f.storage.doc('sales-active-handovers').set('move',{customerId:f.id('x1'),state:'pending'});
  f.storage.updateCustomer(f.id('x2'),c=>({...c,cleanupRisk:true}));
  f.storage.updateCustomer(f.id('x3'),c=>({...c,wecom:{...c.wecom,pausedBindingId:42}}));
  f.storage.transaction(()=>f.storage.read(db=>{
    db.exec('CREATE TABLE IF NOT EXISTS screenshot_jobs(customer_id,state); CREATE TABLE IF NOT EXISTS pending_screenshot_batches(customer_id,confirmed_at,expires_at)');
    db.prepare("INSERT INTO screenshot_jobs(customer_id,state) VALUES (?,'running')").run(f.id('x4'));
    db.prepare('INSERT INTO pending_screenshot_batches(customer_id,expires_at) VALUES (?,?)').run(f.id('x5'),f.now()+60000);
  }));
  const o=await f.authorize();
  assert.deepEqual(o.breakdown,{deal:1,handover:1,cleanup:1,paused:1,screenshot:2,evidence:0});
  assert.equal((await f.orders.execute(f.bind(o))).receipt.transferred,1);
  assert.equal(f.directory.unclaimed(f.corpId)[0].customerCount,6);
});

for(const cause of ['second follower','handover','archive','plan','owner']) test('整包暂停并重新授权 '+cause,async t=>{
  const f=fixture(t);
  const o=await f.authorize();
  const id=f.id('x0');
  if(cause==='second follower') f.scan(false,{second:['x0']});
  if(cause==='handover') f.storage.doc('sales-active-handovers').set('h',{customerId:id,state:'pending'});
  if(cause==='archive') f.storage.doc('customer-followup-bindings').set(id+'|v1',{name:'changed'});
  if(cause==='plan') f.storage.doc('a-followup-plans-v1').set(JSON.stringify([f.tenantKey,f.corpId,id]),[]);
  if(cause==='owner') f.storage.updateCustomer(id,c=>({...c,owner:{id:f.other.id,name:'other'}}));
  const stale=await f.orders.execute(f.bind(o));
  assert.equal(stale.status,'stale');
  assert.equal(f.storage.getCustomer(f.id('x1')).owner_id,f.slot.id);
  const next=await f.action('prepare',ref(stale));
  const done=await f.action('authorize',ref(next));
  assert.equal(done.status,'completed');
  assert.equal(done.receipt.bindingId,f.order(o).bindingId);
  assert.equal(f.order(o).replacedBy,done.id);
  await f.action('prepare',ref(f.order(o)),f.admin,409);
  assert.equal(done.receipt.transferred,['archive','plan'].includes(cause)?2:1);
});

test('84061 事务外完整分页，执行阶段部分超时不能缩包，增加接待人整包暂停',async t=>{
  const f=fixture(t);
  f.scan(true);
  const pending=f.bind(await f.authorize());
  f.fail='x0';
  const retry=await f.orders.execute(pending);
  assert.equal(retry.status,'retryable');
  assert.equal(f.storage.getCustomer(f.id('x1')).owner_id,f.slot.id);
  f.fail=null;
  f.second='x1';
  assert.equal((await f.orders.execute(retry)).status,'stale');
  assert.ok(f.calls.filter(x=>x.endsWith('/externalcontact/get')).length>=14);
});

test('R53 手机、旧扫码、手选、管理员和目标本人均无法伪造授权凭据',async t=>{
  const f=fixture(t);
  const o=await f.authorize();
  for(const who of [f.target,f.other]) {
    const identity={...f.profile,claim:o,orderId:o.id,version:o.version};
    for(const options of [{},{admin:true,actorId:f.admin.id},{bindingStatus:'pending-verify'},{orderId:o.id}])
      assert.throws(()=>f.directory.bind(who.id,identity,options),{status:409});
    assert.throws(()=>f.accounts.linkWeCom(who.session,identity),{status:409});
  }
  assert.equal(f.directory.bindingOwner(f.corpId,f.userId),undefined);
  assert.equal(f.order(o).status,'authorized');
});

test('R54 绑定前、暂定及冲突时间留队，绑定后新客正常归属，关开关仍保护',async t=>{
  const f=fixture(t);
  await f.orders.execute(f.bind(await f.authorize()));
  f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM='0';
  const host=receptionIntakeStorage(f.storage,f.accounts,f.office);
  f.storage.transaction(()=>f.storage.read(db=>{
    ensureIntakeFacts(db);
    for(const [seq,kind] of ['before','after','provisional','conflict'].entries()) {
      const enteredAt=new Date(f.now()+(seq?1000:-1000)).toISOString();
      const customerId=f.id(kind);
      const event={eventKey:kind,corpId:f.corpId,customerId,followUserId:f.userId,relationEpoch:1,type:'added',
        stateChanged:true,occurredAt:enteredAt,enteredAt,seq:seq+1,eventVersion:2,instanceEpoch:'local',
        addWay:16,ledgerAddWay:kind==='conflict'?2:16,timeProvisional:kind==='provisional'};
      recordIntakeFact(db,f.tenantKey,event,f.target.id,enteredAt);
      host.insertCustomer({id:customerId,owner:{id:f.target.id},tenantKey:f.tenantKey,enteredAt,
        wecom:{corpId:f.corpId,externalId:kind,memberId:f.userId}});
      assert.equal(f.storage.getCustomer(customerId).owner_id,kind==='after'?f.target.id:f.slot.id);
    }
  }));
});

test('R55 第二事务复验原超管资格',async t=>{
  const f=fixture(t);
  const o=f.bind(await f.authorize());
  f.office.employeeRoles[f.admin.id].sales='sales';
  assert.equal((await f.orders.execute(o)).status,'superseded');
  assert.equal(f.storage.getCustomer(f.id('x0')).owner_id,f.slot.id);
});

test('R58/R59 真实静默交接及连续换号标记在跟进池、4B 和大脑检索一致',async t=>{
  const f=fixture(t,1);
  const done=await f.orders.execute(f.bind(await f.authorize()));
  const id=f.id('x0');
  const file=join(f.folder,'hold.json');
  writeFileSync(file,JSON.stringify({tenant:f.tenantKey,corp:f.corpId,ids:[id],since:'2026-12-01',afterSeq:0}));
  const check=async expected=>{
    const worker=new Worker(new URL('./fixtures/claim-pool-check.mjs',import.meta.url),{
      env:{...process.env,DSH_SALES_WECOM_PREAUTHORIZED_CLAIM:'0',DSH_SALES_FOLLOWUP_HOLD_FILE:file},
      workerData:{card:f.storage.getCustomer(id).body,bindingId:done.receipt.bindingId,expected}});
    await new Promise((resolve,reject)=>{worker.once('error',reject);worker.once('exit',n=>n?reject(Error('worker failed')):resolve())});
  };
  await check(false);
  handoffCustomer({storage:f.storage,lead:f.storage.getCustomer(id).body,person:f.directory.get(f.other.id),
    actor:f.admin,now:f.now,handoffKind:'account-seat-reassign'});
  await check(false);
  f.storage.updateCustomer(id,c=>({...c,events:[{type:'follow',at:new Date(f.now()).toISOString()},...c.events]}));
  await check(true);
});
