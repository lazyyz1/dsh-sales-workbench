import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weComCustomerId, applyWeComLifecycle } from '../sales-inbox/wecom-leads.mjs';
import { checkPair, evaluateTransfer, transferResults } from '../sales-inbox/core/transfer-results.mjs';
import { reconcileFollowupAcl } from '../sales-inbox/followup-acl.mjs';
import { fakeFeishu } from './fixtures/followup-data.mjs';
import { handoffCustomer } from '../sales-inbox/core/customer-handoff.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { transferBacklog } from '../scripts/audit-sales-intake.mjs';

const tenant = 'tenant', corp = 'wwSim', from = 'origin', to = 'target';
const now = Date.parse('2026-12-16T10:00:00+08:00');
const receiver = { id:'P-in',name:'新接手人',status:'active',feishu_tenant:tenant };
const card = id => ({ id:weComCustomerId(corp,id), tenantKey:tenant, owner:{id:'P-old'}, events:[],
  wecom:{corpId:corp,externalId:id,memberId:from,state:'first',addedMemberId:from,addWay:16},
  crmV2:{contactRestricted:true,nextFollowAt:'2026-12-24',sabcGrade:'A'},nextStep:'依约再联系' });
const row = (id,status=1) => ({external_userid:id,status,takeover_time:now/1000});

