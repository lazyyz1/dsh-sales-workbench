import { createCoachModel } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { authorizeBoundArchive } from '../sales-inbox/modules/playbook/scanner.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { OVERNIGHT_CARD_PATH } from '../sales-inbox/modules/shared/contracts.mjs';
import { createChatRoute, createCoachRoute, createGeneralCoachRoute } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { chatReadRoutes } from '../sales-inbox/modules/sidebar/coach-chat.mjs';
import { currentCoachStamps, assertCurrentInternalDependencies } from '../sales-inbox/modules/sidebar/coach-tactics.mjs';
import { saveCase, reviewCase } from '../sales-inbox/modules/tactics/index.mjs';
import { tacticTags } from '../sales-inbox/modules/tactics/match.mjs';
import { splitAiContext, tacticOutputAllowed, certifyOfficialKnowledge, isOfficialPricingSource,
  customerInputs } from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';
import { PITFALL_TEXT_MAP } from '../sales-inbox/modules/playbook/guard.mjs';
import { applyDistilledCandidate } from '../sales-inbox/modules/playbook/distiller.mjs';
import { MAX_FRESHNESS_MS } from '../sales-inbox/modules/playbook/feishu-sync.mjs';
import { createPlaybookService, buildContactPermissionProjection, checkPlaybookContactPermission,
  extractVerifiedCustomerSignals, recallPlaybookTemplates, selectMergedInternalGuidance,
  computeDepsDigest, playbookLinksCurrent } from '../sales-inbox/modules/playbook/index.mjs';

const tenantKey='synthetic-sales',pricing={tenantKey,pricingSourceGuard:true};
const end=Date.parse('2026-12-26T14:00:00Z');
const env={DSH_SALES_PRICING_SOURCE_GUARD:'1',DSH_SALES_PLAYBOOK:'1',DSH_SALES_PLAYBOOK_SYNC:'0',
  DSH_SALES_PLAYBOOK_COACH:'1',DSH_SALES_PLAYBOOK_REVIEW:'1',DSH_SALES_PLAYBOOK_AUTO_PUBLISH:'1',
  DSH_SALES_PRIVATE_REVIEW:'1',DSH_SALES_PRIVATE_REVIEW_GENERATE:'1',DSH_SALES_OVERNIGHT_CARD:'1',
  DSH_SALES_TACTIC_LIBRARY:'1'};
const candidate={sceneKey:'discovery',methodClass:'pain_discovery',styleTag:'专业顾问型',
  objectionTags:[],targetGrades:['all'],excludeWhen:['dnd'],pitfallCodes:['NO_PRESSURE_ON_REJECT'],
  title:'核实当前需求',triggerPattern:'希望了解课程安排',thinkingLogic:'先用微信文字温和破冰再了解需求',
  replySkeleton:'目前最想解决的问题是什么',aiSupplementNote:'未采用的内容'};
const messages=[{direction:'incoming',text:'需要先了解一下课程内容'}];
const summary='本轮已说明学习安排';
const plain='可以先询问具体情况。';

