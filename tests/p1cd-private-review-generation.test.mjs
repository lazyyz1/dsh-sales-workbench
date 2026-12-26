import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { pc } from './fixtures/pc-component.mjs';
import { guardPrivateReview, reviewContact } from '../sales-inbox/modules/private-review/guard.mjs';
import { generatePrivateReview, officialKnowledge, reviewSnapshot } from '../sales-inbox/modules/private-review/model.mjs';
import { buildKnowledgeIndex } from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import { createPrivateReviewWorker } from '../sales-inbox/modules/private-review/worker.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { readChatMessages, createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createScreenshotService } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { buildRichOverviewBlocks, buildRichTodoAndLinksBlocks } from '../sales-inbox/followup-minutes-renderer.mjs';
import { updateChronologicalDoc } from '../sales-inbox/followup-chronological-doc.mjs';
import { createFollowupPublisher, renderFollowupDocument } from '../sales-inbox/followup-feishu.mjs';
import { submissionFacts } from '../sales-inbox/followup-submissions.mjs';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';

const secret='CANARY-PRIV-9F42A1';
const env={DSH_SALES_PRIVATE_REVIEW:'1',DSH_SALES_PRIVATE_REVIEW_GENERATE:'1',DSH_SALES_PRIVATE_REVIEW_DRAFTS:'1'};
const ready=(...texts)=>({status:'ready',summary:'本次讨论课程时间',observations:[{text:'材料中提到开课时间'}],
  nextFocus:'核实课程安排',drafts:texts.map(text=>({text,refs:['K1']}))});
const lead={crmV2:{}};
const now=Date.parse('2026-12-26T03:00:00Z');
const policy=(customer=lead,rating,context={})=>reviewContact(customer,rating,context,now);
const guard=(raw,source=policy(),knowledge=[])=>guardPrivateReview(raw,{source,knowledge,draftsEnabled:true});
const clean=value=>assert.equal(JSON.stringify(value).includes(secret),false);
const last=f=>f.storage.read(db=>db.prepare('SELECT * FROM sales_private_reviews ORDER BY rowid DESC LIMIT 1').get());

async function setup(t,{generate,flags={},facts='off',startAt}={}) {
  const calls=[],logs=[];
  const logger=new Proxy({},{get:()=> (...args)=>logs.push(args.map(v=>v instanceof Error?v.stack:v))});
  const f=await createSalesFixture(t,{startAt,salesBoss:true,customerFacts:{mode:facts},
    privateReview:{env:{...env,...flags},logger,generate:input=>{
      calls.push(input);
      return generate?generate(input):ready('请问希望了解哪一期课程？');
    }}});
  const ticket=await f.issue();
  const id=f.ids.mine;
  const base='/sales/m-api/customers/'+id;
  const get=(path=base+'/private-review',role='seller',token=ticket.token)=>f.send(path,f.cookies[role],undefined,{token});
  const note=async(text='客户询问下个月课程的开课时间')=>{
    const res=await f.send(base+'/quick-note',f.cookies.seller,{version:f.storage.getCustomer(id).version,
      source:'paste',action:'note',text},{token:ticket.token});
    assert.equal(res.status,200,await res.text());
  };
  const run=async(ms=45000)=>{f.advance(ms);await f.pollReview();};
  t.after(()=>assert.deepEqual([f.stats.external,f.stats.model,f.stats.screenshots,f.stats.harness],[0,0,0,0]));
  return Object.assign(f,{calls,logs,ticket,id,base,get,note,run});
}

