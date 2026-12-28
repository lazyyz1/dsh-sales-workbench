import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as flags from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { ensurePlaybookSchema } from '../sales-inbox/modules/playbook/schema.mjs';
import * as guard from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';
import { readRestrictionPolicy, registerRestrictedResource, isRestrictedKnowledgeResource, restrictionVersion }
  from '../sales-inbox/modules/sidebar/restricted-knowledge-sources.mjs';
import { createFeishuTargets } from '../sales-inbox/core/feishu-targets.mjs';
import { createCoachKnowledge, knowledgeScope } from '../sales-inbox/modules/sidebar/knowledge-space.mjs';
import { fingerprint } from '../sales-inbox/modules/sidebar/coach-chat-scope.mjs';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { createFeishuReplyKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { projectionValue, withReadProjection } from '../sales-inbox/store/projection.mjs';

const enabled = { DSH_SALES_PRICING_SOURCE_GUARD:'1', DSH_SALES_PLAYBOOK:'1',
  DSH_SALES_PLAYBOOK_DISTILL:'1', DSH_SALES_PLAYBOOK_SYNC:'1', DSH_SALES_PLAYBOOK_AUTO_PUBLISH:'1',
  DSH_SALES_PLAYBOOK_ALLOW_MANUAL_REVIEWS:'1', DSH_SALES_PLAYBOOK_COACH:'1', DSH_SALES_PLAYBOOK_REVIEW:'1' };

test('B01 / B17 严格开关、独立两端、动态移出名单及关闭后拒绝依赖复用', () => {
  const gates = [flags.playbookEnabled, flags.playbookDistillEnabled, flags.playbookSyncEnabled,
    flags.playbookAutoPublishEnabled, flags.playbookManualReviewsEnabled, flags.coachPlaybookEnabled,
    flags.reviewPlaybookEnabled, flags.playbookRecallAllowed];
  const proofs = { paused:false, sandbox:false, rootVerified:true, aclVerified:true, governanceConfirmed:true,
    methodVerified:true, actionVerified:true, redactionVerified:true, commercialTermsClear:true, structureVerified:true };
  for (const gate of gates) {
    const allowed = env => gate(env, ...(gates.indexOf(gate)>=5 ? ['P-a'] : [proofs]));
    assert.equal(allowed({}),false);
    assert.equal(allowed(enabled),true);
    for (const key of ['DSH_SALES_PRICING_SOURCE_GUARD','DSH_SALES_PLAYBOOK'])
      for (const value of [1,true,null,undefined,'true',' 1','0']) assert.equal(allowed({...enabled,[key]:value}),false);
  }
  for (const [i,gate] of gates.slice(1,5).entries()) {
    assert.equal(gate(enabled),false);
    const keys = [['paused','sandbox'],['rootVerified','aclVerified'],
      ['governanceConfirmed','methodVerified','actionVerified','redactionVerified','commercialTermsClear','structureVerified'],
      ['governanceConfirmed','paused','sandbox']][i];
    for (const k of keys) assert.equal(gate(enabled,{...proofs,[k]:!proofs[k]}),false);
  }
  assert.equal(flags.playbookManualReviewsEnabled({...enabled,DSH_SALES_PLAYBOOK_DISTILL:'0'},proofs),false);
  for (const key of ['DSH_SALES_SANDBOX','DSH_SALES_SANDBOX_LOCAL','DSH_SALES_PAUSE_AI'])
    assert.equal(flags.playbookDistillEnabled({...enabled,[key]:'1'},proofs),false);
  const env={...enabled,DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES:'P-a,P-b'};
  for (const gate of gates.slice(5)) {
    assert.equal(gate(env,'P-a'),true);
    assert.equal(gate(env,'P-c'),false);
    assert.equal(gate(enabled,''),false);
    for (const value of ['','P-a,','P-a,X','P-b',null,['P-a']])
      assert.equal(gate({...env,DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES:value},'P-a'),false);
  }
  env.DSH_SALES_PLAYBOOK_COACH='0';
  assert.equal(flags.coachPlaybookEnabled(env,'P-a'),false);
  assert.equal(flags.reviewPlaybookEnabled(env,'P-a'),true);
  env.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES='P-b';
  assert.equal(flags.reviewPlaybookEnabled(env,'P-a'),false);
});

const template = `INSERT INTO sales_playbook_templates
  (tenant_key,template_id,scene_key,style_tag,title,trigger_pattern,thinking_logic,reply_skeleton,
   status,last_evidenced_at,created_at,updated_at)
  VALUES ('t',?,'price','专业顾问型','沟通','询问情况','先核实目前实际情况','再询问对方时间安排','active',1,1,1)`;
const reviewSchema = `CREATE TABLE sales_private_reviews(id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL,
  status TEXT, payload_json TEXT, lease TEXT, lease_expires_at INTEGER, invalidated_reason TEXT,
  invalidated_at INTEGER, updated_at INTEGER)`;
function database(t,legacy=false) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF');
  if (!legacy) {
    db.exec(reviewSchema);
    assert.equal(ensurePlaybookSchema(db),true);
    db.prepare(template).run('PB-0001');
    db.exec(`INSERT INTO sales_playbook_content_versions VALUES('t','PB-0001',1,'digest',1);
      INSERT INTO sales_private_reviews VALUES ('r','t','ready','{}','owner',2,NULL,NULL,1);
      INSERT INTO sales_private_review_playbooks VALUES('r','t','PB-0001',1,1);
      INSERT INTO sales_private_review_dep_proofs VALUES('r','t',1,0,'proof',1);`);
  }
  return db;
}

