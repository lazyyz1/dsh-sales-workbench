import { DatabaseSync } from 'node:sqlite';
import { hasPublisherAuthority, readNoticeReceipt } from '../modules/intake-master/store.mjs';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCaseDraft, generateStandaloneChatGrade, generateChatWorkspaceAnalysis, generateCustomerAnalysis, generateFollowupNotes, labelRecordingSpeakers, profileModel, readApiKey } from '../profile.mjs';
import { noContactPermission, readWeComSyncState as readSyncState } from '../status.mjs';
import { createChatWorkspace } from '../chat-workspace.mjs';
import { createLocalWeComChats } from '../local-wecom-chats.mjs';
import { createFeishuCardEvents } from '../store/feishu-card-events.mjs';
import { initializeWorkbench, WorkbenchStorageError } from '../store/index.mjs';
import { createCrmV2WriteHook } from '../modules/crm-v2/sync.mjs';
import { createCrmV2Migration } from '../modules/crm-v2/migrate.mjs';
import { projectionValue, withReadProjection, withReadProjectionSync } from '../store/projection.mjs';
import { cleanupLegacyArchive } from '../real-data-archive-cleanup.mjs';
import { createWindowsOnboarding } from '../setup/employee-harness/bridge.mjs';
import { createFeishuReplyKnowledge } from '../feishu-reply-knowledge.mjs';
import { FeishuApiError } from '../feishu-api.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { createSalesTeam } from '../sales-accounts.mjs';
import { createFeishuServices, resolveDailyTarget } from './feishu.mjs';
import { RequestError } from './request-error.mjs';
import { createWeComEnvironment } from './wecom-environment.mjs';
import { createAccountServices, createAccountsRoute } from './accounts.mjs';
import { createOfficeApi } from './office-api.mjs';
import { createLeadServices, createLeadCallback } from './leads.mjs';
import { createChatGrading } from '../chat-grading.mjs';
import { createAnalysisProjections, createAnalysisServices, analyzeLeads } from './analysis.mjs';
import { createDailyGroupNotice, createDailyService, createReportServices } from './reports.mjs';
import { createBusinessLines } from '../business-lines.mjs';
import { createNotificationServices } from './notifications.mjs';
import { createNewFriendNotices, newFriendRecordLink, newFriendReminder } from '../wecom-new-friend-notices.mjs';
import { createArchiveServices } from './archive.mjs';
import { createConnectionRoutes } from './connections.mjs';
import { createIntake } from './intake.mjs';
import { createCollectorDevices } from '../collector-devices.mjs';
import { createCollectorRoutes } from './collector-routes.mjs';
import { createFeishuCardCallback, feishuCardPath } from '../feishu-card-callback.mjs';
import { createFeishuEventCallback, feishuEventBodyLimit, feishuEventPath, isEmployeeDirectoryEvent } from '../feishu-event-callback.mjs';
import { createOffboarding, directoryEventPath, offboardingPlatforms } from './offboarding.mjs';
import { noticeCredentials, noticeLink } from '../feishu-notify.mjs';
import { visibleBotReply } from '../store/feishu-bot-events.mjs';
import { createNotificationMutes, retiredResponseAction } from '../store/notification-mutes.mjs';
import { createFeishuBot } from './feishu-bot.mjs';
import { readBotConfig } from './feishu-bot-config.mjs';
import { startAlertDeliveryLoop } from '../modules/evidence-guard/alert-delivery.mjs';
import { createRedlineFeishuDelivery } from '../modules/evidence-guard/redline-feishu-delivery.mjs';

import { createFeishuOAuth, feishuCallbackPath } from './feishu-oauth.mjs';
import { createMobileAuthRoutes } from '../modules/auth/mobile-auth-routes.mjs';
import { createMobileCustomersRoutes, mobileCustomersRouteSpec } from '../modules/mobile-api/customers-routes.mjs';
import { dealsRouteSpec } from '../modules/mobile-api/deals-route.mjs';
import { checkPromisesFromRedlines } from '../modules/merge/callbacks.mjs';
import { createMobileWecomRoutes } from '../modules/merge/wecom-routes.mjs';
import { createMobileEvidence } from '../modules/merge/evidence-services.mjs';
import { createEvidenceRoutes } from '../modules/merge/evidence-routes.mjs';
import { createMobileAiBudget } from '../modules/mobile-api/ai-budget.mjs';
import { createMomentsRoute, momentsRouteSpec } from '../modules/mobile-api/moments-routes.mjs';
import { coachRouteSpec, createCoachRoute } from '../modules/sidebar/coach-route.mjs';
import { createCoachModel } from '../modules/sidebar/coach-model.mjs';
import { withCustomerStreamAbort } from '../modules/sidebar/customer-streams.mjs';
import { createTeamRoutes } from './team.mjs';
import { runtimeCapabilities, hostArchiveDisabled } from './runtime-capabilities.mjs';
import { createWeComApiSync } from './wecom-api-sync.mjs';
import { createWeComDaemon } from './wecom-daemon.mjs';
import { acquireSchedulerLease, createScheduler } from './scheduler.mjs';
import { aiTableDefaults, createAiTableFill } from '../ai-table-fill.mjs';
import { legacyRetiredTable } from '../retired-tables.mjs';
import { createFeishuTargets } from './feishu-targets.mjs';
import { reply } from './http.mjs';
import { createHarnessAdminGate } from './harness-admin.mjs';
import { createDirectFollowupRunner } from '../followup-direct.mjs';
import { collectAfterCutoff, normalizeCollectorSettings } from '../collector/protocol.mjs';
import { dispatchPath, routeSpecs } from './routes.mjs';
import { createWorkbenchConfig, readLegacyConfig, readLegacyDeployment } from '../workbench-config.mjs';
import { createSandbox } from '../sandbox.mjs';
import { createAiShadow } from '../ai-shadow.mjs';
import { createSetup } from './setup.mjs';
import { createSalesFeishuLogin } from '../sales-feishu-login.mjs';
import { staffQrData } from './staff-qr.mjs';
import { createStaffInstaller } from '../setup/staff-installer.mjs';
import { createR4Routes } from './r4-routes.mjs';
import { createFollowupServices } from './followup.mjs';
import { actorContext, actorId, can, canAccessOwner, canReadOwner, canWriteOwner, withBrowserWrite } from './authorization.mjs';
import { createRecordings } from '../recordings.mjs';
import { createCloudTranscription } from '../cloud-transcription.mjs';
import { createPlatformRegistry } from '../platform/registry.mjs';
import { createHttpDepartmentManifest } from '../platform/department-http-provider.mjs';
import { salesManifest } from '../platform/sales.mjs';
import { staticAsset } from './http.mjs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { validWeComId } from '../wecom-leads.mjs';
import { publicHttpsOrigin, requestPeer } from './trusted-web.mjs';
import { createBusinessProfile, defaultBusinessProfile } from '../business-profile.mjs';
import { dateInTimezone, instantForDate } from '../business-clock.mjs';
import { createBehaviorQuality } from '../behavior-quality.mjs';
import { communicationSourcesByDate } from '../customer-evidence.mjs';
import { followRules, followStatus } from '../follow-status.mjs';
import { createCustomerDeals } from '../customer-deals.mjs';
import { createSalesWorkPulseBridge } from '../work-pulse-bridge/index.mjs';
import { salesFacts } from '../work-pulse-bridge/facts.mjs';
import { createPulseDevices } from '../work-pulse-bridge/devices.mjs';
import { DailyError } from '../sales-daily.mjs';
import { createIntakeHostSync, intakeEventsFetcher } from '../modules/intake-master/host-sync.mjs';
import { collectSalesBoardV2Signals } from '../platform/boss-board-v2-signals.mjs';
import { boardWindow, bossBoardPath, bossSalesPath, createBossBoard, salesBoardProjection } from '../platform/boss-board.mjs';
import { MOBILE_BEARER_PATTERN } from '../modules/shared/contracts.mjs';
import { createMobileSpaHandler } from '../modules/mobile-web/spa-handler.mjs';
import { createWeComContactApi } from '../wecom-contact-api.mjs';

import { buildFirstImportReport, createFirstBackfill } from '../first-backfill.mjs';
import { followupWorth } from '../customer-followup.mjs';

const HERE = fileURLToPath(new URL('../', import.meta.url));
const projectionReads = new Set([
  bossBoardPath, bossSalesPath, '/api/sales/boss-board', '/api/sales/chat-workspace', '/api/sales/daily',
  '/api/sales/followup', '/api/sales/knowledge', '/api/sales/lead', '/api/sales/setup', '/api/sales/session-info',
  ...['boss-board', 'boss-board-sales', 'chat', 'customers', 'daily', 'followup', 'knowledge', 'setup', 'session-info']
    .map(endpoint => '/sales/team-api/' + endpoint),
]);

export function createLegacyPublisherGuard(readSyncConfig, initial, defaultFile) {
  return (lead, target) => {
    const corpId = lead.wecom?.corpId;
    if (!corpId) return false;
    const current = readSyncConfig().intakeMaster ?? initial;
    if (current?.ownedCorpIds?.includes(corpId)) return true;
    const file = current?.dbFile ?? defaultFile;
    if (!file || !existsSync(file)) return false;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='publisher_authority'").get()) return false;
      return hasPublisherAuthority(db, corpId, target.chatId ?? JSON.stringify([target.base, target.table]));
    } finally { db.close(); }
  };
}

