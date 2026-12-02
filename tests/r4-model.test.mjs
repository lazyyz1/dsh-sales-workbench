import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { actorContext } from '../sales-inbox/core/authorization.mjs';
import { createR4Routes } from '../sales-inbox/core/r4-routes.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const endpoint = 'https://api.deepseek.com/chat/completions';
const ok = (content, finish_reason = 'stop') => Response.json({ choices: [{ finish_reason, message: { content } }] });
const jsonRequest = { method: 'POST', body: '{"response_format":{"type":"json_object"}}' };
function fixture(t, limit = 500) {
  const folder = mkdtempSync(join(tmpdir(), 'r4-model-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  let at = Date.parse('2026-11-24T09:00:00+08:00');
  const alerts = [];
  const create = options => createAiShadow({ storage, now: () => at, limit, alert: event => { alerts.push(event); }, ...options });
  return { create, storage, advance: ms => { at += ms; }, alerts, now: () => at };
}

test('daily quota reserves concurrent attempts, persists across restarts and resets at the Singapore date boundary', async t => {
  const app = fixture(t, 2);
  let started = 0;
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const ai = app.create();
  const call = ai.wrapModel(async () => {
    started++;
    await hold;
    return ok('OK');
  });
  const one = call(endpoint);
  const two = call(endpoint);
  await assert.rejects(call(endpoint), { status: 429, code: 'MODEL_LIMIT' });
  assert.equal(started, 2);
  assert.deepEqual(app.create().view().daily, { limit: 2, used: 2, paused: false, pausedUntil: null });
  release();
  await Promise.all([one, two]);
  app.advance(15 * 60 * 60000);
  assert.equal(ai.view().daily.used, 0);
  await call(endpoint);
  assert.equal(ai.view().daily.used, 1);
});

test('without a configured quota the daily model calls are unlimited', async t => {
  const app = fixture(t, null);
  const ai = app.create();
  const call = ai.wrapModel(async () => ok('OK'));
  for (let i = 0; i < 600; i++) await call(endpoint);
  assert.deepEqual(ai.view().daily, { limit: null, used: 600, paused: false, pausedUntil: null });
});

test('five consecutive service failures pause for three minutes and the admin settings action resumes immediately', async t => {
  const app = fixture(t);
  const ai = app.create();
  const healthy = ai.wrapModel(async () => ok('OK'));
  const late = ai.admit('harness', 'in-flight');
  await assert.rejects(ai.wrapModel(async () => { throw new TypeError('offline'); }, { taskId: 'offline' })(endpoint), TypeError);
  await assert.rejects(ai.wrapModel(async () => { throw new DOMException('slow', 'TimeoutError'); }, { taskId: 'slow' })(endpoint), { name: 'TimeoutError' });
  for (const [taskId, response] of [['http', new Response(null, { status: 503 })], ['empty', ok(' ')], ['final', new Response(null, { status: 401 })]]) {
    assert.equal((await ai.wrapModel(async () => response, { taskId })(endpoint)).status, response.status);
  }
  assert.equal(ai.taskReceipt('offline').failureKind, 'network');
  assert.equal(ai.taskReceipt('slow').failureKind, 'timeout');
  assert.equal(ai.taskReceipt('http').failureKind, 'http');
  assert.equal(ai.taskReceipt('empty').failureKind, 'empty');
  ai.settle(late, { success: false });
  assert.deepEqual(app.alerts, [{ pauseMs: 180000 }]);
  assert.deepEqual(app.create().view().daily, { limit: 500, used: 6, paused: true,
    pausedUntil: new Date(app.now() + 180000).toISOString() });
  await assert.rejects(healthy(endpoint), { status: 503, code: 'MODEL_PAUSED' });
  app.advance(179999);
  assert.equal(ai.view().daily.paused, true);

  const routes = createR4Routes({ ai, storage: app.storage });
  const resume = (role, assertCurrent) => routes.handle('ai-shadow', new Request('http://localhost/sales/team-api/ai-shadow', {
    method: 'POST', body: JSON.stringify({ action: 'resume-model' }),
  }), { role, actor: actorContext('fixture-' + role, role, assertCurrent) });
  for (const role of ['sales', 'manager']) {
    const denied = await resume(role);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'ADMIN_ONLY');
  }
  assert.equal(ai.view().daily.paused, true);
  const resumed = await resume('admin');
  assert.equal(resumed.status, 200);
  assert.deepEqual((await resumed.json()).daily, { limit: 500, used: 6, paused: false, pausedUntil: null });
  await healthy(endpoint);
  assert.equal(ai.view().daily.used, 7);
  assert.equal(app.alerts.length, 1);
});

test('a custom circuit pause expires at its configured deadline', async t => {
  const app = fixture(t);
  const ai = app.create({ pauseMs: 5000 });
  for (let i = 0; i < 5; i++) ai.settle(ai.admit('harness'), { success: false });
  await Promise.resolve();
  assert.deepEqual(app.alerts, [{ pauseMs: 5000 }]);
  app.advance(4999);
  assert.equal(ai.view().daily.paused, true);
  app.advance(1);
  assert.equal(ai.view().daily.paused, false);
  await ai.wrapModel(async () => ok('OK'))(endpoint);
});

test('HTTP 200 output-format failures record diagnostics without contributing to a service-failure streak', async t => {
  const app = fixture(t);
  const ai = app.create();
  const unavailable = ai.wrapModel(async () => new Response(null, { status: 503 }));
  for (let i = 0; i < 4; i++) await unavailable(endpoint);
  const cases = [
    ['invalid_json', 'stop', ok('invalid json')],
    ['truncated', 'length', ok('{"looksComplete":true}', 'length')],
    ['truncated', 'length', ok('', 'length')],
    ['parse_rejected', 'stop', ok('{"unexpected":true}'), () => { throw new SyntaxError('fixture parser rejected output'); }],
    ['invalid_json', undefined, new Response('{"invalidEnvelope"')],
    ['invalid_json', undefined, ok('invalid json', 'unrecognized provider text')],
  ];
  for (const [index, [failureKind, finishReason, response, parse]] of cases.entries()) {
    const taskId = 'format-' + index;
    assert.equal(await ai.wrapModel(async () => response, { taskId, parse })(endpoint, jsonRequest), response);
    const receipt = ai.taskReceipt(taskId);
    assert.deepEqual([receipt.state, receipt.status, receipt.failureKind, receipt.finishReason], ['failed', 200, failureKind, finishReason]);
    assert.doesNotMatch(JSON.stringify(receipt), /invalid json|unexpected|provider text|invalidEnvelope/);
  }
  await unavailable(endpoint);
  assert.equal(ai.view().daily.paused, false);
  assert.deepEqual(app.alerts, []);
});

test('non-explicit wrapper timeouts preserve a longer caller deadline and cover the response body', async t => {
  const ai = fixture(t).create({ retries: 2 });
  const caller = AbortSignal.timeout(60_000);
  const timeout = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  const model = ai.wrapModel(async (_url, { signal }) => {
    assert.equal(signal.aborted, false);
    const stream = new ReadableStream({
      start(controller) {
        setImmediate(() => {
          controller.enqueue(new TextEncoder().encode('{"choices":[{"finish_reason":"stop","message":{"content":"OK"}}]}'));
          controller.close();
        });
      },
    });
    return new Response(stream);
  }, { taskId: 'long-caller' });
  assert.equal((await (await model(endpoint, { signal: caller })).json()).choices[0].message.content, 'OK');
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[90_000]]);
  assert.equal(ai.taskReceipt('long-caller').state, 'success');
});

