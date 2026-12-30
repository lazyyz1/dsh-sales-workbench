import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { dailyInputs, dailyWindow, dailyPreview } from '../sales-inbox/daily-metrics.mjs';
import { dailyAccountDirectory, dailyAccountPreview, dailyAccountId } from '../sales-inbox/daily-accounts.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createAccountReassignment } from '../sales-inbox/core/account-reassignment.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { auditPerson, insertPerson } from '../sales-inbox/people.mjs';

const tenant='tenant', date='2026-12-10';
function setup(t){
  const f=fixture(t), {office,admin,seller,manager,storage,accounts,corp,now}=f;
  office.salesGovernance={tenantKey:tenant};
  office.employeeRoles[admin.id]={sales:'admin',boss:'boss'};
  office.employeeRoles[seller.id]={sales:'department'};
  const policy=accounts.salesPolicy;
  policy.setPolicy(tenant,admin.id,{departments:['od_sales'],version:0},office);
  const observe=id=>policy.observe(f.directory.get(seller.id),id);
  observe('od_sales');
  f.advance(2000);
  const at=new Date(now()).toISOString();
  const customer=(externalId,extra={},person=seller)=>{
    const id=weComCustomerId(corp,externalId);
    f.customer(id,person,{tenantKey:undefined,enteredAt:at,wecom:{corpId:corp,externalId,memberId:person.name,addedAt:at},...extra});
    return id;
  };
  const read=(personIds,range='today')=>f.core.bossBoardHost.readSalesBoard({range,asOf:new Date(now()).toISOString(),
    timezone:'Asia/Shanghai',scope:'ALL',companyRollup:!personIds,personIds},actorContext(admin.id,'boss',null,{tenantId:tenant}));
  const daily=()=>{
    const window=dailyWindow(date),rosterStart=window.start-604800000;
    const input={date,window,today:date,rosterStart,leads:storage.listCustomers().map(r=>r.body),
      deals:storage.doc('customer-deals').entries().map(([,d])=>d),
      ...storage.read(db=>dailyInputs(db,tenant,window.start,window.end,rosterStart))};
    return {byAccount:dailyAccountPreview({...input,directory:storage.read(db=>dailyAccountDirectory(db,tenant,corp))}),
      byPerson:dailyPreview({...input,people:[seller,manager]})};
  };
  return {...f,at,customer,read,daily,observe};
}
const flow=b=>Object.fromEntries(b.v2Funnel.flow.map(s=>[s.key,s.count]));
const measure=(b,key)=>b.metrics.find(m=>m.metricId==='sales.funnel.'+key)?.value;

for (const tenantKey of [tenant,undefined])test('调出不抹去离岗前的新增，且不放大个人范围 '+(tenantKey?'显式租户':'历史卡'),async t=>{
  const f=setup(t);
  const id=f.customer('before',{tenantKey});
  const saved=f.storage.getCustomer(id);
  assert.equal((await f.read()).v2Summary.newCustomers,1);
  f.advance(1000);f.observe('od_other');
  const board=await f.read();
  assert.equal(f.daily().byAccount.totals.wechatAdded,1);
  assert.equal(board.v2Summary.newCustomers,1);
  assert.equal(board.acquisitions.former,1);
  assert(!board.bySales.some(r=>r.personId===f.seller.id));
  assert.equal(board.bySales.reduce((n,p)=>n+p.newCustomers,0),0);
  assert.equal(board.byWecomAccount.reduce((n,p)=>n+p.newCustomers,0),1);
  assert.equal((await f.read([f.manager.id])).v2Summary.newCustomers,0);
  assert.equal((await f.read([])).v2Summary.newCustomers,0);
  assert.equal(f.storage.getCustomer(id).version,saved.version);
  f.observe('od_sales');
  assert.equal((await f.read()).v2Summary.newCustomers,1);
});