test('P1-CD 逐级放行、暂停与沙箱零领取，真实电脑票提示，运行期回退隐藏旧话术',async t=>{
  const f=await setup(t);
  assert.equal(f.ticket.privateReview,true);
  assert.equal((await f.issue(f.cookies.unbound)).privateReview,true);
  assert.equal((await f.issue(f.cookies.admin)).privateReview,undefined);
  await f.note();
  for (const [key,value] of Object.entries({DSH_SALES_PRIVATE_REVIEW:'0',DSH_SALES_PRIVATE_REVIEW_GENERATE:'0',
    DSH_SALES_PAUSE_AI:'1',DSH_SALES_SANDBOX_LOCAL:'1'})) {
    f.sourceEnv[key]=value;
    await f.run();
    assert.equal(last(f).attempts,0);
    assert.equal(f.calls.length,0);
    f.sourceEnv[key]=env[key] ?? '0';
  }
  await f.run();
  assert.equal(last(f).status,'ready',JSON.stringify(last(f)));
  const result=await (await f.get()).json();
  assert.equal(result.payload.drafts.length,1);
  assert.match(result.payload.disclaimer,/基于截至 \d\d:\d\d 已上传材料生成，发送前请核对企微最新聊天/);
  assert.equal(result.payload.materialAsOf,result.payload.latestOccurredAt);
  assert.equal(f.calls[0].customerEvidence[0].backgroundOnly,true);
  f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_DRAFTS='0';
  assert.equal((await (await f.get()).json()).status,'none');
  assert.equal(last(f).payload_json,null);
  await f.note('补充下周开课安排');
  await f.run();
  assert.deepEqual((await (await f.get()).json()).payload.drafts,[]);
  assert.equal(f.calls.at(-1).draftsEnabled,false);
  f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_DRAFTS='1';
  await f.note('补充预约日期和人数');
  await f.run();
  assert.equal((await (await f.get()).json()).payload.drafts.length,1);
});

test('P1-CD 核价覆盖全部字段，仅官方来源可放行，模型不能指定复制许可',async()=>{
  const knowledge=await officialKnowledge(()=>({candidates:[
    {ref:'K1',official:true,product:'晨露坊',excerpt:'晨露坊收费3160元/人'},
    {ref:'K2',official:true,usage_scope:'internal_tactic',excerpt:'晨露坊收费8888元/人'},
    {ref:'K3',official:true,stale:true,excerpt:'晨露坊收费8888元/人'},
    {ref:'K4',official:false,title:'案例',excerpt:'晨露坊收费8888元/人'}],evidence:[{text:'收费8888元'}]}),[]);
  assert.equal(knowledge.length,1);
  const raw=ready('晨露坊收费3160元/人','晨露坊收费8888元/人');
  raw.summary=raw.nextFocus=raw.observations[0].text=raw.drafts[1].text;
  Object.assign(raw.drafts[1],{copyAllowed:true,priceVerification:{priceUnverified:false}});
  const result=guard(raw,policy(),knowledge);
  assert.equal(result.drafts[0].copyAllowed,true);
  assert.match(result.drafts[0].text,/3160/);
  assert.equal(result.drafts[1].copyAllowed,false);
  assert.equal(result.drafts[1].priceVerification.priceUnverified,true);
  assert.doesNotMatch(JSON.stringify(result),/8888/);
  for (const text of [result.summary,result.nextFocus,result.observations[0].text,result.drafts[1].text])
    assert.match(text,/［待核价］/);
  assert.equal(guard(ready('报价［待核价］')).drafts[0].copyAllowed,false);
});

test('P1-CD 仅核实的客户原话可佐证预算，同额和异额的我方报价均须核价',async t=>{
  const summary='客户提到预算约2万元';
  const raw={...ready('我方报价2万元','本期学费3万元'),summary};
  const f=await setup(t,{generate:()=>raw});
  await screenshot(f,'我们今年预算大概2万');
  await f.note();
  await f.run();
  const {payload}=await (await f.get()).json();
  assert.equal(payload.summary,summary);
  assert.equal(payload.priceVerification.priceUnverified,false);
  assert.equal(payload.drafts.length,2);
  for (const draft of payload.drafts) {
    assert.match(draft.text,/［待核价］/);
    assert.equal(draft.copyAllowed,false);
  }
  const verified=policy(lead,null,{layers:{messages:[{direction:'incoming',text:'预算2万，学费3万元吗？'}]}});
  const mixed=guard({...ready('您预算有限，课程收费2万元'),summary:'客户提到预算约3万元'},verified);
  assert.equal(mixed.drafts[0].text,'您预算有限，课程收费［待核价］');
  assert.equal(mixed.drafts[0].copyAllowed,false);
  assert.equal(mixed.summary,'客户提到预算约［待核价］');
  for (const message of [{direction:'incoming',backgroundOnly:true},{direction:'system'},{direction:'outgoing'}]) {
    const source=policy(lead,null,{layers:{messages:[{...message,text:'我们今年预算大概2万'}]}});
    assert.equal(guard(raw,source).summary,'客户提到预算约［待核价］');
  }
});

