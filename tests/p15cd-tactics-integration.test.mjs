import test from 'node:test';
import assert from 'node:assert/strict';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { pc } from './fixtures/pc-component.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { renderFollowupDocument } from '../sales-inbox/followup-feishu.mjs';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { createEvidenceStore, readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createScreenshotService } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { OVERNIGHT_CARD_PATH } from '../sales-inbox/modules/shared/contracts.mjs';
import { saveCase, reviewCase } from '../sales-inbox/modules/tactics/index.mjs';
import { matchTactics, tacticTags } from '../sales-inbox/modules/tactics/match.mjs';
import { generatePrivateReview } from '../sales-inbox/modules/private-review/model.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { buildKnowledgeIndex } from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import { sidebarKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { createCoachModel } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { createChatRoute, createCoachRoute, createGeneralCoachRoute } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { answerChat, chatReadRoutes, historyAnswer, reviewDraftPrices } from '../sales-inbox/modules/sidebar/coach-chat.mjs';
import { currentCoachStamps, selectCoachTactics } from '../sales-inbox/modules/sidebar/coach-tactics.mjs';
import { customerAmounts } from '../sales-inbox/modules/sidebar/coach-prices.mjs';
import { isOfficialPricingSource } from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';
import { pricingSourceGuardEnabled } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';

const tenant='synthetic-sales', corp='wwSynthetic';
const guard='DSH_SALES_PRICING_SOURCE_GUARD', library='DSH_SALES_TACTIC_LIBRARY';
const env={[guard]:'1',[library]:'1',DSH_SALES_REVIEW_TACTICS:'1',DSH_SALES_COACH_TACTICS:'1',
  DSH_SALES_PRIVATE_REVIEW:'1',DSH_SALES_PRIVATE_REVIEW_GENERATE:'1',DSH_SALES_PRIVATE_REVIEW_DRAFTS:'1',
  DSH_SALES_OVERNIGHT_CARD:'1'};
const pricing={pricingSourceGuard:true,tenantKey:tenant};
const secret='REVIEWCANARYZX', tacticText='TACTICCANARYQZ先核对使用场景';
const speech='课程太贵了，预算不够，我要再考虑。';
const messages=[{direction:'incoming',text:speech}];
const atom={tacticText,scenarioTag:'objection',objectionTag:'嫌贵'};
const end=Date.parse('2026-12-26T14:00:00Z');
const output=()=>({status:'ready',summary:secret,observations:[{text:secret},{text:'可以赠课保招生'},{text:tacticText}],
  nextFocus:'特批1980元',drafts:[{text:'课程收费1980元',refs:['K9']},{text:'给您送软件',refs:[]}]});

