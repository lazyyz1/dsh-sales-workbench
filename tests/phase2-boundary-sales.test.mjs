import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';

const origin = 'https://workbench.example';
function setup(t, governed = true) {
  const f = fixture(t);
  const tenantKey = 'tenant';
  const identity = p => ({ tenantKey, appId:'app', openId:'ou_' + p.name, userId:p.name, name:p.name });
  if (governed) {
    f.office.salesGovernance = { tenantKey };
    f.office.employeeRoles[f.admin.id] = { sales:'admin' };
    f.office.singleReception = {enabled:true,employeeIds:[f.seller.id]};
  }
  const login = p => f.accounts.loginCompanyFeishu(identity(p),{tenantKey}).headers.get('set-cookie').split(';')[0];
  const adminCookie = login(f.admin);
  const request = (endpoint, body, cookie=adminCookie) => new Request(origin+'/sales/team-api/'+endpoint,{
    method:body?'POST':'GET', headers:{origin,cookie,'content-type':'application/json'},body:body&&JSON.stringify(body)
  });
  const team = async (body, cookie) => {
    try { return await f.core.routes.get('/sales/team-api')(request('people',body,cookie)); }
    catch(error){if(!error.status)throw error;return Response.json({error:error.message},{status:error.status});}
  };
  const local = weComCustomerId(f.corp, 'owned');
  const foreign = f.employee('remote','sales_rep','remoteTenant','wwRemote');
  const other = weComCustomerId('wwRemote','other');
  f.customer(local,f.seller);
  f.customer(other,foreign,{tenantKey:'remoteTenant',wecom:{corpId:'wwRemote',memberId:'remote',externalId:'other'}});
  return {...f,tenantKey,foreign,local,other,login,request,team};
}

for(const governed of [false,true]) {
  test('销售员工目录与业务线写入按当前公司过滤，分级模式 '+governed, async t=>{
    const f=setup(t,governed);
    const result=await f.team();
    assert.equal(result.status,200);
    const data=await result.json();
    assert.ok(data.people.some(p=>p.id===f.seller.id));
    assert.ok(!data.people.some(p=>p.id===f.foreign.id));
    assert.equal((await f.team({action:'business-line',id:f.foreign.id,line:''})).status,404);
    assert.equal((await f.team({action:'disable',id:f.foreign.id})).status,404);
    assert.equal(f.directory.get(f.foreign.id).sales_removed,0);
  });
  test('跨公司客户、跨公司接收人和不匹配的旧批次不得转交，分级模式 '+governed,async t=>{
    const f=setup(t,governed);
    const assign=(customerId,id)=>f.team({action:'transfer',customerId,id});
    assert.equal((await assign(f.other,f.seller.id)).status,404);
    assert.equal((await assign(f.local,f.foreign.id)).status,404);
    const contradictory=weComCustomerId(f.corp,'contradiction');
    f.customer(contradictory,f.seller,{tenantKey:'remoteTenant'});
    assert.equal((await assign(contradictory,f.manager.id)).status,404);
    f.write(db=>db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.foreign.id));
    assert.equal((await f.team({action:'transfer-all',fromId:f.foreign.id,id:f.seller.id})).status,404);
    assert.equal(f.storage.getCustomer(f.other).owner_id,f.foreign.id);
    assert.equal(f.storage.getCustomer(f.local).owner_id,f.seller.id);
    assert.equal(f.storage.getCustomer(contradictory).owner_id,f.seller.id);
    assert.equal(f.storage.read(db=>db.prepare("select count(*) n from platform_outbox where topic='sales.customer-transferred'").get().n),0);
  });
}

test('存在工作号的已停用销售和未核验人员不能被指派新客户，正常同公司转交仍可进行',async t=>{
  const f=setup(t);
  const blocked=f.employee('paused','sales_rep');
  const unverified=f.employee('verify_later','sales_rep');
  const receiver=f.employee('ready','sales_rep');
  f.accounts.salesPolicy.override(f.directory.get(blocked.id),f.admin.id,'deny',f.office);
  assert.equal(f.directory.get(blocked.id).wecomAccounts.length,1);
  f.write(db=>db.prepare("UPDATE employee_wecom_accounts SET binding_status='pending-verify' WHERE employee_id=?").run(unverified.id));
  const move=id=>f.team({action:'transfer',customerId:f.local,id});
  for(const p of [blocked,unverified]){
    assert.equal((await move(p.id)).status,409);
    assert.equal(f.storage.getCustomer(f.local).owner_id,f.seller.id);
  }
  assert.equal((await move(receiver.id)).status,200);
  assert.equal(f.storage.getCustomer(f.local).owner_id,receiver.id);
});

test('仅销售人员重新登录后原接待号可继续使用，停用前的会话、换票与流不可复活',async t=>{
  const f=setup(t);
  const id=f.seller.id, options={sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name};
  const before=f.sessions.issue(id,options);
  const gate=f.core.mobileLogin.issueExchangeCode({personId:id,...options});
  const session=f.sessions.verify(before.token);
  const stream=activeStreamsFor(f.storage,f.now).register({...session.session,personId:id});
  t.after(stream.release);
  f.accounts.salesPolicy.override(f.directory.get(id),f.admin.id,'deny',f.office);
  assert.equal(stream.signal.aborted,true);
  assert.throws(()=>session.actor.assertCurrent(),{status:403});
  assert.equal(f.directory.get(id).wecomAccounts.length,1);
  f.accounts.salesPolicy.override(f.directory.get(id),f.admin.id,'inherit',f.office);
  assert.throws(()=>f.sessions.verify(before.token),{status:403});
  const response=await f.core.routes.get('/sales/m-api/auth/exchange')(new Request(origin+'/sales/m-api/auth/exchange',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:gate})}));
  assert.equal(response.status,403);
  assert.equal(f.sessions.verify(f.sessions.issue(id,options).token).person.id,id);
});