test('接待号绑定前的旧队列获客保留在公司，不能追记给当前使用人',async t=>{
  const f=setup(t),enteredAt=new Date(f.now()-60000).toISOString();
  const old=f.directory.leadOwner(f.corp,'old-unassigned','队列');
  f.customer('old-card',{enteredAt,initialOwnerId:old.id,wecom:{corpId:f.corp,externalId:'old-card',memberId:f.seller.name,addedAt:enteredAt}});
  const before=await f.read();
  assert.equal(before.v2Summary.newCustomers,1);
  f.observe('od_other');
  const after=await f.read();
  assert.equal(after.v2Summary.newCustomers,1);
  assert.equal(after.acquisitions.unclaimed,1);
  assert.equal(after.acquisitions.former,0);
  assert.equal(after.bySales.reduce((s,p)=>s+p.newCustomers,0),0);
});

test('历史汇总拒绝外租户、伪造客户键、来源冲突和无绑定依据的旧卡',async t=>{
  const f=setup(t);
  f.customer('other',{tenantKey:'foreign'});
  f.customer('wrong',{wecom:{corpId:f.corp,externalId:'wrong-id',memberId:f.seller.name}});
  f.customer('unknown',{wecom:{corpId:f.corp,externalId:'unknown',memberId:'unverified'}});
  f.customer('unbound',{enteredAt:new Date(f.now()-60000).toISOString(),wecom:{corpId:f.corp,externalId:'unbound',memberId:f.seller.name}});
  const foreign=f.employee('outsider','sales_rep','other','wwAnother');
  f.customer('stranger',{wecom:{corpId:f.corp,externalId:'stranger',memberId:f.seller.name}},foreign);
  f.observe('od_other');
  const board=await f.read();
  assert.equal(board.v2Summary.newCustomers,0);
  assert.equal(board.acquisitions.former,0);
});

test('调岗、离职、待接管、原号复用后，首联、有效沟通、录音和确认成交仍归原业务日及经办人',async t=>{
  const f=setup(t),{storage,accounts,seller,manager,corp,at,admin,now}=f;
  const id=f.customer('performance',{events:[{type:'follow',at,employeeId:seller.id,workMemberId:seller.name,quickTags:['已接通']}]});
  storage.updateCustomer(id,c=>({...c,crmV2:{...c.crmV2,firstContactAt:at}}));
  f.write(db=>db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run('demo-call',id,tenant,'demo',at,
    JSON.stringify({uploadedAt:at,businessOwner:seller.id,uploadedBy:seller.id,workMemberId:seller.name})));
  const deal={customerId:id,ownerId:seller.id,source:'manual',status:'confirmed',amount:1500,paid:500,
    wecomAccountId:dailyAccountId(corp,seller.name),confirmedAt:at,createdAt:at};
  storage.doc('customer-deals').set('real',deal);
  storage.doc('customer-deals').set('revoked',{...deal,status:'revoked'});
  const before=await f.read();
  assert.deepEqual(flow(before),{added:1,firstContacted:1,effectiveComm:1,won:1});
  async function confirm(label){
    const b=await f.read(), {byPerson,byAccount}=f.daily();
    assert.deepEqual(flow(b),flow(before),label);
    assert.equal(measure(b,'sales'),1,label);
    assert.equal(measure(b,'payments'),1,label);
    const nums=r=>[r.wechatAdded,r.communicationConfirmed,r.phoneCalls,r.sales,r.saleAmount,r.payments,r.paymentAmount];
    assert.deepEqual(nums(byAccount.rows.find(r=>r.id===deal.wecomAccountId)),[1,1,1,1,1500,1,500],label);
    assert.deepEqual(nums(byPerson.rows.find(r=>r.id===seller.id)),[1,1,1,1,1500,1,500],label);
    assert.deepEqual(nums(byPerson.rows.find(r=>r.id===manager.id)),[0,0,0,0,0,0,0],label);
    const receiver=b.bySales.find(r=>r.personId===manager.id);
    assert.deepEqual([receiver.newCustomers,receiver.effectiveComm,receiver.firstContacted],[0,0,0],label);
    assert.equal(flow(await f.read([manager.id])).added,0);
  }
  f.advance(1000);f.observe('od_other');await confirm('调岗');
  f.observe('od_sales');f.advance(1000);
  const off=createOffboarding({storage,accounts,now,rolesFor:p=>accounts.officeRolesFor(p),settings:{get:()=>null},
    tenant:()=>tenant,appId:()=> 'app',platforms:{}});
  const event={header:{tenant_key:tenant,app_id:'app',event_type:'contact.user.deleted_v3',event_id:'left'},
    event:{object:{user_id:seller.name}}};
  off.feishuEvent(event);off.feishuEvent(event);await confirm('离职待接管');
  off.assignAccount(seller.id,{...off.list().items[0].accounts[0],mode:'reuse',successorId:manager.id},admin.id);
  off.verifyAccount(manager.id,off.takeoversFor(manager.id)[0],{corpId:corp,userId:seller.name});
  const task=off.takeoversFor(manager.id)[0];
  const done=off.acceptAccount(manager.id,task);assert.deepEqual(off.acceptAccount(manager.id,task),done);
  assert.equal(storage.getCustomer(id).owner_id,manager.id);
  await confirm('接管后');
  f.advance(1000);
  const when=new Date(f.now()).toISOString();
  f.customer('after-transfer',{enteredAt:when,wecom:{corpId:corp,memberId:seller.name,externalId:'after-transfer',addedAt:when,addWay:16}},manager);
  storage.doc('customer-deals').set('fresh',{...deal,ownerId:manager.id,amount:800,paid:200,createdAt:when,confirmedAt:when});
  const after=await f.read(), reports=f.daily();
  assert.equal(after.v2Summary.newCustomers,2);
  assert.equal(after.acquisitions.former,1);
  assert.equal(after.bySales.find(p=>p.personId===manager.id).newCustomers,1);
  assert.equal(flow(after).won,2);
  assert.equal(reports.byAccount.totals.saleAmount,2300);
  assert.equal(reports.byPerson.rows.find(r=>r.id===seller.id).paymentAmount,500);
  assert.equal(reports.byPerson.rows.find(r=>r.id===manager.id).paymentAmount,200);
  assert.equal(flow(await f.read([manager.id])).won,1);
});

