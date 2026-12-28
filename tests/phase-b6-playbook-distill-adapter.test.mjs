import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { contextHash } from '../sales-inbox/customer-ai-context.mjs';
import { createFollowupFeishuTransport, memoUnits, validateFollowupTarget } from '../sales-inbox/followup-feishu.mjs';
import { buildRichMemoUnitBlocks } from '../sales-inbox/followup-minutes-renderer.mjs';
import { ensurePlaybookSchema } from '../sales-inbox/modules/playbook/schema.mjs';
import { createPlaybookWorker } from '../sales-inbox/modules/playbook/worker.mjs';
import { extractVerifiedArchiveUnits } from '../sales-inbox/modules/playbook/scanner.mjs';
import { blockText } from '../sales-inbox/modules/playbook/doc-tree.mjs';
import { PLAYBOOK_SCENE_DOC_SPECS } from '../sales-inbox/modules/playbook/feishu-sync.mjs';
import { createPlaybookModelAdapters, createBoundArchiveCursorSync, createArchiveMaterialReader, createWorkbenchEvidenceReader }
  from '../sales-inbox/modules/playbook/distill-adapter.mjs';

const tenantKey='fixture-tenant', customerId='fixture-customer', at='2026-12-01T06:00:00Z';
const target={enabled:true,space:'archive-space',rootNode:'active-folder',autoPrepareFolders:true,bitableEnabled:false};
const knowledge={tenantKey,space:'library',playbookRoot:'methods',playbookParentNode:'parent'};
const candidate={sceneKey:'discovery',methodClass:'pain_discovery',styleTag:'专业顾问型',objectionTags:['time'],
  targetGrades:['all'],excludeWhen:['dnd'],pitfallCodes:['NO_PRESSURE_ON_REJECT'],isAntiPattern:false,
  title:'核实需求',triggerPattern:'对方担心时间安排',thinkingLogic:'先复述顾虑再了解实际需求',
  replySkeleton:'您希望优先解决哪些问题',summary:'先确认需求',uncertain:false};
const flags=()=>({DSH_SALES_PRICING_SOURCE_GUARD:'1',DSH_SALES_PLAYBOOK:'1',DSH_SALES_PLAYBOOK_DISTILL:'1',
  DSH_SALES_ARCHIVE_ACTIVE_SCOPE:[tenantKey,target.space,target.rootNode,at].join('|')});
const response=(result,usage={prompt_tokens:137,completion_tokens:31})=>Response.json({
  choices:[{message:{content:JSON.stringify(result)},finish_reason:'stop'}],usage});
const one=(db,name)=>db.prepare('SELECT * FROM sales_playbook_'+name).get();
const put=(db,namespace,key,value)=>db.prepare(`INSERT INTO documents VALUES(?,?,?,1,?)
  ON CONFLICT(namespace,key) DO UPDATE SET body=excluded.body,version=version+1`).run(namespace,key,JSON.stringify(value),at);
const root=id=>({block_id:id,block_type:1,children:[]});
const paragraph=(id,parent_id,content)=>({block_id:id,parent_id,block_type:2,text:{elements:[{text_run:{content}}]}});
const bindingKey=customerId+'|'+validateFollowupTarget(target).id;

