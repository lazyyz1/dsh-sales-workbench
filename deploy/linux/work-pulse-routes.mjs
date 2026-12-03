import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';

const agentPaths = new Set(['begin', 'claim', 'heartbeat', 'batches', 'vision-summarize']
  .map(action => '/work-pulse/api/agent/v1/' + action));
const agentHeaders = new Set(['authorization', 'content-type', 'content-length', 'x-wp-device-id', 'x-wp-timestamp',
  'x-wp-nonce', 'x-wp-signature', 'x-wp-signature-alg']);
const browserHeaders = new Set(['accept', 'content-type', 'content-length', 'if-match', 'idempotency-key', 'origin', 'sec-fetch-site', 'x-csrf-token']);
const pulseCookie = /^(?:work_pulse_|wp_)[A-Za-z0-9_-]+=/;
const deny = (res, status) => { res.writeHead(status, { 'cache-control': 'no-store' }); res.end(); };

export function publicPath(raw) {
  const path = raw.split('?')[0];
  if (!path.startsWith('/') || path.includes('//') || /[\\#]/.test(path)) return null;
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  if (/%(?:2f|5c|25)/i.test(path) || /[\\\x00-\x1f\x7f]/.test(decoded) ||
      decoded.split('/').some(part => ['.', '..', 'internal'].includes(part))) return null;
  if (decoded.startsWith('/work-pulse') && decoded !== path) return null;
  return path;
}

export function createWorkPulseRoutes({ workPulseCoreUrl, workPulseProxyToken, coreUrl, publicHost, resolveSession, fetchImpl }) {
  const core = workPulseCoreUrl && new URL(workPulseCoreUrl);
  if (core && (!['http:', 'https:'].includes(core.protocol) || core.username || core.password || core.href !== core.origin + '/')) {
    throw new Error('WORK_PULSE_CORE_URL must be an HTTP(S) origin');
  }
  const exchanges = new Map();
  async function exchange(session, rawCookie) {
    const key = createHash('sha256').update(JSON.stringify([session.personId, session.tenantId, rawCookie])).digest('hex');
    const cached = exchanges.get(key);
    if (cached?.until > Date.now()) return cached;
    const response = await fetchImpl(new URL('/internal/work-pulse/v1/session-exchange', core), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + workPulseProxyToken, 'content-type': 'application/json' },
      body: JSON.stringify({ personId: session.personId, tenantId: session.tenantId }),
    });
    if (!response.ok) return null;
    const { token, expiresAt } = await response.json();
    if (typeof token !== 'string' || !/^[\w-]+$/.test(token) || !(expiresAt > Date.now())) return null;
    const entry = { key, token, until: Math.min(expiresAt, Date.now() + 5 * 60000) };
    if (exchanges.size >= 1024) exchanges.delete(exchanges.keys().next().value);
    exchanges.set(key, entry);
    return entry;
  }
  function forward(req, res, headers, agent, exchanged) {
    const transport = core.protocol === 'https:' ? https : http;
    const upstream = transport.request(new URL(req.url, core), { method: req.method, headers }, response => {
      if (exchanged && (response.statusCode === 401 || req.url === '/work-pulse/api/v1/logout')) exchanges.delete(exchanged.key);
      const out = { ...response.headers, 'cache-control': 'no-store' };
      const cookies = !agent && out['set-cookie']?.filter(cookie => pulseCookie.test(cookie));
      if (cookies?.length) out['set-cookie'] = cookies;
      else delete out['set-cookie'];
      res.writeHead(response.statusCode, out);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(150000, () => upstream.destroy());
    upstream.on('error', () => res.headersSent ? res.destroy() : deny(res, 502));
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }
  return async function route(req, res, path) {
    const agent = path.startsWith('/work-pulse/api/agent');
    const auth = path.startsWith('/work-pulse/auth');
    const api = path.startsWith('/work-pulse/api/');
    const asset = path === '/work-pulse' || path === '/work-pulse/' || path === '/work-pulse/client.js' || path.startsWith('/work-pulse/static/');
    if (core && asset) {
      const { createWorkPulseHandler } = await import('../../plugins/dsh-work-pulse/index.js');
      if (!createWorkPulseHandler) deny(res, 503);
      else await createWorkPulseHandler({ coreUrl: core.href })(req, res);
      return true;
    }
    if (!agent && !auth && !api) return false;
    if (!core || (agent && (req.method !== 'POST' || !agentPaths.has(req.url))) ||
        (auth && (req.method !== 'GET' || !['/work-pulse/auth/start', '/work-pulse/auth/callback'].includes(path))) ||
        (api && !agent && !path.startsWith('/work-pulse/api/v1/'))) {
      deny(res, 404);
      return true;
    }
    const allowed = agent ? agentHeaders : browserHeaders;
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => allowed.has(name)));
    let exchanged;
    if (!agent) {
      const cookie = String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => pulseCookie.test(s)).join('; ');
      if (cookie) headers.cookie = cookie;
      const host = publicHost || req.headers.host;
      headers.host = host;
      headers['x-forwarded-proto'] = 'https';
      if (!auth) {
        if (!['GET', 'HEAD'].includes(req.method) && (req.headers['sec-fetch-site'] === 'cross-site' ||
            req.headers.origin && req.headers.origin !== 'https://' + host)) {
          deny(res, 403);
          return true;
        }
        const session = coreUrl && await resolveSession(req.headers.cookie);
        if (session?.tenantId && workPulseProxyToken) {
          exchanged = await exchange(session, req.headers.cookie);
          if (!exchanged) { deny(res, 401); return true; }
          headers.authorization = 'Bearer ' + exchanged.token;
          delete headers.cookie;
        } else if (!cookie) {
          deny(res, 401);
          return true;
        }
        // Native sessions and OAuth state cookies are verified by Work Pulse Core.
      }
    }
    forward(req, res, headers, agent, exchanged);
    return true;
  };
}