test('跨工作号交接后同一客户的历史业绩不落到新号，窄范围不能读取原销售业绩',async t=>{
  const f=setup(t),{storage,corp,seller,manager,at}=f;
  const id=f.customer('cross',{events:[{type:'follow',employeeId:seller.id,at,quickTags:['已接通']}]});
  f.advance(1000);
  const at2=new Date(f.now()).toISOString();
  storage.updateCustomer(id,c=>({...c,owner:{id:manager.id},initialOwnerId:seller.id,
    wecom:{...c.wecom,addedMemberId:seller.name,memberId:manager.name},
    events:[{type:'handoff',at:at2,fromOwner:{id:seller.id},toOwner:{id:manager.id},fromMemberId:seller.name},...c.events]}));
  storage.doc('customer-deals').set('cross',{customerId:id,ownerId:seller.id,status:'confirmed',confirmedAt:at,
    wecomAccountId:dailyAccountId(corp,seller.name),amount:680,paid:100});
  f.observe('od_other');
  const company=await f.read(), individual=await f.read([manager.id]);
  assert.deepEqual(flow(company),{added:1,firstContacted:0,effectiveComm:1,won:1});
  assert.deepEqual(flow(individual),{added:0,firstContacted:0,effectiveComm:0,won:0});
  const old=f.daily().byAccount.rows.find(r=>r.id===dailyAccountId(corp,seller.name));
  assert.deepEqual([old.wechatAdded,old.communicationConfirmed,old.saleAmount,old.paymentAmount],[1,1,680,100]);
});

