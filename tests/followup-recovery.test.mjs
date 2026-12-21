import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createCustomerFollowup } from '../sales-inbox/customer-followup.mjs';
import { createDirectFollowupRunner } from '../sales-inbox/followup-direct.mjs';
import { createFollowupPublisher, validateFollowupTarget } from '../sales-inbox/followup-feishu.mjs';
import { archiveDecision, historyMatches, inspectArchiveTree } from '../sales-inbox/followup-recovery.mjs';
import { recordArchiveChange } from '../sales-inbox/followup-submissions.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { fakeFeishu, owner, secondOwner, msg, notesFor } from './fixtures/followup-data.mjs';

const since = '2026-12-18T00:00:00+08:00';
const at = '2026-12-19T01:30:00Z';
const old = '2026-12-12T01:30:00Z';
const counts=[15,16,30,34,11];
const ids=counts.map((_,i)=>'WECOM-00000'+i);

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'recovery-'));
  const storage=initializeWorkbench(dir);
  t.after(()=>{storage.close();rmSync(dir,{recursive:true,force:true})});
  const api=fakeFeishu();
  for (const n of api.nodes.values()) {
    Object.assign(n,{title:n.node_token,obj_token:'doc-'+n.node_token,has_child:true});
  }
  const target=validateFollowupTarget({enabled:true,auto:true,autoPrepareFolders:true,rootNode:'root-node',
    parents:{[owner.id]:'seller-node-1',[secondOwner.id]:'seller-node-2'},space:'100',bitableEnabled:false,allowMove:true}, {});
  const history={tenant:'sales',space:'100',rootNode:'root-node',oldRoot:'old-root',since,records:{}};
  const rows=ids.map((id,i)=>({id,owner:[0,4].includes(i)?owner:secondOwner,name:'模拟'+i,stage:'已跟进',
    crmV2:{sabcGrade:[1,2].includes(i)?'B':'C',identity:[1,2].includes(i)?'single_owner':'teacher',stage:'contacting'},
    events:[],enteredAt:old}));
  const chats=rows.map((r,i)=>Array.from({length:counts[i]},(_,j)=>({...msg(i+'-'+j,'模拟沟通'+j,
    j%3===0?'incoming':'outgoing',old),source:'screenshot_vlm'})));
  const byId=id=>rows.find(r=>r.id===id);
  const recording=[];
  const options={model:true,enabled:true};
  let now=Date.parse(at);
  function start(){
    const readTarget=()=>options.enabled?target:null;
    let publisher;
    const svc=createCustomerFollowup({storage,getLead:byId,listLeads:()=>rows,autoSince:Date.parse(since),autoEnabled:()=>true,
      readMessages:r=>chats[rows.indexOf(r)],readRecordings:r=>r===rows[0]?recording:[],
      lastScreenshotAt:()=>Date.parse(at),dateFor:businessDate,dossierFor:()=>({fields:{}}),now:()=>now,readTarget,
      harness:createDirectFollowupRunner({hasModel:()=>options.model,generate:async({context})=>{
        if(options.fail) throw Error('offline');
        return {result:{notes:notesFor(context)}};
      }}),
      publish:{isBound:id=>publisher.isBound(id),tick:()=>publisher.tick(),run:(...args)=>publisher.run(...args)}});
    publisher=createFollowupPublisher({storage,source:svc.source,readTarget,checkInput:svc.checkInput,now:()=>now,
      transport:()=>api,historyFor:()=>history,customerScope:()=>({tenant:'sales',corp:'c'}),
      ownerFor:id=>byId(id).owner.id,membersFor:id=>[{member_id:id,member_type:'userid'}]});
    return {svc,publisher};
  }
  return {storage,api,target,history,rows,recording,chats,options,start,advance:ms=>{now+=ms}};
}

