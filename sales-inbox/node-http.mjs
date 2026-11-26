import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { RequestError } from './core/request-error.mjs';
import { sanitizedHeaders, withRequestPeer } from './core/trusted-web.mjs';
import { recordingUploadPath } from './recording-media.mjs';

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

export function localRequest(request, protocol = 'http:') {
  const { headers, socket, method } = request;
  const host = headers.host;
  const site = headers['sec-fetch-site'];
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress) ||
      !['127.0.0.1:' + socket.localPort, 'localhost:' + socket.localPort].includes(host) ||
      (site && !['same-origin', 'none'].includes(site) && method !== 'GET') ||
      (headers.origin && headers.origin !== protocol + '//' + host)) {
    throw new RequestError(403, '仅可在本机工作台操作');
  }
  if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
    throw new RequestError(400, '地址格式有误');
  }
  return withRequestPeer(new Request(protocol + '//' + host + request.url, {
    method, headers: sanitizedHeaders(headers),
    ...(!['GET', 'HEAD'].includes(method) ? { body: request.url.split('?')[0] === recordingUploadPath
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
