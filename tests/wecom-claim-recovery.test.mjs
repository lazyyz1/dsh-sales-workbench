import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fixture, ref } from './fixtures/wecom-claim.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';

test('R52 模拟事务一提交后退出，关闭数据库并重建服务，由超管重试原单，无重复绑定',async t=>{
  const f=fixture(t);
  const pending=f.bind(await f.authorize());
  assert.equal(pending.status,'bound_pending');
  const {bindingId}=f.order(pending);
  f.restart();
  assert.equal(f.order(pending).status,'bound_pending');
  const done=await f.action('retry',ref(pending));
  assert.equal(done.receipt.bindingId,bindingId);
  assert.equal(done.receipt.transferred,2);
  assert.equal(f.directory.wecomAccounts(f.target.id,{includeUnbound:true}).length,1);
  f.restart();
  const duplicate=await f.action('retry',ref(pending));
  assert.deepEqual(duplicate.receipt,done.receipt);
  assert.equal(f.storage.getCustomer(f.id('x0')).body.events.length,1);
});

test('预计算无 M1 不开空单，扫码后断流保留绑定，重试成功',async t=>{
  const f=fixture(t);
  f.down=true;
  await f.action('prepare',f.input,f.admin,409);
  assert.equal(f.storage.doc('wecom-claim-orders').entries().length,0);
  f.down=false;
  const o=await f.authorize();
  const cb=await f.callback(o);
  f.down=true;
  await cb();
  const retry=f.order(o);
  assert.equal(retry.status,'retryable');
  assert.equal(f.directory.bindingOwner(f.corpId,f.userId).id,f.target.id);
  assert.equal(f.storage.getCustomer(f.id('x0')).owner_id,f.slot.id);
  f.down=false;
  const done=await f.action('retry',ref(retry));
  assert.equal(done.status,'completed');
  assert.equal(done.expiresAt,o.expiresAt);
});

test('M1 实例轮换，即使关系相同也不能重试原授权',async t=>{
  const f=fixture(t);
  const o=f.bind(await f.authorize());
  f.down=true;
  const retry=await f.orders.execute(o);
  f.down=false;
  const db=new DatabaseSync(f.file);
  try { db.exec("UPDATE master_meta SET value='new-instance' WHERE key='instance_epoch'"); }
  finally { db.close(); }
  const stale=await f.action('retry',ref(retry));
  assert.equal(stale.status,'stale');
  await f.action('retry',ref(stale),f.admin,409);
});

test('重复扫码回调及并发重试共享原回执，CAS 不重写交接',async t=>{
  const f=fixture(t);
  const o=await f.authorize();
  const finish=await f.callback(o);
  assert.match((await finish()).headers.get('location'),/result=ok/);
  const before=f.order(o);
  assert.match((await finish()).headers.get('location'),/result=ok/);
  assert.deepEqual(f.order(o),before);
  const g=fixture(t);
  g.scan(true);
  const pending=g.bind(await g.authorize());
  const results=await Promise.all([g.orders.execute(pending),g.orders.execute(pending)]);
  assert.equal(results[0].status,'completed');
  assert.deepEqual(results[0].receipt,results[1].receipt);
  assert.equal(g.storage.getCustomer(g.id('x0')).body.events.length,1);
  assert.equal(g.storage.doc('wecom-claim-receipts').entries().length,1);
});

test('5 分钟证据与 24 小时授权独立，过期停止，关开开关和重启均不续期',async t=>{
  const f=fixture(t);
  const o=await f.authorize();
  f.advance(300001);
  const retry=await f.orders.execute(f.bind(o));
  assert.equal(retry.status,'retryable');
  assert.equal(retry.expiresAt,o.expiresAt);
  f.advance(24*60*60_000-300001);
  f.relogin();
  f.scan();
  const expired=await f.action('retry',ref(retry));
  assert.equal(expired.status,'expired');
  f.restart();
  await f.action('retry',ref(expired),f.admin,409);
  assert.equal(f.order(o).expiresAt,o.expiresAt);
  assert.equal(f.storage.getCustomer(f.id('x0')).owner_id,f.slot.id);
});