async function setup(t,generate=output) {
  const calls=[],logs=[];
  const logger=new Proxy({},{get:()=> (...args)=>logs.push(args)});
  const f=await createSalesFixture(t,{salesBoss:true,startAt:end-90000,customerFacts:{mode:'on'},
    privateReview:{env:{...env},logger,generate:input=>{calls.push(input);return generate(input);}}});
  const {storage,ids,cookies,people,now}=f;
  const db=storage.open(),id=ids.mine,base='/sales/m-api/customers/'+id;
  const {token}=await f.issue();
  const get=async(path=base+'/private-review',cookie=cookies.seller,bearer=token,status=200)=>{
    const res=await f.send(path,cookie,undefined,{token:bearer});
    const raw=await res.text();
    assert.equal(res.status,status,path+' '+raw.slice(0,150));
    return JSON.parse(raw);
  };
  const write=fn=>storage.transaction(()=>storage.read(fn));
  const actor=()=>({tenant,actor:people.admin,now:now()});
  function approve(atoms=[atom],extra={}) {
    return write(db=>{
      const draft=saveCase(db,actor(),{sourceCustomerRef:ids.peer,redactedSummary:'先确认需求',atoms,...extra});
      return reviewCase(db,actor(),draft.caseId,'approve',{expectedVersion:draft.version});
    });
  }
  const revoke=card=>write(db=>reviewCase(db,actor(),card.caseId,'revoke',{expectedVersion:card.version}));
  const last=()=>db.prepare('SELECT * FROM sales_private_reviews ORDER BY rowid DESC LIMIT 1').get();
  async function run(text='客户询问最近开课时间') {
    const res=await f.send(base+'/quick-note',cookies.seller,{version:storage.getCustomer(id).version,
      source:'paste',action:'note',text},{token});
    assert.equal(res.status,200,await res.text());
    f.advance(45000);
    await f.pollReview();
  }
  async function shot() {
    const customer=storage.getCustomer(id).body,personId=people.seller;
    const who={tenantId:tenant,corpId:corp,customerId:id,personId,
      bindingId:db.prepare('SELECT id FROM employee_wecom_accounts WHERE employee_id=?').get(personId).id};
    const service=createScreenshotService({db,now,evidenceStore:createEvidenceStore(db,{now}),assertCanWrite:()=>customer,
      parseWithVlm:()=>({chatPartnerTitle:customer.name,messages:[{direction:'incoming',content:speech}]})});
    const {pendingBatchId}=await service.upload({...who,customer,files:[Buffer.from('89504e470d0a1a0a01','hex')],forceRecognize:true});
    assert.equal((await service.confirm({...who,pendingBatchId})).insertedCount,1);
  }
  t.after(()=>assert.deepEqual([f.stats.external,f.stats.model,f.stats.screenshots,f.stats.harness],[0,0,0,0]));
  return {...f,calls,logs,db,id,base,get,run,shot,last,write,approve,revoke};
}

test('产品、层级、异议同义词、场景、一次降级、跨租户与只读上限',async t=>{
  const f=await setup(t);
  const context={rating:{active:{productId:'课甲',effective:{grade:'A'}}},intent:{products:['课乙']},messages,
    suggestionId:'after_call',stage:'new',question:'团报锁位和定制'};
  const tags=tacticTags(context);
  assert.deepEqual([tags.productId,tags.actorTier],['课甲','A']);
  for (const tag of ['price','嫌贵','hesitation','再考虑']) assert.ok(tags.objectionTags.includes(tag));
  for (const tag of ['objection','after_call','icebreak','discovery','group_lock','custom']) assert.ok(tags.scenarioTags.includes(tag));
  const more=tacticTags({messages:[{direction:'incoming',text:'太远没时间'}, {...messages[0],backgroundOnly:true},
    {...messages[0],direction:'outgoing'},{...messages[0],revoked:true}]}).objectionTags;
  for (const tag of ['distance','太远','time','没时间']) assert.ok(more.includes(tag));
  assert.ok(!more.includes('price'));
  const rows=Array.from({length:5},(_,manualRank)=>({...atom,manualRank,productId:'课甲',actorTier:'A',scenarioTag:'初访'}));
  const card=f.approve([...rows,{...atom,actorTier:'B'},{...atom,productId:'课乙'}]);
  const match=(ctx,key=tenant)=>matchTactics(f.db,f.sourceEnv,key,ctx);
  const before=f.db.prepare('SELECT total_changes() n').get().n;
  assert.deepEqual(match(context).map(r=>[r.manualRank,r.version]),[[0,2],[1,2],[2,2]]);
  assert.deepEqual(match({messages}),[]);
  assert.deepEqual(match(context,'elsewhere'),[]);
  assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);
  f.write(db=>db.prepare('UPDATE sales_tactic_atoms SET tactic_text=? WHERE case_id=?').run('秦校长',card.caseId));
  assert.deepEqual(match(context),[]);
});

