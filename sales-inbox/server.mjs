import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readServiceConfig } from './service-config.mjs';
import { reply } from './core/http.mjs';
import { RequestError } from './core/request-error.mjs';
import { routeFor } from './core/routes.mjs';
import { isReadToolsPath } from './modules/read-tools/registry.mjs';
import { readToolError } from './modules/read-tools/routes.mjs';
import { BOSS_BRAIN_AUTH_HEADER, conflictsWithProxyToken, isBossBusinessApiPath, isBossVoicePath,
  isDirectCorePath } from './modules/brain/contract.mjs';
import { bossBusinessError } from './modules/brain/routes.mjs';
import { localRequest, trustedHarnessOrigins, writeResponse } from './node-http.mjs';
import { createSalesGateway, discardRecordingTail } from './sales-team-gateway.mjs';
import { recordingUploadPath } from './recording-media.mjs';
import { mobileRecordingUploadPath } from './modules/mobile-api/recording-links.mjs';
import { createServiceLogger } from './service-log.mjs';
import { createFollowupBridgeServer, followupBridgePath } from './followup-bridge.mjs';
import { audioBridgePath, createAudioBridgeServer } from './audio-bridge.mjs';
import { createSiliconFlowTranscription } from './siliconflow-asr.mjs';
import { createDoubaoAsr } from './doubao-asr.mjs';
import { coachUpload } from './modules/sidebar/coach-upload.mjs';
import { withRequestPeer } from './core/trusted-web.mjs';
import { createBossBoardPluginService, desktopOriginHeader, loadConfiguredHttpDepartments } from '../boss-board/service.mjs';
import { bossBoardApiPaths, bossBoardApiPath, bossBoardSalesApiPath, bossBoardSummaryPath } from '../boss-board/board.mjs';
import { acquireSchedulerLease } from './core/scheduler.mjs';
import { bridgePrefix } from './work-pulse-bridge/index.mjs';
import { assembleWorkJournal, journalPath } from '../integrations/work-journal/host.mjs';
import { feishuCallbackPath } from './core/feishu-oauth.mjs';
import { serviceGate, principalPath, authorityPath, sessionPath, mediaGeneration, isMediaHotDisabled } from './core/external-proof.mjs';
import { directoryEventPath } from './core/offboarding.mjs';

export { readServiceConfig } from './service-config.mjs';

const bossWeb = path => path === '/boss-board' || path.startsWith('/boss-board-static/') ||
  bossBoardApiPaths.includes(path);
const bossHarness = new Map([...bossBoardApiPaths, '/boss-board'].map(path =>
  ['/internal/boss-board/harness' + path.slice('/api/boss-board'.length), path]));
const bossOffice = new Map([...bossBoardApiPaths, '/boss-board'].map(path =>
  ['/internal/boss-board/office' + (path === '/boss-board' ? '' : path.slice('/api/boss-board'.length)), path]));
const bossOfficeStaticPrefix = '/internal/boss-board/office-static/';
const bossStaticAssetPattern = /^(?:web-entry|boss-board)(?:-[0-9a-f]{16})?\.js$/;

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeIdleConnections();
  });
}

function authorizer(token, header = 'authorization') {
  if (token !== undefined && (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(token))) {
    throw new Error('proxyToken 须为 32 至 256 位字母、数字、下划线或连字符');
  }
  const expected = token && Buffer.from('Bearer ' + token);
  return request => {
    const value = Buffer.from(request.headers.get(header) || '');
    return Boolean(expected && value.length === expected.length && timingSafeEqual(value, expected));
  };
}

