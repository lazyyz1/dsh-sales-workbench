import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, ref } from './fixtures/wecom-claim.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { ensureIntakeFacts, recordIntakeFact } from '../sales-inbox/modules/intake-master/facts.mjs';
import { receptionIntakeStorage } from '../sales-inbox/core/reception-intake.mjs';

const path = 'admin/wecom-reassignments';
const flag = 'DSH_SALES_WECOM_SEAT_REASSIGN';
function setup(t) {
  const f = fixture(t,0,'DuanJu_1');
  const {other:wang,target:liu,userId,corpId,tenantKey,directory} = f;
  f.env[flag] = '1';
  const write = fn => f.storage.transaction(()=>f.storage.read(fn));
  const binding = user => f.storage.read(db=>db.prepare("SELECT * FROM employee_wecom_accounts WHERE user_id=? AND status='active'").get(user));
  for (const [p,user] of [[wang,userId],[wang,'yuki'],[liu,'liu-primary']])
    directory.bind(p.id,{corpId,userId:user,name:user});
  const old = binding(userId), yuki = binding('yuki');
  const add = (externalId,extra={}) => {
    const id = f.id(externalId);
    f.storage.insertCustomer({id,tenantKey,name:externalId,crmV2:{stage:'new'},owner:{id:wang.id,name:'王思佳'},events:[],wecomOwnerId:wang.id,
      wecom:{corpId,memberId:userId,externalId,addedMemberId:'original'},...extra});
    return id;
  };
  const first = add('one'), second = add('two',{initialOwnerId:'earlier',wecomOwnerId:''});
  const input = {userId,fromEmployeeId:wang.id,toEmployeeId:liu.id};
  const action = (name,body,who,status)=>f.call(path+'/'+name,body,who,status);
  const prepare = (extra={})=>action('prepare',{...input,...extra});
  const authorize = async (p,extra={})=>action('authorize',{...ref(p),clearCustomAlias:p.clearCustomAlias,...extra});
  const scan = (o,code=userId,who=liu)=>f.callback(o,code,'reassign',who);
  const order = o=>f.storage.doc('wecom-seat-reassignments').get(o.id);
  const alias = ()=>f.storage.read(db=>db.prepare('SELECT * FROM wecom_account_profiles WHERE corp_id=? AND user_id=?').get(corpId,userId));
  write(db=>db.prepare('INSERT INTO wecom_account_profiles VALUES(?,?,?,?,?,?,?)')
    .run(corpId,userId,'段局助理佳佳',wang.id,'2030-01-01','v1',f.admin.id));
  f.advance(1000);
  return Object.assign(f,{wang,liu,write,binding,old,yuki,add,first,second,input,action,prepare,authorize,scan,order,alias});
}

test('严格开关、超级管理员、试点、角色与浏览器白名单',async t=>{
  const f=setup(t);
  for (const value of [undefined,1,'true','0']) {
    f.env[flag]=value;
    await f.action('prepare',f.input,f.admin,404);
    assert.equal((await f.call('me',undefined,f.liu)).wecomReassignments,undefined);
  }
  f.env[flag]='1';
  await f.action('prepare',f.input,f.other,403);
  await f.action('prepare',{...f.input,toEmployeeId:f.wang.id},f.admin,409);
  for (const extra of [{customers:[]},{handoffKind:'account-seat-reassign'},{clearCustomAlias:1}])
    await f.action('prepare',{...f.input,...extra},f.admin,400);
  f.office.salesGovernance={tenantKey:f.tenantKey};
  for (const key of ['enabled','guardOnly']) {
    f.office.singleReception={[key]:true,employeeIds:[f.wang.id]};
    await f.action('prepare',f.input,f.admin,409);
  }
  delete f.office.singleReception;
  assert.equal((await f.call('admin/employees')).salesSetup.seatReassignment,true);
  assert.ok((await f.call('admin/wecom-directory')).items.some(a=>a.userId===f.userId));
  const p=await f.prepare();
  assert.equal(p.status,'preparing');
  assert.equal(p.clearCustomAlias,false);
  assert.equal(p.customers,undefined);
  await f.action('authorize',{...ref(p),clearCustomAlias:false,transferable:2},f.admin,400);
  await f.action('authorize',{...ref(p),clearCustomAlias:true},f.admin,409);
  const o=await f.authorize(p);
  assert.equal(o.expiresAt,f.now()+24*60*60_000);
  await f.call('wecom/start',{reassign:ref(o),claim:ref(o)},f.liu,400);
  await f.call('wecom/start',{reassign:{...ref(o),userId:f.userId}},f.liu,400);
  await f.call('wecom/start',{reassign:ref(o)},f.wang,403);
  await f.action('cancel',ref(o));
  assert.equal(f.order(o).status,'cancelled');
});

