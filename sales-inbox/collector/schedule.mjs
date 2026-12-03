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
const DAILY_WINDOW = 270 * MINUTE;
const MORNING_CATCHUP_MINUTES = 8 * 60;
const MAX_UPLOAD_RETRIES = 6;
const initialRetryDelays = [20_000, 45_000, 90_000, 180_000, 300_000, 600_000];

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
  let running = false;
  let lastStarted = -Infinity;
  let nextDue = Infinity;
  let memoryState = { initialSyncDone: false, lastCompletedDay: '', pendingUploadRetry: false, uploadRetries: 0 };

  const readState = () => ({ ...memoryState, ...(getState?.() || {}) });
  const writeState = async patch => {
    memoryState = { ...readState(), ...patch };
    await setState?.(memoryState);
  };

  async function run(manual = false) {
    if (running) return;
    running = true;
    try { await check(manual); }
    finally { running = false; }
  }

  async function check(manual) {
    const requestedAt = now();
    nextDue = Infinity;
    let settings;
    try {
      settings = await policy();
    } catch (error) {
      unavailable(error);
      return;
    }
    if (!settings) return;

    if (settings.circuitOpen || isCircuitOpen()) {
      nextDue = Infinity;
      return;
    }

    // The server owns the first-to-daily transition, including after a lost final or an admin decision.
    if (['organising', 'ready-for-review', 'other-device'].includes(settings.firstState) || settings.awaitingClaims && !manual && !settings.syncNow) { nextDue = requestedAt + normalInterval; return; }
    const firstPending = ['new', 'collecting'].includes(settings.firstState);
    if (firstPending && readState().initialSyncDone) {
      await writeState({ initialSyncDone: false, lastCompletedDay: '', retryAfter: 0, initialRetryCount: 0 });
    }
    if (!readState().initialSyncDone && ['done', 'accepted-with-exceptions'].includes(settings.firstState)) {
      await writeState({ initialSyncDone: true, lastCompletedDay: settings.lastHistoryDay ?? shiftDayKey(businessDayKey(settings.switchedAt || requestedAt), -1),
        pendingUploadRetry: false, pendingTargetDay: '', uploadRetries: 0, retryAfter: 0, initialRetryCount: 0 });
    }
    if (settings.mode === 'daily_once') {
      const dailyAt = dailyTimePattern.test(settings.dailyAt || '') ? settings.dailyAt : defaultDailyCollectAt;
      const catchup = settings.catchupMissedDay !== false;
      const today = businessDayKey(requestedAt);
      const yesterday = shiftDayKey(today, -1);
      const tomorrow = shiftDayKey(today, 1);
      const todayDue = scheduledTimestamp(today, dailyAt, jitterMs);
      const tomorrowDue = scheduledTimestamp(tomorrow, dailyAt, jitterMs);
      const yesterdayDue = scheduledTimestamp(yesterday, dailyAt, jitterMs);
      const morningStart = scheduledTimestamp(today, '00:00') + MORNING_CATCHUP_MINUTES * MINUTE;
      const state = readState();
      const nextRegularDue = requestedAt < todayDue && state.lastCompletedDay < today ? todayDue : tomorrowDue;
      const requested = manual || settings.syncNow;
      const initialRun = firstPending || !state.initialSyncDone;
      // Older helpers persisted the daily cooldown on first-run failures without a retry counter.
      if (!requested && state.retryAfter > requestedAt && (!initialRun || state.initialRetryCount != null)) {
        nextDue = state.retryAfter;
        return;
      }

      let targetDay = '';
      if (state.pendingUploadRetry && state.uploadRetries < MAX_UPLOAD_RETRIES) {
        targetDay = state.pendingTargetDay ?? (requestedAt >= todayDue ? today : yesterday);
      } else if (initialRun || requested) {
        if (requestedAt >= todayDue) targetDay = today;
      } else if (requestedAt >= todayDue && requestedAt <= todayDue + DAILY_WINDOW && state.lastCompletedDay < today) {
        targetDay = today;
      } else if (state.lastCompletedDay < yesterday && (state.lastKnownDay || state.lastCompletedDay) <= yesterday &&
          (requestedAt <= yesterdayDue + DAILY_WINDOW || (catchup && requestedAt >= morningStart))) {
        targetDay = yesterday;
      }

      if (!targetDay && !initialRun && !requested && !state.pendingUploadRetry) {
        nextDue = nextRegularDue;
        if (catchup && requestedAt < morningStart && state.lastCompletedDay < yesterday && state.lastKnownDay !== today) {
          nextDue = Math.min(nextDue, morningStart);
        }
        return;
      }

      lastStarted = requestedAt;
      const retry = (at, patch = {}) => {
        nextDue = at;
        return writeState({ retryAfter: at, ...patch });
      };
      const resetRetries = { pendingUploadRetry: false, pendingTargetDay: '', uploadRetries: 0, initialRetryCount: 0 };
      const retryInitial = () => {
        const count = !requested && Number.isSafeInteger(state.initialRetryCount) ? Math.max(0, state.initialRetryCount) : 0;
        const index = Math.min(count, initialRetryDelays.length - 1);
        return retry(now() + initialRetryDelays[index], { ...resetRetries, initialRetryCount: index + 1 });
      };
      let result;
      try { result = await collect(settings, manual); }
      catch (error) {
        if (initialRun) await retryInitial();
        else await retry(nextRegularDue);
        throw error;
      }
      if (result?.outcome === 'circuit-open' || isCircuitOpen()) {
        await writeState({ ...resetRetries, retryAfter: 0 });
        nextDue = Infinity;
      } else if (result?.outcome === 'success' && (result.dailyReady === false || firstPending && result.dailyReady !== true)) {
        await retry(now() + dailyRetryDelayMs, { ...resetRetries, initialSyncDone: false });
      } else if (result?.outcome === 'success' && !result.needsReview && !result.pendingClaim && !result.pendingRepair) {
        await writeState({
          initialSyncDone: true,
          lastKnownDay: today,
          // The historical receipt covers its own day even if it arrives after today's scheduled time.
          ...(firstPending && result.firstBackfill?.cutoffDate ? { lastCompletedDay: result.firstBackfill.cutoffDate } :
            targetDay > (state.lastCompletedDay || '') && { lastCompletedDay: targetDay }),
          ...resetRetries,
          retryAfter: 0,
        });
        nextDue = firstPending && result.firstBackfill?.cutoffDate ? now() : nextRegularDue;
      } else if (initialRun && result?.outcome !== 'success') {
        await retryInitial();
      } else if (result?.outcome === 'failed' && result?.reason === 'upload-failed') {
        const retries = (state.uploadRetries || 0) + 1;
        await retry(retries < MAX_UPLOAD_RETRIES ? now() + uploadRetryDelayMs : nextRegularDue, retries < MAX_UPLOAD_RETRIES ? {
          pendingUploadRetry: true, pendingTargetDay: targetDay, uploadRetries: retries,
        } : resetRetries);
      } else if (result?.outcome === 'skipped' && ['wecom-closed', 'wecom-login', 'office-offline'].includes(result?.reason)) {
        const retryAt = now() + dailyRetryDelayMs;
        const cutoff = scheduledTimestamp(targetDay || today, dailyAt, jitterMs) + DAILY_WINDOW;
        await retry(state.pendingUploadRetry || targetDay === yesterday && requestedAt >= morningStart || retryAt <= cutoff
          ? retryAt : nextRegularDue);
      } else {
        await retry(initialRun ? now() + dailyRetryDelayMs : nextRegularDue, resetRetries);
      }
      return;
    }

    const interval = settings.interval === normalInterval ? normalInterval : urgentInterval;
    if (!manual && !settings.syncNow && requestedAt - lastStarted < interval) {
      nextDue = lastStarted + interval;
      return;
    }
    lastStarted = requestedAt;
    nextDue = lastStarted + interval;
    await collect(settings, manual);
  }
  return { run, get nextDue() { return nextDue; } };
}