export async function startWorkbenchServer({ dataDir, config = {}, clock, fetch: fetchImpl, logger = console } = {}) {
  if (!dataDir) throw new Error('请提供工作台数据目录');
  const { port = 3093, proxyToken, ...options } = config;
  if (options.salesEnabled !== undefined && typeof options.salesEnabled !== 'boolean') throw new Error('salesEnabled 须为布尔值');
  const salesEnabled = options.salesEnabled !== false;
  if (!Number.isInteger(port) || port < 0 || (port > 0 && port < 1024) || port > 65535 || port === 3083) {
    throw new Error('独立服务端口须为 1024 至 65535 且避开 Harness 端口 3083，或以 0 自动分配');
  }
  const isHarness = authorizer(proxyToken);
  const env = options.env || process.env;
  const brainToken = env.DSH_BOSS_BRAIN_PROXY_TOKEN || undefined;
  if (conflictsWithProxyToken(brainToken, env, proxyToken)) throw new Error('老板业务代理必须使用独立密钥');
  const isBossBrainGateway = authorizer(brainToken, BOSS_BRAIN_AUTH_HEADER);
  const bridgeToken = salesEnabled ? env.DSH_SALES_FOLLOWUP_BRIDGE_TOKEN : undefined;
  const audioToken = salesEnabled ? env.DSH_SALES_ASR_BRIDGE_TOKEN : undefined;
  const pulseToken = salesEnabled ? env.WORK_PULSE_SALES_BRIDGE_TOKEN || env.DSH_SALES_WORK_PULSE_BRIDGE_TOKEN : undefined;
  if (pulseToken && [proxyToken, audioToken, bridgeToken, env.WORK_PULSE_PROXY_TOKEN].includes(pulseToken)) {
    throw new Error('Work Pulse bridge requires a dedicated token');
  }
  const isPulse = authorizer(pulseToken);
  let mediaGate;
  if (salesEnabled && env.OFFICE_MEDIA_ENABLED === 'true') {
    try { mediaGate = serviceGate(env, [proxyToken, audioToken, bridgeToken, pulseToken, env.WORK_PULSE_PROXY_TOKEN, brainToken]); }
    catch { logger.error('[office] media service authentication unavailable'); }
  }
  // Flash dictation works even on an office-only listener without a public recording source.
  const doubaoAsr = salesEnabled && options.gateway && createDoubaoAsr({
    apiKey: env.DSH_SALES_DOUBAO_ASR_KEY, origin: options.gateway?.origin, fetchImpl: fetchImpl || fetch,
  });
  if (doubaoAsr && audioToken) throw new Error('启用豆包录音识别前请停用录音任务桥');
  const directTranscribe = salesEnabled && !doubaoAsr && !audioToken && env.DSH_SALES_ASR_API_KEY
    ? createSiliconFlowTranscription({
      apiKey: env.DSH_SALES_ASR_API_KEY,
      baseUrl: env.DSH_SALES_ASR_BASE_URL,
      model: env.DSH_SALES_ASR_MODEL,
      fetchImpl: fetchImpl || fetch,
    }) : undefined;
  if (audioToken && (audioToken === bridgeToken || audioToken === proxyToken)) throw new Error('录音任务桥必须使用独立密钥');
  let actualPort;
  const release = acquireSchedulerLease(dataDir);
  let core;
  let followupBridge, audioBridge, bossBoard;
  try {
    const createCore = salesEnabled ? (await import('./core/index.mjs')).createWorkbenchCore
      : (await import('../integrations/work-journal/company-core.mjs')).createCompanyCore;
    // A sales-only installation does not need the HR plugin or its database.
    let createHrRoles;
    if (env.HR_WORKBENCH_NODE_DB) {
      try { ({ createHrRoles } = await import('../integrations/hr-workbench/roles.mjs')); }
      catch { logger.warn?.('[office] 人事模块暂不可用，未开放人事权限'); }
    }
    core = createCore({
      dataDir, clock, fetch: fetchImpl, logger,
      config: { ...options, createHrRoles, createWorkJournal: assembleWorkJournal, harnessEntry: false, schedulerLeaseHeld: true, transcribe: directTranscribe, doubaoAsr,
        followupBridge: Boolean(bridgeToken), audioBridge: Boolean(audioToken), workPulseBridge: Boolean(pulseToken),
        prepareHost: options.prepareHost === true, workerHome: options.workerHome || dataDir, workerPort: () => actualPort },
    });
    if (salesEnabled) {
      bossBoard = createBossBoardPluginService({ getHost: () => core.bossBoardHost,
        httpProviders: loadConfiguredHttpDepartments(options.env || process.env, logger), now: clock?.now ? () => clock.now() : Date.now, logger });
      followupBridge = createFollowupBridgeServer({ token: bridgeToken, worker: core.followup, heartbeat: core.followup.heartbeat });
      audioBridge = createAudioBridgeServer({ token: audioToken, recordings: core.recordings, fallback: core.recordings.fallback });
    }
  } catch (error) {
    try { await core?.stop(); } finally { release(); }
    throw error;
  }

  async function dispatch(request, trustedTeam = false) {
    const path = new URL(request.url).pathname;
    if (isBossBusinessApiPath(path)) {
      // Node fetch also sends Sec-Fetch-Mode. A gateway call has no browser origin or site.
      if (!trustedTeam && ['origin','sec-fetch-site','sec-fetch-dest'].some(key => request.headers.has(key)))
        return bossBusinessError(new RequestError(403, '拒绝浏览器直连', { code:'FORBIDDEN_SCOPE' }));
      if (!trustedTeam && !brainToken && request.headers.has(BOSS_BRAIN_AUTH_HEADER))
        return bossBusinessError(new RequestError(503));
      if (!trustedTeam && !isBossBrainGateway(request))
        return bossBusinessError(new RequestError(401, '需要办公网关专属身份', { code:'LOGIN_REQUIRED' }));
      if (!core.bossBusinessApi)
        return bossBusinessError(new RequestError(404, '找不到此操作', { code:'NOT_FOUND' }));
      return core.bossBusinessApi(request);
    }
    const probe = path === '/internal/office/v1/media/ready';
    if (path === principalPath || path === authorityPath || path === sessionPath || probe) {
      const principal = path === principalPath;
      if (trustedTeam || !['127.0.0.1','localhost'].includes(new URL(request.url).hostname) ||
          ['origin','sec-fetch-site','x-sales-proxy-auth', ...principal ? [] : ['cookie']].some(name => request.headers.has(name)))
        return reply(403, { status: 'INVALID' });
      if (!mediaGate) return reply(503, { status: 'UNAVAILABLE' });
      const service = request.headers.get('x-office-service');
      const gatewayCall = principal || probe || (path === sessionPath && service === 'office-gateway');
      if ((path === sessionPath && service === 'media-worker') || !mediaGate(request, gatewayCall)) return reply(401, { status: 'INVALID' });
      if (probe && request.method === 'GET') {
        const status = core.health();
        return reply(core.office.mediaReady() && status.storage.status === 'ready' && status.scheduler.running ? 200 : 503,
          { active:!isMediaHotDisabled(env), generation:mediaGeneration(env) });
      }
      if (request.method !== (principal ? 'GET' : 'POST')) return reply(405, { status: 'INVALID' });
      if (!principal && request.headers.get('content-type')?.split(';')[0] !== 'application/json')
        return reply(415, { status: 'INVALID' });
      if (probe) return reply(405, { status:'INVALID' });
      if (path === sessionPath) return core.office.mediaSession(request);
      return principal ? core.office.mediaPrincipal(request) : core.office.authorityCheck(request);
    }
    if (path.startsWith(bridgePrefix)) {
      if (!core.workPulseBridge || trustedTeam || !['127.0.0.1', 'localhost'].includes(new URL(request.url).hostname) ||
          ['cookie', 'origin', 'sec-fetch-site', 'sec-fetch-dest', 'x-sales-proxy-auth'].some(name => request.headers.has(name))) {
        return reply(404, { error: '找不到此操作' });
      }
      return isPulse(request) ? core.workPulseBridge(request) : reply(401, { error: '需要 Work Pulse 服务身份' });
    }
    if (pulseToken && isPulse(request)) return reply(403, { error: '此凭据仅可用于内部服务桥' });
    if (!trustedTeam && path === '/internal/boss-board/summary' && bossBoard) {
      if (!isHarness(request)) return reply(401, { error:'需要办公网关身份' });
      if (request.method !== 'GET') return reply(405, { error:'只允许读取经营汇总' });
      const target = new URL(request.url);
      target.pathname = bossBoardSummaryPath;
      return bossBoard.handleWeb(new Request(target, { headers:{ cookie:request.headers.get('cookie') || '' } }));
    }
    if (bossBoard && (trustedTeam ? bossWeb(path) : [bossBoardApiPath, bossBoardSalesApiPath].includes(path))) return bossBoard.handleWeb(request);
    if (salesEnabled && !trustedTeam && path === '/internal/intake/directory-event') return core.handleIntakeDirectoryEvent(request);
    if (!trustedTeam && path === '/internal/office-session') {
      if (!isHarness(request)) return reply(401, { error: '需要 Harness 服务身份' });
      if (request.method !== 'GET') return reply(405, { error: '只允许读取' });
      try { return await core.office.internalSession(request); }
      catch (error) {
        if (error instanceof RequestError && [401,403].includes(error.status))
          return reply(error.status, {code:error.code || 'LOGIN_REQUIRED',error:'请重新核对工作台身份'});
        throw error;
      }
    }
    if (!trustedTeam && path.startsWith(journalPath) && core.journal) return core.journal.handle(request);
    if (!trustedTeam && path.startsWith('/office-api/')) return core.office.handle(request);
    if ((!salesEnabled || core.journal) && !trustedTeam && path === directoryEventPath && request.method === 'POST') {
      const callback = core.signedCallback(path);
      if (callback) return callback.fetch(request);
    }
    if ((!salesEnabled || core.journal && !trustedTeam) && path === feishuCallbackPath &&
        request.method === 'GET' && core.allowFeishuCallback()) {
      return core.routes.get(path)(request);
    }
    if (!salesEnabled && path !== '/healthz') return reply(404, { error: '找不到此操作' });
    if (!trustedTeam && (bossOffice.has(path) || path.startsWith(bossOfficeStaticPrefix))) {
      if (['origin', 'sec-fetch-site', 'sec-fetch-dest'].some(key => request.headers.has(key)))
        return reply(403, { error: '拒绝浏览器直连', code: 'FORBIDDEN_SCOPE' });
      if (!isHarness(request)) return reply(401, { error: '需要办公网关身份' });
      if (path.startsWith(bossOfficeStaticPrefix)) {
        const asset = path.slice(bossOfficeStaticPrefix.length);
        if (!bossStaticAssetPattern.test(asset)) return reply(404, { error: '找不到此操作' });
        if (!['GET', 'HEAD'].includes(request.method)) return reply(405, { error: '只允许读取' });
        const target = new URL(request.url);
        target.pathname = '/boss-board-static/' + asset;
        target.search = '';
        const headers = {};
        const inm = request.headers.get('if-none-match');
        if (inm) headers['if-none-match'] = inm;
        return bossBoard.handleWeb(new Request(target, { method: request.method, headers }));
      }
      const mapped = bossOffice.get(path);
      if (request.method !== 'GET' && !(request.method === 'HEAD' && mapped === '/boss-board'))
        return reply(405, { error: '只允许读取' });
      const target = new URL(request.url);
      target.pathname = mapped;
      return bossBoard.handleWeb(new Request(target, { method: request.method, headers: { cookie: request.headers.get('cookie') || '' } }),
        { isHarnessManager: true, desktopOriginVerified: request.headers.get(desktopOriginHeader) === '1' });
    }
    if (!trustedTeam && bossHarness.has(path)) {
      if (!isHarness(request)) return reply(401, { error: '需要 Harness 服务身份' });
      if (request.method !== 'GET' && !(request.method === 'HEAD' && bossHarness.get(path) === '/boss-board')) return reply(405, { error: '只允许读取' });
      const target = new URL(request.url);
      target.pathname = bossHarness.get(path);
      return bossBoard.handleWeb(new Request(target, { method: request.method, headers: { cookie: request.headers.get('cookie') || '' } }),
        { isHarnessManager: true, desktopOriginVerified: request.headers.get(desktopOriginHeader) === '1' });
    }
    if (path === audioBridgePath) return trustedTeam ? reply(404, { error: '找不到此操作' }) : audioBridge(request);
    if (path === followupBridgePath) return trustedTeam ? reply(404, { error: '找不到此操作' }) : followupBridge(request);
    if (path === '/healthz') {
      if (request.method !== 'GET') return reply(405, { error: '只允许读取' });
      const status = core.health();
      return reply(status.storage.status === 'ready' && status.scheduler.running ? 200 : 503, status);
    }
    const spec = routeFor(path);
    if (!spec || (trustedTeam && spec.access !== 'team') || (spec.transport === 'gateway' && !trustedTeam)) return reply(404, { error: '找不到此操作' });
    if (spec.methods && !spec.methods.includes(request.method)) return reply(405, { error: '操作方式不支持' });
    const authorized = spec.access === 'team' || isHarness(request) ||
      (spec.access === 'worker' && core.isWorker(request));
    if (!authorized) return reply(401, { error: '请使用老板登录的 Harness 工作台或本机企微同步器' });
    if (!['team', 'host'].includes(spec.access) && !(spec.access === 'worker' && core.isWorker(request))) {
      const denied = await core.harnessAdminRejection(request, spec.path);
      if (denied) return denied;
    }
    return core.routes.get(spec.path)(request);
  }

  const trustedOrigins = trustedHarnessOrigins(options.env || process.env);
  const server = createServer({ headersTimeout: 8000, requestTimeout: 605000 }, async (req, res) => {
    // The proxy may reuse this socket for a PC ticket immediately after a
    // rejected upload. Finish the inbound message or retire the socket first.
    const path = req.url.split('?', 1)[0];
    const respond = async result => {
      if (isReadToolsPath(path) || isDirectCorePath(path)) {
        result.headers.set('Cache-Control', 'private, no-store');
        result.headers.set('X-Content-Type-Options', 'nosniff');
      }
      if (req.method === 'POST' && !req.complete &&
          (path === recordingUploadPath || mobileRecordingUploadPath.test(path) || isBossVoicePath(path) || coachUpload(path))) {
        await discardRecordingTail(req, res);
      }
      await writeResponse(res, result, req.method);
    };
    try {
      const request = localRequest(req, 'http:', trustedOrigins, res);
      await respond(await dispatch(request));
    } catch (error) {
      if (isDirectCorePath(path)) {
        if (!res.headersSent && !res.destroyed) await respond(bossBusinessError(error));
        return;
      }
      if (isReadToolsPath(path)) {
        if (!res.headersSent && !res.destroyed) await respond(readToolError(error));
        return;
      }
      if (!(error instanceof RequestError)) logger.error('[sales-inbox] 独立入口请求失败', error.code || error.name);
      if (!res.headersSent && !res.destroyed) {
        const officeRequest = req.url?.startsWith('/office-api/');
        await respond(reply(error.status ?? 500, { error: error instanceof RequestError ? error.message : '工作台暂不可用',
          ...(officeRequest && { code: error.code || (error.status === 403 ? 'ACCESS_DENIED' : 'OFFICE_REQUEST_FAILED') }) }));
      }
    }
  });

  let gateway;
  try {
    actualPort = await listen(server, port, '127.0.0.1');
    const access = core.gatewayConfig();
    if (access) {
      gateway = createSalesGateway({
        readConfig: core.gatewayConfig, listener: access, allowFeishuCallback: core.allowFeishuCallback,
        signedCallback: core.signedCallback, officeOrigins: trustedOrigins.map(url => url.origin),
        asrSource: request => core.voiceSource?.(request) || core.recordings?.asrSource?.(request),
        upstream: access.origin.origin,
        fetchImpl: (_url, init, { peer, publicUrl }) =>
          dispatch(withRequestPeer(new Request(publicUrl, init), peer), true),
        wecomCallbackOrigin: () => {
          const callback = core.wecomLoginConfig().redirectUrl;
          return callback ? new URL(callback).origin : null;
        },
      });
      await listen(gateway, access.port, access.host);
    }
    await core.start();
  } catch (error) {
    try {
      await Promise.allSettled([core.quiesce(), close(gateway), close(server)]);
      await core.stop();
    } finally { release(); }
    throw error;
  }
  let stopping;
  return {
    origin: 'http://127.0.0.1:' + actualPort,
    health: core.health,
    tickDirectiveFeishuCards: core.tickDirectiveFeishuCards,
    replayOfficeEvent: eventId => core.externalDelivery?.replay(eventId),
    stop() {
      return stopping ??= (async () => {
        const results = await Promise.allSettled([core.quiesce(), close(gateway), close(server)]);
        try { await core.stop(); } finally { release(); }
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      })();
    },
  };
}

async function main() {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, config: { type: 'string' } } });
  if (!values['data-dir'] || !values.config) throw new Error('用法：node sales-inbox/server.mjs --data-dir <目录> --config <文件>');
  const dataDir = resolve(values['data-dir']);
  const logger = createServiceLogger(join(dataDir, 'logs'));
  let service;
  try {
    const config = readServiceConfig(resolve(values.config));
    config.brainConfigFile = resolve(values.config);
    service = await startWorkbenchServer({ dataDir, config, logger });
  } catch (error) {
    logger.error('独立工作台启动失败', error.code || error.message);
    throw error;
  }
  logger.log('独立工作台已启动', service.origin);
  const stop = async () => {
    try {
      await service.stop();
      logger.log('独立工作台已停止');
    } catch (error) {
      logger.error('独立工作台停止失败', error.code || error.name);
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error('独立工作台启动失败：' + (error.code === 'EADDRINUSE' ? '监听端口已占用' : error.message));
    process.exitCode = 1;
  });
}
