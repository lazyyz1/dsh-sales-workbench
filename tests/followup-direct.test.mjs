import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectFollowupRunner, directFollowupArgs, directFollowupInstructions } from '../sales-inbox/followup-direct.mjs';
import { collectAfterCutoff } from '../sales-inbox/collector/protocol.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { generateFollowupNotes } from '../sales-inbox/profile.mjs';

const context = { inputVersion: 'v1', units: [
  { id: 'u1', sources: [{ ref: 'R1', from: '客户', text: '这个课多少钱 a' }] },
  { id: 'u2', sources: [{ ref: 'R2', from: '销售', text: '我们有周末班和晚班' }] }] };

test('direct follow-up instructions ask for JSON and drop tool-calling steps', () => {
  assert.match(directFollowupInstructions, /只输出一个 JSON 对象/);
  assert.doesNotMatch(directFollowupInstructions, /先调用读取工具|调用保存并发布工具/);
});

test('model notes are reshaped to one entry per unit with clean quotes', () => {
  const args = directFollowupArgs({
    notes: [
      { unit: 'u1', title: '客户问价格', customer: [{ ref: 'R1', text: '多少钱' }, { ref: 'R1' }, 'bad'], sales: [], results: [], blockers: [], keep: true },
      { unit: 'other', customer: [{ ref: 'R9', text: 'x' }] },
    ],
    minutes: { tldr: '客户在问价格' },
  }, context);
  assert.equal(args.inputVersion, 'v1');
  assert.deepEqual(args.notes.map(note => note.unit), ['u1', 'u2']);
  assert.deepEqual(args.notes[0].customer, [{ ref: 'R1', text: '多少钱' }]);
  assert.equal(args.notes[0].title, '客户问价格');
  assert.deepEqual(args.notes[1], { unit: 'u2', customer: [], sales: [], results: [], blockers: [] });
  assert.deepEqual(args.minutes, { tldr: '客户在问价格' });
});

test('keep only goes on selected units, matching the save check', () => {
  const plain = directFollowupArgs({ notes: [{ unit: 'u1', keep: true }, { unit: 'u2', keep: false }] }, context);
  assert.deepEqual(plain.notes.map(note => 'keep' in note), [false, false]);
  const selected = { ...context, units: [{ ...context.units[0], selected: true }, context.units[1]] };
  assert.deepEqual(directFollowupArgs({ notes: [{ unit: 'u1', keep: true }, { unit: 'u2', keep: true }] }, selected)
    .notes.map(note => note.keep), [true, undefined]);
});

test('quotes that do not match the source text or speaker are dropped before saving', () => {
  const args = directFollowupArgs({ notes: [
    { unit: 'u1', customer: [{ ref: 'R1', text: '多少钱' }, { ref: 'R1', text: '客户没说过的话' }], results: [{ ref: 'R9', text: '多少钱' }] },
    { unit: 'u2', customer: [{ ref: 'R2', text: '周末班' }], sales: [{ ref: 'R2', text: '周末班和晚班' }] },
  ] }, context);
  assert.deepEqual(args.notes[0].customer, [{ ref: 'R1', text: '多少钱' }]);
  assert.deepEqual(args.notes[0].results, []);
  assert.deepEqual(args.notes[1].customer, []);
  assert.deepEqual(args.notes[1].sales, [{ ref: 'R2', text: '周末班和晚班' }]);
});

test('conversation keep without any checkable quote becomes no progress', () => {
  const args = directFollowupArgs({ notes: [{ unit: 'u1', keep: true, customer: [{ ref: 'R1', text: '编的' }] },
    { unit: 'u2', keep: true, sales: [{ ref: 'R2', text: '晚班' }] }] }, { ...context, mode: 'conversation' });
  assert.deepEqual(args.notes.map(note => note.keep), [false, true]);
});

test('conversation mode always says keep, retrospective mode keeps only the review', () => {
  const conversation = directFollowupArgs({ notes: [{ unit: 'u1' }] }, { ...context, mode: 'conversation' });
  assert.deepEqual(conversation.notes.map(note => note.keep), [false, false]);
  const review = directFollowupArgs({ notes: [{ unit: 'u1', customer: [{ ref: 'R1', text: 'a' }],
    retrospective: { effective: '回得快', gap: '没问预算', next: '问预算', evidence: [{ ref: 'R1', text: 'a' }] } }], minutes: { tldr: 'x' } },
  { ...context, mode: 'retrospective' });
  assert.deepEqual(review.notes[0].customer, []);
  assert.equal(review.notes[0].retrospective.gap, '没问预算');
  assert.equal(review.minutes, undefined);
});