async function fixture(t) {
  const reviews=[];
  const f=await createSalesFixture(t,{salesBoss:true,startAt:end-90000,customerFacts:{mode:'on'},
    privateReview:{env:{...env},generate:input=>{
      reviews.push(input);
      return {status:'ready',summary,observations:[{text:'已询问需求。'}],nextFocus:'核对具体需求。',drafts:[]};
    }}});
  const {storage,now,people,ids,sourceEnv}=f, db=storage.open(),personId=people.seller;
  sourceEnv.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES=personId;
  const base='/sales/m-api/customers/'+ids.mine;
  const {token}=await f.issue();
  async function get(path=base+'/private-review') {
    const response=await f.send(path,f.cookies.seller,undefined,{token});
    assert.equal(response.status,200);
    return response.json();
  }
  async function review() {
    const res=await f.send(base+'/quick-note',f.cookies.seller,{version:storage.getCustomer(ids.mine).version,
      source:'paste',action:'note',text:'本次希望先了解课程安排'},{token});
    assert.equal(res.status,200,await res.text());
    f.advance(45000);
    await f.pollReview();
    f.advance(end-now());
    return db.prepare('SELECT * FROM sales_private_reviews ORDER BY rowid DESC LIMIT 1').get();
  }
  async function seed(extra={}) {
    const result=await applyDistilledCandidate(db,{tenantKey,now:now(),env:sourceEnv,
      governanceConfirmed:true,sourceVerified:true,redactionVerified:true,candidate:{...candidate,...extra},
      sourceGroupId:'customer:'+ids.peer,sources:[{sourceType:'customer',sourceRef:ids.peer,customerId:ids.peer}]});
    assert.equal(result.status,'active',JSON.stringify(result));
    return result.templateId;
  }
  function approve(texts=['先澄清对方真正的顾虑']) {
    const actor={tenant:tenantKey,actor:people.admin,now:now()};
    storage.transaction(()=>storage.read(db=>{
      const saved=saveCase(db,actor,{sourceCustomerRef:ids.peer,redactedSummary:'核对需求',
        atoms:texts.map((tacticText,manualRank)=>({tacticText,manualRank}))});
      reviewCase(db,actor,saved.caseId,'approve',{expectedVersion:saved.version});
    }));
  }
  function mapDoc(age=0) {
    db.prepare("INSERT INTO sales_playbook_feishu_docs(tenant_key,scene_key,node_token,document_id,title,"+
      "last_pull_at,acl_verified_at,updated_at) VALUES (?,'discovery','fixture-node','fixture-doc','需求',?,?,?)")
      .run(tenantKey,now()-age,now()-age,now());
  }
  const options=()=>({db,sourceEnv,tenantKey,personId,consumer:'coach',now:now(),context:{messages},
    signals:extractVerifiedCustomerSignals({messages})});
  t.after(()=>assert.deepEqual([f.stats.external,f.stats.model,f.stats.screenshots,f.stats.harness],[0,0,0,0]));
  return {...f,db,personId,get,review,reviews,seed,approve,mapDoc,options};
}

test('B13 六组许可，只有客户原话能证明异议',()=>{
  const a={id:'A',name:'基础班',permittedOutreach:false,restriction:{status:'refused'}};
  const b={id:'B',name:'进阶班',permittedOutreach:true,restriction:{status:'open'}};
  const lead={},rating={items:[a,b],active:b,canProactiveOutreach:true};
  const project=(guard={},plans={},r=rating)=>buildContactPermissionProjection({lead,rating:r,
    reviewSource:{guard},futurePlansByPurchase:plans});
  const allowed=(p,template=candidate,r=rating)=>checkPlaybookContactPermission({lead,rating:r,contactProjection:p,template});
  assert.ok(allowed(project()));
  assert.ok(!allowed(project(),{...candidate,purchaseId:'A'}));
  assert.ok(!allowed(project(),{...candidate,thinkingLogic:'建议推荐基础班'}));
  assert.ok(allowed(project({textOnly:true})));
  assert.ok(!allowed(project({textOnly:true}),{...candidate,replySkeleton:'是否方便致电'}));
  assert.ok(allowed(project({visitCancelled:true})));
  assert.ok(!allowed(project({visitCancelled:true}),{...candidate,thinkingLogic:'邀请客户到访'}));
  assert.ok(allowed(project({},{A:true})));
  assert.ok(!allowed(project({},{B:true})));
  const unknown={...rating,active:null};
  const p=project({},{},unknown);
  assert.ok(!allowed(p,candidate,unknown));
  assert.ok(allowed(p,{thinkingLogic:'仅内部核实购买事项'},unknown));
  assert.ok(!allowed(project({stopped:true})));
  const question='嫌贵太远没时间还要商量';
  const signals=extractVerifiedCustomerSignals({question,messages:[
    {direction:'incoming',text:'不嫌贵、不贵、价格没问题、预算够、不远、距离不远、有时间、时间方便、不用再商量'},
    ...[{direction:'outgoing'},{backgroundOnly:true},{source:'sales_note'},{source:'manual'},{revokedAt:1},
      {revoked:true},{text:'朋友说太贵了'}].map(extra=>({direction:'incoming',text:question,...extra}))]});
  assert.deepEqual(signals.objectionTags,[]);
  assert.deepEqual(tacticTags({question,verifiedSignals:{objectionTags:[]}}).objectionTags,[]);
  assert.ok(tacticTags({question}).objectionTags.includes('price'));
  assert.deepEqual(extractVerifiedCustomerSignals({messages:[{direction:'incoming',text:question}]}).objectionTags,
    ['price','distance','time','hesitation']);
});

