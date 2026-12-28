import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveAutoStage, applyAutoStage } from '../sales-inbox/modules/crm-v2/auto-stage.mjs';
import { crmCardView } from '../sales-inbox/modules/crm-v2/view.mjs';
import { applyDealState, syncCrmV2OnWrite } from '../sales-inbox/modules/crm-v2/sync.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatGrading } from '../sales-inbox/chat-grading.mjs';
import { fixture as mobileFixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { packSpeakers } from '../mobile-client/src/speaker-review.js';
import { suggestionFromAnalysis, mergeSuggestion } from '../sales-inbox/modules/crm-v2/suggestion.mjs';
import { createMobileEvidence } from '../sales-inbox/modules/merge/evidence-services.mjs';
import { createCustomerFacts } from '../sales-inbox/customer-facts.mjs';
import { createEvidenceStore, readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';

const now = Date.parse('2026-12-28T02:00:00Z');
const at = new Date(now).toISOString();
const fresh = () => ({ id:'c', events:[], crmV2:{ stage:'new', sabcGrade:'pending' } });

test('入档、A、S 与正式预约逐级推演，成交与企微删除沿用正式状态', () => {
  let lead = fresh();
  function step(expected, options) {
    const derived = deriveAutoStage({ lead, ...options });
    assert.equal(derived.stage, expected);
    lead = applyAutoStage(lead, derived, { now }) ?? lead;
    assert.equal(applyAutoStage(lead, derived, { now:now+1000 }), null);
    assert.equal(crmCardView(lead, null, {now}).stageBasis, derived.basis);
  }
  step('new', {});
  step('contacting', { hasUploadedEvidence:true, grade:{grade:'B'} });
  step('proposal', { grade:{grade:'A'} });
  step('appointed', { grade:{grade:'S'} });
  step('appointed', { hasConfirmedAppointment:true });
  step('contacting', { grade:{grade:'S',nonTarget:true}, hasUploadedEvidence:true });
  assert.equal(lead.crmV2.audit[0].source, 'auto-stage');
  lead = applyDealState(lead, { status:'confirmed', confirmedAt:at }, {now});
  assert.equal(lead.crmV2.stageSource, 'deal');
  step('won', {});
  lead = syncCrmV2OnWrite(lead, {...lead,wecom:{removed:true}}, {now});
  step('won', {});
  lead = syncCrmV2OnWrite(fresh(), {...fresh(),wecom:{removed:true}}, {now});
  assert.equal(lead.crmV2.stageSource,'system');
  step('lost', { grade:{grade:'S'} });
});


async function fixture(t) {
  const f = await createSalesFixture(t, { startAt:now, customerFacts:{mode:'off'} });
  const {token} = await f.issue();
  const id = f.ids.mine;
  const row = () => f.storage.getCustomer(id);
  const post = async (path, body, status=200) => {
    const res = await f.send('/sales/m-api/customers/'+id+'/'+path, f.cookies.seller,
      {version:row().version, ...body}, {token});
    const data = await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  };
  return { f, id, row, post, crm:()=>row().body.crmV2 };
}

test('真实写接口：未接通不触发，人工阶段锁到下一份有效粘贴，可主动恢复且保护结案', async t => {
  const {f,id,post,crm,row} = await fixture(t);
  const attempt = () => post('quick-note',{text:'稍后再拨', action:'attempt',source:'paste'});
  await attempt();
  assert.equal(crm().stage,'new');
  assert.ok(!crm().firstContactAt && !crm().lastTouchAt);
  assert.ok(!f.storage.doc('chat-grades').get(id));
  const edit = (patch,status) => post('crm',{patch},status);
  await edit({stage:'proposal'});
  assert.equal(crm().stageSource,'manual');
  assert.equal(crm().stageManualSignature,'');
  await attempt();
  assert.equal(crm().stage,'proposal');
  await post('quick-note',{text:'销售补充沟通内容',source:'paste'});
  assert.equal(crm().stage,'contacting');
  assert.equal(crm().stageSource,'auto');
  assert.equal(crm().stageManualSignature,null);
  assert.ok(f.storage.doc('chat-grades').get(id));
  await edit({stage:'appointed'});
  assert.ok(crm().stageManualSignature);
  await edit({stageMode:'auto',stage:'new'},400);
  const result = await edit({stageMode:'auto'});
  assert.equal(result.customer.stage,'contacting');
  assert.equal(result.customer.stageSource,'auto');
  assert.equal(result.version,row().version);
  assert.ok(!JSON.stringify(result).includes('stageManualSignature'));
  await edit({stage:'won'},409);
  await edit({stage:'lost',terminalReason:'refused'});
  await edit({stageMode:'auto'},409);
  await post('quick-note',{text:'留档',source:'paste'});
  assert.equal(crm().stage,'lost');
  assert.equal(f.stats.model,0);
});


function rating(t, options={}) {
  const folder = mkdtempSync(join(tmpdir(),'auto-stage-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder,{recursive:true,force:true}); });
  const lead = fresh();
  storage.insertCustomer(lead);
  const current = () => storage.getCustomer(lead.id).body;
  const messages = [], recordings = [], calls = [];
  const grading = createChatGrading({ storage, load:()=>[current()], readMessages:()=>messages,
    readRecordings:()=>recordings, now:()=>now,
    generate:async ({messages})=>{
      calls.push(messages);
      const {ref,text} = messages.findLast(row=>row.from==='客户');
      return {result:{identity:'unknown',scale:'unknown',grade:text.includes('定金')?'S':'A', evidence:[{ref,quote:text}]}};
    },
    onGradeSettled(id, signals) {
      const next = applyAutoStage(current(),deriveAutoStage({lead:current(),...signals}),{now});
      if (next) storage.updateCustomer(id,()=>next);
    }, ...options });
  return {grading,messages,recordings,calls,current,storage,trigger:()=>grading.triggerNow(lead.id)};
}
const chat = (id,text) => ({id,source:'截图',direction:'incoming',at,text});

test('即时评级与定时扫描合并，撤销后仅剩寒暄为 C，清空回新客', async t => {
  const {grading,messages,calls,current,trigger} = rating(t);
  messages.push(chat('a','您好'));
  await trigger();
  assert.equal(current().crmV2.sabcGrade,'C');
  assert.equal(current().crmV2.stage,'contacting');
  messages.push(chat('b','这个班的费用是多少'));
  await Promise.all([trigger(),trigger(),grading.tick()]);
  assert.equal(calls.length,1);
  assert.equal(current().crmV2.stage,'proposal');
  messages.push(chat('c','怎么交定金'));
  await trigger();
  assert.equal(current().crmV2.stage,'appointed');
  messages.splice(1);
  await trigger();
  assert.equal(current().crmV2.sabcGrade,'C');
  assert.equal(current().crmV2.stage,'contacting');
  messages.length=0;
  await trigger();
  assert.equal(current().crmV2.stage,'new');
  assert.equal(current().crmV2.sabcGrade,'pending');
  assert.equal(calls.length,2);
});


function mediaFixture(t, options) {
  const f = mobileFixture(t,options);
  const id = weComCustomerId(f.corp,'auto-stage');
  f.customer(id,f.seller,{name:'测试客户',stage:'待首联',wecom:{corpId:f.corp,memberId:f.seller.name,externalId:'auto-stage'}});
  const path = 'customers/'+id;
  const row = () => f.storage.getCustomer(id);
  const crm = () => row().body.crmV2;
  const record = () => f.storage.doc('chat-grades').get(id);
  const post = (suffix, body, status=200) => f.http(path+'/'+suffix,{body,status});
  async function upload(suffix,body,status) {
    const {token} = f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
    const url = new URL('/sales/m-api/'+path+'/'+suffix,'https://offline.example');
    const headers = {authorization:'Bearer '+token};
    if (Buffer.isBuffer(body)) headers['content-type']='audio/wav';
    const res = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url,{method:'POST',headers,body}));
    const data = await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  }
  async function review(input) {
    const p = await post('speaker-review',{action:'preview',...input});
    Object.assign(p.lines[0],{name:'顾问',side:'我方'});
    Object.assign(p.lines[1],{name:'客户',side:'客户方',primary:true});
    return post('speaker-review',{action:'confirm',token:p.token,version:p.version,...packSpeakers(p.lines),
      ...(p.recordingId ? {recordingId:p.recordingId} : {...input,occurredAt:'2026-12-09T02:00:00Z'})});
  }
  return {f,id,row,crm,record,post,upload,review};
}

test('截图草稿不推进，确认即规则评级，切回自动、批次撤销与重复提交均按有效材料判断', async t => {
  const {f,id,crm,record,row,post,upload} = mediaFixture(t,{screenshotFetch:()=>Response.json({choices:[{message:{
    content:JSON.stringify({chatPartnerTitle:'测试客户',messages:[{direction:'incoming',content:'您好',imageIndex:0}]})}}]})});
  const data = new FormData();
  data.append('images',new Blob([Buffer.from('89504e470d0a1a0a','hex')],{type:'image/png'}),'test.png');
  const {pendingBatchId} = await upload('screenshots',data,200);
  assert.equal(crm().stage,'new');
  assert.ok(!record());
  await post('screenshots/confirm',{pendingBatchId});
  assert.equal(crm().stage,'contacting');
  assert.equal(crm().stageSource,'auto');
  assert.match(crm().stageBasis,/材料入档/);
  assert.equal(crm().sabcGrade,'C');
  assert.equal(record().source,'规则');
  const version = row().version;
  await post('screenshots/confirm',{pendingBatchId});
  assert.equal(row().version,version);
  const edit = (patch,status) => post('crm',{version:row().version,patch},status);
  await edit({sabcGrade:'C'});
  assert.equal(crm().gradeSource,'manual');
  await edit({sabcGrade:'A',gradeMode:'auto'},400);
  await edit({gradeMode:'auto'});
  assert.equal(crm().gradeSource,'rule');
  const scope = {tenantKey:'tenant',corpId:f.corp,customerId:id,batchId:pendingBatchId};
  const {evidence} = createMobileEvidence({storage:f.storage,folder:f.folder,now:f.now,
    reconcileAutoStage:f.core.reconcileAutoStage}).services(f.storage.open());
  assert.equal(evidence.revokeBatch(scope),1);
  assert.equal(crm().stage,'new');
  assert.equal(crm().sabcGrade,'pending');
  assert.equal(evidence.revokeBatch(scope),0);
});

test('录音上传、未知说话人、核对、撤销及 MD 核对均即时刷新', async t => {
  const {f,id,crm,record,upload,review} = mediaFixture(t,{transcribe:async()=>({})});
  const wav = Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'),Buffer.alloc(16000)]);
  const {recording:{recordingId}} = await upload('recordings?extension=wav',wav,202);
  assert.equal(crm().stage,'contacting');
  assert.ok(record().evidenceKeys.includes('audio:'+recordingId));
  const audio = f.core.recordings;
  const segments = ['你好','怎么付定金'].map((text,i)=>({text,startSec:i/2,endSec:(i+1)/2,speakerId:String(i),speaker:'未知'}));
  audio.finish(audio.claim(),{segments});
  assert.equal(record().hasCustomerEvidence,false);
  assert.equal(crm().stage,'contacting');
  const {version} = await review({recordingId});
  assert.equal(record().hasCustomerEvidence,true);
  assert.equal(record().gradeQueued,true);
  const params = new URLSearchParams({customerId:id,recordingId});
  const res = await audio.handle(new Request('https://offline.example/?'+params,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({action:'revoke',version,reason:'传错文件'})}),f.seller.id,'tenant','recording');
  assert.equal(res.status,200);
  assert.equal(crm().stage,'new');
  assert.equal(record().hasCustomerEvidence,false);
  await review({markdown:'甲：您好\n乙：请问课程如何收费'});
  assert.equal(crm().stage,'contacting');
  assert.equal(record().hasCustomerEvidence,true);
  assert.equal(record().gradeQueued,true);
});

test('人工历史纠偏、同签名、拒绝建议与勿扰保护，正式休眠和结束不能由模型重开', () => {
  const lead = fresh();
  Object.assign(lead.crmV2,{stage:'proposal',stageSource:'manual',contactRestricted:true});
  const derived = deriveAutoStage({lead,grade:{grade:'S'}});
  assert.equal(applyAutoStage(lead,derived,{now,evidenceSignature:'existing'}),null);
  lead.crmV2.stageManualSignature='existing';
  assert.equal(applyAutoStage(lead,derived,{now,evidenceSignature:'existing'}),null);
  const suggestion = suggestionFromAnalysis({outcome:{state:'closed',at},at,signature:'declined'});
  lead.crmV2=mergeSuggestion(lead.crmV2,suggestion,{at,signature:'declined'});
  const next = applyAutoStage(lead,deriveAutoStage({lead,hasUploadedEvidence:true}),{now,evidenceSignature:'next'});
  assert.equal(next.crmV2.aiPendingSuggestion.type,'lost');
  assert.equal(next.crmV2.stage,'contacting');
  assert.equal(next.crmV2.contactRestricted,true);
  for (const stage of ['lost','sleeping']) {
    lead.crmV2.stage=stage;
    assert.equal(deriveAutoStage({lead,grade:{grade:'S'},hasConfirmedAppointment:true}).stage,stage);
  }
});

test('无模型、退避、并发和过期结果均不能重复消耗评级', async t => {
  let enabled=false, calls=0, release;
  const {trigger,messages,current} = rating(t,{hasModel:()=>enabled,generate:async()=>{
    calls++;
    if (calls===1) throw new Error('offline');
    return new Promise(resolve=>{ release=resolve; });
  }});
  messages.push(chat('1','我想咨询费用'));
  await trigger();
  assert.equal(calls,0);
  enabled=true;
  await trigger();
  await trigger();
  assert.equal(calls,1);
  messages.push(chat('2','怎么交定金'));
  const pending = Promise.all([trigger(),trigger()]);
  messages.length=0;
  await trigger();
  release({result:{grade:'S',identity:'unknown',scale:'unknown',evidence:[{ref:'M2',quote:'怎么交定金'}]}});
  await pending;
  assert.equal(calls,2);
  assert.equal(current().crmV2.stage,'new');
});

test('同户在途时多次新增只续评最终一版，旧结论不落库', async t => {
  const seen = [];
  let release;
  const {trigger,messages,current} = rating(t,{generate:async({messages})=>{
    const last=messages.at(-1);
    seen.push(last.text);
    if (seen.length===1) await new Promise(resolve=>{ release=resolve; });
    return {result:{grade:'A',identity:'unknown',scale:'unknown',evidence:[{ref:last.ref,quote:last.text}]}};
  }});
  messages.push(chat('1','问下价格'));
  const first=trigger();
  messages.push(chat('2','还有哪个班'));
  const second=trigger();
  messages.push(chat('3','周末班费用多少'));
  const third=trigger();
  assert.deepEqual(seen,['问下价格']);
  release();
  await Promise.all([first,second,third]);
  assert.deepEqual(seen,['问下价格','周末班费用多少']);
  assert.equal(current().crmV2.stage,'proposal');
});

test('正式预约与撤销读取同一份预约事实，不认未确认建议，重复核对不抖动版本', t => {
  const {f,id,crm,row} = mediaFixture(t);
  const doc = f.storage.doc('appointment-reviews');
  const key='2026-12-10|'+id;
  const check = () => f.core.reconcileAutoStage(id,{triggerGrade:false});
  const event={confirmed:true,by:f.seller.id,scheduledAt:'2026-12-12T12:00',at:new Date(f.now()).toISOString()};
  doc.set(key,{suggestion:{status:'ready',scheduledAt:event.scheduledAt}});
  check();
  assert.equal(crm().stage,'new');
  doc.set(key,{businessEvents:[event]});
  check();
  assert.equal(crm().stage,'appointed');
  const version = row().version;
  check();
  assert.equal(row().version,version);
  doc.set(key,{businessEvents:[event,{...event,confirmed:false}]});
  check();
  assert.equal(crm().stage,'new');
});


test('仅采纳仍有效的本人需求与具体咨询事实，不靠速记关键词推进', async t => {
  const config = {mode:'on'};
  const {f,id,crm,row} = mediaFixture(t,{customerFacts:config});
  const db = f.storage.open();
  const store = createEvidenceStore(db);
  const scope = {tenantKey:'tenant',corpId:f.corp,customerId:id};
  const statements = [['needs','我现在主要是客资少'],['inquiry','视频号怎么做起来']];
  const facts = createCustomerFacts({storage:f.storage,config,tenantFor:()=> 'tenant',getLead:()=>row().body,
    readMessages:()=>readChatMessages(db,'tenant',f.corp,id),readMaterials:()=>[],now:f.now,
    generate:async ({messages})=>({result:{facts:messages.map(({text,ref},i)=>({
      field:statements[i][0],quote:text,value:text,ref,assertion:i?'question':'statement',speaker:'客户',confirmed:true
    }))}})});
  for (const [i,[,content]] of statements.entries()) {
    store.insertMessage({...scope,id:'m'+i,batchId:'b'+i,source:'screenshot_vlm',content,
      direction:'incoming',occurredAt:new Date(f.now()+i).toISOString()});
  }
  const check = () => f.core.reconcileAutoStage(id,{triggerGrade:false});
  check();
  assert.equal(crm().stage,'contacting');
  await facts.organize(row().body);
  check();
  assert.equal(crm().stage,'proposal');
  store.revokeBatch({...scope,batchId:'b1'});
  check();
  assert.equal(crm().stage,'contacting');
});

test('正式成交接口才可写入 won，手工重开和补充聊天不能改写成交', async t => {
  const {f,post,crm,row} = mediaFixture(t);
  const edit = (body,status) => post('crm',{version:row().version,...body},status);
  await edit({stage:'won',dealId:'missing'},409);
  await edit({stage:'appointed'});
  await edit({stageMode:'auto',stage:'new'},400);
  await edit({stageMode:'auto'});
  assert.equal(crm().stage,'new');
  const {deal} = await post('deals',{version:row().version,requestId:'auto-stage-deal',amount:100});
  assert.equal(f.storage.doc('customer-deals').get(deal.id).status,'confirmed');
  assert.equal(crm().stageSource,'deal');
  await edit({stageMode:'auto'},409);
  await edit({stage:'contacting'},409);
  await post('quick-note',{source:'paste',text:'已付款',version:row().version});
  assert.equal(crm().stage,'won');
});

test('说话人改为其他客户方成员及撤销录音都不能保留高阶', async t => {
  const {recordings,current,trigger,calls} = rating(t);
  const part={text:'怎么交定金',speaker:'客户',side:'客户方',primary:true};
  const file={id:'voice',state:'ready',transcriptVersion:1,occurredAt:at,transcript:{segments:[part]}};
  recordings.push(file);
  await trigger();
  assert.equal(current().crmV2.stage,'appointed');
  part.primary=false;
  file.transcriptVersion++;
  await trigger();
  assert.equal(current().crmV2.stage,'contacting');
  file.revokedAt=at;
  await trigger();
  assert.equal(current().crmV2.stage,'new');
  assert.equal(calls.length,1);
});

test('已核对 MD 沿原评级请求落 A，人工调整锁住相同证据，恢复自动不重复调用', async t => {
  let calls=0;
  const {f,id,crm,post,row,review} = mediaFixture(t,{
    env:{DEEPSEEK_API_KEY:'synthetic'},customerFacts:{mode:'off'},
    screenshotFetch:async (_url,init)=>{
      const {messages}=JSON.parse(init.body);
      const input=JSON.parse(messages[1].content);
      if (!input.conversation?.some(r=>r.ref==='D1')) return Response.json({},{status:400});
      calls++;
      const result={identity:'unknown',scale:'unknown',grade:'A',evidence:[{ref:'D1',quote:'课程费用是多少'}]};
      return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
    },
  });
  await review({markdown:'甲：你好\n乙：课程费用是多少'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);
  assert.equal(crm().sabcGrade,'A');
  assert.equal(crm().stage,'proposal');
  assert.equal(crm().stageSource,'auto');
  assert.ok(!crm().stageBasis.includes('课程费用是多少'));
  const edit=patch=>post('crm',{version:row().version,patch});
  await edit({stage:'contacting'});
  f.core.reconcileAutoStage(id);
  assert.equal(crm().stageSource,'manual');
  assert.equal(crm().stage,'contacting');
  await edit({stageMode:'auto'});
  assert.equal(crm().stage,'proposal');
  assert.equal(calls,1);
});
