import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';

test('paused AI rejects model calls before upstream and never trips the failure alert', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'ops-pause-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let alerts = 0;
  let upstream = 0;
  const ai = createAiShadow({ storage: workbenchFor(folder), now: () => Date.now(), paused: () => true,
    alert: async () => { alerts++; } });
  const fetchImpl = ai.wrapModel(async () => { upstream++; return new Response('{}'); });
  for (let i = 0; i < 7; i++) {
    await assert.rejects(fetchImpl('https://api.deepseek.com/chat/completions', { method: 'POST', body: '{}' }), { code: 'MODEL_PAUSED' });
  }
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(upstream, 0);
  assert.equal(alerts, 0);
});

test('core wires the ops pause switches to model admission, daily writes, daily cards and the daily task', () => {
  const source = readFileSync(new URL('../sales-inbox/core/index.mjs', import.meta.url), 'utf8');
  assert.match(source, /pauseAi = sourceEnv\.DSH_SALES_PAUSE_AI === '1'/);
  assert.match(source, /pauseDaily = sourceEnv\.DSH_SALES_PAUSE_DAILY === '1'/);
  assert.match(source, /paused: \(\) => pauseAi/);
  assert.match(source, /function dailyAllowed\(person, date\) \{\s*if \(pauseDaily\) return false;/);
  assert.match(source, /daily: pauseDaily \? \{ \.\.\.daily, reviewRows: \(\) => \[\], overdueRows: \(\) => \[\] \} : daily/);
  assert.match(source, /'daily-upload', 60000, stopped => !pauseDaily && daily\.tick\(stopped\)/);
});