test('B17/B18/B41 只投影受控枚举，核价及客户事实排除各种副本，固定警示允许复述',()=>{
  const hint=PITFALL_TEXT_MAP.NO_PRESSURE_ON_REJECT;
  const pb={...candidate,style:candidate.styleTag,templateId:'PB-1234',usage_scope:'internal_playbook',
    tags:['price','私人标签'],pitfallHints:[hint,'私人警示'],text:'预算两千元'};
  for (const row of [pb,{...pb},JSON.parse(JSON.stringify(pb)),{catalog:[{product:pb}]}]) {
    certifyOfficialKnowledge([row],{tenantKey});
    assert.equal(isOfficialPricingSource(row,pricing),false);
    assert.deepEqual(customerInputs({messages:[row]}).messages,[]);
  }
  const {internalTactics}=splitAiContext({internalTactics:[pb]});
  assert.deepEqual(internalTactics[0].tags,['price']);
  assert.deepEqual(internalTactics[0].pitfallHints,[hint]);
  const allow=tacticOutputAllowed(internalTactics);
  assert.ok(allow(hint));
  for (const text of ['PB-1234','internal_playbook','playbookId','保效果','送一节课',candidate.thinkingLogic,candidate.replySkeleton])
    assert.equal(allow(text),false,text);
});

test('B13/B31 2×2，合并上限和投影逐条独立，印记按实际依赖分别撤权',async t=>{
  const f=await fixture(t);
  await f.seed();
  f.approve(['先确认目前最关心的问题','再看看哪方面比较合适','未入选的内容不会影响输出']);
  const select=()=>selectMergedInternalGuidance(f.options());
  const stamps=selection=>currentCoachStamps(f,pricing,[{tacticStamps:selection.stamps}],f.personId);
  const pb=select();
  assert.deepEqual([pb.usedLegacy,pb.usedPlaybook],[false,true]);
  f.sourceEnv.DSH_SALES_COACH_TACTICS='1';
  const both=select();
  assert.deepEqual([both.tacticLinks.length,both.playbookLinks.length,both.stamps.length],[2,1,3]);
  assert.ok(both.allowOutput('未入选的内容不会影响输出'));
  f.sourceEnv.DSH_SALES_PLAYBOOK_COACH='0';
  const old=select();
  assert.equal(stamps(pb).size,0);
  assert.equal(stamps(old).size,3);
  assert.equal(stamps(both).size,2);
  f.sourceEnv.DSH_SALES_COACH_TACTICS='0';
  assert.equal(select().stamps.length,0);
  f.sourceEnv.DSH_SALES_PLAYBOOK_COACH='1';
  assert.equal(stamps(pb).size,1);
  assert.equal(stamps(old).size,0);
  const identity={person:{id:f.personId},actor:{tenantId:tenantKey}};
  assert.throws(()=>assertCurrentInternalDependencies({identity,options:f,pricing,selection:both}),{code:'VERSION_CONFLICT'});
  assert.deepEqual(recallPlaybookTemplates(f.db,{...f.options(),personId:undefined}),[]);
  assert.ok(!JSON.stringify(pb.parts).includes('未采用的内容'));
});

