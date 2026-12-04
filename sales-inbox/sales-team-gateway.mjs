import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { uploadStream } from './node-http.mjs';
import { recordingPath, recordingUploadPath, recordingMediaPath } from './recording-media.mjs';
import { bossBoardPath, bossSalesPath } from './platform/boss-board.mjs';
import { acceptsGzip } from './core/http.mjs';
import { feishuCallbackPath } from './core/feishu-oauth.mjs';
import { publicHttpsOrigin, rateLimit, sanitizedHeaders, wecomReturnCsp, workbenchCsp } from './core/trusted-web.mjs';

const salesPaths = new Map([
  ['/boss-board', ['GET', 'HEAD']],
  ['/boss-board-static/boss-board.js', ['GET', 'HEAD']],
  ['/boss-board-static/web-entry.js', ['GET', 'HEAD']],
  ['/api/boss-board/v1/board', ['GET']],
  ['/api/boss-board/v1/departments', ['GET']],
  [bossBoardPath, ['GET']],
  [bossSalesPath, ['GET']],
  ['/sales/team-api/boss-board', ['GET']],
  ['/sales/team-api/boss-board-sales', ['GET']],
  ['/sales/team-api/behavior-quality', ['GET', 'POST']],
  ['/sales/team-api/boss-radar', ['GET', 'POST']],
  ['/sales/team-api/business-profile', ['GET', 'POST']],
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
  ['/sales/team-api/session-info', ['GET']],
  ['/sales/team-api/knowledge', ['GET']],
  ['/sales/wecom-return', ['GET']],
  ['/sales/team-api/connection-status', ['GET', 'POST']],
  ['/sales/team-api/team-login', ['GET', 'POST']],
  ['/sales/team-api/setup', ['GET', 'POST']],
  ['/sales/team-api/ai-shadow', ['GET', 'POST']],
  ['/sales/team-api/onboarding', ['GET']],
  ['/sales/team-api/first-backfill', ['GET']],
  ['/sales/team-api/first-backfill-team', ['GET', 'POST']],
  ['/sales/team-api/daily', ['GET', 'POST']],
  ['/sales/team-api/chat', ['GET', 'POST']],
  [recordingPath, ['GET', 'POST']],
  [recordingUploadPath, ['POST']],
  [recordingMediaPath, ['GET', 'HEAD']],
  ['/sales/team-api/followup', ['GET', 'POST']],
  ['/sales/team-api/followup-settings', ['GET', 'POST']],
  ['/sales/team-api/followup-location', ['GET', 'POST']],
  ['/sales/team-api/local-wecom', ['POST']],
  ['/sales/team-api/local-wecom-onboarding', ['GET', 'POST']],
  ['/sales/team-api/customer-claims', ['GET', 'POST']],
  ['/sales/team-api/first-response', ['POST']],
  ['/sales/team-api/followup-response', ['POST']],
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
  'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function cloudflarePeers(subnets) {
  if (!Array.isArray(subnets) || !subnets.length) return null;
  const peers = new BlockList();
  for (const entry of subnets) {
    const [address, prefix, extra] = typeof entry === 'string' ? entry.split('/') : [];
    const version = isIP(address || '');
    if (!version || extra !== undefined || !/^[1-9]\d{0,2}$/.test(prefix || '') ||
        Number(prefix) > (version === 4 ? 32 : 128)) return null;
    peers.addSubnet(address, Number(prefix), version === 4 ? 'ipv4' : 'ipv6');
  }
  return peers;
}
export function normalizeClientIp(value) {
  if (typeof value !== 'string' || value.includes('%') || !isIP(value)) return null;
  if (isIP(value) === 4) return value;
  const address = new URL('http://[' + value + ']').hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(address);
  if (!mapped) return address;
  const first = Number.parseInt(mapped[1], 16);
  const last = Number.parseInt(mapped[2], 16);
  return [first >> 8, first & 255, last >> 8, last & 255].join('.');
}

function proxyConfig(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.trustedCidrs) || !raw.trustedCidrs.length ||
      raw.trustedCidrs.length > 64 || typeof raw.authSecret !== 'string' ||
      !/^[A-Za-z0-9_-]{32,256}$/.test(raw.authSecret)) throw new Error('Invalid reverse proxy settings');
  const header = value => typeof value === 'string' && /^[a-z][a-z0-9-]{1,63}$/i.test(value) ? value.toLowerCase() : null;
  const clientIpHeader = header(raw.clientIpHeader);
  const authHeader = header(raw.authHeader);
  if (!clientIpHeader || !authHeader || authHeader === clientIpHeader || !authHeader.startsWith('x-') ||
      /^(?:x-forwarded-|x-lark-|x-sales-pilot$|x-sales-recording-)/.test(authHeader)) {
    throw new Error('Invalid reverse proxy headers');
  }
  const peers = new BlockList();
  for (const entry of raw.trustedCidrs) {
    const [address, prefix, extra] = typeof entry === 'string' ? entry.split('/') : [];
    const ip = normalizeClientIp(address);
    const version = isIP(ip || '');
    if (!version || isIP(address) !== version || extra !== undefined || !/^\d{1,3}$/.test(prefix || '') ||
        Number(prefix) < (version === 4 ? 8 : 32) || Number(prefix) > (version === 4 ? 32 : 128)) {
      throw new Error('Invalid trusted reverse proxy subnet');
    }
    peers.addSubnet(ip, Number(prefix), version === 4 ? 'ipv4' : 'ipv6');
  }
  return { peers, clientIpHeader, authHeader, secret: Buffer.from(raw.authSecret) };
}

