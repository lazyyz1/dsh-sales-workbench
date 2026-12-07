import { dateInTimezone, shiftBusinessDate } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { assertActorCurrent } from '../../platform/authorization.mjs';

export const invalidOutput = () => new RequestError(502, '模型返回的草稿格式或内容有误', { code: 'AI_OUTPUT_INVALID' });
const timeoutError = () => new RequestError(504, '模型调用超时', { code: 'AI_TIMEOUT' });
const timeoutCodes = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const usageNamespace = 'mobile-ai-daily-usage';

export function createMobileAiBudget({ storage, mobileAi = {}, now = Date.now, timeoutMs: defaultTimeoutMs = 30_000 }) {
  const { enabled = false, dailyLimit = 30 } = mobileAi;
  if (typeof enabled !== 'boolean' || !Number.isSafeInteger(dailyLimit) || dailyLimit < 0) {
    throw new TypeError('mobileAi.enabled 须为布尔值，dailyLimit 须为非负整数');
  }
  const usage = storage.doc(usageNamespace);

  async function run(actor, call, { timeoutMs = defaultTimeoutMs } = {}) {
    if (!enabled) throw new RequestError(503, '手机端 AI 未启用', { code: 'AI_DISABLED' });
    storage.transaction(() => {
      assertActorCurrent(actor);
      const date = dateInTimezone(now());
      const key = JSON.stringify([actor.realActorId, date]);
      const used = usage.get(key) ?? 0;
      if (used >= dailyLimit) throw new RequestError(429, '今日手机端 AI 次数已用完', { code: 'AI_QUOTA_EXCEEDED' });
      usage.set(key, used + 1);
      storage.read(db => db.prepare(`DELETE FROM documents
        WHERE namespace = ? AND json_extract(key, '$[1]') < ?`).run(usageNamespace, shiftBusinessDate(date, -7)));
    });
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
      const result = await Promise.race([deadline, call(controller.signal)]);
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