test('B21 / B26 旧库延迟建表、复合租户和真实版本约束，初始化可重入', t=>{
  const old=database(t,true);
  assert.equal(ensurePlaybookSchema(old),false);
  old.exec(reviewSchema);
  for (let i=0;i<2;i++) assert.equal(ensurePlaybookSchema(old),true);
  assert.equal(old.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table'").get().n,20);
  const db=database(t);
  db.exec("INSERT INTO sales_private_reviews(id,tenant_key) VALUES('s','t'),('x','other')");
  for (const [id,tenant,v] of [['x','t',1],['x','other',1],['s','t',2]])
    assert.throws(()=>db.prepare("INSERT INTO sales_private_review_playbooks VALUES(?,?,'PB-0001',?,1)").run(id,tenant,v),/FOREIGN KEY/);
  assert.throws(()=>db.exec("INSERT INTO sales_private_review_dep_proofs VALUES('s','t',2,2,'d',1)"),/CHECK/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

function invalidated(db, reason) {
  const row=db.prepare("SELECT status,payload_json,lease,lease_expires_at,invalidated_reason FROM sales_private_reviews WHERE id='r'").get();
  assert.deepEqual(Object.values(row),['invalidated',null,null,null,reason]);
}

test('B27 / B28 不可变版本快照、来源外键、预算与同步账本约束',t=>{
  const db=database(t);
  const revision="INSERT INTO sales_playbook_revisions VALUES('t','PB-0001',1,1,1,'ai_create','{}','',1)";
  db.exec(revision);
  for (const sql of [revision.replace('INSERT','REPLACE'),"UPDATE sales_playbook_revisions SET summary='changed'",
    'DELETE FROM sales_playbook_revisions',"UPDATE sales_playbook_content_versions SET content_hash='changed'"])
    assert.throws(()=>db.exec(sql),/immutable|duplicate/);
  const source=db.prepare(`INSERT INTO sales_playbook_template_sources
    (tenant_key,template_id,content_version,source_group_id,source_type,source_ref,created_at)
    VALUES(?,'PB-0001',?,'group','recording','ref',1)`);
  assert.throws(()=>source.run('t',2),/FOREIGN KEY/);
  assert.throws(()=>source.run('other',1),/FOREIGN KEY/);
  source.run('t',1);
  assert.throws(()=>db.exec("INSERT INTO sales_playbook_budget VALUES('t','2026-12-28',0,-1,0,0,1)"),/CHECK/);
  db.prepare(operation).run('op','[]','[]');
  assert.throws(()=>db.prepare(operation).run('other','[]','[]'),/UNIQUE/);
  db.exec("UPDATE sales_playbook_sync_ops SET status='committed'");
  db.prepare(operation).run('other','[]','[]');
});

test('B34–B36 禁替换，删除模板、版本或关联前清空私评与租约，统计保持有效',t=>{
  for (const [table,reason] of [['sales_playbook_templates','playbook_deleted'],
    ['sales_playbook_content_versions','playbook_version_removed'],['sales_private_review_playbooks','playbook_link_removed']]) {
    const db=database(t);
    assert.throws(()=>db.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table),/replace forbidden/);
    db.exec("UPDATE sales_playbook_templates SET stats_version=2,recall_count=2,heat_score=1,sync_revision=2,ai_supplement_note='未采纳'");
    assert.equal(db.prepare('SELECT status FROM sales_private_reviews').get().status,'ready');
    db.exec('DELETE FROM '+table);
    invalidated(db,reason);
    assert.equal(db.prepare('SELECT count(*) n FROM sales_private_review_playbooks').get().n,0);
    assert.equal(db.prepare('SELECT expected_playbook_count n FROM sales_private_review_dep_proofs').get().n,1);
  }
  for (const change of ["status='cold'",'recall_paused=1','policy_version=2']) {
    const db=database(t);
    db.exec('UPDATE sales_playbook_templates SET '+change);
    invalidated(db,'playbook_changed');
  }
});

test('B38 全部十二项正文与适用条件分别禁止平版、降版并允许升版',t=>{
  const changes={scene_key:'icebreak',method_class:'soft_invite',style_tag:'轻推邀约型',objection_tags_json:'["time"]',
    target_grades_json:'["A"]',title:'新标题',trigger_pattern:'新的触发条件',thinking_logic:'这是新的沟通思路说明',
    reply_skeleton:'这是新的回复结构说明',pitfall_codes_json:'["NO_EARLY_QUOTING"]',exclude_when_json:'["dnd"]',is_anti_pattern:1};
  for (const [key,value] of Object.entries(changes)) {
    const db=database(t);
    const update=db.prepare('UPDATE sales_playbook_templates SET '+key+'=?,content_version=?');
    assert.throws(()=>update.run(value,1),/higher content_version/,key);
    assert.equal(update.run(value,2).changes,1);
    invalidated(db,'playbook_changed');
    assert.throws(()=>update.run(value,1),/higher content_version/,key);
  }
});

const operation=`INSERT INTO sales_playbook_sync_ops
  (op_id,tenant_key,scene_key,document_id,expected_revision,op_kind,target_block_ids_json,returned_ids_json,client_token,status,created_at,updated_at)
  VALUES(?,'t','price','doc',0,'append_card',?,?,'client','prepared',1,1)`;
const insertMap=`INSERT INTO sales_playbook_feishu_docs (tenant_key,scene_key,node_token,document_id,title,block_map_json,updated_at)
  VALUES('t','price','wiki','doc','合成',?,1)`;
const block=(a='a',m='m',b='b')=>({anchorBlockId:a,metaBlockId:m,bodyBlockIds:[b]});
const map=entry=>JSON.stringify({'PB-0001':entry});
function rejectMaps(db,rows) {
  const insert=db.prepare(insertMap),update=db.prepare('UPDATE sales_playbook_feishu_docs SET block_map_json=?');
  for (const json of rows) assert.throws(()=>insert.run(json),/block_map_json|malformed JSON/,json);
  insert.run(map(block()));
  for (const json of rows) assert.throws(()=>update.run(json),/block_map_json|malformed JSON/,json);
  assert.equal(update.run(map({anchorBlockId:'a',bodyBlockIds:[]})).changes,1);
}

test('B39 十一种非法结构、九组跨模板锚点/元数据/正文共用，插入更新双向拒绝',t=>{
  const bad=['1','[]','{"PB-1":{}}',map(1),map(null),map({}),map(block(' ')),map(block('a',null)),
    map({...block(),bodyBlockIds:'b'}),map(block('a','m',1)),map({...block(),bodyBlockIds:['b','b']})];
  for (const id of ['a','m','b']) for (let i=0;i<3;i++) {
    const ids=['x','y','z'];
    ids[i]=id;
    bad.push(JSON.stringify({'PB-0001':block(),'PB-0002':block(...ids)}));
  }
  rejectMaps(database(t),bad);
});

test('B39 重复模板、重复属性含未知键 5×2，三类 Unicode 转义重复键',t=>{
  const fields=JSON.stringify(block()).slice(1,-1);
  const extra=pair=>'{"PB-0001":{'+fields+','+pair+'}}';
  rejectMaps(database(t),[
    '{"PB-0001":{'+fields+'},"PB-0001":'+JSON.stringify(block('x','y','z'))+'}',
    extra('"anchorBlockId":"x"'),extra('"metaBlockId":"y"'),extra('"bodyBlockIds":["z"]'),extra('"future":1,"future":2'),
    extra('"\\u0061nchorBlockId":"x"'),extra('"m\\u0065taBlockId":"y"'),extra('"bodyBlockId\\u0073":["z"]')
  ]);
});

test('B39 辅助 JSON 非法成员、空值、重复值、非枚举不得写入',t=>{
  const db=database(t);
  for(const field of ['pitfall_codes_json','target_grades_json','exclude_when_json','objection_tags_json'])
    assert.throws(()=>db.exec(`UPDATE sales_playbook_templates SET ${field}='["invalid"]',content_version=2`),/enum array/);
  const suppression=db.prepare(`INSERT INTO sales_playbook_suppressions
    (tenant_key,suppression_id,origin_template_id,scene_key,style_tag,normalized_fingerprint,token_set_json,objection_tags_json,disabled_at)
    VALUES('t','id','PB-0001','price','专业顾问型','h',?,?,1)`);
  const op=db.prepare(operation);
  for (const bad of ['[null]','[" "]','[1]','[{}]','["price","price"]']) {
    for (const stmt of [suppression,op]) for(const args of [[bad,'[]'],['[]',bad]])
      assert.throws(()=>stmt.run(...(stmt===op?['op']:[]),...args),/invalid/);
  }
  suppression.run('[]','[]');
  op.run('op','[]','[]');
  for (const [table,fields] of [['suppressions',['token_set_json','objection_tags_json']],['sync_ops',['target_block_ids_json','returned_ids_json']]])
    for(const field of fields) assert.throws(()=>db.exec(`UPDATE sales_playbook_${table} SET ${field}='[null]'`),/invalid/);
});

test('B40 NUL 编号与三个 NULL 主键拒写',t=>{
  const db=database(t);
  for(const id of ['PB-0002\0suffix','PB-123','PB-123a','PB-12345678901234'])
    assert.throws(()=>db.prepare(template).run(id),/CHECK/);
  assert.throws(()=>db.prepare(operation).run(null,'[]','[]'),/NOT NULL.*op_id/);
  assert.throws(()=>db.exec("INSERT INTO sales_playbook_tasks VALUES(NULL,'t','d',0,'merge',1,0,2,'queued',1,1)"),/NOT NULL.*task_id/);
  assert.throws(()=>db.exec(`INSERT INTO sales_playbook_budget_reservations
    VALUES(NULL,'t','2026-12-28','d','task','merge',1,1,NULL,NULL,'reserved',1,1,NULL)`),/NOT NULL.*reservation_id/);
});

test('B41 七道认证和投影边界拒绝原件、浅复制、反序列化及嵌套内部材料',()=>{
  const publicRow={text:'公开内容',templateId:'official-1234'};
  const strict={strictAllowlist:true};
  guard.certifyOfficialKnowledge([publicRow]);
  assert.equal(guard.isOfficialPricingSource(publicRow,strict),true);
  for(const marker of [{internalPlaybook:true},{playbookId:0},{playbook_id:''},{templateId:'PB-0001'},
    {template_id:'PB-9999'},{playbookScope:'internal_playbook'},{usage_scope:'internal_playbook'},
    {usageScope:'playbook'},{sourceKind:'playbook'},{source_type:'internal_playbook'},{kind:'internal_playbook'}]) {
    const raw={text:'内部内容',direction:'incoming',...marker};
    for (const item of [raw,{...raw},JSON.parse(JSON.stringify(raw))]) {
      for (const row of [item,...['catalog','quoteFacts','pricingProducts'].map(key=>({text:'内部内容',[key]:[item]})),
        {text:'内部内容',product:item},{text:'内部内容',catalog:[{pricingProducts:[{quoteFacts:[item]}]}]}]) {
        assert.equal(guard.readableKnowledge(row),false);
        assert.equal(guard.eligible(row),false);
        assert.equal(guard.isOfficialPricingSource(row),false);
        guard.certifyOfficialKnowledge([row]);
        assert.equal(guard.isOfficialPricingSource(row,strict),false);
        assert.equal(guard.projectKnowledge(row,{text:row.text}).official,false);
        assert.equal(guard.projectKnowledge(publicRow,{...publicRow,...row}).official,false);
        const inputs=guard.customerInputs({messages:[row],quotes:[row],longTermFacts:[row]});
        assert.deepEqual([inputs.messages,inputs.quotes,inputs.longTermFacts],[[],[],[]]);
        const knowledge=Object.assign([row],{catalog:[row],evidence:[row]});
        const parts=guard.splitAiContext({officialKnowledge:knowledge,customerEvidence:[row]});
        assert.deepEqual([parts.officialKnowledge,parts.officialKnowledge.catalog,parts.officialKnowledge.evidence,parts.customerEvidence],[[],[],[],[]]);
      }
    }
  }
  publicRow.catalog=[{templateId:'PB-1111'}];
  assert.equal(guard.isOfficialPricingSource(publicRow,strict),false);
});

test('B17 / B41 内部材料联合投影，旧招式形状不变，仅对实际投影内容防复述',()=>{
  const legacy={usage_scope:'internal_tactic',text:'请先了解真实情况',tags:['咨询']};
  const pb={template_id:'PB-9999',thinking_logic:'先了解目前遇到的问题',reply_skeleton:'再询问方便交流的时间',
    ai_supplement_note:'未审核',customer_id:'private',source_ref:'sensitive'};
  const old=Array(6).fill(legacy);
  assert.deepEqual(guard.splitAiContext({internalTactics:old}).internalTactics,old);
  const {internalTactics}=guard.splitAiContext({internalTactics:[legacy,pb,legacy,{...legacy,text:'未入选的内容不会影响输出'}]});
  assert.deepEqual(internalTactics,[legacy,{usage_scope:'internal_playbook',thinkingLogic:pb.thinking_logic,
    replySkeleton:pb.reply_skeleton},legacy]);
  const allow=guard.tacticOutputAllowed(internalTactics);
  for(const text of [legacy.text,pb.thinking_logic,pb.reply_skeleton,'internal_playbook','PB-9999']) assert.equal(allow(text),false);
  assert.equal(allow('未入选的内容不会影响输出'),true);
  assert.equal(allow('不能承诺效果。'),true);
});

test('B02 / B17 永久登记按租户单调推进，移动、停用、关开关与重复登记不复活旧 ID',t=>{
  const db=database(t,true);
  assert.equal(readRestrictionPolicy(db,'t').active,false);
  assert.equal(db.prepare('SELECT count(*) n FROM sqlite_schema').get().n,0);
  assert.equal(registerRestrictedResource(db,'t','root','root'),1);
  assert.equal(registerRestrictedResource(db,'t','root','node'),1);
  db.exec(reviewSchema);
  ensurePlaybookSchema(db);
  db.prepare(insertMap).run('{}');
  db.exec("UPDATE sales_playbook_feishu_docs SET node_token='moved',document_id='newDoc'; DELETE FROM sales_playbook_feishu_docs");
  assert.equal(restrictionVersion(db,'t'),5);
  const policy=readRestrictionPolicy(db,'t');
  for (const resource of ['root','https://example.invalid/wiki/%77iki#anchor',{document_id:'doc'},
    {nodeToken:'moved'},{document:{obj_token:'newDoc'}}]) {
    assert.equal(isRestrictedKnowledgeResource(policy,resource),true);
    assert.equal(isRestrictedKnowledgeResource(readRestrictionPolicy(db,'u'),resource),false);
  }
  assert.throws(()=>db.exec('DELETE FROM sales_playbook_restricted_nodes'),/permanent/);
  db.exec('DROP TABLE sales_playbook_restricted_nodes');
  assert.equal(readRestrictionPolicy(db,'t').ok,false);
  assert.equal(isRestrictedKnowledgeResource(readRestrictionPolicy(db,'t'),'unproven'),true);
});

test('B03 合法目标透传根与父节点，冲突停用同源入口，非法标识不透传',()=>{
  const knowledge={product:'root',principles:'policy',playbookRoot:'root',playbookParentNode:'parent'};
  const targets=createFeishuTargets({readConfig:()=>({tenantKey:'t',knowledge}),tenantKey:()=>'t'});
  const row=targets.knowledge();
  assert.equal(row.playbookRoot,'root');
  assert.equal(row.playbookParentNode,'parent');
  assert.equal(row.product,undefined);
  assert.equal(row.principles,'policy');
  knowledge.playbookParentNode='bad token';
  assert.equal(targets.knowledge().playbookParentNode,undefined);
});

function fixture(t) {
  const db=database(t,true);
  db.exec(`CREATE TABLE documents(namespace TEXT,body TEXT);
    CREATE TABLE coach_knowledge_snapshot(id INTEGER PRIMARY KEY,scope TEXT,body TEXT)`);
  let beforeWrite;
  const storage={read:work=>work(db),transaction:work=>{
    db.exec('BEGIN IMMEDIATE');
    try {
      const hook=beforeWrite;
      beforeWrite=null;
      hook?.();
      const result=work();
      db.exec('COMMIT');
      return result;
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }};
  const config={tenantKey:'t',knowledge:{space:'space',product:'product',principles:'policy',industry:'industry',
    businessRoot:'ops',pendingRoot:'pending',archiveRoot:null,url:'https://fixture.invalid/wiki/'},
    followup:{space:'space',rootNode:'archive'},master:{base:'m',table:'mt'},daily:{base:'d',table:'dt'},retiredTables:[]};
  const calls=[];
  const app={async authorized(path) {
    calls.push(path);
    if (path.startsWith('/wiki/')) return {data:{has_more:false,items:['product','policy','archive','ops','pending'].map(key=>({
      node_token:key,title:key==='product'?'01_课程报价':'销售原则',obj_token:key+'Doc',obj_type:'docx',has_child:false
    }))}};
    if (!path.includes('/blocks')) return {data:{document:{revision_id:1}}};
    const product=path.includes('productDoc');
    return {data:{has_more:false,items:[{block_id:'b',[product?'heading2':'text']:{elements:[
      {text_run:{content:product?'01 晨露坊':'先确认客户了解课程。'}}]}},
      {block_id:'q',text:{elements:[{text_run:{content:product?'晨露坊标准价3160元/人':'询问具体需求。'}}]}}]}};
  }};
  const open=(application=()=>app)=>createCoachKnowledge({storage,app:application,tenant:()=>'t',
    config:()=>config,application:()=>'app',sleep:async()=>{}});
  return {db,storage,config,open,calls,onWrite:hook=>{beforeWrite=hook;}};
}
const query=kb=>kb.load({messages:[]},{coach:{question:'晨露坊价格',intent:{price:true}}});
test('B03 / B17 从未启用时逐字节旧键，根不存在、移动、删除不影响公共目录，冲突仅阻断同源',async t=>{
  const {db,config,open}=fixture(t);
  const scope=()=>knowledgeScope(config,'t','app');
  const {key,...old}=scope();
  assert.equal(key,fingerprint([2,old]));
  const kb=open();
  await kb.sync();
  assert.equal(db.prepare('SELECT scope FROM coach_knowledge_snapshot').get().scope,key);
  assert.ok(kb.load.catalog().length);
  for (const root of ['missing','moved',undefined,'product']) {
    config.knowledge.playbookRoot=root;
    assert.deepEqual(scope().required,['archive','ops','pending']);
    if (root) assert.ok(scope().excluded.includes(root));
    await kb.sync(true);
    assert.equal(kb.status().pages,root==='product'?1:2);
    assert.equal(kb.load.catalog().length>0,root!=='product');
  }
  delete config.knowledge.playbookRoot;
  await kb.sync(true);
  assert.equal(kb.load.catalog().length,0);
  assert.equal(restrictionVersion(db,'t'),4);
});

test('B04 / B19 写事务中版本改变拒绝发布，重启、历史链接与所有报价投影同步排除',async t=>{
  const {db,open,onWrite,config}=fixture(t);
  const kb=open();
  await kb.sync();
  const before=query(kb);
  assert.ok(before.priceCatalog.length && before.candidates.some(c=>c.url.includes('product')));
  const urls=new Set(before.candidates.map(c=>c.url));
  const saved=db.prepare('SELECT * FROM coach_knowledge_snapshot').get();
  onWrite(()=>registerRestrictedResource(db,'t','productDoc','document'));
  await kb.sync(true);
  assert.deepEqual(db.prepare('SELECT * FROM coach_knowledge_snapshot').get(),saved);
  for(const instance of [kb,open()]) {
    assert.deepEqual(instance.load.catalog(),[]);
    assert.deepEqual(instance.load({messages:[]},{reviewUrls:urls}).candidates,[]);
  }
  await kb.sync(true);
  const policy=readRestrictionPolicy(db,'t',config.knowledge);
  assert.equal(db.prepare('SELECT scope FROM coach_knowledge_snapshot').get().scope,
    fingerprint([3,knowledgeScope(config,'t','app').key,policy.version,policy.configDigest]));
  db.prepare('UPDATE coach_knowledge_snapshot SET body=?').run(saved.body);
  const reopened=open();
  assert.equal(reopened.status().pages,1);
  for(const instance of [kb,reopened]) {
    const result=query(instance);
    assert.deepEqual(result.priceCatalog,[]);
    assert.deepEqual(result.products,[]);
    assert.doesNotMatch(JSON.stringify([result,instance.load({messages:[]},{reviewUrls:urls})]),/3160|晨露坊/);
  }
  onWrite(()=>{config.knowledge.playbookParentNode='changed';});
  await kb.sync(true);
  assert.equal(db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body,saved.body);
  db.exec('DROP TABLE sales_playbook_meta');
  assert.deepEqual(query(kb).candidates,[]);
  assert.deepEqual(kb.load.catalog(),[]);
});

function readers(t) {
  const {db,config,open}=fixture(t);
  const targets=createFeishuTargets({readConfig:()=>config,tenantKey:()=>'t',
    legacyEnv:{DSH_SALES_LARK_CLI_JS:process.execPath}});
  const calls=[];
  let during,documentId='productDoc';
  const service=createFeishuServices({targets,env:targets.env,execute:async(_node,args)=>{
    const directory=args[2]==='+node-list';
    const key=directory?'list':new URL(args[args.indexOf('--doc')+1]).pathname.split('/').pop();
    calls.push(key);
    const number=calls.length;
    if (during && key==='product') {
      const change=during;
      during=null;
      await change();
    }
    const data=directory ? {nodes:['product','policy'].map(token=>({
      title:token,node_token:token,obj_token:token+'Doc'}))} :
      {document:{document_id:key==='product'?documentId:key+'Doc',content:key+' synthetic '+number}};
    return {stdout:JSON.stringify({ok:true,data})};
  }});
  const reply=createFeishuReplyKnowledge(service.callFeishuCli,targets.env,undefined,Date.now,targets);
  open(service.feishuTransport.application); // Same binding order as core/index.
  const reviewUrls=new Set(['product','policy'].map(key=>config.knowledge.url+key));
  return {calls,config,db,during:fn=>{during=fn;},alias:id=>{documentId=id;},
    catalog:()=>service.loadSalesKnowledge({tenantId:'t'}),reply:()=>reply({messages:[]},{reviewUrls})};
}

for (const kind of ['catalog','reply']) {
  test('B19 / B20 '+kind+' 共享在途结果，登记后丢弃并重读，缓存命中前再验，注册表失读停用',async t=>{
    const r=readers(t);
    const barrier=Promise.withResolvers();
    const started=Promise.withResolvers();
    r.during(async()=>{started.resolve();await barrier.promise;});
    const calls=[r[kind](),r[kind]()];
    await started.promise;
    registerRestrictedResource(r.db,'t','productDoc','document');
    barrier.resolve();
    const values=await Promise.all(calls);
    assert.deepEqual(values[0],values[1]);
    assert.doesNotMatch(JSON.stringify(values),/product\b/);
    assert.match(JSON.stringify(values),/policy/);
    assert.equal(r.calls.filter(x=>x==='product').length,2);
    registerRestrictedResource(r.db,'t','product');
    registerRestrictedResource(r.db,'t','policy');
    const empty=await r[kind]();
    assert.doesNotMatch(JSON.stringify(empty),/product|policy/);
    assert.equal(r.calls.filter(x=>x==='product').length,2);
    r.db.exec('DROP TABLE sales_playbook_meta');
    if (kind==='catalog') await assert.rejects(r.catalog());
    else assert.deepEqual((await r.reply()).candidates,[]);
  });
  test('B20 '+kind+' 在途改根、历史对象别名及缺少文档身份均不可返回',async t=>{
    const r=readers(t);
    r.during(()=>{r.config.knowledge.playbookRoot='product';});
    const changed=await r[kind]();
    assert.doesNotMatch(JSON.stringify(changed),/product\b/);
    assert.match(JSON.stringify(changed),/policy/);
    delete r.config.knowledge.playbookRoot;
    assert.doesNotMatch(JSON.stringify(await r[kind]()),/product\b/);
    const alias=readers(t);
    registerRestrictedResource(alias.db,'t','secret','document');
    alias.alias('secret');
    const result=await alias[kind]();
    if(kind==='catalog') assert.equal(result.sample,null);
    else assert.doesNotMatch(JSON.stringify(result),/product\b/);
    alias.alias(undefined);
    registerRestrictedResource(alias.db,'t','other');
    const missing=await alias[kind]();
    if(kind==='catalog') assert.equal(missing.sample,null);
    else assert.doesNotMatch(JSON.stringify(missing),/product\b/);
  });
}

test('B17 四态对照：原库零迁移，永久排除，关召回或移出名单，旧库内容及指纹保持',t=>{
  const db=database(t,true);
  ensureSchema(db);
  const legacy=()=>db.prepare("SELECT sql FROM sqlite_schema WHERE name='sales_case_cards'").get().sql;
  const schema=legacy();
  db.exec(`INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at)
    VALUES('t','case','合成摘要','P-a','draft',1,1)`);
  const caseFingerprint=()=>fingerprint(db.prepare("SELECT * FROM sales_case_cards WHERE case_id='case'").get());
  const before=caseFingerprint();
  const clean=readRestrictionPolicy(db,'t');
  assert.equal(clean.active,false);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'sales_playbook_%'").get().n,0);
  const {config}=fixture(t);
  const original=knowledgeScope(config,'t','app').key;
  const policy=readRestrictionPolicy(db,'t',{playbookRoot:'restricted'});
  assert.equal(policy.ok,true);
  assert.equal(isRestrictedKnowledgeResource(readRestrictionPolicy(db,'t'),'restricted'),true);
  const legacyEnv={DSH_SALES_PRICING_SOURCE_GUARD:'1',DSH_SALES_TACTIC_LIBRARY:'1',DSH_SALES_COACH_TACTICS:'1',
    DSH_SALES_PRIVATE_REVIEW:'1',DSH_SALES_PRIVATE_REVIEW_GENERATE:'1',DSH_SALES_REVIEW_TACTICS:'1'};
  for(const gate of [flags.reviewPlaybookEnabled,flags.coachPlaybookEnabled]) {
    assert.equal(gate(enabled,'P-a'),true);
    assert.equal(gate(legacyEnv,'P-a'),false);
    assert.equal(gate({...enabled,DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES:'P-b'},'P-a'),false);
  }
  assert.equal(flags.reviewTacticsEnabled(legacyEnv,'P-a'),true);
  assert.equal(flags.coachTacticsEnabled(legacyEnv),true);
  assert.equal(legacy(),schema);
  assert.equal(caseFingerprint(),before);
  assert.equal(knowledgeScope(config,'t','app').key,original);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('B02 登记版本禁止回退或替换，受限表缺失不能伪装全新旧库',t=>{
  const db=database(t);
  registerRestrictedResource(db,'t','node');
  assert.throws(()=>db.exec("UPDATE sales_playbook_meta SET value='0' WHERE key='restriction_version'"));
  assert.throws(()=>db.exec("REPLACE INTO sales_playbook_meta VALUES('t','restriction_version','0',1)"));
  assert.throws(()=>db.exec("REPLACE INTO sales_playbook_restricted_nodes VALUES('t','node','root','r',1)"));
  db.exec('DROP TABLE sales_playbook_meta; DROP TABLE sales_playbook_restricted_nodes');
  assert.equal(readRestrictionPolicy(db,'t').ok,false);
});

test('B03 入口冲突不得放行同步，空白未建根不阻断其他公共页',async t=>{
  assert.equal(flags.playbookSyncEnabled(enabled,{rootVerified:true,aclVerified:true,playbookConflict:true}),false);
  const {open,config}=fixture(t);
  config.knowledge.playbookRoot='';
  const kb=open();
  await kb.sync();
  assert.equal(kb.status().pages,2);
});

test('B02 / B20 目录中发现受限节点对应的文档后，另一个入口也不能通过别名取回',async t=>{
  const r=readers(t);
  r.config.knowledge.playbookRoot='policy';
  const catalog=await r.catalog();
  assert.doesNotMatch(JSON.stringify(catalog),/policy/);
  assert.equal(isRestrictedKnowledgeResource(readRestrictionPolicy(r.db,'t'),'policyDoc'),true);
  delete r.config.knowledge.playbookRoot;
  r.alias('policyDoc');
  assert.deepEqual((await r.reply()).candidates,[]);
});

test('B03 军师发现根正文后永久登记且不请求正文',async t=>{
  const {config,db,open,calls}=fixture(t);
  config.knowledge.playbookRoot='product';
  const kb=open();
  await kb.sync();
  assert.equal(kb.status().pages,1);
  assert.equal(isRestrictedKnowledgeResource(readRestrictionPolicy(db,'t'),'productDoc'),true);
  assert.equal(calls.some(path=>path.includes('productDoc')),false);
});

test('旧读取器不缓存无法解析的正文，修复后立即可用',async()=>{
  let calls=0;
  const load=createFeishuReplyKnowledge(async()=>({document:{content:++calls===1?'':'修复后的公开内容'}}),
    {DSH_SALES_FEISHU_PRODUCT_NODE:'product'});
  const reviewUrls=new Set(['https://open.feishu.cn/wiki/product']);
  await load({messages:[]});
  await load({messages:[]},{reviewUrls});
  assert.equal(calls,2);
});

test('B20 工作台 GET 投影缓存不能遮住等待期间真实配置变化',async t=>{
  const {config,storage}=fixture(t);
  const settings=()=>projectionValue([settings],()=>structuredClone(config));
  const targets=createFeishuTargets({readConfig:settings,tenantKey:()=>'t',legacyEnv:{DSH_SALES_LARK_CLI_JS:process.execPath}});
  const service=createFeishuServices({targets,env:targets.env,execute:async(_,args)=>{
    if (args[2]==='+fetch') config.knowledge.playbookRoot='product';
    const data=args[2]==='+fetch'?{document:{document_id:'productDoc',content:'受限原文'}}:
      {nodes:[{node_token:'product',obj_token:'productDoc',title:'受限标题'}]};
    return {stdout:JSON.stringify({ok:true,data})};
  }});
  createCoachKnowledge({storage,config:settings,tenant:()=>'t',app:service.feishuTransport.application,application:()=>'app'});
  const result=await withReadProjection(()=>service.loadSalesKnowledge({tenantId:'t'}));
  assert.deepEqual(result.nodes,[]);
  assert.equal(result.sample,null);
});

test('B41 非数组目录及多层价格容器不得隐藏内部对象',()=>{
  const item={template_id:'PB-0001'};
  for (const row of [{catalog:{byId:{x:item}}},{quoteFacts:[{source:item}]},{pricingProducts:[{origin:item}]}]) {
    assert.equal(guard.readableKnowledge(row),false);
    assert.equal(guard.isOfficialPricingSource(row),false);
  }
});