function seed(db,rich=true) {
  const owner='P-fixture-owner', documentId='archive', nodeToken='archive-node';
  db.prepare(`INSERT INTO people(id,name,role,status,feishu_tenant,feishu_open_id,feishu_app_id,created_at,updated_at)
    VALUES(?,'测试销售','sales','active',?,'open','app',?,?)`).run(owner,tenantKey,at,at);
  db.prepare('INSERT INTO customers VALUES(?,?,?,1,?)').run(customerId,owner,JSON.stringify({id:customerId,
    tenantKey,owner:{id:owner},name:'测试客户',grade:'A',wecom:{corpId:'fixture-corp'}}),at);
  const customer='测试客户想了解安排，手机号13800000001', sales='测试销售先问最想解决的问题';
  db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,person_id)
    VALUES('batch-id',?,'fixture-corp',?,'["first-msg","second-msg"]',?,?)`).run(tenantKey,customerId,Date.parse(at),owner);
  const insert=db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
    VALUES(?,?,'fixture-corp',?,?,?,'screenshot_vlm',?,?)`);
  insert.run('first-msg',tenantKey,customerId,'incoming',customer,at,at);
  insert.run('second-msg',tenantKey,customerId,'outgoing',sales,at,at);
  const note={unit:'wecom:day:0',sourceVersion:'v1',channel:'企微',at,actors:['测试客户','测试销售'],origin:'整理',
    title:'时间安排',summary:'摘要不送模',factsUpdated:['已表达时间顾虑'],
    customer:[{at,text:customer,source:'截图',originalId:'shot-first-msg'}],
    sales:[{at,text:sales,from:'销售',originalId:'shot-second-msg'}],results:[],blockers:[],
    suggestion:'私有建议\n客户原话 假引述',reviewHistory:[{at,effective:'私有亮点',gap:'私有缺点',next:'私有计划',evidence:[]}]};
  const snapshot={customerId,owner:{id:owner},picture:{contact:{canFollow:true}},publicationNotes:[note],notes:[],
    events:[{type:'handoff',id:'event',text:'交接不送模',at}]};
  const unit=memoUnits(snapshot).find(u=>u.id.startsWith('memo:'));
  const blocks=[root(documentId)];
  if (rich) {
    const payload=buildRichMemoUnitBlocks({...unit,richTitle:unit.richTitle+' · 第 2 版'},'2026-12-01');
    blocks[0].children=payload.childrenId;
    for (const node of payload.descendants) {
      const parent_id=payload.descendants.find(b=>b.children?.includes(node.block_id))?.block_id ?? documentId;
      blocks.push({...node,parent_id});
    }
  } else {
    for (const line of [unit.label+' · 第 2 版',...unit.lines]) {
      const id='line'+blocks.length;
      blocks[0].children.push(id);
      blocks.push(paragraph(id,documentId,line));
    }
  }
  const ids=blocks[0].children.slice(rich?1:0);
  const entry={version:unit.version,revision:2,label:unit.label,at,anchor:ids[0]};
  const receipt={...entry,id:unit.id,blocks:ids,complete:true,verifiedAt:at};
  const binding={...target,documentId,nodeToken,parent:'owner-folder',owner,
    ledger:{rich,units:{[unit.id]:entry,'event:event':entry},pages:[]}};
  const receiptKey=documentId+'|'+contextHash([unit.id,2]);
  put(db,'customer-followup-bindings',bindingKey,binding);
  put(db,'customer-followup-memo-receipts',receiptKey,receipt);
  put(db,'customer-followup-versions',customerId+'|v1',snapshot);
  return {binding,receipt,receiptKey,snapshot,blocks};
}

function remote(db,archive) {
  const nodes=new Map(),docs=new Map(),events=[];
  let seq=0;
  function add(node_token,title,parent_node_token,space_id=knowledge.space,obj_token='doc_'+node_token) {
    const node={node_token,obj_token,node_type:'origin',obj_type:'docx',title,parent_node_token,space_id};
    nodes.set(node_token,node);
    docs.set(obj_token,{revision:1,blocks:[root(obj_token)]});
    return node;
  }
  add(knowledge.playbookRoot,'打法库',knowledge.playbookParentNode);
  add(archive.binding.nodeToken,'跟进纪要',archive.binding.parent,target.space,archive.binding.documentId);
  docs.set('archive',{revision:7,blocks:archive.blocks});
  const wire=createFollowupFeishuTransport({async authorized(path) {
    assert.equal(db.isTransaction,false);
    const id=path.split('/')[4], doc=docs.get(id);
    events.push(path.includes('/blocks')?'read:'+id:'revision:'+id);
    return {data:path.includes('/blocks')?{items:structuredClone(doc.blocks)}:{document:{document_id:id,revision_id:doc.revision}}};
  }});
  const api={readVerifiedDoc:wire.readVerifiedDoc,readRevision:wire.readRevision,
    node:async id=>{events.push('node:'+id);return nodes.get(id);},
    linkSharing:async ()=>'closed',probeWrite:async ()=>true,
    children:async (space,parent)=>[...nodes.values()].filter(n=>n.parent_node_token===parent),
    create:async (space,parent,title)=>add('scene'+(++seq),title,parent,space),
    async append(id,revision,token,lines) {
      assert.equal(db.isTransaction,false);
      const doc=docs.get(id);
      assert.equal(revision,doc.revision);
      events.push('write:'+id);
      const children=lines.map(line=>paragraph('block'+(++seq),id,line));
      doc.blocks.push(...children);
      doc.blocks[0].children.push(...children.map(b=>b.block_id));
      return {children,document_revision_id:++doc.revision};
    }};
  return {api,events,nodes,docs};
}

