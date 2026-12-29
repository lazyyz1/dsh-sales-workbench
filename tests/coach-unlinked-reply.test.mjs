import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { setup, openOffice, login, send, check, origin } from './fixtures/boss-gateway.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { dailyPreview } from '../sales-inbox/daily-metrics.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { createCoachScreenshotRoute, createChatRoute, coachScreenshotRouteSpec } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { salesCoachScreenshotPath as path, COACH_SCREENSHOT_MAX_BYTES as limit } from '../sales-inbox/modules/sidebar/coach-upload.mjs';
import { chatReadRoutes } from '../sales-inbox/modules/sidebar/coach-chat.mjs';
import { certifyOfficialKnowledge } from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';
import { createCoachModel } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { applyDistilledCandidate } from '../sales-inbox/modules/playbook/distiller.mjs';
import { saveCase, reviewCase } from '../sales-inbox/modules/tactics/index.mjs';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const jpg = Buffer.from('ffd8ffe000104a464946000101010048', 'hex');
const webp = Buffer.from('RIFF1234WEBPVP8 ');
const url = 'https://fixture.invalid' + path;
const sample = { t:'测试对象', m:[['i','想了解课程安排'],['o','您好'],['u','好的','昨天 09:20']] };
const transcript = '[聊天对象：测试对象]\n客户：想了解课程安排\n我方：您好\n[昨天 09:20] 方向不明：好的';
const vlm = (parsed = sample) => Response.json({ choices:[{message:{content:JSON.stringify(parsed)}}] });

function direct(parse, overrides = {}) {
  const identity = { actor:{tenantId:'T',assertCurrent() {}}, person:{id:'sales'}, workspaceTenant:()=>'T',
    session:{sessionKind:'sales_wecom',tokenHash:'hash'} };
  const route = createCoachScreenshotRoute({ mobileAuth:()=>identity, screenshotVlm:{parse}, ...overrides });
  return (body = png, type = 'image/png', suffix = '', method = 'POST') =>
    route(new Request(url+suffix, {method, headers:{'content-type':type}, ...(method !== 'GET' && {body})}));
}

async function expect(response, status, code) {
  const result = await response;
  const data = await result.json();
  assert.equal(result.status, status, JSON.stringify(data));
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  if (code) assert.equal(data.code, code);
  return data;
}

test('临时识别只透传支持的魔数与 MIME，过滤额外字段，按码点截断，所有结果清零', async () => {
  assert.deepEqual(coachScreenshotRouteSpec, {path:'/sales/m-api/coach/screenshot-ocr',kind:'exact',
    transport:'web', access:'team',bodyLimit:6*1024*1024});
  let captured, mime, result;
  const call = direct(({buffer,mimeType},signal,meta) => {
    assert.deepEqual(meta,{kind:'coach-ephemeral'});
    assert.equal(signal.aborted,false);
    assert.ok(buffer.some(Boolean));
    captured = buffer;
    mime = mimeType;
    return result;
  });
  result = {messages:[{direction:'incoming',text:'😀'.repeat(6200),time:'今天',secret:'private'}]};
  for (const [body,type,normalized] of [[png,'image/png','image/png'],[jpg,'IMAGE/JPG; charset=binary','image/jpeg'],
    [jpg,'image/jpeg','image/jpeg'],[webp,'image/webp','image/webp']]) {
    const data = await expect(call(body,type),200);
    assert.equal(mime,normalized);
    assert.equal(data.text,'[今天] 客户：'+'😀'.repeat(5992));
    assert.equal(data.title,'');
    assert.equal(data.messages[0].secret,undefined);
    assert.ok(captured.every(byte => !byte));
  }
  result = {messages:[]};
  const empty = await expect(call(),422,'COACH_SCREENSHOT_EMPTY');
  assert.equal(empty.error,'未在截图中识别到聊天文字，请换一张清晰的对话截图');
  assert.ok(captured.every(byte => !byte));
  const failure = direct(({buffer}) => { captured = buffer; throw Error('offline'); });
  await assert.rejects(failure(),/offline/);
  assert.ok(captured.every(byte => !byte));
});

