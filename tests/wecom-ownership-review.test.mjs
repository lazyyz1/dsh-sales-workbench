import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { fixture } from './fixtures/wecom-claim.mjs';
import { createOfficeApi } from '../sales-inbox/core/office-api.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { createOwnershipReview } from '../sales-inbox/core/wecom-ownership-review.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { auditSalesIntake } from '../scripts/audit-sales-intake.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';

const panel='DSH_SALES_WECOM_OWNERSHIP_REVIEW', job='DSH_SALES_WECOM_TRANSFER_CHECK_JOB';
const path='admin/wecom-ownership-review';
const from='origin', to='target', external='privateCustomer';
function setup(t, full=false) {
  const f=fixture(t,0);
  const {storage,accounts,now,env,office,corpId,tenantKey,directory,other,target}=f;
  const tenant=()=>tenantKey, cfg={corpId,secret:'never-return'}, config=()=>cfg;
  const rolesFor=p=>accounts.officeRolesFor(p,office);
  for (const [person,userId] of [[other,from],[target,to],[target,'second']])
    directory.bind(person.id,{corpId,userId,name:userId});
  f.advance(3000);
  const addCard=(externalId,extra={})=>{
    const id=f.id(externalId);
    storage.insertCustomer({id,tenantKey,name:'private-name',owner:{id:other.id,name:'seller'},events:[],
      wecom:{corpId,memberId:from,externalId},...extra});
    return id;
  };
  const customerId=addCard(external);
  const members={[to]:[external]};
  if (full) {
    Object.assign(members,{[from]:['same','multi'],second:['multi','ambiguous'],free:['unbound']});
    members[to].push('ambiguous','won','deal','absent','pending','wrong');
    for (const e of ['same','multi','ambiguous','unbound','absent','empty','deal','pending']) addCard(e);
    addCard('won',{crmV2:{stage:'won'}});
    addCard('wrong',{tenantKey:'another-tenant'});
    storage.doc('customer-deals').set('d',{customerId:f.id('deal'),status:'confirmed'});
    storage.doc('sales-active-handovers').set('h',{customerId:f.id('pending'),state:'pending'});
    members[from].push('absent');
  }
  f.scan(false,members);
  if (full) {
    const db=new DatabaseSync(f.file);
    db.prepare("UPDATE intake_ledger SET friend_status='unknown_missing' WHERE follow_userid=? AND external_userid='absent'").run(from);
    db.close();
  }
  const times=[], details=[];
  const api={
    async post(route,body) {
      times.push([route,body.handover_userid,body.takeover_userid,storage.read(db=>db.isTransaction)]);
      await f.wait?.();
      if (f.fail) throw Error('private-server-error');
      return {customer:[external,'won','otherReceipt'].map(external_userid=>({external_userid,status:f.status??1,
        takeover_time:Math.floor(now()/1000),message:'private-message'}))};
    },
    async detail(id) {
      details.push([id,storage.read(db=>db.isTransaction)]);
      return {follows:(f.followers??[to]).map(userid=>({userid}))};
    },
  };
  const offboarding=createOffboarding({storage,accounts,tenant,rolesFor,now,settings:{get:()=>null},platforms:{wecom:()=>api}});
  const customerAccess=createCustomerAccess({storage,configuredCorps:()=>[corpId],now});
  const options={storage,accounts,office,customerAccess,offboarding,tenant,config,env,now,automaticJobs:true,paused:()=>!!f.paused};
  const review=createOwnershipReview(options);
  f.api=createOfficeApi({ownershipReview:review,storage,accounts,env,officeConfig:office,now,offboarding,customerAccess,
    wecomLoginConfig:config,companyIdentity:()=>({tenantKey}),feishuLogin:{teamAppId:()=> 'cli_test'}});
  env[panel]='1';
  const views=()=>storage.read(db=>db.prepare('SELECT customer_id FROM customer_view_audit').all().map(r=>r.customer_id));
  const card=()=>storage.getCustomer(customerId);
  const pair=async()=>{
    const result=await f.call(path+'/check',{});
    const item=result.items.find(r=>r.customerId===customerId);
    assert.equal(item?.checkState,'confirmed',JSON.stringify(result));
    return {corpId,from,to,customerId,mode:'active',version:item.version,reviewKey:item.reviewKey};
  };
  return Object.assign(f,{options,review,times,details,customerId,views,card,pair,members,cfg});
}

