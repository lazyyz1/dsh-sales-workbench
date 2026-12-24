import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';
import { createOfficeApi } from '../sales-inbox/core/office-api.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { receptionIntakeStorage } from '../sales-inbox/core/reception-intake.mjs';
import { receptionState, singleReception } from '../sales-inbox/single-reception.mjs';
import { createIntakeHostSync } from '../sales-inbox/modules/intake-master/host-sync.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';

const tenantKey = 'office-synthetic', corpId = 'wwMock', appId = 'cli_mock';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'reception-'));
  const storage = initializeWorkbench(root);
  const feedDb = openIntakeDatabase(':memory:');
  t.after(() => { feedDb.close(); storage.close(); rmSync(root, { recursive:true, force:true }); });
  const office = { salesGovernance:{ tenantKey }, employeeRoles:{}, singleReception:{ enabled:true, employeeIds:[] } };
  let ms = Date.parse('2026-12-24T02:00:00Z');
  const now = () => ms;
  const accounts = createSalesAccounts({ storage, now, office, tenantKey:()=>tenantKey });
  const directory = accounts.directory;
  const person = (userId, sales) => {
    const identity = { appId, userId, tenantKey, openId:'ou_'+userId, name:userId };
    const { id } = directory.login(identity, null, { unassigned:true });
    office.employeeRoles[id] = { sales };
    return { id, cookie:accounts.loginCompanyFeishu(identity,{tenantKey}).headers.get('set-cookie').split(';')[0] };
  };
  const admin=person('admin','admin'), seller=person('seller','sales'), second=person('second','sales');
  const pilot = who => office.singleReception.employeeIds.push(who.id);
  const bind = (who,userId='mock-member') => directory.bind(who.id,{corpId,userId,name:'同名接待号'});
  const provider=createIntakeStore(feedDb,{now});
  provider.upsertCorp({corpId});
  let seq=0;
  function add(externalId, delta=0, extra={}) {
    const enteredAt=new Date(ms+delta).toISOString();
    provider.recordRelationEvent({ eventKey:'new-'+ ++seq, type:'added', corpId, externalId,
      followUserId:'mock-member', occurredAt:enteredAt, enteredAt, addWay:16, ...extra });
    return weComCustomerId(corpId,externalId);
  }
  const sync=()=>createIntakeHostSync({
    storage:receptionIntakeStorage(storage,accounts,office), tenantKey, now,
    fetchEvents:({afterSeq,limit,...opts})=>provider.listEventsSince(afterSeq,limit,opts),
    resolveOwner:directory.leadOwner,
  }).syncOnce();
  const config=()=>({corpId, enabled:true, agentId:'123456',secret:'test'});
  const api=createOfficeApi({accounts,storage,companyIdentity:()=>({tenantKey}),officeConfig:office,now,
    customerAccess:createCustomerAccess({storage,configuredCorps:()=>[corpId],now}),
    wecomLoginConfig:config, wecomLogin:{verifyMember:async userId=>({userId,corpId})},
    feishuLogin:{teamAppId:()=>appId}});
  const request=(who,path,body)=>api.handle(new Request('https://office.invalid/office-api/'+path,{
    method:body?'POST':'GET',headers:{cookie:who.cookie,origin:'https://office.invalid','content-type':'application/json'},
    ...(body&&{body:JSON.stringify(body)})}));
  const owner=id=>storage.getCustomer(id).body.owner.id;
  const fact=id=>storage.read(db=>db.prepare('SELECT owner_id,acquisition_kind FROM intake_event_facts WHERE customer_id=?').get(id));
  return {root,office,storage,accounts,directory,admin,seller,second,pilot,bind,add,sync,owner,fact,request,advance:n=>ms+=n};
}

test('接待试点只对指定员工生效，迁入号须逐任期确认，免接待不增加权限', t=>{
  const f=fixture(t);
  assert.equal(receptionIntakeStorage(f.storage,f.accounts,f.office),f.storage);
  f.pilot(f.seller);
  const p=f.directory.get(f.seller.id);
  assert.equal(receptionState(f.office,p),'missing');
  assert.equal(singleReception(f.office,{...p,feishu_tenant:'other'}),false);
  assert.equal(receptionState(f.office,f.directory.get(f.second.id)),'disabled');
  const row={corpId,userId:'m',status:'active',method:'migrated',bindingStatus:'verified',boundAt:'2026-12-01T00:00:00Z'};
  p.wecomAccounts=[row];
  assert.equal(receptionState(f.office,p),'conflict');
  f.office.singleReception.retained=[{employeeId:p.id,corpId,userId:row.userId,boundAt:row.boundAt}];
  assert.equal(receptionState(f.office,p),'ready');
  row.boundAt='2026-12-22T00:00:00Z';
  assert.equal(receptionState(f.office,p),'conflict');
  f.pilot(f.admin);
  f.office.employeeRoles[f.admin.id].boss='boss';
  assert.equal(receptionState(f.office,f.directory.get(f.admin.id)),'exempt');
  const file=join(f.root,'config.json');
  const read=()=>{writeFileSync(file,JSON.stringify({office:f.office}));return readServiceConfig(file,{})};
  assert.equal(read().office.singleReception.enabled,true);
  f.pilot(f.admin);
  assert.throws(read,/一人一号/);
});