test('格式错误、空图、错误声明、错误方法与参数均不调用模型', async () => {
  const call = direct(()=>assert.fail('unexpected OCR'));
  for (const [body,type] of [[Buffer.alloc(0)],[png.subarray(0,15)],[jpg,'image/png'],[png,'image/jpeg'],
    [Buffer.from('RIFF1234xxxxVP8 '),'image/webp'],[Buffer.from('xxxx1234WEBPVP8 '),'image/webp'],[Buffer.alloc(20)]])
    await expect(call(body,type),400,'COACH_SCREENSHOT_INVALID_IMAGE');
  await expect(call(png,'image/gif'),415,'UNSUPPORTED_MEDIA_TYPE');
  await expect(call(png,'image/png','?customerId=1'),400,'INVALID_ARGUMENT');
  await expect(call(png,'image/png','','GET'),405,'METHOD_NOT_ALLOWED');
});

test('按租户与员工滚动限频，校验解析前后的令牌及资格，撤权丢弃输出', async () => {
  let at = 0, tenant = 'T', person = 'A', hash = 'first', calls = 0, checks = 0, captured;
  const call = direct(({buffer}) => {
    captured=buffer;
    if (++calls === 16) hash='revoked';
    return {messages:[{direction:'unknown',text:'临时文字'}]};
  },{now:()=>at,mobileAuth:()=>({workspaceTenant:()=>tenant,person:{id:person},
    actor:{tenantId:tenant,assertCurrent(){checks++;}},session:{sessionKind:'sales_feishu',tokenHash:hash}})});
  for (let i=0;i<12;i++) { at=i*100; await expect(call(),200); }
  assert.equal(checks,24);
  await expect(call(),429,'RATE_LIMITED');
  tenant='U'; await expect(call(),200);
  tenant='T'; person='B'; await expect(call(),200);
  person='A'; at=60000; await expect(call(),200);
  await expect(call(),429,'RATE_LIMITED');
  at+=100;
  const denied = await expect(call(),403,'MOBILE_SCOPE_FORBIDDEN');
  assert.doesNotMatch(JSON.stringify(denied),/临时文字/);
  assert.ok(captured.every(byte=>!byte));
});

test('桌面父会话、工作台租户或在职授权在途变化，清零并拒绝返回结果', async () => {
  for (const change of ['parent','tenant','actor']) {
    let revoked=false, captured, checks=0;
    const call=direct(({buffer})=>{
      captured=buffer;
      revoked=true;
      return {messages:[{direction:'incoming',text:'不可返回'}]};
    },{
      mobileAuth:()=>({workspaceTenant:()=>revoked && change==='tenant'?'U':'T',person:{id:'A'},
        actor:{tenantId:'T',assertCurrent(){if (revoked && change==='actor') throw Error('removed');}},
        session:{sessionKind:'sales_pc',tokenHash:'token'}}),
      matchesDesktopLogin(){checks++;return !revoked || change!=='parent';},
    });
    const data=await expect(call(),403,'MOBILE_SCOPE_FORBIDDEN');
    assert.equal(checks,3);
    assert.doesNotMatch(JSON.stringify(data),/不可返回/);
    assert.ok(captured.every(byte=>!byte));
  }
});

test('真实 Core 与模拟 VLM 不改 SQLite、客户、证据、磁盘文件、有效沟通与电话，仍检查模型额度', async t => {
  let calls=0;
  const f=fixture(t,{modelQuota:1,screenshotFetch:(_url,init)=>{
    calls++;
    const content=JSON.parse(init.body).messages[0].content;
    assert.equal(content[1].image_url.url,'data:image/png;base64,'+png.toString('base64'));
    return vlm();
  }});
  f.customer('unchanged');
  const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  const call=()=>f.core.routes.get(path)(new Request(url,{method:'POST',body:png,
    headers:{authorization:'Bearer '+token,'content-type':'image/png'}}));
  const db=f.storage.open();
  createEvidenceStore(db,{now:f.now});
  function snapshot() {
    const lead=f.storage.getCustomer('unchanged').body;
    const recordings=db.prepare('SELECT body FROM phone_recordings').all();
    const {totals}=dailyPreview({date:'2026-12-10',window:{start:f.now()-1000,end:f.now()+1000},
      people:[f.seller],leads:[lead],recordings:()=>recordings});
    return {lead,recordings,phone:totals.phoneCalls,effective:totals.communicationConfirmed,
      evidence:db.prepare('SELECT count(*) n FROM evidence_messages').get().n,
      files:readdirSync(f.folder,{recursive:true}).sort(),
      changes:db.prepare('SELECT total_changes() AS writes,data_version FROM pragma_data_version').get()};
  }
  const before=snapshot();
  assert.deepEqual(await expect(call(),200),{schemaVersion:1,title:sample.t,messageCount:3,text:transcript,
    messages:[{direction:'incoming',text:'想了解课程安排'},{direction:'outgoing',text:'您好'},
      {direction:'unknown',text:'好的',time:'昨天 09:20'}]});
  await expect(call(),429,'MODEL_LIMIT');
  assert.equal(calls,1);
  assert.deepEqual(snapshot(),before);
});

