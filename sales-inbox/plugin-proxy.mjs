import { salesCoachScreenshotPath } from './modules/sidebar/coach-upload.mjs';
import { MOBILE_API_PREFIX, MOBILE_BEARER_PATTERN } from './modules/shared/contracts.mjs';
import { bossSalesPath } from './platform/boss-board.mjs';
import { gzipSync } from 'node:zlib';
import { feishuMobileFlow } from './node-http.mjs';
import { acceptsGzip, reply } from './core/http.mjs';
import { disabledCollectorPaths, disabledCollectorReply } from './core/disabled-collector.mjs';
import { mobileRecordingPath, mobileRecordingUploadPath, mobileScreenshotPath } from './modules/mobile-api/recording-links.mjs';
import { recordingUploadPath, recordingMediaPath } from './recording-media.mjs';

export function createWorkbenchProxy(address, token, fetchImpl = fetch,
  { responseTimeout = 95000, uploadTimeout = 600000, cancelReads = false } = {}) {
  const base = new URL(address);
  const port = Number(base.port);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname) ||
      port < 1024 || port === 3083 || base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
    throw new Error('DSH_SALES_CORE_URL 必须指向独立服务的本机 HTTP 端口');
  }
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) throw new Error('请配置与独立服务一致的 DSH_SALES_CORE_PROXY_TOKEN');
  base.hostname = '127.0.0.1';
  const gzipCache = new Map();

  return async (spec, request, manager = false) => {
    const incoming = new URL(request?.url || spec.path, base);
    if (disabledCollectorPaths.team.includes(incoming.pathname)) return disabledCollectorReply(request);
    if (incoming.pathname === disabledCollectorPaths.host) {
      if (spec.access !== 'host' || !manager) return reply(401, { error: '请从本机 Harness 打开销售工作台' });
      return disabledCollectorReply(request, spec.bodyLimit);
    }
    const target = new URL(base);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const headers = new Headers();
    const staticPath = incoming.pathname.startsWith('/sales/team-static/') ||
      incoming.pathname.startsWith('/sales/m/assets/') ||
      /^\/api\/sales\/workspace\.(js|css)$/.test(incoming.pathname);
    if (staticPath) {
      headers.set('accept-encoding', 'identity');
      const match = request?.headers.get('if-none-match');
      if (match) headers.set('if-none-match', match);
    }
    for (const name of ['cookie', 'content-type', 'sec-fetch-site', 'sec-fetch-dest', 'accept']) {
      const value = request?.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (incoming.pathname === salesCoachScreenshotPath && request?.headers.has('x-sales-employee-id'))
      headers.set('x-sales-employee-id', request.headers.get('x-sales-employee-id'));
    const salesBoard = incoming.pathname === bossSalesPath;
    const authorization = request?.headers.get('authorization');
    if (!manager && authorization != null && (salesBoard || incoming.pathname.startsWith(MOBILE_API_PREFIX + '/'))) {
      if (MOBILE_BEARER_PATTERN.test(authorization)) {
        headers.set('authorization', authorization);
        if (salesBoard) headers.delete('cookie');
      } else if (salesBoard) {
        return reply(401, { code: 'INVALID_BEARER', error: '移动端登录凭证无效' });
      }
    }
    const upload = incoming.pathname === recordingUploadPath || mobileRecordingUploadPath.test(incoming.pathname);
    const screenshot = /^\/sales\/m-api\/customers\/[^/]+\/screenshots$/.test(incoming.pathname);
    if (upload) for (const name of ['content-encoding', 'x-sales-recording-metadata']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    const media = incoming.pathname === recordingMediaPath || mobileRecordingPath.test(incoming.pathname) || mobileScreenshotPath.test(incoming.pathname);
    if (media && request.headers.has('range')) headers.set('range', request.headers.get('range'));
    const publicFlow = request?.method === 'GET' && incoming.protocol === 'https:' && feishuMobileFlow.test(incoming.pathname);
    if (publicFlow) headers.set('x-sales-public-origin', incoming.origin);
    const origin = request?.headers.get('origin');
    if (origin) {
      if (origin !== incoming.origin) return reply(403, { error: '请在当前工作台内操作' });
      headers.set('origin', publicFlow ? incoming.origin : base.origin);
    }
    const mobile = incoming.pathname.startsWith('/sales/m-api/');
    if (manager) headers.set('authorization', 'Bearer ' + token);
    if (spec.access === 'worker' && request.headers.has('x-sales-pilot')) {
      headers.set('x-sales-pilot', request.headers.get('x-sales-pilot'));
    }
    // The deadline covers sending the request and waiting for response headers only. Large downloads
    // stream for minutes on slow links and must not be cut mid-body.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('上游响应超时', 'TimeoutError')),
      upload ? uploadTimeout : screenshot ? Math.min(uploadTimeout, 145000) : responseTimeout);
    try {
      const method = request?.method || spec.methods[0];
      const followClient = mobile || (cancelReads && (method === 'GET' || method === 'HEAD'));
      let result;
      try {
        result = await fetchImpl(target, {
          method, headers, redirect: 'manual',
          ...(request?.body ? { body: request.body, duplex: 'half' } : {}),
          signal: followClient && request ? AbortSignal.any([controller.signal, request.signal]) : controller.signal,
        });
      } finally { clearTimeout(timer); }
      if (!staticPath || result.status !== 200 || !acceptsGzip(request?.headers.get('accept-encoding') || '')) return result;
      const responseHeaders = new Headers(result.headers);
      responseHeaders.delete('content-length');
      responseHeaders.set('content-encoding', 'gzip');
      if (method === 'HEAD') return new Response(null, { headers: responseHeaders });
      const etag = responseHeaders.get('etag');
      const key = etag && incoming.pathname + '|' + etag;
      let bytes = gzipCache.get(key);
      if (bytes) {
        await result.body?.cancel();
      } else {
        bytes = gzipSync(Buffer.from(await result.arrayBuffer()));
        if (key) {
          gzipCache.set(key, bytes);
          if (gzipCache.size > 24) gzipCache.delete(gzipCache.keys().next().value);
        }
      }
      return new Response(bytes, { headers: responseHeaders });
    } catch {
      return reply(503, { error: '无法连接独立销售工作台服务，请检查服务是否正在运行' });
    }
  };
}