test('七类互斥，保留多号共存、成交、待交接和缺证保护，跨租户只报冲突',async t=>{
  const f=setup(t,true);
  const result=await f.call(path);
  assert.deepEqual(result.summary,{aligned:1,multipleValid:1,transferCandidate:1,missingEvidence:2,
    unboundTarget:1,protectedWon:2,manualConflict:3});
  assert.equal(result.items.length,Object.values(result.summary).reduce((a,b)=>a+b));
  for (const [id,category] of [['multi','multipleValid'],['absent','missingEvidence'],['empty','missingEvidence'],
    ['ambiguous','manualConflict'],['pending','manualConflict'],['deal','protectedWon'],['unbound','unboundTarget']]) {
    const item=result.items.find(r=>r.label.endsWith(f.id(id).slice(-8)));
    assert.equal(item.category,category);
    assert.equal(item.reviewKey,undefined);
  }
  assert.doesNotMatch(JSON.stringify(result),/private|never-return|another-tenant|WECOM-/);
  assert.equal(f.times.length,0);
  for (const extra of [{stage:'已成交'},{crmV2:{terminalType:'won'}}]) {
    f.storage.updateCustomer(f.customerId,c=>({...c,...extra}));
    assert.equal(f.review.read().summary.protectedWon,3);
  }
});

test('双开关严格独立，只接受有效销售超管管理会话，定时任务受沙箱和自动任务限制',async t=>{
  const f=setup(t);
  for (const value of [undefined,0,1,'true','0']) {
    f.env[panel]=f.env[job]=value;
    await f.call(path,undefined,f.admin,404);
    await f.call(path+'/check',{},f.admin,404);
    assert.equal(f.review.jobEnabled(),false);
    await assert.rejects(f.review.checkTransfers(),{status:409});
    assert.equal((await f.call('admin/employees')).salesSetup.ownershipReview,undefined);
  }
  f.env[panel]='1';
  assert.equal((await f.call('admin/employees')).salesSetup.ownershipReview,true);
  assert.equal((await f.call(path)).jobEnabled,false);
  await f.call(path,undefined,f.other,403);
  await f.call(path+'/check',{},f.target,403);
  await f.call(path+'/check',{customerIds:[f.customerId]},f.admin,400);
  await f.call(path+'/check',{});
  f.env[panel]='0'; f.env[job]='1';
  await f.call(path,undefined,f.admin,404);
  f.paused=true;
  await assert.rejects(f.review.checkTransfers(),{status:409});
  f.paused=false;
  await assert.rejects(createOwnershipReview({...f.options,automaticJobs:false}).checkTransfers(),{status:409});
  assert.equal((await f.review.checkTransfers()).confirmed,1);
  assert.equal(f.times.length,2);
});

test('扫描与核验只查询候选，无查看留痕、客户写入、M1 水位和关系修改，无事务内请求',async t=>{
  const f=setup(t,true);
  f.env[job]='1';
  const bytes=readFileSync(f.file), before=f.storage.listCustomers();
  assert.equal((await f.review.checkTransfers()).confirmed,1);
  const result=await f.call(path+'/check',{});
  assert.equal(result.lastCheck.checked,1);
  assert.deepEqual(f.times,Array(2).fill(['/externalcontact/transfer_result',from,to,false]));
  assert.deepEqual(f.details,Array(2).fill([external,false]));
  assert.deepEqual(f.views(),[]);
  assert.deepEqual(f.storage.listCustomers(),before);
  assert.deepEqual(readFileSync(f.file),bytes);
  const stored=f.storage.doc('wecom-ownership-review-state').entries();
  assert.equal(stored.length,1);
  assert.doesNotMatch(JSON.stringify(stored),/private|never-return|WECOM-|origin|target/);
  f.fail=true;
  const failed=await f.call(path+'/check',{});
  assert.equal(failed.lastCheck.failed,1);
  assert.equal(failed.items.some(r=>r.reviewKey),false);
  assert.doesNotMatch(JSON.stringify(failed),/private/);
});

test('缺库、部分轮询和超时均不推荐转接，补证后恢复，待接管账户仍阻断',async t=>{
  const f=setup(t);
  f.down=true;
  assert.equal(f.review.read().summary.missingEvidence,1);
  f.down=false;
  f.scan(true,f.members);
  assert.equal(f.review.read().summary.missingEvidence,1);
  f.scan(false,f.members);
  f.advance(300001);
  assert.equal(f.review.read().summary.missingEvidence,1);
  await f.call(path+'/check',{},f.admin,409);
  assert.equal(f.times.length,0);
  f.scan(false,f.members);
  assert.equal(f.review.read().summary.transferCandidate,1);
  f.storage.doc('wecom-takeovers').set(JSON.stringify([f.corpId,to]),{tenant:f.tenantKey});
  assert.equal(f.review.read().summary.manualConflict,1);
});