for (const change of ['zero','link','proof','digest','source','template','switch','employee','stale'])
  test('B14/B36/B37/B48 本人及隔夜卡 '+change,async t=>{
    const f=await fixture(t);
    if (change!=='zero') await f.seed();
    if (change==='stale') f.mapDoc(MAX_FRESHNESS_MS-90000);
    const row=await f.review();
    assert.equal(row.status,'ready',row.last_error);
    assert.match(row.rule_version,/:playbook-v1/);
    assert.doesNotMatch(row.rule_version,/:tactics/);
    const proof=f.db.prepare('SELECT * FROM sales_private_review_dep_proofs').get();
    assert.equal(proof.expected_playbook_count,Number(change!=='zero'));
    assert.equal(proof.expected_tactic_count,0);
    assert.equal((await f.get()).status,'ready');
    assert.match(JSON.stringify(await f.get(OVERNIGHT_CARD_PATH)),new RegExp(summary));
    if (change==='zero') {
      assert.equal(proof.deps_digest,computeDepsDigest({}));
      assert.equal(f.reviews[0].internalTactics,undefined);
      return;
    }
    assert.equal(f.reviews[0].internalTactics[0].usage_scope,'internal_playbook');
    assert.equal(f.db.prepare('SELECT count(*) n FROM sales_private_review_playbooks').get().n,1);
    if (change==='link') f.db.exec('DROP TRIGGER review_playbook_link_delete; DELETE FROM sales_private_review_playbooks');
    if (change==='proof') f.db.exec('DELETE FROM sales_private_review_dep_proofs');
    if (change==='digest') f.db.exec("UPDATE sales_private_review_dep_proofs SET deps_digest='bad'");
    if (change==='source') f.db.exec("UPDATE sales_playbook_template_sources SET source_status='revoked'");
    if (change==='template') f.db.exec('UPDATE sales_playbook_templates SET policy_version=policy_version+1');
    if (change==='switch') f.sourceEnv.DSH_SALES_PLAYBOOK_REVIEW='0';
    if (change==='employee') f.sourceEnv.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES=f.people.peer;
    if (change==='stale') f.advance(1);
    assert.doesNotMatch(JSON.stringify(await f.get(OVERNIGHT_CARD_PATH)),new RegExp(summary));
    assert.equal((await f.get()).status,'none');
  });

function coach(f,interrupt) {
  const {storage,accounts,now,sourceEnv}=f;
  const {mobileAuth}=createMobileAuthRoutes({storage,accounts,now,companyIdentity:()=>({tenantKey})});
  const budget=createMobileAiBudget({storage,now,mobileAi:{enabled:true}});
  const calls=[];
  const options={storage,mobileAuth,budget,now,sourceEnv,
    pricingSourceGuard:()=>sourceEnv.DSH_SALES_PRICING_SOURCE_GUARD==='1',
    chatWorkspace:{customerFactsCompact:()=>({count:1}),readMessages:()=>messages},
    loadKnowledge:()=>({status:'matched',candidates:[{ref:'K1',title:'说明',text:'介绍课程安排',url:'https://fixture.invalid'}]}),
    async generate(context,signal,send,open) {
      if (context.mode==='understanding') return;
      calls.push(context);
      open();
      const text='PB-1234。internal_playbook。'+candidate.thinkingLogic+'。'+plain;
      if (context.mode==='general') return {text,refs:[]};
      const drafts=[{id:'a',text:'PB-1234',refs:[]},{id:'b',text:plain,refs:[]}];
      if (context.mode==='chat') return {text,refs:[],drafts};
      send('delta',{text});
      interrupt?.();
      send('delta',{text:'后续内容。'});
      return drafts;
    }};
  const handlers={chat:createChatRoute(options),general:createGeneralCoachRoute(options),sidebar:createCoachRoute(options)};
  const detail=chatReadRoutes(options).find(([path])=>path.endsWith('/:id'))[1];
  const headers={'content-type':'application/json',authorization:'Bearer '+f.mobileToken()};
  const base='http://localhost/sales/m-api/';
  const history=async id=>(await detail(new Request(base+'coach/conversations/'+id,{headers}))).json();
  async function post(mode,requestId=mode,status=200,customerId=f.ids.mine) {
    const body=JSON.stringify({question:'如何了解客户需求',requestId,...(mode!=='general' && {customerId})});
    const path=mode==='sidebar'?'sidebar/coach':'coach/'+mode;
    const response=await handlers[mode](new Request(base+path,{method:'POST',headers,body}));
    const raw=await response.text();
    assert.equal(response.status,status,raw);
    return raw;
  }
  return {calls,options,post,history};
}

