import { createMediaEdge } from './media-edge.mjs';
import { pipeline } from 'node:stream/promises';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createExternalSigner, digest, mediaGeneration, exchangePath, isMediaHotDisabled, mediaOrigin, principalPath, publicMediaOrigin, serviceSecret } from './external-proof.mjs';

const base = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'" };
const send = (res, status, data, extra) => {
  res.writeHead(status, { ...base, 'content-type': 'application/json; charset=utf-8', ...extra });
  res.end(JSON.stringify(data));
};
const failure = (res, status = 503) => send(res, status, { error: status === 503 ? '服务暂不可用' : '无法访问新媒体工作台' });
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const writeMethods = new Set(['POST','PUT','PATCH','DELETE']);
const idSeg = '[A-Za-z0-9][A-Za-z0-9_-]{0,127}';
const textLimits = [
  [new RegExp('^/media/api/v1/(?:videos/' + idSeg + '/cuts/' + idSeg + '/transcript|imports/ad-candidates)$'), 2 * 1024 * 1024],
  [/^\/media\/api\/v1\/handoffs\/batch$/, 512 * 1024],
  [new RegExp('^/media/api/v1/(?:videos(?:/' + idSeg + '/(?:manuscripts|cuts/' + idSeg + '/breakdown))?|remakes/' + idSeg + '/spawn|imports/haitun/materials/observations)$'), 256 * 1024],
  [/^\/media\/api\/v1\/imports\/haitun\/(?:preview|confirm|observations)$/, 64 * 1024],
];
const jsonBodyLimit = (method, url) => method === 'POST' ? textLimits.find(([re]) => re.test(url))?.[1] ?? 16384 : 16384;

