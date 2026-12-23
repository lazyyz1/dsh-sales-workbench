import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';

const agentPaths = new Set(['begin', 'claim', 'heartbeat', 'batches', 'vision-summarize']
  .map(action => '/work-pulse/api/agent/v1/' + action));
const agentHeaders = new Set(['authorization', 'content-type', 'content-length', 'x-wp-device-id', 'x-wp-timestamp',
  'x-wp-nonce', 'x-wp-signature', 'x-wp-signature-alg']);
const browserHeaders = new Set(['accept', 'content-type', 'content-length', 'if-match', 'idempotency-key', 'origin', 'sec-fetch-site', 'x-csrf-token']);
const deny = (res, status) => { res.writeHead(status, { 'cache-control': 'no-store' }); res.end(); };

export function publicPath(raw) {
  const path = raw.split('?')[0];
  if (!path.startsWith('/') || path.includes('//') || /[\\#]/.test(path)) return null;
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  if (/%(?:2f|5c|25)/i.test(path) || /[\\\x00-\x1f\x7f]/.test(decoded) ||
      decoded.split('/').some(part => ['.', '..', 'internal'].includes(part))) return null;
  if (decoded !== path && /^\/(?:work-pulse|office-|sales(?:\/|$)|hr-|boss-board|media(?:\/|$)|api(?:\/|$))/.test(decoded)) return null;
  return path;
}

export function createWorkPulseRoutes({ workPulseCoreUrl, workPulseProxyToken, coreUrl, publicHost, resolveSession, fetchImpl }) {
  const core = workPulseCoreUrl && new URL(workPulseCoreUrl);
  if (core && (!['http:', 'https:'].includes(core.protocol) || core.username || core.password || core.href !== core.origin + '/')) {
    throw new Error('WORK_PULSE_CORE_URL must be an HTTP(S) origin');
  }
  const exchanges = new Map();
  async function exchange(session, rawCookie) {
    const key = createHash('sha256').update(JSON.stringify([session.personId, session.tenantId, session.employmentEpoch, rawCookie])).digest('hex');
    const cached = exchanges.get(key);
    if (cached?.until > Date.now()) return cached;
    const response = await fetchImpl(new URL('/internal/work-pulse/v1/session-exchange', core), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + workPulseProxyToken, 'content-type': 'application/json' },
      body: JSON.stringify({ personId: session.personId, tenantId: session.tenantId, employmentEpoch: session.employmentEpoch }),
    });
    if (!response.ok) return null;
    const { token, expiresAt } = await response.json();
    if (typeof token !== 'string' || !/^[\w-]+$/.test(token) || !(expiresAt > Date.now())) return null;
    const entry = { key, token, until: Math.min(expiresAt, Date.now() + 5 * 60000) };
    if (exchanges.size >= 1024) exchanges.delete(exchanges.keys().next().value);
    exchanges.set(key, entry);
    return entry;
  }
  function forward(req, res, headers, exchanged) {
    const transport = core.protocol === 'https:' ? https : http;
    const upstream = transport.request(new URL(req.url, core), { method: req.method, headers }, response => {
      if (exchanged && (response.statusCode === 401 || req.url === '/work-pulse/api/v1/logout')) exchanges.delete(exchanged.key);
      const out = { ...response.headers, 'cache-control': 'no-store' };
      delete out['set-cookie'];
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
    let session;
    if (core && !agent && (asset || api || auth)) {
      if (!coreUrl) { deny(res, 401); return true; }
      if (auth) {
        res.writeHead(302, { location: '/office-login?next=%2Fwork-pulse', 'cache-control': 'no-store' });
        res.end();
        return true;
      }
      session = await resolveSession(req.headers.cookie);
      if (!session || !session.pluginRoles?.['work-pulse']) {
        if (!session && (path === '/work-pulse' || path === '/work-pulse/')) {
          res.writeHead(302, { location: '/office-login?next=%2Fwork-pulse', 'cache-control': 'no-store' });
          res.end();
        } else {
          res.writeHead(session ? 403 : 401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify(session ? { error: '你没有工作脉搏岗位权限，请联系管理员', code: 'PLUGIN_DENIED' } :
            { error: '请先登录公司工作台', code: 'LOGIN_REQUIRED' }));
        }
        return true;
      }
    }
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
      const host = publicHost || req.headers.host;
      headers.host = host;
      headers['x-forwarded-proto'] = 'https';
      if (!['GET', 'HEAD'].includes(req.method) && (req.headers['sec-fetch-site'] === 'cross-site' ||
          req.headers.origin && req.headers.origin !== 'https://' + host)) {
        deny(res, 403);
        return true;
      }
      if (!session?.tenantId || !workPulseProxyToken) { deny(res, 503); return true; }
      exchanged = await exchange(session, req.headers.cookie);
      if (!exchanged) { deny(res, 401); return true; }
      headers.authorization = 'Bearer ' + exchanged.token;
    }
    forward(req, res, headers, exchanged);
    return true;
  };
}
