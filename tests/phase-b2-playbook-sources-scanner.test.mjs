import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { ensurePlaybookSchema } from '../sales-inbox/modules/playbook/schema.mjs';
import { installPlaybookSourceTriggers } from '../sales-inbox/modules/playbook/source-triggers.mjs';
import { PLAYBOOK_SOURCE_TYPES, resolvePlaybookSourceCandidates, verifyPlaybookSources,
  markPlaybookSourceStale, canRestorePlaybookRevision } from '../sales-inbox/modules/playbook/sources.mjs';
import { authorizeBoundArchive, discoverManualArchiveCursors, grantManualArchiveCursor, revokeManualArchiveCursor,
  scanAuthorizedArchives, extractVerifiedArchiveUnits } from '../sales-inbox/modules/playbook/scanner.mjs';

const tenantKey='tenant', templateId='PB-1234', key={tenantKey,templateId};
const target={space:'work',rootNode:'current-root'};
const env={DSH_SALES_PLAYBOOK:'1',DSH_SALES_PRICING_SOURCE_GUARD:'1',DSH_SALES_PLAYBOOK_DISTILL:'1',
  DSH_SALES_PLAYBOOK_ALLOW_MANUAL_REVIEWS:'1',DSH_SALES_ARCHIVE_ACTIVE_SCOPE:'tenant|work|current-root|2026-01-01T00:00:00Z'};
const state={paused:false,sandbox:false,governanceConfirmed:true,followup:target};
const scan = {tenantKey,env,state,now:100};
const binding={...target,owner:'P-a',documentId:'bound',nodeToken:'main',parent:'folder',documentRevision:7};
const authorize = {tenantKey,env,target,customerId:'first',binding,now:10,
  ownerTenantFor:()=>tenantKey,activeOwnerCheck:()=>true,directoryVerified:true,documentVerified:true,
  extractionPermissionVerified:true,sourceVerified:true};
const node={node_type:'origin',obj_type:'docx',parent_node_token:'folder',node_token:'node',space_id:'work',
  obj_token:'manual',revision:3,priorityTier:0};
const discover = {...scan,governanceConfirmed:true,nodes:[node],activeOwners:new Set(['P-a']),
  boundDocumentIds:new Set(['bound']),allowedOwnerDirs:new Map([['P-a','folder']])};
const grant = {tenantKey,documentId:'manual',actorId:'P-admin',actorAuthorized:true,grantOwnerId:'P-a',
  ownerActive:true,directoryVerified:true,grantRevision:1,now:20};
const source = (sourceType,sourceRef,id='first') => ({sourceType,sourceRef,
  sourceGroupId:sourceType==='manual_archive_doc'?'manual:'+sourceRef:'customer:'+id});
const candidates = [source('screenshot_batch','batch'),source('evidence_message','message'),
  source('recording','audio'),source('markdown','md-file'),source('speaker_review','md-file'),
  source('paste_note','event'),source('deal','deal','second'),source('customer','second','second'),
  source('manual_archive_doc','manual')];
const resolve = (db,items=candidates) => resolvePlaybookSourceCandidates(db,tenantKey,items);
const one = (db,table) => db.prepare('SELECT * FROM '+table).get();
const cursor = db=>db.prepare("SELECT * FROM sales_playbook_source_cursors WHERE document_id='manual'").get();