test('客户回顾只将真实销售身份交给查询，旧的全局受信身份不能参与浏览器读取',async t=>{
  const f=setup(t);
  const calls=[];
  const team=createSalesTeam({accounts:f.accounts,companyIdentity:()=>({tenantKey:f.tenantKey}),feishuLogin:{teamAppId:()=> 'app'},
    leadsFor:actor=>{calls.push(actor);return [];}});
  const result=await team(f.request('customers',undefined,f.login(f.seller)));
  assert.equal(result.status,200);
  assert.ok(calls.length>0);
  for(const actor of calls){
    assert.equal(actor.realActorId,f.seller.id);
    assert.equal(actor.tenantId,f.tenantKey);
    assert.equal(actor.assertCurrent(),f.seller.id);
  }
});

test('批量移交预检整批，混入异租户卡时不改任何主责，不发送转交事件', async t=>{
  const f=setup(t);
  const received=f.employee('batchRecipient','sales_rep');
  const conflict=weComCustomerId(f.corp,'crossed');
  f.customer(conflict,f.seller,{tenantKey:'remoteTenant'});
  const staff=await (await f.team()).json();
  assert.equal(staff.people.find(p=>p.id===f.seller.id).customerCount,1);
  f.write(db=>db.prepare("UPDATE people SET sales_removed=1 WHERE id=?").run(f.seller.id));
  const result=await f.team({action:'transfer-all',fromId:f.seller.id,id:received.id});
  assert.equal(result.status,404);
  for(const id of [f.local,conflict])assert.equal(f.storage.getCustomer(id).owner_id,f.seller.id);
  assert.equal(f.storage.read(db=>db.prepare("select count(*) n from platform_outbox where topic='sales.customer-transferred'").get().n),0);
});

test('移出销售自动交接及重试只处理本人公司客户，不把相同 ownerId 的异租户卡转给本地管理员',async t=>{
  const f=setup(t);
  const conflict=weComCustomerId(f.corp,'stale');
  f.customer(conflict,f.seller,{tenantKey:'remoteTenant'});
  f.directory.manage(f.seller.id,f.admin.id,'disable');
  assert.equal(f.storage.getCustomer(f.local).owner_id,f.admin.id);
  assert.equal(f.storage.getCustomer(conflict).owner_id,f.seller.id);
  f.storage.doc('sales-role-handoffs').set(f.seller.id,{customerIds:[conflict],actorId:f.admin.id});
  f.directory.retrySalesHandoffs(f.tenantKey);
  assert.equal(f.storage.getCustomer(conflict).owner_id,f.seller.id);
});

test('旧管理员单户接口不得绕过一人一号的待分配客户接待核验',async t=>{
  const f=setup(t);
  const slot=f.directory.leadOwner(f.corp,'queue-only','待分配');
  assert.equal(slot.status,'unclaimed');
  const key=weComCustomerId(f.corp,'queue-item');
  f.customer(key,slot,{wecom:{corpId:f.corp,memberId:'queue-only',externalId:'queue-item'}});
  const response=await f.team({action:'transfer',customerId:key,id:f.seller.id});
  assert.equal(response.status,409);
  assert.equal(f.storage.getCustomer(key).owner_id,slot.id);
});

test('离职复职沿用员工编号，但旧会话、旧派生票、截图任务授权及在途写入均不可复活',async t=>{
  const f=setup(t);
  const id=f.seller.id;
  const oldCookie=f.login(f.seller);
  const pc=f.accounts.teamSession(oldCookie,'app',f.tenantKey);
  const original=f.core.mobileLogin.issuePcSession(pc,oldCookie.split('=')[1]);
  const grant=f.sessions.verify(original.token).session;
  const inFlight=f.sessions.verify(original.token).actor;
  const active=activeStreamsFor(f.storage,f.now).register({...grant,personId:id});
  t.after(active.release);
  const entered=Promise.withResolvers(), resume=Promise.withResolvers();
  const log=f.storage.doc('phase2-test-inflight');
  const team=createSalesTeam({accounts:f.accounts,companyIdentity:()=>({tenantKey:f.tenantKey}),feishuLogin:{teamAppId:()=> 'app'},
    daily:async()=>{entered.resolve();await resume.promise;log.set('write',true);return Response.json({ok:true});}});
  const pending=team(f.request('daily',{},oldCookie));
  await entered.promise;
  f.directory.offboard(id,null,'offboarding-revoke',{source:'feishu-event'});
  assert.equal(active.signal.aborted,true);
  f.advance(2000);
  f.directory.restoreEmployment(id,'feishu-event');
  assert.equal(f.directory.get(id).status,'active');
  f.directory.bind(id,{corpId:f.corp,userId:f.seller.name});
  resume.resolve();
  await assert.rejects(pending,error=>[401,403].includes(error.status));
  assert.equal(log.get('write'),undefined);
  assert.throws(()=>inFlight.assertCurrent(),error=>[401,403].includes(error.status));
  assert.throws(()=>f.sessions.authorizeSalesTask(id,grant), {status:403});
  assert.equal(f.accounts.teamSession(oldCookie,'app',f.tenantKey),null);
  assert.equal(f.accounts.teamSession(f.login(f.seller),'app',f.tenantKey).person.id,id);
});