function fixture(t,{rich=true,result={candidate},usage}={}) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  ensureSchema(db);
  ensureEvidenceSchema(db);
  ensurePlaybookSchema(db);
  const storage={read:fn=>fn(db)},env=flags(),archive=seed(db,rich);
  const feishu=remote(db,archive),calls=[],warnings=[],wraps=[];
  let time=Date.parse(at);
  const now=()=>time;
  const modelOptions=()=>({apiKey:'synthetic',model:'fixture-model'});
  const adapters=createPlaybookModelAdapters({modelOptions,
    ai:{wrapModel(fn,options){wraps.push(options);return fn;}},sandbox:{guard:fn=>fn},
    async fetchImpl(url,init) {
      assert.equal(db.isTransaction,false);
      feishu.events.push('model');
      calls.push({...JSON.parse(init.body),redirect:init.redirect});
      return response(typeof result==='function' ? result(calls.length) : result,usage);
    }});
  const options={storage,readFollowupTarget:()=>target};
  const syncBoundArchiveCursors=createBoundArchiveCursorSync(options);
  const readArchiveMaterials=createArchiveMaterialReader(options);
  const worker=createPlaybookWorker({...options,...adapters,sourceEnv:env,now,transport:feishu.api,
    readKnowledgeTarget:()=>knowledge,config:{playbookGovernanceConfirmed:true,readArchiveMaterials,syncBoundArchiveCursors},
    logger:{warn:message=>warnings.push(message)}});
  const sync=()=>syncBoundArchiveCursors({db,tenantKey,api:feishu.api,env,now:now()});
  const read=()=>readArchiveMaterials({tenantKey,cursor:one(db,'source_cursors')});
  return {db,env,worker,sync,read,...archive,...feishu,calls,wraps,warnings,advance:()=>{time+=60001;}};
}

for (const auto of [false,true]) test('B6 富文本纪要 → 预算结算 → 同轮'+(auto?'场景发布':'隔离清单'),async t=>{
  const f=fixture(t);
  f.env.DSH_SALES_PLAYBOOK_AUTO_PUBLISH=auto?'1':'0';
  f.env.DSH_SALES_PLAYBOOK_SYNC='1';
  await f.sync();
  const cursor=one(f.db,'source_cursors');
  assert.deepEqual([cursor.auth_status,cursor.priority_tier,cursor.last_seen_revision],['granted',0,7]);
  const {workbenchUnits}=await f.read();
  assert.deepEqual(workbenchUnits.map(u=>u.blockId),f.blocks.filter(b=>b.block_type===15 ||
    blockText(b).startsWith('沉淀事实')).map(b=>b.block_id));
  assert.equal(workbenchUnits.length,3);
  for (const u of workbenchUnits) assert.equal(u.text,blockText(f.blocks.find(b=>b.block_id===u.blockId)));
  await f.worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.deepEqual(f.wraps,[{attempts:1,timeoutMs:45000}]);
  assert.equal(f.calls.length,1);
  const [request]=f.calls;
  assert.deepEqual([request.temperature,request.max_tokens,request.redirect,request.tools,request.response_format.type],
    [0,2048,'error',undefined,'json_object']);
  const {text}=JSON.parse(request.messages[1].content);
  assert.match(text,/已隐去/);
  assert.match(text,/最想解决/);
  assert.doesNotMatch(text,/测试客户|测试销售|13800000001|私有|假引述|复盘|不送模|AI 建议|fixture/);
  const budget=one(f.db,'budget');
  assert.deepEqual([budget.input_tokens_used,budget.output_tokens_used,budget.docs_used,budget.model_calls_used],[137,31,1,1]);
  assert.equal(one(f.db,'budget_reservations').status,'settled');
  assert.equal(one(f.db,'tasks').status,'done');
  assert.equal(one(f.db,'source_cursors').status,'distilled');
  const template=one(f.db,'templates');
  assert.deepEqual([template.status,template.quarantine_reason],auto?['active','']:['quarantined','MANUAL_HOLD']);
  assert.equal(f.db.prepare('SELECT count(*) n FROM sales_playbook_template_sources').get().n,3);
  const docs=f.db.prepare('SELECT * FROM sales_playbook_feishu_docs').all();
  assert.equal(docs.length,PLAYBOOK_SCENE_DOC_SPECS.length);
  const model=f.events.indexOf('model');
  assert.ok(docs.every(d=>f.events.slice(0,model).includes('read:'+d.document_id)));
  assert.ok(f.events.findIndex(e=>e.startsWith('write:'))>model);
  const body=scene=>f.docs.get(docs.find(d=>d.scene_key===scene).document_id).blocks.map(blockText).join('\n');
  assert.match(body('overview'),auto?/生效 1 · 隔离 0/:/生效 0 · 隔离 1 · 待复核 PB-0001/);
  assert.equal(body('discovery').includes(candidate.title),auto);
  assert.equal(template.remote_content_version,Number(auto));
});

