import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, saveFixture, customer } from './fixtures/followup-data.mjs';
import { buildRichOverviewBlocks } from '../sales-inbox/followup-minutes-renderer.mjs';
import { customerGradeText } from '../sales-inbox/chat-grading.mjs';

test('a failed follow-up file retries itself every 30 minutes, at most three times', async t => {
  let calls = 0;
  const env = fixture(t, { harness: { status: () => ({ ready: true }), async run() { calls++; throw new Error('model down'); } } });
  const task = env.request(true);
  await env.service.tick();
  assert.equal(calls, 1);
  assert.equal(env.service.source.tasks.get(task.id).state, 'failed');
  await env.service.tick();
  assert.equal(calls, 1, 'no instant retry');
  for (let round = 1; round <= 3; round++) {
    env.advance(31 * 60000);
    await env.service.tick();
    assert.equal(calls, 1 + round);
  }
  env.advance(31 * 60000);
  await env.service.tick();
  assert.equal(calls, 4, 'stops after three automatic retries');
});

test('the follow-up file shows the same chat grade as the master table and daily report', async t => {
  const env = fixture(t, { gradeFor: () => 'A' });
  const { saved } = await saveFixture(env);
  const version = env.service.source.versions.get(customer + '|' + saved.savedVersion);
  assert.equal(version.picture.customerGrade, 'A');
  assert.match(JSON.stringify(buildRichOverviewBlocks(version)), /A 级/);
  assert.equal(customerGradeText('待评估'), '待评估');
  assert.equal(customerGradeText('S'), 'S 级');
});
