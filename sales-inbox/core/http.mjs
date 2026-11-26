import { RequestError } from './request-error.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

export function acceptsGzip(value = '') {
  const encodings = new Map(value.split(',').map(entry => {
    const [coding, ...params] = entry.trim().toLowerCase().split(';');
    const quality = params.find(param => param.trim().startsWith('q='));
    return [coding.trim(), quality ? Number(quality.trim().slice(2)) : 1];
  }));
  const q = encodings.get('gzip') ?? encodings.get('*') ?? 0;
  return q > 0 && q <= 1;
}

export function staticAsset(file, type) {
  let body;
  let compressed;
  let etag;
  let revision;
  return request => {
    const info = statSync(file, { bigint: true });
    const next = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
    if (revision !== next) {
      body = readFileSync(file);
      etag = 'W/"' + createHash('sha256').update(body).digest('hex') + '"';
      revision = next;
      compressed = undefined;
    }
    const headers = { 'Content-Type': type, 'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept-Encoding', ETag: etag };
    const matches = request?.headers.get('if-none-match')?.split(',').some(value =>
      ['*', etag.slice(2)].includes(value.trim().replace(/^W\//, '')));
    if (matches) return new Response(null, { status: 304, headers });
    const gzip = acceptsGzip(request?.headers.get('accept-encoding') || '');
    if (gzip) headers['Content-Encoding'] = 'gzip';
    const bytes = gzip ? compressed ??= gzipSync(body) : body;
    return new Response(request?.method === 'HEAD' ? null : bytes, { headers });
  };
}

export async function readBody(request, limit = 8192) {
  let raw = '';
  if (request.body) {
    for await (const chunk of request.body.pipeThrough(new TextDecoderStream())) {
      raw += chunk;
      if (raw.length > limit) throw new RequestError(413, '提交内容太长');
    }
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new RequestError(400, '提交内容格式有误');
  }
}

export function reply(status, body, contentType = 'application/json; charset=utf-8') {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "frame-ancestors 'self'",
    },
  });
}
