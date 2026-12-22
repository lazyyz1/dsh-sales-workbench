import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeishuReplyKnowledge, sidebarKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { createCoachModel } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { coachRouteSpec, createCoachRoute } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';

const signal = new AbortController().signal;
const draft = text => ({ text, refs: [] });

function coach({ stage = 'contacting', restricted = false, messages = [],
  drafts = ['平时怎么安排？', '最想改善什么？'].map(draft), ...readers } = {}) {
  const lead = { id: 'C1', tenantKey: 'team', owner: { id: 'rep' }, wecom: { corpId: 'corp' },
    crmV2: { stage, contactRestricted: restricted, sabcGrade: 'A', gradeSource: 'manual', identity: 'single_owner' } };
  const identity = { person: { id: 'rep' }, actor: actorContext('rep', 'sales_rep', () => {}, { tenantId: 'team' }),
    workspaceTenant: () => 'team', session: { sessionKind: 'sales_wecom', corpId: 'corp', bindingId: 7 } };
  const requests = [];
  const generate = createCoachModel({
    modelOptions: () => ({ apiKey: 'fixture', model: 'fixture' }), sandbox: { check() {} }, ai: { admit() {}, settle() {} },
    fetchImpl: async (_url, init) => {
      const { messages: [system, user] } = JSON.parse(init.body);
      assert.equal(system.role, 'system');
      requests.push({ system: system.content, context: JSON.parse(user.content) });
      const content = [{ section: 'diagnosis' }, { delta: '了解情况' }, { section: 'approach' }, { delta: '询问需求' }, { drafts }]
        .map(row => JSON.stringify(row)).join('\n');
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n');
    },
  });
  const route = createCoachRoute({ storage: { getCustomer: () => ({ body: lead }) }, mobileAuth: () => identity,
    customerAccess: { authorize(customer, current) {
      assert.equal(customer.owner.id, current.actor.realActorId);
      assert.equal(customer.tenantKey, current.workspaceTenant());
      assert.equal(customer.wecom.corpId, current.session.corpId);
    } },
    chatWorkspace: { readMessages: () => messages, customerFactsCompact: () => ({ count: messages.length }) },
    streams: { register: () => ({ signal, release() {} }) },
    budget: { run: async (_actor, run, { prepare }) => run(signal, await prepare(signal)) },
    loadKnowledge: () => ({ status: 'unconfigured', candidates: [] }), generate, ...readers });
  async function post(input = {}) {
    const response = await route(new Request('https://example.test' + coachRouteSpec.path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customerId: lead.id, ...input }) }));
    if (!response.ok) return { status: response.status, ...await response.json() };
    const events = (await response.text()).trimEnd().split('\n\n').map(block => {
      const [event, data] = block.split('\n');
      return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
    });
    return { events, ...requests.at(-1) };
  }
  return { post, requests };
}

test('长截图前段通话原位提供给军师，未补录时有提示，补录后不重复引用', async () => {
  const slot={id:'slot',side:'at',channel:'语音通话',at:'2026-12-10T01:00:00Z',status:'pending',recordingIds:[]};
  const messages=[{direction:'incoming',text:'先了解下课程'},{kind:'call',direction:'system',positions:[slot]},
    {direction:'incoming',text:'链接发我'},...Array.from({length:35},(_,i)=>({direction:'outgoing',text:'其他消息'+i}))];
  const recording={id:'r1',state:'ready',transcript:{text:'只约演示',segments:[{speaker:'客户',text:'只约演示'}]}};
  const demo=coach({messages,readRecordings:()=>slot.recordingIds.length?[recording]:[]});
  const missing=await demo.post();
  assert.equal(missing.events[0].data.missingCalls,1);
  assert.match(missing.context.messages[1].text,/原话未知/);
  slot.recordingIds.push('r1');slot.status='ready';
  const ready=await demo.post();
  assert.equal(ready.events[0].data.missingCalls,undefined);
  assert.equal(ready.context.latestCall,undefined);
  assert.match(ready.context.messages[1].text,/客户：只约演示/);
  assert.equal(ready.context.messages[2].text,'链接发我');
  assert.match(ready.system,/缺失内容不得推测/);
});