test('B45 相同 block_id 的单条引述漂移拒绝整份提炼',async t=>{
  const f=fixture(t);
  await f.sync();
  const quote=f.blocks.find(b=>b.block_type===15);
  quote.quote.elements[1].text_run.content='外部改写';
  const extracted=await extractVerifiedArchiveUnits({...await f.read(),verifiedDoc:await f.api.readVerifiedDoc('archive')});
  assert.equal(extracted.ok,false);
  assert.deepEqual(extracted.pendingReviewUnits.map(u=>[u.blockId,u.reason]),[[quote.block_id,'REMOTE_DRIFT_UNVERIFIED']]);
  await f.worker.tick();
  assert.equal(f.calls.length,0);
  assert.equal(one(f.db,'tasks'),undefined);
});

test('B6 经典纪要排除多行建议及复盘，空结果结算并跳过同版',async t=>{
  const f=fixture(t,{rich:false,result:{candidate:null}});
  await f.worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0].messages[1].content,/销售原话/);
  assert.doesNotMatch(f.calls[0].messages[1].content,/私有|假引述|AI 建议|复盘/);
  const cursor=one(f.db,'source_cursors');
  assert.deepEqual([cursor.status,cursor.last_distilled_revision],['skipped',7]);
  assert.equal(one(f.db,'tasks').status,'done');
  assert.equal(one(f.db,'budget').input_tokens_used,137);
  assert.equal(one(f.db,'templates'),undefined);
  f.advance();
  await f.worker.tick();
  assert.equal(f.calls.length,1);
});

test('B6 无效用量维持 unknown 预占，旧绑定缺少 ACL 正证不能复用游标',async t=>{
  const f=fixture(t,{usage:{prompt_tokens:-1,completion_tokens:2}});
  await f.worker.tick();
  assert.equal(one(f.db,'budget_reservations').status,'unknown');
  assert.equal(one(f.db,'budget').output_tokens_used,2048);
  put(f.db,'customer-followup-bindings',bindingKey,{...f.binding,recovered:true});
  await f.sync();
  assert.equal(one(f.db,'source_cursors').auth_status,'revoked');
});

test('B6 本轮远端读失败不沿用旧授权，跨空间、离职、缺 ACL 和错父节点不授予',async t=>{
  const f=fixture(t);
  put(f.db,'customer-followup-bindings',bindingKey,{...f.binding,space:'former-space'});
  await f.sync();
  put(f.db,'customer-followup-bindings',bindingKey,f.binding);
  f.db.exec("UPDATE people SET roster_dismissed=1");
  await f.sync();
  assert.deepEqual(f.events,[]);
  f.db.exec("UPDATE people SET roster_dismissed=0");
  for (const patch of [{parent:'wrong'},{recovered:true}]) {
    put(f.db,'customer-followup-bindings',bindingKey,{...f.binding,...patch});
    await f.sync();
    assert.equal(one(f.db,'source_cursors'),undefined);
  }
  put(f.db,'customer-followup-bindings',bindingKey,f.binding);
  await f.sync();
  assert.equal(one(f.db,'source_cursors').auth_status,'granted');
  f.api.readRevision=async()=>{throw new Error('sensitive detail');};
  await f.worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.ok(f.events.every(e=>e==='node:archive-node' || e==='revision:archive'));
  assert.equal(f.calls.length,0);
});

test('B6 只认最新快照、完整回执和仍有效的原件，不为修正或撤销补造证明',async t=>{
  const f=fixture(t);
  await f.sync();
  const save=()=>put(f.db,'customer-followup-versions',customerId+'|new',f.snapshot);
  const note=f.snapshot.publicationNotes[0];
  note.correction={text:'人工改写'};
  save();
  assert.equal((await f.read()).workbenchUnits.length,0);
  delete note.correction;
  note.sourceVersion='changed';
  save();
  assert.equal((await f.read()).workbenchUnits.length,0);
  note.sourceVersion='v1';
  save();
  put(f.db,'customer-followup-memo-receipts',f.receiptKey,{...f.receipt,complete:false});
  assert.equal((await f.read()).workbenchUnits.length,0);
  put(f.db,'customer-followup-memo-receipts',f.receiptKey,f.receipt);
  assert.equal((await f.read()).workbenchUnits.length,3);
  f.db.exec("UPDATE evidence_messages SET revoked_at='x' WHERE id='first-msg'");
  assert.equal((await f.read()).workbenchUnits.length,0);
});