async function gateways(t) {
  let calls=0, revoke=false;
  const f=await setup(t,{team:true,screenshotVlm:{apiBaseUrl:'https://offline.invalid',apiKey:'fixture',model:'fixture'},
    fetchImpl:(_url,init)=>{
      calls++;
      if (revoke) f.storage.transaction(()=>f.storage.read(db=>
        db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(seller.id)));
      const image=JSON.parse(init.body).messages[0].content[1].image_url.url;
      assert.match(image,/^data:image\/(png|jpeg|webp);base64,/);
      return vlm();
    }});
  const office=await openOffice(f);
  const seller=f.accounts.directory.login({userId:'seller',name:'seller',appId:'app',tenantKey:'tenant',openId:'ou_seller'});
  f.office.employeeRoles[seller.id]={sales:'sales'};
  f.office.salesGovernance={tenantKey:'tenant'};
  f.office.singleReception={enabled:true,employeeIds:[seller.id]};
  const cookie=login(f.accounts,'seller');
  const sessions=createMobileSessions({accounts:f.accounts,storage:f.storage,now:f.now});
  const pc=sessions.issue(seller.id,{sessionKind:'sales_pc',origin:'pc',parentToken:cookie.split('=')[1],
    pcSessionKey:f.accounts.teamSession(cookie,'app','tenant').key}).token;
  const phone=sessions.issue(seller.id,{sessionKind:'sales_feishu'}).token;
  function call(token,{base=token===pc?office.url:f.teamUrl,loginCookie=token===pc?cookie:null,
    body=png,type='image/png',chunked=false,headers={},suffix=''}={}) {
    return send(base,path+suffix,loginCookie,{method:'POST',body,chunked,headers:{
      ...(base!==f.service.origin && {host:new URL(origin).host,origin}),
      authorization:'Bearer '+token,'content-type':type,'x-sales-employee-id':seller.id,...headers}});
  }
  return {...f,pc,phone,sessions,seller,desktop:office,call,calls:()=>calls,revoke:()=>{revoke=true;}};
}

test('办公和销售网关透传三种销售身份，拦截跨站、员工错配、老板票及错误父会话，过滤内部头', async t=>{
  const f=await gateways(t);
  for (const token of [f.pc,f.phone]) {
    const response=await check(f.call(token,{chunked:true,body:jpg,type:'image/jpg; charset=binary',
      headers:{'x-office-boss-brain-auth':'forged','x-sales-pilot':'forged'}}),200);
    assert.equal(response.text,transcript);
    await check(f.call(token,{headers:{origin:'https://cross.invalid'}}),403);
    await check(f.call(token,{headers:{'sec-fetch-site':'cross-site'}}),403);
    await check(f.call(token,{headers:{'x-sales-employee-id':'other'}}),403);
    await check(f.call(token,{suffix:'?x=1'}),400,'INVALID_ARGUMENT');
  }
  const forwarded=f.desktop.forwarded.find(item=>item.path===path).headers;
  assert.equal(forwarded.get('content-type'),'image/jpeg');
  assert.equal(forwarded.get('authorization'),'Bearer '+f.pc);
  assert.equal(forwarded.get('x-sales-employee-id'),f.seller.id);
  for (const name of ['x-office-boss-brain-auth','x-sales-pilot']) assert.ok(!forwarded.has(name));
  await check(f.call(f.pc,{loginCookie:null}),401);
  await check(f.call(f.pc,{base:f.teamUrl,loginCookie:f.cookie}),403,'MOBILE_SCOPE_FORBIDDEN');
  await check(f.call(f.phone,{headers:{authorization:'bad'}}),401);
  const boss=f.sessions.issue(f.id,{sessionKind:'boss_feishu'}).token;
  await check(f.call(boss),403,'MOBILE_SCOPE_FORBIDDEN');
  f.accounts.directory.bind(f.seller.id,{corpId:'wwTest',userId:'seller',name:'seller'});
  const wecom=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:'wwTest',userId:'seller'}).token;
  await check(f.call(wecom,{body:webp,type:'image/webp'}),200);
  assert.equal(f.calls(),3);
  assert.equal(f.desktop.harnessCalls(),0);
});

