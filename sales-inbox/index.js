import { readServiceConfig } from './service-config.mjs';
import { createWorkbenchCore } from './core/index.mjs';
import { reply } from './core/http.mjs';
import { RequestError } from './core/request-error.mjs';
import { routeFor, routeSpecs } from './core/routes.mjs';
import { harnessTeamRedirect } from './core/team.mjs';
import { withRequestPeer } from './core/trusted-web.mjs';
import { localRequest, trustedHarnessOrigins, writeResponse } from './node-http.mjs';
import { createHarnessSalesFeishuLogin } from './sales-feishu-login.mjs';
import { createHarnessTranscription } from './harness-transcription.mjs';
import { createWorkbenchProxy } from './plugin-proxy.mjs';
import { createSalesGateway } from './sales-team-gateway.mjs';
import { createFollowupHarness } from './followup-harness.mjs';
import { createFollowupBridgeRunner } from './followup-bridge.mjs';
import { createAudioBridgeRunner } from './audio-bridge.mjs';

export const inject = ['webServer'];
const bossApiPath = path => /^\/api\/boss-board\/v1(?:\/board|\/departments(?:\/sales)?)?$/.test(path);

export function apply(ctx) {
  const protocol = ctx.webServer.protocol || 'http:';
  const address = process.env.DSH_SALES_CORE_URL;
  const proxy = address && createWorkbenchProxy(address, process.env.DSH_SALES_CORE_PROXY_TOKEN);
  const cloudConfig = !proxy && process.env.DSH_SALES_CORE_CONFIG ? readServiceConfig(process.env.DSH_SALES_CORE_CONFIG) : {};
  let core;
  const followupHarness = createFollowupHarness(ctx, {
    readModel: () => core?.followup?.model?.() || process.env.DSH_SALES_FOLLOWUP_MODEL || '',
  });
  const transcribe = createHarnessTranscription(() => ctx.get?.('tools'), { pathField: process.env.DSH_SALES_ASR_PATH_FIELD });
  core = !proxy && createWorkbenchCore({
    dataDir: process.env.DSH_SALES_LAB_DATA,
    config: {
      ...cloudConfig,
      harnessEntry: true,
      followupHarness,
      secure: protocol === 'https:',
      prepareHost: process.env.DSH_SALES_PREPARE_HOST !== '0',
      workerHome: process.env.DSH_SALES_WORKER_HOME || cloudConfig.workerHome,
      workerPort: process.env.DSH_SALES_WORKER_PORT ? () => Number(process.env.DSH_SALES_WORKER_PORT) : undefined,
      publicOrigin: process.env.DSH_SALES_PUBLIC_ORIGIN || cloudConfig.publicOrigin,
      archiveHome: process.env.DSH_SALES_ARCHIVE_HOME || cloudConfig.archiveHome,
      transcribe,
      createFeishuLogin: args => createHarnessSalesFeishuLogin({ ...args, ctx }),
    },
  });
  if (proxy && process.env.DSH_SALES_ASR_BRIDGE_TOKEN) ctx.effect(() => {
    const runner = createAudioBridgeRunner({ address, token: process.env.DSH_SALES_ASR_BRIDGE_TOKEN, transcribe });
    runner.start();
    return () => runner.stop();
  });

  if (core) ctx.effect(() => {
    const hostKey = Symbol.for('dsh.boss-board.host');
    globalThis[hostKey] = core.bossBoardHost;
    core.start();
    return () => {
      if (globalThis[hostKey] === core.bossBoardHost) delete globalThis[hostKey];
      return core.stop();
    };
  });
  if (proxy && process.env.DSH_SALES_FOLLOWUP_BRIDGE_TOKEN) ctx.effect(() => {
    const runner = createFollowupBridgeRunner({ address, token: process.env.DSH_SALES_FOLLOWUP_BRIDGE_TOKEN, harness: followupHarness });
    runner.start();
    return () => runner.stop();
  });

  let bossConnection;
  ctx.inject(['connection'], scope => {
    bossConnection = scope.connection;
    for (const spec of routeSpecs.filter(route => route.transport === 'connection')) {
      scope.effect(() => scope.connection.fetch.register({
        path: spec.path, methods: spec.methods, requestBody: 'buffered',
        fetch: proxy ? request => proxy(spec, request, true)
          : async request => await core.harnessAdminRejection(request, spec.path) || core.routes.get(spec.path)(request),
      }));
    }
  });

  const publishedOrigins = trustedHarnessOrigins();
  ctx.effect(() => {
    const disposers = routeSpecs.filter(route => route.transport === 'web' && !bossApiPath(route.path)).map(spec => ctx.webServer.register({
      kind: spec.kind, path: spec.path,
      async handler(request, response) {
        try {
          const webRequest = localRequest(request, protocol, publishedOrigins, response);
          const worker = spec.access === 'worker' && (core ? core.isWorker(webRequest)
            : webRequest.headers.has('x-sales-pilot') && !webRequest.headers.has('origin') && !webRequest.headers.has('sec-fetch-site'));
          const manager = spec.access !== 'team' && !worker;
          if (manager) {
            const rejection = bossConnection ? bossConnection.requestRejection(request) : 401;
            if (rejection) throw new RequestError(rejection, spec.access === 'host'
              ? '请从本机 Harness 打开销售工作台' : '请使用老板登录的 Harness 工作台');
            const denied = core && spec.access !== 'host' && await core.harnessAdminRejection(webRequest, spec.path);
            if (denied) return writeResponse(response, denied, request.method);
          }
          const result = await (proxy ? harnessTeamRedirect(webRequest) || proxy(spec, webRequest, manager) : core.routes.get(spec.path)(webRequest));
          await writeResponse(response, result, request.method);
        } catch (error) {
          if (!(error instanceof RequestError)) console.error('[sales-inbox]', error.code || error.name);
          if (!response.headersSent && !response.destroyed) await writeResponse(response,
            reply(error.status ?? 500, { error: error instanceof RequestError ? error.message : '暂时无法读取或保存客资' }), request.method);
        }
      },
    }));
    return () => disposers.forEach(dispose => dispose());
  });

  const access = core && core.gatewayConfig();
  if (access) ctx.effect(() => {
    let listener;
    try {
      listener = createSalesGateway({ readConfig: core.gatewayConfig, listener: access, signedCallback: core.signedCallback,
        allowFeishuCallback: core.allowFeishuCallback,
        upstream: access.origin.origin,
        fetchImpl: (_url, init, { peer, publicUrl }) => {
          const bossPlugin = globalThis[Symbol.for('dsh.boss-board.plugin')];
          if (bossPlugin && (publicUrl.pathname === '/boss-board' || publicUrl.pathname.startsWith('/boss-board-static/') ||
              bossApiPath(publicUrl.pathname))) {
            return bossPlugin.handleWeb(withRequestPeer(new Request(publicUrl, init), peer), { isHarnessManager: false });
          }
          const spec = routeFor(publicUrl.pathname);
          return spec?.access === 'team' ? core.routes.get(spec.path)(withRequestPeer(new Request(publicUrl, init), peer))
            : reply(404, { error: '找不到此操作' });
        },
        wecomCallbackOrigin: () => {
          const callback = core.wecomLoginConfig().redirectUrl;
          return callback ? new URL(callback).origin : null;
        },
      });
    } catch (error) {
      console.error('[sales-inbox] 团队访问证书加载失败：' + (error.code || error.name));
      return;
    }
    listener.on('error', error => console.error('[sales-inbox] 团队访问入口启动失败：' + error.code));
    listener.once('listening', () => void core.staffInstaller.start().catch(error => {
      console.error('[sales-inbox] 员工安装引导启动失败：' + (error.code || error.name));
    }));
    listener.listen(access.port, access.host);
    return () => { listener.close(); listener.closeAllConnections(); };
  });
}
