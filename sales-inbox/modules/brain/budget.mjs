import { withinSignal } from '../../ai-shadow.mjs';
import { RequestError } from '../../core/request-error.mjs';

export const limits = Object.freeze({ rounds:4, calls:8, toolBytes:24 * 1024, deadline:35000,
  inputBytes:96 * 1024, outputTokens:2048 });
export const unavailable = () => new RequestError(503, '老板大脑暂时不可用，请稍后再试', { code:'BOSS_BRAIN_UNAVAILABLE' });
const paused = () => new RequestError(503, '老板大脑的模型调用已暂停', { code:'BOSS_BRAIN_PAUSED' });
const limited = () => new RequestError(429, '今日 AI 调用次数已达上限', { code:'BOSS_BRAIN_RATE_LIMITED' });

export function createBrainBudget({ storage, sourceEnv, ai, sandbox, pauseAi, hasModel, businessDate, now }) {
  const usage = storage.doc('boss-brain-daily-usage');
  function check() {
    if (pauseAi() || sourceEnv.DSH_SALES_PAUSE_AI === '1' || sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1' ||
        sandbox.settings().enabled) throw paused();
    if (!hasModel()) throw unavailable();
  }
  // Check before creating a request. Charge only if Core admits the first round.
  function checkBudget(actor, at, requestId) {
    check();
    const key = JSON.stringify([actor.tenantKey, actor.personId]);
    const day = businessDate(at);
    // A reclaimed request may have consumed the very last slot.
    if (requestId && storage.read(db => db.prepare(`SELECT 1 FROM brain_budget_charges
      WHERE tenant_key=? AND person_id=? AND request_id=? AND business_date=?`)
      .get(actor.tenantKey,actor.personId,requestId,day))) return;
    const previous = usage.get(key);
    const used = previous?.day === day ? previous.used : 0;
    const configured = Number(sourceEnv.DSH_BOSS_BRAIN_DAILY_LIMIT || 120);
    const limit = Number.isSafeInteger(configured) && configured >= 0 ? configured : 120;
    if (used >= limit) throw limited();
    return { key, day, used:used + 1 };
  }
  // One global health receipt per actual upstream round, without automatic retries.
  async function run(actor, round, call, signal, { requestId } = {}) {
    signal.throwIfAborted();
    let id;
    try {
      id = storage.transaction(() => {
        actor.reverify({ snapshot:true });
        if (round === 0) {
          if (!requestId) throw unavailable();
          const at = now();
          const inserted = storage.read(db => db.prepare(`INSERT INTO brain_budget_charges
            (tenant_key,person_id,request_id,business_date,charged_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`)
            .run(actor.tenantKey,actor.personId,requestId,businessDate(at),at));
          if (inserted.changes === 1) {
            const { key, day, used } = checkBudget(actor, at);
            usage.set(key, { day, used });
          } else check();
        } else check();
        return ai.admit('boss-brain');
      });
    } catch (error) {
      if (error.code === 'MODEL_PAUSED') throw paused();
      if (error.code === 'MODEL_LIMIT') throw limited();
      throw error;
    }
    const receipt = { success:false };
    try {
      const result = await withinSignal(call(), signal);
      receipt.success = true;
      receipt.model = result.model;
      receipt.usage = result.usage;
      receipt.finishReason = result.finishReason;
      return result.message;
    } catch (error) {
      receipt.cancelled = signal.aborted && signal.reason?.name !== 'TimeoutError';
      receipt.status = error?.status;
      receipt.tripCircuit = !(error instanceof SyntaxError);
      return null;
    } finally {
      ai.settle(id, receipt);
    }
  }
  return { checkBudget, run };
}