test('同一客户相邻两个业务日分别沟通，调岗后日报按 22 点切日，看板跨日分别计入', async t=>{
  const f=setup(t);
  const early='2026-12-10T13:59:59.000Z',late='2026-12-10T14:00:00.000Z';
  f.customer('cutoff',{events:[early,late].map(at=>({type:'follow',at,employeeId:f.seller.id,workMemberId:f.seller.name,quickTags:['已接通']}))});
  f.advance(Date.parse(late)-f.now()+12*3600000);
  f.observe('od_other');
  const b=await f.read(undefined,'week');
  assert.equal(flow(b).effectiveComm,2);
  assert.equal(measure(b,'communicationConfirmed'),2);
  assert.equal(flow(await f.read([f.manager.id],'week')).effectiveComm,0);
});

test('已核验的历史工作号保留原记录，调出员工不回到在岗名单或客户明细',async t=>{
  const f=setup(t);
  const id=f.customer('historic-work');
  f.observe('od_other');
  const b=await f.read();
  const row=b.byWecomAccount.find(x=>x.corpId===f.corp&&x.userId===f.seller.name);
  assert.equal(row?.newCustomers,1);
  assert.equal(row.personId,null);
  assert.equal(row.customers,0);
  assert(!b.bySales.some(p=>p.personId===f.seller.id));
  assert(!b.members.some(p=>p.personId===f.seller.id));
  assert(!(b.focus??[]).some(c=>c.id===id));
  const restricted=await f.read([f.manager.id]);
  assert(!restricted.byWecomAccount.some(x=>x.userId===f.seller.name));
});

test('旧导入及待认领队列以公司来源保留，调出原经办人不抹去已记的公司数',async t=>{
  const f=setup(t),{seller,manager,corp}=f;
  const enteredAt=new Date(f.now()-86400000).toISOString();
  const queue=f.directory.leadOwner(corp,'historic','历史队列');
  f.write(db=>db.prepare("UPDATE unclaimed_wecom_accounts SET tenant_key=? WHERE user_id='historic'").run(tenant));
  for(const [externalId,owner,user] of [['attached',seller,seller.name],['transferred',manager,manager.name],['unassigned',queue,'historic']]){
    f.customer(externalId,{enteredAt,initialOwnerId:seller.id,wecom:{corpId:corp,memberId:user,externalId,backfill:true}},owner);
  }
  const before=await f.read(undefined,'week');
  assert.equal(before.v2Summary.newCustomers,3);
  f.observe('od_other');
  const board=await f.read(undefined,'week');
  assert.equal(board.v2Summary.newCustomers,3);
  assert.equal(board.acquisitions.former,0);
  assert.equal(board.bySales.reduce((s,p)=>s+p.newCustomers,0),0);
  assert.equal((await f.read([manager.id],'week')).v2Summary.newCustomers,0);
});

test('旧占位身份和队列负责人冲突只保留已证实企业的匿名历史数，禁止下钻、计入个人或跨租户',async t=>{
  const f=setup(t), {corp,directory,at}=f;
  const id=f.write(db=>{
    const key=insertPerson(db,{name:'历史占位',status:'pending-login'},at);
    db.prepare('UPDATE people SET placeholder=1 WHERE id=?').run(key);
    return key;
  });
  directory.leadOwner(corp,'queue','历史号');
  for(const [externalId,tenantKey,memberId] of [['same',undefined,'queue'],['foreign','other','queue'],['absent',undefined,'absent']])
    f.customer(externalId,{tenantKey,wecom:{corpId:corp,memberId,externalId,backfill:true}},{id});
  const b=await f.read();
  assert.equal(b.acquisitions.conflictHeld,1);
  assert.equal(b.v2Summary.newCustomers,1);
  assert.equal(b.bySales.reduce((s,p)=>s+p.newCustomers,0),0);
  assert.equal(b.byWecomAccount.find(r=>r.userId==='queue')?.newCustomers,0);
  assert.equal(b.byWecomAccount.find(r=>r.userId===null)?.newCustomers,1);
  assert.equal((await f.read([f.seller.id])).v2Summary.newCustomers,0);
  assert(!b.focus?.some(r=>r.id===weComCustomerId(corp,'same')));
});