test('军师只取六项画像值和状态、最近有效转写及在售产品名', async () => {
  const fields = {};
  for (const key of ['region', 'business', 'scale', 'focus', 'needs', 'concerns', 'decision']) {
    fields[key] = { state: 'value', value: '🌱'.repeat(65), manual: false,
      items: [{ excerpt: '档案原话', at: '2026-11-01' }], candidates: ['档案候选'] };
  }
  fields.focus.state = 'unknown';
  fields.needs.value = '了解需求';
  const call = { occurredAt: '2026-11-02T05:00:00Z', duration: 37,
    transcript: { summary: '🌱'.repeat(605), text: '完整转写', segments: [{ speaker: '录音人名' }] } };
  const name = '目录条目-' + fields.needs.value;
  const readers = { dossiers: { view: () => ({ fields }) },
    readProfile: () => ({ products: [{ name, price: '内部价格占位', aliases: ['产品别名'] }] }),
    readRecordings: () => [{ revokedAt: '2026-11-04', transcript: { text: '已撤回' } },
      { state: 'queued' }, call, { transcript: { text: '旧录音' } }] };
  const { context } = await coach(readers).post();
  assert.equal(context.stage, 'contacting');
  assert.equal(context.grade, 'A');
  assert.ok(context.systemTags.includes('目标客户'));
  assert.deepEqual(Object.keys(context.portrait), ['city', 'subject', 'scale', 'needDirection', 'blocker', 'decision']);
  for (const [key, value] of Object.entries(context.portrait)) {
    assert.deepEqual(value, { value: key === 'needDirection' ? '了解需求' : '🌱'.repeat(60), state: 'value' });
  }
  assert.deepEqual(context.latestCall, { occurredAt: call.occurredAt, duration: 37, summary: '🌱'.repeat(600) });
  assert.deepEqual(context.products, [name]);
  assert.doesNotMatch(JSON.stringify(context), /档案原话|档案候选|完整转写|录音人名|已撤回|旧录音|内部价格占位|产品别名/);

  delete call.transcript.summary;
  call.transcript.keyPoints = ['第一点', '第二点'];
  assert.equal((await coach(readers).post()).context.latestCall.summary, '第一点\n第二点');
  delete call.transcript.keyPoints;
  call.transcript.text = '字'.repeat(601);
  assert.equal((await coach(readers).post()).context.latestCall.summary, '字'.repeat(600));
});

test('缺失可选资料时仍可出草稿', async () => {
  for (const readers of [{}, { dossiers: { view: () => null }, readRecordings: () => [{ state: 'queued' }], readProfile: () => ({ products: [] }) }]) {
    const { events, context } = await coach(readers).post();
    assert.equal(events.at(-1).event, 'done');
    for (const key of ['portrait', 'latestCall', 'products']) assert.ok(!Object.hasOwn(context, key));
  }
});

test('模型请求的系统消息按阶段和客户证据选择策略，高客单定制优先', async () => {
  const incoming = text => ({ direction: 'incoming', text });
  const opening = /只破冰和挖需求，不报价/;
  const objection = /认同 → 反问 → 算账\/换路径 → 给二选一的具体动作/;
  const custom = /只收集需求.*转负责人评估.*禁止自行报价.*禁止承诺送软件或保证招生/;
  for (const stage of ['new', 'contacting']) {
    const { system } = await coach({ stage, messages: [{ direction: 'outgoing', text: '怕客户嫌贵' }] }).post();
    assert.match(system, opening);
    assert.doesNotMatch(system, objection);
  }
  for (const reason of ['太贵了', '太远', '没有时间', '再考虑考虑']) {
    assert.match((await coach({ messages: [incoming(reason)] }).post()).system, objection);
  }
  const screenshot = coach({ confirmedBatch: () => ({ text: '我方：您好\n客户：没有时间' }) });
  assert.match((await screenshot.post({ batchIds: ['confirmed'] })).system, objection);
  const pasted = (await coach().post({ pastedText: '客户：不贵\n我方：您是不是觉得太远？' })).system;
  assert.doesNotMatch(pasted, objection);
  assert.doesNotMatch(pasted, opening);
  for (const need of ['定制方案也太贵了', '高客单需求']) {
    const { system } = await coach({ messages: [incoming(need)] }).post();
    assert.match(system, custom);
    assert.doesNotMatch(system, objection);
  }
  const messages = [incoming('你好'), ...Array.from({ length: 30 }, () => ({ direction: 'outgoing', text: '跟进' }))];
  const { system } = await coach({ stage: 'new', messages }).post();
  assert.match(system, /价格只能来自知识库原文/);
  assert.doesNotMatch(system, opening);
  assert.match(system, /每条不超过 180 字/);
});

const presets = { icebreak: /五个.*破冰/, pain_call: /痛点.*电话/, objection: /嫌贵.*太远/,
  group_lock: /团报.*锁位/, after_call: /通话.*留言/ };

test('五个快捷问题映射到问题文本并回显；自由提问优先，非法值为 400', async () => {
  const f = coach();
  for (const [preset, expected] of Object.entries(presets)) {
    const { context, events } = await f.post({ preset });
    assert.match(context.question, expected);
    assert.equal(events[0].data.preset, preset);
    assert.equal(events.at(-1).event, 'done');
  }
  const question = '先问经营情况';
  const combined = (await f.post({ question, preset: 'pain_call' })).context.question;
  assert.ok(combined.startsWith(question));
  assert.match(combined.slice(question.length), presets.pain_call);
  assert.equal((await f.post({ question })).context.question, question);
  for (const preset of [null, '', 123, {}, ['icebreak'], 'toString', 'other']) {
    const result = await f.post({ preset });
    assert.equal(result.status, 400);
    assert.equal(result.code, 'INVALID_ARGUMENT');
  }
  assert.equal(f.requests.length, 7);
});

