import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCaseDraft, generateChatWorkspaceAnalysis, generateCustomerAnalysis, profileModel, readApiKey } from '../profile.mjs';
import { noContactPermission, readWeComSyncState as readSyncState } from '../status.mjs';
import { createChatWorkspace } from '../chat-workspace.mjs';
import { createLocalWeComChats } from '../local-wecom-chats.mjs';
import { initializeWorkbench, WorkbenchStorageError } from '../store/index.mjs';
import { cleanupLegacyArchive } from '../real-data-archive-cleanup.mjs';
import { createWindowsOnboarding } from '../setup/employee-harness/bridge.mjs';
import { createFeishuReplyKnowledge } from '../feishu-reply-knowledge.mjs';
import { FeishuApiError } from '../feishu-api.mjs';
import { businessDate } from '../sales-daily.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { createSalesTeam } from '../sales-accounts.mjs';
import { createFeishuServices } from './feishu.mjs';
import { RequestError } from './request-error.mjs';
import { createWeComEnvironment } from './wecom-environment.mjs';
import { createAccountServices, createAccountsRoute } from './accounts.mjs';
import { createLeadServices, createLeadCallback } from './leads.mjs';
import { createAnalysisProjections, createAnalysisServices, analyzeLeads } from './analysis.mjs';
import { createReportServices, createDailyService } from './reports.mjs';
import { createNotificationServices } from './notifications.mjs';
import { createArchiveServices } from './archive.mjs';
import { createConnectionRoutes } from './connections.mjs';
import { createIntake } from './intake.mjs';
import { createCollectorDevices } from '../collector-devices.mjs';
import { createCollectorRoutes } from './collector-routes.mjs';
import { createFirstResponse } from '../first-response.mjs';
import { createFeishuCardCallback, feishuCardPath } from '../feishu-card-callback.mjs';

import { createFeishuOAuth, feishuCallbackPath } from './feishu-oauth.mjs';
import { createTeamRoutes } from './team.mjs';
import { createWeComDaemon } from './wecom-daemon.mjs';
import { createScheduler } from './scheduler.mjs';
import { reply } from './http.mjs';
import { routeSpecs } from './routes.mjs';
import { createWorkbenchConfig, readLegacyConfig, readLegacyDeployment } from '../workbench-config.mjs';
import { createSandbox } from '../sandbox.mjs';
import { createAiShadow } from '../ai-shadow.mjs';
import { createSetup } from './setup.mjs';
import { createSalesFeishuLogin } from '../sales-feishu-login.mjs';
import { staffQrData } from './staff-qr.mjs';
import { createStaffInstaller } from '../setup/staff-installer.mjs';
import { createR4Routes } from './r4-routes.mjs';

const HERE = fileURLToPath(new URL('../', import.meta.url));