test('双专区 chat 无客户时仅查官方知识，开启打法库也不召回内部案例',async t=>{
  const f=await fixture(t);
  await f.seed();
  const c=coach(f);
  const response=await createChatRoute(c.options)(new Request('http://localhost/sales/m-api/coach/chat',{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+f.mobileToken()},
    body:JSON.stringify({question:'如何了解客户需求',requestId:'kb-only'})}));
  assert.match(await response.text(),/event: done/);
  assert.equal(c.calls.length,1);
  assert.equal(c.calls[0].internalTactics,undefined);
  assert.ok(c.calls[0].knowledge.length);
  await c.post('chat');
  assert.equal(c.calls[1].internalTactics[0].usage_scope,'internal_playbook');
});

for (const mode of ['sidebar','general','chat']) test('B15/B31/B32 军师独立召回、屏蔽内部字段及重放 '+mode,async t=>{
  const f=await fixture(t);
  await f.seed();
  const c=coach(f);
  if (mode!=='general') assert.match(await c.post(mode,'stop',409,f.ids.restricted),/CONTACT_RESTRICTED/);
  const raw=await c.post(mode);
  assert.match(raw,/event: done/);
  assert.match(raw,new RegExp(plain));
  assert.doesNotMatch(raw,/PB-1234|internal_playbook|温和破冰/);
  const [input]=c.calls;
  assert.equal(input.internalTactics[0].usage_scope,'internal_playbook');
  assert.doesNotMatch(JSON.stringify(input.knowledge),/internal_playbook|温和破冰/);
  f.sourceEnv.DSH_SALES_COACH_TACTICS='0';
  await c.post(mode);
  assert.equal(c.calls.length,1);
  let id;
  if (mode==='chat') {
    const record=JSON.parse(f.db.prepare('SELECT body FROM coach_chat_turns').get().body);
    id=record.meta.conversationId;
    assert.match(record.tacticStamps[0],/^pb:/);
    assert.match((await c.history(id)).messages.at(-1).text,new RegExp(plain));
  }
  f.sourceEnv.DSH_SALES_PLAYBOOK_COACH='0';
  assert.match(await c.post(mode,mode,409),/VERSION_CONFLICT/);
  if (id) assert.ok((await c.history(id)).messages.at(-1).stale);
});

for (const reason of ['pricing','employee','coach','freshness','policy']) test('B32/B48/B49 零写入流中撤权 '+reason,async t=>{
  const f=await fixture(t);
  await f.seed();
  f.mapDoc(MAX_FRESHNESS_MS);
  let interrupted=false,version=1,before;
  const stamp=()=>f.db.prepare('SELECT data_version,total_changes() changes FROM pragma_data_version').get();
  const c=coach(f,()=>{
    if (interrupted) return;
    interrupted=true;
    before=stamp();
    if (reason==='pricing') f.sourceEnv.DSH_SALES_PRICING_SOURCE_GUARD='0';
    if (reason==='employee') f.sourceEnv.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES=f.people.peer;
    if (reason==='coach') f.sourceEnv.DSH_SALES_PLAYBOOK_COACH='0';
    if (reason==='freshness') f.advance(1);
    if (reason==='policy') version++;
    assert.deepEqual(stamp(),before);
  });
  c.options.restrictionPolicy=()=>({ok:true,tenantKey,version});
  const raw=await c.post('sidebar');
  assert.match(raw,/event: delta/);
  assert.match(raw,/VERSION_CONFLICT/);
  assert.doesNotMatch(raw,/后续内容|event: drafts|event: done/);
  assert.ok(interrupted);
  Object.assign(f.sourceEnv,env,{DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES:f.personId});
  assert.match(await c.post('sidebar'),/event: done/);
  assert.equal(c.calls.length,2);
});

