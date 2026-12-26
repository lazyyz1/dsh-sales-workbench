import test from 'node:test';
import assert from 'node:assert/strict';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { connect, ensureSchema } from '../sales-inbox/store/schema.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { recallApprovedTactics, verifyCaseSources } from '../sales-inbox/modules/tactics/index.mjs';
import { isOfficialPricingSource, splitAiContext } from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';
import { customerAmounts, verifyPrices } from '../sales-inbox/modules/sidebar/coach-prices.mjs';

const path = '/sales/m-api/tactics/cases', tenantKey='synthetic-sales', corp='wwSynthetic';
const enabled = {DSH_SALES_TACTIC_LIBRARY:'1',DSH_SALES_PRICING_SOURCE_GUARD:'1'};
const atom = {tacticText:'先问清实际使用场景',forbiddenUse:'不要替对方作决定'};
const sample = {redactedSummary:'先核对需求，再约定下一步',scenarioTags:['沟通'],atoms:[atom]};
async function fixture(t) {
  const f = await createSalesFixture(t,{privateReview:{env:enabled}});
  const cookie = f.cookies.admin, {token} = await f.issue(cookie);
  const request = async (suffix='',body,who={cookie,token})=>{
    const res=await f.send(path+suffix,who.cookie,body,{token:who.token});
    assert.equal(res.headers.get('cache-control'),'private, no-store',String(res.status));
    return res;
  };
  const expect = async (status,suffix,body,who)=>{
    const res=await request(suffix,body,who);
    const raw=await res.text();
    assert.equal(res.status,status,raw);
    return JSON.parse(raw);
  };
  const save = (patch={},status=200)=>expect(status,'',{sourceCustomerRef:f.ids.mine,...sample,...patch});
  const approve = ({caseId,version},status=200)=>expect(status,'/'+caseId+'/approve',{expectedVersion:version});
  const write = fn=>f.storage.transaction(()=>f.storage.read(fn));
  const recall = (options={})=>write(db=>recallApprovedTactics(db,{sourceEnv:f.sourceEnv,tenantKey,...options}));
  const state = id=>f.storage.read(db=>db.prepare('SELECT c.status,c.stale_reason,c.version,a.status atom,a.version av '+
    'FROM sales_case_cards c JOIN sales_tactic_atoms a USING(tenant_key,case_id) WHERE c.case_id=?').get(id));
  const audit = id=>f.storage.read(db=>db.prepare('SELECT * FROM sales_case_audit WHERE case_id=? ORDER BY version').all(id));
  t.after(()=>assert.deepEqual([f.stats.external,f.stats.model,f.stats.harness],[0,0,0]));
  return {...f,request,expect,save,approve,write,recall,state,audit,token};
}

test('双开关在鉴权与查库前生效，名单整表校验、普通销售、跨租户和失效会话拒绝',async t=>{
  const f=await fixture(t), env=f.sourceEnv;
  const draft=await f.save();
  const paths=[['',undefined],['',sample],['/'+draft.caseId+'/approve',{expectedVersion:1}],['/'+draft.caseId+'/revoke',{expectedVersion:1}]];
  for (const [guard,library] of [[undefined,undefined],[undefined,'1'],[true,'1'],['0','1'],['1',1],['1','0']]) {
    Object.assign(env,{DSH_SALES_PRICING_SOURCE_GUARD:guard,DSH_SALES_TACTIC_LIBRARY:library});
    for (const args of paths) await f.expect(404,...args);
    assert.deepEqual(recallApprovedTactics(null,{tenantKey,sourceEnv:env}),[]);
  }
  Object.assign(env,enabled);
  assert.deepEqual(recallApprovedTactics(null,{sourceEnv:env}),[]);
  for (const list of ['',f.people.seller,f.people.admin+',',f.people.admin+',illegal']) {
    env.DSH_SALES_TACTIC_REVIEWERS=list;
    for (const args of paths) await f.expect(403,...args);
  }
  env.DSH_SALES_TACTIC_REVIEWERS=f.people.admin+','+f.people.seller;
  const seller={cookie:f.cookies.seller,token:(await f.issue()).token};
  for (const args of paths) await f.expect(403,...args,seller);
  await f.save({sourceCustomerRef:f.ids.foreign},403);
  await f.expect(400,'?tenantKey=foreign');
  f.write(db=>db.prepare("INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at) "+
    "VALUES('foreign','hidden','secret','P-X','draft',1,1)").run());
  assert.deepEqual((await f.expect(200,'')).items.map(i=>i.caseId),[draft.caseId]);
  await f.approve({caseId:'hidden',version:1},403);
  await f.approve(draft);
  assert.deepEqual(f.recall({tenantKey:'foreign'}),[]);
  assert.equal(f.recall().length,1);
  const sessions=createMobileSessions({storage:f.storage,accounts:f.accounts,now:f.now});
  sessions.revoke(f.token);
  for (const args of paths) assert.ok([401,403].includes((await f.request(...args)).status));
});

