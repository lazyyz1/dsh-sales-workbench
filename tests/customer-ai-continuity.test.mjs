import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { createFeishuReplyKnowledge, replyKnowledgeSources } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { createGradeSuggestions } from '../sales-inbox/sales-grading.mjs';

const lead = { id: 'fixture-lead', name: '测试客户', owner: {id:'seller'}, stage:'已跟进',
  nextAt: '2026-11-24', nextStep: '周三发合同', note: '内部备注', contactRestriction: '请用文字，不要电话' };
const row = (id, text, direction='incoming', at='2026-11-11T09:00:00+08:00') => ({ id,text,direction,at });
const api = body => new Request('http://127.0.0.1/api/sales/chat-workspace', body ?
  { method: 'POST', headers: {'content-type':'application/json'}, body:JSON.stringify({leadId:lead.id,...body}) } : {});

test('AI receives formal plan and historical evidence, marks a changed plan stale and retains contact limits', async () => {
  const folder=mkdtempSync(join(tmpdir(),'sales-ai-context-'));
  let records=[
    row('early','预算是三十万，需要老板拍板。我们需要销售管理系统。不要电话联系。'),
    ...Array.from({length:55},(_,index)=>row('filler'+index,'你好','incoming','2026-11-12T09:00:00+08:00')),
    row('outgoing','您预算五十万吧','outgoing','2026-11-14T09:00:00+08:00'),
  ];
  let customer={...lead};
  let captured;
  const workspace=createChatWorkspace({folder,archivePath:join(folder,'missing.db'),loadLeads:()=>[customer],
    localWeCom:{summary:()=>({messages:records})},
    async generate(input) {
      captured=input;
      return {summary:'客户希望继续用文字沟通',approach:'核对合同',draft:'我可以把合同发给您看。',
        evidence:[input.messages.at(-1).id]};
    },
  });
  assert.equal((await workspace(api({action:'reply'}),'seller','open-a')).status,200);
  assert.equal(captured.messages.length,24);
  assert.equal(captured.customerContext.plan.nextStep,'周三发合同');
  assert.ok(captured.longTermFacts.some(fact=>fact.kind==='budget' && fact.evidenceId==='early'));
  assert.ok(captured.longTermFacts.some(fact=>fact.kind==='contact' && /不要电话/.test(fact.value)));
  assert.ok(!captured.longTermFacts.some(fact=>fact.evidenceId==='outgoing'));
  customer={...customer,nextStep:'先核对合同条款'};
  const view=await (await workspace(api(),'seller','open-a')).json();
  assert.equal(view.active.replyHistory[0].stale,true);
  const elsewhere=await (await workspace(api(),'seller','open-b')).json();
  assert.notEqual(view.active.draftScope,elsewhere.active.draftScope);
  records=[row('retro','预算为六十万','incoming','2026-11-09T09:00:00+08:00'),...records,
    row('withdraw','目前预算尚未批准','incoming','2026-11-16T09:00:00+08:00')];
  assert.equal((await workspace(api({action:'reply'}),'seller')).status,200);
  assert.equal(captured.longTermFacts.find(fact=>fact.kind==='budget').evidenceId,'withdraw');
  assert.equal(captured.longTermFacts.find(fact=>fact.kind==='budget').state,'已撤回或未批准');
});

test('knowledge retrieval follows the current product even when the question has no name', async t => {
  const old = replyKnowledgeSources.map(item=>item.token);
  replyKnowledgeSources[0].token='fixture-products';
  replyKnowledgeSources[1].token='fixture-principles';
  t.after(()=>replyKnowledgeSources.forEach((item,index)=>{item.token=old[index];}));
  const knowledge = createFeishuReplyKnowledge(async args=>({document:{revision_id:12,
    content:args.join(' ').includes('fixture-principles')
      ? '<h2>规则</h2><p id="p">报价前核对客户当前产品和业务目标，把明确证据写进说明。</p>'
      : '<h2>招生获客坊价格</h2><p id="a">招生获客坊价格与费用按这一期交付方案和权限的确认范围计算。</p><h2>校区经营坊价格</h2><p id="b">校区经营坊价格和费用以本期报名材料中的标准执行。</p>',
  }}));
  const first=[row('a','我来介绍招生获客坊','outgoing'),row('b','多少钱')];
  const answer=await knowledge({messages:first,followups:[]});
  assert.ok(answer.candidates.some(item=>item.url.endsWith('#a')));
  assert.ok(answer.principles.length);
  const switched=await knowledge({messages:[...first,row('c','我们接着讲校区经营坊','outgoing'),row('d','多少钱')],followups:[]});
  assert.ok(switched.candidates.some(item=>item.url.endsWith('#b')));
  assert.ok(!switched.candidates.some(item=>item.url.endsWith('#a')));
});

test('a review with no legacy binding can become a draft and a revised cited message blocks publication', async () => {
  const folder=mkdtempSync(join(tmpdir(),'sales-real-cases-'));
  let messages=[row('review-source','客户希望确认合同和付款流程')];
  const workspace=createChatWorkspace({folder,archivePath:join(folder,'missing.db'),loadLeads:()=>[lead],
    localWeCom:{summary:()=>({messages})},
    generate:async()=>({summary:'客户需要合同信息',approach:'核实合同',draft:'先核合同条款',evidence:['review-source']}),
  });
  const response=await workspace(api({action:'review'}),'manager');
  const review=(await response.json()).active.reviewHistory[0];
  assert.equal(review.chatKey,null);
  messages=[...messages,row('unrelated','你好')];
  const draft=await workspace(api({action:'case-draft',reviewId:review.id,title:'按证据核合同',situation:'客户需要合同',
    actionText:'查合同条款',lesson:'核实后回复',tags:'合同',outcome:'已成交'}),'manager');
  assert.equal(draft.status,200);
  const data=await draft.json();
  assert.equal(data.cases[0].outcome,'待确认');
  messages=messages.map(item=>item.id==='review-source'?{...item,text:'请取消方案'}:item);
  assert.equal((await workspace(api({action:'case-publish',caseId:data.cases[0].id}),'manager')).status,409);
});

test('contract questions with a concrete need remain valid consultation evidence', async () => {
  const folder=mkdtempSync(join(tmpdir(),'sales-grade-context-'));
  const service=createGradeSuggestions({file:join(folder,'grade.json'),
    readMessages:()=>[{from:'客户',at:'2026-11-11T09:00:00+08:00',text:'我们需要销售管理系统'},
      {from:'客户',at:'2026-11-11T09:01:00+08:00',text:'合同发我，付款流程一起说明'}],
    async generate() {return {result:{need:['M1'],consult:['M2'],advance:[],resources:[],decision:[],interest:[],deferred:[],
      declined:[],limitedContact:[],weak:[],missing:[],nextAction:'核对合同条款'}};},
  });
  await service.suggest(lead);
  assert.equal(service.inspect(lead).suggestion.grade,'A');
});