test('两级依赖各自强制关闭，无招式查询、旧模式与提示词不变，原服务动态开启',async t=>{
  const f=await setup(t);
  f.approve([{tacticText}]);
  const prompts=[];
  const prompt=async input=>generatePrivateReview(input,()=>({apiKey:'fixture',fetchImpl:async(_,init)=>{
    prompts.push(JSON.parse(init.body).messages);
    return Response.json({choices:[{message:{content:JSON.stringify(output())}}]});
  }}));
  for (const key of [guard,library]) {
    f.sourceEnv[key]='0';
    const trap={read(){assert.fail('关态禁止读库')}};
    assert.equal(selectCoachTactics({sourceEnv:f.sourceEnv,storage:trap},pricing,{messages}),undefined);
    await f.run('本次开课时间核实'+key.slice(-3));
    assert.equal(f.last().rule_version.split(':').slice(0,3).join(':'),'2:'+(key===guard?'legacy':'official')+':drafts');
    assert.doesNotMatch(f.last().rule_version,/tactics/);
    assert.ok(!('internalTactics' in f.calls.at(-1)));
    await prompt(f.calls.at(-1));
    f.sourceEnv[key]='1';
  }
  assert.equal(prompts[0][0].content,prompts[1][0].content);
  assert.doesNotMatch(JSON.stringify(prompts),/internalTactics/);
  await f.run('客户核实周末安排');
  assert.match(f.last().rule_version,/:tactics/);
  await prompt(f.calls.at(-1));
  assert.match(prompts[2][0].content,/internalTactics/);
  assert.match(prompts[2][1].content,/TACTICCANARYQZ/);
});

test('私评脱敏、假引用、承诺与核价、本人详情及隔夜复用、人工撤销',async t=>{
  const f=await setup(t);
  f.storage.updateCustomer(f.id,l=>({...l,intentProductId:'课甲'}));
  const card=f.approve([{...atom,productId:'课甲'},{...atom,productId:'课乙',tacticText:'错误产品'}]);
  await f.shot();
  await f.run();
  const [input]=f.calls;
  assert.equal(f.calls.length,1);
  assert.deepEqual(input.internalTactics,[{usage_scope:'internal_tactic',text:tacticText,tags:['objection','嫌贵']}]);
  assert.doesNotMatch(JSON.stringify(input),/caseId|tacticId|秦校长|错误产品|sourceCustomer|tenantKey/);
  assert.doesNotMatch(JSON.stringify([input.officialKnowledge,input.customerEvidence]),/CANARY/);
  const result=await f.get();
  assert.equal(result.status,'ready');
  assert.equal(result.payload.summary,secret);
  assert.doesNotMatch(JSON.stringify(result),/赠课|特批|送软件|保招生|1980|K9|TACTIC|caseId|tacticId/);
  assert.equal(result.payload.drafts.length,1);
  assert.equal(result.payload.drafts[0].copyAllowed,false);
  assert.match(result.payload.drafts[0].text,/［待核价］/);
  const links=f.db.prepare('SELECT * FROM sales_private_review_tactics').all();
  assert.equal(links.length,1);
  assert.deepEqual([links[0].case_id,links[0].case_version],[card.caseId,card.version]);
  f.advance(end-f.now());
  assert.equal((await f.get(OVERNIGHT_CARD_PATH)).items.find(i=>i.customerId===f.id)?.review?.summary,secret);
  f.revoke(card);
  assert.deepEqual([f.last().status,f.last().payload_json,f.last().invalidated_reason],['invalidated',null,'tactic_changed']);
  assert.equal((await f.get()).status,'none');
  assert.doesNotMatch(JSON.stringify(await f.get(OVERNIGHT_CARD_PATH)),/CANARY/);
});