test('五户 106 条跨日补传，四新一旧，原件先审批再续写，重复补档重启后不新增文档或段落', async t=>{
  const {api,history,rows,recording,start,advance,chats,storage,target}=setup(t);
  const oldNode=await api.create('100','old-root','曾用名｜跟进纪要（000004）');
  const doc=api.documents.get(oldNode.obj_token);
  const id=rows[4].id;
  history.records[id]={corp:'c',binding:{nodeToken:oldNode.node_token,documentId:oldNode.obj_token,owner:owner.id,
    parent:'old-root',space:'100',acl:{former:[]}}};
  api.permissions.set('seller-node-1',[{member_id:owner.id,member_type:'userid',perm:'edit',perm_type:'container'}]);
  rows[0].events.push({id:'note',type:'follow',channel:'截图',text:'提交附注',recordedAt:at,at:old});
  recording.push({id:'md-a',callId:'md-a',kind:'markdown',state:'ready',occurredAt:old,uploadedAt:at,
    transcriptVersion:1,transcript:{text:'已确认的转写',segments:[{speaker:'customer',text:'已确认的转写',startSec:1,endSec:2}]}});
  assert.equal(chats.flat().length,106);
  const nodes=await inspectArchiveTree(api,target,history);
  assert.deepEqual(rows.map(r=>archiveDecision(history,{id:r.id,corp:'c'},{complete:true,
    matches:historyMatches(history,r.id,r.name,nodes)})),['create','create','create','create','recover']);
  let {svc,publisher}=start();
  for(let n=0;n<6;n++) await svc.tick();
  assert.equal(svc.source.files.entries().length,5);
  assert.equal(api.documents.size,5,JSON.stringify(svc.source.outbox.entries().map(([,o])=>o.issue)));
  assert.equal(api.calls.filter(c=>c.op==='move').length,0);
  assert.equal(publisher.aclStatus(id,owner.id).status,'acl-review-needed');
  assert.equal(doc.revision,1);
  const confirm=publisher.aclStatus(id,owner.id).claimVersion;
  await assert.rejects(publisher.retryAcl(id,()=>{},'wrong'),{status:409});
  await publisher.retryAcl(id,()=>{},confirm);
  await svc.tick();
  assert.equal(api.nodes.get(oldNode.node_token).parent_node_token,'seller-node-1');
  assert.equal(storage.doc('customer-followup-bindings').get(id+'|'+target.id).documentId,oldNode.obj_token);
  assert.deepEqual(doc.comments,['保留评论']);
  assert.ok(doc.blocks.some(b=>b.text==='老板人工补充'));
  assert.equal(rows.filter(r=>svc.progressState(r.id)?.state==='synced').length,5,JSON.stringify(svc.source.outbox.entries().map(([,o])=>o.issue)));
  const revisions=()=>[...api.documents.values()].map(d=>d.revision);
  const before=revisions();
  for(let n=0;n<2;n++){
    advance(360000);
    ({svc,publisher}=start());
    for(const r of rows)recordArchiveChange(storage,r.id,'screenshot','replayed'+r.id,at);
    await Promise.all([svc.tick(),svc.tick()]);
    assert.deepEqual(revisions(),before);
  }
  rows[0].crmV2.sabcGrade='A';
  chats[0].push(msg('new','更新后的沟通内容','incoming',at));
  recordArchiveChange(storage,rows[0].id,'screenshot','new',at);
  await svc.tick();
  assert.notDeepEqual(revisions(),before);
  assert.equal(api.documents.size,5);
  assert.equal(api.calls.filter(c=>c.op==='move').length,1);
});

test('无飞书先本地保存，模型下线只发布首份基础档，恢复后在原件补齐',async t=>{
  const {options,start,rows,api,advance}=setup(t);
  rows.splice(1);
  options.enabled=false;
  const {svc}=start();
  await svc.tick();
  assert.equal(api.documents.size,0);
  assert.ok(svc.source.files.get(rows[0].id).version);
  options.enabled=true;
  await svc.tick();
  assert.equal(api.documents.size,1);
  const next=setup(t);
  next.rows.splice(1);
  next.options.model=false;
  const service=next.start().svc;
  await service.tick();
  assert.equal(next.api.documents.size,1);
  assert.equal(service.progressState(ids[0]).state,'pending');
  next.options.model=true;
  next.advance(61000);
  await service.tick();
  assert.equal(service.progressState(ids[0]).state,'synced');
  assert.equal(next.api.documents.size,1);
});