function database(t,early=false) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF');
  installPlaybookSourceTriggers(db);
  ensureSchema(db);
  if (early) ensurePlaybookSchema(db);
  setupSpeakerStore(db);
  ensureEvidenceSchema(db);
  createRecordings({storage:{read:f=>f(db),transaction:f=>f()}});
  if (!early) ensurePlaybookSchema(db);
  assert.equal(db.prepare('PRAGMA recursive_triggers').get().recursive_triggers,0);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
  db.exec(`INSERT INTO people(id,name,role,status,feishu_tenant,feishu_open_id,feishu_app_id,created_at,updated_at)
    VALUES('P-a','甲销售','sales','active','tenant','a','app','x','x'),
          ('P-b','乙销售','sales','active','tenant','b','app','x','x'),
          ('P-admin','管理员','admin','active','tenant','admin','app','x','x');
    INSERT INTO customers VALUES
    ('first','P-a','{"id":"first","tenantKey":"tenant","owner":{"id":"P-a"},"name":"甲客户","remark":"甲备注",
      "wecom":{"corpId":"corp","externalId":"external"},"events":[{"id":"event","type":"follow","source":"paste","actorId":"P-a","text":"memo"}]}',1,'x'),
    ('second','P-b','{"id":"second","owner":{"id":"P-b"},"nickname":"乙昵称","wecom":{"corpId":"other"}}',1,'x');
    INSERT INTO documents VALUES('customer-deals','deal','{"customerId":"second","status":"confirmed","confirmedBy":"确认人"}',2,'x');
    INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,person_id)
      VALUES('batch','tenant','corp','first','[]',120,'P-a');
    INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
      VALUES('message','tenant','corp','first','incoming','text','screenshot_vlm','x','x');
    INSERT INTO phone_recordings VALUES('audio','first','tenant','digest','x',
      '{"customerId":"first","id":"audio","tenant":"tenant","transcriptVersion":2,"state":"ready","uploadedBy":"P-a"}');
    INSERT INTO transcript_materials VALUES('tenant','corp','first','md-file','hash','text','x','x','P-a');
    INSERT INTO speaker_reviews VALUES('tenant','corp','first','md-file',1,'P-a','x','{}'),
      ('tenant','corp','first','md-file',2,'P-a','x','{"lines":[{"name":"发言人"}]}'),
      ('tenant','corp','first','audio',1,'P-a','x','{}');`);
  return db;
}

function manual(db) {
  assert.deepEqual(discoverManualArchiveCursors({db,...discover}),['manual']);
  assert.equal(grantManualArchiveCursor(db,grant),true);
}
function save(db,items=candidates) {
  const proof=resolve(db,items);
  assert.equal(proof.ok,true,proof.reason+' '+proof.failedRef);
  db.exec(`INSERT INTO sales_playbook_templates(tenant_key,template_id,scene_key,style_tag,title,trigger_pattern,
    thinking_logic,reply_skeleton,status,human_locked,last_evidenced_at,created_at,updated_at)
    VALUES('tenant','PB-1234','price','专业顾问型','沟通','询问情况','先核实目前实际情况','再询问对方时间安排','active',1,1,1,1);
    INSERT INTO sales_playbook_content_versions VALUES('tenant','PB-1234',1,'digest',1);
    INSERT INTO sales_private_reviews(id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,
      employment_epoch,owner_relation_version,binding_version,material_version_hash,prompt_version,rule_version,
      knowledge_version,idempotency_key,status,trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,
      payload_json,created_at,updated_at) VALUES('review','tenant','corp','unrelated','P-a','P-a','e','o','b',
      'm','p','r','k','i','ready','paste','other',1,1,1,'{}',1,1);
    INSERT INTO sales_private_review_playbooks VALUES('review','tenant','PB-1234',1,1);`);
  for (const r of proof.revisions) db.prepare(`INSERT INTO sales_playbook_template_sources
    VALUES('tenant','PB-1234',1,?,?,?,?,?,?,?,'valid',?,?,1)`).run(r.sourceGroupId,r.customerId,r.corpId,
    r.sourceType,r.sourceRef,r.sourceVersion,r.grantRevision,r.documentId,r.documentRevision);
  assert.equal(verifyPlaybookSources(db,key).validCount,items.length);
}

function stale(db,types) {
  const rows = db.prepare("SELECT source_type FROM sales_playbook_template_sources WHERE source_status='revoked'").all();
  assert.deepEqual(rows.map(r=>r.source_type).sort(),types.split(' ').sort());
  const template=one(db,'sales_playbook_templates'), review=one(db,'sales_private_reviews');
  assert.deepEqual([template.status,template.recall_paused,template.policy_version,template.content_version,template.human_locked],
    ['source_stale',1,2,1,1]);
  assert.ok(template.updated_at>1);
  assert.deepEqual([review.status,review.payload_json,review.invalidated_reason],['invalidated',null,'playbook_changed']);
  assert.equal(verifyPlaybookSources(db,key).ok,false);
  assert.deepEqual(canRestorePlaybookRevision(db,tenantKey,templateId,1),{ok:false,reason:'SOURCE_REVOKED'});
}

