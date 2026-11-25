import { timingSafeEqual } from 'node:crypto';
import { readBody, reply } from './core/http.mjs';

export const followupBridgePath = '/internal/sales-followup';
const validCredential = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(value);
const issueText = 'Harness 暂未完成本次整理';
export function createFollowupBridgeServer({ token, worker, heartbeat = () => {} }) {
  if (token !== undefined && !validCredential(token)) throw new Error('客户档案桥凭据须为 32 到 256 位安全字符');
  const expected = token ? Buffer.from('Bearer ' + token) : null;
  return async request => {
    const received = Buffer.from(request.headers.get('authorization') || '');
    if (!expected || request.method !== 'POST' || request.headers.has('origin') || request.headers.has('sec-fetch-site') ||
        received.length !== expected.length || !timingSafeEqual(received, expected)) return reply(403, { error: '客户档案桥未授权' });
    try {
      const body = await readBody(request, 24000);
      if (body.op === 'claim') {
        heartbeat(Boolean(body.ready));
        return reply(200, { task: body.ready === true ? worker.claim() : null });
      }
      const task = body.task;
      if (!task?.id || !task.lease) return reply(403, { error: '缺少受控任务凭据' });
      if (body.op === 'finish') {
        worker.finish(task, issueText, body.trace);
        return reply(200, { ok: true });
      }
      if (!['context', 'save', 'result'].includes(body.op)) return reply(400, { error: '不支持此档案桥操作' });
      return reply(200, await worker.service[body.op](task, body.args, body.trace));
    } catch (failure) {
      return reply(failure.status || 500, { error: failure.status ? failure.message : '档案桥处理失败' });
    }
  };
}

export function createFollowupBridgeRunner({ address, token, harness, fetchImpl = fetch, interval = 5000 }) {
  if (!token) return { start() {}, stop() {} };
  if (!validCredential(token)) throw new Error('客户档案桥凭据格式有误');
  const base = new URL(address);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname) || base.pathname !== '/' ||
      base.username || base.password || base.search || base.hash) throw new Error('客户档案桥只支持本机独立 Core');
  base.hostname = '127.0.0.1';
  let active;
  let timer;
  let pending;
  async function api(body, signal) {
    const response = await fetchImpl(new URL(followupBridgePath, base), { method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000), redirect: 'error' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '档案桥请求失败');
    return result;
  }
  async function tick() {
    if (!active || pending) return pending;
    const signal = active.signal;
    pending = (async () => {
      const status = harness.status();
      const { task } = await api({ op: 'claim', ready: status.ready }, signal);
      if (!task || signal.aborted) return;
      const calls = Object.fromEntries(['context', 'save', 'result'].map(op =>
        [op, (id, args, trace) => api({ op, task: id, args, trace }, signal)]));
      let evidence;
      try { evidence = await harness.run(task, calls, AbortSignal.any([signal, AbortSignal.timeout(105000)])); }
      finally { if (!signal.aborted) await api({ op: 'finish', task, trace: evidence }, signal); }
    })().catch(() => {}).finally(() => { pending = null; });
    return pending;
  }
  return { tick, start() {
    if (active) return;
    active = new AbortController();
    timer = setInterval(() => void tick(), interval);
    timer.unref?.();
    void tick();
  }, async stop() {
    active?.abort();
    active = null;
    clearInterval(timer);
    await pending;
  } };
}