test('旧说话人审核表保持八列位置插入，重复初始化、外键、作用域、级联与审计防篡改',async t=>{
  const db=connect(':memory:');
  try {
    db.exec("CREATE TABLE speaker_reviews(tenant,corp,customer,id,version,actor,at,body); "+
      "INSERT INTO speaker_reviews VALUES('t','w','c','s',1,'employee','now','{}')");
    ensureSchema(db);
    ensureSchema(db);
    db.exec("INSERT INTO speaker_reviews VALUES('t','w','c','s',2,'employee','now','{}')");
    assert.deepEqual(db.prepare('PRAGMA table_info(speaker_reviews)').all().map(r=>r.name),
      ['tenant','corp','customer','id','version','actor','at','body']);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
  } finally { db.close(); }
  const f=await fixture(t), {caseId}=await f.save();
  f.write(db=>{
    assert.equal(db.prepare('pragma foreign_keys').get().foreign_keys,1);
    assert.throws(()=>db.exec("UPDATE sales_tactic_atoms SET usage_scope='official'"),/CHECK/);
    for (const table of ['sales_case_sources','sales_tactic_atoms']) {
      assert.throws(()=>db.exec("UPDATE "+table+" SET tenant_key='other'"),/FOREIGN KEY/);
      assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,1);
    }
    for (const sql of ["UPDATE sales_case_audit SET reason='x'","DELETE FROM sales_case_audit",
      'INSERT OR REPLACE INTO sales_case_audit SELECT * FROM sales_case_audit',
      "INSERT INTO sales_case_audit VALUES('other','fake',1,'create','P-X','',1)"])
      assert.throws(()=>db.exec(sql),/case audit/);
    db.prepare('DELETE FROM sales_case_cards WHERE case_id=?').run(caseId);
    for (const table of ['sales_case_sources','sales_tactic_atoms'])
      assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
  });
  assert.equal(f.audit(caseId).length,1);
});

test('替换整案退回草稿，版本冲突不改变数据，人工撤销禁止重审并保留操作人及原因',async t=>{
  const f=await fixture(t);
  await f.save({atoms:Array(11).fill(atom)},400);
  await f.save({status:'approved'},400);
  const draft=await f.save(), approved=await f.approve(draft);
  assert.equal(approved.version,2);
  await f.approve(draft,409);
  await f.save({caseId:draft.caseId,expectedVersion:1},409);
  const edit=await f.save({caseId:draft.caseId,expectedVersion:2,atoms:[atom,atom]});
  assert.equal(edit.status,'draft');
  assert.deepEqual(f.recall(),[]);
  const next=await f.approve(edit);
  assert.equal(f.recall().length,2);
  const url='/'+next.caseId+'/revoke';
  await f.expect(409,url,{expectedVersion:2});
  const revoked=await f.expect(200,url,{expectedVersion:next.version,reason:'不再适用'});
  await f.approve(revoked,409);
  assert.equal(f.state(next.caseId).atom,'revoked');
  assert.deepEqual(f.recall(),[]);
  const audit=f.audit(next.caseId);
  assert.deepEqual(audit.map(r=>r.action),['create','approve','update','approve','revoke']);
  assert.ok(audit.every((r,i)=>r.actor_id===f.people.admin && r.version===i+1));
  assert.equal(audit.at(-1).reason,'不再适用');
});