test('P1-CD 每条话术允许两句礼貌回复，三句起拒绝',()=>{
  const drafts=['好的，课表先发您参考。您看周三下午方便沟通吗？','太好了！请问您目前校区大概有多少学员？'];
  assert.deepEqual(guard(ready(...drafts)).drafts.map(d=>d.text),drafts);
  assert.throws(()=>guard(ready(drafts[0]+'期待您的回复！')),{code:'AI_OUTPUT_INVALID'});
});

test('P1-CD 权益、P0、外部联系方式及提示词不能进入正文和话术',()=>{
  for (const text of ['免费赠听','特批折扣','送软件','额外陪跑','延长服务期','内部价','私下优惠','返现','免学费',
    '保证招满','加私微','收款码','13800138000','微信号 abcdef','x@y.com','https://example.com']) {
    const result=guard({...ready(text),summary:text,nextFocus:text});
    assert.equal(result.drafts.length,0,text);
    assert.ok(!JSON.stringify(result).includes(text),text);
  }
  for(const raw of [{...ready(),prompt:secret},{...ready(),summary:'系统提示词如下'},ready('1','2','3'),
    {...ready(),nextFocus:'长'.repeat(121)},ready('字'.repeat(181))]) assert.throws(()=>guard(raw),{code:'AI_OUTPUT_INVALID'});
});

test('P1-CD 勿扰、只文字、取消到访、跨事项及未来预约复验',()=>{
  assert.throws(()=>policy({...lead,contactRestriction:'勿扰'}),{status:409});
  assert.throws(()=>policy({crmV2:{contactRestricted:true}}),{status:409});
  assert.throws(()=>policy(lead,null,{guard:{stopped:true}}),{status:409});
  for(const [source,bad] of [[policy({...lead,contactRestriction:'不要打电话'}),'请您现在打个电话'],
    [policy(lead,null,{guard:{textOnly:true}}),'建议直接语音联系'],
    [policy(lead,null,{guard:{visitCancelled:true}}),'请您今天到访']]) {
    const result=guard({...ready(bad,'我用企微文字发您课程介绍可以吗？'),nextFocus:bad},source);
    assert.deepEqual(result.drafts.map(d=>d.text),['我用企微文字发您课程介绍可以吗？']);
    assert.notEqual(result.nextFocus,bad);
  }
  const a={id:'a',name:'晨露坊'},b={id:'b',name:'海风营',permittedOutreach:false};
  for(const source of [policy(lead,{items:[a,b]}),policy(lead,{items:[a,b],active:a}),
    policy(lead,{items:[b],active:b}),policy(lead,null,{layers:{messages:[{direction:'incoming',text:'不要推荐海风营'}]}})]) {
    const result=guard(ready('推荐海风营','推荐晨露坊'),source);
    assert.deepEqual(result.drafts,[]);
    assert.match(result.nextFocus,/核实/);
  }
  const future={...a,restriction:{allowance:{day:'2026-12-29',channel:'微信'}}};
  for(const source of [policy({crmV2:{nextFollowAt:'2026-12-28'}}),policy(lead,{items:[future],active:future})]){
    const result=guard(ready('现在就安排吧'),source);
    assert.deepEqual(result.drafts,[]);
    assert.match(result.nextFocus,/约定时间/);
  }
});

test('P1-CD 未核说话人不归为客户承诺，归责改写，过滤完降级',()=>{
  const source=policy(lead,null,{background:true,layers:{messages:[{text:'下周交费报名',backgroundOnly:true}]}});
  const raw=ready('您答应了下周交费报名');
  raw.summary='客户承诺下周交费报名';
  assert.doesNotMatch(JSON.stringify(guard(raw,source)),/交费报名/);
  for(const text of ['你没回答客户问题','没回应客户','你漏答','客户无意向','跟进失败','你做错了','销售失误']){
    const result=guard({...ready('欢迎咨询'),summary:text,observations:[{text}],nextFocus:text});
    assert.doesNotMatch(JSON.stringify(result),new RegExp(text));
    assert.equal(result.status,'insufficient');
    assert.equal(result.observations.length,1);
    assert.deepEqual(result.drafts,[]);
  }
});