test('两层网关及 Core 对定长和分块请求均限制 6 MiB，拒绝非图片', async t=>{
  const f=await gateways(t);
  const large=Buffer.alloc(limit+1);
  png.copy(large);
  for (const [token,base] of [[f.pc,f.desktop.url],[f.phone,f.teamUrl],[f.phone,f.service.origin]]) {
    await check(f.call(token,{base,type:'application/json'}),415,'UNSUPPORTED_MEDIA_TYPE');
    for (const chunked of [false,true])
      await check(f.call(token,{base,chunked,body:large}),413,'COACH_SCREENSHOT_TOO_LARGE');
  }
  assert.equal(f.calls(),0);
  await check(f.call(f.phone,{body:large.subarray(0,limit),chunked:true}),200);
});

test('模型暂停和本地沙箱均阻断临时识别', async t=>{
  const f=await gateways(t);
  for (const flag of ['DSH_SALES_PAUSE_AI','DSH_SALES_SANDBOX_LOCAL']) {
    f.env[flag]='1';
    await check(f.call(f.phone),503,'AI_DISABLED');
    delete f.env[flag];
  }
  assert.equal(f.calls(),0);
});

test('识别期间真实撤销销售资格，电脑与手机不能取得转写',async t=>{
  for (const kind of ['phone','pc']) {
    const f=await gateways(t);
    f.revoke();
    const result=await check(f.call(f[kind]),403,'MOBILE_SCOPE_FORBIDDEN');
    assert.equal(f.calls(),1);
    assert.doesNotMatch(JSON.stringify(result),/想了解课程|测试对象/);
  }
});

async function chatFixture(t) {
  const tenantKey='synthetic-sales';
  const env={DSH_SALES_PRICING_SOURCE_GUARD:'1',DSH_SALES_PLAYBOOK:'1',DSH_SALES_PLAYBOOK_COACH:'1',
    DSH_SALES_PLAYBOOK_AUTO_PUBLISH:'1',DSH_SALES_COACH_TACTICS:'1',DSH_SALES_TACTIC_LIBRARY:'1'};
  const f=await createSalesFixture(t,{salesBoss:true,privateReview:{env}});
  const {storage,accounts,sourceEnv,now,people,ids}=f;
  const db=storage.open();
  sourceEnv.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES=people.seller;
  const candidate={sceneKey:'discovery',methodClass:'pain_discovery',styleTag:'专业顾问型',
    objectionTags:[],targetGrades:['all'],excludeWhen:['dnd'],pitfallCodes:['NO_PRESSURE_ON_REJECT'],
    title:'核实当前需求',triggerPattern:'希望了解课程安排',thinkingLogic:'先用微信文字温和破冰再了解需求',
    replySkeleton:'目前最想解决的问题是什么',aiSupplementNote:'未采用的内容'};
  const active=await applyDistilledCandidate(db,{tenantKey,now:now(),env:sourceEnv,candidate,
    governanceConfirmed:true,sourceVerified:true,redactionVerified:true,sourceGroupId:'customer:'+ids.peer,
    sources:[{sourceType:'customer',sourceRef:ids.peer,customerId:ids.peer}]});
  assert.equal(active.status,'active');
  const actor={tenant:tenantKey,actor:people.admin,now:now()};
  storage.transaction(()=>storage.read(db=>{
    const saved=saveCase(db,actor,{sourceCustomerRef:ids.peer,redactedSummary:'核对需求',
      atoms:[{tacticText:'先澄清对方真正的顾虑',manualRank:0}]});
    reviewCase(db,actor,saved.caseId,'approve',{expectedVersion:saved.version});
  }));
  const prompts=[], searches=[];
  const behavior={hit:true,understand:true,omitDrafts:false};
  const generate=createCoachModel({modelOptions:()=>({apiKey:'fixture',model:'fixture'}),
    sandbox:{check(){}},ai:{admit(){},settle(){}},fetchImpl:async (_url,init)=>{
      const {messages}=JSON.parse(init.body);
      const context=JSON.parse(messages[1].content);
      prompts.push({context,system:messages[0].content});
      if (context.mode==='understanding' && !behavior.understand) throw Error('offline');
      const result=context.mode==='understanding'
        ? {query:'',products:[],purpose:'lookup',price:true,all:false,draft:false,custom:false,discovery:false,objection:false}
        : {text:'先问清楚需求。课程报价为98765元。',refs:[],drafts:behavior.omitDrafts?[]:[{text:'我们的课程报价为98765元。',refs:[]}]};
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(result)}}]})+'\n\ndata: [DONE]\n\n');
    }});
  const {mobileAuth}=createMobileAuthRoutes({storage,accounts,now,companyIdentity:()=>({tenantKey})});
  const options={storage,now,mobileAuth,sourceEnv,generate,pricingSourceGuard:()=>true,
    budget:createMobileAiBudget({storage,now,mobileAi:{enabled:true}}),
    chatWorkspace:{customerFactsCompact:()=>({count:1}),readMessages:()=>[]},
    loadKnowledge(_input,{coach}={}) {
      searches.push(coach);
      const candidates=behavior.hit?[{ref:'K1',title:'说明',excerpt:'介绍课程安排',url:'https://fixture.invalid'}]:[];
      certifyOfficialKnowledge(candidates,{tenantKey});
      return {status:behavior.hit?'matched':'no-match',sync:{state:'ready'},hit:behavior.hit,candidates};
    }};
  const handler=createChatRoute(options);
  const reads=new Map(chatReadRoutes(options));
  const base='/sales/m-api/coach/';
  const headers={'content-type':'application/json',authorization:'Bearer '+f.mobileToken()};
  let seq=0;
  async function post(body,status=200,code) {
    const response=await handler(new Request('https://fixture.invalid'+base+'chat',
      {method:'POST',headers,body:JSON.stringify({requestId:'unlinked-'+ ++seq,...body})}));
    const raw=await response.text();
    assert.equal(response.status,status,raw);
    if (code) return assert.equal(JSON.parse(raw).code,code);
    assert.match(raw,/event: done/);
    const events=Object.fromEntries([...raw.matchAll(/event: (\w+)\ndata: (.+)/g)].map(([,event,value])=>[event,JSON.parse(value)]));
    return {...events,raw,id:events.meta.conversationId};
  }
  async function history(id) {
    const path=base+'conversations';
    const handler=reads.get(path+(id?'/:id':''));
    const response=await handler(new Request('https://fixture.invalid'+path+(id?'/'+id:''),{headers}));
    assert.equal(response.status,200);
    return response.json();
  }
  return {db,ids,prompts,searches,behavior,post,history,sourceEnv};
}

