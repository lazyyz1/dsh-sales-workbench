import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const endpoint = 'https://api.deepseek.com/chat/completions';
const ok = content => Response.json({ choices: [{ message: { content } }] });
function fixture(t, limit = 500) {
  const folder = mkdtempSync(join(tmpdir(), 'r4-model-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  let at = Date.parse('2026-11-24T09:00:00+08:00');
  let alerts = 0;
  const create = () => createAiShadow({ storage, now: () => at, limit, alert: () => { alerts++; } });
  return { create, advance: ms => { at += ms; }, count: () => alerts, now: () => at };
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

test('five consecutive bad model results pause for thirty minutes and alert once, including malformed JSON responses', async t => {
  const app = fixture(t);
  const ai = app.create();
  let started = 0;
  let content = 'invalid json';
  const model = ai.wrapModel(async () => { started++; return ok(content); });
  const init = { method: 'POST', body: '{"response_format":{"type":"json_object"}}' };
  for (let i = 0; i < 4; i++) await model(endpoint, init);
  content = '{"valid":true}';
  await model(endpoint, init);
  assert.equal(ai.view().daily.paused, false);
  content = 'invalid json';
  for (let i = 0; i < 5; i++) await model(endpoint, init);
  assert.equal(app.count(), 1);
  assert.deepEqual(app.create().view().daily, { limit: 500, used: 10, paused: true,
    pausedUntil: new Date(app.now() + 30 * 60000).toISOString() });
  await assert.rejects(model(endpoint, init), { status: 503, code: 'MODEL_PAUSED' });
  assert.equal(started, 10);
  app.advance(30 * 60000);
  assert.equal(app.create().view().daily.pausedUntil, null);
  content = '{"valid":true}';
  await model(endpoint, init);
  assert.equal(started, 11);
  assert.equal(app.count(), 1);
});