test('B48 同步关闭也校验两条时间线及冻结，统计变更不失效',async t=>{
  const f=await fixture(t);
  await f.seed();
  f.mapDoc(MAX_FRESHNESS_MS);
  const links=selectMergedInternalGuidance(f.options()).playbookLinks;
  assert.equal(links.length,1);
  f.db.exec('UPDATE sales_playbook_templates SET heat_score=heat_score+1,stats_version=stats_version+1');
  assert.ok(playbookLinksCurrent(f.db,tenantKey,links,{now:f.now()}));
  for (const field of ['acl_verified_at=acl_verified_at-1','last_pull_at=last_pull_at-1',"sync_status='error'",'sync_frozen=1']) {
    f.db.exec('SAVEPOINT stale; UPDATE sales_playbook_feishu_docs SET '+field);
    for (const consumer of ['review','coach'])
      assert.equal(recallPlaybookTemplates(f.db,{...f.options(),consumer}).length,0,field);
    assert.equal(playbookLinksCurrent(f.db,tenantKey,links,{now:f.now()}),false);
    f.db.exec('ROLLBACK TO stale; RELEASE stale');
  }
});

test('B17 全关服务没有后台任务、写入和网络操作',async()=>{
  const fail=()=>assert.fail('disabled service ran');
  const service=createPlaybookService({sourceEnv:{},storage:{read:fail},clock:{setInterval:fail},
    transport:fail,distillModel:fail,mergeModel:fail,readKnowledgeTarget:fail});
  service.start();
  await service.tick();
  await service.stop();
});

test('B13 单条投影拒绝不影响另一条的关联、印记及输出检查',async t=>{
  const f=await fixture(t);
  const rejected='先了解内部 playbookId 的记录';
  await f.seed({thinkingLogic:rejected});
  f.approve();
  f.sourceEnv.DSH_SALES_COACH_TACTICS='1';
  assert.equal(recallPlaybookTemplates(f.db,f.options()).length,1);
  const result=selectMergedInternalGuidance(f.options());
  assert.deepEqual(result.playbookLinks,[]);
  assert.equal(result.tacticLinks.length,1);
  assert.equal(result.stamps.length,1);
  assert.equal(result.parts.internalTactics.length,1);
  assert.ok(result.allowOutput(rejected));
});

test('B14 混合依赖计数及旧招式关联丢失',async t=>{
  const f=await fixture(t);
  await f.seed();
  f.approve();
  f.sourceEnv.DSH_SALES_REVIEW_TACTICS='1';
  assert.equal((await f.review()).status,'ready');
  const proof=f.db.prepare('SELECT * FROM sales_private_review_dep_proofs').get();
  assert.deepEqual([proof.expected_tactic_count,proof.expected_playbook_count],[1,1]);
  assert.equal((await f.get()).status,'ready');
  f.db.exec('DELETE FROM sales_private_review_tactics');
  assert.equal((await f.get()).status,'none');
});

test('B17 纯旧军师回执不依赖新开关，历史受限文档仍隔离',async t=>{
  const f=await fixture(t);
  f.approve();
  f.sourceEnv.DSH_SALES_COACH_TACTICS='1';
  const c=coach(f);
  assert.match(await c.post('chat'),/event: done/);
  const row=JSON.parse(f.db.prepare('SELECT body FROM coach_chat_turns').get().body);
  assert.equal(row.tacticStamps.length,1);
  assert.doesNotMatch(row.tacticStamps[0],/^pb:/);
  f.mapDoc();
  f.sourceEnv.DSH_SALES_PLAYBOOK='0';
  f.sourceEnv.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES='';
  assert.match(await c.post('chat'),/event: done/);
  assert.equal(c.calls.length,1);
  assert.ok(!(await c.history(row.meta.conversationId)).messages.at(-1).stale);
  const service=createPlaybookService(f);
  assert.ok(service.restrictionPolicy(tenantKey).denied.has('fixture-doc'));
});

