import { createHash, randomBytes } from 'node:crypto';
import { createWeComCredentials, isMobilePageUrl } from '../auth/wecom-oauth.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { normalizeBindingId, SESSION_KINDS } from '../shared/contracts.mjs';

export function createWeComJsSdkSigner({ getCorpConfig, allowedOrigins, verifyActor, fetchImpl = fetch, now = Date.now,
  randomNonce = () => randomBytes(16).toString('hex') } = {}) {
  if (typeof verifyActor !== 'function') throw new TypeError('verifyActor is required');
  const origins = new Set(allowedOrigins);
  const { app } = createWeComCredentials({ getCorpConfig, fetchImpl, now });

  const current = actor => actor?.revokedAt == null && (actor?.expiresAt == null ||
    (typeof actor.expiresAt === 'number' ? actor.expiresAt : Date.parse(actor.expiresAt)) > now());
  async function sign({ corpId, url, session, actor = session }) {
    const forbidden = () => new RequestError(403, '无有效企微销售绑定', { code: 'FORBIDDEN' });
    const bindingId = normalizeBindingId(actor?.bindingId);
    if ((actor?.sessionKind ?? actor?.kind) !== SESSION_KINDS.SALES_WECOM ||
        (actor.kind != null && actor.sessionKind != null && actor.kind !== actor.sessionKind) ||
        typeof actor.personId !== 'string' || !actor.personId.trim() || typeof corpId !== 'string' ||
        !corpId.trim() || actor.corpId !== corpId || !bindingId ||
        !Number.isSafeInteger(actor.sessionEpoch) || actor.sessionEpoch < 0 || !current(actor)) throw forbidden();
    const target = typeof url === 'string' && URL.parse(url);
    if (!isMobilePageUrl(target) || !/^https:\/\//i.test(url) || /[#\\\s\x00-\x1f\x7f]/.test(url) ||
        !origins.has(target.origin)) throw new TypeError('Invalid mobile signing URL');
    let verified;
    try { verified = await verifyActor(actor); } catch { throw forbidden(); }
    if ((verified?.sessionKind ?? verified?.kind) !== SESSION_KINDS.SALES_WECOM ||
        (verified.kind != null && verified.kind !== SESSION_KINDS.SALES_WECOM) ||
        verified.corpId !== corpId || !['number', 'string'].includes(typeof verified.agentId) ||
        (verified.personId != null && verified.personId !== actor.personId) ||
        normalizeBindingId(verified.bindingId) !== bindingId ||
        verified.sessionEpoch !== actor.sessionEpoch || !current(verified)) throw forbidden();
    const registered = app(corpId);
    if (String(verified.agentId) !== String(registered.agentId) ||
        (actor.agentId != null && String(actor.agentId) !== String(registered.agentId))) throw forbidden();
    const [corpTicket, agentTicket] = await Promise.all([registered.ticket(false), registered.ticket(true)]);
    const timestamp = Math.floor(now() / 1000);
    const nonceStr = randomNonce();
    // WeCom hashes the page URL exactly as supplied, including query order and escaping.
    const signature = ticket => createHash('sha1')
      .update('jsapi_ticket=' + ticket + '&noncestr=' + nonceStr + '&timestamp=' + timestamp + '&url=' + url).digest('hex');
    return { corpId, agentId: registered.agentId, timestamp, nonceStr,
      signature: signature(corpTicket), agentSignature: signature(agentTicket) };
  }
  return { sign };
}

export { createWeComJsSdkSigner as createJssdkSigner };
