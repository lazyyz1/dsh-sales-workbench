import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { parseMarkdown, suggestPeople } from '../sales-inbox/modules/merge/speaker-analysis.mjs';
import { materialRows } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { packSpeakers } from '../mobile-client/src/speaker-review.js';
import { coachSequence } from '../sales-inbox/call-context.mjs';
import { customerEvidence } from '../sales-inbox/customer-evidence.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';

const markdown='> # **多人访谈**\n> **2026-12-09 | 10:01**\n\n**销售顾问**\n我是小兰。\n\n**陈老师**\n希望先看演示。\n**发言人4**\n好的。\n**销售顾问**\n下面我们来复盘刚才的谈单。\n**陈老师**\n复盘中的假设，今天就要付款。\n###### **文档部分内容由AI生成，仅供参考**';
function setup(t,options={}) {
  const f=fixture(t,options);
  const add=externalId=>{
    const id=weComCustomerId(f.corp,externalId);
    f.customer(id,f.seller,{name:'陈老师',wecom:{externalId,corpId:f.corp,memberId:f.seller.name}});
    return 'customers/'+id;
  };
  const base=add('speaker-test'),id=base.slice(10);
  const review=(body,status=200,who=f.seller)=>f.http(base+'/speaker-review',{body,status,who});
  const confirm=(preview,more={})=>({action:'confirm',token:preview.token,version:preview.version,
    ...packSpeakers(preview.lines),...(preview.recordingId?{recordingId:preview.recordingId}:{markdown,occurredAt:preview.occurredAt}),...more});
  return {f,base,id,review,confirm,add};
}

test('MD 原始标签、多行正文和会后复盘分界，模型只能推荐，无法替换正文',()=>{
  const source=parseMarkdown(markdown.replace('好的。','好的。\n多行正文'));
  assert.equal(source.lines[2].text,'好的。\n多行正文');
  assert.equal(source.lines.length,5);
  assert.equal(source.occurredAt,'2026-12-09T02:01:00.000Z');
  const result=suggestPeople(source,{name:'陈老师'},{people:[{label:'陈老师',name:'老陈',side:'客户方',text:'伪造'}]});
  assert.equal(result.lines[1].text,'希望先看演示。');
  assert.equal(result.lines[3].scene,'内部复盘');
  assert.equal(result.lines[4].suspect,true);
  assert.throws(()=>parseMarkdown('# 空白文件'));
  assert.throws(()=>parseMarkdown('**没有内容**'));
  assert.equal(parseMarkdown('甲：你好\n乙：谢谢').lines.length,2);
});

test('MD 先预览再入档，跨客户与只读禁止写，重复复用，旧版本冲突，档案更新，不计电话或评级',async t=>{
  const {f,base,id,review,confirm,add}=setup(t);
  const preview=await review({action:'preview',markdown});
  assert.equal(preview.mode,'rules');
  assert.equal((await f.http(base+'/evidence')).recordings,undefined);
  await review({action:'preview',markdown},403,f.manager);
  const before=f.core.followup.checkInput(id).inputVersion;
  const revision=(await f.http(base+'/followups')).mediaRevision;
  const input=confirm(preview);
  await review({...input,indices:[]},422);
  await review({...input,markdown:markdown+'不同内容'},409);
  await review({...input,position:{version:0,side:'after',channel:'手机通话',anchor:'wrong'}},404);
  assert.equal((await f.http(base+'/evidence')).recordings,undefined);
  assert.equal(f.core.followup.progressState(id),null);
  const {recordingId}=await review(input);
  assert.equal((await f.http(base)).customer.archive.progress,'pending');
  assert.equal(f.core.followup.checkInput(id).autoEligible,true);
  assert.notEqual(f.core.followup.checkInput(id).inputVersion,before);
  assert.notEqual((await f.http(base+'/followups')).mediaRevision,revision);
  const page=await f.http(base+'/evidence');
  assert.equal(page.recordings.length,1);
  assert.equal(page.recordings[0].mediaUrl,undefined);
  const path='/followups/transcript?recordingId='+recordingId;
  const detail=await f.http(base+path,{who:f.manager});
  assert.equal(detail.lines[4].scene,'内部复盘');
  assert.equal(detail.lines[0].startSec,null);
  assert.ok(!detail.canReview);
  await f.http(add('other-speaker')+path,{status:404});
  const same=await review({action:'preview',markdown});
  assert.equal(same.recordingId,recordingId);
  assert.equal(same.mode,'confirmed');
  assert.equal(same.duplicate,true);
  same.lines[1].primary=true;
  const next=confirm(same);
  await review(next);
  await review(next,409);
  await f.http(base+path+'&version=1',{status:409});
  const docs=f.storage.read(db=>materialRows(db,{tenantId:'tenant',corpId:f.corp,customerId:id}));
  assert.equal(docs.length,1);
  const evidence=customerEvidence(f.storage.getCustomer(id).body,()=>[],()=>docs);
  assert.equal(evidence.calls.length,0);
  assert.equal(evidence.recordings.length,0);
  assert.equal(evidence.recordingSources.length,3);
  assert.ok(evidence.recordingSources.every(s=>s.from==='人工记录'));
  const coach=JSON.stringify(coachSequence([],docs).messages);
  assert.doesNotMatch(coach,/复盘中的假设/);
  assert.match(coach,/陈老师/);
  assert.match(coach,/希望先看演示/);
});