test('B5 工作线程通过已授权游标、校验文档与模型预算，急停或租约丢失不能回写',async t=>{
  const f=await fixture(t);
  const {db,now,sourceEnv,personId}=f;
  const target={tenantKey,space:'isolated',rootNode:'synthetic-root'};
  sourceEnv.DSH_SALES_ARCHIVE_ACTIVE_SCOPE=[tenantKey,target.space,target.rootNode,'2026-01-01T00:00:00Z'].join('|');
  sourceEnv.DSH_SALES_PLAYBOOK_DISTILL='1';
  const customerId=f.ids.mine;
  const binding={...target,customerId,owner:personId,documentId:'fixture',nodeToken:'fixture-node',documentRevision:7};
  const authorize=()=>authorizeBoundArchive({db,tenantKey,customerId,binding,target,env:sourceEnv,now:now(),
    activeOwnerCheck:()=>true,directoryVerified:true,documentVerified:true,extractionPermissionVerified:true,sourceVerified:true});
  assert.ok(authorize().authorized);
  const text='希望先了解课程内容',calls=[],reads=[];
  const service=createPlaybookService({...f,readKnowledgeTarget:()=>({tenantKey}),readFollowupTarget:()=>target,
    transport:{async readVerifiedDoc(id) {
      reads.push(id);
      assert.equal(db.isTransaction,false);
      return {treeVerified:true,revision:binding.documentRevision,rootChildren:['paragraph'],
        blocks:[{id:'paragraph',type:2,parent:id,text}]};
    }},
    config:{playbookGovernanceConfirmed:true,readArchiveMaterials:()=>({binding,workbenchUnits:[
      {blockId:'paragraph',text,sourceVerified:true,sources:[{sourceType:'customer',sourceRef:customerId,
        sourceVersion:'',customerId,sourceGroupId:'customer:'+customerId}]}]})},
    distillModel:async input=>{
      calls.push(input.text);
      assert.equal(db.isTransaction,false);
      if (calls.length===2) f.advance(60001);
      return {candidate,usage:{inputTokens:123,outputTokens:45}};
    }});
  sourceEnv.DSH_SALES_PAUSE_AI='1';
  await service.tick();
  assert.deepEqual(reads,[]);
  sourceEnv.DSH_SALES_PAUSE_AI='0';
  await service.tick();
  assert.deepEqual(reads,['fixture']);
  assert.deepEqual(calls,[text]);
  assert.equal(db.prepare('SELECT status FROM sales_playbook_budget_reservations').get().status,'settled');
  assert.equal(db.prepare('SELECT status FROM sales_playbook_tasks').get().status,'done');
  assert.equal(db.prepare('SELECT status FROM sales_playbook_templates').get().status,'active');
  binding.documentRevision++;
  assert.ok(authorize().authorized);
  f.advance(60001);
  await service.tick();
  assert.equal(calls.length,2);
  assert.equal(db.prepare('SELECT last_distilled_revision FROM sales_playbook_source_cursors').get().last_distilled_revision,7);
  await service.stop();
});

