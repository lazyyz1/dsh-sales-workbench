import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCaseDraft, generateCustomerAnalysis, profileModel, readApiKey } from './profile.mjs';
import { noContactPermission, readWeComSyncState } from './status.mjs';
import { createChatWorkspace } from './chat-workspace.mjs';
import { createLocalWeComChats } from './local-wecom-chats.mjs';
import { initializeWorkbench, WorkbenchStorageError } from './store/index.mjs';
import { cleanupLegacyArchive } from './real-data-archive-cleanup.mjs';
import { createWindowsOnboarding } from './setup/employee-harness/bridge.mjs';
import { createFeishuReplyKnowledge } from './feishu-reply-knowledge.mjs';
import { FeishuApiError } from './feishu-api.mjs';
import { dailySettings } from './sales-daily.mjs';
import { isMasterCustomer } from './customer-master.mjs';
import { createSalesTeam } from './sales-accounts.mjs';
import { createSalesGateway } from './sales-team-gateway.mjs';
import { createHarnessSalesFeishuLogin } from './sales-feishu-login.mjs';

import { createFeishuServices } from './core/feishu.mjs';
import { RequestError } from './core/request-error.mjs';

import { createWeComEnvironment } from './core/wecom-environment.mjs';

import { createAccountServices, createAccountsRoute } from './core/accounts.mjs';

import { createLeadServices } from './core/leads.mjs';

import { createAnalysisProjections, createAnalysisServices, analyzeLeads } from './core/analysis.mjs';

import { createReportServices, createDailyService } from './core/reports.mjs';
import { createNotificationServices } from './core/notifications.mjs';

import { createArchiveServices } from './core/archive.mjs';

import { createConnectionRoutes } from './core/connections.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const { ensureEnvironment, repairEnvironment, ensureSyncDaemon, restartSyncDaemon, readSyncConfig, writeSyncConfig, configView } = createWeComEnvironment({ home: HERE });

export const inject = ['webServer'];

const { feishuConfig, wecomReportTable, feishuReportTables, feishuTransport, callFeishuCli, callFeishu, loadSalesKnowledge } = createFeishuServices();

async function readBody(request, limit = 8192) {
  let raw = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > limit) throw new RequestError(413, '提交内容太长');
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new RequestError(400, '提交内容格式有误');
  }
}

function send(response, status, body, contentType = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "frame-ancestors 'self'",
  });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

