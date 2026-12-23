import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setupSpeakerStore, speakerReview, materialRows } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { gradeAnchor } from '../sales-inbox/modules/mobile-api/grade-evidence.mjs';
import { dailyPreview, windowRecordings } from '../sales-inbox/daily-metrics.mjs';
import { dailyAccountPreview } from '../sales-inbox/daily-accounts.mjs';
import { createDailyChanges } from '../sales-inbox/daily-changes.mjs';
import { gradeConversation, validateChatGrade } from '../sales-inbox/chat-grading.mjs';
import { assessCall } from '../sales-inbox/markdown-calls.mjs';
import { callCases } from './profile-dialogues.mjs';
import { materialTurns, segmentsFor, extractSegment, triage } from '../sales-inbox/customer-fact-materials.mjs';

const assessment={scene:'phone',confidence:'high',turns:[1,2]};
const scope={tenantId:'t',corpId:'corp',customerId:'lead'};
const lead={id:'lead',owner:{id:'owner'},wecom:{corpId:'corp',memberId:'sales'},events:[]};
const stamp='2026-12-23T14:00:00.000Z', start=Date.parse(stamp);
const window={start,end:start+86400000};
function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  setupSpeakerStore(db);
  db.exec('CREATE TABLE phone_recordings(recording_id TEXT,tenant TEXT,customer_id TEXT,body TEXT)');
  const storage={read:fn=>fn(db),transaction:fn=>fn(),doc:()=>({update:()=>{}})};
  async function upload(words,model=assessment,{primary=true,time=stamp,existing}={}) {
    const source=existing?{recordingId:existing}:{markdown:words.map((s,i)=>(i%2?'客户':'销售')+'：'+s).join('\n')};
    const send=input=>speakerReview({db,scope,actor:'owner',storage,now:()=>start,queue(){},authorize:()=>lead,
      analyze:async()=>({callAssessment:model}),input:{...source,...input}});
    const {token,version,lines}=await send({action:'preview'});
    return send({action:'confirm',token,version,occurredAt:time,
      choices:[['我方','我方','客户沟通',false,''],['本人','客户方','客户沟通',primary,'']],indices:lines.map((_,i)=>i%2)});
  }
  const preview=(win=window)=>{
    const args={date:'2026-12-24',today:'2026-12-24',window:win,tenant:'t',leads:[lead],people:[{id:'owner'}],
      recordings:windowRecordings(db,'t',win.start,win.end)};
    const {phoneCalls,communicationConfirmed}=dailyPreview(args).totals;
    const account=dailyAccountPreview({...args,rosterStart:0,directory:{accounts:new Map()}}).totals;
    assert.deepEqual([account.phoneCalls,account.communicationConfirmed],[phoneCalls,communicationConfirmed]);
    return [phoneCalls,communicationConfirmed];
  };
  return {db,upload,preview,storage};
}

test('电话和微信语音转录在确认日 22 点切日，重复材料及同分钟录音去重，有效沟通一户一次',async t=>{
  const {db,upload,preview}=setup(t);
  const phone=callCases[0][2];
  assert.equal((await upload(phone)).phoneTranscript,true);
  assert.deepEqual(preview(),[1,1]);
  assert.deepEqual(preview({start:start-86400000,end:start}),[0,0]);
  await upload(phone.map(s=>s+'。'),assessment,{time:new Date(start-3600000).toISOString()});
  assert.deepEqual(preview(),[1,1]);
  await upload(callCases[1][2],assessment,{time:new Date(start-7200000).toISOString()});
  assert.deepEqual(preview(),[2,1]);
  db.prepare('INSERT INTO phone_recordings VALUES(1,?,?,?)').run('t','lead',JSON.stringify({uploadedBy:'owner',uploadedAt:stamp,occurredAt:stamp}));
  assert.deepEqual(preview(),[2,1]);
  assert.equal(windowRecordings(db,'other',start,window.end)(lead),undefined);
});