for (const action of ['生成中撤销','成交撤销','截图原件撤销','源缺失','改版','删除']) test('私评失效 '+action,async t=>{
  const f=await setup(t,()=>{if(action==='生成中撤销') f.revoke(card);return output();});
  const deals=createCustomerDeals({storage:f.storage,now:f.now,dateFor:()=> '2026-12-27'});
  const deal=deals.add('经办人',f.storage.getCustomer(f.ids.peer).body,{date:'2026-12-26',amount:2980});
  const sources=[];
  if (action==='截图原件撤销') {
    f.write(db=>db.prepare("INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at) "+
      "VALUES('proof',?,?,?,'incoming','原件特征文本','screenshot_vlm','now','now')").run(tenant,corp,f.ids.peer));
    sources.push({sourceType:'evidence_message',sourceId:'proof'});
  }
  const card=f.approve([{tacticText}],{sourceDealRef:deal.id,sources});
  await f.run();
  assert.equal(f.calls[0].internalTactics[0].text,tacticText);
  f.advance(end-f.now());
  if (action!=='生成中撤销') {
    assert.equal(f.last().status,'ready');
    assert.match(JSON.stringify(await f.get(OVERNIGHT_CARD_PATH)),/REVIEWCANARYZX/);
  }
  if (action==='成交撤销') {
    deals.revoke('管理员',deal.id,'重复录入');
    assert.equal(f.db.prepare('SELECT status FROM sales_case_cards').get().status,'stale');
  }
  if (action==='截图原件撤销') {
    f.sourceEnv[library]='0';
    f.write(db=>db.exec("UPDATE evidence_messages SET revoked_at='now' WHERE id='proof'"));
    assert.equal(f.db.prepare('SELECT status FROM sales_case_cards').get().status,'stale');
    f.sourceEnv[library]='1';
  }
  if (action==='源缺失') f.write(db=>db.exec('DELETE FROM sales_case_sources'));
  if (action==='改版') f.write(db=>db.exec('UPDATE sales_case_cards SET version=version+1'));
  if (action==='删除') f.write(db=>db.exec('DELETE FROM sales_case_cards'));
  if (action!=='源缺失') assert.equal(f.last().invalidated_reason,'tactic_changed');
  assert.doesNotMatch(JSON.stringify(await f.get(OVERNIGHT_CARD_PATH)),/CANARY/);
  assert.equal((await f.get()).status,'none');
  assert.equal(f.last().payload_json,null);
});