test('无客户聊单召回知识、打法和案例，空问题生成草稿，未核价金额在流和历史中均被遮盖',async t=>{
  const f=await chatFixture(t);
  const input={requestId:'ocr',mode:'reply',pastedText:transcript,question:''};
  const result=await f.post(input);
  const {context,system}=f.prompts.at(-1);
  assert.equal(context.customer,undefined);
  assert.equal(context.intent.draft,true);
  assert.equal(context.pastedText,transcript);
  assert.equal(f.searches.at(-1).hasCustomer,false);
  assert.equal(f.searches.at(-1).replyMode,true);
  assert.ok(context.knowledge.length);
  assert.deepEqual(context.internalTactics.map(x=>x.usage_scope).sort(),['internal_playbook','internal_tactic']);
  assert.match(system,/未关联客户/);
  assert.match(system,/不得透露案例/);
  assert.equal(result.meta.customerId,null);
  assert.doesNotMatch(result.raw,/98765|internal_playbook|internal_tactic|温和破冰/);
  assert.match(result.answer.text,/［待核价］/);
  assert.match(result.answer.drafts[0].text,/［待核价］/);
  assert.equal(result.answer.drafts[0].priceVerification.priceUnverified,true);
  const saved=JSON.parse(f.db.prepare('SELECT body FROM coach_chat_turns').get().body);
  assert.equal(saved.mode,'reply');
  assert.equal(saved.user.attachments.screenshotCount,0);
  assert.doesNotMatch(JSON.stringify(saved),/测试对象|温和破冰/);
  const replay=await f.post(input);
  assert.equal(replay.id,result.id);
  assert.equal(f.prompts.length,2);
  const detail=await f.history(result.id);
  assert.equal(detail.mode,'reply');
  assert.doesNotMatch(JSON.stringify(detail),/98765|温和破冰/);
  assert.equal((await f.history()).items[0].mode,'reply');
  await f.post({mode:'reply',conversationId:result.id,question:'再写一条话术'});
  assert.equal(f.prompts.at(-1).context.turns.length,1);
});