test('核对版本变更撤销 MD 资格，失效版本不能用于评级，已同步窗口重新核算',async t=>{
  const {db,upload,preview,storage}=setup(t);
  const changes=createDailyChanges(storage);
  const day='2026-12-24';
  const version=changes.watch(day,window);
  const {recordingId}=await upload(callCases[1][2]);
  assert.ok(changes.current(day)>version);
  const docs=()=>materialRows(db,scope);
  const conv=gradeConversation([],docs());
  const quote='想问你们的校长培训几天';
  assert.equal(conv[0].ref,'D1');
  assert.match(conv[0].salesContext,/微信语音/);
  assert.equal(validateChatGrade({grade:'A',identity:'teacher',scale:'small',evidence:[{quote,ref:'D1'}]},conv).grade,'A');
  const input={source:'markdown',evidenceId:'recording:'+recordingId+':1',quote,transcriptVersion:1};
  assert.equal(gradeAnchor(db,scope,'A',input).source,'markdown');
  const revision=changes.current(day);
  await upload([],assessment,{existing:recordingId,primary:false});
  assert.ok(changes.current(day)>revision);
  assert.deepEqual(preview(),[0,0]);
  assert.deepEqual(gradeConversation([],docs()),[]);
  assert.throws(()=>gradeAnchor(db,scope,'A',input));
});

test('模型不确定、单方、复盘、重复问候、脚本、引用不符、非本人均不计通话',async t=>{
  const {upload,preview}=setup(t);
  await upload(callCases[0][2],null);
  await upload(callCases[1][2],assessment,{primary:false});
  assert.deepEqual(preview(),[0,0]);
  const lines=callCases[0][2].map((text,i)=>({text,label:String(i%2),primary:true,scene:'客户沟通',side:i%2?'客户方':'我方'}));
  const plain=['您想报几位？目前还有位置。','我们校区准备报两位老师，费用呢？','两位可以参加本月培训。您想报哪期？','下个月还有合适的时间和地点吗？'].map((text,i)=>({...lines[i],text}));
  assert.equal(assessCall(plain,assessment),null,'普通问答即便模型高置信也不能计通话');
  assert.ok(assessCall(plain.map((r,i)=>({...r,startSec:i*5})),assessment),'连续、双向的带时码转录');
  assert.equal(assessCall(plain.map(r=>({...r,startSec:0})),assessment),null);
  for(const a of [{scene:'other'},{confidence:'low'},{turns:[1,3]},{turns:[2,99]}])
    assert.equal(assessCall(lines,{...assessment,...a}),null);
  for(const rows of [lines.slice(0,2),lines.map(r=>({...r,scene:'内部复盘'})),lines.map(r=>({...r,side:'我方'})),
    lines.map(r=>({...r,text:'喂喂您好'})),lines.map(r=>({...r,text:'模拟通话'+r.text}))])assert.equal(assessCall(rows,assessment),null);
});

test('竞品须为客户在用的同类服务，识别错类和否定，核实前三条之外仍可处理',()=>{
  for(const [text,value,keep] of [['我不用豆包','豆包',false],['剪映一直在用','剪映',false],['去年停用了校长营','校长营',false],
    ['我在跟校长营学招生','校长营',true],['我朋友报的校长营','校长营',false]]) {
    const [segment]=segmentsFor(materialTurns(lead,[{id:'m',direction:'incoming',text,at:stamp}],[]));
    const rows=extractSegment(segment,{facts:[{ref:'t1',field:'competitor',quote:value,value,assertion:'statement',level:'sure',subject:'customer',usage:'active',category:'peer'}]});
    assert.equal(rows.length,Number(keep),text);
  }
  const rows=['needs','role','decision','budget','agreement','contact'].map((field,id)=>({id,field,level:'ask',value:field,at:stamp}));
  assert.deepEqual(triage(rows),{key:3,more:3});
  assert.deepEqual(rows.filter(r=>!r.minor).map(r=>r.field),['decision','agreement','contact']);
  assert.ok(rows.every(r=>!r.tentative));
});

test('补交录音与已统计的 MD 分属两个业务日时，重算原日且只计一次',async t=>{
  const {db,upload,preview,storage}=setup(t);
  const day='2026-12-24',changes=createDailyChanges(storage);
  changes.watch(day,window);
  await upload(callCases[0][2]);
  const previous=changes.current(day);
  assert.deepEqual(preview(),[1,1]);
  const tomorrow={start:window.end,end:window.end+86400000};
  db.prepare('INSERT INTO phone_recordings VALUES(1,?,?,?)').run('t','lead',JSON.stringify({
    uploadedBy:'owner',uploadedAt:new Date(tomorrow.start).toISOString(),occurredAt:stamp}));
  assert.ok(changes.current(day)>previous);
  assert.deepEqual(preview(),[0,0]);
  assert.deepEqual(preview(tomorrow),[1,1]);
});

