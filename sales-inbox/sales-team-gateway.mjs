import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { gzipSync } from 'node:zlib';
import { Readable, Transform } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { clientSignal, uploadStream } from './node-http.mjs';
import { BOSS_BRAIN_AUTH_HEADER, BOSS_BRAIN_BODY_LIMIT, BOSS_VOICE_BODY_LIMIT, BRAIN_CONTEXT_HEADER, bossMethods,
  isBossBusinessApiPath, isBossVoicePath, isSalesDirectivesPath, isDirectCorePath, isJson, isWav } from './modules/brain/contract.mjs';
import { employeeCookie } from './modules/brain/auth.mjs';
import { coachUpload, salesCoachScreenshotPath } from './modules/sidebar/coach-upload.mjs';
import { recordingPath, recordingUploadPath, recordingMediaPath, maxRecordingBytes } from './recording-media.mjs';
import { asrSourcePath } from './doubao-asr.mjs';
import { mobileRecordingUploadPath, mobileScreenshotPath } from './modules/mobile-api/recording-links.mjs';
import { bossBoardPath, bossSalesPath } from './platform/boss-board.mjs';
import { acceptsGzip } from './core/http.mjs';
import { disabledCollectorPaths, exceedsCollectorLimit } from './core/disabled-collector.mjs';
import { disabledCollector } from './collector/protocol.mjs';
import { feishuCallbackPath } from './core/feishu-oauth.mjs';
import { publicHttpsOrigin, rateLimit, sanitizedHeaders, wecomReturnCsp, workbenchCsp } from './core/trusted-web.mjs';
import { wecomAccountPath, wecomAccountsRouteSpec } from './modules/mobile-api/wecom-accounts-routes.mjs';
import { isReadToolsPath, READ_TOOL_BODY_LIMIT, READ_TOOLS_PATH } from './modules/read-tools/registry.mjs';
import { API_CONTRACTS, DEFAULT_LIMITS, MOBILE_API_PREFIX, MOBILE_BASE_PATH, MOBILE_BEARER_PATTERN, OVERNIGHT_CARD_PATH,
  PRIVATE_REVIEW_PATTERN, TEAM_COHORT_HISTORY_PATH } from './modules/shared/contracts.mjs';

const mobilePage = path => path === MOBILE_BASE_PATH || path.startsWith(MOBILE_BASE_PATH + '/');
const mobileApi = API_CONTRACTS.flatMap(group => group.routes)
  .filter(route => route.path.startsWith(MOBILE_API_PREFIX + '/'))
  .map(({ method, path }) => ({
    method, path, matcher: new RegExp('^' + (isReadToolsPath(path) ? RegExp.escape(path) :
      path.replace(':id', String.raw`(?=[A-Za-z0-9_.-]{1,128}(?:/|$))[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*`)) + '$'),
  }));
const accountsPath = wecomAccountsRouteSpec.path;
// POST /boss/radar 已在 API_CONTRACTS 冻结，手机读入口共用 Bearer 转发。
mobileApi.push({ method: 'GET', path: MOBILE_API_PREFIX + '/boss/board', matcher: /^\/sales\/m-api\/boss\/board$/ });
mobileApi.push({ method: 'GET', path: accountsPath, matcher: new RegExp('^' + accountsPath + '$') },
  ...['POST', 'PATCH'].map(method => ({ method, path: accountsPath, matcher: wecomAccountPath })));
const coachPaths = new Set([MOBILE_API_PREFIX + '/sidebar/coach', MOBILE_API_PREFIX + '/coach/general', MOBILE_API_PREFIX + '/coach/chat']);
const screenshotRoute = MOBILE_API_PREFIX + '/customers/:id/screenshots';
const oauthRoute = /^\/sales\/m-api\/auth\/(wecom|feishu)\/(?:start|callback)$/;
const oauthOrigins = {
  wecom: ['https://open.weixin.qq.com', 'https://login.work.weixin.qq.com'],
  feishu: ['https://open.feishu.cn', 'https://accounts.feishu.cn'],
};
const mobileCsp = "default-src 'self'; script-src 'self' https://wwcdn.weixin.qq.com https://res.wx.qq.com; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; " +
  "base-uri 'none'; object-src 'none'; frame-ancestors 'none'";