test('B07 多户分组、脱敏实体、逐条版本和归属都必须有正证',t=>{
  const db=database(t);
  manual(db);
  save(db);
  const result=verifyPlaybookSources(db,key);
  assert.deepEqual(new Set(result.revisions.map(r=>r.sourceType)),new Set(PLAYBOOK_SOURCE_TYPES));
  assert.equal(result.groupCount,3);
  for (const name of ['甲客户','甲备注','乙昵称','甲销售','乙销售','确认人','管理员','发言人','P-a','P-b','external',
    'tenant','first','second','deal','manual','md-file']) assert.ok(result.names.has(name),name);
  const versions=Object.fromEntries(result.revisions.map(r=>[r.sourceType,r.sourceVersion]));
  assert.equal(versions.markdown,'hash:2');
  assert.equal(versions.recording,'2:1');
  assert.match(versions.paste_note,/^[a-f0-9]{64}$/);
  assert.equal(canRestorePlaybookRevision(db,tenantKey,templateId,1).ok,true);
  assert.equal(canRestorePlaybookRevision(db,tenantKey,templateId,2).ok,false);
  for (const items of [[],[source('missing','id')],[source('deal','deal')],[source('customer','first','second')],
    [source('paste_note','missing')],[{...candidates[1],corpId:'other'}],[{...candidates[8],grantRevision:2}],
    [{...candidates[8],documentRevision:4}],[{...candidates[0],tenantKey:'other'}]]) assert.equal(resolve(db,items).ok,false);
  for (const item of result.revisions) {
    const proof=resolve(db,[{...item,sourceVersion:item.sourceVersion+'x'}]);
    assert.equal(proof.ok,false);
    assert.equal(proof.failedRef,item.sourceRef);
  }
  db.exec("UPDATE sales_playbook_template_sources SET source_status='pending_check' WHERE source_type='customer'");
  assert.equal(verifyPlaybookSources(db,key).ok,false);
  db.exec("UPDATE people SET feishu_tenant='other' WHERE id='P-a'");
  assert.equal(resolve(db,[candidates[0]]).ok,false);
  assert.equal(resolve(db,[candidates[8]]).ok,false);
});