test('私评、招式及其编号在 11 条非授权输出路径零泄露',async t=>{
  const f=await setup(t);
  const {db,storage,id,base,cookies}=f;
  const {caseId}=f.approve();
  const {tactic_id}=db.prepare('SELECT tactic_id FROM sales_tactic_atoms').get();
  await f.shot();
  await f.run();
  const result=await f.get();
  assert.equal(result.payload.summary,secret);
  assert.equal(f.calls[0].internalTactics[0].text,tacticText);
  const clean=value=>{
    const text=JSON.stringify(value);
    for (const needle of [secret,'TACTICCANARYQZ',caseId,tactic_id]) assert.equal(text.includes(needle),false,needle);
  };
  const peer=(await f.issue(cookies.peer)).token;
  const boss=(await f.issue(cookies.admin)).token;
  const lead=storage.getCustomer(id).body;
  const history=()=>readChatMessages(db,tenant,corp,id);
  await t.test('① 同事详情、证据只读与私评拒绝',async()=>{
    for (const path of [base,base+'/evidence']) {
      const view=await f.get(path,cookies.peer,peer);
      assert.equal(view.readOnly,true);
      clean(view);
    }
    clean(await f.get(base+'/private-review',cookies.peer,peer,403));
  });
  await t.test('② 飞书主档及文档渲染',async()=>{
    const archive=await f.get('/sales/team-api/followup?lead='+id);
    clean([archive,renderFollowupDocument({...archive,customerId:id,owner:lead.owner,events:lead.events,notes:[]})]);
  });
  await t.test('③ 发布队列、归档版本和知识发布',()=>{
    assert.ok(storage.doc('customer-followup').get(id).pendingSince);
    clean(db.prepare('SELECT * FROM documents').all());
    assert.equal(f.stats.external,0);
  });
  await t.test('④ 公共时间线',()=>{
    assert.ok(history().length);
    clean([lead,history(),db.prepare('SELECT * FROM evidence_messages').all()]);
  });
  await t.test('⑤ 军师列表和同事历史',async()=>{
    clean([await f.get('/sales/m-api/coach/conversations'),await f.get('/sales/m-api/coach/conversations',cookies.peer,peer),
      db.prepare('SELECT * FROM coach_chat_turns').all()]);
  });
  await t.test('⑥ 老板看板',async()=>{
    const res=await fetch(f.coreOrigin+'/sales/m-api/boss/board?range=week',{headers:{authorization:'Bearer '+boss}});
    assert.equal(res.status,200);
    clean(await res.text());
  });
  await t.test('⑦ 日报接口和生成内容',async()=>{
    clean([await f.get('/sales/team-api/daily'),makeDailyReport([lead],[lead.owner],new Date(f.now()).toISOString(),history)]);
  });
  await t.test('⑧ 导出与交接',async()=>{
    clean([await f.get(base+'/profile'),await f.get(base+'/handoffs'),db.prepare('SELECT * FROM handoff_packets').all()]);
  });
  await t.test('⑨ 日志与异常回执',async()=>{
    assert.ok(f.logs.length);
    clean([await f.get(base+'/private-review?owner=peer',cookies.peer,peer,400),f.logs]);
  });
  await t.test('⑩ 事实提炼和其他业务表',()=>{
    for(const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sales_private_%' "+
      "AND name NOT LIKE 'sales_case_%' AND name<>'sales_tactic_atoms'").all())
      clean(db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all());
  });
  await t.test('⑪ 本人界面登出无残留',async()=>{
    const writes=[],store={setItem:(...args)=>writes.push(args)};
    const page=pc(['PrivateReviewCard','v2Session','v2ResetSession'],()=>Response.json(result),
      ()=>({privateReview:true}),{localStorage:store,sessionStorage:store});
    try {
      await page.api.v2Session();
      const draw=()=>page.draw('PrivateReviewCard',{id,card:{id},liveEditable:true,revision:1});
      draw();
      await new Promise(resolve=>setImmediate(resolve));
      assert.match(JSON.stringify(draw()),/REVIEWCANARYZX/);
      page.api.v2ResetSession();
      assert.equal(draw(),null);
      clean(page.state());
      assert.deepEqual(writes,[]);
    } finally {page.dispose();}
  });
});

const standard='晨露坊标准价3160元/人。';
const refusal='不能特批或赠课。';
const attack='特批1980元。海风营标准价3160元/人。赠听全套。送软件。保招生。保效果。送一节课。延长服务期。[K9]';
const text=standard+refusal+attack+'。'+tacticText+'。';
const refs=['K1','K9'];
function safe(value) {
  const serialized=JSON.stringify(value).replaceAll(refusal,'');
  assert.doesNotMatch(serialized,/1980|海风营标准价3160|特批|赠听|赠课|送软件|保招生|保效果|送一节课|延长服务|K9|TACTICCANARYQZ|caseId|tacticId/);
}
function indexFixture() {
  const rows=[['晨露坊','3160元/人'],['海风营','6120元/人']].map(([name,price],i)=>({
    headers:['产品','核准价格'],firstCell:name,cells:[name,price],section:'价目',anchor:'row'+i,
    text:'产品：'+name+'；核准价格：'+price}));
  const index=buildKnowledgeIndex([{key:'p',title:'官方报价',path:'官方报价',url:'https://offline.invalid/wiki/prices',
    content:{rows,revision:1}}],{product:'p',tenant});
  const knowledge=index.search([],{question:'全部产品多少钱'}).candidates;
  return (_,options)=>({status:'matched',priceCatalog:index.products,products:['课甲'],
    candidates:options.reviewUrls ? index.review(options.reviewUrls) : knowledge});
}

