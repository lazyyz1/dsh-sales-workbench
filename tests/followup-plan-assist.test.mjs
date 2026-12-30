import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { noteDrafts, reminderMinutes } from '../sales-inbox/modules/mobile-api/plan-language.mjs';
import { planSchedule, suggestPlans } from '../sales-inbox/modules/mobile-api/plan-suggestions.mjs';
import { currentPlanHint, recognizePlan } from '../sales-inbox/modules/mobile-api/plan-recognition.mjs';

const when = '2026-12-12T15:00:00+08:00';
const draft = text => noteDrafts(text, when, Date.parse(when));
const shape = item => [item.kind,item.day,item.start,item.end,item.leadMinutes];
const clock = '2026-12-13';
const tasks = id => 'customers/' + id + '/followups';
const extract = id => tasks(id) + '/recognize';
const note = (f, id, text, extra = {}) => f.http('customers/' + id + '/quick-note', {
  body: { version: f.storage.getCustomer(id).version, text, source: 'note', ...extra },
});
test('手填时检查同一人的跨工作号时段，只返回数量和候选时间，改期不与自己冲突',async t=>{
  const f=fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'}});
  f.customer('a'); f.customer('b',f.seller,{wecom:{corpId:f.corp,memberId:'second'}});
  f.customer('other',f.manager);
  const cmd={action:'create',kind:'call',title:'试点沟通',day:'2026-12-10',start:'15:00',end:'15:25',requestId:'a1'};
  const planned=await f.http(tasks('a'),{body:cmd});
  await f.http(tasks('other'),{who:f.manager,body:{...cmd,requestId:'other'}});
  const check=(id,options='')=>tasks(id)+'/availability?day=2026-12-10&start=15:10&end=15:25'+options;
  assert.deepEqual(await f.http(check('b')),{count:1, alternatives:[{start:'15:40',end:'15:55'},{start:'15:55',end:'16:10'}]});
  assert.deepEqual(await f.http(check('a','&exclude='+planned.changedId)),{count:0,alternatives:[]});
  assert.equal((await f.http(check('b','&exclude='+planned.changedId))).count,1);
  await f.http(check('a'),{who:f.boss,status:403});
  await f.http(check('a','&day=2026-12-10'),{status:400});
  await f.http(tasks('a')+'/availability?day=2026-12-10&start=26:00',{status:400});
});

test('相邻消息的两个依据必须都有效，采纳后到点仍是逾期，撤销时间后冻结且不会重建任务',async t=>{
  const f=fixture(t); const id=weComCustomerId(f.corp,'split');
  f.customer(id,f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,externalId:'split'}});
  const store=createEvidenceStore(f.storage.open(),{now:f.now});
  const common={tenantKey:'tenant',corpId:f.corp,customerId:id,source:'wecom_archive',direction:'incoming',timeEstimated:false};
  store.insertMessage({...common,id:'ask',content:'麻烦给我打电话',batchId:'paired',occurredAt:f.now()-30000});
  store.insertMessage({...common,id:'time',content:'今天上午十点半',batchId:'paired',occurredAt:f.now()-15000});
  assert.deepEqual((await f.http(tasks(id))).items,[]);
  // 历史版本已采纳的双来源计划仍须逐个校验，不通过新建议入口创建。
  const messages=f.storage.open().prepare('SELECT id,content,source,direction,version,occurred_at AS occurredAt,batch_id AS batchId,time_estimated AS timeEstimated FROM evidence_messages').all();
  const [one]=suggestPlans({customerId:id,messages,now:f.now()}).items;
  assert.equal(one.timeQuote,'今天上午十点半');
  await f.http(tasks(id),{body:request(one,'accept','go'),status:409});
  f.write(()=>f.storage.doc('a-followup-plans-v1').set(JSON.stringify(['tenant',f.corp,id]),[{...one,state:'open'}]));
  f.advance(40*60*1000);
  const accepted=(await f.http(tasks(id))).items;
  assert.deepEqual(accepted.map(i=>[i.start,i.bucket]),[['10:30','late']]);
  f.write(db=>db.prepare('UPDATE evidence_messages SET revoked_at = ? WHERE id=?').run(new Date(f.now()).toISOString(),'time'));
  const held=(await f.http(tasks(id))).items;
  assert.deepEqual(held.map(i=>[i.state,i.holdCode,i.timeQuote]),[['hold','source',undefined]]);
});
const request = (item, action, requestId) => ({ id:item.id, version:item.version, action, requestId });
const queue = 'customers/followups';