test('勿扰先于快捷问题及模型执行', async () => {
  const f = coach({ restricted: true });
  for (const preset of [...Object.keys(presets), 'other']) {
    const result = await f.post({ preset });
    assert.equal(result.status, 409);
    assert.equal(result.code, 'CONTACT_RESTRICTED');
  }
  assert.deepEqual(f.requests, []);
});

test('购买评级已拒联、CRM 尚未同步时军师也拦截，暂停和有效复联许可除外', async () => {
  for (const rating of [{ globalStop: {} }, { active: { restriction: { status: 'stopped', allowance: null } } }]) {
    const f = coach({ ratingFor: () => rating });
    const result = await f.post({ question: '怎么回复？' });
    assert.equal(result.status, 409);
    assert.equal(result.code, 'CONTACT_RESTRICTED');
    assert.equal(f.requests.length, 0);
  }
  for (const restriction of [{ status: 'paused' }, { status: 'stopped', allowance: { channel: '微信' } }]) {
    const f = coach({ ratingFor: () => ({ active: { restriction } }) });
    assert.equal((await f.post()).events.at(-1).event, 'done');
  }
});

test('只交付通过出站校验的草稿，保留原编号及最小红线标记', async () => {
  const { events } = await coach({ drafts: ['保证招生', '我们的服务行业第一'].map(draft) }).post();
  assert.deepEqual(events.at(-2), { event: 'drafts', data: { items: [{ id: 'D2', ...draft('我们的服务行业第一'),
    priceVerification: { priceUnverified: false, citations: [] },
    redline: [{ level: 'P1', category: 'ad_absolute' }] }] } });
  assert.equal(events.at(-1).event, 'done');
  assert.doesNotMatch(JSON.stringify(events), /保证招生|quoteRedacted/);
  for (const [texts, code] of [[['保证招生', '包回本'], 'DRAFTS_BLOCKED'],
    [['🌱'.repeat(181), '正常'], 'AI_OUTPUT_INVALID'], [['正常'], 'AI_OUTPUT_INVALID']]) {
    const result = await coach({ drafts: texts.map(draft) }).post();
    assert.equal(result.events.at(-1).event, 'error');
    assert.equal(result.events.at(-1).data.code, code);
    if (code === 'DRAFTS_BLOCKED') assert.equal(result.events.at(-1).data.message, '草稿含违规承诺，已拦截，请换个问法');
    assert.ok(!result.events.some(row => ['done', 'drafts'].includes(row.event)));
  }
});

test('部分知识文档可读时保留候选，全失败与严格模式分别返回 failed', async () => {
  const env = { DSH_SALES_FEISHU_PRODUCT_NODE: 'unavailable', DSH_SALES_FEISHU_PRINCIPLES_NODE: 'policy' };
  const load = createFeishuReplyKnowledge(async args => {
    if (args.some(arg => arg.endsWith('/policy'))) {
      return { document: { content: '<p id="block">退款规则需根据双方确认的交付范围和适用条件进行核对。</p>' } };
    }
    throw Error('unavailable');
  }, env);
  const input = { messages: [{ direction: 'incoming', text: '退款' }] };
  const { knowledgeStatus, knowledge } = await sidebarKnowledge(load, input);
  assert.equal(knowledgeStatus, 'partial');
  assert.equal(knowledge.length, 1);
  assert.equal(knowledge[0].ref, 'K1');
  assert.match(knowledge[0].url, /policy#block$/);
  const { events, context } = await coach({ loadKnowledge: load,
    drafts: [{ text: '我们先核对适用条件。', refs: ['K1'] }, draft('需要确认哪一项？')] }).post({ question: '退款' });
  assert.equal(events[0].data.knowledgeStatus, 'partial');
  assert.deepEqual(context.knowledge, knowledge);
  assert.deepEqual(events.at(-2).data.items[0].refs, ['K1']);
  assert.deepEqual(await load(input, { requireAll: true }), { candidates: [], status: 'failed' });
  assert.equal((await load(input)).status, 'matched');
  const missed = await sidebarKnowledge(load, { messages: [] });
  assert.deepEqual(missed, { knowledgeStatus: 'partial', knowledge: [] });
  const failed = createFeishuReplyKnowledge(async () => { throw Error(); }, env);
  assert.deepEqual(await sidebarKnowledge(failed, input), { knowledgeStatus: 'failed', knowledge: [] });
});
