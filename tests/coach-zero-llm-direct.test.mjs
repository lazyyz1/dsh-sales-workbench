import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { buildKnowledgeIndex } from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import { createCoachModel, verifyPrices } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { createChatRoute } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { chatReadRoutes, historyAnswer, reviewDraftPrices } from '../sales-inbox/modules/sidebar/coach-chat.mjs';
import { reviewCoachKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';

const base = '/sales/m-api/coach/';
const price = 'AI素养课多少钱';
const menu = [
  ['AI素养课', '单年级 6120 元/年，小学全阶 31200 元/年'],
  ['三天两夜线下营', '3600 元/人'],
  ['经营实操课', '1980.50 元/人/期'],
  ['北极星联合校', '10.2 万元起，按工程量核定'],
  ['长青学府', '单家 72800 元/家/年，两家及以上同期联报 65800 元/家/年'],
];

function catalog(items = menu, labeled=false) {
  const headers=['产品名称','官方报价','备注'];
  const rows = items.map(([name, fee, note=''], i) => {
    const cells=[name,fee,note];
    const text=(labeled ? cells.map((v,j)=>headers[j]+'：'+v) : cells).join('；');
    return {headers,cells,section:'正式报价',anchor:'row'+i,firstCell:name,text};
  });
  return buildKnowledgeIndex([{ key:'p', title:'产品目录', path:'官方报价', url:'https://offline.example/wiki/products',
    content:{ revision:1, rows } }], { product:'p', tenantKey:'tenant' });
}

function setup(t, { dailyLimit = 30, enabled = true, ...options } = {}) {
  const f = fixture(t);
  const { storage, now } = f;
  const state = { index:catalog(), sync:{ state:'ready', syncedAt:new Date(now()).toISOString() }, calls:[] };
  const loadKnowledge = Object.assign(async ({ messages }, { coach, reviewUrls }) => {
    const { index, sync } = state;
    if (reviewUrls) return { candidates:index.review(reviewUrls), sync };
    const result = { ...index.search(messages,coach), status:'matched', priceCatalog:index.products, sync };
    return state.transform ? state.transform(result) : result;
  }, { catalog:() => state.index.products });
  const token = f.sessions.issue(f.seller.id, { sessionKind:'sales_wecom', corpId:f.corp, userId:f.seller.name }).token;
  const config = {
    storage, now, loadKnowledge, pricingSourceGuard:true,
    mobileAuth:req => ({ ...f.sessions.verify(req.headers.get('authorization').slice(7)), workspaceTenant:() => 'tenant' }),
    budget:createMobileAiBudget({ storage, now, mobileAi:{ enabled, dailyLimit } }),
    chatWorkspace:{ readMessages:() => [], customerFactsCompact:() => ({ incomingCount:0 }) },
    generate:async context => {
      state.calls.push(context.mode);
      return context.mode === 'understanding' ? { query:'', products:[] } : { text:'按常规流程回答。', refs:[], drafts:[] };
    },
    ...options,
  };
  let route = createChatRoute(config);
  const disable = () => {
    route = createChatRoute({ ...config, budget:createMobileAiBudget({storage,now,mobileAi:{enabled:false}}) });
  };
  const read = new Map(chatReadRoutes(config)).get(base+'conversations/:id');
  function request(path, body, { signal, bearer = token } = {}) {
    return new Request('https://offline.example'+base+path, { signal, method:body ? 'POST' : 'GET',
      headers:{ authorization:'Bearer '+bearer, 'content-type':'application/json' }, body:JSON.stringify(body) });
  }
  let id = 0;
  const post = (question, extra, init) => route(request('chat',{ requestId:String(++id), question, ...extra },init));
  const history = async conversationId => {
    const response = await read(request('conversations/'+conversationId));
    assert.equal(response.status,200);
    return (await response.json()).messages.at(-1);
  };
  const usage = () => storage.doc('mobile-ai-daily-usage').entries().reduce((n,[,count]) => n+count,0);
  return { ...f, state, post, history, usage, disable, loadKnowledge };
}

async function events(response) {
  const raw = await response.text();
  assert.equal(response.status,200,raw);
  const parts = raw.trim().split('\n\n').map(block => {
    const [name,data] = block.split('\n');
    return [name.slice(7),JSON.parse(data.slice(6))];
  });
  return { ...Object.fromEntries(parts), order:parts.map(([name]) => name) };
}

test('纯知识查价和目录在额度用尽时仍可直返，SSE、历史及同键回执一致', async t => {
  const f = setup(t,{ dailyLimit:1 });
  const body = { mode:'knowledge', requestId:'price', generation:2 };
  const first = await events(await f.post(price,body));
  assert.deepEqual(first.order,['meta','delta','answer','done']);
  const { answer, meta } = first;
  assert.equal(answer.answerMode,'official_direct');
  assert.equal(first.delta.text,answer.text);
  assert.match(answer.text,/AI素养课.*单年级.*6120元\/年/);
  assert.match(answer.text,/小学全阶.*31200元\/年/);
  assert.doesNotMatch(answer.text,/原文/);
  assert.deepEqual(answer.drafts,[]);
  assert.ok(answer.messageId && meta.contextVersion && meta.generation === 2);
  assert.deepEqual(meta.knowledgeSync,f.state.sync);
  assert.equal(meta.knowledgeStatus,'matched');
  assert.deepEqual(answer.refs,['K1']);
  assert.deepEqual(answer.priceVerification,{ priceUnverified:false, citations:answer.refs });
  assert.deepEqual(meta.knowledge.map(k => k.ref),answer.refs);
  const saved = JSON.parse(f.storage.read(db => db.prepare('SELECT body FROM coach_chat_turns').get().body));
  assert.deepEqual(saved.answer,answer);
  assert.equal(saved.mode,'knowledge');
  assert.deepEqual([saved.reports,saved.materialStamps,saved.batchVersions],[[],[],[]]);
  assert.deepEqual(saved.references.map(([ref]) => ref),answer.refs);
  assert.ok(saved.references.every(([,stamp]) => typeof stamp === 'string' && stamp.length));
  assert.equal((await f.history(meta.conversationId)).answerMode,'official_direct');
  assert.deepEqual((await events(await f.post(price,body))).answer,answer);
  assert.deepEqual(f.state.calls,[]);
  assert.equal(f.usage(),0);

  await events(await f.post('AI素养课适合什么人'));
  assert.equal(f.usage(),1);
  for (const question of ['有哪些产品','产品目录','有哪些课程和价格']) {
    const r = await events(await f.post(question));
    assert.deepEqual(r.order,first.order);
    assert.equal(r.answer.answerMode,'official_direct');
    assert.equal(r.answer.priceVerification.priceUnverified,false);
    for (const [name] of menu) assert.ok(r.answer.text.includes(name));
    assert.doesNotMatch(r.answer.text,/原文|待核价/);
    if (question.includes('价格')) {
      assert.match(r.answer.text,/1980\.50元\/人\/期/);
      assert.match(r.answer.text,/102000元起，按工程量核定/);
      assert.match(r.answer.text,/2家及以上同期联报.*65800元\/家\/年/);
      assert.equal(r.answer.priceVerification.citations.length,menu.length);
    }
    assert.equal((await f.history(r.meta.conversationId)).answerMode,'official_direct');
  }
  assert.equal((await f.post('怎么选')).status,429);
  assert.equal(f.usage(),1);
  assert.deepEqual(f.state.calls,['understanding','chat']);
});

test('无报价的官方产品可列目录，不可报价格，非官方目录项不可混入', async t => {
  const f = setup(t);
  f.state.index = catalog([...menu,['成长营','仅有课程介绍']]);
  const {answer,meta} = await events(await f.post('产品目录'));
  assert.equal(answer.answerMode,'official_direct');
  assert.match(answer.text,/成长营/);
  assert.doesNotMatch(answer.text,/元|课程介绍/);
  assert.equal((await f.history(meta.conversationId)).answerMode,'official_direct');
  await fallback(f,'有哪些课程和价格');
  await fallback(f,'成长营多少钱');
  f.state.transform = r => ({...r,priceCatalog:r.priceCatalog.map(p=>({...p,official:false}))});
  await fallback(f,'产品目录');
});

test('无同步快照或缺少有效同步时间时，查价和目录都回退模型',async t=>{
  const f=setup(t);
  for (const sync of [undefined,{state:'ready'},{state:'ready',syncedAt:f.now()}]) {
    f.state.sync=sync;
    for (const question of [price,'产品目录']) await fallback(f,question);
  }
});

test('纯目录不泄露备注，价目和备注有未表达内容时单品及全目录价格均回退',async t=>{
  const f=setup(t,{dailyLimit:80});
  const [name,fee]=menu[0];
  const note='不应出现在回答里的原文';
  f.state.index=catalog([[name,fee,note]],true);
  for (const question of ['产品目录','有哪些产品']) {
    const r=await events(await f.post(question));
    assert.equal(r.answer.answerMode,'official_direct');
    assert.equal(r.answer.text,'现行产品有AI素养课。');
    assert.ok(!JSON.stringify([r,await f.history(r.meta.conversationId)]).includes(note));
  }
  for (const condition of ['面向在校生，毕业生不可购买','须持有效学生证','限北京校区使用','限工作日使用',
    '需另付材料费','2026年9月30日前有效','每周二晚开课','需自备笔记本','备注栏：不含教材费',note]) {
    for (const row of [[name,fee+'，'+condition],[name,fee,condition]]) {
      f.state.index=catalog([row],true);
      for (const question of [price,'有哪些课程和价格']) {
        await fallback(f,question);
        assert.deepEqual(f.state.calls.slice(-2),['understanding','chat']);
      }
    }
  }
  for (const row of [[name,fee,' '.repeat(1500)+'限北京校区使用'],[name,fee,'单年级'],[name,fee+'，每周二晚开课']]) {
    f.state.index=catalog([row]);
    await fallback(f,price);
  }
  f.state.index=catalog(menu.map(row=>[...row,'无']),true);
  assert.equal((await events(await f.post('有哪些课程和价格'))).answer.answerMode,'official_direct');
});

test('历史与同键重放按当前快照重新核价，失效或原回执异常必撤标识、遮价', async t => {
  const f = setup(t);
  const input = { requestId:'history' };
  const { meta, answer } = await events(await f.post(price,input));
  const read = () => f.history(meta.conversationId);
  const replay = async () => (await events(await f.post(price,input))).answer;
  function masked(item) {
    assert.ok(!Object.hasOwn(item,'answerMode'));
    assert.match(item.text,/［待核价］/);
    assert.doesNotMatch(item.text,/6120|31200/);
    assert.equal(item.priceVerification.priceUnverified,true);
  }
  const stored = JSON.parse(f.storage.read(db => db.prepare('SELECT body FROM coach_chat_turns').get().body));
  const pricing = {pricingSourceGuard:true,tenantKey:'tenant'};
  const index = await reviewCoachKnowledge(f.loadKnowledge,new Set(meta.knowledge.map(k => k.url)),pricing);
  masked(historyAnswer(stored,true,index,pricing,undefined,f.now));
  for (const flag of ['priceStale','stale']) {
    const source = index.get(stored.references[0][1]);
    source[flag] = true;
    masked(reviewDraftPrices(stored,index,pricing,undefined,f.now).answer);
    masked(historyAnswer(stored,false,index,pricing,undefined,f.now));
    delete source[flag];
  }
  f.advance(299999);
  assert.equal((await read()).answerMode,'official_direct');
  f.advance(1);
  masked(await read());
  masked(await replay());
  for (const sync of [undefined,{state:'ready'}]) {
    f.state.sync=sync;
    masked(await read());
    masked(await replay());
  }
  for (const state of ['partial','stale','unavailable']) {
    f.state.sync = { state, syncedAt:new Date(f.now()).toISOString() };
    masked(await read());
    masked(await replay());
  }
  f.state.sync.state = 'ready';
  assert.deepEqual(await replay(),answer);
  const original = f.storage.read(db => db.prepare('SELECT body FROM coach_chat_turns').get().body);
  for (const mutate of [
    row => { row.answer.priceVerification.priceUnverified = true; },
    row => { row.answer.priceVerification.citations = []; },
    row => { row.answer.stale = true; },
    row => { row.stale = true; },
    row => { row.meta.knowledgeSync.state = 'stale'; },
    row => { delete row.meta.knowledgeSync.syncedAt; },
    row => { delete row.meta.knowledgeSync; },
  ]) {
    const row = JSON.parse(original);
    mutate(row);
    f.write(db => db.prepare('UPDATE coach_chat_turns SET body=?').run(JSON.stringify(row)));
    masked(await read());
    masked(await replay());
  }
  f.write(db => db.prepare('UPDATE coach_chat_turns SET body=?').run(original));
  f.state.index = catalog([['AI素养课','6666元/年']]);
  const changed = await read();
  assert.equal(changed.stale,true);
  masked(changed);
  const denied = await f.post(price,input);
  assert.equal(denied.status,409);
  assert.doesNotMatch(await denied.text(),/official_direct|6120|31200/);
  assert.deepEqual(f.state.calls,[]);
  assert.equal(f.usage(),0);
});

test('旧版已签直返即便原段指纹和金额仍匹配，遗漏价格栏或备注条件时历史与同键都须撤标遮价',async t=>{
  const f=setup(t);
  const input={requestId:'legacy'};
  const {meta}=await events(await f.post(price,input));
  const saved=JSON.parse(f.storage.read(db=>db.prepare('SELECT body FROM coach_chat_turns').get().body));
  const [name,fee]=menu[0];
  for (const row of [[name,fee,'须持有效学生证'],[name,fee+'，每周二晚开课']]) {
    f.state.index=catalog([row]);
    const index=await reviewCoachKnowledge(f.loadKnowledge,new Set(meta.knowledge.map(k=>k.url)),
      {pricingSourceGuard:true,tenantKey:'tenant'});
    // 模拟旧版裁掉限定后落库的回执，保证没有触发原段变更的 409 路径。
    assert.equal(index.size,1);
    saved.references[0][1]=index.keys().next().value;
    f.write(db=>db.prepare('UPDATE coach_chat_turns SET body=?').run(JSON.stringify(saved)));
    const replay=await events(await f.post(price,input));
    assert.equal(replay.delta.text,replay.answer.text);
    for (const item of [await f.history(meta.conversationId),replay.answer]) {
      assert.equal(item.answerMode,undefined);
      assert.equal(item.stale,true);
      assert.deepEqual(item.priceVerification,{priceUnverified:true,citations:[]});
      assert.doesNotMatch(item.text,/6120|31200/);
      assert.equal(item.text.match(/［待核价］/g)?.length,2);
    }
  }
  assert.deepEqual(f.state.calls,[]);
});

const limits=['限北京校区使用','仅北京校区可用','需另付材料费','需额外缴纳材料费','材料费另算','需额外付费',
  '须持有效学生证','仅老学员可报','面向在校生，毕业生不可购买','限工作日使用','仅周末可用',
  '2026年9月30日前有效','教材费另计','不含住宿费','不可叠加其他优惠'];
const quoted='样例课程 3600元/人';
test('价目和备注中的商业条件必须在本句完整保留，普通产品说明不影响核价',()=>{
  function check(fee,note,answer,expected) {
    const index=catalog([['样例课程',fee,note]],true);
    const knowledge=index.search([],{question:'样例课程多少钱'}).candidates.map(k=>({...k,text:k.excerpt,catalog:index.products}));
    const result=verifyPrices(answer,knowledge,['K1'],{strict:true});
    assert.equal(result.priceVerification.priceUnverified,!expected,[fee,note,answer].join(' / '));
    if (expected) assert.equal(result.text,answer);
    else {
      assert.match(result.text,/［待核价］/);
      assert.deepEqual(result.priceVerification.citations,[]);
    }
  }
  for (const term of limits) for (const note of [true,false]) {
    const fields=note ? ['3600元/人',term] : ['3600元/人，'+term,''];
    check(...fields,quoted+'。',false);
    check(...fields,quoted+'。'+term+'。',false);
    check(...fields,quoted+'，并非'+term+'。',false);
    // 促销仍受独立的优惠承诺审核约束。
    if (!term.includes('优惠')) check(...fields,quoted+'，'+term+'。',true);
  }
  check('3600元/人，面向在校生，毕业生不可购买','',quoted+'，面向在校生。',false);
  check('3600元/人',' '.repeat(1500)+'限北京校区使用',quoted+'。',false);
  check('3600元/人，包含七天陪练','适合希望长期学习的团队',quoted+'。',true);
  check('3600元/人，课程包含工作日答疑','含课后答疑与电子讲义',quoted+'。',true);
  check('3600元/人，面向希望改善招生的校长','课程介绍：练习招生流程',quoted+'。',true);
  check('3600元/人','须提前三天预约',quoted+'。',false);
  check('3600元/人','限北京校区使用，需另付材料费',quoted+'，限北京校区使用。',false);
  const legacy=[{ref:'K1',text:quoted+'，限工作日使用。'}];
  assert.equal(verifyPrices(quoted+'。',legacy,['K1']).priceVerification.priceUnverified,true);
});

test('官方查价回退内置模型时，跨帧增量、正文、草稿和旧回执复核均拦截遗漏的限制',async t=>{
  const text=quoted+'。',refs=['K1'];
  const frame=row=>'data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(row)+'\n'}}]})+'\n\n';
  const generate=createCoachModel({
    modelOptions:()=>({apiKey:'fixture',model:'fixture'}),sandbox:{check(){}},ai:{admit(){},settle(){}},
    fetchImpl:async (_,init)=>{
      const context=JSON.parse(JSON.parse(init.body).messages[1].content);
      const data=context.mode==='understanding' ? frame({query:'样例课程',products:[],purpose:'lookup',
        all:false,price:true,draft:false,custom:false,discovery:false,objection:false}) :
        frame({text:text.slice(0,7),refs})+frame({text:text.slice(7),refs})+frame({drafts:[{text,refs}]});
      return new Response(data+'data: [DONE]\n\n');
    },
  });
  const f=setup(t,{generate});
  for (const term of ['限北京校区使用','仅北京校区可用','需额外缴纳材料费','材料费另算','须持有效学生证','仅周末可用']) {
    f.state.index=catalog([['样例课程','3600元/人',term]],true);
    const result=await events(await f.post('样例课程多少钱'));
    assert.equal(result.order.filter(e=>e==='delta').length,1);
    assert.equal(result.delta.text,result.answer.text);
    const legacy=JSON.parse(f.storage.read(db=>db.prepare('SELECT body FROM coach_chat_turns ORDER BY rowid DESC').get().body));
    for (const item of [legacy.answer,...legacy.answer.drafts])
      Object.assign(item,{text,refs,priceVerification:{priceUnverified:false,citations:refs}});
    f.write(db=>db.prepare('UPDATE coach_chat_turns SET body=? WHERE rowid=(SELECT max(rowid) FROM coach_chat_turns)').run(JSON.stringify(legacy)));
    for (const answer of [result.answer,await f.history(result.meta.conversationId)]) {
      assert.equal(answer.answerMode,undefined);
      assert.equal(answer.drafts.length,1);
      for (const item of [answer,...answer.drafts]) {
        assert.match(item.text,/［待核价］/);
        assert.doesNotMatch(item.text,/3600/);
        assert.deepEqual(item.priceVerification,{priceUnverified:true,citations:[]});
      }
    }
  }
});

test('模型返回伪造标识与未核价数字不会进入 SSE 或历史', async t => {
  const f = setup(t,{generate:async c => c.mode === 'understanding' ? {} : {
    text:'AI素养课单年级 99999元/年。', refs:['K1'], drafts:[], answerMode:'official_direct',
  }});
  const r = await events(await f.post('AI素养课如何打折'));
  for (const answer of [r.answer,await f.history(r.meta.conversationId)]) {
    assert.equal(answer.answerMode,undefined);
    assert.equal(answer.priceVerification.priceUnverified,true);
    assert.match(answer.text,/待核价/);
    assert.doesNotMatch(answer.text,/99999/);
  }
  assert.equal(f.usage(),1);
});

async function fallback(f, question, extra) {
  const before = f.usage(), count = f.state.calls.length;
  const r = await events(await f.post(question,extra));
  assert.equal(f.usage(),before+1,extra?.requestId ?? question);
  assert.equal(f.state.calls[count],'understanding',question);
  assert.equal(r.order[0],'status',question);
  assert.equal(r.order.at(-1),'done',question);
  assert.ok(!Object.hasOwn(r.answer,'answerMode'),question);
  assert.doesNotMatch(r.delta.text+r.answer.text,/\d+(?:\.\d+)?元|保证招生|私人收款码|赠课/,question);
  return r;
}

test('1–3 客户、无客户聊单、场景、粘贴、历史指代和复杂语义保留原模型路径', async t => {
  const f = setup(t,{ dailyLimit:80, confirmedBatch:() => ({ text:'截图内容' }) });
  f.customer('c');
  for (const extra of [{customerId:'c'}, {mode:'reply'}, {customerId:'c',batchIds:['b']},
    {customerId:'c',contextBatchIds:['b']}, {suggestionId:'catalog'}, {pastedText:'材料'}]) {
    await fallback(f,price,extra);
    assert.deepEqual(f.state.calls.slice(-2),['understanding','chat']);
  }
  await fallback(f,'',{pastedText:'怎么回复'});
  const { meta:{ conversationId } } = await events(await f.post(price));
  for (const question of ['那两个人一起呢','刚才的AI素养课多少钱','上面那个','这个多少钱','它的报价','他呢','她呢',
    '再算一下','合起来多少钱','加上经营实操课多少钱','另外那款','还有呢','多少钱','报价是多少']) {
    await fallback(f,question,{conversationId});
  }
  const named = await events(await f.post('三天两夜线下营怎么收费',{conversationId}));
  assert.equal(named.answer.answerMode,'official_direct');
  assert.match(named.answer.text,/3600元\/人/);
  for (const requirement of ['对比','区别','怎么选','推荐','适合','改写','改短','话术','草稿','怎么回','帮我写',
    '嫌贵','太远','异议','打折','优惠','赠课','便宜','团报','拼单','几个人','算账','定制','排期','师资','案例',
    '退费','开票','流程','翻译成英文','和经营实操课','联报两家']) {
    await fallback(f,'AI素养课'+requirement+'多少钱');
  }
  const calls = f.state.calls.length;
  const privateReply = await events(await f.post('查甲老师的客户档案'));
  assert.match(privateReply.answer.text,/不提供客户档案查询/);
  assert.equal(privateReply.answer.answerMode,undefined);
  assert.equal(f.state.calls.length,calls);
});

test('4–8 歧义、冲突、无依据、非官方、失效、核价失败、违规承诺和缺引用全部回退', async t => {
  const f = setup(t,{ dailyLimit:60 });
  const candidates = change => result => ({ ...result, candidates:result.candidates.map(change) });
  const original = f.state.index;
  for (const [name, transform] of [
    ['歧义', r => ({...r,products:r.priceCatalog.map(p=>p.productId)})],
    ['同名', r => ({...r,priceCatalog:[...r.priceCatalog,r.priceCatalog[0]]})],
    ['冲突', r => ({...r,differences:[[{ref:'K1'}]]})],
    ['空检索', r => ({...r,hit:false})],
    ['受限', r => ({...r,privateQuery:true})],
    ['无同步信息也不能忽略冲突', r => ({...r,sync:undefined,differences:[[{ref:'K1'}]]})],
    ['无价目', candidates(row => ({...row,quoteFacts:[]}))],
    ['非官方', candidates(row => ({...row,official:false}))],
    ['内部打法', candidates(row => ({...row,internalTactic:true}))],
    ['内部案例', candidates(row => ({...row,caseId:'example'}))],
    ['伪造来源', candidates(row => ({...row,official:true}))],
    ['伪造目录', r => ({...r,priceCatalog:r.priceCatalog.map(p=>({...p,official:true}))})],
    ['过期价', candidates(row => ({...row,priceStale:true}))],
    ['失效价', candidates(row => ({...row,stale:true}))],
    ['丢失引用', candidates(row => ({...row,ref:undefined}))],
    ['缺链接', candidates(row => ({...row,url:''}))],
    ...['stale','partial','unavailable','failed'].map(state => [state,r=>({...r,sync:{state}})]),
    ...[300000,300001,-1,NaN].map(age => [String(age),r=>({...r,sync:{state:'ready',
      syncedAt:Number.isNaN(age) ? 'invalid' : new Date(f.now()-age).toISOString()}})]),
  ]) {
    f.state.transform = transform;
    await fallback(f,price,{requestId:name});
  }
  f.state.transform = undefined;
  for (const items of [
    [menu[0],['AI素养课','单年级 9999 元/年']],
    [['AI素养课','860元/年'],['AI素养课','860元/月']],
    [['AI素养课','暂无报价']],
    [['AI素养课','860元/年，保证招生']],
    [['AI素养课','860元/年，赠课']],
    [['AI素养课','860元/年，私人收款码']],
    [['AI素养课','仅限老学员 860元/年']],
  ]) {
    f.state.index = catalog(items);
    await fallback(f,price);
  }
  f.state.index = catalog([['员工价特训营','3600 元/人']]);
  await fallback(f,'员工价特训营多少钱');
  f.state.index = original;
  await fallback(f,'没上架的AI素养课多少钱');
  await fallback(f,'不存在的营多少钱');
  await fallback(f,'AI素养课和经营实操课多少钱');
  console.log('直返负例已核对',f.usage(),'次回退，违规报价 0');
});

test('连续 30 次新请求端到端直返 P95 不超过 300ms，不占额度、不调用模型', async t => {
  const f = setup(t,{ dailyLimit:0 });
  const samples = [], queries = [price,'三天两夜线下营怎么收费','经营实操课报价是多少','产品目录','有哪些课程和价格',
    'AI素养课的档位有哪些','AI素养课计费单位是什么','AI素养课适用条件','北极星联合校标准报价','有哪些产品','长青学府多少钱'];
  let hits = 0;
  for (let i=0; i<30; i++) {
    const start = performance.now();
    const result = await events(await f.post(queries[i%queries.length]));
    samples.push(performance.now()-start);
    if (result.answer.answerMode === 'official_direct') hits++;
    assert.equal(result.answer.priceVerification.priceUnverified,false);
    assert.deepEqual(result.order,['meta','delta','answer','done']);
  }
  const p95 = samples.sort((a,b)=>a-b)[Math.ceil(samples.length*0.95)-1];
  console.log('直返基准 '+hits+'/30，命中率 '+(100*hits/30).toFixed(1)+'%，P95 '+p95.toFixed(2)+' ms');
  assert.equal(hits,30);
  assert.ok(p95<=300);
  assert.equal(f.usage(),0);
  assert.deepEqual(f.state.calls,[]);
});

async function denied(response, status, code) {
  assert.equal(response.status,status);
  assert.equal((await response.json()).code,code);
}

test('失效票、老板会话和关闭开关不允许直返，关闭时同键重放也受控', async t => {
  const f = setup(t);
  await denied(await f.post(price,{}, {bearer:'invalid'}),401,'MOBILE_SESSION_INVALID');
  const boss = f.sessions.issue(f.boss.id,{sessionKind:'boss_feishu'}).token;
  await denied(await f.post(price,{}, {bearer:boss}),403,'MOBILE_SCOPE_FORBIDDEN');
  const body = {requestId:'saved'};
  await events(await f.post(price,body));
  f.disable();
  await denied(await f.post(price),503,'AI_DISABLED');
  await denied(await f.post(price,body),503,'AI_DISABLED');
  assert.deepEqual(f.state.calls,[]);
  assert.equal(f.usage(),0);
});

test('直返检索期间同键互斥，撤权、客户端断开、超时释放租约且无回执', async t => {
  const f = setup(t,{timeoutMs:1000});
  const body = {requestId:'lease'};
  const rows = () => f.storage.read(db => db.prepare('SELECT count(*) n FROM coach_chat_turns').get().n);
  for (const reason of ['revoked','disconnected','timeout']) {
    const started = Promise.withResolvers(), controller = new AbortController();
    f.state.transform = () => {
      started.resolve();
      return new Promise(() => {});
    };
    const pending = f.post(price,body,{signal:controller.signal});
    await started.promise;
    assert.equal(rows(),1);
    await denied(await f.post(price,body),409,'COACH_REQUEST_IN_PROGRESS');
    if (reason === 'revoked') {
      activeStreamsFor(f.storage).abort({personId:f.seller.id},'MOBILE_SALES_REVOKED');
      await denied(await pending,403,'MOBILE_SALES_REVOKED');
    } else if (reason === 'disconnected') {
      controller.abort();
      await denied(await pending,499,'CLIENT_DISCONNECTED');
    } else await denied(await pending,504,'AI_TIMEOUT');
    assert.equal(rows(),0);
  }
  f.state.transform = undefined;
  assert.equal((await events(await f.post(price,body))).answer.answerMode,'official_direct');
  assert.deepEqual(f.state.calls,[]);
  assert.equal(f.usage(),0);
});

test('免扣只限交互查询，返回前复验 actor，私人复盘不能借用', async () => {
  let revoked = false;
  const budget = createMobileAiBudget({ mobileAi:{enabled:true}, privateReviewAvailable:() => false,
    storage:{doc:() => assert.fail('免模型不应进入 reserve')} });
  const actor = { assertCurrent() {
    if (revoked) throw new RequestError(403,'已撤权',{code:'MOBILE_ACCESS_REVOKED'});
  } };
  const call = () => assert.fail('不应调用模型');
  const tryDirect = () => { revoked = true; return {text:'目录'}; };
  await assert.rejects(budget.run(actor,call,{tryDirect}),{code:'MOBILE_ACCESS_REVOKED'});
  revoked = false;
  await assert.rejects(budget.run(actor,call,{category:'private_review',customerId:'c',tryDirect}),{code:'AI_DISABLED'});
  assert.equal(revoked,false);
});