export function externalWeb({ env, coreUrl, officeOrigin, fetchImpl, now, logger }) {
  if (env.OFFICE_MEDIA_ENABLED !== 'true') return { route: (_, res) => failure(res, 404) };
  let origin, credential, issue, publicOrigin = null;
  try {
    origin = mediaOrigin(env.OFFICE_MEDIA_ORIGIN);
    if (env.OFFICE_MEDIA_PUBLIC_ORIGIN) {
      publicOrigin = publicMediaOrigin(env.OFFICE_MEDIA_PUBLIC_ORIGIN, env.OFFICE_MEDIA_ALLOW_LOOPBACK_PUBLIC === '1');
    }
    if ((env.OFFICE_MEDIA_STATE_FILE && !publicOrigin) || (publicOrigin && publicOrigin === officeOrigin)) throw new Error();
    if (!officeOrigin || !['127.0.0.1','localhost'].includes(new URL(coreUrl).hostname)) throw new Error();
    credential = serviceSecret(env.OFFICE_MEDIA_PRINCIPAL_FILE);
    issue = createExternalSigner(env, 'exchange');
  } catch {
    logger.error?.('[office] media unavailable, check gateway configuration');
    return { route: (_, res) => failure(res) };
  }
  const exchanges = new Map();
  const active = new Map();
  function evict(key) {
    clearTimeout(exchanges.get(key)?.timer);
    exchanges.delete(key);
  }
  function evictAll() {
    edge.clear();
    for (const k of [...exchanges.keys()]) evict(k);
    for (const set of active.values()) {
      for (const req of set) {
        req.revoked = true;
        req.stream?.abort();
      }
    }
  }
  function forget(token) {
    const key = digest(token);
    evict(key);
    for (const request of active.get(key) ?? []) {
      request.revoked = true;
      request.stream?.abort();
    }
  }
  const csrfKey = randomBytes(32);
  const call = (url, init) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(3000), redirect: 'error' });

  const edge = createMediaEdge({ env, now, call, coreUrl, credential, officeOrigin, publicOrigin });
  // Never consult or populate the sales grace cache. Every request, even
  // when a token is cached, must acquire a fresh principal from Core.
  async function resolve(token) {
    const response = await call(new URL(principalPath, coreUrl), { headers: {
      cookie: 'sales_workbench=' + token, 'x-office-service': 'office-gateway', authorization: 'Bearer ' + credential,
    } });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: [401,403].includes(response.status) ? response.status : 503 };
    }
    const p = await response.json();
    if (Object.keys(p).length !== 13 || p.schemaVersion !== 1 || p.pluginId !== 'media' || p.employmentStatus !== 'active' ||
        !Array.isArray(p.pluginRoles) || !p.pluginRoles.includes('member') ||
        p.pluginRoles.some(role => !['member','access_admin','board_reader'].includes(role)) ||
        new Set(p.pluginRoles).size !== p.pluginRoles.length ||
        ![p.tenantId,p.personId,p.sessionId,p.requestId].every(v => typeof v === 'string' && /^[\w.:-]{1,128}$/.test(v)) ||
        ![p.employmentEpoch,p.grantVersion,p.sessionVersion,p.issuedAt,p.expiresAt].every(v => Number.isSafeInteger(v) && v >= 0) ||
        p.issuedAt > now() / 1000 || p.expiresAt <= now() / 1000) return { status: 503 };
    const binding = JSON.stringify([p.tenantId,p.personId,p.sessionId,p.sessionVersion,p.employmentEpoch,p.grantVersion,p.pluginRoles]);
    return { status: 200, p, binding, csrf: createHmac('sha256', csrfKey).update(binding).digest('base64url') };
  }

  async function exchange(key, binding, p) {
    const prior = exchanges.get(key);
    if (prior?.binding === binding && prior.expiresAt > now()) return prior;
    const body = JSON.stringify(p);
    const entry = { binding, expiresAt: 0 };
    if (exchanges.size >= 1024) evict(exchanges.keys().next().value);
    exchanges.set(key, entry);
    const response = await call(origin + exchangePath, { method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-office-assertion': issue(exchangePath, body) } });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: response.status === 403 ? 403 : 503 };
    }
    const { token, expiresAt } = await response.json();
    if (!validToken(token) || !Number.isSafeInteger(expiresAt) || expiresAt <= now()) return { status: 503 };
    // A concurrent logout evicts the slot. Never reinsert a completed exchange.
    entry.token = token;
    entry.expiresAt = Math.min(expiresAt, p.expiresAt * 1000, now() + 60000);
    if (entry.expiresAt <= now()) return { status: 503 };
    if (exchanges.get(key) === entry)
      entry.timer = setTimeout(() => evict(key), entry.expiresAt - now()).unref();
    return entry;
  }

  async function route(req, res, path, token, loginHref) {
    if (isMediaHotDisabled(env, now)) {
      evictAll();
      return failure(res, 503);
    }
    function login() {
      if (req.method === 'GET' && !path.startsWith('/media/api/') && req.headers.accept?.includes('text/html')) {
        res.writeHead(401, { ...base, 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=' + loginHref +
          '"><title>公司登录</title><a href="' + loginHref + '">请登录公司工作台</a>');
      }
      return send(res, 401, { error: '请登录公司工作台', loginHref });
    }
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return login();
    const key = digest(token);
    const request = { revoked: false };
    if (!active.has(key)) active.set(key, new Set());
    active.get(key).add(request);
    try {
      // Independent subdomain SSO handoff mode (e.g. https://media.ipcontenthub.com):
      // Office Gateway NEVER proxies /media/api/* or HTML assets on the office origin; it only
      // verifies the office Feishu session, requests a 30s single-use SSO ticket from media-api,
      // and redirects top-level to media.ipcontenthub.com/media/sso/consume?ticket=...
      if (publicOrigin) {
        const generation = mediaGeneration(env);
        if (path.startsWith('/media/api/') || path.startsWith('/media/assets/') || req.method !== 'GET') {
          return failure(res, 404);
        }
        const { p, status } = await resolve(token);
        if (status === 401 || request.revoked) return login();
        if (status !== 200) return failure(res, status);
        const body = JSON.stringify(p);
        const response = await call(origin + exchangePath, {
          method: 'POST',
          body,
          headers: { 'content-type': 'application/json', 'x-office-assertion': issue(exchangePath, body) },
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          return failure(res, response.status === 403 ? 403 : 503);
        }
        const exchanged = await response.json();
        if (request.revoked) return login();
        const ticket = exchanged?.ssoTicket;
        if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(ticket)) return failure(res, 503);
        if (!validToken(exchanged.token) || !Number.isSafeInteger(exchanged.expiresAt) || exchanged.expiresAt <= now() ||
            generation !== mediaGeneration(env) || isMediaHotDisabled(env, now)) return failure(res);
        edge.bind(p, exchanged);
        res.writeHead(302, {
          ...base,
          location: publicOrigin + '/media/sso/consume?ticket=' + encodeURIComponent(ticket),
        });
        return res.end();
      }
      const write = writeMethods.has(req.method);
      const part = req.method === 'PUT' && /^\/media\/api\/v1\/uploads\/sessions\/[a-f0-9-]{36}\/parts\/[1-9]\d{0,4}\/[a-f0-9-]{36}$/.test(req.url);
      const playback = ['GET','HEAD'].includes(req.method) && /^\/media\/api\/v1\/playback\/[a-f0-9-]{36}$/.test(req.url);
      const { p, binding, status, csrf } = await resolve(token);
      if (status !== 200 || exchanges.get(key)?.binding !== binding) evict(key);
      if (status === 401 || request.revoked) return login();
      if (status !== 200) return failure(res, status);
      if (Object.keys(req.headers).some(name => /^(authorization$|x-office-|x-media-|x-service-token$|x-user-id$|x-role$)/.test(name)))
        return failure(res, 403);
      const api = path.startsWith('/media/api/v1/');
      if (req.method !== 'GET' && !playback && !(api && write)) return failure(res, 405);
      const proof = req.headers['x-csrf-token'];
      if (write && (req.headers.origin !== officeOrigin || req.headers['sec-fetch-site'] === 'cross-site' ||
          !validToken(proof) || !timingSafeEqual(Buffer.from(proof), Buffer.from(csrf)))) return failure(res, 403);
      if (!api && /^\/media\/(?:api|internal|healthz|readyz)(?:\/|$)/.test(path)) return failure(res, 404);
      if (req.method === 'PUT' && !part) return failure(res,405);
      if (part && (req.headers['sec-fetch-site'] !== 'same-origin' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(req.headers['idempotency-key'] || ''))) return failure(res,403);
      let body;
      const bodyLimit = part ? 16 * 1024 * 1024 : jsonBodyLimit(req.method, req.url);
      if (write) {
        if (req.headers['content-encoding']) return failure(res,415);
        if (part && !/^[1-9]\d*$/.test(req.headers['content-length'] || '')) return failure(res,411);
        if (Number(req.headers['content-length']) > bodyLimit) return failure(res,413);
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > bodyLimit) return failure(res,413);
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
        if (request.revoked) return login();
      }
      const entry = await exchange(key, binding, p);
      if (request.revoked) return login();
      if (entry.status) return failure(res, entry.status);
      const proofHeader = { 'x-csrf-token': csrf };
      const authorization = 'Bearer ' + entry.token;
      const headers = { authorization, origin: officeOrigin };
      if (write) {
        headers['content-type'] = part ? 'application/octet-stream' : 'application/json';
        headers['x-csrf-token'] = digest(authorization);
        if (req.headers['idempotency-key']) headers['idempotency-key'] = req.headers['idempotency-key'];
      }
      if (playback && req.headers.range) headers.range = req.headers.range;
      const init = { method:req.method, headers, body };
      if (playback) {
        request.stream = new AbortController();
        res.once('close', () => request.stream.abort());
      }
      const result = playback || part || path.endsWith('/complete') || bodyLimit > 16384
        ? await fetchImpl(origin + req.url, { ...init, redirect:'error',
            signal:playback ? AbortSignal.any([request.stream.signal,AbortSignal.timeout(120000)])
              : AbortSignal.timeout(part || path.endsWith('/complete') ? 45000 : 15000) })
        : await call(origin + req.url, init);
      if (result.status === 401 || result.status === 403) evict(key);
      if (request.revoked) { await result.body?.cancel(); return login(); }
      const mime = result.headers.get('content-type')?.split(';')[0];
      if (playback) {
        if (![200,206,416].includes(result.status) || mime !== 'video/mp4') {
          await result.body?.cancel();
          return failure(res,result.status >= 400 ? result.status : 503);
        }
        const length = result.headers.get('content-length');
        const range = result.headers.get('content-range');
        if (!/^\d+$/.test(length) || result.headers.get('accept-ranges') !== 'bytes' ||
            (result.status === 206 && !/^bytes \d+-\d+\/\d+$/.test(range)) ||
            (result.status === 416 && !/^bytes \*\/\d+$/.test(range))) {
          await result.body?.cancel();
          return failure(res);
        }
        res.writeHead(result.status,{ ...base,...proofHeader,'content-type':'video/mp4','content-length':length,
          'accept-ranges':'bytes',...result.status !== 200 && { 'content-range':range } });
        if (req.method === 'HEAD' || result.status === 416) { await result.body?.cancel(); return res.end(); }
        return await pipeline(result.body,res);
      }
      const unsafe = text => text.includes(entry.token) || /Bearer\s/i.test(text) || text.includes(digest(authorization)) ||
        text.includes(credential) || [...exchanges.values()].some(item => item.token && text.includes(item.token));
      if (!api) {
        const asset = path.startsWith('/media/assets/');
        const type = !asset ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript';
        if (result.status !== 200 || mime !== type) {
          await result.body?.cancel();
          return failure(res,result.status >= 400 ? result.status : 503);
        }
        let content = await result.text();
        if (request.revoked) return login();
        if (unsafe(content)) return failure(res);
        if (!asset) {
          if (content.split('__MEDIA_CSRF_TOKEN__').length !== 2) return failure(res);
          content = content.replace('__MEDIA_CSRF_TOKEN__',csrf);
        }
        if (unsafe(content)) return failure(res);
        res.writeHead(200,{ ...base,...proofHeader,'content-type':type+'; charset=utf-8',
          'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
        return res.end(content);
      }
      const data = await result.json();
      if (request.revoked) return login();
      if (unsafe(JSON.stringify(data))) return failure(res);
      send(res, result.status, data, write ? undefined : proofHeader);
    } catch {
      if (request.revoked && !res.headersSent) return login();
      if (res.headersSent || res.destroyed) return res.destroy();
      evict(key);
      failure(res);
    } finally {
      active.get(key).delete(request);
      if (!active.get(key).size) active.delete(key);
    }
  }
  return { route, forget, edge };
}
