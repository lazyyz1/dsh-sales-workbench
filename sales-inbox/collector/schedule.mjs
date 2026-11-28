import {
  dailyRetryDelayMs,
  dailyTimePattern,
  defaultDailyCollectAt,
  normalInterval,
  uploadRetryDelayMs,
  urgentInterval,
} from './protocol.mjs';

const MINUTE = 60000;
const DAY = 1440 * MINUTE;
const TZ_OFFSET = 8 * 60 * MINUTE;
const EVENING_CUTOFF_MINUTES = 23 * 60;
const MORNING_CATCHUP_MINUTES = 8 * 60;
const MAX_UPLOAD_RETRIES = 6;

export function businessDayKey(at) {
  return new Date(at + TZ_OFFSET).toISOString().slice(0, 10);
}

export function shiftDayKey(dayKey, days) {
  const ts = Date.parse(dayKey + 'T00:00:00Z') + days * DAY;
  return new Date(ts).toISOString().slice(0, 10);
}

export function scheduledTimestamp(dayKey, dailyAt = defaultDailyCollectAt, jitterMs = 0) {
  const match = dailyTimePattern.exec(dailyAt || defaultDailyCollectAt) || dailyTimePattern.exec(defaultDailyCollectAt);
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  const midnightUtc = Date.parse(dayKey + 'T00:00:00Z') - TZ_OFFSET;
  return midnightUtc + minutes * MINUTE + Math.max(0, Number(jitterMs) || 0);
}

export function createCollectionSchedule({
  policy,
  collect,
  unavailable,
  now = Date.now,
  jitterMs = 0,
  getState,
  setState,
  isCircuitOpen = () => false,
}) {
  let checking = false;
  let collecting = false;
  let lastStarted = -Infinity;
  let nextDue = Infinity;
  let memoryState = { initialSyncDone: false, lastCompletedDay: '', pendingUploadRetry: false, uploadRetries: 0 };

  const readState = () => ({ ...memoryState, ...(getState?.() || {}) });
  const writeState = patch => {
    memoryState = { ...readState(), ...patch };
    setState?.(memoryState);
  };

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

    if (settings.circuitOpen || isCircuitOpen()) {
      nextDue = Infinity;
      return;
    }

    if (settings.mode === 'daily_once') {
      const dailyAt = dailyTimePattern.test(settings.dailyAt || '') ? settings.dailyAt : defaultDailyCollectAt;
      const catchup = settings.catchupMissedDay !== false;
      const today = businessDayKey(requestedAt);
      const yesterday = shiftDayKey(today, -1);
      const tomorrow = shiftDayKey(today, 1);
      const todayDue = scheduledTimestamp(today, dailyAt, jitterMs);
      const tomorrowDue = scheduledTimestamp(tomorrow, dailyAt, jitterMs);
      const eveningCutoff = scheduledTimestamp(today, '23:00', 0);
      const morningStart = scheduledTimestamp(today, '08:00', 0);
      const state = readState();

      let targetDay = '';
      let initialRun = false;
      if (manual || settings.syncNow) {
        targetDay = requestedAt >= todayDue ? today : state.lastCompletedDay || '';
      } else if (!state.initialSyncDone && !state.lastCompletedDay) {
        if (lastStarted > -Infinity && requestedAt - lastStarted < dailyRetryDelayMs) {
          nextDue = lastStarted + dailyRetryDelayMs;
          return;
        }
        initialRun = true;
        if (requestedAt >= todayDue) targetDay = today;
      } else if (state.pendingUploadRetry && state.uploadRetries < MAX_UPLOAD_RETRIES) {
        if (requestedAt - lastStarted < uploadRetryDelayMs) {
          nextDue = lastStarted + uploadRetryDelayMs;
          return;
        }
        targetDay = state.pendingTargetDay || (requestedAt >= todayDue ? today : yesterday);
      } else if (requestedAt >= todayDue && state.lastCompletedDay !== today) {
        if (lastStarted >= todayDue && requestedAt - lastStarted < dailyRetryDelayMs) {
          nextDue = lastStarted + dailyRetryDelayMs;
          return;
        }
        if (requestedAt <= eveningCutoff) targetDay = today;
      } else if (catchup && state.lastCompletedDay && state.lastCompletedDay < yesterday && requestedAt >= morningStart) {
        if (lastStarted >= morningStart && requestedAt - lastStarted < dailyRetryDelayMs) {
          nextDue = lastStarted + dailyRetryDelayMs;
          return;
        }
        targetDay = yesterday;
      }

      if (!targetDay && !initialRun && !manual && !settings.syncNow) {
        nextDue = state.lastCompletedDay === today || requestedAt > eveningCutoff ? tomorrowDue : todayDue;
        return;
      }

      collecting = true;
      lastStarted = requestedAt;
      try {
        const result = await collect(settings, manual);
        if (result?.outcome === 'circuit-open' || isCircuitOpen()) {
          writeState({ pendingUploadRetry: false, uploadRetries: 0 });
          nextDue = Infinity;
        } else if (result?.outcome === 'success') {
          writeState({
            initialSyncDone: true,
            ...(targetDay && { lastCompletedDay: targetDay }),
            pendingUploadRetry: false,
            pendingTargetDay: '',
            uploadRetries: 0,
          });
          nextDue = targetDay === today ? tomorrowDue : (requestedAt < todayDue ? todayDue : tomorrowDue);
        } else if (result?.outcome === 'failed' && result?.reason === 'upload-failed') {
          const retries = (state.uploadRetries || 0) + 1;
          writeState({
            pendingUploadRetry: retries < MAX_UPLOAD_RETRIES,
            pendingTargetDay: targetDay,
            uploadRetries: retries,
          });
          nextDue = retries < MAX_UPLOAD_RETRIES ? requestedAt + uploadRetryDelayMs : tomorrowDue;
        } else if (result?.outcome === 'skipped' && ['wecom-closed', 'wecom-login', 'office-offline'].includes(result?.reason)) {
          nextDue = requestedAt + dailyRetryDelayMs <= eveningCutoff ? requestedAt + dailyRetryDelayMs : tomorrowDue;
        } else {
          nextDue = initialRun ? requestedAt + dailyRetryDelayMs : tomorrowDue;
        }
      } finally { collecting = false; }
      return;
    }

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
