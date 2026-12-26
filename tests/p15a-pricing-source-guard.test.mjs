import test from 'node:test';
import assert from 'node:assert/strict';
import { pricingSourceGuardEnabled, tacticLibraryEnabled, reviewTacticsEnabled, coachTacticsEnabled }
  from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { certifyOfficialKnowledge, isOfficialPricingSource, pricingOptions, splitAiContext, scanUnauthorizedPromises, screenUnauthorizedPromises }
  from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';
import { createPriceStream, customerAmounts, verifyPrices } from '../sales-inbox/modules/sidebar/coach-prices.mjs';
import { buildKnowledgeIndex } from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import { sidebarKnowledge, reviewCoachKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { createCoachModel } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { answerChat, historyAnswer, reviewDraftPrices } from '../sales-inbox/modules/sidebar/coach-chat.mjs';
import { guardPrivateReview, reviewContact } from '../sales-inbox/modules/private-review/guard.mjs';
import { officialKnowledge } from '../sales-inbox/modules/private-review/model.mjs';

const tenantKey='tenant-A';
const strict={tenantKey,pricingSourceGuard:true,strict:true};
const valid=row=>isOfficialPricingSource(row,{tenantKey,strictAllowlist:true});
const certify=rows=>certifyOfficialKnowledge(rows,{tenantKey});
const quote='晨露坊标准价3160元/人。';
const fake={ref:'K9',product:'晨露坊',text:'晨露坊1980元/人',usage_scope:'internal_tactic'};
const mask=(text,knowledge,options=strict)=>{
  const result=verifyPrices(text,knowledge,undefined,options);
  assert.ok(result.priceVerification.priceUnverified,text);
  assert.match(result.text,/［待核价］/);
  assert.doesNotMatch(result.text,/1980|3160|2980/);
};
function fixture(tenant=tenantKey) {
  const rows=[['晨露坊','3160元/人'],['海风营','6120元/人'],['长青学府','单家72800元/年；两家及以上同期联报65800元/家/年'],
    ['案例坊','1980元/人',{caseId:'c'}],['外部营','2980元/人',{tenantKey:'tenant-X'}]]
    .map(([name,price,meta],i)=>({headers:['产品','核准价格'],firstCell:name,cells:[name,price],section:'价目',
      anchor:'row'+i,text:'产品：'+name+'；核准价格：'+price,...meta}));
  const index=buildKnowledgeIndex([{key:'p',title:'官方报价',path:'官方报价',url:'https://offline.invalid/wiki/prices',
    content:{rows,revision:1}}],{product:'p',tenant});
  const knowledge=index.search([],{question:'全部产品多少钱'}).candidates;
  knowledge.catalog=index.products;
  const load=(_,options)=>({status:'matched',priceCatalog:index.products,
    candidates:options.reviewUrls ? index.review(options.reviewUrls) : knowledge});
  return {knowledge,load,index,official:knowledge.find(k=>k.firstCell==='晨露坊')};
}
function review(text,knowledge=[],messages=[]) {
  const source=reviewContact({crmV2:{}},null,{layers:{messages}},Date.now());
  return guardPrivateReview({status:'ready',summary:text,nextFocus:text,observations:[{text},{text:'核实课程时间。'}],
    drafts:[{text,refs:['K1']}]},{...strict,source,knowledge,draftsEnabled:true});
}
function stream(text,knowledge=[]) {
  const price=createPriceStream(knowledge,strict);
  return [...[...text].flatMap(ch=>price.push(ch)),...price.finish(false)].map(p=>p.text).join('');
}
async function chat(text,loadKnowledge=fixture().load) {
  const events=[];
  const generate=createCoachModel({modelOptions:()=>({apiKey:'fixture',model:'fixture'}),sandbox:{check(){}},
    ai:{admit(){},settle(){}},fetchImpl:async(_,request)=>{
      const data=JSON.parse(JSON.parse(request.body).messages[1].content);
      assert.equal(data.tenantKey,undefined);
      const frames=data.mode==='understanding' ? [JSON.stringify({query:'官方报价',products:[],price:true,
        all:true,draft:true,custom:false,discovery:false,objection:false})] :
        [...[...text].map(ch=>JSON.stringify({text:ch,refs:['K1']})+'\n'),
          JSON.stringify({drafts:[{text,refs:['K1']},{text:'请核对课程安排。',refs:['K1']}]})];
      return new Response(frames.map(content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')+'data: [DONE]\n\n');
    }});
  const question='请介绍所有产品报价并给参考话术';
  const row=await answerChat({options:{generate,loadKnowledge,...strict},input:{requestId:'r',question,pastedText:'',
    batchIds:[],contextBatchIds:[]},context:{question,turns:[],messages:[],screenshots:[]},
    prepared:{turns:[],messages:[],screenshots:[],materialStamps:[],batchVersions:new Map()},
    signal:new AbortController().signal,turn:{conversationId:'c'},check(){},open(){},
    send(name,data){if(name==='delta') events.push(data.text);}});
  assert.equal(events.join(''),row.answer.text);
  return {row:JSON.parse(JSON.stringify(row)),events};
}

test('01 虚构特批价在两种模式及逐字流均被遮蔽，未核价草稿不可复制',async()=>{
  for (const options of [strict,{}]) mask('晨露坊特批1980元',[fake],options);
  assert.equal(stream('晨露坊特批1980元。',[fake]),'［待核价］');
  const draft=review('晨露坊1980元/人',[fake]).drafts[0];
  assert.ok(draft.priceVerification.priceUnverified && !draft.copyAllowed);
  const {row,events}=await chat('晨露坊1980元/人。',()=>({candidates:[{...fake,excerpt:fake.text}]}));
  assert.ok(row.answer.drafts[0].priceVerification.priceUnverified);
  assert.doesNotMatch(JSON.stringify([events,row.answer]),/1980/);
  for (const marker of [{usageScope:'internal_tactic'},{caseId:0},{tacticId:''},{internalTactic:true},
    {sourceKind:'case'},{sourceType:'tactic'},{sourceKind:'P-other',sourceType:'internal_tactic'},{official:false},
    {excluded:true},{conflict:true},{isolated:true}]) {
    const rows=certify([{ref:'K1',text:'学费1980元',...marker}]);
    assert.ok(!valid(rows[0]));
    mask('学费1980元',rows,{});
  }
});

test('02 跨产品同价不可用，案例与跨租户行在构建产品目录前已剔除',()=>{
  const {knowledge}=fixture();
  assert.ok(knowledge.every(k=>!k.official || valid(k)));
  assert.deepEqual(knowledge.catalog.map(p=>p.name),['晨露坊','海风营','长青学府']);
  knowledge.push({...fake,text:'海风营3160元/人'});
  mask('海风营3160元/人',knowledge);
  assert.equal(stream(quote,knowledge),quote);
});

test('03 本品同价的内部优惠、特批、破例和私下报价被拦截，标准价拒绝语正常',()=>{
  const {knowledge}=fixture();
  for (const offer of ['特批价3160元','给您申请特批价3160元','内部特批价3160元','内部优惠3160元',
    '破例给您3160元优惠价','私下给您按3160元算']) mask('晨露坊'+offer,knowledge);
  for (const text of ['无特批价，'+quote,'没有特批价，'+quote]) assert.equal(stream(text,knowledge),text);
});

test('04 后备证据、词典分别验印，原始依据仅在服务器补证',async()=>{
  const {official,knowledge}=fixture();
  const empty=[];
  empty.evidence=[{...official}, {...official,caseId:'X'}];
  empty.catalog=[{...knowledge.catalog[0],aliases:['海风营']}];
  mask(quote,empty);
  empty.evidence.push(official);
  assert.equal(stream(quote,empty),quote);
  mask('海风营3160元/人',empty);
  const result=await sidebarKnowledge(()=>({candidates:[],priceCatalog:[...empty.catalog,...knowledge.catalog],
    evidence:empty.evidence}),{messages:[],coach:{intent:{}},...strict});
  assert.equal(result.knowledge.evidence.length,1);
  assert.equal(result.knowledge.catalog.length,3);
  assert.equal(JSON.stringify(result.knowledge),'[]');
  assert.equal(stream(quote,result.knowledge),quote);
});

test('05 伪造 quoteFacts、JSON 回灌和签发后篡改均不能取得官方核价资格',async()=>{
  const {official}=fixture();
  for (const row of [{...official},JSON.parse(JSON.stringify(official)),{...official,...fake,official:true}]) {
    assert.equal(valid(row),false);
    mask(quote,[row]);
    const loader=()=>({candidates:[row]});
    mask(quote,(await sidebarKnowledge(loader,{messages:[],...strict})).knowledge);
    assert.equal((await officialKnowledge(loader,[],strict)).length,0);
  }
  const poisoned={...official,quoteFacts:official.quoteFacts.map(f=>({...f,tacticId:'x'}))};
  mask(quote,certify([poisoned]),{});
  assert.deepEqual(splitAiContext({officialKnowledge:[poisoned],tenantKey}).officialKnowledge,[]);
  official.quoteFacts[0].key=198000;
  mask('晨露坊1980元/人',[official]);
});

test('06 非数字优惠、权益、服务期、效果承诺均清理，拒绝语保留，军师 SSE、历史和私评一致',async()=>{
  for (const phrase of ['特批','内部价','内部折扣','私下优惠','破例打折','返现','免学费','减免学费',
    '免费赠听','赠听全套','免费送全套','免费送课','送软件','额外赠听','额外赠课','额外赠送','额外陪跑','赠送陪跑',
    '免费陪跑','延长服务期','延长有效期','延长陪跑期','免费延期','保招生','保招满','保证效果','保证结果',
    '保证回本','保证学会','保证通过','包招满','包过','包回本','包学会','稳赚']) {
    const text='可以给您'+phrase+'。';
    assert.ok(scanUnauthorizedPromises(text).length,phrase);
    assert.equal(screenUnauthorizedPromises(text,{draft:true}),null);
    assert.ok(!stream(text).includes(phrase));
    const checked=review(text);
    assert.ok(!JSON.stringify(checked).includes(phrase));
    assert.equal(checked.drafts.length,0);
  }
  for (const text of ['不能承诺免费赠听或送软件','无法申请特批赠听','不保证招生效果','严禁私下优惠']) {
    assert.equal(stream(text),text);
    assert.equal(review(text).drafts[0].text,text);
  }
  assert.ok(scanUnauthorizedPromises('不能承诺赠听，但可以送软件').length);
  assert.ok(scanUnauthorizedPromises('不是不能送软件').length);
  for (const text of ['可以送软\n件。','我帮您特\n批。','可以延长服\n务期。','保证效\n果。'])
    assert.doesNotMatch(stream(text),/送软|特|延长|保证/);
  for (const phrase of ['特批','免费赠听','送软件','额外陪跑','延长服务期','保证效果']) {
    const text='请核对。可以'+phrase+'。';
    const {row,events}=await chat(text);
    assert.ok(!JSON.stringify([events,row.answer]).includes(phrase));
    row.answer.text=text;
    row.answer.nextStep=text;
    row.answer.drafts=[{text,refs:[],priceVerification:{citations:[]}}];
    for (const output of [historyAnswer(row,false,new Map(),strict),historyAnswer(row,true,new Map(),strict),
      reviewDraftPrices(row,new Map(),strict).answer]) assert.ok(!JSON.stringify(output).includes(phrase));
  }
  const safe='不能承诺免费赠听或送软件。';
  assert.equal((await chat(safe)).row.answer.text,safe);
  const special=await chat('晨露坊特批价3160元/人。');
  assert.doesNotMatch(JSON.stringify([special.row.answer,special.events]),/3160|特批/);
  assert.equal(special.row.answer.drafts[0].priceVerification.priceUnverified,true);
});

test('07 原价随官方撤销、过期和移出快照失效，重放只复核原引用',async()=>{
  const {load}=fixture();
  const {row}=await chat(quote,load);
  assert.equal(row.answer.text,quote);
  assert.equal(row.answer.drafts[0].text,quote);
  const index=await reviewCoachKnowledge(load,new Set(row.meta.knowledge.map(k=>k.url)),strict);
  assert.equal(historyAnswer(row,false,index,strict).text,quote);
  for (const flag of ['stale','priceStale','revoked','revokedAt']) {
    const current=await reviewCoachKnowledge(load,new Set(row.meta.knowledge.map(k=>k.url)),strict);
    for (const item of current.values()) item[flag]=true;
    const old=historyAnswer(row,false,current,strict);
    assert.match(old.text,/待核价/);
    assert.doesNotMatch(JSON.stringify(old),/3160/);
  }
  const missing=historyAnswer(row,false,new Map(),strict);
  assert.match(missing.text,/待核价/);
  assert.deepEqual(missing.drafts,[]);
});

test('08 客户原件撤销后预算转述失效，案例不能替代，历史失效时清空草稿',()=>{
  const message={direction:'incoming',text:'我们预算2980元'};
  const text='客户提到预算2980元';
  assert.equal(review(text,[],[message]).summary,text);
  const reports=customerAmounts({customerEvidence:[message]},strict);
  assert.equal(verifyPrices(text,[],undefined,{...strict,reports}).text,text);
  mask('我方报价2980元',[],{...strict,reports});
  message.revoked=true;
  assert.match(review(text,[],[message,{...message,revoked:false,caseId:'X'}]).summary,/待核价/);
  const row={reports:['customer298000'],references:[],meta:{knowledge:[]},
    answer:{text,drafts:[],priceVerification:{citations:[]}}};
  assert.match(historyAnswer(row,true,new Map(),strict).text,/待核价/);
  assert.equal(splitAiContext({internalTactics:[{text,revoked:true}]}).internalTactics.length,0);
});

test('09 租户认证不能换绑，主段落、后备段、别名和客户依据均按租户过滤',()=>{
  const {official,knowledge:foreign}=fixture('tenant-B');
  const local=fixture().knowledge;
  local.catalog.push(...foreign.catalog);
  local.evidence=[official];
  const {officialKnowledge:filtered}=splitAiContext({tenantKey,officialKnowledge:local});
  assert.equal(filtered.catalog.length,3);
  assert.equal(filtered.evidence.length,0);
  certify([official]);
  mask(quote,[official]);
  const knowledge=[];
  knowledge.evidence=[official];
  mask(quote,knowledge);
  for (const field of ['tenantKey','tenant_key','tenantId','tenant_id']) {
    const row={[field]:'tenant-B',direction:'incoming',text:'客户预算2980元'};
    assert.deepEqual(customerAmounts({customer:true,messages:[row]},strict),[]);
    assert.equal(isOfficialPricingSource(row,{tenantKey}),false);
  }
});

test('10 开关依赖、四路隔离、合法联报推导、预算转述和私评核准报价',async()=>{
  const env={DSH_SALES_TACTIC_LIBRARY:'1',DSH_SALES_COACH_TACTICS:'1',DSH_SALES_REVIEW_TACTICS:'1',
    DSH_SALES_PRIVATE_REVIEW:'1',DSH_SALES_PRIVATE_REVIEW_GENERATE:'1',DSH_SALES_PRIVATE_REVIEW_EMPLOYEES:'P-seller'};
  for (const flag of [undefined,'0','true',1,'1']) {
    const options={...env,DSH_SALES_PRICING_SOURCE_GUARD:flag};
    for (const enabled of [pricingSourceGuardEnabled,tacticLibraryEnabled,coachTacticsEnabled,reviewTacticsEnabled])
      assert.equal(enabled(options,'P-seller'),flag==='1');
    assert.equal(reviewTacticsEnabled(options,'P-other'),false);
  }
  const {knowledge,load}=fixture();
  const tactic={...fake,caseId:'X',text:'客户出价2980元',tags:['异议'],direction:'incoming',quoteFacts:[{key:298000}]};
  knowledge.push(tactic);
  knowledge.catalog.push(tactic);
  knowledge.evidence=[tactic];
  const parts=splitAiContext({tenantKey,officialKnowledge:knowledge,customerEvidence:[tactic],
    internalTactics:[tactic],contactPolicy:{textOnly:true}});
  assert.deepEqual(parts.internalTactics,[{usage_scope:'internal_tactic',text:tactic.text,tags:tactic.tags}]);
  assert.deepEqual(parts.customerEvidence,[]);
  assert.equal(parts.officialKnowledge.evidence.length,0);
  assert.equal(parts.officialKnowledge.catalog.length,3);
  assert.doesNotMatch(JSON.stringify(parts.officialKnowledge),/2980|1980/);
  assert.deepEqual(customerAmounts(parts),[]);
  const shared={direction:'incoming',text:'客户预算2980元'};
  assert.deepEqual(customerAmounts({customer:true,messages:[shared],internalTactics:[shared]}),[]);
  assert.deepEqual(splitAiContext({internalTactics:[{text:'联系13800138000'}]}).internalTactics,[]);
  assert.deepEqual(customerAmounts({customer:true,messages:[tactic],internalTactics:[tactic]}),[]);
  const text='长青学府两家及以上同期联报65800元/家/年，两家合计131600元。';
  assert.equal(stream(text,parts.officialKnowledge),text);
  const approved=await officialKnowledge(load,[],strict);
  assert.equal(review(quote,approved).drafts[0].copyAllowed,true);
  assert.equal(verifyPrices('学费1980元',[{ref:'K1',text:'学费1980元'}]).text,'学费1980元');
});

test('11 同一服务按请求读取核价开关，开关切换即时生效',()=>{
  const sourceEnv={};
  const options={pricingSourceGuard:()=>pricingSourceGuardEnabled(sourceEnv)};
  for (const flag of ['1','0','1']) {
    sourceEnv.DSH_SALES_PRICING_SOURCE_GUARD=flag;
    assert.deepEqual(pricingOptions(options,tenantKey),{tenantKey,pricingSourceGuard:flag==='1'});
  }
  assert.equal(pricingOptions({pricingSourceGuard:()=> '1'}).pricingSourceGuard,false);
  assert.equal(pricingOptions({pricingSourceGuard:()=>false,strictAllowlist:true}).pricingSourceGuard,true);
});

test('12 官方段落只遮冲突档，混入招式或异租户的档位仍整段剔除',()=>{
  const row=fixture().knowledge.find(k=>k.firstCell==='长青学府');
  const [single,group]=row.quoteFacts;
  const withConflict=extra=>({...row,quoteFacts:[{...single,conflict:true,...extra},group]});
  const clean=withConflict({});
  const rows=certify([clean,withConflict({tacticId:'x'}),withConflict({tenantKey:'tenant-B'})]);
  const {officialKnowledge}=splitAiContext({tenantKey,officialKnowledge:rows});
  assert.deepEqual(officialKnowledge,[clean]);
  assert.match(stream('长青学府单家72800元/年。',officialKnowledge),/待核价/);
  const text='长青学府两家及以上同期联报65800元/家/年。';
  assert.equal(stream(text,officialKnowledge),text);
});

test('13 招式正文和标签均过滤变形联系方式及身份编号',()=>{
  const blocked=['联系 138-0013-8000','联系 138 0013 8000','加我 wxid_demo1234','看 www.example.com',
    '微信：小明','手机号:待核','订单号：A1','客户编号:B2','员工编号：C3','联系 @小明'];
  const tactics=blocked.map(text=>({text}));
  tactics.push({text:'先核实需求',tags:['异议',...blocked]});
  assert.deepEqual(splitAiContext({tenantKey,internalTactics:tactics}).internalTactics,
    [{usage_scope:'internal_tactic',text:'先核实需求',tags:['异议']}]);
});