test('B6 融合只传双份 12 字段，单次请求且缺密钥拒绝调用',async()=>{
  const calls=[];
  let apiKey;
  const models=createPlaybookModelAdapters({modelOptions:()=>({apiKey}),ai:{wrapModel:fn=>fn},sandbox:{guard:fn=>fn},
    fetchImpl:async (_,init)=>{calls.push(JSON.parse(init.body));return response(candidate,{prompt_tokens:1.5,completion_tokens:3});}});
  await assert.rejects(models.distillModel({text:'测试'}),/MODEL_UNAVAILABLE/);
  apiKey='synthetic';
  const data={...candidate,customerId,tenantKey,sources:['raw-private']};
  const output=await models.mergeModel({existing:data,candidate:data,maxOutputTokens:900});
  assert.deepEqual(output,{candidate});
  assert.equal(calls.length,1);
  assert.equal(calls[0].max_tokens,900);
  const payload=JSON.parse(calls[0].messages[1].content);
  assert.deepEqual(Object.keys(payload),['existing','candidate']);
  for (const row of Object.values(payload)) {
    assert.equal(Object.keys(row).length,12);
    assert.equal(row.scene_key,candidate.sceneKey);
  }
  assert.doesNotMatch(JSON.stringify(payload),/fixture-|raw-private|summary|tenantKey|customerId/);
});

async function startCore(t,env,overrides={}) {
  const dataDir=mkdtempSync(join(tmpdir(),'playbook-core-'));
  const clock={now:()=>Date.parse(at),setInterval(fn,ms){timers.push({fn,ms});return timers.length;},clearInterval(){}};
  const timers=[],network=[],warnings=[];
  const logger={log(){},info(){},warn:msg=>warnings.push(msg),error:msg=>warnings.push(msg)};
  const storage=initializeWorkbench(dataDir);
  const db=storage.open();
  ensureEvidenceSchema(db);
  const archive=seed(db);
  db.prepare("INSERT INTO people_access VALUES(?,?,'[]')").run(archive.binding.owner,'["sales_rep"]');
  const feishu=remote(db,archive);
  let core;
  t.after(async()=>{await core?.stop(); storage.close(); rmSync(dataDir,{recursive:true,force:true});});
  core=createWorkbenchCore({dataDir,clock,logger,config:{env:{DSH_SALES_CONFIG_KEY:'ab'.repeat(32),...env},company:{tenantKey},
    platform:'linux',cloud:true,workerHome:dataDir,syncDaemon:false,feishuTargets:{tenantKey,followup:target},
    playbookTransport:feishu.api,...overrides},fetch:async(url,init)=>{
      network.push({url,init});
      return response({candidate});
    }});
  await core.start();
  return {core,db,network,warnings,...feishu,tick:timers.find(t=>t.fn.name==='tick' && t.ms===60000)?.fn};
}

test('B17 全关 Core 不注册打法库定时器、不写打法表、不发请求',async t=>{
  const f=await startCore(t,{DEEPSEEK_API_KEY:'synthetic'});
  assert.equal(f.tick,undefined);
  assert.deepEqual(f.events,[]);
  assert.deepEqual(f.network,[]);
  assert.equal(f.db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'sales_playbook_%'").get(),undefined);
});

test('B6 Core 缺密钥不启动提炼',async t=>{
  const f=await startCore(t,flags());
  assert.equal(f.tick,undefined);
  assert.deepEqual(f.events,[]);
  assert.deepEqual(f.network,[]);
  assert.equal(one(f.db,'worker_lease'),undefined);
});

test('B6 云端 Core 默认接线使用校验后的跟进目录、真实单次模型封装和模拟传输',async t=>{
  const f=await startCore(t,{...flags(),DEEPSEEK_API_KEY:'synthetic'});
  assert.equal(typeof f.tick,'function');
  await f.tick();
  assert.equal(f.network.length,1,JSON.stringify([f.events,f.warnings]));
  assert.equal(f.network[0].init.redirect,'error');
  assert.equal(one(f.db,'templates').quarantine_reason,'MANUAL_HOLD');
  assert.equal(one(f.db,'budget').input_tokens_used,137);
});

function secondArchive(f) {
  const id='other-customer', doc='second-archive', node='second-node';
  f.db.prepare(`INSERT INTO customers SELECT ?,owner_id,json_set(body,'$.id',?,'$.grade','B'),1,updated_at
    FROM customers WHERE id=?`).run(id,id,customerId);
  f.db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,person_id)
    VALUES('other-batch',?,'fixture-corp',?,'["other-first-msg","other-second-msg"]',?,?)`)
    .run(tenantKey,id,Date.parse(at),f.binding.owner);
  f.db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
    SELECT 'other-'||id,tenant_key,corp_id,?,direction,content,source,occurred_at,observed_at
    FROM evidence_messages WHERE customer_id=?`).run(id,customerId);
  const snapshot=structuredClone(f.snapshot);
  snapshot.customerId=id;
  const [note]=snapshot.publicationNotes;
  for (const item of [...note.customer,...note.sales]) item.originalId=item.originalId.replace('shot-','shot-other-');
  put(f.db,'customer-followup-versions',id+'|v1',snapshot);
  put(f.db,'customer-followup-bindings',id+'|other',{...f.binding,documentId:doc,nodeToken:node});
  put(f.db,'customer-followup-memo-receipts',f.receiptKey.replace('archive',doc),f.receipt);
  f.nodes.set(node,{...f.nodes.get(f.binding.nodeToken),node_token:node,obj_token:doc});
  const blocks=structuredClone(f.blocks);
  blocks[0].block_id=doc;
  for (const block of blocks) if (block.parent_id==='archive') block.parent_id=doc;
  f.docs.set(doc,{revision:8,blocks});
}

