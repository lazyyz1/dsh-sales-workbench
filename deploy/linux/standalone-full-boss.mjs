import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { bossBoardApiPaths } from '../../boss-board/board.mjs';
import { desktopOriginHeader } from '../../boss-board/service.mjs';
import { createWorkbenchProxy } from '../../sales-inbox/plugin-proxy.mjs';
import { readGatewayBody } from '../../sales-inbox/sales-team-gateway.mjs';
import { normalizeStandaloneRollout } from './standalone-rollout.mjs';

const pagePath = '/boss-board';
const radarPath = '/sales/team-api/boss-radar';
const staticAssetPattern = /^\/boss-board-static\/(?:web-entry|boss-board)(?:-[0-9a-f]{16})?\.js$/;
const hashedStaticPattern = /^\/boss-board-static\/(?:web-entry|boss-board)-[0-9a-f]{16}\.js$/;
const apiPaths = new Set(bossBoardApiPaths);
const maxRolloutBytes = 64 * 1024;
const maxRadarBytes = 64 * 1024;

const noStore = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
};

const rolloutUnavailable = () => { throw new Error('无法核对完整版老板看板灰度名单'); };

function fileStamp(info) {
  if (!info.isFile() || info.size > maxRolloutBytes || !info.size) rolloutUnavailable();
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
}

function parseRollout(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxRolloutBytes) rolloutUnavailable();
  return normalizeStandaloneRollout(JSON.parse(text.replace(/^\uFEFF/, '')));
}

// Undefined means no per-person rollout list was configured (all explicit bosses
// are eligible when DSH_OFFICE_FULL_BOSS_DIRECT=1). A broken rollout always fails closed.
export function readFullBossRollout(env = process.env) {
  const inline = env.DSH_OFFICE_FULL_BOSS_ROLLOUT;
  const path = env.DSH_OFFICE_FULL_BOSS_ROLLOUT_FILE;
  if (path === undefined && inline === undefined) return undefined;
  if (path === undefined) {
    try {
      const fixed = parseRollout(inline);
      return () => fixed;
    } catch { return rolloutUnavailable; }
  }
  if (inline !== undefined || typeof path !== 'string' || !isAbsolute(path)) return rolloutUnavailable;

  let last;
  return () => {
    try {
      const key = fileStamp(lstatSync(path, { bigint: true }));
      if (key === last?.key) return last.value;
      const fd = openSync(path, 'r');
      try {
        if (fileStamp(fstatSync(fd, { bigint: true })) !== key) rolloutUnavailable();
        const value = parseRollout(readFileSync(fd, 'utf8'));
        if (fileStamp(fstatSync(fd, { bigint: true })) !== key) rolloutUnavailable();
        last = { key, value };
        return value;
      } finally { closeSync(fd); }
    } catch {
      last = undefined;
      return rolloutUnavailable();
    }
  };
}

export function fullBossRoute(pathname) {
  return pathname === pagePath || pathname === radarPath ||
    apiPaths.has(pathname) || staticAssetPattern.test(pathname);
}

function internalPathFor(pathname) {
  if (pathname === pagePath) return '/internal/boss-board/office';
  if (apiPaths.has(pathname)) return '/internal/boss-board/office' + pathname.slice('/api/boss-board'.length);
  if (staticAssetPattern.test(pathname)) return '/internal/boss-board/office-static' + pathname.slice('/boss-board-static'.length);
  return null;
}

function formatTiming(authMs, coreMs) {
  const parts = [`auth;dur=${Math.max(0, authMs).toFixed(1)}`];
  if (Number.isFinite(coreMs)) parts.push(`core;dur=${Math.max(0, coreMs).toFixed(1)}`);
  return parts.join(', ');
}