test('双向通话中询问线上培训不应当成线上会议，标题和提到电话不足以认定通话',()=>{
  const dialog=words=>words.map((text,i)=>({label:String(i%2),scene:'客户沟通',side:i%2?'客户方':'我方',primary:!!(i%2),text}));
  const lines=dialog(callCases[0][2]);
  lines[3].text='上个月大概有十来个吧，线上培训怎么收费？';
  assert.ok(assessCall(lines,assessment));
  assert.equal(assessCall(dialog(['电话联系记录，上午有过沟通','校长想要了解明年招生方案','补充记录，要求下周尽快发货','校长对交付时间没有要求']),assessment),null);
});

test('规模简答承接前一句的单位，不把每月新增当作现有学员',()=>{
  for(const [question,text,value,unit] of [
    ['校区现在有几个？','两个','两个校区','校区'],
    ['现在有多少学生？','三百不到','学生三百不到','学生'],
    ['一个月能招多少学生？','五六个','每月招五六个学生',null]
  ]) {
    const [segment]=segmentsFor(materialTurns(lead,[{id:'q',direction:'outgoing',at:stamp,text:question},{id:'a',direction:'incoming',at:stamp,text}],[]));
    const [fact]=extractSegment(segment,{facts:[{field:'scale',ref:'t2',value,quote:text,level:'sure',subject:'customer',assertion:'statement'}]});
    if (!unit) assert.equal(fact,undefined);
    else {
      assert.equal(fact.interpretation,unit+' · '+text);
      assert.equal(fact.excerpt,text);
      assert.equal(fact.questionId,'q');
    }
  }
});

test('二次复核只筛除错误候选，保留联系限制和撤回，不得凭模型新增事实',async()=>{
  const {verifyAutomaticFacts}=await import('../sales-inbox/customer-fact-materials.mjs');
  const facts=[{confirmed:true,field:'business',value:'合成科目'},{confirmed:true,field:'focus',value:'不明事项'},
    {confirmed:true,field:'decision',value:'需确认'},{confirmed:false,field:'role',level:'ask'},
    {confirmed:true,field:'contact',restriction:'stop'},{confirmed:true,field:'agreement',action:'withdraw'}];
  const kept=await verifyAutomaticFacts(facts,[],async ({context})=>{
    assert.deepEqual(context.candidates.map(c=>c.field),['business','focus','decision']);
    return {result:{keep:[0],facts:[{field:'budget',value:'伪造'}]}};
  });
  assert.deepEqual(kept.map(f=>f.field),['business','decision','role','contact','agreement']);
  assert.equal(kept[1].confirmed,false);
  assert.equal(kept[1].level,'ask');
  assert.equal(kept[2].confirmed,false);
  assert.equal(kept[3].restriction,'stop');
  await assert.rejects(verifyAutomaticFacts(facts,[],async()=>({result:{keep:[8]}})));
});

test('系统状态、领取口令、已完成待办、临时到访的地名不能直接入画像',()=>{
  for(const [field,text,value] of [
    ['agreement','对方已取消','对方已取消'],['agreement','听课','听课'],
    ['customerAction','已经预约好了','已经预约好了'],['region','刚来广州','广州'],
    ['region','北京某某视频号名片','北京'],['focus','1','1'],['role','我是校区','校区']
  ]) {
    const [segment]=segmentsFor(materialTurns(lead,[{id:'a',direction:'incoming',at:stamp,text}],[]));
    const rows=extractSegment(segment,{facts:[{ref:'t1',field,value,quote:text,assertion:'statement',level:'sure',subject:'customer'}]});
    assert.ok(!rows.some(r=>r.confirmed&&!r.action),field);
  }
});

test('复核通过仍要核对原文语境，个人所在地、表情后孤立科目和无对象计划留作待证实',async()=>{
  const {verifyAutomaticFacts}=await import('../sales-inbox/customer-fact-materials.mjs');
  for(const [field,prompt,quote,expected] of [
    ['region','你刚到哪里？','宁波',false],['region','校区开在哪儿？','宁波',true],
    ['business','[微笑]','美术',false],['business','教的什么科目？','美术',true],
    ['focus','您的目标呢？','后期想扩大',false],['focus','您的目标呢？','扩大招生规模',true],
  ]) {
    const messages=[{from:'销售',text:prompt},{from:'客户',text:quote}];
    const items=[{confirmed:true,evidenceId:'m2',field,value:quote,excerpt:quote}];
    const [r]=await verifyAutomaticFacts(items,messages,async()=>({result:{keep:[0]}}),messages.map((m,i)=>({...m,evidenceId:'m'+(i+1)})));
    assert.equal(r.confirmed,expected);
    if(!expected) assert.equal(r.level,'tentative');
  }
});
