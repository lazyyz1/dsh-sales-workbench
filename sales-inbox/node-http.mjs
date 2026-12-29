import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { RequestError } from './core/request-error.mjs';
import { sanitizedHeaders, withRequestPeer } from './core/trusted-web.mjs';
import { recordingUploadPath } from './recording-media.mjs';
import { mobileRecordingUploadPath } from './modules/mobile-api/recording-links.mjs';
import { safeMobilePagePath } from './modules/mobile-web/spa-handler.mjs';
import { isDirectCorePath } from './modules/brain/contract.mjs';

export function uploadStream(request) {
  const chunks = request.iterator({ destroyOnReturn: false });
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await chunks.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() { void chunks.return().finally(() => request.resume()).catch(() => {}); },
  });
}

/** HTTPS origins the Harness is published under behind the local reverse proxy (e.g. https://office.example.com). */
export function trustedHarnessOrigins(env = process.env) {
  const origins = [];
  for (const raw of [env.DSH_HARNESS_PUBLIC_ORIGIN, env.HR_WORKBENCH_PUBLIC_ORIGIN,
    env.DSH_OFFICE_PUBLIC_ORIGIN, env.DSH_OFFICE_PUBLIC_HOST && 'https://' + env.DSH_OFFICE_PUBLIC_HOST,
    env.DSH_OFFICE_DOMAIN && 'https://' + env.DSH_OFFICE_DOMAIN]) {
    const url = raw ? URL.parse(raw) : null;
    if (url?.protocol === 'https:' && url.href === url.origin + '/' && !origins.some(item => item.origin === url.origin)) origins.push(url);
  }
  return origins;
}

// 请求体读完时 Node 可以关闭入站流，响应此时可能才刚开始。
export function clientSignal(req, res) {
  const controller = new AbortController();
  function uploadFailed() {
    if (!req.complete) controller.abort();
  }
  function cleanup() {
    req.off('aborted', uploadFailed);
    req.off('error', uploadFailed);
    res.off('close', closed);
    res.off('finish', cleanup);
  }
  function closed() {
    if (!res.writableFinished) controller.abort();
    cleanup();
  }
  req.on('aborted', uploadFailed);
  req.on('error', uploadFailed);
  res.once('close', closed);
  res.once('finish', cleanup);
  if (res.destroyed || req.destroyed && !req.complete) closed();
  return controller.signal;
}

export const feishuMobileFlow = /^\/sales\/m-api\/auth\/feishu\/(?:start|callback)$/;

export function localRequest(request, protocol = 'http:', trustedOrigins = [], response) {
  const { headers, socket, method } = request;
  const host = headers.host;
  const site = headers['sec-fetch-site'];
  const local = ['127.0.0.1:' + socket.localPort, 'localhost:' + socket.localPort].includes(host);
  const proxyOrigin = local && method === 'GET' && feishuMobileFlow.test(request.url?.split('?')[0]) &&
    headers['x-sales-public-origin'];
  const published = trustedOrigins.find(url => local ? proxyOrigin && url.origin === proxyOrigin : url.host === host);
  const origin = published ? published.origin : protocol + '//' + host;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress) || (!local && !published) ||
      (site && !['same-origin', 'none'].includes(site) && method !== 'GET') ||
      (headers.origin && headers.origin !== origin)) {
    throw new RequestError(403, '仅可在本机工作台操作');
  }
  const path = request.url?.split(/[?#]/, 1)[0] || '';
  if (/^\/sales\/m(?:[/\\]|%|$)/.test(path) && !safeMobilePagePath(path)) throw new RequestError(404, '找不到此地址');
  if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
    throw new RequestError(400, '地址格式有误');
  }
  return withRequestPeer(new Request(origin + request.url, {
    method, headers: sanitizedHeaders(headers), signal: response ? clientSignal(request, response) : undefined,
    // Direct Core paths include WAV and ephemeral screenshot uploads. Keep the socket open for a byte-limit rejection.
    ...(!['GET', 'HEAD'].includes(method) ? { body: isDirectCorePath(path) || path === recordingUploadPath || mobileRecordingUploadPath.test(path)
      ? uploadStream(request) : Readable.toWeb(request), duplex: 'half' } : {}),
  }), socket.remoteAddress);
}

export async function writeResponse(response, result, method) {
  const headers = Object.fromEntries(result.headers);
  const cookies = result.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  response.writeHead(result.status, headers);
  if (!result.body || method === 'HEAD') return response.end();
  await pipeline(Readable.fromWeb(result.body), response);
}
