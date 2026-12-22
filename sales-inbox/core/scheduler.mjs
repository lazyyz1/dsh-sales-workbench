import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function acquireSchedulerLease(folder) {
  mkdirSync(folder, { recursive: true });
  // The separate SQLite file uses an OS lock. Keep its inode in place across restarts.
  const db = new DatabaseSync(join(folder, '.scheduler-lock.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
  } catch (error) {
    db.close();
    if ([5, 6].includes(error.errcode & 255)) {
      throw Object.assign(new Error('此数据目录已有工作台实例持有调度锁'), { code: 'WORKBENCH_ALREADY_RUNNING' });
    }
    throw error;
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    db.close();
  };
}

export function createScheduler(tasks, { clock = globalThis, logger = console, stallWarnMs = 0, now = Date.now } = {}) {
  const timers = new Map();
  let stallWatch;
  const inFlight = new Set();
  const runningTasks = new Set();
  let running = false;
  let stopping;

  function start() {
    if (running || stopping) return;
    running = true;
    for (const [name, interval, tick, errorLabel, options] of tasks) {
      const run = () => {
        if (!running || runningTasks.has(name)) return;
        runningTasks.add(name);
        const work = Promise.resolve().then(() => running && tick(() => !running))
          .catch(error => logger.error('[sales-inbox]', errorLabel, error.code || error.message,
            ...(error.diagnostic ? [JSON.stringify(error.diagnostic)] : [])))
          .finally(() => {
            runningTasks.delete(name);
            inFlight.delete(work);
          });
        inFlight.add(work);
      };
      const timer = clock.setInterval(run, interval);
      if (options?.immediate) queueMicrotask(run);
      if (options?.unref) timer?.unref?.();
      timers.set(name, timer);
    }
    if (stallWarnMs > 0) {
      // 主线程被同步任务占住时，网关的会话校验会超时；记下卡顿时长和当时在跑的任务，便于定位。
      const step = 500;
      let expected = now() + step;
      stallWatch = clock.setInterval(() => {
        const late = now() - expected;
        expected = now() + step;
        if (late >= stallWarnMs) {
          logger.warn('[sales-inbox] 主线程卡顿', late + 'ms', '运行中任务:', [...runningTasks].join(',') || '无');
        }
      }, step);
      stallWatch?.unref?.();
    }
  }

  function stop() {
    if (stopping) return stopping;
    running = false;
    for (const timer of timers.values()) clock.clearInterval(timer);
    timers.clear();
    if (stallWatch) clock.clearInterval(stallWatch);
    stallWatch = undefined;
    stopping = Promise.allSettled(inFlight).finally(() => { stopping = undefined; });
    return stopping;
  }

  return { start, stop, health: () => ({ running, timers: [...timers.keys()], inFlight: inFlight.size }) };
}