const mutations = [
  ["INSERT OR REPLACE INTO documents VALUES('customer-deals','deal','{}',2,'x')",'deal'],
  ["INSERT OR REPLACE INTO transcript_materials VALUES('tenant','corp','first','md-file','new','text','x','x','P-a')",'markdown'],
  ["UPDATE transcript_materials SET hash='new'",'markdown'],
  ["UPDATE transcript_materials SET corp='wrong'",'markdown'],
  ["INSERT INTO speaker_reviews VALUES('tenant','corp','first','md-file',3,'P-a','x','{}')",'markdown speaker_review'],
  ["INSERT INTO speaker_reviews VALUES('tenant','corp','first','audio',2,'P-a','x','{}')",'recording'],
  ["UPDATE speaker_reviews SET body='{\"revokedAt\":1}' WHERE id='md-file' AND version=2",'markdown speaker_review'],
  ["UPDATE speaker_reviews SET body='damaged' WHERE id='audio'",'recording'],
  ["UPDATE phone_recordings SET body=json_set(body,'$.transcriptVersion',3)",'recording'],
  ["UPDATE phone_recordings SET body=json_set(body,'$.revokedAt',1)",'recording'],
  ["UPDATE confirmed_screenshot_batches SET revoked_at=12",'screenshot_batch'],
  ["UPDATE confirmed_screenshot_batches SET committed_at=13",'screenshot_batch'],
  ["UPDATE evidence_messages SET version=2",'evidence_message'],
  ["UPDATE evidence_messages SET revoked_at='x'",'evidence_message'],
  ["UPDATE documents SET version=3 WHERE key='deal'",'deal'],
  ["UPDATE documents SET body=json_set(body,'$.status','revoked') WHERE key='deal'",'deal'],
  ["UPDATE customers SET body=json_set(body,'$.deletedAt',1) WHERE id='second'",'deal customer'],
  ["UPDATE customers SET body=json_set(body,'$.tenantKey','other') WHERE id='second'",'deal customer'],
  ["UPDATE customers SET body=json_set(body,'$.events[0].revokedAt',1) WHERE id='first'",'paste_note'],
  ["UPDATE customers SET body=json_set(body,'$.events[0].text','changed') WHERE id='first'",'paste_note'],
  ["UPDATE customers SET body=json_remove(body,'$.events') WHERE id='first'",'paste_note'],
  ["UPDATE customers SET body=json_insert(body,'$.events[#]',json_extract(body,'$.events[0]')) WHERE id='first'",'paste_note'],
  ["UPDATE sales_playbook_source_cursors SET grant_owner_id='P-b'",'manual_archive_doc'],
  ["UPDATE sales_playbook_source_cursors SET grant_revision=2",'manual_archive_doc'],
  ["UPDATE sales_playbook_source_cursors SET grant_actor_id=NULL",'manual_archive_doc'],
  ["UPDATE sales_playbook_source_cursors SET node_token='changed'",'manual_archive_doc'],
  ["UPDATE sales_playbook_source_cursors SET last_seen_revision=4",'manual_archive_doc'],
  ['DELETE FROM transcript_materials','markdown'],
  ["DELETE FROM speaker_reviews WHERE id='md-file'",'markdown speaker_review'],
  ['DELETE FROM phone_recordings','recording'],
  ['DELETE FROM confirmed_screenshot_batches','screenshot_batch'],
  ['DELETE FROM evidence_messages','evidence_message'],
  ["DELETE FROM documents WHERE key='deal'",'deal'],
  ["DELETE FROM customers WHERE id='first'",'screenshot_batch evidence_message markdown recording speaker_review paste_note'],
  ['DELETE FROM sales_playbook_source_cursors','manual_archive_doc'],
];
for (const early of [false,true]) test('B07/B23/B24/B25 同事务失效和回滚，先建'+(early?'模板':'原件'),t=>{
  const db=database(t,early);
  manual(db);
  save(db);
  for (const [sql,types] of mutations) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      stale(db,types);
    } catch (error) { error.message=sql+' '+error.message; throw error; }
    db.exec('ROLLBACK');
    assert.equal(one(db,'sales_private_reviews').status,'ready');
    assert.equal(verifyPlaybookSources(db,key).validCount,9);
  }
  db.exec('BEGIN IMMEDIATE');
  assert.equal(revokeManualArchiveCursor(db,grant),true);
  stale(db,'manual_archive_doc');
  db.exec('COMMIT');
  stale(db,'manual_archive_doc');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('B25 拒绝最新版损坏、撤销、跨户跨企业串号，不回退旧版',t=>{
  const db=database(t);
  const markdown=candidates[3], review=candidates[4], recording=candidates[2];
  for (const body of ['bad','null','[]','{"revokedAt":1}']) {
    db.prepare('UPDATE speaker_reviews SET body=?').run(body);
    for (const item of [markdown,review,recording]) assert.equal(resolve(db,[item]).ok,false);
  }
  db.exec(`UPDATE speaker_reviews SET body='{}';
    INSERT INTO speaker_reviews VALUES('other','corp','first','md-file',3,'P-a','x','bad')`);
  assert.equal(resolve(db,[markdown,review]).ok,true);
  db.exec("INSERT INTO speaker_reviews VALUES('tenant','other','second','md-file',1,'P-b','x','{}')");
  assert.equal(resolve(db,[review]).ok,false);
  assert.equal(resolve(db,[markdown]).ok,false);
  db.exec("DELETE FROM speaker_reviews WHERE id='audio'");
  assert.equal(resolve(db,[recording]).revisions[0].sourceVersion,'2:0');
  for (const field of ['tenant','id','customerId','corpId']) {
    db.exec('SAVEPOINT bad');
    db.exec(`UPDATE phone_recordings SET body=json_set(body,'$.${field}','wrong')`);
    assert.equal(resolve(db,[recording]).ok,false);
    db.exec('ROLLBACK TO bad; RELEASE bad');
  }
});

