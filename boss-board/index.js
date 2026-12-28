import { bossBoardApiPath, bossBoardApiPaths, bossBoardSalesApiPath } from './board.mjs';
import { createBossBoardPluginService, desktopOriginHeader, loadConfiguredHttpDepartments, jsonResponse } from './service.mjs';

export { createBossBoardPluginService } from './service.mjs';
export const inject = ['webServer'];
const HOST_BRIDGE = Symbol.for('dsh.boss-board.host');
const PLUGIN_HANDLE = Symbol.for('dsh.boss-board.plugin');

function localRequest(req, protocol = 'http:') {
  const host = req.headers.host || '127.0.0.1';
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) { for (const item of v) headers.append(k, item); }
    else if (v != null) headers.set(k, v);
  }
  return new Request(protocol + '//' + host + (req.url || '/'), { method: req.method, headers });
}

async function writeResponse(res, webResponse, method = 'GET') {
  const headers = {};
  for (const [k, v] of webResponse.headers.entries()) headers[k] = v;
  res.writeHead(webResponse.status, headers);
  if (method === 'HEAD') return res.end();
  const buf = Buffer.from(await webResponse.arrayBuffer());
  res.end(buf);
}

// Check the browser credentials before the proxy replaces Authorization with its service token.
const desktopCookieOnly = request => Boolean(request.headers.get('cookie')) && !request.headers.has('authorization');

function harnessProxy(request, { isHarnessManager = true } = {}, env = process.env) {
  const base = URL.parse(env.DSH_SALES_CORE_URL || '');
  const token = env.DSH_SALES_CORE_PROXY_TOKEN;
  if (base?.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname) ||
      !base.port || Number(base.port) < 1024 || base.port === '3083' || base.pathname !== '/' ||
      base.search || base.hash || base.username || base.password || !/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) {
    return jsonResponse(503, { status: 'unconfigured', error: '独立老板看板服务尚未连接' });
  }
  base.hostname = '127.0.0.1';
  const incoming = new URL(request.url);
  base.pathname = incoming.pathname === '/boss-board' ? '/internal/boss-board/harness' : isHarnessManager ? '/internal/boss-board/harness' + incoming.pathname.slice('/api/boss-board'.length) : incoming.pathname;
  base.search = incoming.search;
  // 代理凭据仅用于服务间通信，看板权限由独立服务按飞书会话核验。
  const desktopOriginVerified = isHarnessManager && desktopCookieOnly(request);
  const headers = { cookie: request.headers.get('cookie') || '', ...(isHarnessManager && { authorization: 'Bearer ' + token }),
    ...(desktopOriginVerified && { [desktopOriginHeader]: '1' }) };
  if (!isHarnessManager && incoming.pathname === bossBoardSalesApiPath && request.headers.has('authorization')) {
    // The sales host validates this credential. Never replace it with the browser's PC session.
    headers.authorization = request.headers.get('authorization');
    delete headers.cookie;
  }
  return fetch(base, { method: request.method, headers, redirect: 'error',
    signal: AbortSignal.timeout(10000) }).catch(() => jsonResponse(503, { error: '独立老板看板服务暂不可用' }));
}

export function apply(ctx) {
  const protocol = ctx.webServer.protocol || 'http:';
  const httpProviders = loadConfiguredHttpDepartments(process.env, console);
  const getHost = () => globalThis[HOST_BRIDGE];
  const service = createBossBoardPluginService({ getHost, httpProviders, logger: console });
  const managerFetch = request => !getHost() && process.env.DSH_SALES_CORE_URL
    ? harnessProxy(request) : service.handleWeb(request, { isHarnessManager: true, desktopOriginVerified: desktopCookieOnly(request) });
  globalThis[PLUGIN_HANDLE] = service;

  let bossConnection;
  ctx.inject(['connection'], scope => {
    bossConnection = scope.connection;
    for (const path of bossBoardApiPaths) {
      scope.effect(() => scope.connection.fetch.register({
        path,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: managerFetch,
      }));
    }
  });

  ctx.effect(() => {
    const specs = [
      { kind: 'exact', path: '/boss-board' },
      { kind: 'prefix', path: '/boss-board-static' },
      ...bossBoardApiPaths.map(path => ({ kind: 'exact', path })),
    ];
    const disposers = specs.map(spec => ctx.webServer.register({
      kind: spec.kind,
      path: spec.path,
      async handler(req, res) {
        try {
          const webReq = localRequest(req, protocol);
          if (spec.path === '/boss-board' && !getHost() && process.env.DSH_SALES_CORE_URL) {
            return writeResponse(res, await harnessProxy(webReq), req.method);
          }
          if (spec.path === bossBoardSalesApiPath && webReq.headers.has('authorization')) {
            const result = !getHost() && process.env.DSH_SALES_CORE_URL
              ? await harnessProxy(webReq, { isHarnessManager: false }) : await service.handleWeb(webReq);
            return writeResponse(res, result, req.method);
          }
          const isStatic = spec.path === '/boss-board' || spec.path === '/boss-board-static';
          const denied = isStatic ? undefined : bossConnection ? bossConnection.requestRejection(req) : 401;
          if (denied && !getHost() && process.env.DSH_SALES_CORE_URL) {
            if ([bossBoardApiPath, bossBoardSalesApiPath].includes(spec.path)) {
              const result = await harnessProxy(webReq, { isHarnessManager: false });
              return writeResponse(res, result, req.method);
            }
            return writeResponse(res, jsonResponse(denied, { error: '请先登录 Harness' }), req.method);
          }
          const result = await (!isStatic && !denied ? managerFetch(webReq) :
            service.handleWeb(webReq, { remoteAddress: req.socket?.remoteAddress }));
          await writeResponse(res, result, req.method);
        } catch (error) {
          console.error('[boss-board]', error?.message || error);
          if (!res.headersSent && !res.destroyed) {
            await writeResponse(res, jsonResponse(500, { error: '老板看板暂不可用' }), req.method);
          }
        }
      },
    }));
    return () => {
      disposers.forEach(dispose => dispose());
      if (globalThis[PLUGIN_HANDLE] === service) delete globalThis[PLUGIN_HANDLE];
    };
  });
}
