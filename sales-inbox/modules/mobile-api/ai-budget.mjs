import { dateInTimezone, shiftBusinessDate } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { assertActorCurrent } from '../../platform/authorization.mjs';

export const invalidOutput = () => new RequestError(502, '模型返回的草稿格式或内容有误', { code: 'AI_OUTPUT_INVALID' });
const timeoutError = () => new RequestError(504, '模型调用超时', { code: 'AI_TIMEOUT' });
const timeoutCodes = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const usageNamespace = 'mobile-ai-daily-usage';

export function createMobileAiBudget({ storage, mobileAi = {}, privateReviewDailyLimit = mobileAi.privateReviewDailyLimit ?? 12,
  privateReviewCustomerDailyLimit = mobileAi.privateReviewCustomerDailyLimit ?? 3,
  privateReviewAvailable = () => true, now = Date.now, timeoutMs: defaultTimeoutMs = 30_000 }) {
  const { enabled = false, dailyLimit = 30 } = mobileAi;
  if (typeof enabled !== 'boolean' || !Number.isSafeInteger(dailyLimit) || dailyLimit < 0) {
    throw new TypeError('mobileAi.enabled 须为布尔值，dailyLimit 须为非负整数');
  }
  if (![privateReviewDailyLimit, privateReviewCustomerDailyLimit].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new TypeError('私人复盘限额须为非负整数');

  function reserve(actor, category, customerId) {
    const review = category === 'private_review';
    if ((!review && category !== 'interactive') || (review && (typeof customerId !== 'string' || !customerId.trim())))
      throw new RequestError(400, 'AI 任务类别或客户有误', { code:'INVALID_ARGUMENT' });
    if (review && !privateReviewAvailable()) throw new RequestError(503, '私人复盘 AI 未启用', { code:'AI_DISABLED' });
    const namespace = review ? 'private-review-daily-usage' : usageNamespace;
    const usage = storage.doc(namespace);
    storage.transaction(() => {
      assertActorCurrent(actor);
      const date = dateInTimezone(now());
      const key = JSON.stringify([actor.realActorId, date]);
      const used = usage.get(key) ?? 0;
      const customerKey = review && JSON.stringify([actor.realActorId, date, customerId]);
      const customerUsed = review ? usage.get(customerKey) ?? 0 : 0;
      if (review && (used >= privateReviewDailyLimit || customerUsed >= privateReviewCustomerDailyLimit))
        throw new RequestError(429, '今日私人复盘次数已用完', { code:'AI_QUOTA_EXCEEDED' });
      if (review) usage.set(customerKey, customerUsed + 1);
      if (!review && used >= dailyLimit) throw new RequestError(429, '今日手机端 AI 次数已用完', { code: 'AI_QUOTA_EXCEEDED' });
      usage.set(key, used + 1);
      storage.read(db => db.prepare(`DELETE FROM documents
        WHERE namespace = ? AND json_extract(key, '$[1]') < ?`).run(namespace, shiftBusinessDate(date, -7)));
    });
  }

  async function run(actor, call, { timeoutMs = defaultTimeoutMs, prepare, tryDirect, category = 'interactive', customerId } = {}) {
    if (!enabled) throw new RequestError(503, '手机端 AI 未启用', { code: 'AI_DISABLED' });
    const direct = category === 'interactive' && typeof tryDirect === 'function';
    if (!prepare && !direct) reserve(actor, category, customerId);
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = timeoutError();
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    try {
      async function prepareAndCall() {
        // 异步校验截图也计入总时限，未确认批次不占用模型名额。
        const prepared = await prepare?.(controller.signal);
        controller.signal.throwIfAborted();
        // 只允许服务端的交互式查询在同一时限内尝试免模型回答。未命中仍须先占额度。
        if (direct) {
          assertActorCurrent(actor);
          const answer = await tryDirect(controller.signal, prepared);
          controller.signal.throwIfAborted();
          if (answer != null) return answer;
        }
        reserve(actor, category, customerId);
        return call(controller.signal, prepared);
      }
      const result = await Promise.race([deadline, prepare || direct ? prepareAndCall() : call(controller.signal)]);
      assertActorCurrent(actor);
      return result;
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (error?.name === 'TimeoutError' || timeoutCodes.has(error?.code) || timeoutCodes.has(error?.cause?.code)) throw timeoutError();
      if (error?.code === 'MODEL_OUTPUT_FORMAT' || error instanceof SyntaxError) throw invalidOutput();
      throw new RequestError(502, '模型服务暂时不可用', { code: 'AI_UPSTREAM_ERROR' });
    } finally { clearTimeout(timer); }
  }
  return { run };
}