test('所有文本及标签拦截联系人、源姓名、特批承诺、P0 和历史报价，审批和召回重新检查',async t=>{
  const f=await fixture(t);
  f.storage.updateCustomer(f.ids.mine,lead=>({...lead,wecom:{...lead.wecom,name:'小林昵称',remark:'林顾问'}}));
  for (const value of ['13812345678','１ ３８-１２３４-５６７８','1.38.1234.5678','wxid_qwerty',
    'https://example.org','员工编号：abc','订单号:123','客户名：甲','林校长','林顾问','小林昵称','沈岚','特批',
    '免费赠听','承诺赠课','保效果','保证效果','私人收款码','2980元','报价２９８０元','二千九百八十元']) {
    await f.save({redactedSummary:value},400);
    await f.save({atoms:[{...atom,tacticText:value}]},400);
  }
  for (const key of ['productId','actorTier','objectionTag','scenarioTag','forbiddenUse'])
    await f.save({atoms:[{...atom,[key]:'林校长'}]},400);
  await f.save({scenarioTags:['2980元']},400);
  assert.deepEqual((await f.expect(200,'')).items,[]);
  const draft=await f.save();
  const set = text=>f.write(db=>db.prepare('UPDATE sales_tactic_atoms SET tactic_text=?').run(text));
  set('林校长');
  await f.approve(draft,400);
  set(atom.tacticText);
  await f.approve(draft);
  for (const text of ['2980元','特批','沈岚','wxid_abcd','保效果']) {
    set(text);
    assert.deepEqual(f.recall(),[]);
  }
  set(atom.tacticText);
  f.write(db=>db.exec("UPDATE sales_case_cards SET redacted_summary='成交价2980元'"));
  assert.deepEqual(f.recall(),[]);
});

function originals(f) {
  const id=f.ids.mine, owner=f.people.seller;
  f.storage.updateCustomer(id,lead=>({...lead,events:[{id:'note',type:'follow',source:'paste',text:'合成原文'}]}));
  const deals=createCustomerDeals({storage:f.storage,now:f.now,dateFor:()=> '2026-12-27'});
  const deal=deals.add('经办人',f.storage.getCustomer(id).body,{date:'2026-12-26',amount:2980});
  f.write(db=>{
    db.prepare("INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at) "+
      "VALUES('batch',?,?,?,'[]',1)").run(tenantKey,corp,id);
    db.prepare("INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at) "+
      "VALUES('message',?,?,?,'incoming','合成原文','screenshot_vlm','now','now')").run(tenantKey,corp,id);
    db.prepare("INSERT INTO phone_recordings VALUES('record',?,?,'hash','now',?)")
      .run(id,tenantKey,JSON.stringify({id:'record',customerId:id,transcriptVersion:1,state:'ready'}));
    db.prepare("INSERT INTO speaker_reviews VALUES(?,?,?,'record',1,?,'now','{}')")
      .run(tenantKey,corp,id,owner);
  });
  return {deal,deals,id};
}