test('工作台新客按同一有效任期分配，边界前迟到和内部转接暂存，重复消费不改主责',async t=>{
  const f=fixture(t);
  f.pilot(f.seller);f.bind(f.seller);
  const earlier=f.add('early',-1000), exact=f.add('exact'), internal=f.add('internal',0,{addWay:202});
  await f.sync();
  assert.match(f.owner(earlier),/^unclaimed-/);
  assert.equal(f.owner(exact),f.seller.id);
  assert.equal(f.fact(exact).owner_id,f.seller.id);
  assert.equal(f.fact(earlier).owner_id,'');
  assert.equal(f.fact(internal).acquisition_kind,'internal');
  assert.match(f.owner(internal),/^unclaimed-/);
  await f.sync();
  assert.equal(f.storage.listCustomers().length,3);
  const queue=await (await f.request(f.admin,'admin/unclaimed')).json();
  assert.equal(queue.singleReception,true);
  assert.equal(queue.accounts[0].customers.length,2);
  assert.equal(queue.accounts[0].customers.some(row=>row.suffix===earlier.slice(-8)),true);
  assert.equal((await f.request(f.seller,'admin/unclaimed')).status,403);
  assert.equal((await f.request(f.admin,'admin/unclaimed/preview',{employeeId:f.seller.id,userId:'mock-member'})).status,400);
});

test('换人后迟到事件保留原接待人，空档不归人，既有客户不因换号转移',async t=>{
  const f=fixture(t); f.pilot(f.seller);f.pilot(f.second); f.bind(f.seller);
  const original=f.add('original');await f.sync();
  f.advance(3000);
  const change={employeeId:f.seller.id,keepUserId:null};
  const preview=await (await f.request(f.admin,'admin/reception/preview',change)).json();
  assert.equal(preview.customers,1);
  assert.equal((await f.request(f.admin,'admin/reception/confirm',{...change,preview:preview.preview,reason:'合成换人'})).status,200);
  f.advance(3000); f.bind(f.second);
  const former=f.add('former',-5000),gap=f.add('gap',-3000),latest=f.add('latest');
  await f.sync();
  assert.equal(f.owner(original),f.seller.id);
  assert.equal(f.fact(former).owner_id,f.seller.id);
  assert.match(f.owner(former),/^unclaimed-/);
  assert.match(f.owner(gap),/^unclaimed-/);
  assert.equal(f.owner(latest),f.second.id);
});

test('安全回退保留员工名单并暂停新客自动分配，普通关闭仍兼容原流程', async t=>{
  const f=fixture(t); f.bind(f.seller); f.pilot(f.seller);
  f.office.singleReception.enabled=false;
  assert.equal(f.accounts.protectedReception(f.directory.get(f.seller.id)),false);
  f.office.singleReception.guardOnly=true;
  assert.equal(f.accounts.protectedReception(f.directory.get(f.seller.id)),true);
  assert.equal((await f.request(f.seller,'wecom/unbind',{userId:'mock-member'})).status,409);
  assert.equal((await f.request(f.admin,'admin/unclaimed/assign',{employeeId:f.seller.id})).status,409);
  const id=f.add('held');await f.sync();
  assert.match(f.owner(id),/^unclaimed-/);
  assert.equal(f.fact(id).owner_id,f.seller.id);
  assert.equal(f.directory.wecomAccounts(f.seller.id).length,1);
});

test('管理端逐人收口，冲突不选主号，无权、空确认与重复确认均拦截',async t=>{
  const f=fixture(t); f.bind(f.seller);f.bind(f.seller,'other');f.pilot(f.seller);
  const id=f.add('not-auto');await f.sync();
  assert.match(f.owner(id),/^unclaimed-/);
  const state=async()=> (await (await f.request(f.seller,'me')).json()).receptionState;
  assert.equal(await state(),'conflict');
  assert.equal((await f.request(f.seller,'wecom/primary',{userId:'other'})).status,409);
  const req={employeeId:f.seller.id,keepUserId:'other'};
  assert.equal((await f.request(f.second,'admin/reception/preview',req)).status,403);
  const p=await (await f.request(f.admin,'admin/reception/preview',req)).json();
  assert.equal(p.retireCount,1);
  const post=reason=>f.request(f.admin,'admin/reception/confirm',{...req,reason,preview:p.preview});
  assert.equal((await post('')).status,400);
  assert.equal((await post('模拟核验')).status,200);
  assert.equal(await state(),'ready');
  assert.equal((await post('不能重放')).status,409);
  assert.equal(f.owner(id).startsWith('unclaimed-'),true);
});
