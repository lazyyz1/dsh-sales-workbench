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

export function createScheduler(tasks, { clock = globalThis, logger = console } = {}) {
  const timers = new Map();
  const inFlight = new Set();
  const runningTasks = new Set();
  let running = false;
  let stopping;

  function start() {
    if (running || stopping) return;
    running = true;
    for (const [name, interval, tick, errorLabel, options] of tasks) {
      const timer = clock.setInterval(() => {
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
      }, interval);
      if (options?.unref) timer?.unref?.();
      timers.set(name, timer);
    }
  }

  function stop() {
    if (stopping) return stopping;
    running = false;
    for (const timer of timers.values()) clock.clearInterval(timer);
    timers.clear();
    stopping = Promise.allSettled(inFlight).finally(() => { stopping = undefined; });
    return stopping;
  }

  return { start, stop, health: () => ({ running, timers: [...timers.keys()], inFlight: inFlight.size }) };
}