test('复核不完整、身份冲突、疑似同名、重复候选、创建结果未知均不得新建',async t=>{
  const {history,rows,api,start}=setup(t);
  rows.splice(1);
  const id=rows[0].id;
  const row={id,corp:'c'};
  assert.equal(archiveDecision(history,row), 'review');
  assert.equal(archiveDecision(history,row,{complete:true,uncertain:true}), 'review');
  assert.equal(archiveDecision(history,row,{complete:true,matches:['one','two']}), 'review');
  assert.equal(archiveDecision(history,row,{complete:true,matches:['one'],current:['two']}), 'review');
  assert.equal(archiveDecision(history,row,{complete:true,matches:['one'],current:['one']}), 'update');
  history.records[id]={corp:'other',binding:{documentId:'one'}};
  assert.equal(archiveDecision(history,row,{complete:true,matches:['one']}),'review');
  delete history.records[id];
  await api.create('100','seller-node-2',rows[0].name+'｜跟进纪要（000099）');
  const {svc}=start();
  await svc.tick();
  assert.equal(svc.progressState(id).state,'review');
  assert.equal(api.documents.size,1);
  assert.equal(api.calls.filter(x=>x.op==='append').length,0);
});
test('离线模型失效可恢复，反复定时扫描不再新增正文，失败时保留已发布版本',async t=>{
  const {options,start,rows,api,advance,chats}=setup(t);
  rows.splice(1);
  options.fail=true;
  const {svc}=start();
  await svc.tick();
  assert.equal(svc.progressState(ids[0]).state,'failed');
  assert.equal(api.documents.size,1);
  options.fail=false;
  advance(31*60000);
  await svc.tick();
  assert.equal(svc.progressState(ids[0]).state,'synced');
  const doc=[...api.documents.values()][0];
  const rev=doc.revision;
  options.fail=true;
  chats[0].push(msg('new','一次新的沟通','incoming',at));
  advance(6*60000);
  await svc.tick();
  assert.equal(doc.revision,rev);
  assert.equal(api.documents.size,1);
});

test('云端缺失历史索引时暂停外发，索引限定公司、目录和首批名单',async t=>{
  const {archivePolicy}=await import('../sales-inbox/core/archive-policy.mjs');
  const {writeFileSync}=await import('node:fs');
  const {storage,history,target}=setup(t);
  const path=join(storage.filename,'..','history.json');
  const env={DSH_SALES_ARCHIVE_HISTORY_FILE:path,DSH_SALES_ARCHIVE_PILOT:'one,two'};
  const load=()=>archivePolicy({env,cloud:true,requireHistory:true,target:()=>target,tenant:()=>'sales',now:Date.now});
  assert.equal(load().allowed('one'),false);
  history.schema=1;
  history.count=1;
  history.records.old={corp:'c',binding:{space:'100',parent:'x',documentId:'d',nodeToken:'n',ledger:{anchors:['a']}}};
  writeFileSync(path,JSON.stringify(history));
  const policy=load();
  assert.equal(policy.allowed('one'),true);
  assert.equal(policy.allowed('not-in-pilot'),false);
  assert.equal(policy.since,Date.parse(since));
  target.rootNode='changed';
  assert.equal(policy.allowed('one'),false);
  assert.throws(()=>policy.historyFor(target),{status:409});
});

test('只读预演按提交时间找回旧卡，跨公司、未提交、已撤销排除，重复预演无写入', async t=>{
  const {fixture}=await import('./fixtures/b1-mobile.mjs');
  const {setupSpeakerStore}=await import('../sales-inbox/modules/merge/speaker-store.mjs');
  const {ensureEvidenceSchema}=await import('../sales-inbox/modules/evidence-guard/evidence.mjs');
  const {buildArchiveHistory}=await import('../sales-inbox/followup-recovery.mjs');
  const {previewRecovery}=await import('../scripts/preview-followup-recovery.mjs');
  const f=fixture(t);
  for (const [i,id] of ids.entries()) f.customer(id,f.seller,{tenantKey:i===0?undefined:i===4?'other':'tenant'});
  f.write(db=>{
    ensureEvidenceSchema(db);
    setupSpeakerStore(db);
    for (const [i,id] of ids.entries()) db.prepare(`INSERT INTO confirmed_screenshot_batches
      (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,revoked_at) VALUES (?,?,?,?,?,?,?)`)
      .run('batch-'+i,'tenant',f.corp,id,'["one"]',Date.parse(i===3?old:at),i===2?Date.parse(at):null);
  });
  f.storage.doc('customer-followup-bindings').set(ids[0]+'|old',{documentId:'d',nodeToken:'n',parent:'dir',owner:f.seller.id,space:'100',ledger:{anchors:['a']}});
  const history=f.storage.read(db=>buildArchiveHistory(db,{tenant:'tenant',space:'100',rootNode:'new',oldRoot:'old',since}));
  assert.equal(history.count,1);
  assert.ok(!history.records[ids[0]].review);
  f.storage.doc('customer-followup-bindings').delete(ids[0]+'|old');
  f.storage.read(db=>{
    const before=db.prepare('select total_changes() n').get().n;
    const run=()=>previewRecovery(db,history,'2026-12-21T00:00:00Z',[{obj_token:'d',node_token:'n',title:'曾用名'}]);
    assert.deepEqual(run().map(r=>r.action),['recover','create']);
    assert.deepEqual(run(),run());
    assert.equal(db.prepare('select total_changes() n').get().n,before);
  });
});