test('速记 · 两个动作各自的时间、提前量和跨周日期，只有同一句可共享日期', () => {
  assert.deepEqual(draft('明天上午十点发课程介绍，然后下午三点半给校长打电话，提前20分钟提醒我').map(shape),
    [['paper',clock,'10:00',null,10],['call',clock,'15:30',null,20]]);
  assert.deepEqual(draft('明天下午两点十五分到三点四十五分电话确认试听时间，提前半小时提醒').map(shape),
    [['call',clock,'14:15','15:45',30]]);
  assert.deepEqual(draft('下周一上午九点，回电确认试点安排。今晚8点微信跟进，不提醒').map(shape),
    [['call','2026-12-14','09:00',null,10],['message','2026-12-12','20:00',null,null]]);
  assert.deepEqual(draft('今天已发资料，明天下午一点半核对场地').map(shape), [['check',clock,'13:30',null,10]]);
  assert.equal(reminderMinutes('提前1小时提醒我'),60);
  assert.equal(reminderMinutes('到点提醒'),0);
  assert.equal(reminderMinutes('提前1600分钟提醒'),null);
  assert.equal(planSchedule('明天中午一点半',when,Date.parse(when)).start,'13:30');
});

test('速记 · 已完成、客户回拨、条件、拒绝和纯观察不排外联，时间模糊仅供内部核对', () => {
  for (const text of ['刚才打电话未接','客户今天已经收到资料','明天先别打电话','明天打电话吗？','明天客户会回电',
    '客户明天来联系我','今天不用发课表了','如果明天下午三点有时间再回电','对方有三个校区，价格偏高','今天电话已打完']) {
    assert.deepEqual(draft(text), [],text);
  }
  for (const text of ['明天下午给校长打电话','明天3点回电','明天14:30或15:30回电','明天约三点左右回电']) {
    assert.deepEqual(draft(text).map(shape),[['check',null,null,null,null]],text);
  }
});

test('内部速记自动给出可单独调整的建议；不影响客户事实、提醒和计数，忽略后不复活', async t => {
  const f = fixture(t); f.customer('one');
  await note(f,'one','明天上午10点发课表，下午3点半电话确认教室，提前15分钟提醒我。');
  const before=f.storage.getCustomer('one').version;
  const page=await f.http(queue+'?bucket=review');
  assert.deepEqual([page.counts.active,page.counts.review,page.due.count],[0,2,0]);
  assert.equal(f.storage.getCustomer('one').version,before);
  assert.ok(page.items.every(it=>it.origin==='note'&&it.sourceType==='quick_note'&&it.quote));
  const paper=page.items.find(it=>it.kind==='paper'),call=page.items.find(it=>it.kind==='call');
  assert.deepEqual(shape(call),['call','2026-12-11','15:30',null,15]);
  await f.http(tasks('one'),{body:request(paper,'ignore','skip')});
  const change={...request(call,'accept','accept-note'),start:'16:30',leadMinutes:20,title:'回电核对两间教室'};
  const changed=await f.http(tasks('one'),{body:change});
  const item=changed.items.find(it=>it.id===changed.changedId);
  assert.deepEqual([item.start,item.leadMinutes,item.title,item.state],['16:30',20,'回电核对两间教室','open']);
  assert.ok(item.quote.includes('电话确认教室'));
  assert.equal((await f.http(tasks('one'),{body:change})).replayed,true);
  assert.equal((await f.http(queue)).counts.review,0);
  assert.equal(f.storage.getCustomer('one').version,before);
  f.storage.updateCustomer('one',row=>({...row,events:row.events.map(e=>({...e,revokedAt:when}))}));
  const held=(await f.http(tasks('one'))).items.find(it=>it.id===call.id);
  assert.deepEqual([held.state,held.holdCode,held.quote],['hold','source',undefined]);
});

test('速记 · 同一预约仅建议一次；旧版日期、粘贴文本与转交前的速记不重复建立待办', async t => {
  const f=fixture(t); f.customer('a'); f.customer('b');
  await note(f,'a','明天下午三点半回电核实试点');
  await note(f,'a','明天下午三点半回电问下进展');
  assert.equal((await f.http(tasks('a'))).items.length,1);
  await note(f,'b','明天回电',{nextFollowAt:'2026-12-11'});
  await note(f,'b','明天15:30打电话',{source:'paste'});
  assert.deepEqual((await f.http(tasks('b'))).items.map(i=>i.origin),['legacy']);
  f.storage.updateCustomer('a',lead=>({...lead,owner:{id:f.manager.id,name:f.manager.name}}));
  assert.equal((await f.http(tasks('a'),{who:f.manager})).items.length,0);
});