test('wrapper deadlines and caller cancellation settle unresponsive model work by cause', async t => {
  const ai = fixture(t).create({ defaultTimeoutMs: 50 });
  const timeout = new AbortController();
  const requested = t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  const caller = new AbortController();
  let markReading;
  const reading = new Promise(resolve => { markReading = resolve; });
  const stall = ai.wrapModel(async () => ({ status: 200, ok: true, clone: () => ({ text() {
    markReading();
    return new Promise(() => {});
  } }) }), { taskId: 'body-timeout' });
  const pending = stall(endpoint, { signal: caller.signal });
  await reading;
  timeout.abort(new DOMException('model deadline', 'TimeoutError'));
  await assert.rejects(pending, { name: 'TimeoutError' });
  assert.equal(caller.signal.aborted, false);
  assert.deepEqual(requested.mock.calls[0].arguments, [50]);
  const bodyReceipt = ai.taskReceipt('body-timeout');
  assert.deepEqual([bodyReceipt.state, bodyReceipt.status, bodyReceipt.failureKind], ['failed', 200, 'timeout']);

  requested.mock.mockImplementation(() => new AbortController().signal);
  for (const [taskId, cause, expected] of [['cancelled', 'AbortError', 'cancelled'], ['caller-timeout', 'TimeoutError', 'failed']]) {
    const controller = new AbortController();
    const hung = ai.wrapModel(() => new Promise(() => {}), { taskId, timeoutMs: 12, attempts: 1 });
    const result = hung(endpoint, { signal: controller.signal });
    controller.abort(new DOMException('fixture caller abort', cause));
    await assert.rejects(result, { name: cause });
    const receipt = ai.taskReceipt(taskId);
    assert.equal(receipt.state, expected);
    assert.equal(receipt.failureKind, cause === 'TimeoutError' ? 'timeout' : undefined);
  }
  assert.deepEqual(requested.mock.calls.map(call => call.arguments), [[50], [12], [12]]);
});