export function createWorkbenchCore({ dataDir: folder, config = {}, clock = globalThis, fetch: rawFetch = globalThis.fetch, logger = console } = {}) {
  if (!folder) throw new Error('DSH_SALES_LAB_DATA is required for the sales workbench');
  const sourceEnv = config.env || process.env;
  // 运维暂停：模型欠费等情况下停掉所有模型调用 / 日报（改 core.env 后重启生效，改回即恢复）
  const pauseAi = sourceEnv.DSH_SALES_PAUSE_AI === '1';
  const pauseDaily = sourceEnv.DSH_SALES_PAUSE_DAILY === '1';
  const capabilities = runtimeCapabilities({ config, platform: config.platform, readWorker: () => readSyncConfig(),
    companyIdentity: () => companyIdentity(), feishuAppId: () => feishu.appId(), feishuBotAllowed: () => botEditable() });
  const hostArchiveCollection = capabilities.hostArchiveCollection;
  const portraitAcceptance = existsSync(join(folder, 'portrait-acceptance.local'));
  const enablePurchases = true;
  const useHarnessModel = config.harnessEntry === true && sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1';
  const now = clock.now ? () => clock.now() : Date.now;
  const archiveHome = config.archiveHome || (!hostArchiveCollection || sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1' ? join(folder, 'archive') : join(HERE, 'archive'));
  const workerHome = config.workerHome || folder;
  const legacy = () => {
    const legacyHome = !config.workerHome && !existsSync(join(folder, 'wecom-sync.config.json')) ? HERE : workerHome;
    const values = readLegacyConfig({ folder, workerHome: legacyHome, env: sourceEnv, oauth: config.feishuOAuth,
      sandbox: config.sandbox, deployment: readLegacyDeployment(legacyHome),
      modelKey: readApiKey(sourceEnv, useHarnessModel) });
    if (storage.sqlite) values.dossier = storage.readFile('customer-dossier-target.json', values.dossier);
    return values;
  };
  mkdirSync(folder, { recursive: true });
  const storage = initializeWorkbench(folder, { requirePeople: true, log: (...args) => logger.error(...args) });
  // 旧入口写客户卡时同步 crmV2（迁移完成前只对已有 crmV2 的客户生效）
  if (!storage.readOnly) storage.setCustomerWriteHook(withCustomerStreamAbort(storage,
    createCrmV2WriteHook({ storage, now, log: (...args) => logger.error(...args) })));
  const deployment = Object.fromEntries([['gateway', config.gateway], ['oauth', config.feishuOAuth], ['feishuTargets', config.feishuTargets], ['company', config.company]]
    .filter(([, value]) => value !== undefined));
  let feishuBot;
  const settings = createWorkbenchConfig(folder, { env: sourceEnv, legacy, readOnly: storage.readOnly, storage, deployment,
    platform: hostArchiveCollection ? 'win32' : 'linux', onChange: sections => {
      if (sections.some(section => ['worker', 'sandbox', 'company', 'feishu', 'feishuTargets'].includes(section))) {
        withBrowserWrite(null, () => feishuBot?.reconcile());
      }
    } });
  const defaults = () => defaultBusinessProfile({ dailyCutoff: hostArchiveCollection ? undefined : '19:00', company: settings.get('company'), feishu: settings.get('feishu'), worker: settings.get('worker') });
  const profile = createBusinessProfile({ settings, storage, defaults, opportunities: () =>
    Object.entries(storage.readFile('sales-grade-suggestions.json', {})).flatMap(([leadId, row]) =>
      (row.purchases?.items || []).map(item => ({ leadId, opportunityId: item.id, name: item.name }))) });
  const readProfile = () => projectionValue([readProfile], profile.read);
  const tableSettings = new Map([
    ['DSH_SALES_FEISHU_LEADS_TABLE', 'leadsTable'], ['DSH_SALES_FEISHU_WECOM_REPORT_TABLE', 'wecomTable'],
    ['DSH_SALES_FEISHU_MASTER_TABLE', 'masterTable'], ['DSH_SALES_FEISHU_DAILY_TABLE', 'dailyTable'],
    ['DSH_SALES_FEISHU_FOCUS_TABLE', 'focusTable'],
  ]);
  const legacyEnv = new Proxy(settings.env, { get: (target, key) => {
    const field = tableSettings.get(key);
    const business = field && readProfile();
    return business?.revision > 1 && Object.hasOwn(business.feishu.tables, field) ? business.feishu.tables[field] : target[key];
  } });
  const feishuTargets = createFeishuTargets({
    readConfig: () => settings.get('feishuTargets'), tenantKey: () => settings.get('company')?.tenantKey,
    legacy: hostArchiveCollection, legacyEnv,
    legacyAi: () => {
      const legacyBase = legacyEnv.DSH_SALES_FEISHU_BASE_TOKEN;
      const table = legacyEnv.DSH_SALES_FEISHU_WECOM_REPORT_TABLE || settings.get('dossier')?.table;
      return Boolean(table && (legacyBase === aiTableDefaults.base || legacyRetiredTable(table).status === 'retired'));
    },
  });
  const { env } = feishuTargets;
  const dateFor = Object.assign(value => projectionValue([dateFor, value], () => dateInTimezone(value, profile.timezone())), {
    instant: (date, time) => instantForDate(date, time, profile.timezone()),
  });
  const autoPublish = () => readProfile().automation.autoPublishFeishuDossier;
  const sandbox = createSandbox({ readConfig: () => settings.get('sandbox'), storage, now, feishuReadOnly: portraitAcceptance });
  const botEditable = () => !portraitAcceptance && !storage.readOnly && !sandbox.settings().enabled;
  const ai = createAiShadow({ storage, now, logger, dateFor, limit: config.modelQuota, retries: 2, paused: () => pauseAi,
    alert: event => notices.modelPaused(event) });
  const fetchImpl = sandbox.guard(ai.wrapModel(rawFetch));
  const { ensureEnvironment, repairEnvironment: repairHost, readSyncConfig, writeSyncConfig, configView } =
    createWeComEnvironment({ home: workerHome, logger, archiveHome, settings, port: config.workerPort, ensureSyncDaemon: () => daemon.ensure() });
  const hostUnavailable = () => hostArchiveDisabled;
  const repairEnvironment = hostArchiveCollection ? repairHost : hostUnavailable;
  const residentSetting = () => settings.get('residentWeComIntake');
  function approvedIntake() {
    const approval = residentSetting();
    const configured = readSyncConfig();
    const reminder = configured.newFriendFeishu;
    return approval?.enabled === true && !sandbox.settings().enabled && !storage.readOnly &&
      approval.corpId === configured.corpId && approval.base === env.DSH_SALES_FEISHU_BASE_TOKEN &&
      approval.table === env.DSH_SALES_FEISHU_WECOM_REPORT_TABLE && approval.table === settings.get('dossier')?.table &&
      approval.chatId === reminder?.chatId && reminder?.enabled === true &&
      Number.isFinite(Date.parse(approval.since)) ? approval : null;
  }
  const intakeEnabled = () => residentSetting() ? Boolean(approvedIntake()) : !portraitAcceptance;
  const legacyDaemon = capabilities.wecomApiSync !== 'core';
  const daemon = legacyDaemon ? createWeComDaemon({ home: workerHome, script: join(HERE, 'wecom-sync.mjs'),
    readConfig: readSyncConfig, logger, enabled: capabilities.wecomApiSync === 'legacy-worker' && intakeEnabled(), port: config.workerPort,
    intakeSince: portraitAcceptance ? approvedIntake()?.since : undefined,
    pipeLogs: config.harnessEntry === false, dataDir: folder, env: sourceEnv }) : createWeComApiSync({
    storage, now, logger, fetchImpl, enabled: intakeEnabled,
    readConfig: () => {
      const worker = readSyncConfig();
      return { ...worker, intakeSince: approvedIntake()?.since ?? worker.intakeSince };
    },
    discoverMembers,
    listLeads: () => withReadProjectionSync(() => leadServices.wecomRows()),
    ingestNewCustomer: (...args) => leadServices.ingestNewCustomer(...args),
    applyLifecycle: (...args) => leadServices.applyLifecycle(...args),
  });
  const ensureSyncDaemon = daemon.ensure;
  function discoverMembers(corpId, members) {
    if (corpId !== readSyncConfig().corpId) throw new RequestError(409, '企微企业配置已变化');
    storage.transaction(() => {
      for (const member of members) {
        if (!member || typeof member !== 'object' || (member.name != null && typeof member.name !== 'string')) {
          throw new RequestError(400, '企微成员资料无效');
        }
        accounts.directory?.forWeCom(corpId, member.userId, member.name || member.userId);
      }
    });
  }
  const restartSyncDaemon = daemon.restart;
  const readWeComSyncState = () => legacyDaemon ? readSyncState(workerHome) : daemon.state();
  const { feishuConfig, wecomReportTable, feishuReportTables, feishuTransport, callFeishuCli, callFeishu, loadSalesKnowledge, sendFeishuGroupText } =
    createFeishuServices({ env, fetchImpl, now, sandbox, readProfile, targets: feishuTargets, allowCli: hostArchiveCollection });
  const automaticIntakeSandbox = createSandbox({ readConfig: () => settings.get('sandbox'), storage, now });
  const automaticIntakeFeishu = createFeishuServices({ env, now, targets: feishuTargets, allowCli: hostArchiveCollection, sandbox: automaticIntakeSandbox,
    fetchImpl: automaticIntakeSandbox.guard(rawFetch) });
  function requireIntakeApproval() {
    const approval = approvedIntake();
    if (!approval) throw new RequestError(409, '常驻进线的飞书表格或测试群与已确认配置不符');
    return approval;
  }
  const intakeOverrides = portraitAcceptance ? {
    preflight(destination, customer) {
      const approval = requireIntakeApproval();
      const lead = getLead(customer);
      if (destination?.[1] !== approval.table || lead?.wecom?.corpId !== approval.corpId ||
          !Number.isFinite(Date.parse(lead?.enteredAt)) || Date.parse(lead.enteredAt) < Date.parse(approval.since)) {
        throw new RequestError(409, '该客户或原表不在已确认的进线范围内');
      }
    },
    callFeishu(action, args, table) {
      const approval = requireIntakeApproval();
      if (table !== approval.table || !['+record-list', '+record-upsert'].includes(action)) {
        throw new RequestError(409, '常驻进线只可读取和更新已确认的客户原表');
      }
      return automaticIntakeFeishu.callFeishu(action, args, table);
    },
  } : undefined;
  const readOnlyResponse = request => storage.readOnly && request?.method !== 'GET'
    ? Response.json({ error: storage.unavailable().message }, { status: 503, headers: { 'cache-control': 'no-store' } }) : null;
  const load = ownerId => leadServices.load(ownerId);
  const getLead = id => leadServices.getLead(id);
  const updateLead = (id, mutate) => leadServices.updateLead(id, mutate);
  const peopleFor = (leads, options) => leadServices.peopleFor(leads, options);
  const projectCustomer = (lead, actor) => leadServices.projectCustomer(lead, actor);

  const dossierConfig = settings.get('dossier');
  const originalCustomers = () => Boolean(wecomReportTable() && dossierConfig?.table === wecomReportTable());
  const autoGradeEnabled = originalCustomers() && dossierConfig.autoGrade === true;
  const firstBackfill = createFirstBackfill({ storage, now, getLead, timezone: profile.timezone, config: config.firstBackfill, reconcile: batch => localWeCom.backfillEvidence(batch),
    deviceRecord: id => storage.doc('collector-devices').get(id),
    buildReport: batch => buildFirstImportReport(batch, { now, deviceName: devices.list(batch.person).find(d => d.id === batch.device)?.name,
      gradeFor: row => {
        const lead = getLead(row.id);
        return lead && !lead.wecom?.removed && lead.owner?.id === batch.person ? chatGrading.view(lead) : null;
      } }),
    onReadyForReview: batch => notices.firstBackfillReady(batch),
    onNoticeError: error => logger.warn('[sales-inbox] 首次整理验收通知未送达', error.code || error.name),
    processStep: organiseCustomer, canOrganise: batch => {
      const person = accounts.directory?.get(batch.person);
      return batch.tenant === companyIdentity()?.tenantKey && person?.status === 'active' &&
        person.feishu_tenant === batch.tenant && person.wecomAccounts.some(account => account.corpId === batch.corpId && account.userId === batch.userId);
    } });
  const batchFor = id => id && firstBackfill.get(companyIdentity()?.tenantKey, id);
  const activeBatchFor = lead => {
    const batch = lead.wecom?.memberId ? firstBackfill.get(companyIdentity()?.tenantKey, lead.owner?.id,
      { corpId: lead.wecom.corpId, userId: lead.wecom.memberId }) : batchFor(lead.owner?.id);
    return firstBackfill.active(batch) ? batch : null;
  };
  const activeBatchRow = lead => activeBatchFor(lead)?.rows.find(row => row.id === lead.id);
  const historyThrough = lead => {
    const batch = activeBatchFor(lead);
    return batch?.rows.some(row => row.id === lead.id) ? batch.cutoff : undefined;
  };
  const deferred = lead => Boolean(activeBatchRow(lead));
  function dailyCollection(person) {
    const tenant = companyIdentity()?.tenantKey;
    return projectionValue([dailyCollection, tenant], () => devices.evidence(tenant)).get(person);
  }
  function dailyAllowed(person, date) {
    if (pauseDaily) return false;
    const member = accounts.directory?.get(person);
    if (person?.startsWith('unclaimed-') || member?.sales_removed || ['disabled','dismissed','placeholder'].includes(member?.status)) return false;
    return firstBackfill.dailyAllowed(companyIdentity()?.tenantKey, person, date, dateFor,
      hostArchiveCollection, () => dailyCollection(person)?.paired === true);
  }
  const intakeFile = sourceEnv.INTAKE_DB_FILE || join(folder, 'intake-master.sqlite');
  const isManagedByIntakeMaster = createLegacyPublisherGuard(readSyncConfig, config.intakeMaster, intakeFile);
  const readExternalNoticeReceipt = config.readIntakeNoticeReceipt ?? ((lead, chatId) => {
    const file = (readSyncConfig().intakeMaster ?? config.intakeMaster)?.dbFile ?? intakeFile;
    if (!lead.wecom?.corpId || !existsSync(file)) return null;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='publish_receipts'").get()) return null;
      return readNoticeReceipt(db, lead.wecom.corpId, lead.wecom.externalId, chatId);
    } finally { db.close(); }
  });
  const isCollectorEnabled = () => readSyncConfig().collector?.enabled !== false;
  const localWeCom = createLocalWeComChats(folder, { isCollectorEnabled,
    storage, now, onClaimChanged: firstBackfill.claimChanged, trackDossier: true, corpId: () => readSyncConfig().corpId,
    leadBusy: id => leadServices.busy(id),
    coveragePeople: () => accounts.members().filter(row => row.feishu_tenant === companyIdentity()?.tenantKey ||
      (row.wecom_corp_id && row.wecom_corp_id === readSyncConfig().corpId)),
  });
  // Organisation and bridge workers share the same frozen evidence even if another source already supplied today's chats.
  const analysisMessages = lead => chatWorkspace.readMessages(lead, undefined, true, historyThrough(lead));
  const readMessages = lead => chatWorkspace.readMessages(lead);
  const readRecordings = lead => projectionValue([readRecordings, lead], () => recordings.rowsFor(lead));
  const analysisRecordings = lead => {
    const through = historyThrough(lead);
    const rows = readRecordings(lead);
    return through == null ? rows : rows.filter(row => Date.parse(row.occurredAt) <= through);
  };
  const analysisLead = id => {
    const lead = getLead(id);
    const through = lead && historyThrough(lead);
    // Keep ownership and permissions current; bound dated communication notes alongside chats.
    return through == null ? lead : { ...lead, events: (lead.events || []).filter(event =>
      event.type !== 'follow' || Date.parse(event.occurredAt || event.at) <= through) };
  };
  const apiKey = () => readApiKey(env, useHarnessModel);
  const hasModel = () => Boolean(apiKey());
  const modelOptions = () => ({ apiKey: apiKey(), fetchImpl, model: profileModel(env) });
  // 客户 SABC 评级：只看聊天记录，不依赖知识库和产品列表；云端未装采集助手的销售名下无聊天客户不判 C
  const chatGrading = createChatGrading({ storage, load: () => load().filter(lead => !deferred(lead)), getLead,
    readMessages: analysisMessages, readRecordings: analysisRecordings, hasModel, now, logger,
    classificationOf: lead => batchFor(lead.owner?.id)?.rows.find(row => row.id === lead.id)?.classification,
    hasChats: lead => hostArchiveCollection || Boolean(batchFor(lead.owner?.id)?.lastScanAt ||
      devices.list(lead.owner?.id).some(device => device.state !== 'revoked' && Number.isFinite(device.firstSuccessAt))),
    collectedThrough: lead => {
      const batch = lead.wecom?.memberId ? firstBackfill.get(companyIdentity()?.tenantKey, lead.owner?.id,
      { corpId: lead.wecom.corpId, userId: lead.wecom.memberId }) : batchFor(lead.owner?.id);
      return batch?.rows.some(row => row.id === lead.id && row.classification === 'collected') ? batch.cutoff : undefined;
    },
    syncUntil: (id, lead) => {
      const through = historyThrough(lead);
      const sync = followSync(id);
      const until = sync.gradeUntil;
      return through == null ? until : Math.min(through, until ?? Infinity);
    },
    deferStandalone: lead => {
      const job = localWeCom.dossierJob(lead.id);
      return customerAnalysis.isRunning(lead.id) || Boolean(job && !job.issue && /^(WECOM-|local-wecom-)/.test(lead.id));
    },
    generate: input => generateStandaloneChatGrade(input, modelOptions()) });
  const fieldVersion = originalCustomers() ? dossierConfig.fieldsVersion || 'validated-original-columns-v1' : 'local-dossier-v1';
  const unifiedAnalysis = () => customerAnalysis;
  const { dossiers, gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews } =
    createAnalysisProjections({ folder, readMessages: analysisMessages, readRecordings: analysisRecordings, hasModel, unifiedAnalysis, ai, fieldVersion, portraitAcceptance, enablePurchases, dateFor,
      generateDossier: input => generateCustomerAnalysis(input, modelOptions()),
      readContext: (lead, persist) => chatWorkspace.readCustomerContext(lead, persist) });
  const desktopOnboarding = hostArchiveCollection ? createWindowsOnboarding(archiveHome) : hostUnavailable;
  const includeDailyLead = isMasterCustomer;
  let reports;
  function reportServices() {
    return projectionValue([reportServices], configureReportServices);
  }
  function configureReportServices() {
    const business = readProfile();
    const dailyTarget = feishuTargets.table('daily') || resolveDailyTarget({ base: feishuConfig.base, url: feishuConfig.url, dailyTable: feishuReportTables.daily.id,
      dailyBase: env.DSH_SALES_FEISHU_DAILY_BASE, dailyUrl: env.DSH_SALES_FEISHU_DAILY_URL });
    const masterTarget = feishuTargets.table(originalCustomers() ? 'wecom' : 'master');
    const wecomTarget = feishuTargets.table('wecom');
    const key = JSON.stringify([masterTarget, wecomTarget, companyIdentity()?.tenantKey, feishuConfig.base, feishuConfig.url, wecomReportTable(), env.DSH_SALES_FEISHU_MASTER_TABLE,
      dailyTarget, env.DSH_SALES_FEISHU_DAILY_BASE, env.DSH_SALES_FEISHU_DAILY_URL, business.feishu.dailyFields,
      business.feishu.masterFields, business.timezone]);
    if (reports?.key !== key) reports = { key, ...createReportServices({
      attachmentTenant: companyIdentity()?.tenantKey,
      gradeView: portraitAcceptance ? undefined : chatGrading.view, folder, originalCustomers: originalCustomers(), wecomReportTable: wecomReportTable(), feishuConfig,
      feishuTransport, storage, dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions, callFeishu, getLead, readMessages, env, sandbox, unifiedAnalysis, intakeOverrides,
      business, dateFor, dailyTarget, masterTarget, wecomTarget, targets: feishuTargets, dailyExtras, atDate: business.timezone === 'Asia/Shanghai' ? undefined : date => instantForDate(date, '00:00', business.timezone),
    }) };
    return reports;
  }
  const aiTableOnly = () => !feishuTargets.legacyEnabled() && !feishuTargets.table('master') &&
    !feishuTargets.table('wecom') && Boolean(feishuTargets.aiTable());
  const masterConfigured = () => reportServices().masterConfigured || aiTableOnly();
  const checkFeishu = async () => ({ ...await reportServices().checkFeishu(), aiTableOnly: aiTableOnly() });
  let followup;
  const customerMaster = new Proxy({}, {
    get: (_, key) => {
      const target = reportServices().customerMaster;
      if (aiTableOnly()) {
        if (key === 'view') return lead => aiCustomerView(target, lead);
        if (key === 'preview') return async id => {
          const url = await aiTable.lookupUrl(id);
          return { id, linked: Boolean(url), url, changes: [], protected: [] };
        };
        if (key === 'upload') return async id => {
          const url = await ensureAiRow(id);
          return aiCustomerView(target, getLead(id), url);
        };
      }
      if (key !== 'upload') return target[key];
      return async id => {
        const result = await target.upload(id);
        void followup?.syncLinkBackfill?.(id).catch(() => {});
        return result;
      };
    },
  });
  const dailyUpload = new Proxy({}, { get: (_, key) => reportServices().dailyUpload[key] });
  const officeConfig = config.office || ((config.cloud || sourceEnv.DSH_OFFICE_DOMAIN || sourceEnv.DSH_HARNESS_PUBLIC_ORIGIN ||
    sourceEnv.DSH_OFFICE_PUBLIC_ORIGIN || sourceEnv.DSH_OFFICE_PUBLIC_HOST || sourceEnv.HR_WORKBENCH_PUBLIC_ORIGIN) ? {} : undefined);
  const { accounts, wecomLogin, wecomLoginConfig, companyIdentity, localChatSources, gatewayConfig } =
    createAccountServices({ folder, storage, readSyncConfig, settings,
      office: officeConfig, publish: (...args) => platform.context('sales').publish(...args),
      disableGateway: sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1', fetchImpl, now });
  const dismissedMembers = () => accounts.members({ includeDismissed: true, includePlaceholders: true })
    .filter(person => person.sales_removed || ['disabled','dismissed','placeholder'].includes(person.status));
  const notificationLeads = () => {
    const excluded = new Set(dismissedMembers().map(person => person.id));
    return load().filter(lead => !lead.owner?.id?.startsWith('unclaimed-') && !excluded.has(lead.owner?.id));
  };
  function contactPermissionWarnings(at) {
    const corpId = readSyncConfig().corpId;
    const excluded = new Set(dismissedMembers().flatMap(person => accounts.directory.wecomAccounts(person.id, { includeUnbound: true }).filter(account => account.corpId === corpId).map(account => account.userId)));
    return noContactPermission(readWeComSyncState(), at).filter(row => !excluded.has(row.memberId));
  }
  const speakerModelFetch = ai.wrapModel(sandbox.guard(rawFetch), { attempts: 1, timeoutMs: 45000 });
  const recordings = createRecordings({ storage, folder, getLead, now,
    tenantFor: lead => lead.tenantKey ?? companyIdentity()?.tenantKey,
    canWrite: () => !portraitAcceptance && !sandbox.settings().enabled,
    transcribe: config.transcribe, bridge: config.audioBridge,
    cloud: createCloudTranscription(config.audioAsr, fetchImpl),
    diarize({ row, lead, transcript }, signal) {
      if (sandbox.settings().enabled) return null;
      const key = apiKey();
      if (!key) return null;
      const salesName = row.businessOwner && (accounts.directory.get(row.businessOwner)?.name ??
        (row.businessOwner === lead.owner?.id ? lead.owner?.name : undefined));
      return labelRecordingSpeakers({ ...transcript, duration: row.duration, salesName,
        customerName: lead.name }, { apiKey: key, model: profileModel(env), fetchImpl: speakerModelFetch, signal });
    },
    onEvidence: (row, db) => localWeCom.queueDossier(row.customerId, db),
  });
  const loadFeishuReplyKnowledge = createFeishuReplyKnowledge(callFeishuCli, env, readProfile, now, feishuTargets);
  const mobileTenant = () => companyIdentity()?.tenantKey;
  const grayscaleOpenIds = (sourceEnv.DSH_SALES_REDLINE_FEISHU_OPEN_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean);
  const redlineAppId = grayscaleOpenIds.length ? env.DSH_SALES_FEISHU_APP_ID?.trim() : null;
  function reviewerActor(tenantKey, appId, openId) {
    if (!appId || appId !== redlineAppId || tenantKey !== mobileTenant()) return null;
    const person = accounts.directory?.resolvePerson({ feishuTenant: tenantKey, feishuAppId: appId, feishuOpenId: openId });
    if (person?.status !== 'active' || person.sales_removed || person.feishu_tenant !== tenantKey) return null;
    const teamsFor = id => accounts.directory.access(id).teamIds;
    const actor = actorContext(person.id, accounts.rolesFor(person), null, { tenantId: tenantKey, teamIds: teamsFor(person.id), teamsFor });
    return can(actor, 'quality:review') ? actor : null;
  }
  function redlineCustomerOwner(alert) {
    const lead = storage.getCustomer(alert.customerId)?.body;
    const ownerId = lead?.owner?.id;
    if (!ownerId || lead.wecom?.corpId !== alert.corpId) return null;
    const tenant = lead.tenantKey ?? accounts.directory?.get(ownerId)?.feishu_tenant;
    return tenant === alert.tenantKey ? ownerId : null;
  }
  const redlineDelivery = grayscaleOpenIds.length ? createRedlineFeishuDelivery({
    feishuApi: feishuTransport.application(), grayscaleOpenIds, logger,
    resolveReviewers(alert) {
      const owner = redlineCustomerOwner(alert);
      if (!owner) return [];
      return grayscaleOpenIds.filter(openId => {
        const actor = reviewerActor(alert.tenantKey, redlineAppId, openId);
        return actor && canAccessOwner(actor, owner, 'quality:review');
      });
    },
  }) : null;
  const configuredDelivery = redlineDelivery?.isEnabled ? redlineDelivery : null;
  const onRedlineAlert = config.redlineOnAlert ?? configuredDelivery?.onAlert;
  const mobileEvidence = createMobileEvidence({ storage, folder, tenantKey: mobileTenant, now, screenshotVlm: config.screenshotVlm,
    mobileAi: config.mobileAi, modelOptions, fetchImpl: rawFetch, ai, sandbox,
    queueDossier: (id, db) => localWeCom.queueDossier(id, db, true), onRedlineAlert,
    reviewOwnerForCard: configuredDelivery && redlineCustomerOwner,
    onRedlineResolve: config.redlineOnResolve ?? configuredDelivery?.onResolve });
  const chatWorkspace = createChatWorkspace({
    screenshotMessages: mobileEvidence.screenshotMessages,
    folder,
    archivePath: hostArchiveCollection ? join(archiveHome, 'serverData', 'archive.db') : undefined,
    localChatSources,
    localWeCom,
    loadLeads: load,
    getLead: id => {
      const lead = leadServices.getLead(id, { direct: true });
      return lead && leadServices.withOwnerName(lead);
    },
    findMember: id => accounts?.mappedMembers(wecomLoginConfig().corpId).find(person => person.id === id),
    loadFeishuReplyKnowledge,
    dossierFor: dossiers.view, gradeOf: lead => chatGrading.view(lead).grade, gradeView: lead => chatGrading.view(lead), unifiedAnalysis, queueAnalysis: portraitAcceptance ? undefined : localWeCom.queueDossier,
    generateCaseDraft: input => generateCaseDraft(input, modelOptions()),
    generate: input => generateChatWorkspaceAnalysis(input, modelOptions()),
  });
  const quality = createBehaviorQuality({ storage, profile: readProfile, now, getLead,
    currentEvidence: lead => [...communicationSourcesByDate(lead, dateFor, readMessages, readRecordings).values()].flat(),
    send: (row, card) => feishu.send(row, card), nameFor: id => accounts.directory?.get(id)?.name,
    onSendError: error => logger.warn('[sales-inbox] 行为质检预警待重试', error.code || error.name),
    workbenchUrl: () => workbenchOrigin() || readSyncConfig().notify?.workbenchUrl });
  // 成交记录：AI 发现「可能成交」、销售确认或直接登记；算进日报、客户状态、飞书总表
  const deals = createCustomerDeals({ storage, now, dateFor, ErrorType: DailyError });
  const { customerAnalysis, tick: analysisTick } = createAnalysisServices({
    storage, deals, logger,
    folder, readMessages: analysisMessages, readRecordings: analysisRecordings, chatWorkspace, historyThrough, getLead: analysisLead, localWeCom, fieldVersion, hasModel, profileModel: () => profileModel(env), generateCustomerAnalysis: input => generateCustomerAnalysis(input, modelOptions()),
    dossiers, originalCustomers, customerMaster, now, ai, chatGrading: portraitAcceptance ? undefined : chatGrading, deferredIds: firstBackfill.deferredIds, portraitAcceptance, enablePurchases, readProfile, quality, dateFor, autoPublish,
  });
  // crmV2 存量迁移：只由脚本或管理员显式触发，核心启动时不自动跑
  const crmV2Migration = createCrmV2Migration({ storage, now, contextFor: id => {
    const lead = getLead(id);
    if (!lead) return null;
    let facts = null, outcome = null;
    try { facts = chatWorkspace.customerFacts(lead); } catch { facts = null; }
    try { outcome = unifiedAnalysis()?.latest(lead)?.portrait?.card?.outcome || null; } catch { outcome = null; }
    return { lead, chatGrade: chatGrading.view(lead), confirmedDeal: deals.latestConfirmed(id), outcome,
      outcomeStatus: outcome?.state === 'won' ? deals.evidenceMatch(id, outcome)?.status : undefined,
      purchase: gradeSuggestions?.rating?.(lead) || undefined,
      firstOutgoingAt: facts?.firstOutgoingAt || undefined, lastIncomingAt: facts?.lastIncomingAt || undefined };
  } });
  // 等级统一用聊天评级（chat-sabc-v1，AI 优先、人工可改）：日报「手上SA级客户」、催跟提醒、一户一档都看这一个
  const gradeOf = lead => chatGrading.view(lead).grade;
  const dailyExtras = person => projectionValue([dailyExtras, person.id], () => ({
    pipeline: load().filter(lead => lead.owner?.id === person.id && !lead.wecom?.removed && /^[SA]$/.test(gradeOf(lead)) &&
      followStatusOf(lead).queueStatus !== 'closed').length,
  }));
  // 跟进状态自动识别用：每位销售的聊天同步到了哪一刻（一分钟缓存一次）
  let followSyncCache = { at: 0, latest: new Map(), fresh: new Map() };
  function followSync(ownerId) {
    if (Date.now() - followSyncCache.at > 60000) {
      let rows = [];
      try { rows = collectionEmployees(true); } catch { rows = []; }
      let latest = new Map();
      try { latest = localWeCom.ownerLatest(); } catch { latest = new Map(); }
      followSyncCache = { at: Date.now(), latest, fresh: new Map(rows.map(row => [row.ownerId, row])) };
    }
    const collector = followSyncCache.fresh.get(ownerId);
    const state = collector?.freshness;
    const fresh = state === 'fresh' || state === 'off-hours';
    const last = followSyncCache.latest.get(ownerId);
    // A heartbeat or an off-hours window cannot prove a silent day. Use the verified
    // archive horizon when available, including for owners with only phone evidence.
    let gradeUntil = collector?.evidenceCutoffAt;
    if (!Number.isFinite(gradeUntil) && state !== 'fresh') gradeUntil = last ?? (collector && (collector.lastSuccessAt ?? 0));
    return { fresh, ever: Boolean(state) || Number.isFinite(last), until: fresh ? undefined : last, gradeUntil };
  }
  function followStatusOf(lead, facts) {
    let outcome = null;
    try { outcome = unifiedAnalysis()?.latest(lead)?.portrait?.card?.outcome || null; } catch { outcome = null; }
    return followStatus({ lead, facts: facts || chatWorkspace.customerFacts(lead), outcome, sync: followSync(lead.owner?.id), deal: deals.latestConfirmed(lead.id),
      outcomeStatus: outcome?.state === 'won' ? deals.evidenceMatch(lead.id, outcome)?.status : undefined,
      rules: followRules(readProfile()), now: now() });
  }
  // 老板关注雷达：跟钱和客户有关的事、没登录的人、企微权限（看板另外再加按人统计的提醒）
  function bossRadar(scoped, restrictWarnings = false) {
    const DAY = 86400000;
    const at = now();
    const days = ms => Math.max(1, Math.floor(ms / DAY));
    const customers = [];
    for (const row of deals.pending(scoped)) {
      customers.push({ kind: 'deal', personId: row.ownerId, customerId: row.customerId, watermark: row.evidenceId || row.at || '', order: 0,
        label: '可能成交了：' + row.customerName + (row.quote ? '，客户说「' + row.quote.slice(0, 24) + '」' : '') + '，' + (row.ownerName || '负责人') + ' 还没确认' });
    }
    for (const lead of load()) {
      if (!scoped(lead.owner?.id) || lead.wecom?.removed) continue;
      let facts = null;
      let follow = null;
      try { facts = chatWorkspace.customerFacts(lead); follow = followStatusOf(lead, facts); } catch { continue; }
      if (!follow || follow.queueStatus === 'closed') continue;
      const sync = followSync(lead.owner?.id);
      const until = Number.isFinite(sync.until) ? Math.min(sync.until, at) : at;
      const lastIn = Date.parse(facts.lastIncomingAt);
      const lastOut = Date.parse(facts.lastOutgoingAt);
      const owner = lead.owner?.name || '负责人';
      const grade = gradeOf(lead);
      const last = Math.max(Number.isFinite(lastIn) ? lastIn : 0, Number.isFinite(lastOut) ? lastOut : 0);
      if (/^[SA]$/.test(grade) && last && until - last > 2 * DAY) {
        customers.push({ kind: 'cold', personId: lead.owner?.id, customerId: lead.id, watermark: new Date(last).toISOString(), order: 2,
          label: grade + ' 级客户 ' + lead.name + ' 已经 ' + days(until - last) + ' 天没人跟（' + owner + '）' });
      }
    }
    customers.sort((a, b) => a.order - b.order);
    const members = accounts.members().filter(row => row.feishu_tenant === companyIdentity()?.tenantKey || row.status === 'pending-login');
    const pendingLogin = members.filter(row => row.status === 'pending-login' && scoped(row.id)).map(row => row.name);
    const names = new Map(accounts.members().filter(row => !restrictWarnings || scoped(row.id))
      .flatMap(row => row.wecomAccounts.filter(account => account.corpId === readSyncConfig().corpId).map(account => [account.userId, account.name || row.name])));
    let denied = [];
    // 企微账号编号换成名字：先看工作台人员，再看企微同步记下的显示名；认不出的合成「另外 N 个账号」
    const wecomNames = storage.doc('wecom-member-names');
    let unknown = 0;
    try {
      denied = contactPermissionWarnings(at).flatMap(row => {
        if (restrictWarnings && !names.has(row.memberId)) return [];
        const name = names.get(row.memberId) || wecomNames.get(row.memberId);
        if (typeof name === 'string' && name) return [name];
        if (!/^[0-9a-f]{16,}$/i.test(row.memberId)) return ['企微账号 ' + row.memberId];
        unknown += 1;
        return [];
      });
    } catch { denied = []; }
    if (unknown) denied.push('另外 ' + unknown + ' 个企微账号');
    return { customers: customers.slice(0, 40), pendingLogin, denied };
  }
  // 每天按目标配置的时间由 DeepSeek Harness 填写飞书「客户跟进总表」
  const aiTable = createAiTableFill({ isManagedByIntakeMaster, folder, deferred, load: () => load(), analysis: customerAnalysis, readMessages: analysisMessages, readRecordings: analysisRecordings, gradeView: lead => chatGrading.view(lead),
    settings: feishuTargets.aiTable, feishu: () => feishuTransport.application(), hasModel, now, dateFor, logger,
    followStatusOf: lead => followStatusOf(lead, chatWorkspace.customerFacts(lead, undefined, historyThrough(lead))), deals,
    followupUrls: () => new Map(storage.doc('customer-followup-bindings').entries().filter(([, value]) => value?.url).map(([key, value]) => [key.split('|')[0], value.url])),
    timezoneClock: at => new Intl.DateTimeFormat('en-GB', { timeZone: profile.timezone(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at) });
  function aiCustomerView(master, lead, url = aiTable.recordUrl(lead.id)) {
    return { ...master.view(lead), configured: true, tableName: '客户跟进总表', url, syncState: url ? 'synced' : 'not-uploaded',
      receipt: url ? { url, target: url, recordId: new URL(url).searchParams.get('record') } : null };
  }
  async function ensureAiRow(id) {
    if (!aiTable.recordUrl(id)) await aiTable.basics(undefined, id);
    const url = aiTable.recordUrl(id);
    if (!url) throw new RequestError(503, '客户跟进总表还没建好这位客户的行，稍后重试');
    return url;
  }
  async function uploadNewCustomer(id) {
    const reports = reportServices();
    if (reports.masterConfigured || !feishuTargets.aiTable()) return reports.intakeMaster.upload(id);
    return ensureAiRow(id);
  }
  const releasePublicKey = sourceEnv.DSH_SALES_COLLECTOR_RELEASE_PUBLIC_KEY;
  const devices = createCollectorDevices({ storage, firstBackfill, directory: accounts.directory, tenant: () => companyIdentity()?.tenantKey,
    corpId: () => readSyncConfig().corpId, publicOrigin: () => gatewayConfig()?.origin?.origin,
    publicTls: () => staffInstaller.tls() ?? (releasePublicKey && !gatewayConfig()?.peers ? { mode: 'public' } : undefined),
    approvedWeComVersions: () => normalizeCollectorSettings(readSyncConfig()).approvedWeComVersions,
    releaseDir: join(folder, 'collector-release'), releasePublicKey,
    requireSigned: capabilities.collector.requireSignedRelease, now });
  const staffInstaller = createStaffInstaller({ gatewayConfig, release: devices.release, readRelease: devices.readRelease,
    downloadStatus: devices.downloadStatus, logger });
  const businessLines = createBusinessLines({ storage, readSyncConfig });
  const notifyDaily = createDailyGroupNotice({ storage, dailyAllowed, readSyncConfig, now, logger, groupTarget: feishuTargets.group,
    routeChat: businessLines.chatFor,
    sendFeishuGroupText: args => sendFeishuGroupText(args, feishu.application) });
  const daily = createDailyService({ dailyAllowed, deals, notifyDaily, load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer, readRecordings,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
    localWeCom, leadBusy: id => leadServices.busy(id), readSyncConfig, uploadConfigured: () => reportServices().dailyConfigured,
    now, logger, ai,
    portraitAcceptance, readProfile, dateFor, uploadTargetVersion: () => reportServices().key,
    collectionFor: dailyCollection, gradeOf });
  const mutes = createNotificationMutes();
  const retiredConfirmation = { confirm: retiredResponseAction };
  const pulseDevices = config.workPulseBridge && createPulseDevices({ storage, now });
  const { collectionStatus, collectionEmployees, notices, feishu, notifySettings } = createNotificationServices({ gradeOf,
    workPulseDevices: pulseDevices?.devices,
    folder, companyIdentity, readSyncConfig, writeSyncConfig, accounts, load: notificationLeads,
    getLead: id => {
      const lead = getLead(id);
      return lead && !['disabled', 'dismissed', 'placeholder'].includes(accounts.directory?.get(lead.owner?.id)?.status) ? lead : undefined;
    }, peopleFor,
    includeDailyLead, daily: pauseDaily ? { ...daily, reviewRows: () => [], overdueRows: () => [] } : daily, readWeComSyncState, gatewayConfig, env, now, fetchImpl, deviceCollection: devices.evidence,
    collectorCircuitAlerts: () => devices.circuitAlerts(companyIdentity()?.tenantKey), sandbox,
    readRating: gradeSuggestions.rating, groupTarget: feishuTargets.group, bot: () => feishuBot,
  });
  const cardCallback = createFeishuCardCallback({ readConfig: readSyncConfig, appId: feishu.appId,
    onRedlineResolve: configuredDelivery && (cmd => {
      const actor = reviewerActor(cmd.tenantKey, cmd.appId, cmd.operatorOpenId);
      if (!actor) throw new RequestError(403, '无权处理该红线告警', { code: 'FORBIDDEN_SCOPE' });
      return storage.read(db => mobileEvidence.services(db).redline.resolveAlert({ actor, tenantKey: cmd.tenantKey,
        alertId: cmd.alertId, expectedVersion: cmd.expectedVersion, expectedEvidenceVersion: cmd.expectedEvidenceVersion,
        action: cmd.decision, messageId: cmd.messageId }));
    }),
    companyIdentity, directory: accounts.directory, receiptFor: notices.cardReceipt, confirm: retiredConfirmation.confirm, confirmFollowup: retiredConfirmation.confirm,
    processEvent: createFeishuCardEvents(storage, logger), requireEventId: !hostArchiveCollection, now });
  const workbenchOrigin = () => gatewayConfig()?.origin.origin ||
    publicHttpsOrigin(config.publicOrigin || settings.get('feishu')?.publicOrigin);
  feishuBot = createFeishuBot({ gradeOf, storage, mutes, accounts, load, getLead, firstResponse: retiredConfirmation, followupResponse: retiredConfirmation, notices,
    daily, collection: () => collectionEmployees(true), onCard: payload => cardCallback.handleWs(payload),
    onDirectory: payload => offboarding.feishuEvent(payload),
    loginUrl: () => { const origin = workbenchOrigin(); return origin ? origin + '/sales' : ''; },
    readConfig() {
      const { notify, corpId } = readSyncConfig();
      const chatIds = [feishuTargets.group('notifications', notify?.feishu?.chatId), feishuTargets.group('daily', notify?.feishu?.dailyChatId)];
      return { ...readBotConfig(notify, { credentials: noticeCredentials(notify, env), tenant: companyIdentity()?.tenantKey, chatIds, env }), corpId };
    },
    isSandbox: () => sandbox.settings().enabled, editable: botEditable, dateFor, timezone: profile.timezone, ai, apiKey,
    replyMessage: (id, options) => feishu.application().replyMessage(id, {
      ...options, text: visibleBotReply(options.text),
    }), modelFetch: sandbox.guard(rawFetch),
    fetchImpl, WebSocketImpl: config.feishuWebSocket, now, logger,
    clock: typeof clock.setTimeout === 'function' && typeof clock.clearTimeout === 'function' ? clock : globalThis,
  });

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
  const setup = createSetup({ config: settings, storage, sandbox, fetchImpl, gatewayConfig, staffInstaller, targets: feishuTargets, publicOrigin: config.publicOrigin,
    readSyncState: readWeComSyncState, accounts, wecomLoginConfig, notifySettings, notificationApplication: feishu.application, onWorkerChange: () => {
      if (active) void daemon.restart().catch(error => logger.warn('[sales-inbox] 同步器重启失败', error.code || error.name));
    }, loginReady: async () => Boolean(await feishuLogin.teamAppId()), model: () => profileModel(env), modelKey: apiKey,
    now, timeout: config.setupTimeoutMs });
  const separateLogin = Boolean(!oauth && config.createFeishuLogin && feishuLogin.configureTeamApp);
  const teamLogin = {
    async view() {
      const origin = workbenchOrigin();
      return { teamFeishuReady: Boolean(await feishuLogin.teamAppId() && companyIdentity()), separateLogin,
        loginUrl: origin ? new URL('/sales/team', origin).href : '/sales/team' };
    },
    async configure(body) {
      if (!separateLogin) throw new RequestError(409, '请在公司飞书设置中保存登录应用凭据');
      try { await feishuLogin.configureTeamApp(body.appId, body.appSecret); }
      catch (error) { throw new RequestError(400, error.message); }
      return { ok: true };
    },
  };
  const r4 = createR4Routes({ leadsFor: id => load(id), setup, sandbox, ai, devices, firstBackfill, staffInstaller, accounts, wecomLogin, storage, logger, profile, quality,
    teamMembers: () => accounts.members().filter(person => person.status !== 'disabled' && !person.sales_removed &&
      (person.feishu_tenant === companyIdentity()?.tenantKey || person.status === 'pending-login' && person.wecom_corp_id === readSyncConfig().corpId)),
    connectionStatus: () => connections.status(), connect: ensureSyncDaemon, teamLogin });
  followup = createFollowupServices({ storage, settings, accounts, getLead: analysisLead, readMessages: analysisMessages, readRecordings: analysisRecordings, dossiers, gradeSuggestions,
    appointmentReviews, feishuTransport, feishuConfig, originalCustomers, wecomReportTable, customerMaster,
    // 云端只有工作台、没有 Harness 也没接任务桥时，一户一档直接用工作台配置的模型来写
    harness: config.followupHarness || (!config.followupBridge ? createDirectFollowupRunner({ hasModel, model: () => profileModel(env),
      generate: input => generateFollowupNotes(input, modelOptions()) }) : undefined), canWrite: () => !portraitAcceptance && !sandbox.settings().enabled,
    isSandbox: () => sandbox.settings().enabled, folder, now, companyIdentity, accessTokenFor: feishuLogin.followupAccessToken,
    aiExecution: ai, autoPublish, workbenchOrigin, dateFor, env, targets: feishuTargets, deferred: lead => {
      const row = activeBatchRow(lead);
      return Boolean(row && row.steps.table?.status !== 'done');
    }, listLeads: () => load(), gradeFor: lead => chatGrading.view(lead).grade,
    analysisFor: lead => unifiedAnalysis()?.latest(lead) || null });
  // External work is bounded to one customer and one stage. The live intake path can
  // continue creating basic rows while a portrait or a follow-up document is generated.
  async function organiseCustomer(stage, lead, row, stopped) {
    const done = { status: 'done' };
    const wait = reason => ({ status: 'retry', reason });
    if (stage === 'grade') return chatGrading.backfill(lead, async () => {
      if (!row.steps.grade) {
        try { await customerAnalysis.analyze(lead, undefined, { historyBatches: 2, retryHistory: row.retryHistory }); }
        catch (error) { if (error.status !== 422) throw error; }
      }
      if (stopped()) throw new Error('等待重新核对归属');
    });
    if (stage === 'table') {
      if (stopped()) return wait('等待重新核对归属');
      await aiTable.basics(stopped, lead.id);
      const receipt = await aiTable.run({ onlyIds: [lead.id], reason: 'first-backfill', stopped });
      return receipt.written === 1 && !receipt.stopped && !receipt.failed?.length ? done : wait('等待客户跟进总表写入回执');
    }
    const messages = analysisMessages(lead);
    if (stage === 'portrait') {
      if (!messages.some(message => message.kind !== 'placeholder' && message.text?.trim()) &&
          !analysisRecordings(lead).some(item => item.state === 'ready' && !item.revokedAt)) return { status: 'skipped', reason: '暂无可分析的沟通内容' };
      if (!hasModel()) return { status: 'waiting-model', reason: '等待配置客户分析模型' };
      let portrait;
      try { portrait = await customerAnalysis.analyze(lead, undefined, { historyBatches: 2, retryHistory: row.retryHistory }); }
      catch (error) {
        if (error.status === 422) return { status: 'skipped', reason: '暂无可分析的沟通内容' };
        throw error;
      }
      const history = dossiers.coverage(lead);
      if (history.attempts >= 3 && history.state !== 'complete') {
        return { status: 'blocked', reason: '历史资料连续整理失败，请重新扫描后重试', retryMs: 3600000 };
      }
      if (history.state !== 'complete') return { status: 'retry', reason: '历史资料已整理 ' + history.done + '/' + history.total, retryMs: 10000 };
      const saved = customerAnalysis.latest(lead);
      return saved?.portrait && saved.signature === portrait?.signature ? done : wait('等待有效客户画像');
    }
    const previous = followup.view(lead.id, lead.owner.id);
    if (previous.sync?.synced) return done;
    if (previous.publicationBlock) return { status: 'skipped', reason: previous.publicationBlock };
    if (!autoPublish()) return { status: 'skipped', reason: '尚未启用飞书档案自动发布' };
    if (row.steps.portrait?.status === 'skipped') return { status: 'skipped', reason: row.steps.portrait.reason };
    const worth = followupWorth({ messages, recordings: analysisRecordings(lead), analysis: customerAnalysis.latest(lead), grade: gradeOf(lead) });
    if (!worth.ok) return worth.wait ? wait(worth.reason) : { status: 'skipped', reason: worth.reason };
    const task = followup.requestTask(lead.id, lead.owner.id, previous.task?.state === 'failed');
    if (task && !stopped()) await followup.tick({ id: task.id, stopped });
    const result = followup.view(lead.id, lead.owner.id);
    return result.sync?.synced ? done : wait(result.task?.issue || '等待一户一档发布回执');
  }
  function ownedLeadsFor(actor) {
    const id = actorId(actor);
    const self = typeof actor === 'string' ? id !== 'manager' : actor?.dataScope === 'SELF';
    return id ? load(self ? id : undefined)
      .filter(lead => isMasterCustomer(lead) && canReadOwner(actor, lead.owner?.id)) : [];
  }
  async function knowledge(actor) {
    try {
      const scope = actor ? { tenantId: actor.tenantId, personId: actor.realActorId, permission: 'knowledge:read',
        scope: actor.scopeOf?.('knowledge:read') ?? actor.dataScope, roles: actor.roles, teamIds: actor.teamIds }
        : { tenantId: companyIdentity()?.tenantKey, permission: 'knowledge:read', scope: 'trusted-harness' };
      return reply(200, await loadSalesKnowledge(scope));
    } catch (error) {
      return reply(502, { error: error instanceof RequestError || error instanceof FeishuApiError
        ? error.message : '无法读取飞书知识库。' });
    }
  }
  const collectorRoutes = createCollectorRoutes({ storage, devices, firstBackfill, localWeCom, ownedLeadsFor, readSyncConfig,
    dailyCutoff: hostArchiveCollection ? undefined : () => readProfile().daily.cutoff,
    now });
  const salesBoardProvider = { schemaVersion: 1, permission: 'sales:board:read', read(query, _context, _signal, actor) {
    const at = Date.parse(query.asOf);
    const excluded = new Set(dismissedMembers().map(person => person.id));
    const allowed = Array.isArray(query.personIds) ? new Set(query.personIds) : null;
    const dates = boardWindow(at, query.range, query.timezone).dates;
    const scoped = id => (!allowed || allowed.has(id)) && !id?.startsWith('unclaimed-') && !excluded.has(id) &&
      canAccessOwner(actor, id, 'sales:board:read') && canAccessOwner(actor, id, 'boss:board');
    const reviewAllowed = can(actor, 'quality:review');
    const v2Signals = collectSalesBoardV2Signals({ storage, tenantKey: companyIdentity()?.tenantKey, at, dates,
      allowedPersonIds: allowed, scoped, accounts, reviewAllowed,
      canReviewOwner: id => canAccessOwner(actor, id, 'quality:review') });
    const board = salesBoardProjection({ daily, v2Signals, allowedPersonIds: allowed, radar: scoped => bossRadar(scoped, allowed !== null), collection: () => collectionEmployees(true),
      circuitAlerts: () => devices.circuitAlerts(companyIdentity()?.tenantKey),
      handledRadar: () => storage.doc('boss-radar-handled').get(companyIdentity()?.tenantKey || 'default') || {},
      needsCollector: id => {
        const member = accounts.directory?.get(id);
        return !member || Boolean(member.wecom_user_id) || accounts.rolesFor(member).includes('sales_rep');
      },
      syncConfig: readSyncConfig(),
      quality: quality.summaries, profile: readProfile(), reviewAllowed,
      customerDetails: can(actor, 'customers:read'), at, dates, scoped });
    return { ...board, metrics: board.metrics.filter(metric => !metric.metricId.startsWith('sales.first_response.')) };
  } };
  const bossBoard = createBossBoard({ registry: () => platform, profile: readProfile, now,
    people: () => accounts.members().filter(row => row.status === 'active' && row.feishu_tenant === companyIdentity()?.tenantKey)
      .map(row => ({ personId: row.id, name: row.name,
        department: accounts.rolesFor(row).includes('sales_rep') ? 'sales' : null })) });
  const officeApp = () => getApp() || (oauth && { id: oauth.appId, secret: oauth.appSecret });
  const mobileLogin = createMobileAuthRoutes({ storage, accounts, companyIdentity, getApp: officeApp, fetchImpl, now,
    settings: { ...oauth, mobileRedirect: config.mobileFeishu?.redirect ?? oauth?.mobileRedirect } });
  const salesTeam = accounts && createSalesTeam({
    issuePcSession: mobileLogin.issuePcSession,
    accounts, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity, wecomLogin, secure: config.secure, followup, knowledge, recordings,
    readOnlyResponse, notifySettings, businessLines, transferCustomer: (session, body) => leadServices.transferCustomer(session, body),
    leadsFor: (actor, options) => leadServices.projectCustomers(ownedLeadsFor(actor), actor, options), ownedLeadsFor,
    customerById: (id, actor) => leadServices.projectCustomerById(leadServices.getLead(id, { direct: true }), actor),
    masterConfigured, aiTableOnly, collectionStatus, collectorRoutes, r4, transcriptionAvailable: !portraitAcceptance && !sandbox.settings().enabled,
    collectionFor: (id, tenant) => devices.evidence(tenant).get(id),
    enableSalesView: true, bossBoard, timezone: profile.timezone,
    notificationStatus: async () => ({ notifications: notices.status(), newFriendGroup: newFriends.status(),
      intake: intakeStatus(), analysisCalls: customerAnalysis.status(),
      noContactPermission: contactPermissionWarnings(now()),
      collectionEmployees: collectionEmployees(), feishu: await checkFeishu() }),
  });
  const leadServices = createLeadServices({ storage, lastScreenshotAt: mobileEvidence.lastScreenshotAt, dossierConfig, localWeCom, accounts, wecomLoginConfig, chatGrading,
    chatWorkspace, autoGradeEnabled, gradeSuggestions, masterConfigured, originalCustomers, dossiers, customerMaster,
    callFeishu, wecomReportTable, readSyncConfig, readOnlyResponse, companyIdentity,
    retired: table => feishuTargets.retired(feishuTargets.table('wecom')?.base || feishuConfig.base, table).status === 'retired',
    onIntake: () => portraitAcceptance ? undefined : notices.tick(), legacyWorker: legacyDaemon,
    publish: (...args) => platform.context('sales').publish(...args),
    uploadNewCustomer, aiTableOnly, ensureAiRow, autoPublish,
    portraitCard: lead => unifiedAnalysis()?.latest(lead)?.portrait?.card, followStatusOf,
    logger, now, sandbox, transcriptionAvailable: !portraitAcceptance && !sandbox.settings().enabled });
  const { payload, syncWeComLead, withLeadRefresh, importWeCom, changeWeComLifecycle } = leadServices;
  firstBackfill.migrate(storage.doc('collector-devices').entries().filter(([, row]) => row.tenant === companyIdentity()?.tenantKey &&
    accounts.directory?.get(row.personId)?.wecomAccounts.some(account => account.userId === row.userId && account.corpId === row.corpId)), id => accounts.directory?.get(id)?.name);
  const wecomWorker = request => legacyDaemon && leadServices.wecomWorker(request);
  const mobileCustomers = createMobileCustomersRoutes({ storage, lastScreenshotAt: mobileEvidence.lastScreenshotAt, mobileAuth: mobileLogin.mobileAuth, deals, now,
    customerFactsCompact: chatWorkspace.customerFactsCompact, checkPromises: config.checkPromises ?? checkPromisesFromRedlines });
  const resolveMobileActor = config.resolveMobileActor ?? (request => mobileLogin.mobileAuth(request, { sessionKind: 'boss_feishu' }).actor);
  const journal = config.createWorkJournal?.({ storage, accounts, feishuLogin, companyIdentity, officeConfig: config.office,
    readTargets: () => settings.get('feishuTargets'), feishuApp: officeApp, fetchImpl, modelKey: apiKey,
    clock: { now, date: dateFor, at: dateFor.instant, timezone: profile.timezone, cutoff: () => readProfile().daily.cutoff },
    canPublish: botEditable, logger });
  const platforms = offboardingPlatforms({ getApp: officeApp, readSyncConfig, fetchImpl, now, env: sourceEnv });
  if (config.resolveWeComCorpCredentials) {
    const defaultWeCom = platforms.wecom;
    const clients = new Map();
    platforms.wecom = corpId => {
      const credentials = config.resolveWeComCorpCredentials(corpId);
      if (!credentials) {
        clients.delete(corpId);
        return defaultWeCom(corpId);
      }
      if (!corpId || (credentials.corpId !== undefined && credentials.corpId !== corpId) ||
          typeof credentials.secret !== 'string' || !credentials.secret.trim()) throw new Error('未配置该企业的客户联系凭证');
      let client = clients.get(corpId);
      if (client?.secret !== credentials.secret) {
        client = { secret: credentials.secret, api: createWeComContactApi({ ...credentials, corpId }, { fetchImpl, now }) };
        clients.set(corpId, client);
      }
      return client.api;
    };
  }
  const offboarding = createOffboarding({ storage, accounts, settings, initialMode: config.offboarding?.wecomInherit,
    initialReconcileAt: config.offboarding?.reconcileAt,
    departments: config.office?.departments,
    now, timezone: profile.timezone, logger,
    tenant: () => companyIdentity()?.tenantKey, appId: () => officeApp()?.id,
    rolesFor: person => accounts.officeRolesFor(person, config.office),
    onEmploymentRevoked: journal?.revoke,
    platforms,
    publish: (...args) => platform.context('sales').publish(...args) });
  const directoryCallback = createFeishuEventCallback({ now, allowed: botEditable, ingest: payload => {
    if (isEmployeeDirectoryEvent(payload)) offboarding.feishuEvent(payload);
    else feishuBot.ingest(payload, 'callback');
  }, readConfig() {
    const notify = readSyncConfig().notify;
    const cfg = readBotConfig(notify, { env, tenant: companyIdentity()?.tenantKey, chatIds: [] });
    const app = officeApp();
    const callback = app?.callback || (oauth?.appId === app?.id && oauth?.callback);
    return { ...cfg, mode: 'callback', appId: app?.id,
      encryptKey: callback ? callback.encryptKey : cfg.encryptKey || notify?.cardCallback?.encryptKey,
      verificationToken: callback ? callback.verificationToken : cfg.verificationToken || notify?.cardCallback?.verificationToken };
  } });
  const intake = createIntake({ storage, readSyncConfig, leads: leadServices, directory: accounts.directory, offboarding, fetchImpl, now });
  const intakeStatus = () => ({ uploads: leadServices.intakeStatus(), callbacks: intake.status() });
  async function handleIntakeDirectoryEvent(request) {
    const secret = config.intakeMaster?.internalSecret ?? sourceEnv.DSH_SALES_INTAKE_INTERNAL_SECRET;
    const token = request.headers.get('x-dsh-intake-secret');
    const digest = value => createHash('sha256').update(value).digest();
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(requestPeer(request)) || !secret || !token ||
        !timingSafeEqual(digest(secret), digest(token))) return reply(403, { error: '禁止访问' });
    if (request.method !== 'POST') return reply(405, { error: '操作方式不支持' });
    const event = await request.json().catch(() => null);
    if (event?.eventType !== 'delete_user' || !validWeComId(event.corpId) || !validWeComId(event.userid) ||
        typeof event.eventId !== 'string' || !event.eventId.trim() || !Number.isSafeInteger(event.occurredAt) ||
        event.occurredAt <= 0) return reply(400, { error: '无效的离职事件' });
    offboarding.wecomDeleted({ corpId: event.corpId, memberId: event.userid, occurred: event.occurredAt, id: event.eventId });
    return reply(200, { ok: true, eventId: event.eventId });
  }
  function signedCallback(path) {
    const route = path === directoryEventPath
      ? botEditable() && { methods: ['POST'], bodyLimit: feishuEventBodyLimit, fetch: directoryCallback }
      : path === feishuEventPath
      ? capabilities.signedCallbacks.feishuEvent && { methods: ['POST'], bodyLimit: feishuEventBodyLimit, fetch: feishuBot.callback }
      : path === feishuCardPath && capabilities.signedCallbacks.feishuCard
      ? { methods: ['POST'], fetch: cardCallback } : capabilities.signedCallbacks.wecom ? intake.route(path) : null;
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

  const archive = createArchiveServices({ isCollectorEnabled, storage, localChatSources, localWeCom, archiveHome, fetchImpl, hostArchiveCollection });
  const connections = createConnectionRoutes({ configView, load, aiTableStatus: () => aiTableOnly() ? aiTable.status() : null, checkFeishu, notices, intakeStatus, newFriendStatus: () => newFriends.status(), notifySettings, customerAnalysis,
    collectionEmployees, readSyncConfig, writeSyncConfig, restartSyncDaemon, ensureSyncDaemon, payload, fetchImpl, archiveHome, workerHome,
    hostArchiveCollection, syncStatus: legacyDaemon ? undefined : daemon.health, workerPort: config.workerPort, workerLogStatus: config.harnessEntry === false ? daemon.logStatus : undefined });
  const teamRoutes = createTeamRoutes({ home: HERE, salesTeam, wecomLogin, desktopOnboarding, hostArchiveCollection, harnessEntry: config.harnessEntry,
    workbenchOrigin, callbackUrl: () => wecomLoginConfig().redirectUrl });
  const accountsRoute = createAccountsRoute({
    accounts, teamLogin, feishuLogin, wecomLoginConfig, companyIdentity, readOnlyResponse, readSyncConfig, storage, settings,
  });
  const workspaceAsset = (file, type) => staticAsset(join(HERE, file), type);
  const mobileAiBudget = createMobileAiBudget({ storage, mobileAi: config.mobileAi, now });
  const handlers = new Map([
    ...mobileLogin.handlers,
    ...createMobileWecomRoutes({ storage, mobileLogin, wecomLoginConfig, sidebarConfig: () => config.wecom ?? readSyncConfig(), workbenchOrigin, fetchImpl, now }),
    ...createEvidenceRoutes({ mobile: mobileEvidence, storage, mobileAuth: mobileLogin.mobileAuth, tenantKey: mobileTenant }),
    [coachRouteSpec.path, createCoachRoute({ storage, mobileAuth: mobileLogin.mobileAuth, budget: mobileAiBudget, chatWorkspace,
      loadKnowledge: loadFeishuReplyKnowledge, confirmedBatch: config.confirmedBatch ?? mobileEvidence.confirmedBatch, now, log: row => logger.info?.(row),
      generate: createCoachModel({ modelOptions, fetchImpl: rawFetch, ai, sandbox }) })],
    [mobileCustomersRouteSpec.path, mobileCustomers], [dealsRouteSpec.path, mobileCustomers],
    [momentsRouteSpec.path, createMomentsRoute({ mobileAuth: mobileLogin.mobileAuth, budget: mobileAiBudget,
      loadKnowledge: loadFeishuReplyKnowledge, readProfile, modelOptions })],
    ['/api/sales/knowledge', () => knowledge()],
    ...['session-info', 'setup', 'ai-shadow', 'onboarding', 'business-profile', 'behavior-quality', 'boss-radar'].map(name =>
      ['/api/sales/' + name, request => r4.handle(name, request)]),
    ['/api/sales/boss-board', request => bossBoard(request, actorContext('manager', 'manager', null,
      { tenantId: companyIdentity()?.tenantKey }))],
    [bossBoardPath, salesTeam],
    [bossSalesPath, salesTeam],
    ['/api/sales/entry-mode', () => Response.json({ mode: 'team' }, { headers: { 'cache-control': 'no-store' } })],
    ['/api/sales/daily', request => readOnlyResponse(request) || daily(request, 'manager')],
    ['/api/sales/ai-table-fill', async request => {
      if (request.method === 'GET') return Response.json(aiTable.status(), { headers: { 'cache-control': 'no-store' } });
      if (request.method !== 'POST') throw new RequestError(405, '操作方式不支持');
      if (storage.readOnly) throw storage.unavailable();
      let body;
      try { body = await request.json(); }
      catch { throw new RequestError(400, '提交内容必须是有效的 JSON'); }
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          (Object.hasOwn(body, 'ids') && (!Array.isArray(body.ids) || body.ids.some(id => typeof id !== 'string' || !id.trim())))) {
        throw new RequestError(400, '客户编号列表格式有误');
      }
      if (!feishuTargets.aiTable()) return reply(200, { status: 'unconfigured', started: false });
      const onlyIds = body.ids?.slice(0, 500);
      sandbox.check('feishu', false, '填写客户跟进总表', { ids: onlyIds });
      void aiTable.run({ reason: 'manual', onlyIds }).catch(error => logger.warn('[sales-inbox] 客户跟进总表手动填写失败',
        error.message, ...(error.diagnostic ? [JSON.stringify(error.diagnostic)] : [])));
      return Response.json({ started: true, ...aiTable.status() });
    }],
    ['/api/sales/chat-workspace', request => readOnlyResponse(request) || chatWorkspace(request, 'manager')],
    ['/api/sales/followup', request => readOnlyResponse(request) || followup.handle(request, 'manager', { managerId: 'manager' })],
    ['/api/sales/sales-accounts', accountsRoute.fetch],
    ['/api/sales/workspace.css', workspaceAsset('workspace.css', 'text/css; charset=utf-8')],
    ['/api/sales/workspace.js', workspaceAsset('workspace.js', 'text/javascript; charset=utf-8')],
    ...leadServices.routes.map(route => [route.path, route.fetch]),
    ['/api/sales/transcribe', () => reply(410, { error: '请在客户详情中导入录音并查看转写任务' })],
    ...archive.routes,
    ...connections.routes,
    ['/sales/api/lead', createLeadCallback({ load, payload, wecomWorker, importWeCom, changeWeComLifecycle,
      wecomRows: leadServices.wecomRows, discoverMembers,
      withLeadRefresh, collectLeadChanges: archive.collectLeadChanges, syncWeComLead, analyzeLeads, readMessages, hasModel,
      customerAnalysis, repairEnvironment, connections, archive, logger, now, portraitAcceptance,
      intakeAllowed: () => !residentSetting() || intakeEnabled() })],
    ['/sales/team', teamRoutes.handleSalesTeam],
    ['/sales/team-api', teamRoutes.handleSalesTeam],
    ['/sales/m', config.mobileSpaHandler ?? createMobileSpaHandler()],
    ['/sales/m-api', config.mobileApiHandler ?? (() => reply(501, { code: 'NOT_IMPLEMENTED', error: '移动业务接口尚未启用' }))],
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
  const httpDepartments = (config.departmentHttp || []).map(({ privateKeyEnv, ...options }) =>
    createHttpDepartmentManifest({ ...options, privateKey: options.privateKey ?? sourceEnv[privateKeyEnv] },
      { fetchImpl: rawFetch, now, logger }));
  const platform = createPlatformRegistry({ storage, now,
    manifests: [salesManifest(handlers, routeSpecs, salesBoardProvider), ...(config.departmentManifests || []), ...httpDepartments] });
  platform.init();
  const routes = new Map(routeSpecs.map(spec => [spec.path, async request => {
    try {
      if (storage.readOnly && request && request.method !== 'GET' &&
          !['/api/sales/setup', '/api/sales/ai-shadow'].includes(spec.path) &&
          !(spec.path === '/sales/team-api' && /\/(?:setup|ai-shadow)$/.test(new URL(request.url).pathname))) throw storage.unavailable();
      const dispatch = () => platform.dispatch(dispatchPath(spec, request), request);
      return await (request?.method === 'GET' && projectionReads.has(new URL(request.url).pathname)
        ? withReadProjection(dispatch) : dispatch());
    } catch (error) {
      const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
      if (!known) logger.error('[sales-inbox]', error);
      return reply(error.status ?? 500, { error: known ? error.message : '暂时无法读取或保存客资',
        ...(error instanceof RequestError && error.code && { code: error.code }) });
    }
  }]));
  const newFriendGroups = storage.doc('wecom-new-friend-groups');
  const newFriendGroupSince = chatId => {
    const saved = newFriendGroups.get(chatId)?.since;
    if (Number.isFinite(Date.parse(saved)) || storage.readOnly) return saved;
    return storage.transaction(() => {
      const current = newFriendGroups.get(chatId)?.since;
      if (Number.isFinite(Date.parse(current))) return current;
      const since = new Date(now()).toISOString();
      newFriendGroups.set(chatId, { since });
      return since;
    });
  };
  const newFriends = createNewFriendNotices({ isManagedByIntakeMaster, readExternalNoticeReceipt, storage, now, loadLeads: notificationLeads,
    ownerEligible: lead => [lead.owner?.id, lead.wecomOwnerId].filter(Boolean)
      .every(id => !['disabled', 'dismissed', 'placeholder'].includes(accounts.directory?.get(id)?.status)),
    readConfig: () => {
      if (!intakeEnabled() || sandbox.settings().enabled) return null;
      const original = originalCustomers();
      const stored = readSyncConfig().newFriendFeishu;
      const chatId = feishuTargets.group('newFriend', stored?.chatId);
      const lines = businessLines.groups();
      const routed = businessLines.routed();
      if (!chatId && !routed) return null;
      const target = feishuTargets.table('wecom');
      const targetKey = JSON.stringify([settings.get('company')?.tenantKey, target?.base || feishuConfig.base, wecomReportTable(), lines]);
      // 只配了 B/C 业务线群、没单独配新客群时，从业务线群配上那一刻起开始提醒；云端没有原表时按新客群起算
      const base = newFriendReminder({ original, cloud: !feishuTargets.legacyEnabled(), chatId, stored, routed,
        linesSince: businessLines.since(), groupSince: newFriendGroupSince });
      if (!base) return null;
      const reminder = { ...base, chatId, targetKey, routed };
      const start = approvedIntake()?.since;
      return start && Date.parse(start) > Date.parse(reminder?.enabledAt) ? { ...reminder, enabledAt: start } : reminder;
    },
    recordLink: id => {
      // 云端链到客户总表里这位客户的那一行；行还没建好就先催建行、等几分钟，实在建不出来再退回工作台卡片
      if (!originalCustomers()) {
        const row = aiTable.recordUrl(id);
        if (row) return row;
        const entered = Date.parse(getLead(id)?.enteredAt);
        if (feishuTargets.aiTable() && !sandbox.settings().enabled && Number.isFinite(entered) && now() - entered < 10 * 60000) {
          Promise.resolve(aiTable.basics()).catch(() => {});
          return '';
        }
        return noticeLink(workbenchOrigin(), id);
      }
      const target = feishuTargets.table('wecom');
      const retired = feishuTargets.retired(target?.base || feishuConfig.base, wecomReportTable());
      return retired.status === 'retired' ? retired.replacementUrl :
        newFriendRecordLink(customerMaster.originalReceipt(id), target?.url || feishuConfig.url, wecomReportTable());
    },
    route: lead => businessLines.chatFor(lead.owner?.id),
    send(args) {
      if (!portraitAcceptance) return sendFeishuGroupText(args);
      if (args.chatId !== requireIntakeApproval().chatId) throw new RequestError(409, '提醒群与已确认的测试群不符');
      return automaticIntakeFeishu.sendFeishuGroupText(args);
    },
    onError: error => logger.warn('[sales-inbox] 新客群提醒发送待确认', error.status || error.code || error.name),
  });
  let nextRecordingCleanupAt = 0;
  const scheduledFollowup = config.followupHarness || config.followupBridge || !portraitAcceptance && followup.configured();
  const masterConfig = config.intakeMaster;
  const intakeHostSync = masterConfig?.fetchEvents || masterConfig?.eventsUrl && masterConfig.internalToken
    ? createIntakeHostSync({ storage, deals, now, tenantKey: () => companyIdentity()?.tenantKey,
      resolveOwner: (...args) => accounts.directory.leadOwner(...args),
      fetchEvents: masterConfig.fetchEvents ?? intakeEventsFetcher(masterConfig, fetchImpl),
      accountHealth: masterConfig.accountHealth ?? config.accountHealth,
      onError: error => logger.warn('[sales-inbox] 账号健康告警待重试', error.message) }) : null;
  const scheduler = createScheduler([
    ...(intakeHostSync ? [['intake-consumer', 30000, intakeHostSync.syncOnce, '进客事件同步失败']] : []),
    ...(journal?.tasks ?? []),
    ...(!portraitAcceptance ? [['office-offboarding', 60000, stopped => botEditable() && offboarding.tick(stopped), '员工离职任务待重试']] : []),
    ...(config.workPulseBridge && !portraitAcceptance ? [['work-pulse-attachments', 60000, async stopped => {
      if (reportServices().dailyConfigured && !sandbox.settings().enabled) await dailyUpload.retryAttachments(stopped);
    }, '工作详报补充字段待重试']] : []),
    ...(!portraitAcceptance ? [
      ['ai-table-fill', 60000, stopped => !sandbox.settings().enabled && aiTable.tick(stopped), '客户跟进总表自动填写失败'],
      ['ai-table-basics', 120000, stopped => !sandbox.settings().enabled && aiTable.basics(stopped), '客户跟进总表新客户建行失败'],
      ['deal-suggest', 300000, () => withReadProjectionSync(() => {
        for (const lead of load()) {
          let outcome = null;
          try { outcome = unifiedAnalysis()?.latest(lead)?.portrait?.card?.outcome; } catch { outcome = null; }
          if (outcome?.state === 'won') deals.suggest(lead, outcome);
        }
      }), '可能成交识别失败'],
      ['claims-auto', 120000, () => { localWeCom.autoResolveClaims(ownedLeadsFor, {
        tenant: companyIdentity()?.tenantKey, colleagues: accounts.members().map(row => row.name),
      }); }, '待认领自动匹配失败'],
    ] : []),
    ...(platform.hasSubscribers ? [['platform-outbox', 2000, platform.drain, '平台事件投递失败']] : []),
    ...(!config.audioBridge && !portraitAcceptance ? [['audio-transcription', 2000, recordings.tick, '录音转写任务处理失败']] : []),
    ...(!portraitAcceptance ? [['collector-after-cutoff', 60000, () => {
      if (storage.readOnly || sandbox.settings().enabled) return;
      const worker = readSyncConfig();
      const collector = normalizeCollectorSettings(worker);
      const dailyAt = collector.mode === 'daily_once' && collectAfterCutoff(collector.dailyAt, readProfile().daily?.cutoff);
      if (dailyAt && dailyAt !== collector.dailyAt) {
        writeSyncConfig({ ...worker, collector: { ...worker.collector, dailyAt } });
        logger.log('[sales-inbox] 每日采集时间已调到日报截点之后 ' + dailyAt);
      }
    }, '每日采集时间对齐失败']] : []),
    ...(!portraitAcceptance ? [['first-backfill', 5000, stopped => !sandbox.settings().enabled && firstBackfill.tick(stopped, 6), '首次整理待重试'],
      ['chat-grading', 60000, stopped => chatGrading.tick(stopped), '客户评级任务暂时无法处理']] : []),
    ...(!portraitAcceptance ? [['notifications', 15000, stopped => notices.tick(stopped), '工作台通知任务失败'],
      ['behavior-quality', 15000, stopped => !stopped() && !sandbox.settings().enabled && quality.tick(stopped), '行为抽查失败']] : []),
    ...(intakeEnabled() ? [
      ...(!legacyDaemon || newFriends.enabled() ? [['wecom-new-friend', 8000, newFriends.tick, '新客群提醒任务失败']] : []),
      ['intake', 5000, async stopped => {
        if (!intakeEnabled()) return;
        await leadServices.retryIntake(stopped);
        if (!portraitAcceptance && capabilities.signedCallbacks.wecom) await intake.tick(stopped);
      }, '企微进线任务失败'],
    ] : []),
    ...(!portraitAcceptance ? [
      ['recording-cleanup', 60000, () => {
        const at = now();
        if (at < nextRecordingCleanupAt) return;
        nextRecordingCleanupAt = at + 6 * 3600000;
        recordings.cleanupRevokedMedia(30);
      }, '已撤销录音物理文件清理失败'],
      ['daily-upload', 60000, stopped => !pauseDaily && daily.tick(stopped), '日报自动上传任务失败'],
      ['customer-analysis', 10000, async stopped => {
        if (!scheduledFollowup && followup.configured()) await followup.tick({ stopped });
        if (!stopped()) await analysisTick(stopped);
      }, '客户档案任务暂时无法处理'],
    ] : []),
    ...(scheduledFollowup ? [
      ['customer-followup', 6000, stopped => followup.tick({ stopped, manualOnly: portraitAcceptance }), '客户跟进档案任务暂时无法处理'],
    ] : []),
    ...(!legacyDaemon ? [['wecom-api-sync', 5000, daemon.tick, '企微同步失败']] : []),
    ...(capabilities.wecomApiSync === 'legacy-worker' && intakeEnabled() ? [
      ['wecom-sync', 15000, () => intakeEnabled() && daemon.ensure(), '企微同步器启动失败'],
    ] : []),
    ...(!portraitAcceptance ? [['redline-scan', 5 * 60_000, () => mobileEvidence.services().redline.drainPendingScans(), '截图红线扫描失败', { unref: true }],
      ['screenshot-cleanup', 60 * 60_000, mobileEvidence.cleanup, '过期截图清理失败', { unref: true }]] : []),
  ], { clock, logger, stallWarnMs: clock === globalThis ? 1500 : 0 });
  let active = false;
  let release;
  let startup;
  let stopping;
  let alertDelivery;
  function start() {
    if (active || storage.readOnly) return startup;
    if (stopping) return stopping.then(start);
    release = config.schedulerLeaseHeld ? null : acquireSchedulerLease(folder);
    try {
      storage.open();
      mobileEvidence.start();
    } catch (error) {
      storage.close();
      release?.();
      throw error;
    }
    if (portraitAcceptance) logger.log('[sales-inbox] 画像验收模式：' + (approvedIntake() ?
      '进线、原表和测试群提醒按确认范围常驻运行' : '仅处理手动发起的跟进整理'));
    if (hostArchiveCollection && !portraitAcceptance && config.prepareHost !== false && !sandbox.settings().enabled) {
      cleanupLegacyArchive(join(archiveHome, 'serverData', 'archive.db'), join(folder, 'legacy-simulation-backups'));
      try { ensureEnvironment(); } catch (error) { logger.error('[sales-inbox] 环境自检异常', error.message); }
    }
    followup.resume();
    recordings.resume();
    daemon.start();
    scheduler.start();
    const services = [...(config.alertDeliveryServices ?? [])];
    if (onRedlineAlert) services.push({ retryPendingAlerts: mobileEvidence.services().redline.retryPendingAlerts });
    if (services.length) alertDelivery = startAlertDeliveryLoop({
      services, intervalMs: config.alertDeliveryIntervalMs, clock, now,
      onError: error => logger.error('[sales-inbox] 告警重试失败', error),
    });
    active = true;
    feishuBot.start();
    startup = platform.start();
    return startup;
  }
  function quiesce() {
    active = false;
    return Promise.all([mobileEvidence.stop(), alertDelivery?.stop(), feishuBot.stop(), scheduler.stop(), followup.pause(), recordings.pause()]);
  }
  function stop() {
    return stopping ??= (async () => {
      const results = await Promise.allSettled([quiesce(), daemon.stop(), staffInstaller.stop(), startup]);
      try { await platform.stop(); } finally {
        settings.clear();
        storage.close();
        release?.();
        release = undefined;
        startup = undefined;
      }
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    })().finally(() => { stopping = undefined; });
  }
  function health() {
    const schedule = scheduler.health();
    if (alertDelivery) {
      const delivery = alertDelivery.health();
      if (delivery.running) schedule.timers.push('alert-delivery');
      schedule.inFlight += delivery.inFlight;
    }
    return {
      storage: { status: storage.readOnly ? 'read-only' : 'ready' },
      scheduler: schedule,
      wecomSync: daemon.health(),
      feishu: { mode: feishuTransport.status().mode, login: oauth ? 'oauth' : config.createFeishuLogin || getApp() ? 'scan' : 'unconfigured',
        ...(portraitAcceptance && { readOnly: true }) },
      feishuBot: feishuBot.status(),
      model: { configured: hasModel() },
      ...(journal && { workJournal: journal.health() }),
    };
  }
  const harnessAdminRejection = createHarnessAdminGate({ accounts, companyIdentity, office: Boolean(officeConfig),
    teamAppId: async () => feishuLogin?.teamAppId?.() });
  const bossBoardHost = {
    harnessAdminRejection,
    departments: platform.bossBoardDepartmentProviders().map(provider => ({ ...provider,
      async read(query, _signal, actor) {
        const { status, watermark, coverage, metrics, members } = await platform.bossBoardData(provider.id, query, actor);
        return { status, watermark, coverage, metrics,
          members: Array.isArray(members) ? members.map(row => ({ personId: row?.personId, attendance: row?.attendance,
            ...(row?.attributes && { attributes: row.attributes }) })) : [] };
      } })),
    readSalesBoard(query, actor) {
      return withReadProjection(() => salesBoardProvider.read(query, null, null, actor));
    },
    profile: readProfile,
    people: () => accounts.members()
      .filter(row => row.status === 'active' && row.feishu_tenant === companyIdentity()?.tenantKey)
      .map(row => ({ personId: row.id, name: row.name, department: accounts.rolesFor(row).includes('sales_rep') ? 'sales' : null })),
    harnessBossActor: () => actorContext('manager', 'manager', null, { tenantId: companyIdentity()?.tenantKey }),
    async resolveTeamActor(request) {
      const authorization = request.headers.get('authorization');
      if (new URL(request.url).pathname === bossSalesPath && authorization !== null) {
        if (!MOBILE_BEARER_PATTERN.test(authorization)) return reply(401, { code: 'INVALID_BEARER', error: '移动端登录凭证无效' });
        const unauthorized = () => reply(401, { error: '移动会话无效或已过期', code: 'UNAUTHORIZED' });
        const tenantKey = companyIdentity()?.tenantKey;
        if (!tenantKey) return unauthorized();
        try {
          const actor = await resolveMobileActor(request, { tenantKey });
          if (!actor?.realActorId || actor.tenantId !== tenantKey) return unauthorized();
          await actor.assertCurrent?.();
          if (!can(actor, 'boss:board') || !can(actor, 'sales:board:read')) {
            return reply(403, { error: '没有销售看板权限', code: 'FORBIDDEN_SCOPE' });
          }
          return actor;
        } catch (error) {
          if (error.status === 401 || error.status === 403) return reply(error.status, { error: '移动会话验证失败', code: error.code });
          throw error;
        }
      }
      const appId = await feishuLogin?.teamAppId?.();
      const signedIn = accounts.teamSession(request.headers.get('cookie'), appId, companyIdentity?.()?.tenantKey);
      if (!signedIn) return reply(401, { error: '请用公司的飞书账号扫码登录' });
      if (signedIn.pluginRoles && !signedIn.pluginRoles.boss) return reply(403, { error: '你没有老板看板岗位权限，请联系管理员', code: 'PLUGIN_DENIED' });
      if (signedIn.salesView) return reply(403, { error: '销售视角没有看板权限', code: 'FORBIDDEN_SCOPE' });
      const boardRoles = signedIn.configuredBoardRole ? (signedIn.configuredBoardRole === 'hr' ? 'hr_admin' : 'boss') : signedIn.roles ?? signedIn.role;
      return actorContext(signedIn.person.id, boardRoles,
        () => accounts.currentSession?.(signedIn), {
          teamIds: signedIn.teamIds,
          teamsFor: id => accounts.directory?.access(id).teamIds ?? [],
          tenantId: signedIn.identity?.tenantKey,
        });
    },
  };
  const tenantId = () => companyIdentity()?.tenantKey;
  function pulsePerson(id) {
    const person = typeof id === 'string' && accounts.directory?.get(id);
    return person?.status === 'active' && person.feishu_tenant === tenantId() ? person : null;
  }
  const workPulseBridge = config.workPulseBridge && createSalesWorkPulseBridge({ storage, tenantId, personFor: pulsePerson, now,
    canWritePlan: id => { const p = pulsePerson(id); return p && !p.sales_removed && canWriteOwner(actorContext(id, accounts.rolesFor(p)), id); },
    assertWritable() {
      if (storage.readOnly || portraitAcceptance || sandbox.settings().enabled) throw new RequestError(409, '工作台为只读模式');
    },
    facts() {
      const people = new Set(accounts.members().filter(p => p.feishu_tenant === tenantId()).map(p => p.id));
      const recordings = storage.read(db => db.prepare(`SELECT recording_id AS id, customer_id AS customerId, occurred_at AS occurredAt,
        json_extract(body,'$.state') AS state, json_extract(body,'$.businessOwner') AS businessOwner,
        json_extract(body,'$.transcriptVersion') AS transcriptVersion, json_extract(body,'$.revokedAt') AS revokedAt
        FROM phone_recordings WHERE tenant=?`).all(tenantId()));
      return salesFacts({ leads: storage.listCustomers().map(row => row.body).filter(lead => !lead.tenantKey || lead.tenantKey === tenantId()),
        deals: deals.all(), recordings, dateFor })
        .filter(e => people.has(e.personId));
    },
    plansFor: id => load(id).filter(lead => !lead.tenantKey || lead.tenantKey === tenantId()).flatMap(lead => followup.workPulsePlans(lead)),
    applyPlan: followup.applyWorkPulsePlanUpdate, checkPlanOwner: followup.workPulsePlanOwner,
    readDevices: pulseDevices?.devices, saveDevices: pulseDevices?.save,
    attachDaily(person, date, fields, options) {
      if (!reportServices().dailyConfigured || !dailyAllowed(person.id, date)) throw new RequestError(409, '此人员日报暂不可写');
      return dailyUpload.attachExtensions(person, date, fields, options);
    },
  });
  const hrRoles = config.createHrRoles?.({ database: sourceEnv.HR_WORKBENCH_NODE_DB, getApp: officeApp, tenant: tenantId,
    currentPerson: id => accounts.directory?.get(id), fetchImpl, now, logger });
  const office = createOfficeApi({ accounts, feishuLogin, wecomLogin, wecomLoginConfig, companyIdentity, storage,
    hrRoles, offboarding, officeConfig: config.office,
    workPulseAvailable: Boolean(sourceEnv.WORK_PULSE_CORE_URL && sourceEnv.WORK_PULSE_PROXY_TOKEN), workJournalAvailable: Boolean(journal), now, logger });
  return { routes, start, stop, quiesce, health, syncIntakeOnce: intakeHostSync?.syncOnce,
    office, journal, workPulseBridge, mobileLogin, mobileAuth: mobileLogin.mobileAuth,
    harnessAdminRejection, isWorker: request => hostArchiveCollection && wecomWorker(request),
    gatewayConfig, wecomLoginConfig, allowFeishuCallback: () => Boolean(oauth && feishuLogin.callback),
    signedCallback, handleIntakeDirectoryEvent, capabilities, staffInstaller, followup, recordings, platform, bossBoardHost, crmV2Migration };
}