test('一句话识别走本人授权路径，不新增任务；只有手动提交才写入，重复事项可识别已有编号',async t=>{
  const f=fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'}});
  f.customer('own'); f.customer('other',f.manager); f.customer('stop',f.seller,{ grade:'D' });
  const body={mode:'sentence', text:'明天上午九点半打电话确认时间，提前30分钟提醒'};
  const preview=await f.http(extract('own'),{body});
  assert.equal(preview.engine,'rule');
  assert.deepEqual(preview.items.map(shape),[['call','2026-12-11','09:30',null,30]]);
  assert.equal((await f.http(tasks('own'))).items.length,0);
  const {kind,title,day,start,end,leadMinutes}=preview.items[0];
  const add=await f.http(tasks('own'),{body:{action:'create',requestId:'manual',kind,title,day,start,end,leadMinutes}});
  assert.equal((await f.http(extract('own'),{body})).items[0].existingId,add.changedId);
  await f.http(extract('own'),{body:{...body,kind:'call'},status:400});
  await f.http(extract('own'),{body:{mode:'recent',text:'借助任意文本'},status:400});
  await f.http(extract('own'),{body,who:f.boss,status:403});
  await f.http(extract('stop'),{body,status:409});
  await f.http(extract('own'),{status:405});
  // 同公司的同事客户可读不可写：识别直接拒绝为只读，不调模型、不写入。
  assert.equal((await f.http(extract('other'),{body,status:403})).code,'READ_ONLY');
  assert.equal((await f.http(tasks('other'),{who:f.manager})).items.length,0);
  const disabled=await f.http(extract('own'),{body:{mode:'sentence',text:'教务老师关心师资稳定性'}});
  assert.deepEqual([disabled.engine,disabled.items.length],['none',0]);
});

function proof(f, name) {
  const id=weComCustomerId(f.corp,name);
  f.customer(id,f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,externalId:name}});
  const store=createEvidenceStore(f.storage.open(),{now:f.now});
  return {id,append:(key,content)=>store.insertMessage({id:key,tenantKey:'tenant',corpId:f.corp,customerId:id,
    source:'screenshot_vlm',batchId:key,direction:'incoming',content,occurredAt:f.now(),timeEstimated:false}),
    revoke:batchId=>store.revokeByBatchId({tenantKey:'tenant',corpId:f.corp,customerId:id,batchId})};
}

const chat = '教务主任担心新课表和旧课表冲突';
const suggestion = {ref:'M1',quote:chat,focus:'新课表和旧课表冲突',kind:'check'};
function aiFixture(t,generate) {
  return fixture(t,{env:{DEEPSEEK_API_KEY:'offline-test-key'},screenshotFetch:async(url,options)=>{
    const payload=JSON.parse(options.body);
    const output=await generate(JSON.parse(payload.messages[1].content));
    return Response.json({model:'offline',choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]});
  }});
}

test('AI 辅助 · 离线模型走标准调用和授权，只有证据支持的片段进入表单。原文撤回后不能继续用旧草稿',async t=>{
  let calls=0,context;
  const f=aiFixture(t,input=>{calls++;context=input;return {items:[suggestion]};});
  const {id,append,revoke}=proof(f,'seller-chat');
  append('m1',chat);
  await f.http(extract(id),{body:{mode:'sentence',text:'明天10:00回电'}});
  assert.equal(calls,0);
  const result=await f.http(extract(id),{body:{mode:'recent'}});
  assert.equal(calls,1);
  assert.deepEqual(Object.keys(context.sources[0]).sort(),['direction','ref','sourceAt','text']);
  assert.deepEqual([result.engine,result.items[0].kind,result.items[0].start],['ai','check',null]);
  assert.equal((await f.http(tasks(id))).items.length,0);
  const {anchor,kind,title}=result.items[0];
  const command={action:'create',requestId:'save',anchor,kind,title,day:'2026-12-11'};
  const saved=await f.http(tasks(id),{body:command});
  assert.equal(saved.items[0].origin,'assisted');
  assert.equal(saved.items[0].quote,chat);
  revoke('m1');
  await f.http(tasks(id),{body:{...command,requestId:'save-again'},status:409});
  const [held]=(await f.http(tasks(id))).items;
  assert.deepEqual([held.state,held.holdCode,held.quote],['hold','source',undefined]);
});

