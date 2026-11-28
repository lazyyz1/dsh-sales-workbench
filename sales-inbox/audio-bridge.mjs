import { timingSafeEqual } from 'node:crypto';
import { readBody, reply } from './core/http.mjs';
import { requestPeer } from './core/trusted-web.mjs';

export const audioBridgePath = '/internal/sales-asr';
const validToken = token => /^[A-Za-z0-9_-]{32,256}$/.test(token || '');
const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

export function createAudioBridgeServer({ token, recordings, fallback }) {
  if (token !== undefined && !validToken(token)) throw new Error('录音任务桥密钥格式有误');
  const expected = token && Buffer.from('Bearer ' + token);
  return async request => {
    const supplied = Buffer.from(request.headers.get('authorization') || '');
    if (!expected || !loopback.includes(requestPeer(request)) || request.method !== 'POST' ||
        request.headers.has('origin') || request.headers.has('sec-fetch-site') ||
        supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return reply(403, { error: '录音任务桥未授权' });
    }
    try {
      const body = await readBody(request, 1024 * 1024);
      switch (body?.op) {
        case 'claim': return reply(200, { task: recordings.claim() });
        case 'media': return recordings.media(body.task, request);
        case 'finish':
          if (fallback && ['TOOL_UNAVAILABLE', 'TRANSCRIPTION_FAILED', 'TIMEOUT'].includes(body.issue)) {
            await fallback(body.task, body.issue, request.signal);
          } else await recordings.finishTranscription(body.task, body.result, body.issue, request.signal);
          return reply(200, { ok: true });
        default: return reply(400, { error: '不支持的任务操作' });
      }
    } catch (error) {
      return reply(error.status || 500, { error: error.status ? error.message : '录音任务桥处理失败' });
    }
  };
}

export function createAudioBridgeRunner({ address, token, transcribe, fetchImpl = fetch, interval = 3000 }) {
  if (!validToken(token)) throw new Error('录音任务桥密钥格式有误');
  const base = new URL(address);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname) ||
      base.pathname !== '/' || base.username || base.password || base.search || base.hash) {
    throw new Error('录音任务桥仅支持本机独立 Core');
  }
  base.hostname = '127.0.0.1';
  let active, timer, pending;
  async function api(body, signal) {
    const response = await fetchImpl(new URL(audioBridgePath, base), { method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('录音任务桥请求失败');
    }
    return response;
  }
  function tick() {
    if (active?.signal.aborted || pending) return pending;
    const signal = AbortSignal.any([AbortSignal.timeout(120000), ...(active ? [active.signal] : [])]);
    const control = active?.signal;
    pending = (async () => {
      const { task } = await (await api({ op: 'claim' }, signal)).json();
      if (!task) return;
      let result, issue;
      try { result = await transcribe(() => api({ op: 'media', task }, signal), signal); }
      catch (error) { issue = signal.aborted ? 'TIMEOUT' : error.code || 'TRANSCRIPTION_FAILED'; }
      if (!control?.aborted) {
        const receipt = await api({ op: 'finish', task, result, issue }, AbortSignal.any([
          AbortSignal.timeout(90000), ...(control ? [control] : []),
        ]));
        await receipt.json();
      }
    })().catch(() => {}).finally(() => { pending = null; });
    return pending;
  }
  return { tick, start() {
    if (active && !active.signal.aborted) return;
    active = new AbortController();
    timer = setInterval(() => void tick(), interval);
    timer.unref?.();
    void tick();
  }, async stop() {
    active?.abort();
    clearInterval(timer);
    await pending;
  } };
}