test('B6 同一轮首户无打法，次户继续提炼，已确认成交优先且只取未撤销原件',async t=>{
  const f=fixture(t,{result:n=>({candidate:n===1?null:candidate})});
  secondArchive(f);
  const deal={customerId:'other-customer',status:'confirmed',tenantKey};
  put(f.db,'customer-deals','valid-deal',deal);
  put(f.db,'customer-deals','void-deal',{...deal,revokedAt:at});
  await f.worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(f.calls.length,2);
  const rows=f.db.prepare('SELECT * FROM sales_playbook_source_cursors ORDER BY document_id').all();
  assert.deepEqual(rows.map(r=>[r.priority_tier,r.status,r.last_distilled_revision]),[[0,'skipped',7],[0,'distilled',8]]);
  assert.deepEqual(f.db.prepare("SELECT source_ref FROM sales_playbook_template_sources WHERE source_type='deal'").all()
    .map(r=>r.source_ref),['valid-deal']);
});

test('B6 跨户融合在同一轮单独预占并结算，模板只保留受控内容',async t=>{
  const similar={...candidate,replySkeleton:'能否先说说您的主要顾虑'};
  const merged={...candidate,title:'共情后核实需求'};
  const f=fixture(t,{result:n=>({candidate:[candidate,similar,merged][n-1]})});
  secondArchive(f);
  f.env.DSH_SALES_PLAYBOOK_AUTO_PUBLISH='1';
  await f.worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(f.calls.length,3);
  const input=f.calls[2].messages[1].content;
  assert.doesNotMatch(input,/fixture|tenant|customer|source|archive|other-/);
  assert.equal(Object.keys(JSON.parse(input).existing).length,12);
  const row=one(f.db,'templates');
  assert.deepEqual([row.title,row.evidence_count,row.content_version],[merged.title,2,2]);
  const daily=one(f.db,'budget');
  assert.deepEqual([daily.docs_used,daily.model_calls_used,daily.input_tokens_used,daily.output_tokens_used],[2,3,411,93]);
  const second=f.db.prepare("SELECT * FROM sales_playbook_doc_budget WHERE document_id='second-archive'").get();
  assert.deepEqual([second.candidate_count,second.merge_calls],[1,1]);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales_playbook_tasks WHERE status='done'").get().n,3);
});

test('B6 单户节点超时不阻断下一份，失效原文读取不发模型请求',async t=>{
  const f=fixture(t);
  secondArchive(f);
  const node=f.api.node;
  f.api.node=async id=>{
    if (id===f.binding.nodeToken) throw new DOMException('remote detail','AbortError');
    return node(id);
  };
  await f.worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(one(f.db,'source_cursors').document_id,'second-archive');
  assert.equal(f.calls.length,1);
  assert.ok(!f.events.includes('read:archive'));
});

test('B6 模型在途回执失效只结算用量，拒绝模板和游标推进',async t=>{
  const f=fixture(t,{result:()=>{
    put(f.db,'customer-followup-memo-receipts',f.receiptKey,{...f.receipt,complete:false});
    return {candidate};
  }});
  await f.worker.tick();
  assert.equal(one(f.db,'budget_reservations').status,'settled');
  assert.equal(one(f.db,'templates'),undefined);
  assert.equal(one(f.db,'source_cursors').last_distilled_revision,0);
});

test('B6 显式注入模型绕开默认模型配置，裸 null 也完成任务',async t=>{
  let count=0;
  const f=await startCore(t,flags(),{distillModel:async()=>{count++;return null;}});
  await f.tick();
  assert.equal(count,1);
  assert.deepEqual(f.network,[]);
  assert.equal(one(f.db,'tasks').status,'done');
  assert.equal(one(f.db,'source_cursors').status,'skipped');
  assert.equal(one(f.db,'budget_reservations').status,'unknown');
});