test('R56 在职同号换人后原人保留历史业绩与回执，新人不得读写上一业务日日报',async t=>{
  const f=setup(t), {storage,accounts,seller,manager,admin,corp,at,now}=f;
  const id=f.customer('before-seat',{events:[{type:'follow',at,employeeId:seller.id,workMemberId:seller.name}]});
  const recording={uploadedAt:at,businessOwner:seller.id,uploadedBy:seller.id,workMemberId:seller.name};
  f.write(db=>db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run('before-seat',id,tenant,'demo',at,JSON.stringify(recording)));
  const accountId=dailyAccountId(corp,seller.name);
  const deal={customerId:id,ownerId:seller.id,source:'manual',status:'confirmed',amount:1500,paid:500,
    wecomAccountId:accountId,confirmedAt:at,createdAt:at};
  storage.doc('customer-deals').set('before-seat',deal);
  function verify(){
    const {byPerson,byAccount}=f.daily();
    const nums=r=>[r.wechatAdded,r.communicationConfirmed,r.phoneCalls,r.sales,r.saleAmount,r.payments,r.paymentAmount];
    assert.deepEqual(nums(byPerson.rows.find(r=>r.id===seller.id)),[1,1,1,1,1500,1,500]);
    assert.deepEqual(nums(byAccount.rows.find(r=>r.id===accountId)),[1,1,1,1,1500,1,500]);
    assert.deepEqual(nums(byPerson.rows.find(r=>r.id===manager.id)),[0,0,0,0,0,0,0]);
  }
  verify();
  f.advance(dailyWindow(date).end-now());
  const name=manager.name;
  const login=accounts.loginCompanyFeishu({tenantKey:tenant,appId:'app',userId:name,openId:'ou_'+name,name},{tenantKey:tenant},true);
  const session=accounts.teamSession(login.headers.get('set-cookie').split(';')[0],'app',tenant);
  const env={DSH_SALES_WECOM_SEAT_REASSIGN:'1'};
  const seats=createAccountReassignment({...f,tenant:()=>tenant,corp:()=>corp,env,
    salesRole:p=>accounts.officeRolesFor(p).sales,audit:auditPerson});
  const p=seats.prepare(admin.id,{userId:seller.name,toEmployeeId:manager.id});
  const order=seats.authorize(admin.id,{id:p.id,version:p.version,clearCustomAlias:false,acceptLastAccount:true});
  const ref=seats.start(session,order);
  const profile={corpId:corp,userId:seller.name,name:seller.name};
  const result=seats.complete(session,ref,profile);
  assert.equal(result.receipt.transferred,1);
  assert.equal(storage.getCustomer(id).owner_id,manager.id);
  env.DSH_SALES_WECOM_SEAT_REASSIGN='0';
  assert.deepEqual(seats.complete(session,ref,profile).receipt,result.receipt);
  verify();
  const receipt={confirmedFields:{成交金额:1500}},writes=[];
  const daily=createSalesDaily({storage,now,tenantForDaily:()=>tenant,
    dailyPeople:()=>storage.read(db=>dailyAccountDirectory(db,tenant,corp)),
    loadLeads:()=>[storage.getCustomer(id).body],peopleFor:()=>[seller,manager],readRecordings:()=>[recording],
    deals:{all:()=>[deal]},dailyUpload:{accountIds:()=>[accountId],receipt:key=>key===accountId?receipt:null,
      async upload(row,day,read,options){options.beforeWrite();writes.push(row.id);return receipt;}}});
  const call=(actor,action)=>daily(new Request('https://fixture.test/daily?date='+date+'&view=receipt',
    action?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({date,accountId,action})}:{}),actor.id);
  assert.deepEqual((await (await call(seller)).json()).receipt,receipt);
  assert.equal((await (await call(manager)).json()).receipt,null);
  for (const action of ['daily-upload','daily-confirm-upload','daily-finalize','daily-withdraw'])
    assert.equal((await call(manager,action)).status,403);
  assert.deepEqual(writes,[]);
  assert.equal((await call(seller,'daily-finalize')).status,200);
  assert.deepEqual(writes,[accountId]);
});