test('王思佳 DuanJu_1 → 刘金花，统一 T、主号、真实撤权及 R57 军师并集，重复回跳不重复交接',async t=>{
  const f=setup(t);
  const {storage,wang,liu,old,yuki,first,second,userId,corpId,tenantKey}=f;
  const bad=f.add('bad',{wecomOwnerId:liu.id});
  const before=storage.getCustomer(bad);
  storage.doc('customer-followup-bindings').set(first+'|doc',{});
  storage.doc('a-followup-plans-v1').set(JSON.stringify([tenantKey,corpId,first]),[{state:'open'},{state:'retry'},{state:'done'}]);
  storage.updateCustomer(second,c=>({...c,nextAt:'2026-12-31'}));
  const sessions=[old,yuki].map(b=>({bindingId:b.id,tokenHash:String(b.id),expiresAt:f.now()+60000}));
  storage.doc('sales-accounts').update(wang.id,row=>({...row,mobileSessions:sessions}));
  const streams=sessions.map(s=>activeStreamsFor(storage,f.now).register({...s,personId:wang.id}));
  t.after(()=>streams.forEach(s=>s.release()));
  f.write(db=>{
    for(const {bindingId} of sessions) db.prepare("INSERT INTO mobile_one_time VALUES(?,'exchange',?,?)")
      .run(String(bindingId),f.now()+60000,JSON.stringify({personId:wang.id,bindingId}));
    const add=db.prepare(`INSERT INTO coach_chat_turns(scope,person_id,binding_id,customer_id,conversation_id,request_key,input_hash,at,body)
      VALUES('sales',?,?,?,'conv',?,'hash',0,'{}')`);
    for(const [b,c,key] of [[old.id,first,'both'],[old.id,null,'binding'],[null,second,'pc'],
      [yuki.id,first,'sibling'],[yuki.id,bad,'unrelated']]) add.run(wang.id,b,c,key);
  });
  const p=await f.prepare();
  assert.deepEqual([p.transferable,p.anomalies,p.activeCustomers,p.historicalHold,p.coachTurns,p.removedCoachTurns,
    p.openPlans,p.archives,p.primary.userId,p.lastAccount,p.customAlias],[2,1,2,0,4,4,3,1,'yuki',false,'段局助理佳佳']);
  await f.action('authorize',{...ref(p),clearCustomAlias:false},f.admin,409);
  const o=await f.authorize(p,{acceptCoachLoss:true});
  const task=(await f.call('me',undefined,liu)).wecomReassignments[0];
  assert.equal(task.id,o.id);
  assert.equal(task.coachTurns,undefined);
  assert.deepEqual((await f.call('me',undefined,wang)).wecomReassignments,[]);
  assert.equal(f.directory.leadOwner(corpId,userId).id,wang.id);
  assert.equal(storage.doc('wecom-takeovers').entries().length,0);
  const wrong=await f.scan(o,'yuki');
  assert.match((await wrong()).headers.get('location'),/result=error/);
  const finish=await f.scan(o);
  f.advance(123);
  const result=await finish();
  assert.match(result.headers.get('location'),/result=ok&reassign=/);
  assert.equal((await finish()).headers.get('location'),result.headers.get('location'));
  const done=f.order(o), T=new Date(f.now()).toISOString(), next=f.binding(userId);
  assert.equal(done.status,'completed');
  assert.deepEqual(done.receipt,{orderId:o.id,effectiveAt:T,oldBindingId:old.id,newBindingId:next.id,transferred:2});
  assert.deepEqual(storage.doc('wecom-seat-reassignment-receipts').get(o.id),done.receipt);
  assert.deepEqual([next.employee_id,next.bound_at,next.binding_status,next.method,next.is_primary],[liu.id,T,'verified','scan',0]);
  const released=storage.read(db=>db.prepare('SELECT * FROM employee_wecom_accounts WHERE id=?').get(old.id));
  assert.deepEqual([released.unbound_at,released.unbind_reason],[T,'在职工作号换人']);
  assert.deepEqual(storage.doc('wecom-binding-origins').get(String(next.id)),{orderId:o.id,kind:'account-seat-reassign'});
  for (const id of [first,second]) {
    const {body,owner_id}=storage.getCustomer(id);
    assert.deepEqual([owner_id,body.owner.id,body.wecomOwnerId,body.initialOwnerId,body.wecom.addedMemberId],
      [liu.id,liu.id,liu.id,id===first?wang.id:'earlier','original']);
    assert.equal(body.events.length,1);
    const [e]=body.events;
    assert.deepEqual([e.at,e.handoffKind,e.fromOwner.id],[T,'account-seat-reassign',wang.id]);
    assert.deepEqual(body.archiveReview,{claimEventId:e.id,ownerId:liu.id,at:T});
  }
  assert.deepEqual(storage.getCustomer(bad),before);
  assert.equal(f.alias().display_name,'段局助理佳佳');
  assert.equal(f.binding('yuki').is_primary,1);
  assert.equal(f.binding('liu-primary').is_primary,1);
  assert.deepEqual(storage.doc('sales-accounts').get(wang.id).mobileSessions,[sessions[1]]);
  assert.deepEqual(streams.map(s=>s.signal.aborted),[true,false]);
  assert.deepEqual(storage.read(db=>db.prepare("SELECT payload->>'$.denial' d FROM mobile_one_time WHERE kind='exchange' ORDER BY digest").all().map(r=>r.d)),
    ['MOBILE_BINDING_REVOKED',null]);
  assert.deepEqual(storage.read(db=>db.prepare('SELECT request_key FROM coach_chat_turns').all().map(r=>r.request_key)),['unrelated']);
});