function oauthLocation(location, provider, origin) {
  if (!location || /[\\\s\x00-\x1f\x7f]/.test(location) || location.startsWith('//') ||
      !(location.startsWith('/') || /^https:\/\//i.test(location))) return null;
  const target = URL.parse(location, origin);
  if (!target || target.protocol !== 'https:' || target.username || target.password) return null;
  if (target.origin === origin && mobilePage(target.pathname)) return target.href;
  return oauthOrigins[provider].includes(target.origin) ? target.href : null;
}

export async function forwardLimitedUpload(req, controller, signal, forward, maxBytes) {
  let received = 0;
  const limitError = new Error('Upload request too large');
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        controller.abort(limitError);
        callback(limitError);
      } else callback(null, chunk);
    },
  });
  const stop = () => limiter.destroy(signal.reason);
  const onError = error => limiter.destroy(error);
  const completed = finished(limiter, { readable: false, cleanup: true });
  signal.addEventListener('abort', stop, { once: true });
  req.on('error', onError);
  req.pipe(limiter);
  try {
    // Even an upstream that responds early cannot bypass the received-byte limit.
    const [result] = await Promise.all([Promise.resolve().then(() => forward(limiter)).then(response => {
      limiter.resume();
      return response;
    }), completed]);
    return result;
  } catch (error) {
    if (controller.signal.reason === limitError) return null;
    throw error;
  } finally {
    req.unpipe(limiter);
    signal.removeEventListener('abort', stop);
    req.off('error', onError);
    limiter.destroy();
    if (!req.complete) req.resume();
  }
}

const salesPaths = new Map([
  ...disabledCollectorPaths.team.map(path => [path, ['GET', 'POST']]),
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
  ['/sales/team-static/recording-worker.js', ['GET', 'HEAD']],
  ['/sales/team-static/mediabunny-1.66.8.js', ['GET', 'HEAD']],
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
  ['/sales/team-api/pc-mobile-session', ['POST']],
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
  ['/sales/team-api/daily', ['GET', 'POST']],
  ['/sales/team-api/chat', ['GET', 'POST']],
  [recordingPath, ['GET', 'POST']],
  [recordingUploadPath, ['POST']],
  [recordingMediaPath, ['GET', 'HEAD']],
  ['/sales/team-api/followup', ['GET', 'POST']],
  ['/sales/team-api/followup-settings', ['GET', 'POST']],
  ['/sales/team-api/followup-location', ['GET', 'POST']],
  ['/sales/team-api/notification-status', ['GET']],
  ['/sales/team-api/notify-settings', ['GET', 'POST']],
  ['/sales/team-api/people', ['GET', 'POST']],
]);

