export function createScheduler(tasks, { clock = globalThis, logger = console } = {}) {
  const timers = new Map();
  const inFlight = new Set();
  let running = false;
  let stopping;

  function start() {
    if (running || stopping) return;
    running = true;
    for (const [name, interval, tick, errorLabel] of tasks) {
      const timer = clock.setInterval(() => {
        if (!running) return;
        const work = Promise.resolve().then(() => running && tick(() => !running))
          .catch(error => logger.error('[sales-inbox]', errorLabel, error.code || error.message))
          .finally(() => inFlight.delete(work));
        inFlight.add(work);
      }, interval);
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