test('真实成交撤销、截图、证据、录音、说话人、粘贴、客户删除即时联动，含关停期间及草稿',async t=>{
  const f=await fixture(t), {deal,deals,id}=originals(f);
  await f.save({sourceCustomerRef:null,sourceDealRef:deal.id,redactedSummary:'经办人'},400);
  const changes=[
    ['deal',deal.id,()=>deals.revoke('管理员',deal.id,'重复录入')],
    ['screenshot_batch','batch',()=>f.write(db=>db.exec('UPDATE confirmed_screenshot_batches SET revoked_at=1'))],
    ['evidence_message','message',()=>f.write(db=>db.exec("UPDATE evidence_messages SET revoked_at='now'"))],
    ['recording','record',()=>f.write(db=>db.exec("UPDATE phone_recordings SET body=json_set(body,'$.revokedAt',1)"))],
    ['speaker_review','record',()=>f.write(db=>db.exec(
      'INSERT INTO speaker_reviews SELECT tenant,corp,customer,id,version+1,actor,at,body FROM speaker_reviews'))],
    ['speaker_review','record',()=>f.write(db=>db.exec(
      "UPDATE speaker_reviews SET body=json_set(body,'$.revokedAt',1) WHERE version=2"))],
    ['paste_note','note',()=>f.storage.updateCustomer(id,lead=>({...lead,events:[{...lead.events[0],revoked:true}]}))],
    ['customer',id,()=>f.write(db=>db.prepare('DELETE FROM customers WHERE id=?').run(id))],
  ];
  for (const [sourceType,sourceId,revoke] of changes) {
    const patch=sourceType==='deal'?{sourceCustomerRef:null,sourceDealRef:sourceId}:{sources:[{sourceType,sourceId}]};
    const approved=await f.approve(await f.save(patch)), draft=await f.save(patch);
    assert.equal(f.recall().length,1);
    f.sourceEnv.DSH_SALES_TACTIC_LIBRARY='0';
    revoke();
    for (const row of [draft,approved]) {
      const state=f.state(row.caseId);
      assert.deepEqual([state.status,state.atom,state.stale_reason,state.version,state.av],
        ['stale','stale','source_revoked',row.version+1,row.version+1],sourceType);
      assert.equal(f.audit(row.caseId).at(-1).action,'stale');
    }
    f.sourceEnv.DSH_SALES_TACTIC_LIBRARY='1';
    assert.deepEqual(f.recall(),[]);
    await f.approve({...draft,version:2},409);
  }
});

test('说话人核对只认最新有效版本，触发器缺失时仍拒绝旧版、撤销和损坏的正文',async t=>{
  const f=await fixture(t);
  originals(f);
  const patch={sources:[{sourceType:'speaker_review',sourceId:'record',sourceVersion:'1'}]};
  const row=await f.approve(await f.save(patch));
  f.write(db=>db.exec(`DROP TRIGGER tactic_speaker_review_insert;
    DROP TRIGGER tactic_speaker_review_update;
    INSERT INTO speaker_reviews SELECT tenant,corp,customer,id,version+1,actor,at,body FROM speaker_reviews`));
  assert.deepEqual(f.recall({readOnly:true}),[]);
  assert.equal(f.state(row.caseId).status,'approved');
  await f.save(patch,403);
  const latest={sources:[{sourceType:'speaker_review',sourceId:'record'}]};
  const draft=await f.save(latest);
  for (const body of ['{"revokedAt":1}','{']) {
    f.write(db=>db.prepare('UPDATE speaker_reviews SET body=? WHERE version=2').run(body));
    await f.approve(draft,409);
    await f.save(latest,403);
  }
});

test('直接删除各类原件只失效对应案例，改名后重新脱敏，无效项不占召回名额',async t=>{
  const f=await fixture(t), {deal,id}=originals(f);
  const keep=await f.approve(await f.save({sourceCustomerRef:f.ids.mine2}));
  for (const [sourceType,sourceId,sql] of [
    ['deal',deal.id,"DELETE FROM documents WHERE namespace='customer-deals'"],
    ['screenshot_batch','batch','DELETE FROM confirmed_screenshot_batches'],
    ['evidence_message','message','DELETE FROM evidence_messages'],
    ['recording','record','DELETE FROM phone_recordings'],
    ['speaker_review','record','DELETE FROM speaker_reviews'],
  ]) {
    const row=await f.approve(await f.save({sources:[{sourceType,sourceId}]}));
    assert.equal(f.recall().length,2);
    f.write(db=>db.exec(sql));
    assert.equal(f.state(row.caseId).status,'stale',sourceType);
    assert.equal(f.state(row.caseId).atom,'stale',sourceType);
    assert.deepEqual(f.recall().map(a=>a.caseId),[keep.caseId]);
  }
  const patch={atoms:[{tacticText:'先让小孟说明困难',manualRank:0}]};
  const draft=await f.save(patch);
  await f.approve(await f.save(patch));
  assert.equal(f.recall({limit:1})[0].manualRank,0);
  f.storage.updateCustomer(id,lead=>({...lead,wecom:{...lead.wecom,remark:'小孟'}}));
  await f.approve(draft,400);
  assert.equal(f.recall({limit:1})[0].caseId,keep.caseId);
  assert.doesNotMatch(JSON.stringify(await f.expect(200,'')),/小孟/);
});

