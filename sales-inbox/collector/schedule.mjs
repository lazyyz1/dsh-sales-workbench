import { normalInterval, urgentInterval } from './protocol.mjs';

export function createCollectionSchedule({ policy, collect, unavailable, now = Date.now }) {
  let checking = false;
  let collecting = false;
  let lastStarted = -Infinity;
  let nextDue = Infinity;

  async function run(manual = false) {
    if (checking || collecting) return;
    const requestedAt = now();
    nextDue = Infinity;
    checking = true;
    let settings;
    try {
      settings = await policy();
    } catch (error) {
      unavailable(error);
      return;
    } finally { checking = false; }
    if (!settings) return;
    const interval = settings.interval === normalInterval ? normalInterval : urgentInterval;
    if (!manual && !settings.syncNow && requestedAt - lastStarted < interval) {
      nextDue = lastStarted + interval;
      return;
    }
    collecting = true;
    lastStarted = requestedAt;
    nextDue = lastStarted + interval;
    try { await collect(settings, manual); }
    finally { collecting = false; }
  }
  return { run, get nextDue() { return nextDue; } };
}