test('27 户原号仍在的多号共存均无需核验，原主责或 M1 变动阻断在途确认',async t=>{
  const f=setup(t);
  const shared=Array.from({length:27},(_,i)=>'shared'+i);
  const {body}=f.card();
  for (const id of shared) f.storage.insertCustomer({...body,id:f.id(id),wecom:{...body.wecom,externalId:id}});
  f.scan(false,{[from]:shared,[to]:[...shared,external]});
  assert.equal(f.review.read().summary.multipleValid,27);
  const pair=await f.pair();
  assert.deepEqual(f.details,[[external,false]]);
  const {rows}=await f.call('admin/transfer/check',pair);
  const submit={...pair,confirmation:rows[0].confirmation};
  f.wait=()=>f.scan(true,f.members);
  await f.call('admin/transfer/confirm',submit,f.admin,409);
  assert.equal(f.card().owner_id,f.other.id);
  f.scan(false,{[from]:shared,[to]:[...shared,external]});
  f.wait=()=>f.storage.updateCustomer(f.customerId,c=>({...c,owner:{id:f.admin.id}}));
  await f.call('admin/transfer/confirm',submit,f.admin,409);
  assert.equal(f.card().owner_id,f.admin.id);
  assert.equal(f.card().body.events.length,0);
});

test('手动和后台互斥，配置、授权、客户或开关改变后丢弃在途结果',async t=>{
  const f=setup(t);
  f.env[job]='1';
  const latch=Promise.withResolvers();
  f.wait=()=>latch.promise;
  const running=f.review.checkTransfers();
  await f.call(path+'/check',{},f.admin,409);
  assert.equal(f.times.length,1);
  f.cfg.secret='changed';
  latch.resolve();
  await assert.rejects(running,{status:409});
  f.wait=()=>{f.storage.updateCustomer(f.customerId,c=>({...c,updated:true}));};
  await assert.rejects(f.review.checkTransfers(),{status:409});
  f.wait=()=>{f.env[job]='0';};
  await assert.rejects(f.review.checkTransfers(),{status:409});
  f.wait=()=>{f.office.employeeRoles[f.admin.id]={sales:'sales'};};
  await f.call(path+'/check',{},f.admin,403);
  assert.deepEqual(f.storage.doc('wecom-ownership-review-state').entries(),[]);
  assert.deepEqual(f.views(),[]);
});

test('单户点击严格重查版本、目标销售、实际好友及回执，仅所选客户留痕并成功移交一次',async t=>{
  const f=setup(t,true);
  const check='admin/transfer/check', confirm='admin/transfer/confirm';
  const first=await f.pair();
  f.storage.updateCustomer(f.customerId,c=>({...c,note:'new'}));
  await f.call(check,first,f.admin,409);
  assert.equal(f.review.read().items.some(r=>r.reviewKey),false);
  const pair=await f.pair();
  const {rows}=await f.call(check,pair);
  assert.equal(rows.length,1);
  assert.ok(rows[0].confirmation);
  const submit={...pair,confirmation:rows[0].confirmation};
  const {reviewKey,...stripped}=submit;
  await f.call(confirm,stripped,f.admin,409);
  f.status=3;
  await f.call(confirm,submit,f.admin,409);
  f.status=1; f.followers=[to,'second'];
  await f.call(confirm,submit,f.admin,409);
  f.followers=[to];
  f.office.employeeRoles[f.target.id]={sales:null};
  await f.call(confirm,submit,f.admin,409);
  f.office.employeeRoles[f.target.id]={sales:'sales'};
  f.storage.doc('customer-deals').set('live',{customerId:f.customerId,status:'confirmed'});
  await f.call(confirm,submit,f.admin,409);
  f.storage.doc('customer-deals').delete('live');
  assert.equal(f.card().owner_id,f.other.id);
  assert.equal((await f.call(confirm,submit)).ownerId,f.target.id);
  assert.equal(f.card().body.wecom.memberId,to);
  await f.call(confirm,submit,f.admin,409);
  assert.equal(f.card().body.events.length,1);
  assert.deepEqual(f.views(),[f.customerId]);
  assert.equal(f.review.read().summary.transferCandidate,0);
});