export function apply(ctx) {
  const folder = process.env.DSH_SALES_LAB_DATA;
  if (!folder) throw new Error('DSH_SALES_LAB_DATA is required for the sales workbench');
  mkdirSync(folder, { recursive: true });
  const storage = initializeWorkbench(folder);
  if (!storage.readOnly) {
    cleanupLegacyArchive(join(HERE, 'archive', 'serverData', 'archive.db'), join(folder, 'legacy-simulation-backups'));
    try { ensureEnvironment(); } catch (error) { console.error('[sales-inbox] 环境自检异常', error.message); }
    ensureSyncDaemon();
  }
  const readOnlyResponse = request => storage.readOnly && request.method !== 'GET'
    ? Response.json({ error: storage.unavailable().message }, { status: 503, headers: { 'cache-control': 'no-store' } }) : null;
  ctx.inject(['connection'], scope => {
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/knowledge',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        const headers = { 'Cache-Control': 'no-store' };
        try {
          return Response.json(await loadSalesKnowledge(), { headers });
        } catch (error) {
          return Response.json({ error: error instanceof RequestError || error instanceof FeishuApiError ? error.message : '无法读取飞书知识库。' },
            { status: 502, headers });
        }
      },
    }));
  });
  const load = ownerId => leadServices.load(ownerId);
  const getLead = id => leadServices.getLead(id);
  const updateLead = (id, mutate) => leadServices.updateLead(id, mutate);
  const peopleFor = leads => leadServices.peopleFor(leads);
  const projectCustomer = (lead, actor) => leadServices.projectCustomer(lead, actor);

  const dossierConfig = storage.readFile('customer-dossier-target.json', null);
  const originalCustomers = Boolean(wecomReportTable && dossierConfig?.table === wecomReportTable);
  const autoGradeEnabled = originalCustomers && dossierConfig.autoGrade === true;
  const localWeCom = createLocalWeComChats(folder, {
    storage, trackDossier: true, corpId: () => readSyncConfig().corpId,
    leadBusy: id => leadServices.busy(id),
  });
  const readMessages = lead => chatWorkspace.readMessages(lead);
  const hasModel = () => Boolean(readApiKey());
  const fieldVersion = originalCustomers ? dossierConfig.fieldsVersion || 'validated-original-columns-v1' : 'local-dossier-v1';
  const unifiedAnalysis = () => customerAnalysis;
  const { dossiers, gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews } =
    createAnalysisProjections({ folder, readMessages, hasModel, unifiedAnalysis,
      readContext: (lead, persist) => chatWorkspace.readCustomerContext(lead, persist) });
  const desktopOnboarding = createWindowsOnboarding(join(HERE, 'archive'));
  const includeDailyLead = isMasterCustomer;
  const { masterConfigured, customerMaster, dailyUpload, checkFeishu } = createReportServices({
    folder, originalCustomers, wecomReportTable, feishuConfig, feishuReportTables, feishuTransport, storage,
    dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions, callFeishu, getLead, readMessages,
  });
  const { accounts, wecomLogin, wecomLoginConfig, companyIdentity, localChatSources, gatewayConfig } =
    createAccountServices({ folder, storage, load, readSyncConfig });
  const access = accounts && gatewayConfig();
  if (access) ctx.effect(() => {
    let listener;
    try {
      listener = createSalesGateway({ readConfig: gatewayConfig, listener: access,
        wecomCallbackOrigin: () => {
          const callback = wecomLoginConfig().redirectUrl;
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
  const chatWorkspace = createChatWorkspace({
    folder,
    archivePath: join(HERE, 'archive', 'serverData', 'archive.db'),
    localChatSources,
    localWeCom,
    loadLeads: load,
    findMember: id => accounts?.mappedMembers(wecomLoginConfig().corpId).find(person => person.id === id),
    loadFeishuReplyKnowledge: createFeishuReplyKnowledge(callFeishuCli),
    dossierFor: dossiers.view, unifiedAnalysis, queueAnalysis: localWeCom.queueDossier, generateCaseDraft,
  });
  const { customerAnalysis, tick: analysisTick } = createAnalysisServices({
    folder, readMessages, chatWorkspace, getLead, localWeCom, fieldVersion, hasModel, profileModel, generateCustomerAnalysis,
    autoGradeEnabled, dailySettings, readSyncConfig, dossiers, originalCustomers, customerMaster,
  });
  const daily = createDailyService({ load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
    localWeCom, leadBusy: id => leadServices.busy(id), readSyncConfig, feishuReportTables, feishuConfig });
  const { collectionStatus, collectionEmployees, notices } = createNotificationServices({
    folder, companyIdentity, readSyncConfig, accounts, load, localWeCom, peopleFor, includeDailyLead, daily, readWeComSyncState,
  });
  if (!storage.readOnly) ctx.effect(() => {
    let stopped = false;
    const run = () => notices.tick(() => stopped)
      .catch(error => console.error('[sales-inbox] 企微通知任务失败', error.code || error.message));
    const timer = setInterval(run, 15000);
    return () => { stopped = true; clearInterval(timer); };
  });
  if (!storage.readOnly) ctx.effect(() => {
    let stopped = false;
    const timer = setInterval(() => daily.tick(() => stopped)
      .catch(error => console.error('[sales-inbox] 日报自动上传任务失败', error.code || error.message)), 60000);
    return () => { stopped = true; clearInterval(timer); };
  });
  if (!storage.readOnly) ctx.effect(() => {
    let stopped = false;
    const timer = setInterval(() => analysisTick(() => stopped)
      .catch(error => console.error('[sales-inbox] 客户档案任务暂时无法处理', error.code || error.name)), 10000);
    return () => { stopped = true; clearInterval(timer); };
  });
  const feishuLogin = accounts && createHarnessSalesFeishuLogin({ ctx, accounts, profileHome: process.env.DSH_HOME, companyIdentity });
  function ownedLeadsFor(id) {
    return load(id === 'manager' ? undefined : id).filter(isMasterCustomer);
  }
  const salesTeam = accounts && createSalesTeam({
    accounts, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity, wecomLogin, secure: ctx.webServer.protocol === 'https:',
    leadsFor: id => ownedLeadsFor(id).map(lead => projectCustomer(lead, id)), ownedLeadsFor,
    masterConfigured, collectionStatus,
    notificationStatus: async () => ({ notifications: notices.status(), analysisCalls: customerAnalysis.status(),
      noContactPermission: noContactPermission(readWeComSyncState()),
      collectionEmployees: collectionEmployees(), feishu: await checkFeishu() }),
  });
  let bossConnection;
  ctx.inject(['connection'], scope => {
    bossConnection = scope.connection;
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/entry-mode', methods: ['GET'], requestBody: 'buffered',
      fetch: () => Response.json({ mode: 'team' }, { headers: { 'cache-control': 'no-store' } }),
    }));
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/daily',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: request => readOnlyResponse(request) || daily(request, 'manager'),
    }));
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/chat-workspace',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: request => readOnlyResponse(request) || chatWorkspace(request, 'manager'),
    }));
    if (accounts) scope.effect(() => scope.connection.fetch.register(createAccountsRoute({
      accounts, gatewayConfig, feishuLogin, wecomLoginConfig, companyIdentity, readOnlyResponse, readSyncConfig, storage,
    })));
    for (const [file, contentType] of [
      ['workspace.css', 'text/css; charset=utf-8'],
      ['workspace.js', 'text/javascript; charset=utf-8'],
    ]) {
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/sales/' + file,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: () => new Response(readFileSync(join(HERE, file)), {
          headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        }),
      }));
    }
  });

  const leadServices = createLeadServices({ storage, dossierConfig, localWeCom, accounts, wecomLoginConfig,
    chatWorkspace, autoGradeEnabled, gradeSuggestions, masterConfigured, originalCustomers, dossiers, customerMaster,
    callFeishu, wecomReportTable, readSyncConfig, readOnlyResponse });
  const { payload, syncWeComLead, withLeadRefresh, wecomWorker, importWeCom, changeWeComLifecycle } = leadServices;
  ctx.inject(['connection'], scope => {
    for (const route of leadServices.routes) scope.effect(() => scope.connection.fetch.register(route));
  });

  function guard(request) {
    const host = request.headers.host;
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
    const site = request.headers['sec-fetch-site'];
    const origin = request.headers.origin;
    const port = request.socket.localPort;
    if (!local || !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
        (site && !['same-origin', 'none'].includes(site) && request.method !== 'GET') ||
        (origin && origin !== 'http://' + host)) {
      throw new RequestError(403, '仅可在本机工作台操作');
    }
  }

  const teamAssets = new Map([
    ['/sales/team', ['sales-team.html', 'text/html; charset=utf-8']],
    ['/sales/team-static/sales-team.js', ['sales-team.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workbench.js', ['client.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/sales-team-renderer.js', ['wwwroot/sales-team-renderer.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.js', ['workspace.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.css', ['workspace.css', 'text/css; charset=utf-8']],
  ]);
  async function handleSalesTeam(request, response) {
    guard(request);
    const protocol = ctx.webServer.protocol || 'http:';
    const url = new URL(request.url, protocol + '//' + request.headers.host);
    const asset = teamAssets.get(url.pathname);
    if (request.method === 'GET' && asset) {
      if (url.pathname === '/sales/team' && request.headers['sec-fetch-dest'] === 'document') {
        // The iframe and office gateway still use the team document directly.
        const entry = url.searchParams.get('setup') === '1' ? 'setup' : 'workbench';
        response.writeHead(302, { Location: '/?sales-entry=' + entry, 'Cache-Control': 'no-store' });
        return response.end();
      }
      return send(response, 200, readFileSync(join(HERE, asset[0]), 'utf8'), asset[1]);
    }
    if (!/^\/sales\/team-api\/(feishu-start|feishu-poll|wecom-status|wecom-connection|wecom-start|wecom-confirm|logout|customers|daily|chat|local-wecom|local-wecom-onboarding|customer-claims|notification-status|collection-status)$/.test(url.pathname)) {
      throw new RequestError(404, '找不到此操作');
    }
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    const headers = new Headers(request.headers);
    const forwarded = new Request(url, {
      method: request.method, headers,
      ...(request.method === 'POST' ? { body: JSON.stringify(await readBody(request,
        /\/(chat|local-wecom(?:-onboarding)?)$/.test(url.pathname) ? 64000 : 8192)) } : {}),
    });
    const result = await salesTeam(forwarded);
    const cookies = result.headers.getSetCookie();
    response.writeHead(result.status, { ...Object.fromEntries(result.headers), ...(cookies.length ? { 'set-cookie': cookies } : {}),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'self'" });
    response.end(await result.text());
  }

  async function handleHostWeComOnboarding(request, response) {
    guard(request);
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    const rejection = bossConnection?.requestRejection(request) ?? (bossConnection ? null : 401);
    if (rejection) throw new RequestError(rejection, '请从本机 Harness 打开销售工作台');
    const base = 'http://' + request.headers.host;
    const headers = new Headers(request.headers);
    const access = await salesTeam(new Request(base + '/sales/team-api/customers', { headers }));
    const account = await access.json();
    if (!access.ok || account.person?.role !== 'sales') {
      return send(response, access.ok ? 403 : access.status, { error: '请使用销售账号登录公司飞书' });
    }
    const args = request.method === 'POST' ? await readBody(request, 64000) : {};
    const callTeam = async payload => {
      const result = await salesTeam(new Request(base + '/sales/team-api/local-wecom-onboarding', payload
        ? { method: 'POST', headers: { cookie: headers.get('cookie') || '', origin: base, 'content-type': 'application/json' },
          body: JSON.stringify(payload) }
        : { headers }));
      const data = await result.json();
      if (!result.ok) throw new RequestError(result.status, data.error);
      return data;
    };
    const data = await desktopOnboarding({ account, command: args.command || 'status', params: args, callTeam });
    return send(response, 200, data);
  }

  async function receiveWecomLogin(request, response) {
    guard(request);
    if (request.method !== 'GET') throw new RequestError(405, '操作方式不支持');
    const url = new URL(request.url, 'http://127.0.0.1');
    const check = !url.search;
    const accepted = !check && await wecomLogin.complete(url);
    response.writeHead(check || accepted ? 200 : 400, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'", 'X-Content-Type-Options': 'nosniff',
    });
    response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>企业微信登录</title><p>' +
      (check ? '销售工作台的企业微信回调地址已连通。' :
        accepted ? '企业微信身份已核验。请返回销售工作台确认账号。' : '授权未完成或已过期。请返回销售工作台重新扫码。') + '</p></html>');
  }

  const archive = createArchiveServices({ storage, localChatSources, localWeCom, guard, send });
  const { collectLeadChanges } = archive;

  const connections = createConnectionRoutes({ guard, send, configView, load, checkFeishu, notices, customerAnalysis,
    collectionEmployees, readSyncConfig, writeSyncConfig, restartSyncDaemon, ensureSyncDaemon, payload });

  const routes = [
    ...archive.routes,
    ...connections.routes,
    ['/sales', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许打开页面');
      // 「待分派」入口已停用，老书签直接落到「我的客户」。
      response.writeHead(303, { Location: '/#sales-mine', 'Cache-Control': 'no-store' });
      response.end();
    }],
    ['/sales/api/lead', async (request, response) => {
      guard(request);
      const worker = wecomWorker(request);
      if (request.method === 'GET') {
        return send(response, 200, worker ? { leads: load().filter(lead => lead.wecom?.externalId && !lead.wecom.local)
          .map(lead => ({ corpId: lead.wecom.corpId, externalId: lead.wecom.externalId, memberId: lead.wecom.memberId,
            ownerId: lead.wecomOwnerId ?? lead.owner?.id, removed: Boolean(lead.wecom.removed),
            matchingClues: Boolean(lead.wecom.name) && Array.isArray(lead.wecom.remark_mobiles) })) }
          : payload(load().filter(item => !item.wecom)));
      }
      if (request.method !== 'POST') throw new RequestError(405, '操作不支持');
      if (!request.headers['content-type']?.startsWith('application/json')) {
        throw new RequestError(415, '提交格式不支持');
      }
      const body = await readBody(request);
      if (!body || typeof body !== 'object') throw new RequestError(400, '提交内容格式有误');
      const leads = load();
      const at = new Date().toISOString();
      if (body.action === 'wecom-import') return send(response, 200, await importWeCom(request, body, at));
      if (body.action === 'wecom-lifecycle') return send(response, 200, await changeWeComLifecycle(request, body, at));
      if (worker) throw new RequestError(403, '同步器只可导入企微客户');
      if (body.action === 'chat-sync') return withLeadRefresh(async () => {
        // 一键：触发企微本地采集 → 读归档库 → 合并进各客资 profile
        const result = await collectLeadChanges(leads);
        // 首联状态有变化的才回写飞书，避免每轮都打接口
        const pending = load().filter(item => item.wecom && item.owner && item.feishuStage !== item.stage);
        for (const lead of pending) {
          try {
            await syncWeComLead(lead);
          } catch (error) {
            console.error('[sales-inbox] 飞书回写失败', lead.id, error.message);
          }
        }
        return send(response, 200, { ...payload(load()), chatSync: { ...result, feishuWritten: pending.length } });
      });
      if (body.action === 'analyze') return analyzeLeads({
        body, leads, readMessages, hasModel, customerAnalysis, payload, load, send, response, withLeadRefresh,
      });
      if (body.action === 'repair') return withLeadRefresh(async () => {
        // 一键连接：补齐环境 → 采集 → 合并，逐步返回结果
        const steps = await repairEnvironment();
        try {
          const result = await collectLeadChanges(leads);
          steps.push({
            key: 'collect',
            ok: true,
            text: '采集完成 · ' + result.chatTotal + ' 条消息（归档共 ' + result.messages + ' 条）',
          });
        } catch (error) {
          steps.push({ key: 'collect', ok: false, text: error.message });
        }
        return send(response, 200, { ...payload(load()), repair: { steps } });
      });
      if (['save-config', 'test-config', 'sync-now'].includes(body.action)) return connections.handleAction(body, response);
      if (['archive-collect', 'archive-export'].includes(body.action)) return archive.handleAction(body, response);
      throw new RequestError(400, '未知操作');
    }],
  ];

  ctx.effect(() => {
    const teamRoutes = salesTeam ? [
      ['/sales/team', handleSalesTeam], ['/sales/team-api', handleSalesTeam, 'prefix'],
      ['/sales/team-static', handleSalesTeam, 'prefix'],
      ['/sales/wecom-return', receiveWecomLogin],
      ['/sales/desktop/wecom-onboarding', handleHostWeComOnboarding],
    ] : [];
    const disposers = [...routes, ...teamRoutes].map(([path, handle, kind = 'exact']) => ctx.webServer.register({
      kind, path,
      async handler(request, response) {
        try {
          if (handle !== handleSalesTeam && handle !== receiveWecomLogin && path !== '/sales' &&
              !(path === '/sales/api/lead' && wecomWorker(request))) {
            const rejection = bossConnection ? bossConnection.requestRejection(request) : 401;
            if (rejection) throw new RequestError(rejection, '请使用老板登录的 Harness 工作台');
          }
          if (storage.readOnly && request.method !== 'GET') throw storage.unavailable();
          await handle(request, response);
        } catch (error) {
          const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
          if (!known) console.error('[sales-inbox]', error);
          if (!response.headersSent) send(response, error.status ?? 500, {
            error: known ? error.message : '暂时无法读取或保存客资',
          });
        }
      },
    }));
    return () => disposers.forEach(dispose => dispose());
  });
}

