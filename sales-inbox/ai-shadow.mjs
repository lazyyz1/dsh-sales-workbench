import { businessDate } from './sales-daily.mjs';
import { RequestError } from './core/request-error.mjs';
import { verdictFor } from './ai-review.mjs';
import { parseModelJson } from './profile.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const kinds = ['communication', 'appointment', 'diagnosis', 'grade'];
const finishReasons = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'function_call', 'insufficient_system_resource']);
const formatFailures = new Set(['truncated', 'invalid_json', 'parse_rejected']);
const timeoutCodes = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

function isTimeout(error) {
  return error?.name === 'TimeoutError' || timeoutCodes.has(error?.code) || timeoutCodes.has(error?.cause?.code);
}

export async function withinSignal(promise, signal) {
  let abort;
  const aborted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const result = await Promise.race([promise, aborted]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function outputFailure(choice, body, parse) {
  if (choice?.finish_reason === 'length') return 'truncated';
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim()) return 'empty';
  if (parse) {
    try {
      return parse(content) ? undefined : 'parse_rejected';
    } catch {
      return 'parse_rejected';
    }
  }
  try {
    if (typeof body === 'string' && JSON.parse(body)?.response_format?.type === 'json_object') parseModelJson(content);
  } catch {
    return 'invalid_json';
  }
}

export function qualityGate(rows, rule) {
  const reviewed = rows.filter(row => row.verdict);
  const falsePositives = reviewed.filter(row => row.verdict === 'false_positive').length;
  const distribution = Object.fromEntries(['wecom', 'call'].map(source =>
    [source, reviewed.filter(row => row.source === source).length]));
  const rate = reviewed.length ? falsePositives / reviewed.length : null;
  const paused = falsePositives >= rule.pauseFalsePositives ||
    (reviewed.length >= rule.minSamples && rate > rule.maxFalsePositiveRate);
  return { reviewed: reviewed.length, falsePositives, distribution, rate, paused,
    ready: !paused && reviewed.length >= rule.minSamples && rate <= rule.maxFalsePositiveRate &&
      Object.entries(distribution).every(([source, count]) => count >= rule.minPerSource[source]) };
}

export function createAiShadow({ storage, now, limit = null, alert = async () => undefined, logger = console,
  dateFor = businessDate, retries = 0, defaultTimeoutMs = 90_000, pauseMs = 3 * 60_000, paused = () => false }) {
  const settings = storage.doc('ai-rollout');
  const calls = storage.doc('model-usage');
  const receipts = storage.doc('model-task-receipts');
  const initial = () => ({ mode: 'shadow', since: new Date(now()).toISOString(), autoEnableThreshold: 0.9, autoEnable: false, epoch: 1 });
  const usable = () => !storage.readOnly || storage.sqlite;
  const state = () => usable() ? settings.get('settings') || initial() : initial();
  // 每天调用次数默认不限；只有明确配置了正数 modelQuota 才设上限
  const capped = Number.isFinite(limit) && limit > 0;
  const quota = () => usable() ? calls.get('circuit') || {} : {};
  if (!storage.readOnly) settings.update('settings', current => current ?? initial());

  function stats() {
    const rows = usable() ? storage.read(db => db.prepare(
      "SELECT 1 FROM sqlite_schema WHERE name = 'ai_judgments'").get()
      ? db.prepare('SELECT kind, count(*) judged, count(verdict) reviewed, sum(verdict = ?) agreed FROM ai_judgments WHERE epoch = ? GROUP BY kind')
        .all('adopt', state().epoch ?? 1) : []) : [];
    return Object.fromEntries(kinds.map(kind => {
      const { judged = 0, reviewed = 0, agreed = 0 } = rows.find(row => row.kind === kind) || {};
      return [kind, { judged, reviewed, agreed: agreed ?? 0, rate: reviewed ? agreed / reviewed : null }];
    }));
  }
  if (!storage.readOnly) storage.transaction(() => storage.read(db => db.exec(
    'CREATE TABLE IF NOT EXISTS ai_judgments (kind TEXT, item TEXT, signature TEXT, epoch INTEGER, verdict TEXT, PRIMARY KEY (kind, item, signature, epoch))')));
  const today = () => dateFor(now());
  function view() {
    const date = today();
    const until = quota().pausedUntil;
    const paused = until > now();
    const { mode, since, autoEnableThreshold, autoEnable } = state();
    return { mode, since, autoEnableThreshold, autoEnable, stats: stats(), daily: { limit: capped ? limit : null, used: usable() ? (calls.get(date) || 0) + ephemeralUsed(date) : 0,
      paused, pausedUntil: paused ? new Date(until).toISOString() : null } };
  }
  function maybeEnable() {
    const current = state();
    if (current.mode === 'auto' || !current.autoEnable) return;
    const values = Object.values(stats());
    if (values.every(row => row.reviewed && row.rate >= current.autoEnableThreshold)) {
      settings.set('settings', { ...current, mode: 'auto', since: new Date(now()).toISOString() });
    }
  }
  function update(body) {
    storage.transaction(() => {
      const current = state();
      if (body?.action === 'set-mode' && ['auto', 'shadow'].includes(body.mode)) {
        if (current.mode !== body.mode) settings.set('settings', { ...current, mode: body.mode, since: new Date(now()).toISOString(),
          epoch: (current.epoch ?? 1) + Number(body.mode === 'shadow') });
      } else if (body?.action === 'set-auto-enable' && typeof body.enabled === 'boolean' &&
          (body.threshold === undefined || Number.isFinite(body.threshold) && body.threshold >= 0 && body.threshold <= 1)) {
        settings.set('settings', { ...current, autoEnable: body.enabled, autoEnableThreshold: body.threshold ?? current.autoEnableThreshold });
        maybeEnable();
      } else if (body?.action === 'resume-model') {
        calls.set('circuit', { failures: 0 });
      } else {
        throw Object.assign(new RequestError(400, '请选择有效的 AI 模式或 0 至 1 之间的一致率'), { code: 'INVALID_AI_SETTINGS' });
      }
    });
    return view();
  }
  function judge(kind, item, signature) {
    storage.transaction(() => storage.read(db => db.prepare('INSERT OR IGNORE INTO ai_judgments VALUES (?, ?, ?, ?, NULL)')
      .run(kind, item, signature, state().epoch ?? 1)));
  }
  function confirm(kind, item, suggestion, explicit, same) {
    const verdict = verdictFor(explicit, same);
    if (!suggestion?.judgment) return undefined;
    storage.transaction(() => {
      storage.read(db => db.prepare('UPDATE ai_judgments SET verdict = ? WHERE kind = ? AND item = ? AND signature = ? AND epoch = ?')
        .run(verdict, kind, item, suggestion.judgment, state().epoch ?? 1));
      maybeEnable();
    });
    return verdict;
  }
  function canWrite(date) {
    const current = state();
    return current.mode === 'auto' && Boolean(date) && date > dateFor(current.since);
  }

  // 临时截图与普通调用共用本进程的当日额度，不为临时输入写用量或任务回执。
  let ephemeralDay, ephemeralCount = 0;
  const ephemeralUsed = date => date === ephemeralDay ? ephemeralCount : 0;
  function checkQuota(date) {
    if (quota().pausedUntil > now()) throw Object.assign(new RequestError(503, '模型暂时暂停，请稍后再试'), { code: 'MODEL_PAUSED' });
    const used = calls.get(date) || 0;
    if (capped && used + ephemeralUsed(date) >= limit)
      throw Object.assign(new RequestError(429, '已达到今日模型调用上限'), { code: 'MODEL_LIMIT' });
    return used;
  }
  function admitEphemeral() {
    if (storage.readOnly) throw storage.unavailable();
    if (paused()) throw Object.assign(new RequestError(503, '模型调用已暂停'), { code: 'MODEL_PAUSED' });
    const date = today();
    checkQuota(date);
    ephemeralCount = ephemeralUsed(date) + 1;
    ephemeralDay = date;
  }

  function admit(provider, id = randomUUID(), { screenshot } = {}) {
    if (storage.readOnly) throw storage.unavailable();
    if (paused()) throw Object.assign(new RequestError(503, '模型调用已暂停'), { code: 'MODEL_PAUSED' });
    const date = today();
    storage.transaction(() => {
      if (receipts.get(id)) throw new RequestError(409, '模型任务已领取');
      const used = checkQuota(date);
      calls.set(date, used + 1);
      receipts.set(id, { provider, date, startedAt: now(), state: 'running', ...(screenshot && { screenshot }) });
    });
    return id;
  }
  function settle(id, { success, attempts = 1, usage, model, status, cancelled = false,
    tripCircuit = true, failureKind, finishReason, screenshot } = {}) {
    const trip = storage.transaction(() => {
      const receipt = receipts.get(id);
      if (receipt?.state !== 'running') return false;
      receipts.set(id, { ...receipt, state: success ? 'success' : cancelled ? 'cancelled' : 'failed', finishedAt: now(), attempts,
        ...(usage && { usage }), ...(typeof model === 'string' && { model: model.slice(0, 120) }),
        ...(Number.isInteger(status) && { status }), ...(failureKind && { failureKind }),
        ...(receipt.screenshot && screenshot && { screenshot }),
        ...(finishReasons.has(finishReason) && { finishReason }) });
      // 截图仍受全局暂停和额度约束，独立结算，不增加也不清零其他功能的连续故障数。
      if (cancelled || receipt.screenshot) return false;
      const current = quota();
      if (current.pausedUntil > now()) return false;
      // A completed upstream response with unusable output breaks a service-failure streak.
      const failures = success || !tripCircuit ? 0 : (current.failures || 0) + 1;
      calls.set('circuit', failures >= 5 ? { failures: 0, pausedUntil: now() + pauseMs } : { failures });
      return failures >= 5;
    });
    if (trip) void Promise.resolve().then(() => alert({ pauseMs })).catch(error => logger.warn('[sales-inbox] 模型暂停通知未送达', error.code || error.name));
  }

  async function modelFetch(fetchImpl, resource, init, options) {
    const id = admit('deepseek', options.taskId);
    const receipt = { success: false, attempts: 0 };
    const maxRetries = options.attempts === undefined ? retries : options.attempts - 1;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const callerSignal = init?.signal ?? (resource instanceof Request ? resource.signal : undefined);
    let signal;
    try {
      let response;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        callerSignal?.throwIfAborted();
        const timeout = AbortSignal.timeout(timeoutMs);
        signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
        receipt.attempts++;
        delete receipt.status;
        let retryAfter = 0;
        try {
          response = await withinSignal(fetchImpl(resource, { ...init, signal }), signal);
          receipt.status = response.status;
          if (response.status !== 429 && response.status < 500 || attempt === maxRetries) break;
          void response.body?.cancel().catch(() => undefined);
          const header = response.headers.get('retry-after');
          retryAfter = /^\d+$/.test(header || '') ? Number(header) * 1000 : (Date.parse(header) - now() || 0);
        } catch (error) {
          if (attempt === maxRetries || callerSignal?.aborted ||
              !(isTimeout(error) || error?.name === 'TypeError' || error?.code === 'ECONNRESET')) throw error;
        }
        await delay(Math.min(2000, Math.max(retryAfter, 200 * 2 ** attempt)), undefined, { signal: callerSignal });
      }
      if (!response?.ok) {
        receipt.failureKind = 'http';
        return response;
      }
      const body = await withinSignal(response.clone().text(), signal);
      let payload;
      try {
        payload = body.trim() ? JSON.parse(body) : null;
      } catch {
        receipt.failureKind = 'invalid_json';
        receipt.tripCircuit = false;
        return response;
      }
      const choice = payload?.choices?.[0];
      receipt.finishReason = choice?.finish_reason;
      receipt.model = payload?.model;
      receipt.usage = payload?.usage;
      receipt.failureKind = outputFailure(choice, init?.body, options.parse);
      receipt.success = !receipt.failureKind;
      receipt.tripCircuit = !formatFailures.has(receipt.failureKind);
      return response;
    } catch (error) {
      const reason = callerSignal?.aborted ? callerSignal.reason : signal?.aborted ? signal.reason : error;
      if (isTimeout(reason)) receipt.failureKind = 'timeout';
      else if (callerSignal?.aborted) receipt.cancelled = true;
      else receipt.failureKind = 'network';
      throw reason;
    } finally {
      settle(id, receipt);
    }
  }
  function wrapModel(fetchImpl, options = {}) {
    return (resource, init) => new URL(resource instanceof Request ? resource.url : resource).hostname === 'api.deepseek.com'
      ? modelFetch(fetchImpl, resource, init, options) : fetchImpl(resource, init);
  }
  return { view, update, judge, confirm, canWrite, wrapModel, admit, admitEphemeral, settle, taskReceipt: id => receipts.get(id), mode: () => state().mode,
    isPaused: () => paused() || quota().pausedUntil > now() };
}