test('B24 核心客户表和成交表后建也能接线，重复安装不重复扣版本',t=>{
  const prior=database(t);
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF');
  db.exec(prior.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='sales_private_reviews'").get().sql);
  assert.equal(ensurePlaybookSchema(db),true);
  ensureSchema(db);
  installPlaybookSourceTriggers(db,'core');
  for (const table of ['people','customers','documents']) {
    for (const row of prior.prepare('SELECT * FROM '+table).all()) {
      const values=Object.values(row);
      db.prepare('INSERT INTO '+table+' VALUES('+values.map(()=>'?').join(',')+')').run(...values);
    }
  }
  save(db,[candidates[6],candidates[7]]);
  db.exec('BEGIN IMMEDIATE; DELETE FROM documents; DELETE FROM customers; COMMIT');
  stale(db,'deal customer');
});

test('B23 八表分别提交后，已锁模板和关联私评均不可再用',t=>{
  for (const [sql,types] of mutations.filter(([sql])=>sql.startsWith('DELETE'))) {
    const db=database(t);
    manual(db);
    save(db);
    db.exec('BEGIN IMMEDIATE; '+sql+'; COMMIT');
    stale(db,types);
  }
});

test('B22 历史失源不影响当前版本，空快照拒绝恢复，显式失效写不可变修订',t=>{
  const db=database(t);
  manual(db);
  save(db,[candidates[8]]);
  db.exec(`INSERT INTO sales_playbook_content_versions VALUES('tenant','PB-1234',2,'new',2);
    UPDATE sales_playbook_templates SET content_version=2;`);
  assert.equal(verifyPlaybookSources(db,key).ok,false);
  assert.equal(canRestorePlaybookRevision(db,tenantKey,templateId,2).ok,false);
  db.exec(`INSERT INTO sales_playbook_template_sources(tenant_key,template_id,content_version,source_group_id,
    source_type,source_ref,source_version,created_at) VALUES('tenant','PB-1234',2,'customer:first','recording','audio','2:1',2)`);
  revokeManualArchiveCursor(db,grant);
  assert.equal(canRestorePlaybookRevision(db,tenantKey,templateId,1).ok,false);
  assert.equal(verifyPlaybookSources(db,key).validCount,1);
  assert.equal(one(db,'sales_playbook_templates').policy_version,1);
  assert.equal(grantManualArchiveCursor(db,{...grant,grantRevision:2}),true);
  assert.equal(canRestorePlaybookRevision(db,tenantKey,templateId,1).ok,false);
  assert.throws(()=>markPlaybookSourceStale(db,tenantKey,templateId,{reason:null}));
  assert.equal(one(db,'sales_playbook_templates').policy_version,1);
  assert.equal(markPlaybookSourceStale(db,tenantKey,templateId,{now:42}),true);
  const revision=one(db,'sales_playbook_revisions');
  assert.deepEqual([revision.change_source,revision.content_version,revision.policy_version,revision.created_at],
    ['source_revoked',2,2,42]);
  assert.equal(JSON.parse(revision.snapshot_json).status,'source_stale');
  assert.throws(()=>db.exec('DELETE FROM sales_playbook_revisions'),/immutable/);
});

test('B05 绑定正向核验，ACL 旧证缺失或换租户/负责人时停扫',t=>{
  const db=database(t);
  for (const field of ['directoryVerified','documentVerified','extractionPermissionVerified','sourceVerified']) {
    assert.deepEqual(authorizeBoundArchive({db,...authorize,[field]:1}),
      {authorized:false,status:'pending_review',reason:'ACL_PROOF_MISSING'});
  }
  for (const bad of [{tenantKey:'other'},{ownerTenantFor:()=>null},{activeOwnerCheck:()=>false},
    {binding:{...binding,recovered:true}},
    {binding:{...binding,acl:{status:'acl-review-needed'}}},{binding:{...binding,owner:'P-b'}},
    {binding:{...binding,space:'other'}},{target:{...target,rootNode:''}},{env:{}},
    {env:{...env,DSH_SALES_ARCHIVE_ACTIVE_SCOPE:'tenant|work|other|2026-01-01T00:00:00Z'}}])
    assert.equal(authorizeBoundArchive({db,...authorize,...bad}).authorized,false);
  assert.equal(one(db,'sales_playbook_source_cursors'),undefined);
  assert.equal(authorizeBoundArchive({db,...authorize}).authorized,true);
  assert.equal(scanAuthorizedArchives({db,...scan}).length,1);
  assert.deepEqual(scanAuthorizedArchives({db,...scan,state:{...state,paused:true}}),[]);
  assert.deepEqual(scanAuthorizedArchives({db,...scan,env:{...env,DSH_SALES_ARCHIVE_ACTIVE_SCOPE:
    'tenant|work|current-root|2026-02-01T00:00:00Z'}}),[]);
  authorizeBoundArchive({db,...authorize,documentVerified:false});
  assert.deepEqual(scanAuthorizedArchives({db,...scan}),[]);
  authorizeBoundArchive({db,...authorize});
  db.exec("UPDATE people SET roster_dismissed=1 WHERE id='P-a'");
  assert.deepEqual(scanAuthorizedArchives({db,...scan}),[]);
  assert.equal(authorizeBoundArchive({db,...authorize}).authorized,false);
});

test('B05/B22 手工显式授权、开关、在职和目录复验，按优先级增量调度',t=>{
  const db=database(t);
  const find = options=>discoverManualArchiveCursors({db,...discover,...options});
  const list = options=>scanAuthorizedArchives({db,...scan,...options}).map(row=>row.document_id);
  for (const bad of [{env:{}},{governanceConfirmed:false},{activeOwners:[]},{allowedOwnerDirs:{}},
    {boundDocumentIds:['manual']},{state:{...state,sandbox:true}}]) assert.deepEqual(find(bad),[]);
  for (const bad of [{node_type:'shortcut'},{obj_type:'sheet'},{parent_node_token:'other'},{rootNode:'other'},
    {space_id:'other'}]) assert.deepEqual(find({nodes:[{...node,...bad}]}),[]);
  assert.equal(cursor(db),undefined);
  assert.deepEqual(find(),['manual']);
  assert.equal(cursor(db).auth_status,'pending_grant');
  assert.deepEqual(list(),[]);
  for (const bad of [{actorAuthorized:1},{ownerActive:false},{directoryVerified:false},{grantRevision:0},
    {grantOwnerId:'P-b'},{actorId:''}]) assert.equal(grantManualArchiveCursor(db,{...grant,...bad}),false);
  assert.equal(grantManualArchiveCursor(db,grant),true);
  assert.equal(grantManualArchiveCursor(db,grant),false);
  assert.deepEqual(find(),[]);
  assert.deepEqual(list(),['manual']);
  assert.deepEqual(list({env:{...env,DSH_SALES_PLAYBOOK_ALLOW_MANUAL_REVIEWS:'0'}}),[]);
  authorizeBoundArchive({db,...authorize});
  assert.deepEqual(list(),['manual','bound']);
  assert.deepEqual(list({limit:1}),['manual']);
  db.exec("UPDATE sales_playbook_source_cursors SET cooldown_until=101 WHERE document_id='manual'");
  assert.deepEqual(list(),['bound']);
  db.exec("UPDATE sales_playbook_source_cursors SET status='distilled',last_distilled_revision=7 WHERE document_id='bound'");
  assert.deepEqual(list({now:101}),['manual']);
  authorizeBoundArchive({db,...authorize,binding:{...binding,documentRevision:8}});
  assert.deepEqual(list(),['bound']);
  save(db,[candidates[8]]);
  db.exec("SAVEPOINT removed; UPDATE people SET sales_removed=1 WHERE id='P-a'");
  assert.deepEqual(list({now:101}),[]);
  assert.equal(verifyPlaybookSources(db,key).ok,false);
  assert.equal(one(db,'sales_private_reviews').invalidated_reason,'person_revoked');
  db.exec('ROLLBACK TO removed; RELEASE removed');
  find({activeOwners:['P-b'],allowedOwnerDirs:{'P-b':'folder'}});
  stale(db,'manual_archive_doc');
  assert.equal(cursor(db).auth_status,'pending_grant');
  assert.equal(grantManualArchiveCursor(db,{...grant,grantRevision:2}),false);
  assert.equal(grantManualArchiveCursor(db,{...grant,grantRevision:2,grantOwnerId:'P-b'}),true);
  revokeManualArchiveCursor(db,grant);
  assert.deepEqual(find(),[]);
  assert.equal(cursor(db).auth_status,'revoked');
  assert.deepEqual(list({now:101}),['bound']);
});

test('B23 其他租户同号、非成交命名空间、无关客户编辑不误伤',t=>{
  const db=database(t);
  manual(db);
  save(db);
  db.exec(`INSERT INTO speaker_reviews VALUES('other','corp','first','audio',4,'P-a','x','{}');
    INSERT INTO documents VALUES('other','deal','{}',1,'x');
    DELETE FROM documents WHERE namespace='other';
    UPDATE customers SET body=json_set(body,'$.remark','changed') WHERE id='first';
    UPDATE customers SET body=json_set(body,'$.events',json('[]')) WHERE id='second';`);
  assert.equal(verifyPlaybookSources(db,key).validCount,9);
  assert.equal(one(db,'sales_playbook_templates').policy_version,1);
  assert.equal(one(db,'sales_private_reviews').status,'ready');
});

const audio = {...candidates[2],customerId:'first',corpId:'corp',sourceVersion:'2:1'};
const note = (blockId,text,extra={})=>({blockId,text,sourceVerified:true,sources:[audio],...extra});
const doc = (id,blocks)=>({revision:7,blocks:[{block_id:id,block_type:1,
  children:blocks.filter(b=>!b.parent_id).map(b=>b.block_id)},...blocks.map(b=>({parent_id:id,block_type:2,...b}))]});
const line = (block_id,text)=>({block_id,text});

test('B06 AI 与复盘、撤销和附件子树不可提炼，根重复引用与孤块拒读',async ()=>{
  const labels=['AI 建议（未执行）','本次复盘','做得好','可改进','下次建议（未执行）','已失效','复盘依据'];
  const blocked=['table','table_cell','image','file','bitable','sheet','synced_block','mindnote','iframe',31,32];
  const blocks=[line('ok','正常文本'),...labels.map((v,i)=>line('label'+i,v))];
  const originals=blocks.map(b=>note(b.block_id,b.text));
  for (const [i,kind] of blocked.entries()) {
    const parent='parent'+i,key='child'+i;
    blocks.push({block_id:parent,block_type:kind,children:[key]},{...line(key,'嵌套'),parent_id:parent});
    originals.push(note(key,'嵌套'));
  }
  for (const [i,extra] of [{kind:'internal_review'},{type:'ai_suggestion'},{version:'withdrawn'},{complete:false},
    {revokedAt:1}].entries()) {
    blocks.push(line('skip'+i,'正文'));
    originals.push(note('skip'+i,'正文',extra));
  }
  const input={binding,verifiedDoc:doc('bound',blocks),workbenchUnits:originals};
  const output=await extractVerifiedArchiveUnits(input);
  assert.deepEqual(output.units.map(u=>u.blockId),['ok']);
  assert.equal(output.skippedUnits.length,originals.length-1);
  assert.equal(output.pendingReviewUnits.length,0);
  for (const children of [['ok','ok'],['missing'],[]]) {
    const broken=doc('bound',[line('ok','正常文本')]);
    broken.blocks[0].children=children;
    assert.equal((await extractVerifiedArchiveUnits({...input,verifiedDoc:broken})).units.length,0);
  }
});

test('B45 同 ID 改写需要绑定新正文、版本、独立来源与编辑者授权',async t=>{
  const db=database(t);
  const input={binding,verifiedDoc:doc('bound',[line('same','远端改写')]),workbenchUnits:[note('same','原纪要')]};
  const drift=await extractVerifiedArchiveUnits(input);
  assert.deepEqual(drift.units,[]);
  assert.equal(drift.pendingReviewUnits[0].reason,'REMOTE_DRIFT_UNVERIFIED');
  const correction={blockId:'same',version:1,text:'远端改写',editorId:'P-a',editorVerified:true,
    authorized:true,authorizationBasis:'verified-edit',sources:resolve(db,[candidates[5]]).revisions};
  for (const extra of [{sources:[audio]},{editorVerified:false},{version:0},{authorizationBasis:''},{text:'不同的修正'}]) {
    const bad=await extractVerifiedArchiveUnits({...input,manualCorrections:[{...correction,...extra}]});
    assert.deepEqual(bad.units,[]);
  }
  const good=await extractVerifiedArchiveUnits({...input,manualCorrections:[correction]});
  assert.equal(good.units[0].kind,'manual_correction');
  assert.deepEqual(good.sources.map(s=>s.sourceType),['paste_note']);
  assert.equal(good.units[0].sources[0].documentRevision,7);
  save(db,good.sources);
  db.exec("UPDATE customers SET body=json_remove(body,'$.events') WHERE id='first'");
  stale(db,'paste_note');
});

test('B45 续篇必须匹配 ledger、文档身份、逐块回执并剪除附件',async ()=>{
  const entry={nodeToken:'part',documentId:'next'};
  const ledger={pages:[entry],units:{memo:{version:'v',revision:1}}};
  const page={...entry,parentNodeToken:'main',space:'work',receipts:[{id:'memo',complete:true,verifiedAt:'x',
    version:'v',revision:1,batches:[{documentId:'next',verifiedRevision:7,blockIds:['accepted','nested']}]}]};
  const tree=doc('next',[line('accepted','续篇'),{block_id:'table',block_type:'table',children:['nested']},
    {...line('nested','嵌套'),parent_id:'table'}]);
  const reads=[];
  const input={binding:{...binding,ledger},verifiedDoc:doc('bound',[]),docVerifier:async id=>{reads.push(id);return tree;},
    workbenchUnits:[note('accepted','续篇',{documentId:'next'}),note('nested','嵌套',{documentId:'next'})]};
  for (const extra of [{nodeToken:null},{space:'other'},{parentNodeToken:'wrong'},{receipts:[]},
    {receipts:[{...page.receipts[0],complete:false}]}]) {
    const bad=await extractVerifiedArchiveUnits({...input,continuationPages:[{...page,...extra}]});
    assert.deepEqual(bad.units,[]);
    assert.equal(bad.pendingReviewUnits.length,1);
  }
  assert.deepEqual(reads,[]);
  const good=await extractVerifiedArchiveUnits({...input,continuationPages:[page]});
  assert.deepEqual(reads,['next']);
  assert.deepEqual(good.units.map(u=>u.text),['续篇']);
  assert.equal(good.skippedUnits.length,1);
});

test('B22/B45 手工授权只覆盖当页当版，改版后重新授权，转绑定时撤回',async t=>{
  const db=database(t);
  manual(db);
  const sources=resolve(db,[candidates[8]]).revisions;
  const input={binding:{documentId:'manual'},workbenchUnits:[note('u','复核记录',{sources})]};
  const verifiedDoc={revision:3,treeVerified:true,rootChildren:['u'],
    blocks:[{id:'u',parent:'manual',type:2,text:'复核记录'}]};
  const good=await extractVerifiedArchiveUnits({...input,verifiedDoc});
  assert.equal(good.units.length,1);
  const drift=await extractVerifiedArchiveUnits({...input,verifiedDoc:{...verifiedDoc,revision:4}});
  assert.deepEqual(drift.units,[]);
  save(db,good.sources);
  discoverManualArchiveCursors({db,...discover,nodes:[{...node,revision:4}]});
  stale(db,'manual_archive_doc');
  assert.equal(cursor(db).auth_status,'pending_grant');
  assert.equal(grantManualArchiveCursor(db,{...grant,grantRevision:2}),true);
  discoverManualArchiveCursors({db,...discover,boundDocumentIds:['manual'],nodes:[]});
  assert.equal(cursor(db).auth_status,'revoked');
});

test('B06 账本未完成或已撤销、来源未核验、区块版本冲突不产生可用语料',async ()=>{
  const input={binding,verifiedDoc:doc('bound',[line('a','正文'),line('b','其他')]),
    workbenchUnits:[note('a','正文',{id:'memo',version:'current'})]};
  for (const ledger of [{memo:{id:'memo'}},{units:{memo:{version:null}}},{units:{memo:{version:'withdrawn'}}},
    {units:{memo:{version:'older'}}}]) {
    assert.deepEqual((await extractVerifiedArchiveUnits({...input,binding:{...binding,ledger}})).units,[]);
  }
  const unverified=await extractVerifiedArchiveUnits({...input,workbenchUnits:[note('a','正文',{sourceVerified:false})]});
  assert.deepEqual(unverified.units,[]);
  const other=note('b','其他',{sources:[{...audio,sourceVersion:'2:2'}]});
  const conflict=await extractVerifiedArchiveUnits({...input,workbenchUnits:[...input.workbenchUnits,other]});
  assert.equal(conflict.ok,false);
  assert.deepEqual(conflict.sources,[]);
});
