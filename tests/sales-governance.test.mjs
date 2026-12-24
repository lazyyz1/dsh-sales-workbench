import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createOfficeApi } from '../sales-inbox/core/office-api.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { actorContext, can, canWriteOwner } from '../sales-inbox/platform/authorization.mjs';
import { createHarnessAdminGate } from '../sales-inbox/core/harness-admin.mjs';

const tenant = 'tenant-lab', appId = 'cli_local', corpId = 'wwFixture', dept = 'od_sales';
function setup(t,employee) {
  const folder = mkdtempSync(join(tmpdir(),'sales-governance-'));
  const storage = initializeWorkbench(folder);
  t.after(()=>{ storage.close(); rmSync(folder,{recursive:true,force:true}); });
  const office = {employeeRoles:{}, salesGovernance:{tenantKey:tenant}};
  const accounts = createSalesAccounts({storage,office,tenantKey:()=>tenant});
  const directory = accounts.directory;
  const identity = i => ({appId,tenantKey:tenant,userId:'mock'+i,openId:'ou_test'+i,name:'员工'+i});
  const ids = Array.from({length:9},(_,i)=>directory.login(identity(i),null,{unassigned:i!==4}).id);
  for(const id of ids.slice(0,4))office.employeeRoles[id]={sales:'admin',boss:'boss'};
  office.employeeRoles[ids[4]]={sales:'department'};
  office.employeeRoles[ids[7]]={sales:'manager'};
  const get = i=>directory.get(ids[i]);
  const roles = i=>accounts.officeRolesFor(get(i));
  const login = i=>{
    const res=accounts.loginCompanyFeishu(identity(i),{tenantKey:tenant},false);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const session = cookie=>accounts.teamSession(cookie,appId,tenant);
  const companyIdentity=()=>({tenantKey:tenant});
  const api=createOfficeApi({accounts,storage,companyIdentity,officeConfig:office,workPulseAvailable:true,
    feishuLogin:{teamAppId:()=>appId},wecomLoginConfig:()=>({corpId}),
    offboarding:employee ? createOffboarding({storage,accounts,tenant:()=>tenant,appId:()=>appId,
      settings:{get:()=>null},rolesFor:p=>accounts.officeRolesFor(p),platforms:{employee,department:async id=>id===dept?'销售部':'其他部门'}})
      : {setSettings:()=>({ok:true}),list:()=>({items:[]})}});
  const request=(cookie,path,body)=>api.handle(new Request('https://lab.invalid/office-api/'+path,{
    method:body?'POST':'GET',headers:{cookie,origin:'https://lab.invalid','content-type':'application/json'},
    ...(body&&{body:JSON.stringify(body)})}));
  const gate=createHarnessAdminGate({accounts,companyIdentity,teamAppId:()=>appId,office:true});
  const root=login(0);
  const row=async i=>(await (await request(root,'admin/employees')).json()).employees.find(p=>p.id===ids[i]);
  const manage=async(i,action,cookie=root,version)=>request(cookie,'admin/sales-manager',
    {employeeId:ids[i],action,version:version??(await row(i)).salesAccessVersion});
  const policy=accounts.salesPolicy;
  const enable=async()=>{
    assert.equal((await request(root,'admin/sales-policy',{departments:[dept],version:0})).status,200);
    for(const i of [4,5,6])policy.observe(get(i),dept);
  };
  return {ids,office,accounts,directory,get,roles,login,session,request,root,row,manage,policy,enable,storage,gate};
}

test('2B 主部门变化后旧任命版本失效，员工页显示最近核验时间',async t=>{
  const f=setup(t);await f.enable();
  const before=await f.row(4);
  const checkedAt='2026-12-24T07:00:00.000Z';
  f.storage.doc('office-directory-state').set('profile:'+f.ids[4],{checkedAt,primaryDepartmentId:'od_another'});
  const after=await f.row(4);
  assert.equal(after.departmentCheckedAt,checkedAt);
  assert.notEqual(before.salesAccessVersion,after.salesAccessVersion);
  assert.equal((await f.manage(4,'appoint',f.root,before.salesAccessVersion)).status,409);
  assert.equal(f.roles(4).sales,'sales');
});

test('主部门预览直接读取飞书，兼职和人工停用不新增，保存后立即生效且保留独立岗位',async t=>{
  const f=setup(t,async id=>({
    status:{is_resigned:false,is_activated:true},department_ids:[dept,'od_other'],
    orders:[{department_id:['mock4','mock5','mock6'].includes(id)?dept:'od_other',is_primary_dept:true}]
  }));
  f.office.employeeRoles[f.ids[5]]={sales:'sales'};
  await f.request(f.root,'admin/sales-access',{employeeId:f.ids[6],action:'deny'});
  const body={departments:[dept],version:0};
  const preview=await f.request(f.root,'admin/sales-policy/preview',body);
  assert.equal(preview.status,200);
  const plan=await preview.json();
  assert.deepEqual(plan.matched.map(r=>r.name).sort(),['员工4','员工5','员工6']);
  assert.deepEqual(plan.added.map(r=>r.name),['员工4']);
  assert.equal(f.roles(4).sales,undefined);
  assert.equal((await f.row(4)).primaryDepartmentId,null);
  const saved=await f.request(f.root,'admin/sales-policy',{...body,previewVersion:plan.previewVersion});
  assert.equal(saved.status,200);
  assert.equal((await f.row(4)).salesSource,'department');
  assert.equal((await f.row(4)).managerEligible,true);
  assert.equal((await f.row(5)).salesSource,'configuration');
  assert.equal((await f.row(6)).salesSource,'denied');
  assert.equal(f.roles(8).sales,undefined);
  assert.equal((await f.row(8)).department,'其他部门');
});

test('部门范围在保存前重新核验，查询失败单列，全部失败不得将未知当作零人授权',async t=>{
  let moved=false,offline=false;
  const f=setup(t,async id=>{
    if(offline || id==='mock8')throw Error('unavailable');
    return {status:{is_resigned:false,is_activated:true},department_ids:[id==='mock4'&&!moved?dept:'od_other']};
  });
  const path='admin/sales-policy',body={departments:[dept],version:0};
  assert.equal((await f.request(f.login(7),path+'/preview',body)).status,403);
  const plan=await (await f.request(f.root,path+'/preview',body)).json();
  assert.deepEqual(plan.pending.map(p=>p.name),['员工8']);
  moved=true;
  assert.equal((await f.request(f.root,path,{...body,previewVersion:plan.previewVersion})).status,409);
  assert.equal(f.policy.policy(tenant).version,0);
  offline=true;
  assert.equal((await f.request(f.root,path+'/preview',body)).status,503);
  assert.equal(f.roles(4).sales,undefined);
});

test('公司直属和多部门员工显示主部门，老板免绑不影响有接待任务的超管和普通销售',async t=>{
  const f=setup(t,async id=>({status:{is_resigned:false,is_activated:true},
    department_ids:id==='mock0'?['0']:[dept,'od_media'],
    orders:id==='mock0'?[]:[{department_id:'od_media',is_primary_dept:true}]}));
  f.office.employeeRoles[f.ids[2]].salesReception=true;
  f.directory.bind(f.ids[3],{corpId,userId:'on-duty'});
  f.office.employeeRoles[f.ids[5]]={sales:'sales',boss:'boss'};
  const path='admin/sales-policy',body={departments:[dept],version:0};
  const plan=await (await f.request(f.root,path+'/preview',body)).json();
  assert.equal(plan.matched.length,0);
  assert.equal((await f.request(f.root,path,{...body,previewVersion:plan.previewVersion})).status,200);
  assert.equal((await f.row(0)).department,'公司直属');
  assert.equal((await f.row(1)).department,'其他部门');
  for (const i of [0,1]) {
    assert.equal((await f.row(i)).wecomExempt,true);
    assert.equal((await (await f.request(f.login(i),'me')).json()).wecomExempt,true);
    assert.equal(f.roles(i).sales,'admin');
  }
  for(const i of [2,3,5])assert.equal((await f.row(i)).wecomExempt,false);
});

test('超管逐人切换原销售来源，必须现场重查主部门，调出不回落旧岗位，调回不恢复任命',async t=>{
  let primary=dept;
  const f=setup(t,async id=>({status:{is_resigned:false,is_activated:true},
    department_ids:[id==='mock5'?primary:dept]}));
  f.office.employeeRoles[f.ids[5]]={sales:'sales','work-pulse':'employee'};
  delete f.office.employeeRoles[f.ids[4]];
  const change=async(i,cookie=f.root)=>f.request(cookie,'admin/sales-access',{
    employeeId:f.ids[i],action:'department',version:(await f.row(i)).salesAccessVersion});
  assert.equal((await change(5)).status,409);
  await f.request(f.root,'admin/sales-policy',{departments:[dept],version:0});
  assert.equal((await f.row(5)).canUseDepartment,true);
  assert.equal((await change(4)).status,200);
  assert.equal((await f.manage(4,'appoint')).status,200);
  assert.equal((await change(5,f.login(4))).status,403);
  assert.equal((await change(0)).status,409);
  primary='od_other';
  assert.equal((await change(5)).status,409);
  assert.equal((await f.row(5)).salesSource,'configuration');
  primary=dept;
  assert.equal((await change(5)).status,200);
  assert.equal((await f.row(5)).salesSource,'department');
  assert.equal((await f.manage(5,'appoint')).status,200);
  const session=f.login(5);
  f.policy.observe(f.get(5),'od_other');
  assert.equal(f.roles(5).sales,undefined);
  assert.equal(f.roles(5)['work-pulse'],'employee');
  assert.equal((await f.request(session,'admin/employees')).status,403);
  f.policy.observe(f.get(5),dept);
  assert.equal(f.roles(5).sales,'sales');
  assert.equal((await change(5)).status,409);
});

test('四名显式销售超管可管理销售部门和系统且拥有看板，不能由此分配人事权限或改他人客户',async t=>{
  const f=setup(t);
  for (let i=0;i<4;i++){
    const cookie=f.login(i),user=f.get(i),roles=f.roles(i);
    assert.equal(roles.sales,'admin');assert.equal(roles.company,'sales_admin');
    assert.deepEqual(f.accounts.boardRolesFor(user),['boss']);
    const actor=actorContext(user.id,f.accounts.rolesFor(user));
    assert(can(actor,'settings:manage'));assert(!can(actor,'hr:people:read'));
    assert(!canWriteOwner(actor,f.ids[5]));
    assert.equal((await f.request(cookie,'admin/roles',{employeeId:f.ids[6],plugin:'hr',role:'admin'})).status,403);
    assert.equal((await f.request(cookie,'admin/settings',{wecomInherit:'confirm'})).status,200);
    const me=await (await f.request(cookie,'me')).json();
    assert.equal(me.salesManagement.manageDepartments,true);
    assert.equal(me.salesManagement.manageManagers,true);
  }
  delete f.office.employeeRoles[f.ids[1]].boss;
  assert.deepEqual(f.accounts.boardRolesFor(f.get(1)),[]);
  assert.equal((await f.request(f.login(7),'admin/employees')).status,403);
  await f.enable();
});

test('部门管理员可管普通销售与交接，不得任免、改策略、改系统、人事、看板或自行提权',async t=>{
  const f=setup(t);await f.enable();
  const before=f.login(4), version=(await f.row(4)).salesAccessVersion;
  assert.equal((await f.manage(4,'appoint')).status,200);
  assert.equal((await f.manage(4,'appoint',f.root,version)).status,409);
  assert.equal((await f.request(before,'admin/employees')).status,403);
  const cookie=f.login(4), me=await (await f.request(cookie,'me')).json();
  assert.equal(me.salesManagement.manageSales,true);
  assert.equal(me.salesManagement.manageManagers,false);
  assert.equal(me.salesManagement.manageDepartments,false);
  assert.equal(me.roles['work-pulse'],'employee');
  assert.equal(me.roles.sales,'manager');
  assert.equal((await f.request(cookie,'admin/unclaimed')).status,200);
  assert.equal((await f.request(cookie,'admin/offboarding')).status,200);
  for(const path of ['sales-policy','roles','settings','sales-manager'])
    assert.equal((await f.request(cookie,'admin/'+path,{employeeId:f.ids[5],action:'appoint'})).status,403);
  const grant=(i,action)=>f.request(cookie,'admin/sales-access',{employeeId:f.ids[i],action});
  assert.equal((await grant(4,'deny')).status,403);
  assert.equal((await grant(0,'deny')).status,403);
  assert.equal((await grant(5,'deny')).status,200);assert(!f.roles(5).sales);
  assert.equal((await grant(5,'inherit')).status,200);assert.equal(f.roles(5).sales,'sales');
  assert.equal((await grant(8,'grant')).status,200);assert.equal(f.roles(8).sales,'sales');
  const actor=actorContext(f.ids[4],f.accounts.rolesFor(f.get(4)));
  assert.equal(actor.dataScope,'ALL');assert(canWriteOwner(actor,f.ids[4]));assert(!canWriteOwner(actor,f.ids[5]));
  for(const permission of ['people:manage','roles:manage','settings:manage','boss:board','hr:people:read'])assert(!can(actor,permission));
  assert.equal((await f.gate(new Request('https://lab.invalid/api/sales/setup',{headers:{cookie}}))).status,403);
  assert.deepEqual(f.accounts.boardRolesFor(f.get(4)),[]);
  assert.equal((await f.manage(4,'remove')).status,200);
  assert.equal(f.roles(4).sales,'sales');
  assert.equal((await f.request(cookie,'admin/employees')).status,403);
});

test('管理员任命跟随真实主部门，调出后旧令牌失效，调回不自动恢复管理权',async t=>{
  const f=setup(t);await f.enable();
  assert.equal((await f.manage(4,'appoint')).status,200);
  const cookie=f.login(4),session=f.session(cookie);
  f.directory.bind(f.ids[4],{corpId,userId:'bound'});
  const mobile=createMobileSessions({storage:f.storage,accounts:f.accounts});
  const issue=()=>mobile.issue(f.ids[4],{sessionKind:'sales_wecom',corpId,userId:'bound'}).token;
  const token=issue();assert(mobile.verify(token));
  f.policy.observe(f.get(4),'od_other');
  assert(!f.roles(4).sales);assert(!f.roles(4).company);
  assert.equal(f.roles(4)['work-pulse'],'employee');
  assert.throws(()=>f.accounts.currentSalesSession(session),{status:403});
  assert.throws(()=>mobile.verify(token));
  assert.equal((await f.request(cookie,'admin/sales-access',{employeeId:f.ids[5],action:'deny'})).status,403);
  assert.equal(f.directory.wecomAccounts(f.ids[4]).length,1);
  f.policy.observe(f.get(4),dept);
  assert.equal(f.roles(4).sales,'sales');assert(!f.roles(4).company);
  assert.throws(()=>mobile.verify(token));
  assert.equal((await f.request(f.login(4),'admin/employees')).status,403);
  assert.equal((await f.manage(4,'appoint')).status,200);
  assert.equal((await f.request(f.root,'admin/sales-policy',{departments:[],version:1})).status,200);
  assert(!f.roles(4).sales);
  assert.equal(f.roles(0).sales,'admin');
});


test('只按本租户稳定身份授权，旧名单入口、同名员工与手工例外均不能替代任命',async t=>{
  const f=setup(t);await f.enable();
  const duplicate=f.directory.login({appId,tenantKey:tenant,userId:'new-user',openId:'ou_new',name:f.get(0).name},null,{unassigned:true});
  assert.deepEqual(f.accounts.boardRolesFor(duplicate),[]);
  assert.equal(f.accounts.officeRolesFor(duplicate).sales,undefined);
  const foreign=f.directory.login({appId,tenantKey:'elsewhere',userId:'mock0',openId:'ou_else',name:f.get(0).name},null,{unassigned:true});
  assert.equal(f.accounts.officeRolesFor(foreign).sales,undefined);
  const foreignReply=await f.request(f.root,'admin/sales-manager',{employeeId:foreign.id,action:'appoint',version:'fake'});
  assert.equal(foreignReply.status,404);
  const root=f.session(f.root);
  assert.throws(()=>f.accounts.manage(root,f.ids[5],'access',{roles:['hr_admin'],teamIds:[]}),{status:403});
  assert.throws(()=>f.accounts.manage(root,f.ids[5],'role','admin'),{status:403});
  assert.equal((await f.manage(0,'remove')).status,403);
  assert.equal((await f.manage(6,'super_admin')).status,400);
  assert.equal((await f.manage(8,'appoint')).status,409);
  f.office.feishuRoles={[tenant]:{mock8:{sales:'admin',boss:'boss'}}};
  assert(!f.roles(8).sales);assert(!f.roles(8).boss);
  assert.equal((await f.request(f.login(8),'admin/employees')).status,403);
  assert.equal((await f.request(f.root,'admin/sales-access',{employeeId:f.ids[4],action:'deny'})).status,200);
  assert.equal((await f.manage(4,'appoint')).status,409);
});

test('任命跨服务重建保留，调至另一个授权部门只保留销售，原管理会话不能再用',async t=>{
  const f=setup(t);await f.enable();
  assert.equal((await f.request(f.root,'admin/sales-policy',{departments:[dept,'od_east'],version:1})).status,200);
  const old=f.login(4);
  assert.equal((await f.manage(4,'appoint')).status,200);
  assert(!f.session(old).roles.includes('manager'));
  const manager=f.login(4);
  const other=createSalesAccounts({storage:f.storage,office:f.office,tenantKey:()=>tenant});
  assert.equal(other.officeRolesFor(other.directory.get(f.ids[4])).company,'sales_delegate');
  const elevated=f.session(manager);
  f.policy.observe(f.get(4),'od_east');
  assert.equal(f.roles(4).sales,'sales');
  assert(!f.roles(4).company);
  assert.throws(()=>f.accounts.currentSalesSession(elevated),{status:403});
  f.policy.observe(f.get(4),dept);
  assert(!f.roles(4).company);
  assert.equal((await f.request(manager,'admin/employees')).status,403);
});

test('分级管理配置拒绝错误租户、缺少超管和直接伪造的销售管理员',async t=>{
  const {readServiceConfig}=await import('../sales-inbox/service-config.mjs');
  const {writeFileSync}=await import('node:fs');
  const dir=mkdtempSync(join(tmpdir(),'governance-config-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'local.json');
  function read(key,employeeRoles){
    writeFileSync(file,JSON.stringify({office:{salesGovernance:{tenantKey:key},employeeRoles},company:{tenantKey:tenant}}));
    return readServiceConfig(file,{});
  }
  assert.throws(()=>read('other',{one:{sales:'admin'}}),/租户/);
  assert.throws(()=>read(tenant,{}),/超级管理员/);
  assert.throws(()=>read(tenant,{one:{sales:'admin'},two:{company:'sales_delegate'}}),/任命/);
  assert.equal(read(tenant,{one:{sales:'admin',boss:'boss'}}).office.salesGovernance.tenantKey,tenant);
});