test('R50/R60 关闭开关停止待执行，恢复后已取消的订单不能复活，普通绑定可用',async t=>{
  const f=fixture(t);
  const o=f.bind(await f.authorize());
  f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM='0';
  await f.action('retry',ref(o),f.admin,404);
  assert.equal(f.order(o).status,'bound_pending');
  f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM='1';
  const cancelled=await f.action('cancel',ref(o));
  assert.equal(cancelled.status,'cancelled');
  f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM='0';
  f.restart();
  f.directory.bind(f.other.id,{corpId:f.corpId,userId:'regular'});
  f.env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM='1';
  await f.action('retry',ref(cancelled),f.admin,409);
  assert.equal(f.order(o).status,'cancelled');
});

for (const cause of ['employee','authorizer','delete_user','rebind']) test('撤权优先，订单失效 '+cause,async t=>{
  const f=fixture(t);
  const o=await f.authorize();
  if(cause==='delete_user'){
    const service=createOffboarding({storage:f.storage,accounts:f.accounts,tenant:()=>f.tenantKey,now:f.now,
      rolesFor:p=>f.accounts.officeRolesFor(p),settings:{get:()=>null}});
    service.wecomDeleted({corpId:f.corpId,memberId:f.userId,id:'delete',occurred:f.now()/1000});
  } else if(cause==='rebind'){
    f.bind(o);
    f.directory.bind(f.target.id,{corpId:f.corpId,userId:'backup'});
    f.directory.unbindWecom(f.target.id,f.userId,f.corpId);
    f.directory.bind(f.target.id,f.profile);
  } else f.directory.offboard(cause==='employee'?f.target.id:f.admin.id,null,'offboarding-revoke',{source:'feishu-event'});
  f.restart();
  const dead=f.order(o);
  assert.equal(dead.status,'superseded');
  await assert.rejects(f.orders.execute(ref(dead)),{status:409});
  assert.equal(f.storage.getCustomer(f.id('x0')).owner_id,f.slot.id);
});

test('提交前最后一次本地复核失败回滚整批、审计和回执，保留首事务绑定',async t=>{
  const f=fixture(t);
  const pending=f.bind(await f.authorize());
  let writes=0;
  f.storage.setCustomerWriteHook((_,next)=>{
    if (++writes===2) f.down=true;
    return next;
  });
  const result=await f.orders.execute(pending);
  assert.equal(writes,2);
  assert.equal(result.status,'retryable');
  assert.equal(f.directory.unclaimed(f.corpId)[0].customerCount,2);
  assert.equal(f.storage.doc('wecom-claim-receipts').get(pending.id),undefined);
  for(const id of f.ids) assert.equal(f.storage.getCustomer(f.id(id)).body.events.length,0);
  assert.equal(f.storage.read(db=>db.prepare("SELECT COUNT(*) n FROM people_events WHERE type='wecom-claim'").get().n),0);
  f.down=false;
  assert.equal((await f.orders.execute(result)).receipt.transferred,2);
});

test('扫码前过期记录为 expired，重新开启仍拒绝旧单，释放普通入口',async t=>{
  const f=fixture(t);
  const o=await f.authorize();
  f.advance(24*60*60_000);
  f.relogin();
  await f.call('wecom/start',{claim:ref(o)},f.target,409);
  assert.equal(f.order(o).status,'expired');
  f.restart();
  f.directory.bind(f.other.id,f.profile);
  await f.call('wecom/start',{claim:ref(o)},f.target,409);
});

test('扫码发起后登录注销、超管降权或接待保护启用均不写绑定',async t=>{
  for(const change of ['logout','demote','pilot']) {
    const f=fixture(t);
    const o=await f.authorize();
    const finish=await f.callback(o);
    if(change==='logout') f.accounts.logout(f.target.session,true);
    if(change==='demote') f.office.employeeRoles[f.admin.id].sales='sales';
    if(change==='pilot') f.office.singleReception={guardOnly:true};
    assert.match((await finish()).headers.get('location'),/result=error/);
    assert.equal(f.directory.bindingOwner(f.corpId,f.userId),undefined);
  }
});