test('runner reads context, saves the model notes and reports a save rejection as a failure', async () => {
  const calls = [];
  const service = {
    context: async (task, args, trace) => { calls.push(['context', trace.tool]); return context; },
    save: async (task, args) => { calls.push(['save', args.notes.length]); if (task.reject) throw new RequestError(409, '客户资料已变化'); return { state: 'saved' }; },
    result: async () => { calls.push(['result']); return { state: 'saved' }; },
  };
  const runner = createDirectFollowupRunner({ hasModel: () => true, model: () => 'deepseek-chat',
    generate: async input => { calls.push(['model', input.context.inputVersion]); return { result: { notes: [] }, model: 'deepseek-chat' }; } });
  assert.equal(runner.status().ready, true);
  const ok = await runner.run({ id: 't1' }, service);
  assert.deepEqual(ok.failures, []);
  assert.deepEqual(calls, [['context', 'context'], ['model', 'v1'], ['save', 2], ['result']]);
  const rejected = await runner.run({ id: 't2', reject: true }, service);
  assert.equal(rejected.failures[0].issue, '客户资料已变化');
});

test('runner is not ready without a model', async () => {
  const runner = createDirectFollowupRunner({ hasModel: () => false, generate: async () => ({}) });
  assert.equal(runner.status().ready, false);
  await assert.rejects(runner.run({ id: 't' }, {}), { code: 'HARNESS_UNAVAILABLE' });
});

test('daily collection moves to just after the daily report cutoff', () => {
  assert.equal(collectAfterCutoff('18:30', '19:00'), '19:05');
  assert.equal(collectAfterCutoff('19:30', '19:00'), '19:30');
  assert.equal(collectAfterCutoff('19:05', '19:00'), '19:05');
  assert.equal(collectAfterCutoff('', '21:30'), '21:35');
  assert.equal(collectAfterCutoff('18:30', '23:57'), '23:59');
  assert.equal(collectAfterCutoff('18:30', undefined), '18:30');
});

test('direct follow-up counts one model request and takes no second Harness quota slot', async t => {
  const { fixture, notesFor } = await import('./fixtures/followup-data.mjs');
  const { createAiShadow } = await import('../sales-inbox/ai-shadow.mjs');
  const timeout = t.mock.method(AbortSignal, 'timeout');
  let ai;
  const runner = createDirectFollowupRunner({ hasModel: () => true, generate: input => {
    const fetchImpl = ai.wrapModel(async (_url, init) => {
      assert.equal(init.signal.aborted, false);
      const body = JSON.parse(init.body);
      assert.equal(body.max_tokens, 6000);
      assert.deepEqual(body.thinking, { type: 'disabled' });
      return Response.json({ usage: { total_tokens: 5 }, choices: [
        { finish_reason: 'stop', message: { content: JSON.stringify({ notes: notesFor(input.context) }) } },
      ] });
    });
    return generateFollowupNotes(input, { apiKey: 'fixture', fetchImpl });
  } });
  const env = fixture(t, { harness: runner, aiExecution: {
    admit: (...args) => ai.admit(...args), settle: (...args) => ai.settle(...args) } });
  ai = createAiShadow({ storage: env.storage, now: () => Date.UTC(2026, 10, 20), limit: 1 });
  const task = env.request(true);
  await env.service.tick({ id: task.id });
  assert.equal(ai.view().daily.used, 1);
  assert.equal(env.service.source.tasks.get(task.id).state, 'saved');
  assert.ok(timeout.mock.calls.some(call => call.arguments[0] === 90000));
});

test('direct runner output passes the real follow-up save check and publishes', async t => {
  const { fixture, owner } = await import('./fixtures/followup-data.mjs');
  const env = fixture(t);
  const task = env.request(true);
  const claimed = env.service.claim(task.id);
  const runner = createDirectFollowupRunner({ hasModel: () => true, model: () => 'deepseek-chat',
    generate: async ({ context: input }) => ({ model: 'deepseek-chat', result: {
      notes: input.units.map(unit => {
        const customer = unit.sources.find(source => source.from === '客户');
        const seller = unit.sources.find(source => source.from === '销售');
        return { unit: unit.id, title: '客户要销售工作台', summary: '客户说老师会漏跟进', keep: true,
          customer: [customer && { ref: customer.ref, text: customer.text.slice(0, 8) }, { ref: customer?.ref, text: '客户没说过的话' }].filter(Boolean),
          sales: seller ? [{ ref: seller.ref, text: seller.text }] : [], results: [], blockers: [] };
      }),
      minutes: { tldr: '客户想要销售工作台，下一步约时间看流程。' },
    } }) });
  const result = await runner.run(claimed, env.service.service);
  assert.deepEqual(result.failures, []);
  assert.equal(env.service.source.tasks.get(task.id).state, 'saved');
  assert.ok(env.view(owner.id).version);
});