test('末号及别名须明确确认，别名版本变化整单暂停，重新授权仅清显示名',async t=>{
  const f=setup(t);
  f.directory.unbindWecom(f.wang.id,'yuki',f.corpId);
  const p=await f.prepare({clearCustomAlias:true});
  assert.ok(p.lastAccount);
  await f.action('authorize',{...ref(p),clearCustomAlias:true},f.admin,409);
  const o=await f.authorize(p,{acceptLastAccount:true});
  const finish=await f.scan(o);
  f.write(db=>db.exec("UPDATE wecom_account_profiles SET updated_at='v2'"));
  await finish();
  assert.equal(f.order(o).status,'stale');
  assert.equal(f.binding(f.userId).id,f.old.id);
  assert.equal(f.alias().display_name,'段局助理佳佳');
  const renewed=await f.action('prepare',ref(f.order(o)));
  const again=await f.authorize(renewed,{acceptLastAccount:true});
  await (await f.scan(again))();
  assert.equal(f.order(again).status,'completed');
  assert.equal(f.alias().display_name,null);
  assert.equal(f.alias().deputy_id,f.wang.id);
  assert.equal(f.directory.wecomAccounts(f.wang.id).length,0);
});

test('待确认和识别中截图按原号或客户拦截，扫码后不释放旧号',async t=>{
  const f=setup(t);
  f.write(db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS pending_screenshot_batches(batch_id,person_id,binding_id,tenant_key,corp_id,customer_id,confirmed_at,expires_at);
      CREATE TABLE IF NOT EXISTS screenshot_jobs(batch_id,person_id,binding_id,tenant_key,corp_id,customer_id,state)`);
    db.prepare("INSERT INTO pending_screenshot_batches VALUES ('pc',?,NULL,?,?,?,NULL,?)")
      .run(f.wang.id,f.tenantKey,f.corpId,f.first,f.now()+60000);
  });
  const p=await f.prepare();
  assert.equal(p.pendingScreenshots,1);
  await f.action('authorize',{...ref(p),clearCustomAlias:false},f.admin,409);
  f.write(db=>db.exec('UPDATE pending_screenshot_batches SET confirmed_at=1'));
  const o=await f.authorize(await f.prepare());
  const finish=await f.scan(o);
  f.write(db=>db.prepare("INSERT INTO screenshot_jobs VALUES ('running',?,?,?,?,'unrelated','running')")
    .run(f.wang.id,String(f.old.id),f.tenantKey,f.corpId));
  assert.match((await finish()).headers.get('location'),/result=error&reassign=/);
  assert.equal(f.order(o).status,'stale');
  assert.equal(f.binding(f.userId).id,f.old.id);
  assert.equal(f.storage.getCustomer(f.first).owner_id,f.wang.id);
});

test('预约拒绝普通和管理员抢绑，仍正常接待。新客及档案、计划、客户版本变化整包暂停',async t=>{
  const f=setup(t);
  const o=await f.authorize(await f.prepare());
  const identity={corpId:f.corpId,userId:f.userId,id:o.id,employeeId:f.liu.id,permit:true};
  for (const apply of [()=>f.directory.bind(f.liu.id,identity),()=>f.directory.bind(f.wang.id,identity),
    ()=>f.accounts.linkWeCom(f.liu.session,identity),()=>f.directory.bind(f.admin.id,identity,{admin:true})])
    assert.throws(apply,{status:409});
  await f.action('prepare',f.input,f.admin,409);
  assert.equal(f.directory.leadOwner(f.corpId,f.userId).id,f.wang.id);
  const finish=await f.scan(o);
  const third=f.add('arrival');
  await finish();
  assert.equal(f.order(o).status,'stale');
  for (const change of [
    ()=>f.storage.updateCustomer(f.first,c=>({...c,name:'updated'})),
    ()=>f.storage.doc('customer-followup-bindings').set(f.first+'|doc',{}),
    ()=>f.storage.doc('a-followup-plans-v1').set(JSON.stringify([f.tenantKey,f.corpId,f.first]),[{state:'open'}])]) {
    const next=await f.authorize(await f.prepare());
    change();
    await (await f.scan(next))();
    assert.equal(f.order(next).status,'stale');
    assert.equal(f.binding(f.userId).id,f.old.id);
    for(const id of [f.first,f.second,third]) assert.equal(f.storage.getCustomer(id).owner_id,f.wang.id);
  }
  const last=await f.authorize(await f.prepare());
  f.restart();
  await (await f.scan(last))();
  assert.equal(f.order(last).receipt.transferred,3);
});

test('关开关、超管降权、失效登录、到期、解绑均不能完成旧扫码',async t=>{
  const f=setup(t);
  const o=await f.authorize(await f.prepare());
  const finish=await f.scan(o);
  f.env[flag]='0';
  assert.match((await finish()).headers.get('location'),/result=error/);
  assert.equal(f.binding(f.userId).id,f.old.id);
  f.env[flag]='1';
  const retry=await f.scan(o);
  f.office.employeeRoles[f.admin.id].sales='sales';
  await retry();
  assert.equal(f.order(o).status,'superseded');
  f.office.employeeRoles[f.admin.id].sales='admin';
  const next=await f.authorize(await f.prepare());
  f.advance(24*60*60_000);
  f.relogin();
  await f.call('wecom/start',{reassign:ref(next)},f.liu,409);
  assert.equal(f.order(next).status,'expired');
  const last=await f.authorize(await f.prepare());
  const staleLogin=await f.scan(last);
  f.accounts.logout(f.liu.session,true);
  await staleLogin();
  assert.equal(f.binding(f.userId).id,f.old.id);
  f.directory.unbindWecom(f.wang.id,f.userId,f.corpId);
  assert.equal(f.order(last).status,'superseded');
});

test('移出接手人立即失效，撤权优先于在途扫码',async t=>{
  const f=setup(t);
  const o=await f.authorize(await f.prepare());
  const finish=await f.scan(o);
  f.directory.manage(f.liu.id,f.admin.id,'disable');
  assert.equal(f.order(o).status,'superseded');
  await finish();
  assert.equal(f.binding(f.userId).id,f.old.id);
});

test('任一客户写入失败回滚绑定、批次、别名、军师和会话，原单可重试',async t=>{
  const f=setup(t);
  const stream=activeStreamsFor(f.storage,f.now).register({personId:f.wang.id,bindingId:f.old.id,tokenHash:'test'});
  t.after(()=>stream.release());
  f.write(db=>{
    db.prepare(`INSERT INTO coach_chat_turns(scope,person_id,binding_id,customer_id,conversation_id,request_key,input_hash,at,body)
      VALUES('sales',?,?,?,'conv','key','hash',0,'{}')`).run(f.wang.id,f.old.id,f.first);
    db.exec(`CREATE TRIGGER simulated_failure BEFORE UPDATE ON customers WHEN OLD.id='${[f.first,f.second].sort()[1]}'
      BEGIN SELECT RAISE(ABORT,'test'); END`);
  });
  const o=await f.authorize(await f.prepare({clearCustomAlias:true}),{acceptCoachLoss:true});
  await (await f.scan(o))();
  assert.equal(f.order(o).status,'authorized');
  assert.equal(f.binding(f.userId).id,f.old.id);
  assert.equal(stream.signal.aborted,false);
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM coach_chat_turns').get().n),1);
  assert.equal(f.storage.doc('wecom-seat-reassignment-receipts').entries().length,0);
  for (const id of [f.first,f.second]) assert.deepEqual(f.storage.getCustomer(id).body.events,[]);
  f.write(db=>db.exec('DROP TRIGGER simulated_failure'));
  await (await f.scan(o))();
  assert.equal(f.order(o).status,'completed');
  assert.ok(stream.signal.aborted);
});

test('M1 迟到新卡不归新使用人，T 及之后正常接待',async t=>{
  const f=setup(t);
  const host=receptionIntakeStorage(f.storage,{...f.accounts,claimDatabase:null},f.office,f.env);
  const o=await f.authorize(await f.prepare());
  await (await f.scan(o))();
  f.env[flag]='0';
  f.write(db=>{
    ensureIntakeFacts(db);
    for (const [seq,delta] of [-1000,0,1000].entries()) {
      const externalId='incoming'+seq, customerId=f.id(externalId);
      const enteredAt=new Date(f.now()+delta).toISOString();
      const event={eventKey:externalId,corpId:f.corpId,customerId,followUserId:f.userId,relationEpoch:1,type:'added',
        stateChanged:true,occurredAt:enteredAt,enteredAt,seq:seq+1,eventVersion:2,instanceEpoch:'local',addWay:16};
      recordIntakeFact(db,f.tenantKey,event,f.liu.id,enteredAt);
      host.insertCustomer({id:customerId,owner:{id:f.liu.id},tenantKey:f.tenantKey,enteredAt,
        wecom:{corpId:f.corpId,externalId,memberId:f.userId}});
      assert.equal(f.storage.getCustomer(customerId).owner_id,delta<0?f.slot.id:f.liu.id);
    }
  });
});

test('R58–R60 连续两次换人，关闭并重启后跟进池、4B、大脑一致，真实跟进恢复',async t=>{
  const f=setup(t);
  const file=join(f.folder,'seat-hold.json');
  writeFileSync(file,JSON.stringify({tenant:f.tenantKey,corp:f.corpId,ids:[f.first],since:'2026-12-01',afterSeq:0}));
  const check=async expected=>{
    const worker=new Worker(new URL('./fixtures/claim-pool-check.mjs',import.meta.url),{
      env:{...process.env,[flag]:'0',DSH_SALES_FOLLOWUP_HOLD_FILE:file},
      workerData:{card:f.storage.getCustomer(f.first).body,bindingId:f.binding(f.userId).id,expected}});
    await new Promise((resolve,reject)=>{worker.once('error',reject);worker.once('exit',n=>n?reject(Error('worker failed')):resolve())});
  };
  const a=await f.authorize(await f.prepare());
  await (await f.scan(a))();
  await check(false);
  f.advance(1000);
  const b=await f.authorize(await f.prepare({fromEmployeeId:f.liu.id,toEmployeeId:f.wang.id}));
  await (await f.scan(b,f.userId,f.wang))();
  f.env[flag]='0';
  f.restart();
  assert.equal(f.storage.getCustomer(f.first).body.events.length,2);
  assert.equal(f.order(b).status,'completed');
  await check(false);
  f.storage.updateCustomer(f.first,c=>({...c,events:[{type:'follow',at:new Date(f.now()).toISOString()},...c.events]}));
  await check(true);
});

test('逐项核对规范键、租户、双主责、接待关系及人工交接，异常卡原样保留',async t=>{
  const f=setup(t);
  const cases = [
    {tenantKey:'other'}, {deleted:true}, {feishuPilot:true}, {pendingHandoff:true}, {localWeComImported:true},
    {owner:{id:f.liu.id}}, {wecomOwnerId:f.liu.id}, {conflict:true}
  ];
  const ids=cases.map((patch,i)=>f.add('bad-'+i,patch));
  const wrongIndex=f.add('wrong-index');
  f.write(db=>db.prepare('UPDATE customers SET owner_id=? WHERE id=?').run(f.liu.id,wrongIndex));
  ids.push(wrongIndex);
  for (const [n,patch] of [{externalId:'other'},{corpId:'other'},{memberId:'other',addedMemberId:f.userId},
    {local:true},{removed:true},{pendingInheritance:{}},{transferReview:{}},{takeoverId:'lock'},
    {relations:[{memberId:f.userId,conflict:true}]}].entries()) {
    const externalId='wx-'+n;
    ids.push(f.add(externalId,{wecom:{corpId:f.corpId,memberId:f.userId,externalId,...patch}}));
  }
  const pending=f.add('manual');
  ids.push(pending);
  f.storage.doc('sales-active-handovers').set('manual',{state:'pending',customerId:pending});
  const before=ids.map(id=>f.storage.getCustomer(id));
  const p=await f.prepare();
  assert.equal(p.transferable,2);
  assert.equal(p.excluded,ids.length);
  const o=await f.authorize(p);
  await (await f.scan(o))();
  assert.equal(f.order(o).receipt.transferred,2);
  assert.deepEqual(ids.map(id=>f.storage.getCustomer(id)),before);
});

test('真实接管锁和另一张预授权先占号时禁止换人',async t=>{
  const f=setup(t);
  const key=JSON.stringify([f.corpId,f.userId]);
  const locks=f.storage.doc('wecom-takeovers');
  locks.set(key,{tenant:f.tenantKey,employeeId:f.wang.id,takeoverId:'pending'});
  await f.action('prepare',f.input,f.admin,409);
  locks.delete(key);
  f.storage.doc('wecom-claim-orders').set('reserved',{id:'reserved',status:'authorized',
    corpId:f.corpId,userId:f.userId,expiresAt:f.now()+5000});
  await f.action('prepare',f.input,f.admin,409);
  assert.equal(f.storage.doc('wecom-seat-reassignments').entries().length,0);
});