function clientIp(req, config) {
  const peer = normalizeClientIp(req.socket.remoteAddress);
  const family = isIP(peer || '') === 4 ? 'ipv4' : 'ipv6';
  if (config.reverseProxy) {
    const { peers, clientIpHeader, authHeader, secret } = config.reverseProxy;
    if (!peer || !peers.check(peer, family)) return null;
    const ip = req.headersDistinct[clientIpHeader];
    const credentials = req.headersDistinct[authHeader];
    if (ip?.length !== 1 || credentials?.length !== 1) return null;
    const value = Buffer.from(credentials[0]);
    if (value.length !== secret.length || !timingSafeEqual(value, secret)) return null;
    return normalizeClientIp(ip[0]);
  }
  const visitor = req.headersDistinct['cf-connecting-ip'];
  if (peer && config.trustCloudflare && config.cloudflarePeers?.check(peer, family) && visitor?.length === 1) {
    return normalizeClientIp(visitor[0]) || peer;
  }
  return peer;
}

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
    const cf = config.trustCloudflare === true ? cloudflarePeers(config.cloudflareCidrs) : null;
    const trustedCf = cf ? { trustCloudflare: true, cloudflarePeers: cf } : {};
    const reverseProxy = config.reverseProxy === undefined ? undefined : proxyConfig(config.reverseProxy);
    if (reverseProxy && config.lan) return null;
    if (!config.lan) return { origin, port: config.port, host: '127.0.0.1', ...trustedCf, reverseProxy };
    const { host, subnet, prefix, certificate, rootCertificate, collectorTls } = config.lan;
    const installerPort = config.lan.installerPort ?? (config.port === 3444 ? 3445 : 3444);
    if (isIP(host) !== 4 || origin.hostname !== host || Number(origin.port || 443) !== config.port ||
        isIP(subnet) !== 4 || !Number.isInteger(prefix) || prefix < 1 || prefix > 32 ||
        typeof certificate !== 'string' || !certificate) return null;
    const peers = new BlockList();
    peers.addSubnet(subnet, prefix, 'ipv4');
    if (!peers.check(host, 'ipv4')) return null;
    const install = Number.isInteger(installerPort) && installerPort >= 1024 && installerPort <= 65535 &&
      ![3083, config.port].includes(installerPort) && (!rootCertificate || typeof rootCertificate === 'string');
    return { origin, port: config.port, host, peers, certificate, ...trustedCf,
      ...(install && { installerPort, rootCertificate, ...(collectorTls?.mode === 'private' && { collectorTls }) }) };
  } catch {
    return null;
  }
}

