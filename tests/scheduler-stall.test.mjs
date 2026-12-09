import assert from 'node:assert/strict';
import test from 'node:test';
import { createScheduler } from '../sales-inbox/core/scheduler.mjs';

test('主线程卡顿超过阈值时记录时长和运行中的任务，停止后不再检测', async () => {
  const intervals = [];
  const clock = {
    setInterval: (fn, ms) => { const timer = { fn, ms }; intervals.push(timer); return timer; },
    clearInterval: timer => { timer.cleared = true; },
  };
  let nowMs = 0;
  const warnings = [];
  let release;
  const scheduler = createScheduler([['customer-analysis', 10000, () => new Promise(resolve => { release = resolve; }), '失败']], {
    clock, now: () => nowMs, stallWarnMs: 1500, logger: { warn: (...args) => warnings.push(args.join(' ')), error() {} },
  });
  scheduler.start();
  const [task, watch] = intervals;
  assert.equal(watch.ms, 500);
  task.fn();
  await Promise.resolve();
  nowMs = 1000;
  watch.fn();
  assert.equal(warnings.length, 0, '正常抖动不记录');
  nowMs = 1500 + 5400;
  watch.fn();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /主线程卡顿 5400ms 运行中任务: customer-analysis/);
  release();
  await scheduler.stop();
  assert.equal(watch.cleared, true);
  assert.equal(createScheduler([], { clock }).start(), undefined);
  assert.equal(intervals.length, 2, '默认不开启检测');
});