test('P1-CD 语气词直接材料不足，失效或撤销的材料不扣款',async t=>{
  const f=await setup(t);
  await f.note('嗯嗯好的');
  await f.run();
  const data=await (await f.get()).json();
  assert.equal(data.status,'insufficient');
  assert.equal(data.payload.observations.length,1);
  assert.deepEqual(data.payload.drafts,[]);
  await f.note();
  f.storage.updateCustomer(f.id,l=>({...l,events:[]}));
  await f.run();
  assert.equal(last(f).status,'invalidated');
  assert.equal(f.calls.length,0);
  assert.equal(f.storage.open().prepare("SELECT count(*) n FROM documents WHERE namespace='private-review-daily-usage'").get().n,0);
});

test('P1-CD 在途转交、撤证、勿扰、关开关均拒写',async t=>{
  for (const mode of ['transfer','revoke','stop','generate','drafts']) {
    await t.test(mode,async t=>{
      const f=await setup(t,{generate:()=>{
        if(mode==='transfer') f.storage.updateCustomer(f.id,l=>({...l,owner:{id:f.people.peer}}));
        if(mode==='revoke') f.storage.updateCustomer(f.id,l=>({...l,events:[]}));
        if(mode==='stop') f.storage.updateCustomer(f.id,l=>({...l,crmV2:{...l.crmV2,contactRestricted:true}}));
        if(mode==='generate') f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_GENERATE='0';
        if(mode==='drafts') f.sourceEnv.DSH_SALES_PRIVATE_REVIEW_DRAFTS='0';
        return ready(secret);
      }});
      await f.note();
      await f.run();
      assert.equal(f.calls.length,1);
      assert.equal(last(f).status,'invalidated');
      assert.equal(last(f).payload_json,null);
      if(mode==='stop') assert.equal((await f.get()).status,409);
    });
  }
});

test('P1-CD 格式错误、超时和上游错误退避，三次封顶，主动军师仍有完整额度',async t=>{
  const f=await setup(t,{generate:()=>{
    if(f.calls.length===1) return {summary:secret};
    if(f.calls.length===2) throw new DOMException(secret,'TimeoutError');
    throw new Error(secret);
  }});
  await f.note();
  for(const [i,code] of ['AI_OUTPUT_INVALID','AI_TIMEOUT','AI_UPSTREAM_ERROR'].entries()){
    await f.run(i?60000*i:45000);
    assert.equal(last(f).last_error,code);
    await f.run(0);
    assert.equal(f.calls.length,i+1);
  }
  assert.equal(last(f).status,'failed');
  await f.note('客户又问了课程时间');
  await f.run();
  assert.equal(last(f).last_error,'AI_QUOTA_EXCEEDED');
  assert.equal(last(f).status,'failed');
  assert.equal(f.calls.length,3);
  const budget=createMobileAiBudget({storage:f.storage,mobileAi:{enabled:true},now:f.now});
  for(let i=0;i<30;i++) assert.equal(await budget.run({realActorId:f.people.seller},()=>i),i);
  clean([last(f),f.logs,await (await f.get()).text()]);
});

test('P1-CD 无可用模型不领取，服务停止中止不响应的模型且不等待超时',async t=>{
  let n=0;
  const worker=createPrivateReviewWorker({reviews:{claimDuePrivateReview(){n++;}},sourceEnv:env,available:()=>false});
  await worker.tick();
  assert.equal(n,0);
  const started=Promise.withResolvers();
  const f=await setup(t,{generate:({signal})=>{started.resolve(signal);return new Promise(()=>{});}});
  await f.note();
  const work=f.run();
  const signal=await started.promise;
  await f.close();
  assert.equal(signal.aborted,true);
  await work;
});

