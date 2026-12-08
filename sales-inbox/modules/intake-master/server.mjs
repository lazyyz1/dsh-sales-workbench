import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { RequestError } from '../../core/request-error.mjs';
import { wecomEventPath } from '../../wecom-callback.mjs';
import { validWeComId } from '../shared/contracts.mjs';
import { createIntakeMasterService } from './service.mjs';

const digest = value => createHash('sha256').update(value).digest();
function loopback(address = '') {
  const ip = address.replace(/^::ffff:/, '');
  return ip === '::1' || (isIP(ip) === 4 && ip.startsWith('127.'));
}

function numberParam(query, key, fallback, min, max) {
  const raw = query.get(key);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) throw new RequestError(400, '游标或分页大小无效');
  return n;
}

async function callbackBody(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 1024 * 1024) throw new RequestError(413, '回调内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createIntakeMasterHttpServer({ service, internalToken, internalSecret = process.env.DSH_SALES_INTAKE_INTERNAL_SECRET ?? internalToken,
  hostForwardUrl = process.env.DSH_SALES_HOST_FORWARD_URL, forwardDirectoryEvent, takeoverMode, allowNoForwarder = false,
  host = '127.0.0.1', port = 0 }) {
  if (forwardDirectoryEvent) service.setForwarder(forwardDirectoryEvent);
  else if (hostForwardUrl) {
    if (!internalSecret) throw new Error('hostForwardUrl requires internalSecret');
    service.setForwarder(async ({ eventId, corpId, userid, eventType, occurredAt }) => {
      const response = await fetch(hostForwardUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'x-dsh-intake-secret': internalSecret },
        body: JSON.stringify({ eventId, corpId, userid, eventType, occurredAt }) });
      if (!response.ok) throw new Error('宿主转发 HTTP ' + response.status);
      const ack = await response.json();
      if (ack?.ok !== true || ack.eventId !== eventId) throw new Error('宿主未确认离职事件');
      return ack;
    });
  }
  const callbackConfigured = service.store.listCorps({ activeOnly: true }).some(c => c.callback_token_enc && c.aes_key_enc);
  if ((takeoverMode ?? callbackConfigured) && !service.hasForwarder() && !allowNoForwarder) {
    throw new Error('Callback takeover requires a directory forwarder or hostForwardUrl');
  }
  const expected = typeof internalToken === 'string' && internalToken.length ? digest(internalToken) : null;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let response;
      if (url.pathname === '/internal/intake/events' && req.method === 'GET') {
        const token = req.headers['x-intake-token'];
        if (!loopback(req.socket.remoteAddress) || !expected || typeof token !== 'string' ||
          !timingSafeEqual(expected, digest(token))) throw new RequestError(403, '禁止访问');
        const cursor = numberParam(url.searchParams, url.searchParams.has('after_seq') ? 'after_seq' : 'cursor', 0, 0, Number.MAX_SAFE_INTEGER);
        const limit = numberParam(url.searchParams, 'limit', 100, 1, 1000);
        const checkpointSeq = numberParam(url.searchParams, 'checkpoint_seq', cursor, 0, Number.MAX_SAFE_INTEGER);
        response = Response.json(service.store.listEventsAfter(cursor, limit, { checkpointSeq,
          includeProfileUpdates: url.searchParams.get('include_profile_updates') === '1' }));
      } else if (url.pathname === '/health' && req.method === 'GET') {
        response = Response.json(service.health());
      } else if (url.pathname === wecomEventPath || url.pathname.startsWith(wecomEventPath + '/')) {
        if (takeoverMode !== false && !allowNoForwarder && !service.hasForwarder()) {
          throw new RequestError(503, '回调接管缺少宿主转发配置');
        }
        const id = url.pathname === wecomEventPath ? undefined : url.pathname.slice(wecomEventPath.length + 1);
        if (id !== undefined && !validWeComId(id)) throw new RequestError(404, '主体路径无效');
        if (!['GET', 'POST'].includes(req.method)) throw new RequestError(405, '不支持的操作方式');
        response = await service.handleWeComCallback(new Request(url, { method: req.method,
          ...(req.method === 'POST' && { body: await callbackBody(req) }) }), id);
      } else throw new RequestError(404, '找不到此操作');
      res.writeHead(response.status, { 'cache-control': 'no-store', 'content-type': response.headers.get('content-type') });
      res.end(await response.text());
    } catch (error) {
      res.writeHead(error instanceof RequestError ? error.status : 500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: error instanceof RequestError ? error.message : '客资服务处理失败' }));
    }
  });
  server.once('listening', () => service.start());
  server.start = () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
  });
  return server;
}

export function createStandaloneIntakeService({ args = process.argv.slice(2), env = process.env, ...options } = {}) {
  const flag = args.findIndex(arg => arg === '--owned-corps' || arg.startsWith('--owned-corps='));
  const list = flag < 0 ? env.DSH_SALES_INTAKE_OWNED_CORPS :
    args[flag] === '--owned-corps' ? args[flag + 1] : args[flag].slice('--owned-corps='.length);
  if (flag >= 0 && !list) throw new TypeError('Missing --owned-corps value');
  const ids = list?.split(',').map(id => id.trim()).filter(Boolean) ?? [];
  if (!ids.every(validWeComId)) throw new TypeError('Invalid --owned-corps value');
  const service = createIntakeMasterService({ dataDir: env.INTAKE_DATA_DIR, dbFile: env.INTAKE_DB_FILE, ...options });
  for (const id of ids) service.store.setPublisherOwner(id, '*', 'm1', { ifAbsent: true });
  return service;
}

if (import.meta.main) {
  const service = createStandaloneIntakeService();
  const server = createIntakeMasterHttpServer({ service, internalToken: process.env.INTAKE_INTERNAL_TOKEN,
    takeoverMode: process.argv.includes('--takeover') || undefined,
    host: process.env.INTAKE_HOST || '127.0.0.1', port: Number(process.env.DSH_SALES_INTAKE_PORT || process.env.INTAKE_PORT || 8091) });
  const address = await server.start();
  console.log('客资服务已监听', address.address, address.port);
  const shutdown = () => server.close(() => { void service.close(); });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