export function createWorkbenchCore({ dataDir: folder, config = {}, clock = globalThis, fetch: rawFetch = globalThis.fetch, logger = console } = {}) {
  if (!folder) throw new Error('DSH_SALES_LAB_DATA is required for the sales workbench');
  const sourceEnv = config.env || process.env;
  const now = clock.now ? () => clock.now() : Date.now;
  const archiveHome = config.archiveHome || (sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1' ? join(folder, 'archive') : join(HERE, 'archive'));
  const workerHome = config.workerHome || folder;
  const legacy = () => {
    const legacyHome = !config.workerHome && !existsSync(join(folder, 'wecom-sync.config.json')) ? HERE : workerHome;
    const values = readLegacyConfig({ folder, workerHome: legacyHome, env: sourceEnv, oauth: config.feishuOAuth,
      sandbox: config.sandbox, deployment: readLegacyDeployment(legacyHome),
      modelKey: readApiKey(sourceEnv, config.harnessEntry === true && sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1') });
    if (storage.sqlite) values.dossier = storage.readFile('customer-dossier-target.json', values.dossier);
    return values;
  };
  mkdirSync(folder, { recursive: true });
  const storage = initializeWorkbench(folder, { requirePeople: true, log: (...args) => logger.error(...args) });
  const settings = createWorkbenchConfig(folder, { env: sourceEnv, legacy, readOnly: storage.readOnly });
  const env = settings.env;
  const sandbox = createSandbox({ readConfig: () => settings.get('sandbox'), storage, now });
  const ai = createAiShadow({ storage, now, logger, alert: () => notices.modelPaused() });
  const fetchImpl = sandbox.guard(ai.wrapModel(rawFetch));
  const { ensureEnvironment, repairEnvironment, readSyncConfig, writeSyncConfig, configView } =
    createWeComEnvironment({ home: workerHome, logger, archiveHome, settings, port: config.workerPort, ensureSyncDaemon: () => daemon.ensure() });
  const daemon = createWeComDaemon({ home: workerHome, script: join(HERE, 'wecom-sync.mjs'),
    readConfig: readSyncConfig, logger, enabled: config.syncDaemon !== false, port: config.workerPort,
    pipeLogs: config.harnessEntry === false, dataDir: folder, env: sourceEnv });
  const ensureSyncDaemon = daemon.ensure;
  const restartSyncDaemon = daemon.restart;
  const readWeComSyncState = () => readSyncState(workerHome);
  const { feishuConfig, wecomReportTable, feishuReportTables, feishuTransport, callFeishuCli, callFeishu, loadSalesKnowledge } =
    createFeishuServices({ env, fetchImpl, now, sandbox });
  const readOnlyResponse = request => storage.readOnly && request?.method !== 'GET'
    ? Response.json({ error: storage.unavailable().message }, { status: 503, headers: { 'cache-control': 'no-store' } }) : null;
  const load = ownerId => leadServices.load(ownerId);
  const getLead = id => leadServices.getLead(id);
  const updateLead = (id, mutate) => leadServices.updateLead(id, mutate);
  const peopleFor = leads => leadServices.peopleFor(leads);
  const projectCustomer = (lead, actor) => leadServices.projectCustomer(lead, actor);

  const dossierConfig = settings.get('dossier');
  const originalCustomers = () => Boolean(wecomReportTable() && dossierConfig?.table === wecomReportTable());
  const autoGradeEnabled = originalCustomers() && dossierConfig.autoGrade === true;
  const localWeCom = createLocalWeComChats(folder, {
    storage, now, trackDossier: true, corpId: () => readSyncConfig().corpId,
    leadBusy: id => leadServices.busy(id),
    coveragePeople: () => accounts.members().filter(row => row.feishu_tenant === companyIdentity()?.tenantKey ||
      (row.wecom_corp_id && row.wecom_corp_id === readSyncConfig().corpId)),
  });
  const readMessages = lead => chatWorkspace.readMessages(lead);
  const apiKey = () => readApiKey(env, false);
  const hasModel = () => Boolean(apiKey());
  const modelOptions = () => ({ apiKey: apiKey(), fetchImpl, model: profileModel(env) });
  const fieldVersion = originalCustomers() ? dossierConfig.fieldsVersion || 'validated-original-columns-v1' : 'local-dossier-v1';
  const unifiedAnalysis = () => customerAnalysis;
  const { dossiers, gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews } =
    createAnalysisProjections({ folder, readMessages, hasModel, unifiedAnalysis, ai,
      readContext: (lead, persist) => chatWorkspace.readCustomerContext(lead, persist) });
  const desktopOnboarding = createWindowsOnboarding(archiveHome);
  const includeDailyLead = isMasterCustomer;
  let reports;
  function reportServices() {
    const feishu = settings.get('feishu');
    const firstResponseColumns = Boolean(feishu?.dailyFirstResponse && feishu.dailyFirstResponseTable === feishuReportTables.daily.id);
    const key = JSON.stringify([feishuConfig.base, feishuConfig.url, wecomReportTable(),
      env.DSH_SALES_FEISHU_MASTER_TABLE, feishuReportTables.daily.id, firstResponseColumns]);
    if (reports?.key !== key) reports = { key, ...createReportServices({
      folder, originalCustomers: originalCustomers(), wecomReportTable: wecomReportTable(), feishuConfig, feishuReportTables,
      feishuTransport, storage, dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions, callFeishu, getLead, readMessages, env, firstResponseColumns, sandbox,
    }) };
    return reports;
  }
  const masterConfigured = () => reportServices().masterConfigured;
  const checkFeishu = () => reportServices().checkFeishu();
  const customerMaster = new Proxy({}, { get: (_, key) => reportServices().customerMaster[key] });
  const dailyUpload = new Proxy({}, { get: (_, key) => reportServices().dailyUpload[key] });
  const { accounts, wecomLogin, wecomLoginConfig, companyIdentity, localChatSources, gatewayConfig } =
    createAccountServices({ folder, storage, readSyncConfig, settings, disableGateway: sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1', fetchImpl, now });
  const chatWorkspace = createChatWorkspace({
    folder,
    archivePath: join(archiveHome, 'serverData', 'archive.db'),
    localChatSources,
    localWeCom,
    loadLeads: load,
    findMember: id => accounts?.mappedMembers(wecomLoginConfig().corpId).find(person => person.id === id),
    loadFeishuReplyKnowledge: createFeishuReplyKnowledge(callFeishuCli, env),
    dossierFor: dossiers.view, unifiedAnalysis, queueAnalysis: localWeCom.queueDossier, generateCaseDraft: input => generateCaseDraft(input, modelOptions()),
    generate: input => generateChatWorkspaceAnalysis(input, modelOptions()),
  });
  const { customerAnalysis, tick: analysisTick } = createAnalysisServices({
    folder, readMessages, chatWorkspace, getLead, localWeCom, fieldVersion, hasModel, profileModel: () => profileModel(env), generateCustomerAnalysis: input => generateCustomerAnalysis(input, modelOptions()),
    dossiers, originalCustomers, customerMaster, now, ai,
  });
  const devices = createCollectorDevices({ storage, directory: accounts.directory, tenant: () => companyIdentity()?.tenantKey,
    corpId: () => readSyncConfig().corpId, publicOrigin: () => gatewayConfig()?.origin?.origin,
    publicTls: () => staffInstaller.tls(),
    releaseDir: join(folder, 'collector-release'), now });
  const staffInstaller = createStaffInstaller({ gatewayConfig, release: devices.release, readRelease: devices.readRelease, logger });
  const firstResponse = createFirstResponse({ readConfig: readSyncConfig, readLocalEvidence: localWeCom.firstResponseEvidence,
    readArchiveEvidence: chatWorkspace.firstResponseEvidence, collectionEmployees: () => collectionEmployees(true),
    getLead, updateLead, transaction: storage.transaction, now, legacyLinks: storage.doc('first-response-links'),
    timeoutsFor: date => notices.timeouts(date) });
  const daily = createDailyService({ load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
    localWeCom, leadBusy: id => leadServices.busy(id), readSyncConfig, feishuReportTables, feishuConfig, now, logger, firstResponse, ai });
  const { collectionStatus, collectionEmployees, notices, feishu, notifySettings } = createNotificationServices({
    folder, companyIdentity, readSyncConfig, writeSyncConfig, accounts, load, firstResponse, peopleFor,
    includeDailyLead, daily, readWeComSyncState, gatewayConfig, env, now, fetchImpl, deviceCollection: devices.evidence, sandbox,
  });
  const cardCallback = createFeishuCardCallback({ readConfig: readSyncConfig, appId: feishu.appId,
    companyIdentity, directory: accounts.directory, receiptFor: notices.cardReceipt, confirm: firstResponse.confirm, now });

  const oauth = settings.get('oauth');
  const businessLoginApp = () => {
    const { appId, appSecret } = settings.get('feishu') || {};
    return appId && appSecret ? { id: appId, secret: appSecret } : null;
  };
  const getApp = () => settings.get('loginFeishu') ||
    (settings.get('feishu')?.useForLogin ? businessLoginApp() : null);
  const feishuLogin = oauth
    ? createFeishuOAuth({ accounts, companyIdentity, gatewayConfig, settings: oauth, getApp, fetchImpl, now })
    : config.createFeishuLogin?.({ accounts, companyIdentity, gatewayConfig, settings, getApp, fetchImpl, now }) || {
      ...createSalesFeishuLogin({ accounts, getApp, companyIdentity, renderQr: staffQrData, fetchImpl, now }),
      teamAppId: () => getApp()?.id || null,
      async configureTeamApp() { throw new RequestError(409, '请通过设置向导保存飞书应用凭据'); },
    };
  const setup = createSetup({ config: settings, storage, sandbox, fetchImpl, gatewayConfig, staffInstaller, publicOrigin: config.publicOrigin,
    readSyncState: readWeComSyncState, accounts, wecomLoginConfig, onWorkerChange: () => {
      if (active) void daemon.restart().catch(error => logger.warn('[sales-inbox] 同步器重启失败', error.code || error.name));
    }, loginReady: async () => Boolean(await feishuLogin.teamAppId()), model: () => profileModel(env), now, timeout: config.setupTimeoutMs });
  const r4 = createR4Routes({ setup, sandbox, ai, devices, staffInstaller, accounts, companyIdentity, wecomLogin, storage, now, logger });
  function ownedLeadsFor(id) {
    return load(id === 'manager' ? undefined : id).filter(isMasterCustomer);
  }
  const collectorRoutes = createCollectorRoutes({ devices, localWeCom, ownedLeadsFor, readSyncConfig, readSyncState: readWeComSyncState,
    firstResponse, verifyMember: wecomLogin.verifyMember, workerHome, fetchImpl, now, logger,
    workbenchRequest: (url, init) => routes.get('/sales/api/lead')(new Request(url, init)) });
  const salesTeam = accounts && createSalesTeam({
    accounts, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity, wecomLogin, secure: config.secure,
    readOnlyResponse, firstResponse, notifySettings, transferCustomer: (session, body) => leadServices.transferCustomer(session, body),
    leadsFor: id => leadServices.projectCustomers(ownedLeadsFor(id), id), ownedLeadsFor,
    firstResponseToday: id => {
      const team = ownedLeadsFor('manager');
      return firstResponse.stats(team, peopleFor(team).filter(person => id === 'manager' || person.id === id), businessDate(now()));
    },
    masterConfigured, collectionStatus, collectorRoutes, r4, transcriptionAvailable: config.harnessEntry === false || sandbox.settings().enabled ? false : undefined,
    // 测试实例专用的「选择身份登录」：只有本机测试实例（start-sandbox.ps1 设置的环境）且测试实例开关打开时才有
    sandboxLogin: sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1' && sandbox.settings().enabled,
    notificationStatus: async () => ({ notifications: notices.status(), intake: intakeStatus(), analysisCalls: customerAnalysis.status(),
      noContactPermission: noContactPermission(readWeComSyncState(), now()),
      collectionEmployees: collectionEmployees(), feishu: await checkFeishu() }),
  });
  const leadServices = createLeadServices({ storage, dossierConfig, localWeCom, accounts, wecomLoginConfig,
    chatWorkspace, autoGradeEnabled, gradeSuggestions, masterConfigured, originalCustomers, dossiers, customerMaster,
    callFeishu, wecomReportTable, readSyncConfig, readOnlyResponse, onIntake: () => notices.tick(), firstResponse,
    logger, now, sandbox, transcriptionAvailable: config.harnessEntry === true && !sandbox.settings().enabled });
  const { payload, syncWeComLead, withLeadRefresh, wecomWorker, importWeCom, changeWeComLifecycle } = leadServices;
  const intake = createIntake({ storage, readSyncConfig, leads: leadServices, directory: accounts.directory, fetchImpl, now });
  const intakeStatus = () => ({ uploads: leadServices.intakeStatus(), callbacks: intake.status() });
  function signedCallback(path) {
    const route = path === feishuCardPath && readSyncConfig().notify?.cardCallback?.enabled === true
      ? { methods: ['POST'], fetch: cardCallback } : intake.route(path);
    if (route) return { ...route, async fetch(request) {
      try {
        if (storage.readOnly) throw storage.unavailable();
        return await route.fetch(request);
      }
      catch (error) {
        if (!error.status) logger.error('[sales-inbox] 回调处理失败', error.code || error.name);
        return reply(error.status ?? 500, { error: error.status ? error.message : '回调暂时无法处理' });
      }
    } };
  }

  const archive = createArchiveServices({ storage, localChatSources, localWeCom, archiveHome, fetchImpl });
  const connections = createConnectionRoutes({ configView, load, checkFeishu, notices, intakeStatus, notifySettings, customerAnalysis,
    collectionEmployees, readSyncConfig, writeSyncConfig, restartSyncDaemon, ensureSyncDaemon, payload, fetchImpl, archiveHome, workerHome,
    workerPort: config.workerPort, workerLogStatus: config.harnessEntry === false ? daemon.logStatus : undefined });
  const teamRoutes = createTeamRoutes({ home: HERE, salesTeam, wecomLogin, desktopOnboarding, harnessEntry: config.harnessEntry });
  const accountsRoute = createAccountsRoute({
    accounts, gatewayConfig, feishuLogin, wecomLoginConfig, companyIdentity, readOnlyResponse, readSyncConfig, storage, settings,
  });
  const workspaceAsset = (file, type) => () => new Response(readFileSync(join(HERE, file)), {
    headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
  const handlers = new Map([
    ['/api/sales/knowledge', async () => {
      const headers = { 'Cache-Control': 'no-store' };
      try {
        return Response.json(await loadSalesKnowledge(), { headers });
      } catch (error) {
        return Response.json({
          error: error instanceof RequestError || error instanceof FeishuApiError ? error.message : '无法读取飞书知识库。',
        }, { status: 502, headers });
      }
    }],
    ...['session-info', 'setup', 'sandbox-log', 'ai-shadow', 'onboarding'].map(name =>
      ['/api/sales/' + name, request => r4.handle(name, request)]),
    ['/api/sales/entry-mode', () => Response.json({ mode: 'team' }, { headers: { 'cache-control': 'no-store' } })],
    ['/api/sales/daily', request => readOnlyResponse(request) || daily(request, 'manager')],
    ['/api/sales/chat-workspace', request => readOnlyResponse(request) || chatWorkspace(request, 'manager')],
    ['/api/sales/sales-accounts', accountsRoute.fetch],
    ['/api/sales/workspace.css', workspaceAsset('workspace.css', 'text/css; charset=utf-8')],
    ['/api/sales/workspace.js', workspaceAsset('workspace.js', 'text/javascript; charset=utf-8')],
    ...leadServices.routes.map(route => [route.path, route.fetch]),
    ['/api/sales/transcribe', request => config.transcribe && !sandbox.settings().enabled
      ? readOnlyResponse(request) || config.transcribe(request) : reply(503, { error: '当前运行方式不支持录音转写' })],
    ...archive.routes,
    ...connections.routes,
    ['/sales/api/lead', createLeadCallback({ load, payload, wecomWorker, importWeCom, changeWeComLifecycle,
      wecomMember: lead => accounts.directory?.get(lead.wecomOwnerId ?? lead.owner?.id)?.wecom_user_id ?? lead.wecom.memberId,
      withLeadRefresh, collectLeadChanges: archive.collectLeadChanges, syncWeComLead, analyzeLeads, readMessages, hasModel,
      customerAnalysis, repairEnvironment, connections, archive, logger, now })],
    ['/sales/team', teamRoutes.handleSalesTeam],
    ['/sales/team-api', teamRoutes.handleSalesTeam],
    ['/sales/team-static', teamRoutes.handleSalesTeam],
    ['/sales/wecom-return', teamRoutes.receiveWecomLogin],
    [feishuCallbackPath, feishuLogin.callback || (() => reply(404, { error: '找不到此操作' }))],
    ['/sales/desktop/wecom-onboarding', teamRoutes.handleHostWeComOnboarding],
    ['/sales', request => {
      if (request.method !== 'GET') throw new RequestError(405, '只允许打开页面');
      return new Response(null, { status: 303, headers: {
        Location: config.harnessEntry ? '/#sales-mine' : '/sales/team', 'Cache-Control': 'no-store',
      } });
    }],
  ]);
  const routes = new Map(routeSpecs.map(spec => [spec.path, async request => {
    try {
      if (storage.readOnly && request && request.method !== 'GET' &&
          !['/api/sales/setup', '/api/sales/ai-shadow'].includes(spec.path) &&
          !(spec.path === '/sales/team-api' && /\/(?:setup|ai-shadow)$/.test(new URL(request.url).pathname))) throw storage.unavailable();
      return await handlers.get(spec.path)(request);
    } catch (error) {
      const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
      if (!known) logger.error('[sales-inbox]', error);
      return reply(error.status ?? 500, { error: known ? error.message : '暂时无法读取或保存客资' });
    }
  }]));
  const scheduler = createScheduler([
    ['notifications', 15000, notices.tick, '工作台通知任务失败'],
    ['intake', 5000, async stopped => {
      await leadServices.retryIntake(stopped);
      await intake.tick(stopped);
    }, '企微进线任务失败'],
    ['daily-upload', 60000, daily.tick, '日报自动上传任务失败'],
    ['customer-analysis', 10000, analysisTick, '客户档案任务暂时无法处理'],
    ...(config.syncDaemon === false ? [] : [['wecom-sync', 15000, daemon.ensure, '企微同步器启动失败']]),
  ], { clock, logger });
  let active = false;
  function start() {
    if (active || storage.readOnly) return;
    if (config.prepareHost !== false && !sandbox.settings().enabled) {
      cleanupLegacyArchive(join(archiveHome, 'serverData', 'archive.db'), join(folder, 'legacy-simulation-backups'));
      try { ensureEnvironment(); } catch (error) { logger.error('[sales-inbox] 环境自检异常', error.message); }
    }
    daemon.start();
    scheduler.start();
    active = true;
  }
  function stop() {
    active = false;
    return Promise.all([scheduler.stop(), daemon.stop(), collectorRoutes.stop(), staffInstaller.stop()]);
  }
  function health() {
    return {
      storage: { status: storage.readOnly ? 'read-only' : 'ready' },
      scheduler: scheduler.health(),
      wecomSync: daemon.health(),
      feishu: { mode: feishuTransport.status().mode, login: oauth ? 'oauth' : config.createFeishuLogin || getApp() ? 'scan' : 'unconfigured' },
      model: { configured: hasModel() },
    };
  }
  return { routes, start, stop, health, isWorker: wecomWorker, gatewayConfig, wecomLoginConfig, signedCallback, staffInstaller };
}