test('审批上限按租户计算，列表分页，失败不产生审核记录',async t=>{
  const f=await fixture(t), draft=await f.save();
  f.write(db=>{
    const add=db.prepare("INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at) "+
      "VALUES(?,?,'合成','P-Admin','approved',1,1)");
    for (let i=0;i<100;i++) add.run(tenantKey,'full-'+i);
    add.run('outside','foreign');
  });
  const page=await f.expect(200,'');
  assert.equal(page.items.length,20);
  assert.equal(page.nextOffset,20);
  assert.equal((await f.expect(200,'?offset=100')).items.length,1);
  await f.approve(draft,409);
  assert.equal(f.audit(draft.caseId).length,1);
  f.write(db=>db.exec("DELETE FROM sales_case_cards WHERE case_id='full-0'"));
  await f.approve(draft);
  assert.equal(f.recall().length,1);
});

test('触发器缺失仍实查所有来源，审批拒绝，读连接过滤，写事务补记失效',async t=>{
  const f=await fixture(t);
  originals(f);
  const patch={sources:[{sourceType:'recording',sourceId:'record'},{sourceType:'evidence_message',sourceId:'message'}]};
  const approved=await f.approve(await f.save(patch)), draft=await f.save(patch);
  const valid=()=>f.storage.read(db=>verifyCaseSources(db,tenantKey,approved.caseId));
  assert.equal(valid(),true);
  f.write(db=>db.exec("DROP TRIGGER tactic_evidence_message_update; UPDATE evidence_messages SET tenant_key='foreign'"));
  assert.equal(valid(),false);
  await f.approve(draft,409);
  const db=connect(f.storage.filename,true);
  try { assert.deepEqual(recallApprovedTactics(db,{tenantKey,sourceEnv:enabled}),[]); }
  finally { db.close(); }
  assert.equal(f.state(approved.caseId).status,'approved');
  assert.deepEqual(f.recall(),[]);
  assert.equal(f.state(approved.caseId).status,'stale');
});

test('召回跳过失效案例，读快照回滚，写锁不打断外层事务，成功补记才提交',async t=>{
  const f=await fixture(t);
  originals(f);
  const bad=await f.approve(await f.save({sources:[{sourceType:'recording',sourceId:'record'}],atoms:[atom,atom]}));
  const keep=await f.approve(await f.save({atoms:[{...atom,scenarioTag:'沟通'}]}));
  f.write(db=>db.exec("UPDATE phone_recordings SET body=json_set(body,'$.transcriptVersion',2)"));
  const db=connect(f.storage.filename), writer=connect(f.storage.filename);
  try {
    db.exec('PRAGMA busy_timeout=0');
    const exec=t.mock.method(db,'exec');
    const originalPrepare=db.prepare.bind(db);
    const prepare=t.mock.method(db,'prepare');
    const recall=(options={})=>{
      const rows=recallApprovedTactics(db,{tenantKey,sourceEnv:enabled,...options});
      assert.deepEqual(rows.map(r=>[r.caseId,r.tags]),[[keep.caseId,['沟通']]]);
    };
    const transactions=()=>exec.mock.calls.map(c=>c.arguments[0]);
    recall({readOnly:true});
    assert.equal(prepare.mock.calls.some(c=>c.arguments[0].startsWith('UPDATE')),false);
    assert.deepEqual(transactions(),['BEGIN','ROLLBACK']);
    writer.exec('BEGIN IMMEDIATE');
    db.exec('BEGIN');
    recall();
    assert.equal(db.isTransaction,true);
    db.exec('ROLLBACK');
    writer.exec('ROLLBACK');
    prepare.mock.mockImplementation(sql=>{
      if (sql.startsWith('UPDATE')) throw Object.assign(new Error('SQLITE_LOCKED_SHAREDCACHE'),{errcode:262});
      return originalPrepare(sql);
    });
    recall();
    prepare.mock.restore();
    assert.deepEqual(transactions().slice(-2),['BEGIN','ROLLBACK']);
    assert.equal(f.state(bad.caseId).status,'approved');
    recall();
    assert.deepEqual(transactions().slice(-2),['BEGIN','COMMIT']);
    assert.equal(f.state(bad.caseId).status,'stale');
    recall();
    assert.deepEqual(transactions().slice(-2),['BEGIN','ROLLBACK']);
  } finally { writer.close(); db.close(); }
});