test('V4 交接预演只读检查截图、转写和飞书队列，未知来源不视为零', t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE screenshot_jobs(tenant_key,corp_id,state);
    INSERT INTO screenshot_jobs VALUES('tenant','wwSim','queued'),('other','wwSim','running');
    CREATE TABLE phone_recordings(recording_id,customer_id,tenant);
    INSERT INTO phone_recordings VALUES('recording','customer','tenant');
    CREATE TABLE audio_transcription_jobs(recording_id,customer_id,state);
    INSERT INTO audio_transcription_jobs VALUES('recording','customer','running');
    CREATE TABLE customers(id,body);
    INSERT INTO customers VALUES('customer','{"wecom":{"corpId":"wwSim"}}');
    CREATE TABLE documents(namespace,body);
    INSERT INTO documents VALUES('customer-followup-outbox','{"phase":"partial","customerId":"customer"}');
    PRAGMA query_only=ON;`);
  assert.deepEqual(transferBacklog(db,db,tenant,corp),{screenshots:{queued:1},recordings:{running:1},archive:{partial:1},intake:null});
});

test('V4 135 位合成离职回执逐户复算，115 位候选、11 位多接待、9 位拒绝，十人部分成功批次只选择八人', () => {
  for (const [n,success,refused,multiple] of [[135,126,9,11],[10,8,1,0]]) {
    const rows = Array.from({length:n},(_,i)=>row('x'+i,i<success?1:i<success+refused?3:2));
    const results = transferResults([...rows,...rows.toReversed()]);
    const counts = {};
    for (const [id,result] of results) {
      const status = evaluateTransfer({result,card:card(id),corp,from,to,receiver,original:'P-old',tenant,now,
        relation:Number(id.slice(1))<multiple?'multiple':'matched'});
      counts[status] = (counts[status] || 0)+1;
    }
    assert.equal(results.size,n);
    assert.deepEqual(counts,n===135?{multiple:11,candidate:115,rejected:9}:{candidate:8,rejected:1,submitted:1});
  }
});

test('V4 空结果、冲突、未核验、跨公司、迟到以及同人换号分别判定，不能覆盖新分配', () => {
  const record = row('x');
  const check = extra => evaluateTransfer({result:transferResults([record]).get('x'),card:card('x'),
    corp,from,to,receiver,original:'P-old',tenant,now,relation:'matched',...extra});
  assert.equal(check({result:undefined}),'unknown');
  assert.equal(check({result:transferResults([record,row('x',3)]).get('x')}),'ambiguous');
  assert.equal(check({result:transferResults([row('x',4)]).get('x')}),'capacity');
  assert.equal(check({receiver:null}),'unbound');
  assert.equal(check({tenant:'foreign'}),'unavailable');
  assert.equal(check({submittedAt:now+2000}),'stale');
  assert.equal(check({card:{...card('x'),owner:receiver}}),'matched');
  assert.equal(check({card:{...card('x'),owner:{id:'manual'}}}),'manual');
});

test('V3 归属核对限定单户后仍拒绝多接待、矛盾回执和失权接手人，原整对查询保持兼容',async()=>{
  const detail=[];
  const run=(extra={})=>checkPair({corp,tenant,from,to,now:()=>now,check:()=>{},
    customerIds:new Set([card('selected').id]),
    api:{detail:async id=>{detail.push(id);return {follows:[{userid:to},{userid:from}]};}},
    pages:async()=>[row('selected'),row('other')],
    storage:{read:fn=>fn({prepare:()=>({get:()=>({employee_id:'P-old'})})}),
      getCustomer:id=>({body:card(id===card('selected').id?'selected':'other')})},
    directory:{bindingOwner:()=>({...receiver,wecomAccounts:[{corpId:corp,userId:to,bindingStatus:'verified',
      boundAt:new Date(now-1000).toISOString()}]})},eligible:()=>true,...extra});
  assert.deepEqual((await run()).rows.map(r=>r.relation),['multiple']);
  assert.deepEqual(detail,['selected']);
  assert.equal((await run({pages:async()=>[row('selected'),row('selected',3)]})).rows[0].relation,'ambiguous');
  assert.equal((await run({eligible:()=>false})).rows[0].relation,'unbound');
  assert.equal((await run({customerIds:undefined})).rows.length,2);
});

test('V4 轮询观察到转接或多人关系，待核期间不抢主责、不改旧约定和获客来源', () => {
  for (const ways of [[202],[201],[16,16]]) {
    const before = card('x');
    const relations = ways.map((addWay,i)=>({memberId:i?'other':to,addWay,createtime:now/1000}));
    const changed = applyWeComLifecycle(before,{corpId:corp,externalId:'x',memberId:to,ownerName:'新成员',
      operationId:'observation',kind:'owner-changed',matchingClues:{relations}},new Date(now).toISOString(),Error);
    assert.equal(changed.owner.id,'P-old');
    assert.equal(changed.wecom.state,'first');
    assert.equal(changed.nextStep,before.nextStep);
    assert.deepEqual(changed.crmV2,before.crmV2);
    assert.equal(changed.events.length,0);
    assert.ok(changed.wecom.transferReview);
  }
});

test('V4 79 份模拟待核原件与 9 份对照，权限不足或缺目录时零误移动，原编号及批注不变', async () => {
  const api = fakeFeishu();
  const target = {space:'100',rootNode:'root-node',allowMove:true};
  const originals = [];
  for (let i=0;i<88;i++) {
    const verified = await api.create('100','seller-node-1','模拟档案'+i);
    const binding = {nodeToken:verified.node_token,documentId:verified.obj_token,owner:'old',parent:'seller-node-1'};
    originals.push([binding,structuredClone(api.documents.get(binding.documentId))]);
    if (i>=79) continue;
    const acl = await reconcileFollowupAcl({api,binding,target,verified,owner:'new',parent:i<74?'seller-node-2':null,
      active:()=>{},membersFor:id=>[{member_id:id,member_type:'userid'}],formerOwners:['old'],now:()=>now});
    assert.equal(acl.status,'acl-review-needed');
    assert.match(acl.issues.join(),i<74?/编辑权限/:/目录尚未/);
  }
  assert.equal(api.calls.some(r=>['grant','revoke','move'].includes(r.op)),false);
  for (const [binding,original] of originals) {
    assert.equal(api.nodes.get(binding.nodeToken).obj_token,binding.documentId);
    assert.deepEqual(api.documents.get(binding.documentId),original);
  }
});

test('原号换人后组织内只读链接可保留，在职原销售查编辑权，离职员工查读取权，越界分享不迁档',async()=>{
  for (const [scope,employed,access,expected] of [
    ['tenant_readable',true,'denied','verified'],['tenant_readable',false,'denied','verified'],
    ['tenant_readable',true,'allowed','acl-review-needed'],['tenant_readable',false,'allowed','acl-review-needed'],
    ['tenant_readable',true,'unverified','acl-review-needed'],['tenant_editable',true,'denied','acl-review-needed'],
    ['anyone_readable',false,'denied','acl-review-needed'],['unknown',true,'denied','acl-review-needed'],
  ]) {
    const api=fakeFeishu(),verified=await api.create('100','seller-node-1','原件');
    const binding={nodeToken:verified.node_token,documentId:verified.obj_token,owner:'old',parent:'seller-node-1'};
    const before=structuredClone(api.documents.get(binding.documentId));
    const target={space:'100',rootNode:'root-node',allowMove:true};
    api.permissions.set('seller-node-2',[{member_type:'userid',member_id:'new',perm:'edit',perm_type:'container'}]);
    for(const token of [binding.nodeToken,binding.documentId,'seller-node-2','root-node']) api.links.set(token,scope);
    const probes=[];
    api.probeAccess=async(resource,id,action)=>{probes.push([id,action]);return access};
    const acl=await reconcileFollowupAcl({api,binding,target,verified,owner:'new',parent:'seller-node-2',
      active:()=>{},membersFor:id=>[{member_type:'userid',member_id:id}],isCurrentMember:()=>employed,
      formerOwners:['old'],now:()=>now});
    assert.equal(acl.status,expected,scope+' '+employed+' '+access);
    if(scope==='tenant_readable'){
      assert.deepEqual(probes,[['old',employed?'edit':'view'],['old',employed?'edit':'view']]);
      assert.equal(acl.organizationReadable,true);
    } else assert.ok(!api.calls.some(c=>['move','grant','revoke'].includes(c.op)));
    assert.deepEqual(api.documents.get(binding.documentId),before);
  }
});

test('V4 模拟归属变更中断时事务回退，隔离快照可复核，跟进与客资原始证据保留', t => {
  const folder = mkdtempSync(join(tmpdir(),'v4-rehearsal-'));
  const storage = initializeWorkbench(folder);
  t.after(()=>{ storage.close();rmSync(folder,{recursive:true,force:true}); });
  const lead = card('replay');
  storage.insertCustomer(lead);
  const backup = join(folder,'before.snapshot.sqlite');
  storage.read(db=>db.prepare('VACUUM INTO ?').run(backup));
  assert.throws(()=>storage.transaction(()=>{
    handoffCustomer({storage,lead,person:receiver,actor:receiver,reason:'模拟',now:()=>now});
    throw new Error('模拟中断');
  }),/模拟中断/);
  const copy = new DatabaseSync(backup,{readOnly:true});
  try {
    const body = JSON.parse(copy.prepare('SELECT body FROM customers WHERE id=?').get(lead.id).body);
    assert.deepEqual(storage.getCustomer(lead.id).body,body);
  } finally { copy.close(); }
});
