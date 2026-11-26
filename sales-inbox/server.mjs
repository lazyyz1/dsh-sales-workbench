import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createWorkbenchCore } from './core/index.mjs';
import { reply } from './core/http.mjs';
import { RequestError } from './core/request-error.mjs';
import { routeFor } from './core/routes.mjs';
import { localRequest, writeResponse } from './node-http.mjs';
import { createSalesGateway } from './sales-team-gateway.mjs';
import { createServiceLogger } from './service-log.mjs';
import { createFollowupBridgeServer, followupBridgePath } from './followup-bridge.mjs';
import { audioBridgePath, createAudioBridgeServer } from './audio-bridge.mjs';
import { withRequestPeer } from './core/trusted-web.mjs';
import { acquireSchedulerLease } from './core/scheduler.mjs';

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

function authorizer(token) {
  if (token !== undefined && (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(token))) {
    throw new Error('proxyToken 须为 32 至 256 位字母、数字、下划线或连字符');
  }
  const expected = token && Buffer.from('Bearer ' + token);
  return request => {
    const value = Buffer.from(request.headers.get('authorization') || '');
    return Boolean(expected && value.length === expected.length && timingSafeEqual(value, expected));
  };
}

export async function startWorkbenchServer({ dataDir, config = {}, clock, fetch: fetchImpl, logger = console } = {}) {
  if (!dataDir) throw new Error('请提供工作台数据目录');
  const { port = 3093, proxyToken, ...options } = config;
  if (!Number.isInteger(port) || port < 0 || (port > 0 && port < 1024) || port > 65535 || port === 3083) {
    throw new Error('独立服务端口须为 1024 至 65535 且避开 Harness 端口 3083，或以 0 自动分配');
  }
  const isHarness = authorizer(proxyToken);
  const bridgeToken = (options.env || process.env).DSH_SALES_FOLLOWUP_BRIDGE_TOKEN;
  const audioToken = (options.env || process.env).DSH_SALES_ASR_BRIDGE_TOKEN;
  if (audioToken && (audioToken === bridgeToken || audioToken === proxyToken)) throw new Error('录音任务桥必须使用独立密钥');
  let actualPort;
  const release = acquireSchedulerLease(dataDir);
  let core;
  let followupBridge, audioBridge;
  try {
    core = createWorkbenchCore({
      dataDir, clock, fetch: fetchImpl, logger,
      config: { ...options, harnessEntry: false, schedulerLeaseHeld: true, transcribe: undefined,
        followupBridge: Boolean(bridgeToken), audioBridge: Boolean(audioToken),
        prepareHost: options.prepareHost === true, workerHome: options.workerHome || dataDir, workerPort: () => actualPort },
    });
    followupBridge = createFollowupBridgeServer({ token: bridgeToken, worker: core.followup, heartbeat: core.followup.heartbeat });
    audioBridge = createAudioBridgeServer({ token: audioToken, recordings: core.recordings, fallback: core.recordings.fallback });
  } catch (error) {
    try { await core?.stop(); } finally { release(); }
    throw error;
  }

  async function dispatch(request, trustedTeam = false) {
    const path = new URL(request.url).pathname;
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
    return core.routes.get(spec.path)(request);
  }

  const server = createServer({ headersTimeout: 8000, requestTimeout: 20000 }, async (req, res) => {
    try {
      const request = localRequest(req);
      await writeResponse(res, await dispatch(request), req.method);
    } catch (error) {
      if (!(error instanceof RequestError)) logger.error('[sales-inbox] 独立入口请求失败', error.code || error.name);
      if (!res.headersSent && !res.destroyed) {
        await writeResponse(res, reply(error.status ?? 500, { error: error instanceof RequestError ? error.message : '工作台暂不可用' }), req.method);
      }
    }
  });

  let gateway;
  try {
    actualPort = await listen(server, port, '127.0.0.1');
    const access = core.gatewayConfig();
    if (access) {
      gateway = createSalesGateway({
        readConfig: core.gatewayConfig, listener: access, allowFeishuCallback: Boolean(options.feishuOAuth),
        signedCallback: core.signedCallback,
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
    if (gateway) await core.staffInstaller.start();
  } catch (error) {
    try {
      await Promise.allSettled([close(gateway), close(server)]);
      await core.stop();
    } finally { release(); }
    throw error;
  }
  let stopping;
  return {
    origin: 'http://127.0.0.1:' + actualPort,
    health: core.health,
    stop() {
      return stopping ??= (async () => {
        const results = await Promise.allSettled([close(gateway), close(server), core.quiesce()]);
        try { await core.stop(); } finally { release(); }
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      })();
    },
  };
}

export function readServiceConfig(file) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error('无法读取独立服务 JSON 配置', { cause: error });
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('独立服务配置须为 JSON 对象');
  for (const key of ['archiveHome', 'workerHome']) {
    if (config[key]) config[key] = resolve(dirname(file), config[key]);
  }
  for (const key of ['syncDaemon', 'prepareHost', 'cloud']) {
    if (config[key] !== undefined && typeof config[key] !== 'boolean') throw new Error(key + ' 须为布尔值');
  }
  const env = config.env || {};
  if (typeof env !== 'object' || Array.isArray(env) || Object.entries(env).some(([key, value]) =>
    !/^(DSH_SALES_[A-Z_]+|SALES_PROFILE_MODEL|DEEPSEEK_API_KEY)$/.test(key) || typeof value !== 'string')) {
    throw new Error('env 仅接受工作台配置项及字符串值');
  }
  return { ...config, env: { ...process.env, ...env } };
}

async function main() {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, config: { type: 'string' } } });
  if (!values['data-dir'] || !values.config) throw new Error('用法：node sales-inbox/server.mjs --data-dir <目录> --config <文件>');
  const dataDir = resolve(values['data-dir']);
  const logger = createServiceLogger(join(dataDir, 'logs'));
  let service;
  try {
    const config = readServiceConfig(resolve(values.config));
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
