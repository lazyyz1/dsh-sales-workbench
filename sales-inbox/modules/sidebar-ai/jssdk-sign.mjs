import { createHash, randomBytes } from 'node:crypto';
import { createWeComCredentials, isMobilePageUrl } from '../auth/wecom-oauth.mjs';
import { SESSION_KINDS } from '../shared/contracts.mjs';

export function createWeComJsSdkSigner({ getCorpConfig, allowedOrigins, fetchImpl = fetch, now = Date.now,
  randomNonce = () => randomBytes(16).toString('hex') }) {
  const origins = new Set(allowedOrigins);
  const { app } = createWeComCredentials({ getCorpConfig, fetchImpl, now });

  // The caller resolves the bearer to a trusted session before invoking the signer.
  async function sign({ corpId, url, session }) {
    if (!session?.personId || !Object.values(SESSION_KINDS).includes(session.kind) || session.revokedAt != null ||
        session.kind === SESSION_KINDS.SALES_WECOM && session.corpId !== corpId) {
      throw new Error('Invalid mobile session');
    }
    if (session.expiresAt != null) {
      const expiry = typeof session.expiresAt === 'number' ? session.expiresAt : Date.parse(session.expiresAt);
      if (!(expiry > now())) throw new Error('Expired mobile session');
    }
    const target = typeof url === 'string' && URL.parse(url);
    if (!isMobilePageUrl(target) || !/^https:\/\//i.test(url) || /[#\\\s\x00-\x1f\x7f]/.test(url) ||
        !origins.has(target.origin)) throw new TypeError('Invalid mobile signing URL');
    const registered = app(corpId);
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
