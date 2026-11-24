import { RequestError } from './request-error.mjs';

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
