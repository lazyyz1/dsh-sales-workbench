import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { feishuCallbackPath } from './core/feishu-oauth.mjs';

const salesPaths = new Map([
  ['/sales/team', ['GET', 'HEAD']],
  ['/sales/team-static/sales-team.js', ['GET', 'HEAD']],
  ['/sales/team-static/workbench.js', ['GET', 'HEAD']],
  ['/sales/team-static/sales-team-renderer.js', ['GET', 'HEAD']],
  ['/sales/team-static/workspace.js', ['GET', 'HEAD']],
  ['/sales/team-static/workspace.css', ['GET', 'HEAD']],
  ['/sales/team-api/feishu-start', ['POST']],
  ['/sales/team-api/feishu-poll', ['POST']],
  ['/sales/team-api/wecom-status', ['GET']],
  ['/sales/team-api/wecom-connection', ['GET']],
  ['/sales/team-api/wecom-start', ['POST']],
  ['/sales/team-api/wecom-confirm', ['POST']],
  ['/sales/team-api/wecom-members', ['GET']],
  ['/sales/team-api/wecom-select', ['POST']],
  ['/sales/team-api/logout', ['POST']],
  ['/sales/team-api/view-mode', ['POST']],
  ['/sales/team-api/customers', ['GET']],
  ['/sales/team-api/setup', ['GET', 'POST']],
  ['/sales/team-api/sandbox-log', ['GET']],
  ['/sales/team-api/ai-shadow', ['GET', 'POST']],
  ['/sales/team-api/onboarding', ['GET']],
  ['/sales/team-api/daily', ['GET', 'POST']],
  ['/sales/team-api/chat', ['GET', 'POST']],
  ['/sales/team-api/followup', ['GET', 'POST']],
  ['/sales/team-api/followup-settings', ['GET', 'POST']],
  ['/sales/team-api/local-wecom', ['POST']],
  ['/sales/team-api/local-wecom-onboarding', ['GET', 'POST']],
  ['/sales/team-api/customer-claims', ['GET', 'POST']],
  ['/sales/team-api/first-response', ['POST']],
  ['/sales/team-api/notification-status', ['GET']],
  ['/sales/team-api/notify-settings', ['GET', 'POST']],
  ['/sales/team-api/collection-status', ['POST']],
  ['/sales/team-api/collector', ['GET', 'POST']],
  ['/sales/team-api/collector-device', ['GET', 'POST']],
  ['/sales/team-api/people', ['GET', 'POST']],
]);
const responseHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src https://open.work.weixin.qq.com https://login.work.weixin.qq.com; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
};
const reply = (response, status, error) => {
  response.writeHead(status, { ...responseHeaders, 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ error }));
};

export function readSalesGateway(file) {
  try {
    const config = typeof file === 'string' ? JSON.parse(readFileSync(file, 'utf8')) : file;
    const origin = new URL(config.origin);
    if (origin.protocol !== 'https:' || origin.origin !== config.origin || origin.username || origin.password ||
        !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 || config.port === 3083) return null;
    if (!config.lan) return { origin, port: config.port, host: '127.0.0.1' };
    const { host, subnet, prefix, certificate, rootCertificate } = config.lan;
    const installerPort = config.lan.installerPort ?? (config.port === 3444 ? 3445 : 3444);
    if (isIP(host) !== 4 || origin.hostname !== host || Number(origin.port || 443) !== config.port ||
        isIP(subnet) !== 4 || !Number.isInteger(prefix) || prefix < 1 || prefix > 32 ||
        typeof certificate !== 'string' || !certificate) return null;
    const peers = new BlockList();
    peers.addSubnet(subnet, prefix, 'ipv4');
    if (!peers.check(host, 'ipv4')) return null;
    const install = Number.isInteger(installerPort) && installerPort >= 1024 && installerPort <= 65535 &&
      ![3083, config.port].includes(installerPort) && (!rootCertificate || typeof rootCertificate === 'string');
    return { origin, port: config.port, host, peers, certificate,
      ...(install && { installerPort, rootCertificate }) };
  } catch {
    return null;
  }
}

