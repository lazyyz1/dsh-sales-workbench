import { createWorkbenchCore } from './core/index.mjs';
import { reply } from './core/http.mjs';
import { RequestError } from './core/request-error.mjs';
import { routeSpecs } from './core/routes.mjs';
import { localRequest, writeResponse } from './node-http.mjs';
import { createHarnessSalesFeishuLogin } from './sales-feishu-login.mjs';
import { createSalesGateway } from './sales-team-gateway.mjs';

export const inject = ['webServer'];

export function apply(ctx) {
  const protocol = ctx.webServer.protocol || 'http:';
  const core = createWorkbenchCore({
    dataDir: process.env.DSH_SALES_LAB_DATA,
    config: {
      harnessEntry: true,
      secure: protocol === 'https:',
      createFeishuLogin: args => createHarnessSalesFeishuLogin({ ...args, ctx, profileHome: process.env.DSH_HOME }),
    },
  });

  ctx.effect(() => {
    core.start();
    return () => core.stop();
  });

  let bossConnection;
  ctx.inject(['connection'], scope => {
    bossConnection = scope.connection;
    for (const spec of routeSpecs.filter(route => route.transport === 'connection')) {
      scope.effect(() => scope.connection.fetch.register({
        path: spec.path, methods: spec.methods, requestBody: 'buffered', fetch: core.routes.get(spec.path),
      }));
    }
  });

  ctx.effect(() => {
    const disposers = routeSpecs.filter(route => route.transport === 'web').map(spec => ctx.webServer.register({
      kind: spec.kind, path: spec.path,
      async handler(request, response) {
        try {
          const webRequest = localRequest(request, protocol);
          const worker = spec.access === 'worker' && core.isWorker(webRequest);
          if (spec.access !== 'team' && !worker) {
            const rejection = bossConnection ? bossConnection.requestRejection(request) : 401;
            if (rejection) throw new RequestError(rejection, spec.access === 'host'
              ? '请从本机 Harness 打开销售工作台' : '请使用老板登录的 Harness 工作台');
          }
          await writeResponse(response, await core.routes.get(spec.path)(webRequest), request.method);
        } catch (error) {
          if (!(error instanceof RequestError)) console.error('[sales-inbox]', error.code || error.name);
          if (!response.headersSent && !response.destroyed) await writeResponse(response,
            reply(error.status ?? 500, { error: error instanceof RequestError ? error.message : '暂时无法读取或保存客资' }), request.method);
        }
      },
    }));
    return () => disposers.forEach(dispose => dispose());
  });

  const access = core.gatewayConfig();
  if (access) ctx.effect(() => {
    let listener;
    try {
      listener = createSalesGateway({ readConfig: core.gatewayConfig, listener: access,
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
    listener.listen(access.port, access.host);
    return () => { listener.close(); listener.closeAllConnections(); };
  });
}
