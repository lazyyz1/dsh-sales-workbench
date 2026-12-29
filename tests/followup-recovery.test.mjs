import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runPreview } from '../scripts/preview-followup-recovery.mjs';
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

test('恢复预演在第二份副本缺失、损坏或一致性核查失败时关闭所有已打开的句柄', t => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = join(dir, 'before.db'), snapshot = join(dir, 'snapshot.db');
  new DatabaseSync(before).close();
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  const verifyClosed = count => {
    const handles = close.mock.calls.map(call => call.this);
    assert.equal(handles.length, count);
    assert.equal(new Set(handles).size, count);
    assert.ok(handles.every(db => !db.isOpen));
    close.mock.resetCalls();
  };
  assert.throws(() => runPreview({ before, snapshot }), { code: 'ENOENT' });
  verifyClosed(1);
  writeFileSync(snapshot, 'invalid SQLite snapshot'.repeat(64));
  assert.throws(() => runPreview({ before, snapshot }), { code: 'ERR_SQLITE_ERROR', errcode: 26 });
  verifyClosed(2);
  t.mock.method(DatabaseSync.prototype, 'prepare', sql => {
    assert.equal(sql, 'pragma quick_check');
    return { get: () => ({ quick_check: 'corrupt' }) };
  });
  assert.throws(() => runPreview({ before, snapshot }), /副本未通过一致性核查/);
  verifyClosed(1);
});

test('恢复预演释放第一个句柄时报错仍关闭另一个', t => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = join(dir, 'before.db'), snapshot = join(dir, 'snapshot.db');
  for (const path of [before, snapshot]) new DatabaseSync(path).close();
  const close = DatabaseSync.prototype.close;
  const closed = [];
  t.mock.method(DatabaseSync.prototype, 'close', function() {
    close.call(this);
    closed.push(this);
    if (closed.length === 1) throw new Error('first close failed');
  });
  assert.throws(() => runPreview({ before, snapshot }), /first close failed/);
  assert.equal(new Set(closed).size, 2);
  assert.ok(closed.every(db => !db.isOpen));
});