export function createSalesGateway({ readConfig, listener, wecomCallbackOrigin, upstream = 'http://127.0.0.1:3083',
  fetchImpl = fetch, allowFeishuCallback = false, signedCallback = () => undefined, officeOrigins = [], now = Date.now }) {
  const loginAllowed = rateLimit(now, { limit: 12, capacity: 2048, duration: 60000 });
  const gzipAssets = new Map();
  const options = { requestTimeout: 150000, headersTimeout: 8000, keepAliveTimeout: 5000 };
  const handle = async (req, res) => {
    try {
      const config = readConfig();
      if (!config || !publicHttpsOrigin(config.origin.origin)) return reply(res, 404, '找不到此地址');
      if (!req.url?.startsWith('/') || req.url.length > 4096 || req.url.startsWith('//') || req.url.includes('\\')) {
        return reply(res, 400, '地址格式有误');
      }
      const callbackOrigin = publicHttpsOrigin(wecomCallbackOrigin?.());
      const url = new URL(req.url, config.origin);
      const isWecomReturn = req.method === 'GET' && url.pathname === '/sales/wecom-return';
      if (req.headers.host !== config.origin.host) {
        if (!isWecomReturn || !callbackOrigin || req.headers.host !== new URL(callbackOrigin).host) {
          return reply(res, 404, '找不到此地址');
        }
        url.host = req.headers.host;
      }
      if (isWecomReturn && callbackOrigin && url.origin !== callbackOrigin) return reply(res, 404, '找不到此地址');
      const ip = clientIp(req, config);
      if (config.reverseProxy && !ip) return reply(res, 403, '反向代理身份或客户端地址无效');
      const webhook = signedCallback(url.pathname);
      if (webhook) {
        if (!webhook.methods.includes(req.method)) return reply(res, 405, '操作方式不支持');
        if (req.headers.origin || req.headers['sec-fetch-site']) return reply(res, 403, '只接受平台回调');
        const bodyLimit = webhook.bodyLimit ?? 65536;
        if (Number(req.headers['content-length']) > bodyLimit) return reply(res, 413, '提交内容过长');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > bodyLimit) return reply(res, 413, '提交内容过长');
          chunks.push(chunk);
        }
        const headers = sanitizedHeaders(req.headers);
        if (config.reverseProxy) {
          headers.delete(config.reverseProxy.authHeader);
          headers.delete(config.reverseProxy.clientIpHeader);
        }
        const result = await webhook.fetch(new Request(url, { method: req.method, headers,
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
      const callbackEnabled = typeof allowFeishuCallback === 'function' ? allowFeishuCallback() : allowFeishuCallback;
      if (!(callbackEnabled && url.pathname === feishuCallbackPath && req.method === 'GET') &&
          !salesPaths.get(url.pathname)?.includes(req.method)) return reply(res, 404, '找不到此操作');
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.method === 'POST') return reply(res, 403, '请在销售工作台内操作');
      const origin = req.headers.origin;
      if (req.method === 'POST' && origin !== config.origin.origin ||
          origin && origin !== url.origin && !(isWecomReturn && origin === config.origin.origin)) {
        return reply(res, 403, '请在销售工作台内操作');
      }

      if (url.pathname === '/sales/team-api/feishu-start') {
        if (!loginAllowed(ip)) return reply(res, 429, '登录尝试过多，请稍后重试');
      }

      const requestHeaders = new Headers();
      const staticPath = url.pathname.startsWith('/sales/team-static/') || url.pathname.startsWith('/boss-board-static/');
      if (staticPath) {
        requestHeaders.set('accept-encoding', 'identity');
        if (req.headers['if-none-match']) requestHeaders.set('if-none-match', req.headers['if-none-match']);
      }
      const sessions = (req.headers.cookie || '').split(';').map(value => value.trim())
        .filter(value => /^(sales_workbench|sales_feishu_flow)=[A-Za-z0-9_-]{32}$/.test(value));
      if (url.pathname === '/sales/team-api/collector-device' && req.headers.authorization) {
        requestHeaders.set('authorization', req.headers.authorization);
      }
      if (sessions.length) requestHeaders.set('cookie', sessions.join('; '));
      const upload = url.pathname === recordingUploadPath;
      const media = url.pathname === recordingMediaPath;
      if (media && req.headers.range) requestHeaders.set('range', req.headers.range);
      let body;
      if (upload) {
        for (const name of ['content-type', 'content-length', 'content-encoding', 'x-sales-recording-metadata']) {
          if (req.headers[name]) requestHeaders.set(name, req.headers[name]);
        }
        requestHeaders.set('origin', upstream);
        body = uploadStream(req);
      } else if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, '提交格式有误');
        requestHeaders.set('content-type', 'application/json');
        requestHeaders.set('origin', upstream);
        const limit = url.pathname === recordingPath ? 1024 * 1024 :
          /\/(chat|collector-device|customer-claims|local-wecom(?:-onboarding)?|business-profile)$/.test(url.pathname) ? 65536 : 10000;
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
        method: req.method === 'HEAD' && !media ? 'GET' : req.method, headers: requestHeaders, body,
        ...(upload && { duplex: 'half' }),
        redirect: 'manual', signal: AbortSignal.timeout(upload ? 150000 : 90000),
      }, { peer: ip, publicUrl: url });
      if (upload && !req.complete) req.resume();
      if (isWecomReturn && result.status === 303) {
        const target = URL.parse(result.headers.get('location') || '');
        if (target && [config.origin.origin, ...officeOrigins].includes(target.origin) &&
            !target.username && !target.password && ['/office-api/wecom/finish', '/office-login'].includes(target.pathname)) {
          res.writeHead(303, { ...responseHeaders, location: target.href });
          return res.end();
        }
      }
      if (result.status >= 300 && result.status < 400 && !(staticPath && result.status === 304)) {
        return reply(res, 502, '销售工作台暂不可用');
      }
      const headers = { ...responseHeaders };
      if (url.pathname === '/sales/team') headers['content-security-policy'] = workbenchCsp(callbackOrigin);
      if (url.pathname === '/boss-board') headers['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";
      if (isWecomReturn) headers['content-security-policy'] = wecomReturnCsp(url.origin, config.origin.origin);
      const contentType = result.headers.get('content-type');
      if (contentType) headers['content-type'] = contentType;
      const disposition = result.headers.get('content-disposition');
      if (disposition && (media || url.pathname === '/sales/team-api/collector')) headers['content-disposition'] = disposition;
      const cookies = result.headers.getSetCookie().filter(cookie => /^(sales_workbench|sales_feishu_flow)=/.test(cookie));
      if (cookies.length) headers['set-cookie'] = cookies.map(cookie => /;\s*secure\b/i.test(cookie) ? cookie : cookie + '; Secure');
      if (media) {
        for (const name of ['accept-ranges', 'content-range', 'content-length']) {
          if (result.headers.has(name)) headers[name] = result.headers.get(name);
        }
        res.writeHead(result.status, headers);
        return result.body && req.method !== 'HEAD' ? await pipeline(Readable.fromWeb(result.body), res) : res.end();
      }
      let output = req.method === 'HEAD' || result.status === 304 ? undefined : Buffer.from(await result.arrayBuffer());
      if (staticPath && (result.status === 200 || result.status === 304) && result.headers.has('etag')) {
        for (const name of ['etag', 'cache-control', 'vary']) headers[name] = result.headers.get(name);
        if (result.status === 200 && acceptsGzip(req.headers['accept-encoding'])) {
          headers['content-encoding'] = 'gzip';
          if (output) {
            const cached = gzipAssets.get(url.pathname);
            if (cached?.etag === headers.etag) output = cached.bytes;
            else {
              output = gzipSync(output);
              gzipAssets.set(url.pathname, { etag: headers.etag, bytes: output });
            }
          }
        }
      }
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