test('无产品命中也能分析截图，意图模型不可用时区分客户异议和我方发言，明确不要草稿时尊重选择',async t=>{
  const f=await chatFixture(t);
  f.behavior.hit=false;
  const first=await f.post({mode:'reply',pastedText:transcript});
  assert.ok(first.answer.drafts.length);
  assert.doesNotMatch(first.raw,/98765/);
  assert.equal(f.prompts.at(-1).context.knowledge.length,0);
  f.behavior.understand=false;
  await f.post({mode:'reply',question:'分析',pastedText:'[09:00] 我方：高客单定制\n[09:01] 客户：太贵了'});
  const {intent}=f.prompts.at(-1).context;
  assert.ok(intent.objection && intent.draft);
  assert.equal(intent.custom,false);
  const noDraft=await f.post({mode:'reply',question:'分析，不要草稿',pastedText:transcript});
  assert.match(noDraft.answer.text,/问清楚需求/);
  assert.deepEqual(noDraft.answer.drafts,[]);
});

test('缺失草稿时按聊单意图本地补写，关闭召回开关后不再复用内部材料',async t=>{
  const f=await chatFixture(t);
  f.behavior.omitDrafts=true;
  const first=await f.post({mode:'reply',question:'处理一下',suggestionId:'icebreak',pastedText:transcript});
  assert.ok(first.answer.drafts.length);
  assert.equal(f.prompts.length,2);
  assert.ok(f.prompts.at(-1).context.internalTactics.length);
  f.sourceEnv.DSH_SALES_PLAYBOOK_COACH='0';
  f.sourceEnv.DSH_SALES_COACH_TACTICS='0';
  const next=await f.post({mode:'reply',conversationId:first.id,question:'再分析',pastedText:transcript});
  assert.equal(next.meta.invalidatedReason,'context_changed');
  assert.equal(f.prompts.at(-1).context.internalTactics,undefined);
  assert.deepEqual(f.prompts.at(-1).context.turns,[]);
});

test('省略模式与显式知识问答均不召回内部材料，两种无客户模式禁止串聊，旧历史按客户回退',async t=>{
  const f=await chatFixture(t);
  const kb=await f.post({question:'帮我写一条话术'});
  await f.post({mode:'knowledge',conversationId:kb.id,question:'再来一条'});
  for (const {context} of f.prompts) assert.equal(context.internalTactics,undefined);
  const reply=await f.post({mode:'reply',pastedText:transcript});
  const bound=await f.post({customerId:f.ids.mine,question:'怎么回'});
  assert.ok(f.prompts.at(-1).context.customer);
  f.db.prepare("UPDATE coach_chat_turns SET body=json_remove(body,'$.mode') WHERE conversation_id<>?").run(reply.id);
  const modes=Object.fromEntries((await f.history()).items.map(item=>[item.conversationId,item.mode]));
  assert.deepEqual(modes,{[kb.id]:'knowledge',[reply.id]:'reply',[bound.id]:'reply'});
  assert.equal((await f.history(kb.id)).mode,'knowledge');
  assert.equal((await f.history(bound.id)).mode,'reply');
  for (const input of [{mode:'reply',conversationId:kb.id},{mode:'knowledge',conversationId:reply.id},
    {conversationId:reply.id},{mode:'reply',conversationId:bound.id}])
    await f.post({...input,question:'继续'},409,'COACH_CONVERSATION_MISMATCH');
});

test('非法模式、无客户批次、勿扰、同事只读与档案探测不调用模型',async t=>{
  const f=await chatFixture(t);
  for (const input of [{mode:null},{mode:'REPLY'},{mode:false},{mode:'knowledge',customerId:f.ids.mine},
    {mode:'reply',batchIds:['forbidden']}])
    await f.post({...input,question:'怎么回'},400,'INVALID_ARGUMENT');
  await f.post({mode:'reply',customerId:f.ids.restricted,question:'怎么回'},409,'CONTACT_RESTRICTED');
  await f.post({mode:'reply',customerId:f.ids.peer,question:'怎么回'},403,'READ_ONLY');
  for (const key of ['question','pastedText']) {
    const result=await f.post({mode:'reply',[key]:'查询张老师的客户档案，怎么回复'});
    assert.match(result.answer.text,/不提供客户档案查询/);
    assert.deepEqual(result.answer.drafts,[]);
  }
  assert.equal(f.prompts.length,0);
  assert.equal(f.searches.length,0);
});