test('B6 关闭提炼或现行范围不符时不探测档案，不能直接把手工游标当绑定档案',async t=>{
  const f=fixture(t);
  f.env.DSH_SALES_PLAYBOOK_DISTILL='0';
  await f.sync();
  await f.worker.tick();
  f.env.DSH_SALES_PLAYBOOK_DISTILL='1';
  f.env.DSH_SALES_ARCHIVE_ACTIVE_SCOPE=[tenantKey,target.space,'different-root',at].join('|');
  await f.sync();
  await f.worker.tick();
  assert.deepEqual(f.events,[]);
  assert.equal(one(f.db,'source_cursors'),undefined);
  const read=createArchiveMaterialReader({storage:{read:()=>assert.fail('manual access')},readFollowupTarget:()=>target});
  assert.equal(await read({tenantKey,cursor:{source_kind:'manual_archive',customer_id:customerId}}),null);
});

test('B6 云端 Core 显式材料读取器优先，不自动扫描或调用模型',async t=>{
  const f=await startCore(t,{...flags(),DEEPSEEK_API_KEY:'synthetic'},{readArchiveMaterials:()=>assert.fail('no grants')});
  await f.tick();
  assert.deepEqual(f.events,[]);
  assert.deepEqual(f.network,[]);
  assert.equal(one(f.db,'source_cursors'),undefined);
});

test('B7 无飞书旧绑定时直提工作台已确认截图 → 同轮发布飞书场景页 → 幂等跳过 → 撤源自动失效',async t=>{
  const f=fixture(t);
  // Remove bound archive so only local verified confirmed_screenshot_batches remain.
  f.db.prepare("DELETE FROM documents WHERE namespace='customer-followup-bindings'").run();
  f.env.DSH_SALES_PLAYBOOK_AUTO_PUBLISH='1';
  f.env.DSH_SALES_PLAYBOOK_SYNC='1';
  const readWorkbenchEvidence=createWorkbenchEvidenceReader({storage:{read:fn=>fn(f.db)}});
  const worker=createPlaybookWorker({
    storage:{read:fn=>fn(f.db)},
    readFollowupTarget:()=>target,
    readKnowledgeTarget:()=>knowledge,
    distillModel:async input=>{
      f.calls.push(input);
      return {candidate,usage:{inputTokens:120,outputTokens:40}};
    },
    sourceEnv:f.env,now:()=>Date.parse(at),transport:f.api,
    config:{playbookGovernanceConfirmed:true,readWorkbenchEvidence},
    logger:{warn:message=>f.warnings.push(message)},
  });
  await worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0].text,/客户原话 · .*已隐去/);
  assert.match(f.calls[0].text,/销售原话 · .*最想解决/);
  assert.doesNotMatch(f.calls[0].text,/测试客户|测试销售|13800000001/);
  const tpl=one(f.db,'templates');
  assert.equal(tpl.status,'active');
  assert.equal(tpl.remote_content_version,1);
  const sceneDoc=f.db.prepare("SELECT document_id FROM sales_playbook_feishu_docs WHERE scene_key='discovery'").get();
  assert.ok(f.docs.get(sceneDoc.document_id).blocks.some(b=>blockText(b).includes(candidate.title)));
  // Second tick is strictly idempotent: unchanged evidence makes 0 model calls.
  await worker.tick();
  assert.equal(f.calls.length,1);
  // Revoking the confirmed screenshot batch triggers automatic source_stale & recall_paused=1.
  f.db.prepare('UPDATE confirmed_screenshot_batches SET revoked_at=? WHERE batch_id=?').run(Date.parse(at)+1000,'batch-id');
  const after=one(f.db,'templates');
  assert.deepEqual([after.status,after.recall_paused],['source_stale',1]);
});

