import assert from 'node:assert/strict';
import test from 'node:test';
import { runConcurrency } from './phase3c-load.mjs';

test('3C 同时访问独立工作台：多窗口提交、同事只读、失权与重新登录相互隔离', async () => {
  const result = await runConcurrency({ employees: 4, rounds: 2 });
  assert.equal(result.uniqueNotes, 4 * 2);
  assert.equal(result.optimisticConflicts, 4);
  assert.equal(result.duplicateReceipts, 4 * 2);
  assert.equal(result.unexpectedResponses, 0);
  assert.equal(result.personalInstances, 0);
});