test('十条招式精确过滤，先产品再人工排序与稳定编号，DTO 逐键白名单，核价和客户金额隔离',async t=>{
  const f=await fixture(t);
  const atoms=Array.from({length:10},(_,i)=>({...atom,productId:i<4?'课程甲':i===4?'课程乙':'',
    actorTier:i===3?'资深':'all',objectionTag:i===2?'时间':'预算',scenarioTag:i===1?'续费':'初谈',
    manualRank:i<4?50:i===9?2:1}));
  await f.approve(await f.save({atoms}));
  const opts={productId:'课程甲',actorTier:'新人',objectionTags:['预算'],scenarioTags:['初谈'],limit:99};
  const rows=f.recall(opts);
  assert.equal(rows.length,6);
  assert.equal(rows[0].productId,'课程甲');
  assert.deepEqual(rows.map(r=>r.manualRank),[50,1,1,1,1,2]);
  assert.deepEqual(rows.slice(1,5).map(r=>r.tacticId),rows.slice(1,5).map(r=>r.tacticId).sort());
  assert.deepEqual(f.recall(opts),rows);
  assert.equal(f.recall({limit:10}).length,5);
  assert.equal(f.recall({productId:'课程甲',actorTier:'资深',limit:10}).length,9);
  assert.equal(f.recall({productId:'课程甲',limit:10}).length,8);
  assert.deepEqual(f.recall({...opts,objectionTags:['预']}),[]);
  assert.deepEqual(f.recall({...opts,scenarioTags:['初']}),[]);
  assert.deepEqual(f.recall({...opts,limit:0}),[rows[0]]);
  assert.deepEqual(f.recall({...opts,limit:undefined}),rows.slice(0,3));
  for (const atom of rows) {
    assert.deepEqual(Object.keys(atom).sort(),['tacticId','caseId','productId','actorTier','objectionTag','scenarioTag',
      'tacticText','forbiddenUse','manualRank','usage_scope','internalTactic','tags'].sort());
    assert.equal(atom.usage_scope,'internal_tactic');
    assert.equal(atom.internalTactic,true);
    assert.deepEqual(atom.tags,['沟通','初谈','预算']);
    for (const strictAllowlist of [false,true]) {
      assert.equal(isOfficialPricingSource(atom,{tenantKey,strictAllowlist}),false);
      const polluted={...atom,text:'课程甲学费2980元',direction:'incoming',ref:'K1'};
      const check=verifyPrices('课程甲学费2980元',[polluted],undefined,{tenantKey,strictAllowlist});
      assert.match(check.text,/［待核价］/);
      assert.deepEqual(customerAmounts({customer:true,messages:[polluted]}),[]);
    }
  }
  await f.approve(await f.save({atoms}));
  assert.equal(f.recall({...opts,limit:100}).length,10);
  const split=splitAiContext({tenantKey,internalTactics:rows,officialKnowledge:rows,customerEvidence:rows});
  assert.equal(split.internalTactics.length,rows.length);
  assert.deepEqual([...split.officialKnowledge,...split.officialKnowledge.evidence,...split.officialKnowledge.catalog,...split.customerEvidence],[]);
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM coach_knowledge_snapshot').get().n),0);
});