// The office desktop may reuse published sales routes, never the manager,
// callback, mobile login, ingestion or board transports.
export function desktopSalesRoute(path, method) {
  if (path === '/sales/team' || path.startsWith('/sales/team-static/') || path.startsWith('/sales/team-api/')) {
    if (!salesPaths.get(path)?.includes(method) || disabledCollectorPaths.team.includes(path) ||
        /^\/sales\/team-api\/(?:feishu-|boss-|logout$)/.test(path)) return null;
    return { mobile:false, upload:path === recordingUploadPath };
  }
  if (!path.startsWith('/sales/m-api/') || /^\/sales\/m-api\/(?:auth|boss|wecom)\//.test(path)) return null;
  const match = mobileApi.find(row => row.method === method && row.matcher.test(path));
  // These existing desktop operations are implemented by the customer prefix handler.
  const plan = /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/followups\/(availability|recognize|profile)$/.exec(path);
  if (!match && !(method === 'GET' && path === '/sales/m-api/tags/suggestions') &&
      !(plan && method === (plan[1] === 'availability' ? 'GET' : 'POST'))) return null;
  return { mobile:true, upload:mobileRecordingUploadPath.test(path), screenshot:match?.path === screenshotRoute };
}

const responseHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

// A client can still be sending its last chunks when Core rejects an upload.
// Drain before closing or reusing the connection, otherwise Windows may surface
// ECONNRESET instead of the HTTP error. Never buffer or retry the upload.
export async function discardRecordingTail(req, res) {
  if (req.complete || req.destroyed) return;
  if (Number(req.headers['content-length']) > maxRecordingBytes) {
    res.shouldKeepAlive = false;
    return;
  }
  // uploadStream's async iterator can leave a readable listener installed,
  // so resume() alone cannot switch the request back to flowing mode.
  const limit = new AbortController();
  const signal = AbortSignal.any([limit.signal, AbortSignal.timeout(1000)]);
  let remaining = maxRecordingBytes;
  const drain = () => {
    let chunk;
    while (!signal.aborted && (chunk = req.read()) !== null) {
      remaining -= chunk.length;
      if (remaining < 0) limit.abort();
    }
  };
  req.on('readable', drain);
  try {
    drain();
    await finished(req, { cleanup: true, signal });
  } catch {
    // A stopped client cannot delay the original rejection indefinitely.
    res.shouldKeepAlive = false;
  } finally {
    req.off('readable', drain);
  }
}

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

// Only for rejection and response headers. Forwarding requires an exact registry entry.
export const inReadToolsNamespace = path => path === READ_TOOLS_PATH || path?.startsWith(READ_TOOLS_PATH + '/');

// Both desktop gateways must reject GET bodies before constructing a Fetch request.
export function readToolRequestError(req, url) {
  const directory = url.pathname === READ_TOOLS_PATH;
  if (req.method !== (directory ? 'GET' : 'POST'))
    return [405, 'METHOD_NOT_ALLOWED', '操作方式不支持'];
  const length = Number(req.headers['content-length']);
  if (url.search) return [400, 'INVALID_ARGUMENT', '此查询不接收网址参数'];
  if (directory && (length > 0 || req.headers['transfer-encoding']))
    return [400, 'INVALID_ARGUMENT', '此查询不接收请求体'];
  if (length > READ_TOOL_BODY_LIMIT) return [413, 'BODY_TOO_LARGE', '提交内容过长'];
  if (!directory && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    return [400, 'INVALID_ARGUMENT', '请提交 JSON 对象'];
  return null;
}

export async function readGatewayBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) return null;
  const chunks = [];
  let size = 0;
  // Keep the socket alive long enough to return a 413 for chunked requests.
  for await (const chunk of req.iterator({ destroyOnReturn:false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function gatewayHeaders(response) {
  const path = response.req?.url?.split('?', 1)[0];
  return path === TEAM_COHORT_HISTORY_PATH || inReadToolsNamespace(path) || isDirectCorePath(path)
    ? { ...responseHeaders, 'cache-control':'private, no-store' } : { ...responseHeaders };
}

const reply = (response, status, error, code) => {
  response.writeHead(status, { ...gatewayHeaders(response), 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ error, ...(code && { code }) }));
};

// Shared public boundary. Only the office gateway supplies a service credential.
// The team listener dispatches in process, after its own host and peer checks.
export async function forwardBossBusiness(req, res, { origin, upstream, token, fetchImpl, peer }) {
  const unavailable = () => reply(res, 503, '暂时无法连接工作台', 'UPSTREAM_UNAVAILABLE');
  if (!upstream) return unavailable();
  const { method, headers } = req;
  const writing = ['POST', 'PATCH', 'DELETE'].includes(method);
  if (!writing && method !== 'GET') return reply(res, 405, '操作方式不支持', 'METHOD_NOT_ALLOWED');
  if ((writing || headers.origin !== undefined) && (!publicHttpsOrigin(origin) ||
      req.headersDistinct.origin?.length !== 1 || headers.origin !== origin ||
      headers['sec-fetch-site']?.split(',').some(site => site.trim().toLowerCase() === 'cross-site')))
    return reply(res, 403, '请在工作台内操作', 'FORBIDDEN_SCOPE');
  let cookie;
  try { cookie = employeeCookie(headers.cookie, headers.authorization !== undefined); }
  catch (error) { return reply(res, error.status, error.message, error.code); }

  const path = req.url.split('?', 1)[0];
  const methods = bossMethods(path);
  const voice = isBossVoicePath(path);
  const limit = voice ? BOSS_VOICE_BODY_LIMIT : BOSS_BRAIN_BODY_LIMIT;
  if (methods.length && !methods.includes(method)) return reply(res, 405, '操作方式不支持', 'METHOD_NOT_ALLOWED');
  const length = Number(headers['content-length']);
  const hasBody = length > 0 || headers['transfer-encoding'];
  const tooLarge = async () => {
    if (voice) await discardRecordingTail(req, res);
    res.shouldKeepAlive = false;
    return reply(res, 413, '提交内容太长', voice ? 'VOICE_TOO_LARGE' : 'BODY_TOO_LARGE');
  };
  if (length > limit) return tooLarge();
  if (!writing && hasBody) return reply(res, 400, '此查询不接收请求体', 'INVALID_ARGUMENT');
  const forward = new Headers({ cookie });
  if (headers[BRAIN_CONTEXT_HEADER] !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(headers[BRAIN_CONTEXT_HEADER]))
      return reply(res, 403, '请重新核验登录身份', 'FORBIDDEN_SCOPE');
    forward.set(BRAIN_CONTEXT_HEADER, headers[BRAIN_CONTEXT_HEADER]);
  }
  if (token) forward.set(BOSS_BRAIN_AUTH_HEADER, 'Bearer ' + token);
  const signal = AbortSignal.any([clientSignal(req, res), AbortSignal.timeout(40000)]);
  let body;
  try {
    if (writing && (method !== 'DELETE' || hasBody || headers['content-type'] !== undefined)) {
      if (voice ? !isWav(headers['content-type']) : !isJson(headers['content-type']))
        return reply(res, 415, voice ? '请提交 WAV 语音' : '请提交 JSON 数据', 'UNSUPPORTED_MEDIA_TYPE');
      forward.set('content-type', voice ? 'audio/wav' : 'application/json');
      body = await readGatewayBody(req, limit);
      if (body === null) return tooLarge();
    }
    if (signal.aborted && res.destroyed) return;
    const result = await fetchImpl(upstream + req.url, { method, headers:forward, body, redirect:'error', signal },
      { peer, publicUrl:new URL(req.url, origin || upstream) });
    if (!isJson(result.headers.get('content-type')) || result.status >= 500 && result.status !== 503) {
      await result.body?.cancel();
      return unavailable();
    }
    const output = Buffer.from(await result.arrayBuffer());
    res.writeHead(result.status, { ...gatewayHeaders(res), 'content-type':'application/json; charset=utf-8' });
    res.end(output);
  } catch {
    if (!res.headersSent && !res.destroyed) return unavailable();
  } finally { if (voice) body?.fill(0); }
}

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
    const { host, subnet, prefix, certificate } = config.lan;
    if (isIP(host) !== 4 || origin.hostname !== host || Number(origin.port || 443) !== config.port ||
        isIP(subnet) !== 4 || !Number.isInteger(prefix) || prefix < 1 || prefix > 32 ||
        typeof certificate !== 'string' || !certificate) return null;
    const peers = new BlockList();
    peers.addSubnet(subnet, prefix, 'ipv4');
    if (!peers.check(host, 'ipv4')) return null;
    return { origin, port: config.port, host, peers, certificate, ...trustedCf };
  } catch {
    return null;
  }
}