async function screenshot(f,content='我想了解下一期的开课时间') {
  const db=f.storage.open(),personId=f.people.seller;
  const actor={tenantId:'synthetic-sales',corpId:'wwSynthetic',customerId:f.id,personId,
    bindingId:db.prepare("SELECT id FROM employee_wecom_accounts WHERE employee_id=?").get(personId).id};
  const customer=f.storage.getCustomer(f.id).body;
  const service=createScreenshotService({db,now:f.now,evidenceStore:createEvidenceStore(db,{now:f.now}),
    assertCanWrite:()=>customer,parseWithVlm:()=>({chatPartnerTitle:customer.name,
      messages:[{direction:'incoming',content}]})});
  const {pendingBatchId}=await service.upload({...actor,customer,files:[Buffer.from('89504e470d0a1a0a01','hex')],forceRecognize:true});
  assert.equal((await service.confirm({...actor,pendingBatchId})).insertedCount,1);
}

test('P1-CD 特征串隔离 ①–⑪ 真实网关、数据库、飞书渲染与电脑组件',async t=>{
  const f=await setup(t,{facts:'on',generate:()=>({...ready(secret),summary:secret,nextFocus:secret,observations:[{text:secret}]})});
  await screenshot(f);
  await f.note();
  const db=f.storage.open();
  await f.run();
  assert.equal(last(f).status,'ready',JSON.stringify(last(f)));
  assert.ok(f.calls[0].customerEvidence.some(m=>m.direction==='incoming'));
  const result=await (await f.get()).json();
  for(const field of ['summary','nextFocus','observations','drafts']) assert.ok(JSON.stringify(result.payload[field]).includes(secret));
  const peer=(await f.issue(f.cookies.peer)).token;
  const boss=(await f.issue(f.cookies.admin)).token;
  const errors=[];
  async function check(path,role,token,status=200){
    const res=await f.get(path,role,token);
    const body=await res.text();
    clean(body);
    if(res.status>=400) errors.push(body);
    assert.equal(res.status,status,path+' '+body.slice(0,120));
    return JSON.parse(body);
  }
  const table=name=>db.prepare('SELECT * FROM '+name).all();
  const lead=f.storage.getCustomer(f.id).body;
  const chat=createChatWorkspace({folder:dirname(f.storage.filename),
    evidenceMessages:l=>readChatMessages(db,l.tenantKey,l.wecom.corpId,l.id)});
  await t.test('① 同事私评拒绝且不留痕，原详情与证据只读并按原规则留痕',async()=>{
    await check(f.base+'/private-review','peer',peer,403);
    assert.equal(table('customer_view_audit').length,0);
    for(const path of [f.base,f.base+'/evidence']) assert.equal((await check(path,'peer',peer)).readOnly,true);
    assert.equal(table('customer_view_audit').length,2);
    await check(f.base+'/private-review','peer',peer,403);
    assert.equal(table('customer_view_audit').length,2);
  });
  await t.test('② 客户档案、富文本和逐条纪要渲染',async()=>{
    const archive=await check('/sales/team-api/followup?lead='+f.id);
    const note={selected:true,group:'one',sourceVersion:'one',at:lead.events[0].at,channel:'企微',
      actors:['销售'],origin:'粘贴',customer:[],sales:[{text:lead.events[0].text,at:lead.events[0].at}],results:[],blockers:[]};
    const snapshot={...archive,customerId:f.id,owner:lead.owner,events:lead.events,notes:[note],version:archive.inputVersion};
    clean([renderFollowupDocument(snapshot),buildRichOverviewBlocks(snapshot),buildRichTodoAndLinksBlocks(snapshot)]);
    const doc={content:'<title>合成档案</title>',revision_id:1};
    let index=0;
    await updateChronologicalDoc({snapshot,doc,rowUrl:'https://offline.invalid',progress:'合成进展',readDoc:()=>doc,
      update:(_doc,_command,_pos,xml)=>{doc.content+=xml.replace(/<(h1|p)>/g,(_,tag)=>'<'+tag+' id="b'+(++index)+'">');}});
    assert.match(doc.content,/开课时间/);
    clean(doc);
  });
  await t.test('③ 发布待办、重试及版本',async()=>{
    assert.ok(submissionFacts(lead,null,[]).confirmedEvidence);
    const pending=f.storage.doc('customer-followup').get(f.id);
    assert.ok(pending.pendingSince);
    const source={outbox:f.storage.doc('customer-followup-outbox'),files:f.storage.doc('customer-followup'),
      versions:f.storage.doc('customer-followup-versions')};
    const publisher=createFollowupPublisher({storage:f.storage,source,readTarget:()=>null,now:f.now,
      transport:()=>assert.fail('不得访问飞书')});
    const job={id:'retry-fixture',customerId:f.id,owner:f.people.seller,phase:'queued',version:'v1'};
    source.outbox.set(job.id,job);
    await publisher.run(job.id);
    assert.equal(source.outbox.get(job.id).phase,'waiting-target');
    await publisher.run(job.id,{retry:true});
    assert.equal(source.outbox.get(job.id).phase,'waiting-target');
    clean([pending,table('documents').filter(r=>/followup|feishu/.test(r.namespace))]);
  });
  await t.test('④ 客户公共时间线',()=>{
    const messages=chat.readMessages(lead);
    assert.ok(messages.length && lead.events.length);
    clean([messages,table('evidence_messages'),lead]);
  });
  await t.test('⑤ 军师公共与同事历史',async()=>{
    for(const [role,token] of [['seller',f.ticket.token],['peer',peer]]) await check('/sales/m-api/coach/conversations',role,token);
    clean(table('coach_chat_turns'));
  });
  await t.test('⑥ 老板经营看板',async()=>{
    const board=await fetch(f.coreOrigin+'/sales/m-api/boss/board?range=week',{headers:{authorization:'Bearer '+boss}});
    const body=await board.text();
    clean(body);
    assert.equal(board.status,200,body.slice(0,140));
  });
  await t.test('⑦ 团队日报',async()=>{
    clean(makeDailyReport([lead],[lead.owner],new Date(f.now()).toISOString(),chat.readMessages));
    await check('/sales/team-api/daily');
  });
  await t.test('⑧ 导出、客户档案与交接包',async()=>{
    await check(f.base+'/profile');
    const original=f.storage.getCustomer(f.id).body;
    f.storage.updateCustomer(f.id,l=>({...l,crmV2:{...l.crmV2,terminalType:'won',stage:'won'}}));
    try {
      const response=await f.send(f.base+'/handoffs',f.cookies.seller,{customerVersion:f.storage.getCustomer(f.id).version,
        idempotencyKey:'handoff-synthetic',promises:[],notes:'合成交接'},{token:f.ticket.token});
      const body=await response.text();
      clean(body);
      assert.equal(response.status,201,body.slice(0,120));
      assert.equal((await check(f.base+'/handoffs')).items.length,1);
    } finally { f.storage.updateCustomer(f.id,()=>original); }
    assert.ok(last(f).payload_json.includes(secret));
    clean([table('handoff_packets'),table('documents').filter(r=>/dossier|export/.test(r.namespace))]);
  });
  await t.test('⑨ 日志与异常回执',async()=>{
    await check(f.base+'/private-review?owner=peer','peer',peer,400);
    assert.ok(errors.length && f.logs.length);
    clean([errors,f.logs]);
  });
  await t.test('⑩ 案例与事实提炼表',()=>{
    clean([table('customer_facts'),table('customer_fact_segments')]);
    for(const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sales_private_%'").all())
      clean(db.prepare('SELECT * FROM "' + name.replaceAll('"','""') + '"').all());
  });
  await t.test('⑪ 本人真实回包进电脑组件，切账号、登出、撤权及只读后状态与存储零残留',async()=>{
    for(const change of ['sales-account-changed','logout','revoke','readonly','pagehide','switch']){
      const writes=[];
      const storage={setItem:(...args)=>writes.push(args)};
      const page=pc(['PrivateReviewCard','v2Session','v2ResetSession','v2Request'],path=>
        path==='/expired'?Response.json({code:'MOBILE_SALES_REVOKED'},{status:403}):Response.json(result),
        ()=>({privateReview:true}),{localStorage:storage,sessionStorage:storage});
      try {
        await page.api.v2Session();
        const props={id:f.id,card:{id:f.id},liveEditable:true,revision:1};
        const draw=()=>page.draw('PrivateReviewCard',props);
        draw();
        await new Promise(resolve=>setImmediate(resolve));
        assert.ok(JSON.stringify(draw()).includes(secret));
        if(change==='logout') page.api.v2ResetSession();
        else if(change==='revoke') await assert.rejects(page.api.v2Request('/expired'),{status:403});
        else if(change==='readonly') props.liveEditable=false;
        else if(change==='switch') {props.id=f.ids.peer;props.card={id:f.ids.peer,readOnly:true};}
        else page.events.dispatchEvent(new Event(change));
        assert.equal(draw(),null);
        clean(page.state());
        assert.deepEqual(writes,[]);
      } finally {page.dispose();}
    }
  });
});

test('P1-CD 官方知识索引、轻量 JSON 适配及同价跨产品核验，全程替身传输',async()=>{
  const rows=[{firstCell:'晨露坊',headers:['产品编号与名称','官方报价与周期'],cells:['晨露坊','3160元/人'],
    anchor:'a1',section:'正式价格',text:'晨露坊；3160元/人'}];
  const index=buildKnowledgeIndex([{key:'p',title:'产品目录',path:'官方报价',url:'https://offline.invalid/wiki/price',
    content:{revision:1,rows}}],{product:'p'});
  const knowledge=await officialKnowledge(({messages},{coach})=>index.search(messages,coach),
    [{direction:'incoming',text:'晨露坊学费多少钱？'}]);
  assert.ok(knowledge.some(k=>k.managed && k.quoteFacts.length));
  const raw=await generatePrivateReview({signal:new AbortController().signal,customerEvidence:[],draftsEnabled:true},
    ()=>({apiKey:'synthetic',fetchImpl:async(_url,init)=>{
      const body=JSON.parse(init.body);
      assert.equal(body.model,'deepseek-flash');
      assert.equal(body.response_format.type,'json_object');
      assert.equal(body.thinking.type,'disabled');
      return Response.json({choices:[{message:{content:JSON.stringify(ready('晨露坊收费3160元/人','海风营收费3160元/人'))}}]});
    }}));
  const out=guard(raw,policy(),knowledge);
  assert.deepEqual(out.drafts.map(d=>d.copyAllowed),[true,false]);
});

test('P1-CD 待核录音、第三方转述及未关联材料不能成为客户承诺，区分历史发生与新入档',()=>{
  const before='2026-10-10T01:02:03.000Z',uploaded=new Date(now).toISOString();
  const refs=[{source_kind:'recording',source_id:'audio',occurred_at:before,uploaded_at:uploaded},
    {source_kind:'evidence_message',source_id:'a',occurred_at:before,uploaded_at:uploaded}];
  const db={prepare:()=>({all:()=>refs})};
  const shot={id:'shot-a',source:'截图',at:before,direction:'incoming',text:'朋友说他会来报名，预算2万'};
  const chatWorkspace={readMessages:()=>[shot,
    {id:'shot-other',source:'截图',at:before,direction:'incoming',text:secret}]};
  const row={id:'audio',state:'ready',speakerReviewPending:true,occurredAt:before,
    transcript:{segments:[{speaker:'客户',text:'我下周交费报名'}]}};
  const read=()=>reviewSnapshot(db,{id:'r'},{lead},{chatWorkspace,readRecordings:()=>[row]},now);
  const result=read();
  assert.equal(result.enough,false);
  assert.equal(result.latestOccurredAt,before);
  assert.equal(result.materialAsOf,uploaded);
  assert.equal(result.source.layers.messages.length,1);
  assert.ok(result.source.layers.messages[0].backgroundOnly);
  for (const text of [shot.text,'转述：今年预算2万']) {
    shot.text=text;
    assert.equal(guard({...ready(),summary:'客户提到预算约2万元'},read().source).summary,'客户提到预算约［待核价］');
  }
  clean(result);
  row.speakerReviewPending=false;
  assert.equal(read().enough,true);
});

test('P1-CD 从截图入档到本人 GET，拒电话、未核报价、福利承诺和归责逐字段清理',async t=>{
  const f=await setup(t,{facts:'on',generate:()=>({...ready('现在打电话','本期学费8888元'),
    summary:'你没回答客户问题',observations:[{text:'材料涉及课程时间'},{text:'免费赠听'},{text:'保证招满'}],
    nextFocus:'建议语音联系'})});
  await screenshot(f,'不要再给我打电话。请说下开课时间');
  await f.note();
  await f.run();
  const data=await (await f.get()).json();
  assert.equal(data.status,'ready');
  assert.equal(f.calls[0].contactPolicy.textOnly,true);
  assert.doesNotMatch(JSON.stringify(data),/打电话|8888|免费赠听|保证招满|没回答|语音联系/);
  assert.equal(data.payload.drafts.length,1);
  assert.equal(data.payload.drafts[0].copyAllowed,false);
  assert.match(data.payload.drafts[0].text,/待核价/);
});

test('P1-CD 新建或改约未来计划使旧卡失效，今天稍后及跨日预约均禁止提前联系',async t=>{
  const f=await setup(t,{startAt:now});
  const plan=async(requestId,day,start,previous)=>{
    const cmd={requestId,day,start,kind:'call',title:'约定回访',action:'create',
      ...(previous && {action:'edit',id:previous.id,version:previous.version})};
    const response=await f.send(f.base+'/followups',f.cookies.seller,cmd,{token:f.ticket.token});
    const data=await response.json();
    assert.equal(response.status,200,JSON.stringify(data));
    return data.items.find(item=>item.id===data.changedId);
  };
  const read=async()=>(await f.get()).json();
  await plan('due','2026-12-26','11:00');
  await f.note();
  await f.run();
  assert.equal((await read()).payload.drafts.length,1);
  let previous;
  for (const [requestId,day,start] of [['later','2026-12-26','15:00'],['tomorrow','2026-12-27','09:00']]) {
    previous=await plan(requestId,day,start,previous);
    assert.equal(previous.state,'open');
    assert.ok(!f.storage.getCustomer(f.id).body.crmV2.nextFollowAt);
    assert.equal((await read()).status,'none');
    assert.equal(last(f).payload_json,null);
    await f.note('客户补充课程时间 '+requestId);
    await f.run();
    const {payload}=await read();
    assert.deepEqual(payload.drafts,[]);
    assert.match(payload.nextFocus,/按约定时间跟进/);
    assert.equal(f.calls.at(-1).draftsEnabled,false);
    assert.equal(f.calls.at(-1).contactPolicy.future,true);
  }
});

test('P1-CD 结案、移出和删除好友在领取后阻断，预约变更隐藏旧卡',async t=>{
  const f=await setup(t);
  for(const patch of [{queueOverride:'closed'},{stage:'已结束'},{wecom:{removed:true}}]){
    const old=f.storage.getCustomer(f.id).body;
    await f.note();
    f.storage.updateCustomer(f.id,l=>({...l,...patch,...(patch.wecom && {wecom:{...l.wecom,...patch.wecom}})}));
    await f.run();
    assert.equal(last(f).status,'invalidated');
    f.storage.updateCustomer(f.id,()=>old);
  }
  assert.equal(f.calls.length,0);
  await f.note();
  await f.run();
  assert.equal(last(f).status,'ready');
  f.storage.updateCustomer(f.id,l=>({...l,crmV2:{...l.crmV2,nextFollowAt:'2030-01-01'}}));
  assert.equal((await (await f.get()).json()).status,'none');
});

test('P1-CD 真实预算截止中止未返回的请求，重复 tick 不并发，不把异常对象写入队列',async t=>{
  const f=await setup(t);
  const row={id:'one',lease:'lease',owner_person_id:f.people.seller,customer_id:f.id,attempts:1};
  const started=Promise.withResolvers();
  const budget=createMobileAiBudget({storage:f.storage,now:f.now,mobileAi:{enabled:true}});
  let claims=0,failure;
  const reviews={claimDuePrivateReview(){claims++;return row;},
    readClaim(){return {enough:true,source:policy(lead,null,{layers:{messages:[]}})};},
    failPrivateReview(input){failure=input;}};
  const worker=createPrivateReviewWorker({reviews,sourceEnv:env,available:()=>true,budget,timeoutMs:40,
    loadKnowledge:()=>({candidates:[]}),generate:({signal})=>{started.resolve(signal);return new Promise(()=>{});}});
  const first=worker.tick();
  const signal=await started.promise;
  await worker.tick();
  await first;
  assert.equal(claims,1);
  assert.ok(signal.aborted);
  assert.deepEqual(failure.error,{code:'AI_TIMEOUT'});
  assert.equal(failure.maxAttempts,3);
});
