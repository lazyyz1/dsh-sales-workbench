import { timingSafeEqual } from 'node:crypto';
import { digest, isMediaHotDisabled, mediaGeneration, sessionPath } from './external-proof.mjs';

const local = req => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  && /^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host || '');
const headers = { 'cache-control':'no-store', 'referrer-policy':'no-referrer' };
function finish(res, status, extra = {}) {
  res.writeHead(status, { ...headers, ...extra });
  res.end();
}

// Caddy forwards only the authorization subrequest. Video and request bodies never touch Core.
export function createMediaEdge({ env, now, call, coreUrl, credential, officeOrigin, publicOrigin }) {
  const sessions = new Map();
  const tickets = new Map();
  const auth = { authorization:'Bearer ' + credential, 'x-office-service':'office-gateway' };
  let inFlight = 0;
  function remember(map, value, claim, until) {
    if (map.size >= 4096) map.delete(map.keys().next().value);
    map.set(digest(value), { claim, until, generation:mediaGeneration(env) });
  }
  function bind(p, exchanged) {
    const { sessionId, personId, tenantId, employmentEpoch, grantVersion, sessionVersion } = p;
    const claim = { sessionId, personId, tenantId, employmentEpoch, grantVersion, sessionVersion };
    remember(sessions, exchanged.token, claim, exchanged.expiresAt);
    remember(tickets, exchanged.ssoTicket, claim, now() + 30_000);
  }
  async function status(req, res) {
    const token = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from(auth.authorization);
    if (!local(req) || req.method !== 'GET' || token.length !== expected.length ||
        !timingSafeEqual(token, expected)) return finish(res,404);
    try {
      const probe = await call(new URL('/internal/office/v1/media/ready',coreUrl), { headers:auth });
      const body = await probe.json();
      const enabled = !isMediaHotDisabled(env);
      if (!probe.ok || !publicOrigin || body.active !== enabled || body.generation !== mediaGeneration(env)) return finish(res,503);
      finish(res,204,{'x-media-state':enabled?'enabled':'disabled'});
    } catch { finish(res,503); }
  }
  async function authorize(req, res) {
    if (!local(req) || req.method !== 'GET' || !publicOrigin) return finish(res,404);
    if (isMediaHotDisabled(env)) return finish(res,503);
    const uri = req.headers['x-forwarded-uri'] || '';
    const path = uri.split('?')[0];
    const exchange = path === '/media/sso/consume';
    const map = exchange ? tickets : sessions;
    const cookies = String(req.headers.cookie || '').split(';').map(c=>c.trim()).filter(c=>c.startsWith('media_session='));
    const value = exchange ? new URLSearchParams(uri.slice(path.length+1)).get('ticket') :
      cookies.length === 1 ? cookies[0].slice('media_session='.length) : null;
    const id = value && digest(value);
    const entry = id && map.get(id);
    const denied = () => {
      map.delete(id);
      if (!exchange && !path.startsWith('/media/api/') && req.headers['x-forwarded-method']==='GET' &&
          req.headers.accept?.includes('text/html')) return finish(res,302,{location:officeOrigin+'/media'});
      return finish(res,401);
    };
    if (!entry || entry.until <= now() || entry.generation !== mediaGeneration(env)) return denied();
    if (inFlight >= 24) return finish(res,503);
    inFlight++;
    try {
      const response = await call(new URL(sessionPath, coreUrl), { method:'POST', headers:{...auth,'content-type':'application/json'},
        body:JSON.stringify(entry.claim) });
      if (!response.ok) { await response.body?.cancel(); return finish(res,503); }
      if ((await response.json()).status !== 'VALID' || entry.generation !== mediaGeneration(env) ||
          isMediaHotDisabled(env) || entry.until <= now()) return denied();
      if (exchange) map.delete(id);
      finish(res,204);
    } catch { finish(res,503); }
    finally { inFlight--; }
  }
  return { bind, status, authorize, clear() { sessions.clear(); tickets.clear(); } };
}