export function createSalesGateway({ readConfig, listener, wecomCallbackOrigin, upstream = 'http://127.0.0.1:3083',
  fetchImpl = fetch, allowFeishuCallback = false, signedCallback = () => undefined, asrSource, officeOrigins = [], now = Date.now }) {
  const loginAllowed = rateLimit(now, { limit: 12, capacity: 2048, duration: 60000 });
  const gzipAssets = new Map();
  const options = { requestTimeout: 600000, headersTimeout: 8000, keepAliveTimeout: 5000 };
  const handle = async (req, res) => {
    try {
      const config = readConfig();
      if (!config || !publicHttpsOrigin(config.origin.origin)) return reply(res, 404, '找不到此地址');
      if (!req.url?.startsWith('/') || req.url.length > 4096 || req.url.startsWith('//')) {
        return reply(res, 400, '地址格式有误');
      }
      const rawPath = req.url.split('?', 1)[0];
      if (inReadToolsNamespace(rawPath) && !isReadToolsPath(rawPath)) return reply(res,404,'找不到此操作');
      if (/%(?:2e|2f|5c)|[\\\s\x00-\x1f\x7f]/i.test(rawPath) ||
          rawPath.split('/').some(segment => segment.startsWith('.') || segment.endsWith('.') || segment.includes('..'))) {
        return reply(res, 404, '找不到此操作');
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
      if (isBossBusinessApiPath(url.pathname))
        return await forwardBossBusiness(req, res, { origin:config.origin.origin, upstream, fetchImpl, peer:ip });
      if (req.method !== 'GET' && ['/api/boss-board/v1/board','/api/boss-board/v1/departments'].includes(url.pathname))
        return reply(res, 405, '看板只支持读取', 'METHOD_NOT_ALLOWED');
      const retired = disabledCollectorPaths.team.includes(url.pathname);
      const webhook = !retired && url.pathname !== disabledCollectorPaths.host && signedCallback(url.pathname);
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
      if (asrSource && url.pathname === asrSourcePath) {
        if (!['GET', 'HEAD'].includes(req.method) || req.headers.origin || req.headers.cookie ||
            req.headers.authorization || req.headers['sec-fetch-site']) return reply(res, 404, '找不到此操作');
        const headers = req.headers.range ? { range: req.headers.range } : {};
        const audio = asrSource(new Request(url, { method: req.method, headers }));
        if (!audio) return reply(res, 404, '找不到此操作');
        res.writeHead(audio.status, { ...responseHeaders, ...Object.fromEntries(audio.headers) });
        return audio.body ? await pipeline(Readable.fromWeb(audio.body), res) : res.end();
      }
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(302, { ...responseHeaders, location: '/sales/team' });
        return res.end();
      }
      const callbackEnabled = url.pathname === feishuCallbackPath &&
        (typeof allowFeishuCallback === 'function' ? allowFeishuCallback() : allowFeishuCallback);
      const spa = mobilePage(url.pathname) && ['GET', 'HEAD'].includes(req.method);
      const teamHistory = url.pathname === TEAM_COHORT_HISTORY_PATH;
      const directives = isSalesDirectivesPath(url.pathname);
      const binary = coachUpload(url.pathname);
      const coachScreenshot = url.pathname === salesCoachScreenshotPath;
      if (coachScreenshot && req.method !== 'POST') return reply(res,405,'仅支持提交','METHOD_NOT_ALLOWED');
      if (coachScreenshot && url.search) return reply(res,400,'不接收查询参数','INVALID_ARGUMENT');
      if ((directives || binary) && ((req.method !== 'GET' && req.headersDistinct.origin?.length !== 1) ||
          req.headers['sec-fetch-site']?.split(',').some(s => s.trim().toLowerCase() === 'cross-site')))
        return reply(res,403,'请在当前工作台内操作','FORBIDDEN_SCOPE');
      if (directives && req.method === 'GET' && (Number(req.headers['content-length']) || req.headers['transfer-encoding']))
        return reply(res,400,'此查询不接收请求体','INVALID_ARGUMENT');
      if (directives && req.method === 'POST' && !isJson(req.headers['content-type']))
        return reply(res,415,'提交格式有误','UNSUPPORTED_MEDIA_TYPE');
      const readTools = isReadToolsPath(url.pathname);
      if (readTools) {
        const invalid = readToolRequestError(req, url);
        if (invalid) {
          const [status, code, error] = invalid;
          return reply(res,status,error,code);
        }
      }
      if (teamHistory || url.pathname === OVERNIGHT_CARD_PATH || PRIVATE_REVIEW_PATTERN.test(url.pathname)) {
        if (req.method !== 'GET') return reply(res,405,'仅支持读取','METHOD_NOT_ALLOWED');
        if ((!teamHistory && url.search) || Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])
          return reply(res,400,teamHistory ? '此查询不接收请求体' : '此查询不接收参数或请求体','INVALID_ARGUMENT');
      }
      const mobileRoute = url.pathname.startsWith(MOBILE_API_PREFIX + '/') &&
        mobileApi.find(route => route.method === req.method && route.matcher.test(url.pathname));
      const oauthProvider = oauthRoute.exec(url.pathname)?.[1];
      const hashedBossStatic = /^\/boss-board-static\/(?:web-entry|boss-board)-[0-9a-f]{16}\.js$/.test(url.pathname) &&
        ['GET', 'HEAD'].includes(req.method);
      if (!(callbackEnabled && req.method === 'GET') &&
          !salesPaths.get(url.pathname)?.includes(req.method) && !spa && !mobileRoute && !hashedBossStatic) return reply(res, 404, '找不到此操作');
      const writing = req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE';
      const emptyDelete = req.method === 'DELETE' && !req.headers['transfer-encoding'] && !Number(req.headers['content-length']);
      if (req.headers['sec-fetch-site'] === 'cross-site' && writing) return reply(res, 403, '请在销售工作台内操作');
      const origin = req.headers.origin;
      // 旧桌面客户端可能不带 Origin，仍拒绝显式跨站请求。
      if (writing && !retired && origin !== config.origin.origin ||
          origin && origin !== url.origin && !(isWecomReturn && origin === config.origin.origin)) {
        return reply(res, 403, '请在销售工作台内操作');
      }

      if (retired) {
        if (Number(req.headers['content-length']) > 10000 ||
            await exceedsCollectorLimit(req.iterator({ destroyOnReturn: false }), 10000)) {
          res.shouldKeepAlive = false;
          return reply(res, 413, '提交内容过长');
        }
        return reply(res, 409, disabledCollector.error, disabledCollector.code);
      }

      if (url.pathname === '/sales/team-api/feishu-start') {
        if (!loginAllowed(ip)) return reply(res, 429, '登录尝试过多，请稍后重试');
      }

      const requestHeaders = new Headers();
      const staticPath = url.pathname.startsWith('/sales/team-static/') ||
        url.pathname.startsWith('/boss-board-static/') ||
        url.pathname.startsWith(MOBILE_BASE_PATH + '/assets/');
      if (staticPath) {
        requestHeaders.set('accept-encoding', 'identity');
        if (req.headers['if-none-match']) requestHeaders.set('if-none-match', req.headers['if-none-match']);
      }
      const browserCookies = (req.headers.cookie || '').split(';').map(value => value.trim());
      if ((readTools || directives || binary) && browserCookies.filter(value => /^sales_workbench\s*(?:=|$)/.test(value)).length > 1)
        return reply(res,403,'请使用唯一的电脑登录会话','FORBIDDEN_SCOPE');
      const sessions = browserCookies.filter(value => /^(sales_workbench|sales_feishu_flow)=[A-Za-z0-9_-]{32}$/.test(value) ||
          oauthProvider && /^sales_mobile_oauth=[A-Za-z0-9_-]{1,256}$/.test(value) ||
          oauthProvider === 'feishu' && /^sales_mobile_feishu_flow=[A-Za-z0-9_-]{1,256}$/.test(value) ||
          oauthProvider === 'wecom' && /^sales_mobile_wecom_flow=[A-Za-z0-9_-]{1,256}$/.test(value));
      const authorization = req.headers.authorization;
      const mobileBearer = MOBILE_BEARER_PATTERN.test(authorization);
      if (url.pathname === OVERNIGHT_CARD_PATH) {
        if (!sessions.some(value => value.startsWith('sales_workbench=')))
          return reply(res,403,'仅限本人电脑销售会话','MOBILE_SCOPE_FORBIDDEN');
        if (req.headers['x-sales-employee-id'] !== undefined)
          requestHeaders.set('x-sales-employee-id',req.headers['x-sales-employee-id']);
      }
      const salesBoard = url.pathname === bossSalesPath;
      if (salesBoard && authorization !== undefined && !mobileBearer) {
        return reply(res, 401, '移动端登录凭证无效', 'INVALID_BEARER');
      }
      if (authorization && mobileBearer && (mobileRoute || url.pathname === bossSalesPath)) {
        requestHeaders.set('authorization', authorization);
      }
      if (sessions.length && !(salesBoard && mobileBearer) && !mobileRoute?.path?.startsWith(MOBILE_API_PREFIX + '/boss/')) {
        requestHeaders.set('cookie', sessions.join('; '));
      }
      const upload = url.pathname === recordingUploadPath || mobileRecordingUploadPath.test(url.pathname);
      const screenshot = mobileRoute?.path === screenshotRoute;
      const coach = coachPaths.has(url.pathname);
      const screenshotMedia = mobileScreenshotPath.test(url.pathname);
      const media = screenshotMedia || url.pathname === recordingMediaPath || mobileRoute?.path === MOBILE_API_PREFIX + '/customers/:id/recording-media';
      if (media && req.headers.range) requestHeaders.set('range', req.headers.range);
      let body;
      if (binary) {
        if (coachScreenshot && !mobileBearer) return reply(res,401,'请重新登录','MOBILE_SESSION_INVALID');
        if (coachScreenshot && req.headers['x-sales-employee-id'] !== undefined)
          requestHeaders.set('x-sales-employee-id', req.headers['x-sales-employee-id']);
        const mime = binary.mime(req.headers['content-type']);
        if (!mime) return reply(res, 415, binary.unsupported, 'UNSUPPORTED_MEDIA_TYPE');
        if (Number(req.headers['content-length']) > binary.limit) {
          await discardRecordingTail(req, res);
          res.shouldKeepAlive = false;
          return reply(res, 413, binary.sizeMessage, binary.tooLarge);
        }
        requestHeaders.set('content-type', mime);
        requestHeaders.set('origin', upstream);
      } else if (screenshot) {
        if (!/^multipart\/form-data(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reply(res, 415, '提交格式有误');
        if (Number(req.headers['content-length']) > DEFAULT_LIMITS.screenshotRequestMaxBytes) {
          res.shouldKeepAlive = false;
          return reply(res, 413, '提交内容过长', 'BODY_TOO_LARGE');
        }
        requestHeaders.set('content-type', req.headers['content-type']);
        if (req.headers['content-length']) requestHeaders.set('content-length', req.headers['content-length']);
        requestHeaders.set('origin', upstream);
      } else if (upload) {
        for (const name of ['content-type', 'content-length', 'content-encoding', 'x-sales-recording-metadata']) {
          if (req.headers[name]) requestHeaders.set(name, req.headers[name]);
        }
        requestHeaders.set('origin', upstream);
        body = uploadStream(req);
      } else if (emptyDelete) {
        requestHeaders.set('origin', upstream);
      } else if (writing) {
        if (!readTools && !req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, '提交格式有误');
        requestHeaders.set('content-type', url.pathname === '/sales/team-api/pc-mobile-session'
          ? req.headers['content-type'] : 'application/json');
        requestHeaders.set('origin', upstream);
        const limit = directives ? BOSS_BRAIN_BODY_LIMIT : readTools ? READ_TOOL_BODY_LIMIT
          : coach ? DEFAULT_LIMITS.coachJsonMaxBytes
          : mobileRoute?.path === accountsPath ? wecomAccountsRouteSpec.bodyLimit
          : mobileRoute?.path === MOBILE_API_PREFIX + '/customers/:id/speaker-review' ? DEFAULT_LIMITS.speakerReviewMaxBytes
          : mobileRoute?.path === MOBILE_API_PREFIX + '/customers/:id/screenshots/confirm' ? DEFAULT_LIMITS.screenshotConfirmMaxBytes
          : mobileRoute?.path === MOBILE_API_PREFIX + '/customers/:id/handoffs' ? DEFAULT_LIMITS.handoffJsonMaxBytes
          : mobileRoute?.path?.startsWith(MOBILE_API_PREFIX + '/moments/') ? DEFAULT_LIMITS.momentsJsonMaxBytes
          : mobileRoute && (mobileRoute.path.startsWith(MOBILE_API_PREFIX + '/customers/:id/') || mobileRoute.path.startsWith(MOBILE_API_PREFIX + '/redline/'))
            ? DEFAULT_LIMITS.customerJsonMaxBytes
          : url.pathname === recordingPath ? 1024 * 1024
          : /\/(chat|business-profile)$/.test(url.pathname) ? 65536 : 10000;
        body = await readGatewayBody(req, limit);
        if (body === null) {
          res.shouldKeepAlive = false;
          return reply(res, 413, '提交内容过长', mobileRoute ? 'BODY_TOO_LARGE' : undefined);
        }
      }

      const path = url.pathname + url.search;
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      if (res.destroyed) return;
      const timeout = binary?.timeout ?? (coach ? DEFAULT_LIMITS.sseTimeoutMs : upload ? 600000 : screenshot ? 150000 : 90000);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
      const forward = requestBody => fetchImpl(upstream + path, {
        method: req.method === 'HEAD' && !media && !spa ? 'GET' : req.method, headers: requestHeaders, body: requestBody,
        ...((upload || screenshot || binary) && { duplex: 'half' }),
        redirect: 'manual', signal,
      }, { peer: ip, publicUrl: url });
      const result = screenshot || binary ? await forwardLimitedUpload(req, controller, signal, forward,
        binary?.limit ?? DEFAULT_LIMITS.screenshotRequestMaxBytes) : await forward(body);
      if (!result && (screenshot || binary)) {
        res.shouldKeepAlive = false;
        return reply(res, 413, binary?.sizeMessage ?? '提交内容过长', binary?.tooLarge ?? 'BODY_TOO_LARGE');
      }
      if (upload && !req.complete) await discardRecordingTail(req, res);
      if (isWecomReturn && result.status === 303) {
        const target = URL.parse(result.headers.get('location') || '');
        if (target && [config.origin.origin, ...officeOrigins].includes(target.origin) &&
            !target.username && !target.password && ['/office-api/wecom/finish', '/office-login'].includes(target.pathname)) {
          res.writeHead(303, { ...responseHeaders, location: target.href });
          return res.end();
        }
      }
      let location;
      if (oauthProvider && [302, 303].includes(result.status)) {
        location = oauthLocation(result.headers.get('location'), oauthProvider, config.origin.origin);
        if (!location && url.pathname === '/sales/m-api/auth/feishu/callback' && result.status === 303) {
          const target = URL.parse(result.headers.get('location') || '');
          if (target?.protocol === 'https:' && officeOrigins.includes(target.origin) && !target.username && !target.password &&
              target.pathname === '/office-login' && target.search === '?step=feishu' && /^#[\w-]{32}$/.test(target.hash)) {
            location = target.href;
          }
        }
      }
      if (!location && result.status >= 300 && result.status < 400 && !(staticPath && result.status === 304)) {
        return reply(res, 502, '销售工作台暂不可用');
      }
      const headers = gatewayHeaders(res);
      if (url.pathname === '/sales/team-static/recording-worker.js')
        headers['content-security-policy'] = "default-src 'none'; script-src 'self'";
      if (spa) headers['content-security-policy'] = mobileCsp;
      if (url.pathname === '/sales/team') headers['content-security-policy'] = workbenchCsp(callbackOrigin);
      if (url.pathname === '/boss-board') headers['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";
      if (isWecomReturn) headers['content-security-policy'] = wecomReturnCsp(url.origin, config.origin.origin);
      const contentType = result.headers.get('content-type');
      if (contentType) headers['content-type'] = contentType;
      const disposition = result.headers.get('content-disposition');
      if (disposition && media) headers['content-disposition'] = disposition;
      const cookies = result.headers.getSetCookie().filter(cookie => /^(sales_workbench|sales_feishu_flow)=/.test(cookie) ||
        oauthProvider && cookie.startsWith('sales_mobile_oauth=') ||
        oauthProvider === 'feishu' && cookie.startsWith('sales_mobile_feishu_flow=') ||
        oauthProvider === 'wecom' && cookie.startsWith('sales_mobile_wecom_flow='));
      if (!readTools && cookies.length) headers['set-cookie'] = cookies.map(cookie => /;\s*secure\b/i.test(cookie) ? cookie : cookie + '; Secure');
      if (location) {
        res.writeHead(result.status, { ...headers, location });
        await result.body?.cancel();
        return res.end();
      }
      if (!readTools && contentType?.toLowerCase().includes('text/event-stream')) {
        headers['cache-control'] = 'no-cache, no-transform';
        headers['x-accel-buffering'] = 'no';
        res.writeHead(result.status, headers);
        res.flushHeaders();
        if (!result.body || req.method === 'HEAD') return res.end();
        const streamSignal = coach ? signal : AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_LIMITS.sseTimeoutMs)]);
        return await pipeline(Readable.fromWeb(result.body), res, { signal: streamSignal });
      }
      if (media) {
        if (screenshotMedia) headers['cache-control'] = 'private, no-store';
        for (const name of ['accept-ranges', 'content-range', 'content-length', 'x-customer-read-only', 'x-customer-can-edit']) {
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
      if (!res.headersSent && !res.destroyed)
        reply(res, isReadToolsPath(req.url.split('?', 1)[0]) ? 503 : 502, '销售工作台暂不可用');
    }
  };
  if (!listener?.certificate) return createServer(options, handle);
  const { pfx, passphrase } = JSON.parse(readFileSync(listener.certificate, 'utf8'));
  return createHttpsServer({ ...options, pfx: Buffer.from(pfx, 'base64'), passphrase, minVersion: 'TLSv1.2' }, handle);
}