export function createSalesGateway({ readConfig, listener, wecomCallbackOrigin, upstream = 'http://127.0.0.1:3083',
  fetchImpl = fetch, allowFeishuCallback = false, signedCallback = () => undefined }) {
  const loginAttempts = new Map();
  const options = { requestTimeout: 20000, headersTimeout: 8000, keepAliveTimeout: 5000 };
  const handle = async (req, res) => {
    try {
      const config = readConfig();
      if (!config || req.headers.host !== config.origin.host) return reply(res, 404, '找不到此地址');
      if (!req.url?.startsWith('/') || req.url.length > 4096 || req.url.startsWith('//') || req.url.includes('\\')) {
        return reply(res, 400, '地址格式有误');
      }
      const url = new URL(req.url, config.origin);
      const webhook = signedCallback(url.pathname);
      if (webhook) {
        if (!webhook.methods.includes(req.method)) return reply(res, 405, '操作方式不支持');
        if (req.headers.origin || req.headers['sec-fetch-site']) return reply(res, 403, '只接受平台回调');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 65536) return reply(res, 413, '提交内容过长');
          chunks.push(chunk);
        }
        const result = await webhook.fetch(new Request(url, { method: req.method, headers: req.headers,
          ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) }));
        res.writeHead(result.status, { ...responseHeaders, 'content-type': result.headers.get('content-type') || 'text/plain' });
        return res.end(Buffer.from(await result.arrayBuffer()));
      }
      if (config.peers && !config.peers.check(req.socket.remoteAddress || '', 'ipv4')) {
        return reply(res, 403, '此地址仅供办公内网访问');
      }
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(302, { ...responseHeaders, location: '/sales/team' });
        return res.end();
      }
      if (!(allowFeishuCallback && url.pathname === feishuCallbackPath && req.method === 'GET') &&
          !salesPaths.get(url.pathname)?.includes(req.method)) return reply(res, 404, '找不到此操作');
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.method === 'POST') return reply(res, 403, '请在销售工作台内操作');
      if (req.method === 'POST' && req.headers.origin !== config.origin.origin) return reply(res, 403, '请在销售工作台内操作');
      if (req.headers.origin && req.headers.origin !== config.origin.origin) return reply(res, 403, '请在销售工作台内操作');

      if (url.pathname === '/sales/team-api/feishu-start') {
        const now = Date.now();
        const visitor = !config.peers && req.headers['cf-connecting-ip'];
        const ip = typeof visitor === 'string' && isIP(visitor) ? visitor : req.socket.remoteAddress;
        for (const [key, window] of loginAttempts) if (window.until <= now) loginAttempts.delete(key);
        const window = loginAttempts.get(ip) || { count: 0, until: now + 60000 };
        if (window.count >= 12 || (!loginAttempts.has(ip) && loginAttempts.size >= 2048)) return reply(res, 429, '登录尝试过多，请稍后重试');
        loginAttempts.set(ip, { ...window, count: window.count + 1 });
      }

      const requestHeaders = new Headers();
      const sessions = (req.headers.cookie || '').split(';').map(value => value.trim())
        .filter(value => /^(sales_workbench|sales_feishu_flow)=[A-Za-z0-9_-]{32}$/.test(value));
      if (url.pathname === '/sales/team-api/collector-device' && req.headers.authorization) {
        requestHeaders.set('authorization', req.headers.authorization);
      }
      if (sessions.length) requestHeaders.set('cookie', sessions.join('; '));
      let body;
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, '提交格式有误');
        requestHeaders.set('content-type', 'application/json');
        requestHeaders.set('origin', upstream);
        const limit = /\/(chat|collector-device|customer-claims|local-wecom(?:-onboarding)?)$/.test(url.pathname) ? 65536 : 10000;
        if (Number(req.headers['content-length']) > limit) return reply(res, 413, '提交内容过长');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > limit) return reply(res, 413, '提交内容过长');
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }

      const path = url.pathname + url.search;
      const result = await fetchImpl(upstream + path, {
        method: req.method === 'HEAD' ? 'GET' : req.method, headers: requestHeaders, body,
        redirect: 'manual', signal: AbortSignal.timeout(90000),
      });
      if (result.status >= 300 && result.status < 400) return reply(res, 502, '销售工作台暂不可用');
      const headers = { ...responseHeaders };
      const origin = url.pathname === '/sales/team' && wecomCallbackOrigin?.();
      if (origin) {
        headers['content-security-policy'] = headers['content-security-policy'].replace(
          'https://login.work.weixin.qq.com;', 'https://login.work.weixin.qq.com ' + origin + ';');
      }
      const contentType = result.headers.get('content-type');
      if (contentType) headers['content-type'] = contentType;
      const disposition = result.headers.get('content-disposition');
      if (disposition && url.pathname === '/sales/team-api/collector') headers['content-disposition'] = disposition;
      const cookies = result.headers.getSetCookie().filter(cookie => /^(sales_workbench|sales_feishu_flow)=/.test(cookie));
      if (cookies.length) headers['set-cookie'] = cookies.map(cookie => /;\s*secure\b/i.test(cookie) ? cookie : cookie + '; Secure');
      const output = req.method === 'HEAD' ? undefined : Buffer.from(await result.arrayBuffer());
      res.writeHead(result.status, headers);
      res.end(output);
    } catch {
      if (!res.headersSent && !res.destroyed) reply(res, 502, '销售工作台暂不可用');
    }
  };
  if (!listener?.certificate) return createServer(options, handle);
  const { pfx, passphrase } = JSON.parse(readFileSync(listener.certificate, 'utf8'));
  return createHttpsServer({ ...options, pfx: Buffer.from(pfx, 'base64'), passphrase, minVersion: 'TLSv1.2' }, handle);
}