export function createFullBossDirect({
  coreUrl,
  coreProxyToken,
  fetchImpl = fetch,
  checkCoreSession,
  employeeToken,
  fullBossRollout,
  officeCookieHeader,
  sanitizeNextPath,
  forgetSession,
}) {
  const forwardTeam = createWorkbenchProxy(coreUrl, coreProxyToken, fetchImpl, { cancelReads: true });

  function fail(res, status, code, error, extra) {
    res.writeHead(status, { ...noStore, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error, code, ...extra }));
  }

  function checkRollout(identity) {
    if (fullBossRollout === undefined) return true;
    if (!identity?.tenantId || typeof identity.tenantId !== 'string') return null;
    try {
      const snapshot = normalizeStandaloneRollout(typeof fullBossRollout === 'function' ? fullBossRollout() : fullBossRollout);
      return identity.tenantId === snapshot.tenantId && snapshot.boss.includes(identity.personId);
    } catch {
      return null;
    }
  }

  return async function serveFullBoss(req, res, url, host) {
    const { pathname } = url;
    const method = req.method;
    const isPage = pathname === pagePath;
    const isStatic = staticAssetPattern.test(pathname);
    const isRadar = pathname === radarPath;

    if (isRadar) {
      if (!['GET', 'POST'].includes(method)) return fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持读取或标记雷达提醒');
      if (req.headers['sec-fetch-site'] === 'cross-site') return fail(res, 403, 'INVALID_ORIGIN', '请在公司工作台内操作');
      if (method === 'POST') {
        const expectedOrigin = 'https://' + host;
        if (req.headers.origin !== expectedOrigin) return fail(res, 403, 'INVALID_ORIGIN', '请在公司工作台内操作');
        const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (contentType !== 'application/json') return fail(res, 415, 'INVALID_CONTENT_TYPE', '提交格式有误');
      }
    } else if (isPage || isStatic) {
      if (!['GET', 'HEAD'].includes(method)) return fail(res, 405, 'METHOD_NOT_ALLOWED', '看板只支持读取');
      if (isStatic && req.headers['sec-fetch-site'] === 'cross-site') return fail(res, 403, 'INVALID_ORIGIN', '请在公司工作台内操作');
    } else {
      if (method !== 'GET') return fail(res, 405, 'METHOD_NOT_ALLOWED', '看板只支持读取');
      if (req.headers['sec-fetch-site'] === 'cross-site') return fail(res, 403, 'INVALID_ORIGIN', '请在公司工作台内操作');
    }

    if (res.destroyed) return;
    const controller = new AbortController();
    const cancel = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', cancel);

    const rawCookies = req.headers.cookie || '';
    const token = employeeToken(rawCookies);
    const cookie = token ? 'sales_workbench=' + token : '';
    const authStart = performance.now();
    let session;
    try {
      session = cookie ? await checkCoreSession(cookie, { signal: controller.signal }) : { status: 'invalid' };
    } finally {
      if (res.destroyed) res.off('close', cancel);
    }
    const authMs = performance.now() - authStart;
    if (res.destroyed) return;

    if (session.status === 'unavailable') {
      res.off('close', cancel);
      return fail(res, 503, 'UPSTREAM_UNAVAILABLE', '暂时无法核对看板权限，请稍后重试');
    }
    if (session.status !== 'ok') {
      res.off('close', cancel);
      forgetSession?.(rawCookies);
      if (isPage && method === 'GET') {
        const next = sanitizeNextPath ? sanitizeNextPath(req.url) : pagePath;
        res.writeHead(302, { ...noStore, location: '/office-login?next=' + encodeURIComponent(next) });
        return res.end();
      }
      return fail(res, 401, 'LOGIN_REQUIRED', '请用公司的飞书账号扫码登录', { loginHref: '/office-login?next=%2Fboss-board' });
    }

    const identity = session.data;
    const selected = checkRollout(identity);
    if (selected === null) {
      res.off('close', cancel);
      return fail(res, 503, 'UPSTREAM_UNAVAILABLE', '暂时无法核对看板入口，请稍后重试');
    }
    if (!selected) {
      res.off('close', cancel);
      return 'legacy';
    }
    // Keep HR-restricted board users on the original Harness/HR route.
    if (identity.pluginRoles?.boss === 'hr') {
      res.off('close', cancel);
      return 'legacy';
    }
    if (identity.pluginRoles?.boss !== 'boss' || identity.explicitBoard !== true) {
      res.off('close', cancel);
      return fail(res, 403, 'PLUGIN_DENIED', '你没有老板看板岗位权限，请联系管理员');
    }

    if (isRadar) {
      let body;
      if (method === 'POST') {
        body = await readGatewayBody(req, maxRadarBytes);
        if (body === null) {
          res.off('close', cancel);
          res.shouldKeepAlive = false;
          return fail(res, 413, 'BODY_TOO_LARGE', '提交内容过长');
        }
      }
      const coreStart = performance.now();
      const headers = new Headers({ cookie });
      if (req.headers.accept) headers.set('accept', req.headers.accept);
      if (method === 'POST') {
        headers.set('content-type', 'application/json');
        headers.set('origin', 'https://' + host);
      }
      try {
        const upstream = await forwardTeam({ path: radarPath, access: 'team' }, new Request(url, {
          method,
          headers,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          ...(method === 'POST' && { body, duplex: 'half' }),
        }), false);
        const coreMs = performance.now() - coreStart;
        if (res.destroyed) {
          await upstream.body?.cancel?.().catch(() => {});
          return;
        }
        const out = {
          ...noStore,
          'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
          'server-timing': formatTiming(authMs, coreMs),
        };
        const payload = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, out);
        return res.end(payload);
      } catch {
        if (!res.destroyed && !res.headersSent) return fail(res, 503, 'UPSTREAM_UNAVAILABLE', '老板雷达暂不可用，请稍后重试');
      } finally {
        res.off('close', cancel);
      }
      return;
    }

    const internalPath = internalPathFor(pathname);
    if (!internalPath) {
      res.off('close', cancel);
      return fail(res, 404, 'NOT_FOUND', '找不到此操作');
    }

    // Match boss-board/index.js desktopCookieOnly strictly: any incoming
    // Authorization header (including empty or Bearer) must disable desktop 4A.
    const desktopCookieOnly = Boolean(token) && !Object.hasOwn(req.headers, 'authorization');
    const target = new URL(internalPath, coreUrl);
    if (!isStatic && !isPage) target.search = url.search;
    const upstreamHeaders = {
      authorization: 'Bearer ' + coreProxyToken,
      cookie,
      ...(desktopCookieOnly && { [desktopOriginHeader]: '1' }),
      ...(isStatic && req.headers['if-none-match'] && { 'if-none-match': req.headers['if-none-match'] }),
    };

    const coreStart = performance.now();
    try {
      const upstream = await fetchImpl(target, {
        method,
        headers: upstreamHeaders,
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      const coreMs = performance.now() - coreStart;
      if (res.destroyed) {
        await upstream.body?.cancel?.().catch(() => {});
        return;
      }
      const out = { ...noStore, 'server-timing': formatTiming(authMs, coreMs) };
      for (const field of ['content-type', 'etag', 'vary', 'content-security-policy', 'x-content-type-options', 'referrer-policy']) {
        if (upstream.headers.has(field)) out[field] = upstream.headers.get(field);
      }
      if (isStatic && (upstream.status === 200 || upstream.status === 304)) {
        out['cache-control'] = hashedStaticPattern.test(pathname)
          ? 'private, max-age=31536000, immutable'
          : 'private, no-cache';
      }
      if (isPage && method === 'GET' && upstream.status === 200 && officeCookieHeader) {
        out['set-cookie'] = [officeCookieHeader];
      }
      const payload = method === 'HEAD' || upstream.status === 304
        ? (await upstream.body?.cancel?.().catch(() => {}), undefined)
        : Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, out);
      return res.end(payload);
    } catch {
      if (!res.destroyed && !res.headersSent) return fail(res, 503, 'UPSTREAM_UNAVAILABLE', '老板看板暂不可用，请稍后重试');
    } finally {
      res.off('close', cancel);
    }
  };
}