test('建议分界可以恢复到客户沟通，未知角色不采纳，新版不能越权覆盖',async t=>{
  const {review,confirm}=setup(t);
  const first=await review({action:'preview',markdown});
  const suggestion=suggestPeople(parseMarkdown(markdown),{name:'陈老师'},{
    people:[{label:'发言人4',name:'非法',side:'管理员'}],boundaries:[{start:5,scene:'客户沟通'}]});
  assert.equal(suggestion.lines[2].side,'待确认');
  assert.equal(suggestion.lines[4].scene,'客户沟通');
  first.lines[2].side='第三方';first.lines[2].primary=true;
  await review(confirm(first),422);
  first.lines[2].primary=false;
  const saved=await review(confirm(first));
  const fresh=await review({action:'preview',recordingId:saved.recordingId});
  assert.equal(fresh.lines[2].side,'第三方');
  await review({...confirm(fresh),token:'旧预览'},409);
});

test('已有录音按说话人编号核对，保留时间戳、人工身份、历史版本，未知和第三方不能冒充客户',async t=>{
  const turns=['销售说','本人明确提问','同事意见','培训内容'].map((text,i)=>({
    text,startSec:i/4,endSec:(i+1)/4,speakerId:String(i===3?1:i),speaker:'未知'}));
  const {f,base,id,review,confirm}=setup(t,{transcribe:async()=>({segments:turns})});
  const {token}=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
  const path='/sales/m-api/'+base+'/recordings';
  const wav=Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'),Buffer.alloc(16000)]);
  const res=await f.core.routes.get(routeFor(path).path)(new Request('https://offline.example'+path+'?extension=wav',
    {method:'POST',headers:{'content-type':'audio/wav',authorization:'Bearer '+token},body:wav}));
  const {recording:{recordingId}}=await res.json();
  await f.core.recordings.tick();
  const initial=f.core.recordings.rowsFor(f.storage.getCustomer(id).body,'tenant');
  assert.equal(initial[0].speakerReviewPending,true);
  assert.equal(customerEvidence(f.storage.getCustomer(id).body,()=>[],()=>initial).recordingSources.length,0);
  const preview=await review({action:'preview',recordingId});
  assert.equal(preview.lines[1].label,preview.lines[3].label);
  assert.notEqual(preview.lines[0].label,preview.lines[2].label);
  Object.assign(preview.lines[0],{name:'顾问甲',side:'我方'});
  Object.assign(preview.lines[1],{name:'陈老师',side:'客户方',primary:true});
  Object.assign(preview.lines[2],{name:'外部顾问',side:'第三方'});
  Object.assign(preview.lines[3],{name:'顾问乙',side:'我方',scene:'内部复盘'});
  const receipt=await review(confirm(preview));
  const read=await f.http(base+'/followups/transcript?recordingId='+recordingId);
  assert.equal(read.version,receipt.version);
  assert.equal(read.lines[3].name,'顾问乙');
  assert.equal(read.lines[3].startSec,0.75);
  const again=await review({action:'preview',recordingId});
  assert.equal(again.mode,'confirmed');
  assert.equal(again.lines[2].name,'外部顾问');
  const lead=f.storage.getCustomer(id).body;
  const calls=f.core.recordings.rowsFor(lead,'tenant');
  assert.equal(calls.length,1);
  assert.deepEqual(customerEvidence(lead,()=>[],()=>calls).recordingSources.map(r=>r.from),['销售','客户','未知']);
  assert.doesNotMatch(JSON.stringify(coachSequence([],calls).messages),/培训内容/);
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM audio_transcript_versions').get().n),2);
});