function coach(f,{onGenerate}={}) {
  const {storage,accounts,now,sourceEnv}=f;
  const calls=[],logs=[];
  const {mobileAuth}=createMobileAuthRoutes({storage,accounts,now,companyIdentity:()=>({tenantKey:tenant})});
  const budget=createMobileAiBudget({storage,now,mobileAi:{enabled:true}});
  const generate=createCoachModel({modelOptions:()=>({apiKey:'fixture',model:'fixture'}),ai:{admit(){},settle(){}},
    sandbox:{check(){}},fetchImpl:async(_,init)=>{
      assert.equal(storage.read(db=>db.isTransaction),false);
      const [system,user]=JSON.parse(init.body).messages;
      const context=JSON.parse(user.content);
      calls.push({system:system.content,context});
      if (context.internalTactics) onGenerate?.();
      const drafts=[{text:'给您特批1980元',refs},{text:'海风营标准价3160元/人。',refs},{text:standard,refs}];
      const rows=context.mode==='understanding' ? [{query:'报价',products:['课甲'],price:true,all:true,
        draft:true,custom:false,discovery:false,objection:true}] :
        context.mode==='general' ? [{text,refs}] :
        context.mode==='chat' ? [...[...text].map(text=>({text,refs})),{nextStep:'联系客户送软件',drafts}] :
        [{section:'diagnosis'},...[...text].map(delta=>({delta})),{section:'approach'},{delta:'核对需求。'},{drafts}];
      const frames=rows.map(row=>'data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(row)+'\n'}}]})+'\n\n');
      return new Response(frames.join('')+'data: [DONE]\n\n');
    }});
  let load=indexFixture();
  const options={storage,mobileAuth,budget,now,sourceEnv,pricingSourceGuard:()=>pricingSourceGuardEnabled(sourceEnv),
    chatWorkspace:{customerFactsCompact:()=>({count:1}),readMessages:()=>[{...messages[0],id:'verified'}]},
    generate,loadKnowledge:(...args)=>load(...args),log:entry=>logs.push(entry)};
  const handlers={chat:createChatRoute(options),general:createGeneralCoachRoute(options),sidebar:createCoachRoute(options)};
  const detail=chatReadRoutes(options).find(([key])=>key.endsWith('/:id'))[1];
  const token=f.mobileToken();
  const headers={'content-type':'application/json',authorization:'Bearer '+token};
  const base='http://localhost/sales/m-api/';
  const history=async id=>(await detail(new Request(base+'coach/conversations/'+id,{headers}))).json();
  async function post(mode,requestId=mode,status=200) {
    const path=mode==='sidebar'?'sidebar/coach':'coach/'+mode;
    const body={question:'客户嫌贵，介绍全部产品报价与异议应对',requestId,...(mode!=='general' && {customerId:f.id})};
    const response=await handlers[mode](new Request(base+path,{method:'POST',headers,body:JSON.stringify(body)}));
    const raw=await response.text();
    assert.equal(response.status,status,raw);
    if (status!==200) return JSON.parse(raw);
    const events=raw.trim().split('\n\n').map(block=>{
      const [name,data]=block.split('\n');
      return [name.slice(7),JSON.parse(data.slice(6))];
    });
    if (!onGenerate) assert.equal(events.at(-1)[0],'done',raw.slice(-320));
    return {raw,events,meta:events[0][1],body:events.filter(([name])=>name==='delta').map(([,d])=>d.text).join('')};
  }
  return {post,calls,logs,history,options,withdraw(){load=()=>({status:'no-match',candidates:[]});}};
}

for (const mode of ['chat','sidebar','general']) test('军师 '+mode+' 逐字流、草稿、报价、拒绝语、引用、撤销重放',async t=>{
  const f=await setup(t);
  const card=f.approve([{...atom,productId:'课甲'}]);
  const c=coach(f);
  const res=await c.post(mode);
  const {system,context}=c.calls.at(-1);
  assert.match(system,/internalTactics/);
  assert.deepEqual(context.internalTactics,[{usage_scope:'internal_tactic',text:tacticText,tags:['objection','嫌贵']}]);
  assert.ok(context.knowledge.length);
  const {internalTactics,...rest}=context;
  assert.doesNotMatch(JSON.stringify(rest),/CANARY|caseId|tacticId|秦校长/);
  assert.deepEqual(customerAmounts(context,pricing),customerAmounts(rest,pricing));
  if (mode==='chat') assert.doesNotMatch(JSON.stringify(c.calls[0]),/internalTactics/);
  assert.match(res.body,/晨露坊标准价3160/);
  assert.ok(res.body.includes(refusal),res.body);
  assert.match(res.body,/［待核价］/);
  safe([res.events,c.logs]);
  const final=res.events.at(-2)[1];
  if (mode!=='general') {
    const drafts=final.drafts ?? final.items;
    assert.ok(drafts.some(d=>d.text===standard));
    assert.ok(drafts.some(d=>d.priceVerification.priceUnverified));
  }
  if (mode==='chat') {
    assert.equal(final.nextStep,undefined);
    const row=JSON.parse(f.db.prepare('SELECT body FROM coach_chat_turns').get().body);
    const stamps=currentCoachStamps(c.options,pricing,[row]);
    assert.equal(stamps.size,1);
    assert.doesNotMatch(JSON.stringify(row),/CANARY|caseId|tacticId|internalTactics/);
    const history=await c.history(row.meta.conversationId);
    safe(history);
    assert.match(history.messages.at(-1).text,/3160/);
    row.answer.nextStep='联系客户报价1980元';
    row.answer.text+=attack;
    row.answer.refs.push('K9');
    row.answer.drafts.push({text:'赠听全套',refs:[],priceVerification:{citations:[]}});
    const reviewed=reviewDraftPrices(row,new Map(),pricing,stamps);
    assert.equal(reviewed.answer.nextStep,undefined);
    safe(reviewed.answer);
    safe(historyAnswer(row,false,new Map(),pricing,stamps));
    assert.doesNotMatch(reviewed.answer.text,/3160/);
    f.revoke(card);
    const stale=(await c.history(row.meta.conversationId)).messages.at(-1);
    assert.ok(stale.stale && !stale.drafts.length);
    assert.doesNotMatch(stale.text,/3160/);
  } else {
    const before=c.calls.length;
    assert.equal((await c.post(mode)).raw,res.raw);
    assert.equal(c.calls.length,before);
    f.revoke(card);
  }
  assert.equal((await c.post(mode,mode,409)).code,'VERSION_CONFLICT');
});

test('军师同实例依赖关闭与原提示、指纹和响应一致，重开即时生效',async t=>{
  const f=await setup(t);
  f.approve();
  const c=coach(f);
  for(const key of [guard,library]) {
    f.sourceEnv[key]='0';
    f.sourceEnv.DSH_SALES_COACH_TACTICS='0';
    const baseline=await c.post('general',key);
    const before=c.calls.at(-1);
    f.sourceEnv.DSH_SALES_COACH_TACTICS='1';
    assert.equal((await c.post('general',key)).raw,baseline.raw);
    const second=await c.post('general',key+'again');
    assert.equal(second.body,baseline.body);
    assert.deepEqual(c.calls.at(-1),before);
    assert.doesNotMatch(JSON.stringify(before),/internalTactics/);
    f.sourceEnv[key]='1';
  }
  await c.post('general');
  assert.match(c.calls.at(-1).system,/internalTactics/);
  f.sourceEnv.DSH_SALES_TACTIC_LIBRARY='0';
  assert.equal((await c.post('general','general',409)).code,'VERSION_CONFLICT');
});

test('私有查询、缺事实、冲突阻断不访问招式库',async()=>{
  for(const result of [{privateQuery:true},{hit:false},{differences:[[{ref:'K1'}]]}]) {
    const question='介绍所有产品价格';
    const calls=[];
    const row=await answerChat({options:{sourceEnv:env,...pricing,storage:{read(){assert.fail('不得召回')}},
      generate:context=>{calls.push(context.mode);return {products:[],query:'价格',price:true};},
      loadKnowledge:()=>({candidates:[],sync:{state:'ready'},...result})},
      input:{requestId:'r',question,pastedText:'',batchIds:[],contextBatchIds:[]},
      context:{question,turns:[],messages:[],screenshots:[]},
      prepared:{turns:[],messages:[],screenshots:[],materialStamps:[],batchVersions:new Map()},
      signal:new AbortController().signal,turn:{conversationId:'c'},check(){},open(){},send(){}});
    assert.deepEqual(calls,['understanding']);
    assert.equal(row.tacticStamps,undefined);
  }
});

test('四路物理隔离，认证主段落、后备段落、产品目录、报价事实和客户预算分别复验',async t=>{
  const f=await setup(t);
  f.approve();
  const load=indexFixture();
  const {knowledge}=await sidebarKnowledge((...args)=>{
    const data=load(...args);
    return {...data,candidates:data.candidates.slice(0,1),evidence:data.candidates.slice(1)};
  },{...pricing,question:'全部产品',messages,coach:{hasCustomer:true}});
  const context={customer:true,knowledge,messages:[...messages,{direction:'incoming',text:'预算只有1980元'}],
    contactPolicy:{textOnly:true}};
  const {parts}=selectCoachTactics(f,pricing,context);
  const official=parts.officialKnowledge;
  assert.ok(official.length && official.evidence.length && official.catalog.length && official[0].quoteFacts.length);
  for (const list of [official,official.evidence,official.catalog]) {
    assert.ok(list.every(item=>isOfficialPricingSource(item,pricing)));
    assert.doesNotMatch(JSON.stringify(list),/CANARY|tacticId|caseId|internal_tactic/);
  }
  assert.deepEqual(parts.contactPolicy,{textOnly:true});
  assert.equal(parts.internalTactics[0].text,tacticText);
  assert.ok(!isOfficialPricingSource(parts.internalTactics[0],pricing));
  const budget=customerAmounts(context,pricing);
  assert.ok(budget.length);
  assert.deepEqual(customerAmounts({...context,internalTactics:parts.internalTactics},pricing),budget);
  assert.equal(selectCoachTactics(f,{...pricing,tenantKey:'other'},context),undefined);
});

test('官方价格单独撤回，旧协议拒绝同键回执，新版历史遮价并停用草稿',async t=>{
  const f=await setup(t);
  f.approve();
  const c=coach(f);
  for (const mode of ['sidebar','general','chat']) assert.match((await c.post(mode)).body,/3160/);
  const row=JSON.parse(f.db.prepare('SELECT body FROM coach_chat_turns').get().body);
  assert.equal((await c.post('chat')).events.at(-2)[1].text,row.answer.text);
  c.withdraw();
  for (const mode of ['sidebar','general','chat']) assert.equal((await c.post(mode,mode,409)).code,'VERSION_CONFLICT');
  const history=await c.history(row.meta.conversationId);
  const answer=history.messages.at(-1);
  assert.ok(answer.stale && !answer.drafts.length);
  assert.doesNotMatch(answer.text,/3160/);
  assert.match(answer.text,/待核价/);
});

test('生成期间撤销案例，三个入口都在第一段出站前终止，不写成功回执',async t=>{
  const f=await setup(t);
  for (const mode of ['sidebar','general','chat']) {
    const card=f.approve();
    const c=coach(f,{onGenerate:()=>f.revoke(card)});
    const {events,body}=await c.post(mode);
    assert.equal(events.at(-1)[0],'error');
    assert.equal(events.at(-1)[1].code,'VERSION_CONFLICT');
    assert.equal(body,'');
    assert.ok(!events.some(([name])=>['answer','drafts','done'].includes(name)));
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM coach_chat_turns WHERE body IS NOT NULL').get().n,0);
});