test('同一工作号组合只查一轮，管理页只为回执符合的客户提供单户操作，点击后刷新',async t=>{
  const f=setup(t,true);
  f.storage.insertCustomer({...f.card().body,id:f.id('noReceipt'),wecom:{...f.card().body.wecom,externalId:'noReceipt'}});
  f.members[to].push('noReceipt');
  f.scan(false,f.members);
  const html=readFileSync(new URL('../deploy/linux/office-admin.html',import.meta.url),'utf8');
  const code=html.slice(html.indexOf('const ownershipPath='),html.indexOf('function employeesView()'));
  const state={ownership:await f.call(path),employees:[{id:f.target.id,name:'指定接手人'}]};
  const calls=[], notices=[];
  const draw=runInNewContext(code+';ownershipView',{
    state,loading:false,writing:false,ready:true,failed:{},syncStatus(){},when:()=>'',notice:text=>notices.push(text),
    el:(tag,props,...children)=>({tag,props,children:children.flat()}),
    api:(route,body)=>{calls.push(route);return f.call(route.slice('/office-api/'.length),body);},
    load:async()=>{state.ownership=await f.call(path);},
  });
  function buttons(node) {
    return node?.tag==='button' ? [node] : node?.children?.flatMap(buttons) ?? [];
  }
  assert.equal(buttons(draw()).length,1);
  await buttons(draw())[0].props.onclick();
  assert.equal(f.times.length,1);
  assert.equal(state.ownership.lastCheck.checked,2);
  assert.equal(state.ownership.lastCheck.confirmed,1);
  const controls=buttons(draw());
  assert.equal(controls.length,2);
  await controls[1].props.onclick();
  assert.deepEqual(calls,['/office-api/'+path+'/check','/office-api/admin/transfer/check','/office-api/admin/transfer/confirm']);
  assert.equal(f.times.length,3);
  assert.match(notices.at(-1),/已移交/);
  assert.equal(buttons(draw()).length,1);
  assert.equal(f.storage.getCustomer(f.id('noReceipt')).owner_id,f.other.id);
  assert.deepEqual(f.views(),[f.customerId]);
});

test('调度器只为允许自动任务且显式开启的实例注册回执查询，不恢复旧企微轮询',async t=>{
  for (const [value,preview] of [['0',false],['1',false],['1',true]]) {
    const folder=mkdtempSync(join(tmpdir(),'ownership-scheduler-'));
    t.after(()=>rmSync(folder,{recursive:true,force:true}));
    if (preview) writeFileSync(join(folder,'portrait-acceptance.local'),'');
    const clock={now:Date.now,setInterval:fn=>fn,clearInterval(){}};
    const core=createWorkbenchCore({dataDir:folder,clock,fetch:async()=>assert.fail('unexpected network'),
      config:{cloud:true,workerHome:folder,intakeMaster:{fetchEvents:async()=>({events:[]})},
        env:{[job]:value,DSH_SALES_CONFIG_KEY:'ab'.repeat(32),DSH_SALES_PAUSE_AI:'1'}}});
    try {
      await core.start();
      const {timers}=core.health().scheduler;
      assert.equal(timers.includes('wecom-transfer-check'),value==='1' && !preview);
      assert.equal(timers.includes('wecom-api-sync') || timers.includes('wecom-sync'),false);
    } finally { await core.stop(); }
  }
});

test('离线只读快照复用七类判定，只新增匿名计数',t=>{
  const f=setup(t,true);
  const file=join(f.folder,'core.snapshot.sqlite');
  f.storage.transaction(()=>f.storage.read(db=>{
    ensureIntakeFacts(db);
    for (const {id} of [f.other,f.target]) db.prepare("INSERT OR REPLACE INTO people_access VALUES(?,'[\"sales\"]','[]')").run(id);
  }));
  f.storage.read(db=>db.prepare('VACUUM INTO ?').run(file));
  const before=[file,f.file].map(p=>readFileSync(p));
  const [core,m1]=[file,f.file].map(p=>new DatabaseSync(p,{readOnly:true}));
  try {
    for (const db of [core,m1]) db.exec('PRAGMA query_only=ON; BEGIN');
    const source={revision:'66440e4',capturedAt:new Date(f.now()).toISOString()};
    const result=auditSalesIntake(core,m1,{tenant:f.tenantKey,corpId:f.corpId,verifiedCompany:true,
      from:'2026-12-29',through:'2026-12-29',workbench:source,intake:source},'synthetic-test-salt');
    assert.deepEqual(result.counts.ownershipReview,f.review.read().summary);
    assert.equal(result.counts.customers,11);
    assert.doesNotMatch(JSON.stringify(result),/private|WECOM-|wwClaim|tenant-claim|never-return/);
  } finally { core.close(); m1.close(); }
  assert.deepEqual([file,f.file].map(p=>readFileSync(p)),before);
});