test('B49 新聊天真实解析器发出首段后关闭核价，禁止写入会话',async t=>{
  const f=await fixture(t);
  await f.seed();
  const c=coach(f);
  const encode=value=>new TextEncoder().encode(value);
  const frame=row=>encode('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(row)+'\n'}}]})+'\n\n');
  let upstream;
  c.options.generate=createCoachModel({modelOptions:()=>({apiKey:'fixture',model:'fixture'}),ai:{admit(){},settle(){}},
    sandbox:{check(){}},fetchImpl:async(_,init)=>{
      const input=JSON.parse(JSON.parse(init.body).messages[1].content);
      if (input.mode==='understanding') return new Response('data: [DONE]\n\n');
      assert.equal(input.internalTactics[0].usage_scope,'internal_playbook');
      return new Response(new ReadableStream({start(controller) {
        upstream=controller;
        controller.enqueue(frame({text:plain,refs:[]}));
        controller.enqueue(frame({text:'请核实当前意向。',refs:[]}));
      }}));
    }});
  const headers={'content-type':'application/json',authorization:'Bearer '+f.mobileToken()};
  const body=JSON.stringify({question:'如何沟通需求',requestId:'revoke-chat',customerId:f.ids.mine});
  const response=await createChatRoute({...c.options,timeoutMs:3000})(new Request('http://localhost/sales/m-api/coach/chat',
    {method:'POST',headers,body}));
  const reader=response.body.getReader();
  let raw='',revoked=false;
  while (true) {
    const {done,value}=await reader.read();
    if (done) break;
    raw+=new TextDecoder().decode(value);
    if (!revoked && raw.includes('event: delta')) {
      revoked=true;
      const stamp=()=>f.db.prepare('SELECT data_version,total_changes() changes FROM pragma_data_version').get();
      const before=stamp();
      f.sourceEnv.DSH_SALES_PRICING_SOURCE_GUARD='0';
      assert.deepEqual(stamp(),before);
      upstream.enqueue(frame({text:'不可再发送。',refs:[]}));
      upstream.enqueue(frame({drafts:[]}));
      upstream.enqueue(encode('data: [DONE]\n\n'));
      upstream.close();
    }
  }
  assert.match(raw,/event: delta/);
  assert.match(raw,/VERSION_CONFLICT/);
  assert.doesNotMatch(raw,/不可再发送|event: answer|event: done/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM coach_chat_turns').get().n,0);
});

test('B13 召回端逐项排除、失源只读与写入、跨租户和版本拒绝',async t=>{
  const f=await fixture(t);
  const id=await f.seed({excludeWhen:['dnd','no_call','explicit_reject','price_unverified','non_target','custom_high_ticket']});
  const base=f.options();
  const project=guard=>buildContactPermissionProjection({lead:{},reviewSource:{guard}});
  const recall=extra=>recallPlaybookTemplates(f.db,{...base,...extra});
  const links=selectMergedInternalGuidance(base).playbookLinks;
  assert.equal(links[0].templateId,id);
  for (const change of [{contactProjection:project({stopped:true})},{contactProjection:project({textOnly:true})},
    {contactProjection:{...project({}),refusedTargets:['基础班']}},{pricingUnavailable:true},
    {signals:extractVerifiedCustomerSignals({lead:{crmV2:{nonTarget:true}}})},
    {signals:{...base.signals,isCustomHighTicket:true}},{tenantKey:'elsewhere'},{consumer:'unknown'}])
    assert.deepEqual(recall(change),[]);
  for (const change of [{tenantKey:'elsewhere'},{policyVersion:99},{contentVersion:99}])
    assert.equal(playbookLinksCurrent(f.db,tenantKey,[{...links[0],...change}]),false);
  f.db.exec("UPDATE sales_playbook_template_sources SET source_status='pending_check'");
  const status=()=>f.db.prepare('SELECT status FROM sales_playbook_templates').get().status;
  // Simulate an imported database where the source trigger did not yet pause the template.
  f.db.exec("UPDATE sales_playbook_templates SET status='active',recall_paused=0");
  assert.deepEqual(recall({}),[]);
  assert.equal(status(),'active');
  assert.deepEqual(recall({readOnly:false}),[]);
  assert.equal(status(),'source_stale');
});

test('B13 分事项复用真实拒绝原话和未来许可，不放行伪装成内部核实的对客动作',()=>{
  const a={id:'a',name:'基础班',restriction:{allowance:{day:'2027-01-01',channel:'文字'}}};
  const b={id:'b',name:'进阶班',permittedOutreach:true};
  const rating={items:[a,b],active:b,canProactiveOutreach:true};
  const p=buildContactPermissionProjection({lead:{},rating,now:end,reviewSource:{layers:{
    messages:[{direction:'incoming',text:'基础班不要再推荐了'}]}}});
  assert.deepEqual(p.refusedTargets,['基础班']);
  assert.ok(p.futurePlansByPurchase.a);
  assert.ok(checkPlaybookContactPermission({lead:{},rating,contactProjection:p,template:candidate}));
  assert.equal(checkPlaybookContactPermission({lead:{},rating,contactProjection:{...p,verifyTarget:true},
    template:{thinkingLogic:'先内部核实事项',replySkeleton:'您方便了解课程吗'}}),false);
});