test('AI 辅助 · 模型无权指定时点、捏造原话或把普通顾虑变成回电',async()=>{
  const run=extra=>recognizePlan({request:new Request('https://offline.example'),actor:{},
    input:{lead:{id:'person'},messages:[{id:'m',source:'wecom_archive',direction:'incoming',content:chat,occurredAt:when}],recordings:[]},
    projection:{items:[],pending:[]},note:{mode:'recent'},at:Date.parse(when),
    model:{available:()=>true,run:async()=>({items:[{...suggestion,...extra}]})},recheck(){}});
  for (const change of [{quote:'客户明天会购买'}, {ref:'M3'}, {start:'10:00'}, {focus:'他们已同意'}])
    await assert.rejects(run(change),{code:'AI_OUTPUT_INVALID'});
  assert.equal((await run({kind:'call'})).items[0].kind,'check');
});

test('AI 辅助 · 模型返回前转交客户、撤销材料或新增勿扰时不把建议交给旧视图',async t=>{
  let change;
  const f=aiFixture(t,()=>{change();return {items:[suggestion]};});
  const a=proof(f,'transfer'),b=proof(f,'withdraw'),c=proof(f,'forbid');
  for(const [i,record] of [a,b,c].entries())record.append('chat-'+i,chat);
  const body={mode:'recent'};
  change=()=>f.storage.updateCustomer(a.id,row=>({...row,owner:{id:f.manager.id,name:f.manager.name}}));
  // 模型返回前客户已转交：原负责人退回只读，建议不交付。
  assert.equal((await f.http(extract(a.id),{body,status:403})).code,'READ_ONLY');
  change=()=>b.revoke('chat-1');
  await f.http(extract(b.id),{body,status:409});
  change=()=>c.append('stop','不要再联系我');
  assert.equal((await f.http(extract(c.id),{body,status:409})).code,'CONTACT_RESTRICTED');
});
test('空白计划卡只在授权画像与最新原话一致时复用 AI 下一步，不自动排期也不重新请求模型',()=>{
  const row={id:'message-1',direction:'incoming',source:'wecom_archive',content:'想了解试听课安排',occurredAt:when};
  const input={lead:{id:'one',owner:{id:'seller'}},messages:[row],recordings:[]};
  const analysis={id:'snapshot',owner:'seller',leadId:'one',signature:'current',unified:true,at:when,
    nextAction:'先核对试听课安排，再确认参加人数',evidence:['message-1']};
  const hint=(patch={},projection={items:[]},source=input)=>currentPlanHint(source,projection,{
    latest:()=>({...analysis,...patch}),signature:()=>analysis.signature,run:()=>assert.fail('should not call model')},Date.parse(when));
  assert.deepEqual([hint().kind,hint().start,hint().day,hint().quote],['check',null,null,row.content]);
  for(const patch of [{partial:true},{signature:'stale'},{owner:'old'},{leadId:'other'},{at:'2026-11-01T00:00:00Z'},
    {evidence:['withdrawn']},{nextAction:'保证提分'}]) assert.equal(hint(patch),undefined);
  assert.equal(hint({},{restriction:'stop',items:[]}),undefined);
  assert.equal(hint({},{items:[{state:'open'}]}),undefined);
  assert.equal(hint({},{items:[]},{...input,messages:[{...row,revokedAt:when}]}),undefined);
});

test('被动速记只显示未来明确动作，主动识别保留今日已过时间供修改',async t=>{
  const f=fixture(t); f.customer('today');
  for (const text of ['回头再联系','今天发资料','今天下午打电话','今天上午九点回电','明天核对资料','今天下午三点回电','明天发课表'])
    await note(f,'today',text);
  const page=await f.http(tasks('today'));
  assert.deepEqual(page.items.map(item=>item.kind).sort(),['call','paper']);
  const result=await f.http(extract('today'),{body:{mode:'sentence',text:'今天上午九点回电'}});
  assert.equal(result.items[0].start,'09:00');
  assert.match(result.message,/明天/);
  assert.equal((await f.http(queue)).counts.active,0);
});

test('主动提取当日已过预约只给可修改草稿，不需要额外模型调用',async t=>{
  const f=aiFixture(t,()=>assert.fail('不应调用模型'));
  const {id,append}=proof(f,'past');
  append('morning','今天上午九点回电');
  const page=await f.http(extract(id),{body:{mode:'recent'}});
  assert.equal(page.engine,'rule');
  assert.match(page.message,/已处理可忽略/);
  assert.equal(page.items[0].start,'09:00');
  assert.ok(page.items[0].anchor);
  assert.deepEqual((await f.http(tasks(id))).items,[]);
});