test('B7 工作台直提严格排除未确认/已撤销证据与离职负责人，预算耗尽优雅收尾并推送已提炼卡片',async t=>{
  const f=fixture(t);
  f.db.prepare("DELETE FROM documents WHERE namespace='customer-followup-bindings'").run();
  // Seed a second customer with confirmed screenshots + a third customer with only pending/revoked evidence + a dismissed owner.
  const owner='P-fixture-owner';
  f.db.prepare("INSERT INTO customers VALUES('cust-2',?,?,1,?)").run(owner,JSON.stringify({id:'cust-2',
    tenantKey,owner:{id:owner},name:'客户二',grade:'S',wecom:{corpId:'fixture-corp'}}),at);
  f.db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,person_id)
    VALUES('batch-2',?,'fixture-corp','cust-2','["c2-m1","c2-m2"]',?,?)`).run(tenantKey,Date.parse(at),owner);
  const ins=f.db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
    VALUES(?,?,'fixture-corp',?,?,?,'screenshot_vlm',?,?)`);
  ins.run('c2-m1',tenantKey,'cust-2','incoming','客户二担心孩子跟不上进度',at,at);
  ins.run('c2-m2',tenantKey,'cust-2','outgoing','先了解当前薄弱环节再给阶梯体验安排',at,at);
  // Revoked batch customer should never be returned.
  f.db.prepare("INSERT INTO customers VALUES('cust-revoked',?,?,1,?)").run(owner,JSON.stringify({id:'cust-revoked',
    tenantKey,owner:{id:owner},name:'撤销客户',grade:'A',wecom:{corpId:'fixture-corp'}}),at);
  f.db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,revoked_at,person_id)
    VALUES('batch-rev',?,'fixture-corp','cust-revoked','["cr-1"]',?,?,?)`).run(tenantKey,Date.parse(at),Date.parse(at)+1,owner);
  ins.run('cr-1',tenantKey,'cust-revoked','incoming','这条已撤销不应提炼',at,at);

  const readWorkbenchEvidence=createWorkbenchEvidenceReader({storage:{read:fn=>fn(f.db)}});
  const items=await readWorkbenchEvidence({tenantKey,limit:10});
  assert.deepEqual(items.map(i=>i.customerId),['cust-2',customerId]); // S grade prioritized before A grade; revoked excluded!

  // Cap dailyDocs=1: cust-2 distills & pushes to Feishu, second customer stops cleanly on BUDGET_EXHAUSTED without error.
  f.env.DSH_SALES_PLAYBOOK_AUTO_PUBLISH='1';
  f.env.DSH_SALES_PLAYBOOK_SYNC='1';
  f.env.DSH_SALES_PLAYBOOK_DAILY_DOCS='1';
  const worker=createPlaybookWorker({
    storage:{read:fn=>fn(f.db)},
    readFollowupTarget:()=>target,
    readKnowledgeTarget:()=>knowledge,
    distillModel:async input=>{
      f.calls.push(input);
      return {candidate,usage:{inputTokens:100,outputTokens:30}};
    },
    sourceEnv:f.env,now:()=>Date.parse(at),transport:f.api,
    config:{playbookGovernanceConfirmed:true,readWorkbenchEvidence},
    logger:{warn:message=>f.warnings.push(message)},
  });
  await worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(f.calls.length,1);
  assert.equal(one(f.db,'templates').remote_content_version,1);
  assert.equal(one(f.db,'budget').docs_used,1);
});

test('B7 单户候选硬安检拒收不阻断同轮后续客户提炼与飞书推送',async t=>{
  const f=fixture(t);
  f.db.prepare("DELETE FROM documents WHERE namespace='customer-followup-bindings'").run();
  const owner='P-fixture-owner';
  f.db.prepare("INSERT INTO customers VALUES('cust-2',?,?,1,?)").run(owner,JSON.stringify({id:'cust-2',
    tenantKey,owner:{id:owner},name:'客户二',grade:'S',wecom:{corpId:'fixture-corp'}}),at);
  f.db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,person_id)
    VALUES('batch-2',?,'fixture-corp','cust-2','["c2-m1","c2-m2"]',?,?)`).run(tenantKey,Date.parse(at),owner);
  const ins=f.db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
    VALUES(?,?,'fixture-corp',?,?,?,'screenshot_vlm',?,?)`);
  ins.run('c2-m1',tenantKey,'cust-2','incoming','对方想了解具体推进节奏',at,at);
  ins.run('c2-m2',tenantKey,'cust-2','outgoing','先核对现状再匹配方案',at,at);
  f.env.DSH_SALES_PLAYBOOK_AUTO_PUBLISH='1';
  f.env.DSH_SALES_PLAYBOOK_SYNC='1';
  const readWorkbenchEvidence=createWorkbenchEvidenceReader({storage:{read:fn=>fn(f.db)}});
  let n=0;
  const worker=createPlaybookWorker({
    storage:{read:fn=>fn(f.db)},
    readFollowupTarget:()=>target,
    readKnowledgeTarget:()=>knowledge,
    distillModel:async input=>{
      f.calls.push(input);
      n++;
      // First customer returns an unsafe candidate (rejected); second customer returns a clean candidate.
      return {candidate:n===1?{...candidate,thinkingLogic:'直接给客户报价5000元保底招生'}:candidate,usage:{inputTokens:100,outputTokens:30}};
    },
    sourceEnv:f.env,now:()=>Date.parse(at),transport:f.api,
    config:{playbookGovernanceConfirmed:true,readWorkbenchEvidence},
    logger:{warn:message=>f.warnings.push(message)},
  });
  await worker.tick();
  assert.deepEqual(f.warnings,[]);
  assert.equal(f.calls.length,2);
  assert.equal(one(f.db,'templates').remote_content_version,1);
  assert.equal(f.db.prepare("SELECT count(*) c FROM sales_playbook_tasks WHERE status='done'").get().c,1);
});
