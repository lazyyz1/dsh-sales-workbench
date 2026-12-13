import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const plans=id=>'customers/'+id+'/followups';
const edit=(f,id,version,field,value,options={})=>f.http(plans(id)+'/profile',
  { body:{ version,field,...(value === null ? { restore:true } : { value }) }, ...options });

test('画像卡 · 修改城市、机构、需求、顾虑、决策人与旧画像共用一份档案，列表可跨页检索新机构，恢复回到原资料',async t=>{
  const f=fixture(t);
  f.customer('own',f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,corpName:'原始机构'}});
  const prior=f.storage.getCustomer('own');
  let snapshot=await f.http(plans('own'));
  assert.deepEqual(snapshot.profileEdit.editable,['city','org','need','worry','buyer','preference']);
  const first=snapshot.profileEdit.version;
  for(const [field,value] of Object.entries({city:'杭州',org:'新的校区',need:'排课',worry:'时间太赶',buyer:'校长审批'})){
    snapshot=await edit(f,'own',snapshot.profileEdit.version,field,value);
    assert.equal(snapshot.profile[field],value);
    assert.ok(snapshot.profileEdit.manual.includes(field));
    assert.equal(snapshot.profileSources[field].source,'销售手动确认');
    assert.equal((await f.http(plans('own'))).profile[field],value);
  }
  await edit(f,'own',first,'city','苏州',{status:409});
  const old=await f.http('customers/own/portrait');
  assert.equal(Object.keys(old.fields).length,6);
  assert.equal(old.fields.city.value,'杭州');
  assert.equal(old.fields.needDirection.value,'排课');
  assert.equal(old.fields.blocker.value,'时间太赶');
  assert.equal(old.fields.decision.value,'校长审批');
  const find=()=>f.http('customers?scope=mine&planBucket=all&q='+encodeURIComponent('新的校区'));
  assert.equal((await find()).items[0].organization,'新的校区');
  snapshot=await edit(f,'own',snapshot.profileEdit.version,'org',null);
  assert.equal(snapshot.profile.org,'原始机构');
  assert.equal((await find()).items.length,0);
  assert.deepEqual(f.storage.getCustomer('own'),prior);
});

test('画像卡 · 偏好不改联系授权，拒绝电话号码、非白名单内容、跨人操作和过期版本',async t=>{
  const f=fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'}});
  f.customer('own');
  const start=await f.http(plans('own'));
  const v=start.profileEdit.version;
  await edit(f,'own',v,'city','电话 13912345678',{ status:400 });
  await edit(f,'own',v,'preference',{channel:'绕过联系限制',period:''},{ status:400 });
  await edit(f,'own',v,'__proto__','错误',{status:400});
  await edit(f,'own',v,'org','改机构',{who:f.boss,status:403});
  assert.equal((await f.http(plans('own'),{who:f.boss})).profileEdit,undefined);
  const saved=await edit(f,'own',v,'preference',{channel:'微信文字优先',period:'下午方便联系'});
  assert.equal(saved.profile.preference,'微信文字优先 · 下午方便联系');
  assert.equal((await f.http(plans('own'))).restriction,null);
  await edit(f,'own',v,'preference',null,{status:409});
  const reset=await edit(f,'own',saved.profileEdit.version,'preference',null);
  assert.equal(reset.profile.preference,'');
  assert.equal(reset.profileEdit.manual.includes('preference'),false);
});

test('画像卡 · 客户改为仅文字或勿扰时，过去的电话偏好立即失效，不能以手工修改解禁',async t=>{
  const f=fixture(t);
  const id=weComCustomerId(f.corp,'hold');
  f.customer(id,f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,externalId:'hold'}});
  const store=createEvidenceStore(f.storage.open(),{now:f.now});
  const add=(key,content)=>store.insertMessage({id:key,tenantKey:'tenant',corpId:f.corp,customerId:id,
    source:'screenshot_vlm',batchId:key,direction:'incoming',content,occurredAt:f.now(),timeEstimated:false});
  const user=await f.http(plans(id));
  const preference={channel:'电话优先',period:'下午方便联系'};
  await edit(f,id,user.profileEdit.version,'preference',preference);
  add('text','只发文字，不要打电话');
  const text=await f.http(plans(id));
  assert.equal(text.restriction,'text');
  assert.doesNotMatch(text.profile.preference,/电话优先/);
  assert.deepEqual(text.profileEdit.channels,['微信文字优先']);
  await edit(f,id,text.profileEdit.version,'preference',preference,{status:400});
  add('stop','不要再联系我');
  const stop=await f.http(plans(id));
  assert.equal(stop.restriction,'stop');
  assert.ok(!stop.profileEdit.editable.includes('preference'));
  await edit(f,id,stop.profileEdit.version,'preference',null,{status:400});
  assert.equal((await f.http(plans(id))).restriction,'stop');
});