function setup(t,{activeOnly=false}={}) {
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
      transport:()=>api,activeOnly,historyFor:()=>activeOnly?null:history,customerScope:()=>({tenant:'sales',corp:'c'}),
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

test('仅维护 06 时不再依赖删除的旧根，首建查同事目录，重启及追加仍只有一份',async t=>{
  const {archivePolicy}=await import('../sales-inbox/core/archive-policy.mjs');
  const f=setup(t,{activeOnly:true});
  const {rows,api,start,storage,chats,target}=f;
  rows.splice(1);
  const env={DSH_SALES_ARCHIVE_ACTIVE_SCOPE:['sales','100','root-node',since].join('|')};
  const policy=archivePolicy({env,cloud:true,requireHistory:true,target:()=>target,tenant:()=>'sales',now:Date.now});
  assert.equal(policy.allowed(ids[0]),true);
  assert.equal(policy.activeOnly,true);
  assert.equal(policy.historyFor(target),null);
  assert.equal(policy.since,Date.parse(since));
  assert.ok(policy.issue({...target,rootNode:'different'}));
  const calls=[],children=api.children;
  api.nodes.set('root-node',{node_type:'origin',space_id:'100',node_token:'root-node'});
  api.children=async(s,p)=>{calls.push(p);if(p==='old-root')throw Object.assign(Error('removed'),{status:502,code:131005});return children(s,p)};
  await start().svc.tick();
  assert.equal(api.documents.size,1);
  assert.ok(calls.includes('seller-node-2'));
  const original=[...api.documents.keys()][0];
  chats[0].push(msg('shot-2','新一轮沟通','outgoing',at));
  recordArchiveChange(storage,ids[0],'screenshot','second',at);
  const {svc}=start();
  await svc.tick();
  assert.equal(svc.progressState(ids[0]).state,'synced');
  assert.deepEqual([...api.documents.keys()],[original]);
  assert.equal(api.calls.filter(c=>c.op==='create').length,1);
  assert.equal(calls.includes('old-root'),false);
});

test('仅维护 06 仍在所有销售目录查重，遇到同户原件或目录不完整不能创建',async t=>{
  for (const cause of ['existing','unavailable']) {
    const {rows,api,start}=setup(t,{activeOnly:true});
    rows.splice(1);
    api.nodes.set('root-node',{node_type:'origin',space_id:'100',node_token:'root-node'});
    if (cause==='existing') await api.create('100','seller-node-2','旧称呼｜跟进纪要（000000）');
    else {
      const children=api.children;
      api.children=(space,parent)=>{if(parent==='seller-node-2')throw Error('无法读取');return children(space,parent)};
    }
    const count=api.documents.size;
    const {svc}=start();
    await svc.tick();
    assert.equal(api.documents.size,count);
    assert.equal(svc.progressState(ids[0]).state,'review');
  }
});

test('旧模式下删除历史根会阻塞首次发布；已有原件可以继续更新',async t=>{
  const f=setup(t);
  const {rows,api,start,storage,chats}=f;
  rows.splice(2);
  const {svc}=start();
  await svc.tick();
  assert.equal(api.documents.size,1);
  const children=api.children;
  api.children=async(s,p)=>{if(p==='old-root')throw Object.assign(Error('removed'),{status:502,code:131005});return children(s,p)};
  await svc.tick();
  assert.equal(api.documents.size,1);
  assert.equal(svc.source.outbox.entries().filter(([,o])=>o.phase==='retry').length,1);
  chats[0].push(msg('new','新增沟通','incoming',at));
  recordArchiveChange(storage,rows[0].id,'screenshot','new',at);
  await svc.tick();
  assert.equal(svc.progressState(rows[0].id).state,'synced');
  assert.equal(api.documents.size,1);
});

test('06 空白客户只用本轮正式材料，重启后不重放旧聊天、录音或速记',async t=>{
  const {storage,rows,chats,recording}=setup(t);
  rows.splice(1);
  const lead=rows[0];
  lead.events=[{id:'a',type:'follow',at:old,recordedAt:at,channel:'速记',text:'新速记'},
    {id:'b',type:'follow',at:old,recordedAt:old,channel:'速记',text:'历史速记'}];
  recording.push(...[old,at].map((date,i)=>({id:'call-'+i,callId:'call-'+i,uploadedAt:date,occurredAt:old,
    state:'ready',transcriptVersion:1,transcript:{segments:[{speaker:'客户',text:'音频-'+i,startSec:0,endSec:1}]}})));
  const start=()=>createCustomerFollowup({storage,getLead:()=>lead,listLeads:()=>rows,autoSince:Date.parse(since),
    readMessages:()=>[msg('legacy','旧导入')],readRecordings:()=>recording,submittedMessages:()=>[chats[0][0]],
    dossierFor:()=>({fields:{}}),dateFor:businessDate,readTarget:()=>({auto:true})});
  const svc=start();
  await svc.tick();
  const handle=svc.claim(),input=svc.service.context(handle,{});
  assert.deepEqual(input.units.flatMap(x=>x.sources.map(s=>s.text)).sort(),['新速记','模拟沟通0','音频-1'].sort());
  await svc.service.save(handle,{inputVersion:input.inputVersion,notes:notesFor(input)});
  assert.equal(start().checkInput(lead.id).inputVersion,input.inputVersion);
});

test('06 和历史恢复模式不能同时生效，错误空间或空起点禁止写入',async t=>{
  const {archivePolicy}=await import('../sales-inbox/core/archive-policy.mjs');
  const {target}=setup(t);
  const scope='sales|100|root-node|'+since;
  const load=(v,extra={})=>archivePolicy({env:{DSH_SALES_ARCHIVE_ACTIVE_SCOPE:v,...extra},
    cloud:true,requireHistory:true,target:()=>target,tenant:()=>'sales',now:Date.now});
  assert.equal(load(scope).allowed('test'),true);
  assert.equal(load(scope,{DSH_SALES_ARCHIVE_HISTORY_FILE:'legacy.json'}).allowed('test'),false);
  for(const s of ['','sales|100|root-node|',scope.replace('sales','other'),scope.replace('100','200')])
    assert.equal(load(s).allowed('test'),false);
});
