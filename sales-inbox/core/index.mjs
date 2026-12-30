import { materialRows } from '../modules/merge/speaker-store.mjs';
import { speakerPrompt, speakerInstructions } from '../modules/merge/speaker-analysis.mjs';
import { dailyAccountDirectory } from '../daily-accounts.mjs';
import { eligibleForDailyReport } from '../sales-role.mjs';
import { DatabaseSync } from 'node:sqlite';
import { hasPublisherAuthority, readNoticeReceipt } from '../modules/intake-master/store.mjs';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCaseDraft, generateStandaloneChatGrade, generateChatWorkspaceAnalysis, generateCustomerAnalysis, generateFollowupNotes, labelRecordingSpeakers, profileModel, readApiKey } from '../profile.mjs';
import { noContactPermission, readWeComSyncState as readSyncState } from '../status.mjs';
import { createChatWorkspace } from '../chat-workspace.mjs';
import { withFactPortrait } from '../customer-dossier.mjs';
import { createCustomerFacts } from '../customer-facts.mjs';
import { autoCallFactsAllowed, bossCohortEnabled, dispositionEnabled } from '../modules/merge/auto-filing-policy.mjs';
import { createDossierQueue } from '../modules/dossier-queue.mjs';
import { createFeishuCardEvents } from '../store/feishu-card-events.mjs';
import { initializeWorkbench, WorkbenchStorageError } from '../store/index.mjs';
import { createCrmV2WriteHook } from '../modules/crm-v2/sync.mjs';
import { applyAutoStage, deriveAutoStage, stageEvidenceSignature } from '../modules/crm-v2/auto-stage.mjs';
import { extractStageSignals } from '../modules/crm-v2/stage-signals.mjs';
import { appointmentStatus } from '../appointment-review.mjs';
import { currentGradeAnchor } from '../modules/mobile-api/grade-evidence.mjs';
import { createCrmV2Migration } from '../modules/crm-v2/migrate.mjs';
import { projectionValue, withReadProjection, withReadProjectionSync } from '../store/projection.mjs';
import { createFeishuReplyKnowledge } from '../feishu-reply-knowledge.mjs';
import { FeishuApiError } from '../feishu-api.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { followupPool } from '../followup-pool.mjs';
import { createSalesTeam, matchesDesktopLogin } from '../sales-accounts.mjs';
import { createFeishuServices, resolveDailyTarget } from './feishu.mjs';
import { RequestError } from './request-error.mjs';
import { createWeComEnvironment } from './wecom-environment.mjs';
import { createAccountServices, createAccountsRoute } from './accounts.mjs';
import { externalGrants } from './external-grants.mjs';
import { createExternalDelivery } from './external-outbox.mjs';
import { createDirectorySync, directoryInterval } from './wecom-directory-sync.mjs';
import { createOwnershipReview, transferCheckInterval } from './wecom-ownership-review.mjs';
import { createOfficeApi } from './office-api.mjs';
import { receptionIntakeStorage } from './reception-intake.mjs';
import { createLeadServices, createLeadCallback } from './leads.mjs';
import { isTopProspect, gradeReview } from '../modules/crm-v2/grade-review.mjs';
import { createChatGrading } from '../chat-grading.mjs';
import { createAnalysisProjections, createAnalysisServices, analyzeLeads } from './analysis.mjs';
import { createDailyGroupNotice, createDailyService, createReportServices } from './reports.mjs';
import { createBusinessLines } from '../business-lines.mjs';
import { createNotificationServices } from './notifications.mjs';
import { createNewFriendNotices, newFriendRecordLink, newFriendReminder } from '../wecom-new-friend-notices.mjs';
import { createConnectionRoutes } from './connections.mjs';
import { createIntake } from './intake.mjs';
import { createFeishuCardCallback, feishuCardPath } from '../feishu-card-callback.mjs';
import { createFeishuEventCallback, feishuEventBodyLimit, feishuEventPath, isEmployeeDirectoryEvent } from '../feishu-event-callback.mjs';
import { createOffboarding, directoryEventPath, offboardingPlatforms } from './offboarding.mjs';
import { noticeCredentials, noticeLink } from '../feishu-notify.mjs';
import { visibleBotReply } from '../store/feishu-bot-events.mjs';
import { createFeishuBot } from './feishu-bot.mjs';
import { readBotConfig } from './feishu-bot-config.mjs';
import { startAlertDeliveryLoop } from '../modules/evidence-guard/alert-delivery.mjs';
import { createRedlineFeishuDelivery } from '../modules/evidence-guard/redline-feishu-delivery.mjs';

import { createFeishuOAuth, feishuCallbackPath } from './feishu-oauth.mjs';
import { callbackUrl, createMobileAuthRoutes } from '../modules/auth/mobile-auth-routes.mjs';
import { trustedHarnessOrigins } from '../node-http.mjs';
import { createMobileCustomersRoutes, mobileCustomersRouteSpec, mobileRecordingUploadSpec } from '../modules/mobile-api/customers-routes.mjs';
import { createCustomerAccess } from '../modules/mobile-api/customer-access.mjs';
import { createRecordingLinks } from '../modules/mobile-api/recording-links.mjs';
import { createScreenshotLinks } from '../modules/mobile-api/screenshot-links.mjs';
import { createViewAuditRoute, pruneViewAudit, viewAuditRouteSpec } from '../modules/mobile-api/view-audit.mjs';
import { createWecomAccountsRoute, wecomAccountsRouteSpec } from '../modules/mobile-api/wecom-accounts-routes.mjs';
import { createTagSuggestionsRoute, tagSuggestionsRouteSpec } from '../modules/mobile-api/tags.mjs';
import { dealsRouteSpec, revokeDealRouteSpec } from '../modules/mobile-api/deals-route.mjs';
import { checkPromisesFromRedlines } from '../modules/merge/callbacks.mjs';
import { createMobileWecomRoutes } from '../modules/merge/wecom-routes.mjs';
import { createMobileEvidence } from '../modules/merge/evidence-services.mjs';
import { createTacticRoutes } from '../modules/tactics/routes.mjs';
import { createTeamCohortRoutes } from '../modules/team-cohort/routes.mjs';
import { createSalesReadTools } from '../modules/read-tools/index.mjs';
import { createBossBusinessApi } from '../modules/brain/routes.mjs';
import { createBossDailyBriefAi } from '../modules/brain/daily-brief-ai.mjs';
import { createBossDailyBriefDelivery } from '../modules/brain/daily-brief-delivery.mjs';
import { createFeishuBossDmQueue } from '../modules/brain/feishu-dm-queue.mjs';
import { createFeishuBossDraftCards } from '../modules/brain/feishu-draft-cards.mjs';
import { createBrainOrchestrator } from '../modules/brain/orchestrator.mjs';
import { createBrainTurnProgress } from '../modules/brain/turn-progress.mjs';
import { feishuBossBrainEntryEnabled, feishuBossDirectivesEntryEnabled } from '../modules/brain/policy.mjs';
import { createDirectiveBus } from '../modules/directives/bus.mjs';
import { createDirectiveFeishuCards } from '../modules/directives/notifications/feishu-card.mjs';
import { createDirectiveOverdueReminders } from '../modules/directives/notifications/overdue-reminder.mjs';
import { createSalesAdapter } from '../modules/directives/adapters/sales.mjs';
import { createSalesDirectivesRoute, salesDirectivesSpec } from '../modules/directives/sales-routes.mjs';
import { createBrainStore } from '../modules/brain/store.mjs';
import { createBrainBudget } from '../modules/brain/budget.mjs';
import { createBrainAdapter } from '../modules/brain/model-adapter.mjs';
import { createBrainToolRegistry } from '../modules/brain/tool-registry.mjs';
import { resolveBossBrainActor } from '../modules/brain/auth.mjs';
import { isReadToolsPath, READ_TOOLS_PATH } from '../modules/read-tools/registry.mjs';
import { readToolError } from '../modules/read-tools/routes.mjs';
import { createEvidenceRoutes } from '../modules/merge/evidence-routes.mjs';
import { createPlaybookService } from '../modules/playbook/index.mjs';
import { createPlaybookModelAdapters, createArchiveMaterialReader, createBoundArchiveCursorSync, createWorkbenchEvidenceReader }
  from '../modules/playbook/distill-adapter.mjs';
import { createFollowupFeishuTransport } from '../followup-feishu.mjs';
import { createPrivateReviews } from '../modules/private-review/index.mjs';
import { createPrivateReviewWorker } from '../modules/private-review/worker.mjs';
import { materialFocusEnabled, overnightCardEnabled, privateReviewEnabled, privateReviewLimits, pricingSourceGuardEnabled } from '../modules/merge/auto-filing-policy.mjs';
import { createMobileAiBudget } from '../modules/mobile-api/ai-budget.mjs';
import { createMomentsRoute, createMomentsScheduleRoutes, momentsRouteSpec } from '../modules/mobile-api/moments-routes.mjs';
import { coachRouteSpec, createCoachRoute, generalCoachRouteSpec, createGeneralCoachRoute, createChatRoute,
  voiceRouteSpec, createVoiceRoute, coachScreenshotRouteSpec, createCoachScreenshotRoute } from '../modules/sidebar/coach-route.mjs';
import { createVoiceInputService } from '../modules/voice-input/index.mjs';
import { chatSpec, chatReadRoutes } from '../modules/sidebar/coach-chat.mjs';
import { pruneChat } from '../modules/sidebar/coach-chat-store.mjs';
import { createCoachModel } from '../modules/sidebar/coach-model.mjs';
import { createCoachKnowledge } from '../modules/sidebar/knowledge-space.mjs';
import { createPlanModel } from '../modules/mobile-api/plan-recognition.mjs';
import { withCustomerStreamAbort } from '../modules/sidebar/customer-streams.mjs';
import { createTeamRoutes } from './team.mjs';
import { disabledCollectorPaths } from './disabled-collector.mjs';
import { runtimeCapabilities, hostArchiveDisabled } from './runtime-capabilities.mjs';
import { createWeComApiSync } from './wecom-api-sync.mjs';
import { createWeComDaemon } from './wecom-daemon.mjs';
import { acquireSchedulerLease, createScheduler } from './scheduler.mjs';
import { isManualCustomer } from '../customer-keys.mjs';
import { createManualCustomerNotices } from '../manual-customer-notices.mjs';
import { aiTableDefaults, createAiTableFill } from '../ai-table-fill.mjs';
import { legacyRetiredTable } from '../retired-tables.mjs';
import { createFeishuTargets } from './feishu-targets.mjs';
import { reply } from './http.mjs';
import { createHarnessAdminGate } from './harness-admin.mjs';
import { createDirectFollowupRunner } from '../followup-direct.mjs';
import { dispatchPath, routeSpecs } from './routes.mjs';
import { createWorkbenchConfig, readLegacyConfig, readLegacyDeployment } from '../workbench-config.mjs';
import { createSandbox } from '../sandbox.mjs';
import { createAiShadow } from '../ai-shadow.mjs';
import { createSetup } from './setup.mjs';
import { createSalesFeishuLogin } from '../sales-feishu-login.mjs';
import { staffQrData } from './staff-qr.mjs';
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
import { collectSalesCohort, collectMyCohort, cohortReviewEnabled, lastCompletedDate, observeCohortSync } from '../platform/sales-cohort.mjs';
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
import { bossBoardSummaryPath, cohortSummary } from '../platform/board-summary.mjs';
import { MOBILE_BEARER_PATTERN } from '../modules/shared/contracts.mjs';
import { createMobileBossRoutes } from '../modules/mobile-api/boss-radar.mjs';
import { createMobileSpaHandler } from '../modules/mobile-web/spa-handler.mjs';
import { createWeComContactApi } from '../wecom-contact-api.mjs';
import { resolveScreenshotVlm, screenshotServiceLabel } from '../modules/merge/screenshot-vlm.mjs';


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
  const defaults = () => defaultBusinessProfile({ company: settings.get('company'), feishu: settings.get('feishu'), worker: settings.get('worker') });
  const profile = createBusinessProfile({ settings, storage, defaults, opportunities: () =>
    Object.entries(storage.readFile('sales-grade-suggestions.json', {})).flatMap(([leadId, row]) =>
      (row.purchases?.items || []).map(item => ({ leadId, opportunityId: item.id, name: item.name, productId: item.productId }))) });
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
  const automaticJobs = !portraitAcceptance && !storage.readOnly;
  const botEditable = () => automaticJobs && !sandbox.settings().enabled;
  const ai = createAiShadow({ storage, now, logger, dateFor, limit: config.modelQuota, retries: 2, paused: () => pauseAi,
    alert: event => notices.modelPaused(event) });
  const fetchImpl = sandbox.guard(ai.wrapModel(rawFetch));
  const { repairEnvironment: repairHost, readSyncConfig, writeSyncConfig, configView } =
    createWeComEnvironment({ home: workerHome, logger, settings, port: config.workerPort, ensureSyncDaemon: () => daemon.ensure() });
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
  const masterConfig = config.intakeMaster;
  const eventFeed = Boolean(masterConfig?.fetchEvents || masterConfig?.eventsUrl && masterConfig.internalToken);
  // A failed event fetch must not silently restart the other writer.
  const pollEnabled = () => !eventFeed && intakeEnabled();
  const legacyDaemon = capabilities.wecomApiSync !== 'core';
  const daemon = legacyDaemon ? createWeComDaemon({ home: workerHome, script: join(HERE, 'wecom-sync.mjs'),
    readConfig: readSyncConfig, logger, enabled: capabilities.wecomApiSync === 'legacy-worker' && pollEnabled(), port: config.workerPort,
    intakeSince: portraitAcceptance ? approvedIntake()?.since : undefined,
    pipeLogs: config.harnessEntry === false, dataDir: folder, env: sourceEnv }) : createWeComApiSync({
    storage, now, logger, fetchImpl, enabled: pollEnabled,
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
  const activeLeads = ownerId => load(ownerId).filter(followupPool(storage));
  const getLead = id => leadServices.getLead(id);
  const updateLead = (id, mutate) => leadServices.updateLead(id, mutate);
  const peopleFor = (leads, options) => leadServices.peopleFor(leads, options);
  const projectCustomer = (lead, actor) => leadServices.projectCustomer(lead, actor);

  const dossierConfig = settings.get('dossier');
  const originalCustomers = () => Boolean(wecomReportTable() && dossierConfig?.table === wecomReportTable());
  const autoGradeEnabled = originalCustomers() && dossierConfig.autoGrade === true;
  function dailyAllowed(person) {
    if (pauseDaily) return false;
    return eligibleForDailyReport(person, accounts.directory?.get(person));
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
  const dossierQueue = createDossierQueue(folder, { storage, now });
  const analysisMessages = lead => chatWorkspace.readMessages(lead, undefined, true);
  const readMessages = lead => chatWorkspace.readMessages(lead);
  const readRecordings = lead => projectionValue([readRecordings, lead], () => recordings.rowsFor(lead)
    .map(row=>row.speakerReviewPending ? {...row,transcript:null} : row));
  const readMaterials = lead => projectionValue([readMaterials,lead],()=>materialsFor(lead,readRecordings(lead)));
  function materialsFor(lead,calls) {
    if(!lead.wecom?.corpId || (storage.readOnly && !storage.sqlite))return calls;
    const tenantId=companyIdentity()?.tenantKey;
    if(!tenantId || (lead.tenantKey && lead.tenantKey!==tenantId))return calls;
    const docs=storage.read(db=>materialRows(db,{tenantId,corpId:lead.wecom.corpId,customerId:lead.id}));
    return docs.length ? [...calls,...docs].sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt)) : calls;
  }
  function factMaterials(lead) {
    const calls=recordings.rowsFor(lead);
    if (calls.length) storage.read(db=>{
      const editor=db.prepare("SELECT body->>'$.editor' AS editor FROM audio_transcript_versions WHERE recording_id=? AND version=?");
      for (const row of calls) {
        const by=editor.get(row.id ?? null,row.transcriptVersion ?? null)?.editor;
        if (!by || by==='system') row.speakerReviewPending=true;
        // This flag participates in material versions. Leave out-of-scope turns byte-for-byte unchanged.
        if (by==='system' && autoCallFactsAllowed({ config:config.customerFacts, env:sourceEnv, recording:row })) {
          row.autoOrganization=true;
        }
      }
    });
    return materialsFor(lead,calls);
  }
  const customerFacts = createCustomerFacts({storage, config:config.customerFacts, getLead, now, logger,
    tenantFor:()=>companyIdentity()?.tenantKey, readMessages:analysisMessages,
    readMaterials:factMaterials, canBackfill:()=>!pauseAi && !portraitAcceptance && !sandbox.settings().enabled,
    generate:input=>generateCustomerAnalysis(input,modelOptions()),
    verify:input=>generateFollowupNotes(input,modelOptions()), queueDossier:dossierQueue.queueDossier});
  const apiKey = () => readApiKey(env, useHarnessModel);
  const hasModel = () => Boolean(apiKey());
  const modelOptions = () => ({ apiKey: apiKey(), fetchImpl, model: profileModel(env) });
  const chatGrading = createChatGrading({ storage, customerFacts, load: activeLeads, getLead,
    readMessages: analysisMessages, readRecordings:factMaterials,
    hasModel: () => !pauseAi && !portraitAcceptance && !sandbox.settings().enabled && hasModel(), now,
    onGradeSettled: (id, signals) => reconcileAutoStage(id, { triggerGrade:false, signals }),
    prioritizeShared: id => dossierQueue.prioritize(id),
    deferStandalone: lead => {
      const job = dossierQueue.dossierJob(lead.id);
      return customerAnalysis.isRunning(lead.id) || Boolean(job && (!job.issue || job.issue==='客户材料正在分段整理') && /^(WECOM-|local-wecom-)/.test(lead.id));
    },
    generate: input => generateStandaloneChatGrade(input, modelOptions()) });
  const fieldVersion = originalCustomers() ? dossierConfig.fieldsVersion || 'validated-original-columns-v1' : 'local-dossier-v1';
  const unifiedAnalysis = () => customerAnalysis;
  const { dossiers, gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews } =
    createAnalysisProjections({ folder, customerFacts, readMessages: analysisMessages, readRecordings, hasModel, unifiedAnalysis, ai, fieldVersion, portraitAcceptance, enablePurchases, dateFor,
      generateDossier: input => generateCustomerAnalysis(input, modelOptions()),
      readContext: (lead, persist) => chatWorkspace.readCustomerContext(lead, persist) });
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
      feishuTransport, storage, dossierConfig, dossierQueue, dossiers, autoGradeEnabled, gradeSuggestions, callFeishu, getLead, readMessages, env, sandbox, unifiedAnalysis, intakeOverrides,
      business, dateFor, dailyTarget, masterTarget, wecomTarget, targets: feishuTargets, logger,
      atDate: business.timezone === 'Asia/Shanghai' ? undefined : date => instantForDate(date, '00:00', business.timezone),
    }) };
    return reports;
  }
  const aiTableOnly = () => !feishuTargets.legacyEnabled() && !feishuTargets.table('master') &&
    !feishuTargets.table('wecom') && Boolean(feishuTargets.aiTable());
  const masterConfigured = () => reportServices().masterConfigured || aiTableOnly();
  const checkFeishu = async () => ({ ...await reportServices().checkFeishu(), aiTableOnly: aiTableOnly(),
    ...(!feishuTargets.legacyEnabled() && {coachKnowledge:coachKnowledge.status()}) });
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
  const claimDatabase = () => masterConfig?.claimDbFile ?? (readSyncConfig().intakeMaster ?? masterConfig)?.dbFile ?? intakeFile;
  const { accounts, wecomLogin, wecomLoginConfig, companyIdentity, gatewayConfig } =
    createAccountServices({ folder, storage, readSyncConfig, settings, wecom: config.wecom,
      claimDatabase,
      office: officeConfig, publish: (...args) => platform.context('sales').publish(...args),
      disableGateway: sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1', fetchImpl, now });
  const dismissedMembers = () => accounts.members({ includeDismissed: true, includePlaceholders: true })
    .filter(person => person.sales_removed || ['disabled','dismissed','placeholder'].includes(person.status));
  const notificationLeads = () => {
    const excluded = new Set(dismissedMembers().map(person => person.id));
    return activeLeads().filter(lead => !lead.owner?.id?.startsWith('unclaimed-') && !excluded.has(lead.owner?.id));
  };
  function contactPermissionWarnings(at) {
    const corpId = readSyncConfig().corpId;
    const excluded = new Set(dismissedMembers().flatMap(person => accounts.directory.wecomAccounts(person.id, { includeUnbound: true }).filter(account => account.corpId === corpId).map(account => account.userId)));
    return noContactPermission(readWeComSyncState(), at).filter(row => !excluded.has(row.memberId));
  }
  const speakerModelFetch = ai.wrapModel(sandbox.guard(rawFetch), { attempts: 1, timeoutMs: 45000 });
  function currentEvidenceSignature(lead) {
    return stageEvidenceSignature(lead, analysisMessages(lead), readMaterials(lead));
  }
  function confirmedAppointment(lead) {
    const planAppointment = Boolean(lead?.wecom?.corpId && storage.read(db =>
      extractStageSignals(db, {
        tenantKey: lead.tenantKey ?? companyIdentity()?.tenantKey,
        corpId: lead.wecom.corpId,
        lead,
        now: now(),
      }).hasConfirmedAppointment));
    if (planAppointment) return true;
    const saved = appointmentReviews.load();
    const keys = Object.keys(saved).filter(key => key.endsWith('|' + lead.id));
    if (!keys.length) return false;
    const days = communicationSourcesByDate(lead, dateFor, analysisMessages, factMaterials);
    return keys.some(key => {
      const state = appointmentStatus(lead, key.slice(0,10), days, saved);
      const item = state?.confirmation;
      if (state?.stale || !item?.scheduledAt || item.decision === 'none') return false;
      if (item.by !== 'system') return true;
      return item.evidence?.some(ref => ref.evidenceId && days.get(key.slice(0,10))?.some(row =>
        row.from === '客户' && row.evidenceId === ref.evidenceId && row.evidenceVersion === ref.evidenceVersion));
    });
  }
  function recomputeAutoStage(lead, signals = chatGrading.stageInput(lead), verifiedAnchor) {
    let grade = signals.grade;
    const crm = lead.crmV2;
    if (crm.gradeSource === 'manual') {
      const anchor = crm.audit?.find(entry => entry.gradeEvidence || entry.changes?.sabcGrade)?.gradeEvidence;
      if (verifiedAnchor || anchor && storage.read(db => currentGradeAnchor(db, {
        tenantId:lead.tenantKey ?? companyIdentity()?.tenantKey, corpId:lead.wecom?.corpId, customerId:lead.id,
      }, anchor))) grade = gradeReview(crm, now());
    }
    let hasClearProposalSignal = false;
    if (signals.hasUploadedEvidence && !crm.nonTarget && !crm.contactRestricted && !crm.terminalType &&
        crm.sabcGrade !== 'C' && crm.aiPendingSuggestion?.type !== 'lost' && customerFacts.enabled(lead)) {
      // 只读当前事实投影。候选、销售转述、已撤销的引文和人工覆盖的自由文本都不作依据。
      const fields = dossiers.view(lead).fields;
      const verified = key => fields[key]?.items?.some(item => item.eligible && item.state === 'confirmed');
      hasClearProposalSignal = verified('inquiry') && (verified('needs') || verified('focus'));
    }
    return deriveAutoStage({ lead, grade, hasUploadedEvidence:signals.hasUploadedEvidence, hasClearProposalSignal,
      confirmedDeal: Boolean(deals.latestConfirmed(lead.id)), hasConfirmedAppointment:confirmedAppointment(lead) });
  }
  function reconcileAutoStage(id, { triggerGrade = true, signals, evidenceChanged = false, inspect = false, inTransaction = false } = {}) {
    if (portraitAcceptance || storage.readOnly) return;
    const warn = error => logger.warn?.('[sales-inbox] 客户阶段或评级刷新失败', error?.name);
    try {
      const reconcile = () => {
        if (inspect) {
          const current = storage.getCustomer(id)?.body;
          if (current && followupPool(storage)(current) && !current.wecom?.removed && !['won','lost'].includes(current.crmV2?.stage))
            chatGrading.inspect(current, undefined, now());
        }
        const row = storage.getCustomer(id);
        const lead = row?.body;
        if (!lead?.crmV2 || !followupPool(storage)(lead)) return;
        const input = signals ?? chatGrading.stageInput(lead);
        const next = applyAutoStage(lead, recomputeAutoStage(lead, input),
          { now:now(), evidenceSignature:input.evidenceSignature, evidenceChanged });
        if (next) storage.updateCustomer(id, () => next, { expectedVersion:row.version, crmV2Written:true });
      };
      if (inTransaction || signals) reconcile();
      else storage.transaction(reconcile);
    } catch (error) { warn(error); }
    if (triggerGrade) {
      try {
        const lead = storage.getCustomer(id)?.body;
        if (lead && followupPool(storage)(lead) && !lead.wecom?.removed && !['won','lost'].includes(lead.crmV2?.stage))
          void chatGrading.triggerNow(id).catch(warn);
      } catch (error) { warn(error); }
    }
  }
  function queueGradeEvidence(id, db) {
    dossierQueue.queueDossier(id, db);
    customerFacts.request(id,db);
  }
  const enqueuePrivateReview = (db, trigger) => privateReviews.enqueuePrivateReview(db,trigger);
  const recordings = createRecordings({ sourceEnv, enqueuePrivateReview, storage, folder, getLead, now, logger,
    tenantFor: lead => lead.tenantKey ?? companyIdentity()?.tenantKey,
    canWrite: () => !portraitAcceptance && !sandbox.settings().enabled,
    transcribe: config.transcribe, bridge: config.audioBridge, doubaoAsr: config.doubaoAsr,
    cloud: config.doubaoAsr ? undefined : createCloudTranscription(config.audioAsr, fetchImpl),
    diarize({ row, lead, transcript }, signal) {
      if (sandbox.settings().enabled) return null;
      const key = apiKey();
      if (!key) return null;
      const salesName = row.businessOwner && (accounts.directory.get(row.businessOwner)?.name ??
        (row.businessOwner === lead.owner?.id ? lead.owner?.name : undefined));
      return labelRecordingSpeakers({ ...transcript, duration: row.duration, salesName,
        customerName: lead.name }, { apiKey: key, model: profileModel(env), fetchImpl: speakerModelFetch, signal });
    },
    onUploaded(row) {
      reconcileAutoStage(row.customerId, { triggerGrade:false, inspect:true, evidenceChanged:true });
      storage.afterCommit(() => reconcileAutoStage(row.customerId));
    },
    onEvidence(row, db) {
      queueGradeEvidence(row.customerId, db);
      storage.afterCommit(() => reconcileAutoStage(row.customerId, { evidenceChanged:!row.revokedAt }));
    },
  });
  const loadFeishuReplyKnowledge = createFeishuReplyKnowledge(callFeishuCli, env, readProfile, now, feishuTargets);
  const coachKnowledge = createCoachKnowledge({ storage, now, config:()=>settings.get('feishuTargets'),
    tenant:()=>settings.get('company')?.tenantKey, application:()=>env.DSH_SALES_FEISHU_APP_ID?.trim(),
    app:feishuTransport.application });
  // 军师缺少安全范围时不能退回按环境变量直读文档。其他业务仍走原知识读取器。
  const loadCoachKnowledge = (...args) => coachKnowledge.load(...args);
  loadCoachKnowledge.catalog = () => settings.get('feishuTargets') == null ? undefined : coachKnowledge.load.catalog();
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
  const uploadFeedback = sourceEnv.DSH_SALES_UPLOAD_FEEDBACK === '1' || config.screenshotVlm?.uploadFeedback === true;
  const mobileEvidence = createMobileEvidence({ enqueuePrivateReview, storage, folder, tenantKey: mobileTenant, now, env: sourceEnv,
    screenshotVlm: config.screenshotVlm, uploadFeedback,
    resolveSalesTask: (person, grant) => ({ ...mobileLogin.authorizeSalesTask(person, grant), customerAccess,
      ownerTenantFor: id => accounts.directory.get(id)?.feishu_tenant }),
    mobileAi: config.mobileAi, modelOptions, fetchImpl: rawFetch, ai, sandbox,
    queueDossier: queueGradeEvidence, reconcileAutoStage, onRedlineAlert,
    reviewOwnerForCard: configuredDelivery && redlineCustomerOwner,
    onRedlineResolve: config.redlineOnResolve ?? configuredDelivery?.onResolve });
  const chatWorkspace = createChatWorkspace({
    readRecordings:readMaterials, evidenceMessages: mobileEvidence.screenshotMessages,
    folder,
    loadLeads: activeLeads,
    getLead: id => {
      const lead = leadServices.getLead(id, { direct: true });
      return lead && leadServices.withOwnerName(lead);
    },
    findMember: id => accounts?.mappedMembers(wecomLoginConfig().corpId).find(person => person.id === id),
    loadFeishuReplyKnowledge,
    dossierFor: dossiers.view, gradeOf: lead => chatGrading.view(lead).grade, gradeView: lead => chatGrading.view(lead), unifiedAnalysis,
    generateCaseDraft: input => generateCaseDraft(input, modelOptions()),
    generate: input => generateChatWorkspaceAnalysis(input, modelOptions()),
  });
  const quality = createBehaviorQuality({ storage, profile: readProfile, now, getLead,
    currentEvidence: lead => [...communicationSourcesByDate(lead, dateFor, readMessages, readMaterials).values()].flat(),
    send: (row, card) => feishu.send(row, card), nameFor: id => accounts.directory?.get(id)?.name,
    onSendError: error => logger.warn('[sales-inbox] 行为质检预警待重试', error.code || error.name),
    workbenchUrl: () => workbenchOrigin() || readSyncConfig().notify?.workbenchUrl });
  // 成交记录：由销售登记和逐笔撤销；算进日报、客户状态、飞书总表
  const deals = createCustomerDeals({ storage, now, dateFor, ErrorType: DailyError });
  const { customerAnalysis, tick: analysisTick } = createAnalysisServices({
    storage, logger, reconcileAutoStage,
    folder, readMessages: analysisMessages, readRecordings:readMaterials, chatWorkspace, getLead, dossierQueue, fieldVersion, hasModel, profileModel: () => profileModel(env), generateCustomerAnalysis: input => generateCustomerAnalysis(input, modelOptions()),
    dossiers, originalCustomers, customerMaster, now, ai, chatGrading: portraitAcceptance ? undefined : chatGrading, portraitAcceptance, enablePurchases, readProfile, quality, dateFor, autoPublish,
  });
  // crmV2 存量迁移：只由脚本或管理员显式触发，核心启动时不自动跑
  const crmV2Migration = createCrmV2Migration({ storage, now, contextFor: id => {
    const lead = getLead(id);
    if (!lead) return null;
    let facts = null, outcome = null;
    try { facts = chatWorkspace.customerFacts(lead); } catch { facts = null; }
    try { outcome = unifiedAnalysis()?.latest(lead)?.portrait?.card?.outcome || null; } catch { outcome = null; }
    return { lead, chatGrade: chatGrading.view(lead), confirmedDeal: deals.latestConfirmed(id), outcome,
      purchase: gradeSuggestions?.rating?.(lead) || undefined,
      firstOutgoingAt: facts?.firstOutgoingAt || undefined, lastIncomingAt: facts?.lastIncomingAt || undefined };
  } });
  // 催跟提醒和一户一档使用聊天评级（人工定级优先）。
  const gradeOf = lead => chatGrading.view(lead).grade;
  function lastActivityAt(lead, facts) {
    const times = [lead.crmV2?.lastTouchAt, facts.lastIncomingAt, facts.lastOutgoingAt];
    for (const event of lead.events || []) {
      if (!event.revokedAt && (event.type === 'follow' || event.type === 'touch')) times.push(event.occurredAt || event.at);
    }
    let latest = null;
    for (const value of times) {
      const at = typeof value === 'number' ? value : Date.parse(value);
      if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
    }
    return latest;
  }
  function followStatusOf(lead, facts = chatWorkspace.customerFacts(lead), activityAt = lastActivityAt(lead, facts)) {
    let outcome = null;
    try { outcome = unifiedAnalysis()?.latest(lead)?.portrait?.card?.outcome || null; } catch { outcome = null; }
    return followStatus({ lead, facts, lastActivityAt: activityAt, outcome, deal: deals.latestConfirmed(lead.id),
      rules: followRules(readProfile()), now: now() });
  }
  // 老板关注雷达：跟钱和客户有关的事、没登录的人、企微权限（看板另外再加按人统计的提醒）
  function bossRadar(scoped, restrictWarnings = false, mobileAccess) {
    const DAY = 86400000;
    const at = now();
    const days = ms => Math.max(1, Math.floor(ms / DAY));
    const customers = [];
    for (const lead of activeLeads()) {
      if (!scoped(lead.owner?.id) || lead.wecom?.removed || (mobileAccess && !mobileAccess.access(lead))) continue;
      let last;
      let follow = null;
      try {
        const facts = chatWorkspace.customerFacts(lead);
        last = lastActivityAt(lead, facts);
        follow = followStatusOf(lead, facts, last);
      } catch (error) { logger.warn('[sales-inbox] 雷达读取客户跟进失败', error.message); continue; }
      if (!follow || follow.queueStatus === 'closed') continue;
      const owner = lead.owner?.name || '负责人';
      const rating = chatGrading.view(lead);
      const grade = rating.grade;
      last ??= typeof lead.enteredAt === 'number' ? lead.enteredAt : Date.parse(lead.enteredAt);
      if (isTopProspect(rating) && at - last > 2 * DAY) {
        customers.push({ kind: 'cold', personId: lead.owner?.id, customerId: lead.id, watermark: new Date(last).toISOString(), order: 2,
          label: grade + ' 级客户 ' + lead.name + ' 已经 ' + days(at - last) + ' 天没人跟（' + owner + '）' });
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
    } catch (error) { logger.warn('[sales-inbox] 雷达读取企微权限告警失败', error.message); }
    if (unknown) denied.push('另外 ' + unknown + ' 个企微账号');
    return { customers: customers.slice(0, 40), pendingLogin, denied };
  }
  // 每日补做客户分析，增量同步单独调度。
  const publicationPortrait=(lead,result)=>withFactPortrait(result,customerFacts.publish(lead) && dossiers.view(lead));
  const tableAnalysis={...customerAnalysis,latest:lead=>publicationPortrait(lead,customerAnalysis.latest(lead)),
    analyze:async (lead,...args)=>publicationPortrait(lead,await customerAnalysis.analyze(lead,...args))};
  const aiTable = createAiTableFill({ isManagedByIntakeMaster, folder, storage,
    load: () => activeLeads().filter(lead => !isManualCustomer(lead) || lead.tenantKey === mobileTenant()), analysis: tableAnalysis, readMessages: analysisMessages, readRecordings, gradeView: lead => chatGrading.view(lead),
    settings: feishuTargets.aiTable, feishu: () => feishuTransport.application(), hasModel, now, dateFor, logger,
    // 生产由 M1 进线给企微新客户建行（core.env DSH_SALES_TABLE_ROWS_BY_INTAKE=1），已绑定档案的老客可补行
    rowsByIntake: sourceEnv.DSH_SALES_TABLE_ROWS_BY_INTAKE === '1',
    followStatusOf, deals,
    followupUrls: () => {
      const [target] = followup.folderScope();
      return new Map(target ? storage.doc('customer-followup-bindings').entries()
        .filter(([key, value]) => {
          if (!key.endsWith('|' + target) || !value?.url) return false;
          const id=key.split('|')[0];
          const lead=getLead(id);
          if (!lead?.owner?.id || lead.owner.id!==value.owner) return false;
          const receipt=followup.archiveState(id,lead.owner.id).progress;
          return receipt?.state==='synced' && receipt.url===value.url;
        }).map(([key, value]) => [key.split('|')[0], value.url]) : []);
    },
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
  const businessLines = createBusinessLines({ storage, readSyncConfig });
  const notifyDaily = createDailyGroupNotice({ storage, paused: () => pauseDaily, readSyncConfig, now, logger, groupTarget: feishuTargets.group,
    sendCard: args => sendFeishuGroupText(args, feishu.application) });
  const dailyPeople = () => storage.readOnly && !storage.sqlite ? { accounts: new Map(),
    includes: lead => Boolean(companyIdentity()?.tenantKey) && (!lead.tenantKey || lead.tenantKey === companyIdentity().tenantKey) } :
    storage.read(db => dailyAccountDirectory(db, companyIdentity()?.tenantKey, readSyncConfig().corpId));
  const daily = createDailyService({ paused: () => pauseDaily, tenantForDaily: () => companyIdentity()?.tenantKey,
    reconcileAutoStage,
    deals, notifyDaily, load, updateLead, storage, peopleFor, dailyPeople, includeDailyLead, projectCustomer, readRecordings,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
    dossierQueue, leadBusy: id => leadServices.busy(id), readSyncConfig, uploadConfigured: () => reportServices().dailyConfigured,
    now, logger, ai,
    portraitAcceptance, readProfile, dateFor, uploadTargetVersion: () => reportServices().key,
    gradeOf, gradeView: chatGrading.view });
  const pulseDevices = config.workPulseBridge && createPulseDevices({ storage, now });
  const { notices, feishu, notifySettings } = createNotificationServices({ gradeOf,
    folder, companyIdentity, readSyncConfig, writeSyncConfig, accounts, load: notificationLeads,
    getLead: id => {
      const lead = getLead(id);
      return lead && followupPool(storage)(lead) && !['disabled', 'dismissed', 'placeholder'].includes(accounts.directory?.get(lead.owner?.id)?.status) ? lead : undefined;
    }, peopleFor,
    includeDailyLead, readWeComSyncState, gatewayConfig, env, now, fetchImpl,
    sandbox,
    readRating: gradeSuggestions.rating, groupTarget: feishuTargets.group, bot: () => feishuBot,
  });
  let bossDraftCards = null;
  const cardCallback = createFeishuCardCallback({ readConfig: readSyncConfig, appId: feishu.appId,
    onRedlineResolve: configuredDelivery && (cmd => {
      const actor = reviewerActor(cmd.tenantKey, cmd.appId, cmd.operatorOpenId);
      if (!actor) throw new RequestError(403, '无权处理该红线告警', { code: 'FORBIDDEN_SCOPE' });
      return storage.read(db => mobileEvidence.services(db).redline.resolveAlert({ actor, tenantKey: cmd.tenantKey,
        alertId: cmd.alertId, expectedVersion: cmd.expectedVersion, expectedEvidenceVersion: cmd.expectedEvidenceVersion,
        action: cmd.decision, messageId: cmd.messageId }));
    }),
    onBossDirectiveCard: cmd => {
      if (!bossDraftCards) throw new RequestError(403, '飞书交办未启用');
      return bossDraftCards.handleCardAction(cmd);
    },
    companyIdentity,
    processEvent: createFeishuCardEvents(storage, logger), requireEventId: !hostArchiveCollection, now });
  const workbenchOrigin = () => gatewayConfig()?.origin.origin ||
    publicHttpsOrigin(config.publicOrigin || settings.get('feishu')?.publicOrigin);
  let bossDmQueue = null;
  function readCurrentBotConfig() {
    const { notify, corpId } = readSyncConfig();
    const chatIds = [feishuTargets.group('notifications', notify?.feishu?.chatId), feishuTargets.group('daily', notify?.feishu?.dailyChatId)];
    return { ...readBotConfig(notify, { credentials: noticeCredentials(notify, env), tenant: companyIdentity()?.tenantKey, chatIds, env }), corpId };
  }
  feishuBot = createFeishuBot({ gradeOf: lead => {
    const rating = chatGrading.view(lead);
    return rating.nonTarget ? 'C' : rating.grade;
  }, storage, accounts, load: activeLeads, daily, onCard: payload => cardCallback.handleWs(payload),
    onDirectory: payload => offboarding.feishuEvent(payload),
    onBossDm: input => bossDmQueue?.handleIncoming(input) ?? false,
    loginUrl: () => { const origin = workbenchOrigin(); return origin ? origin + '/sales' : ''; },
    readConfig: readCurrentBotConfig,
    isSandbox: () => sandbox.settings().enabled, editable: botEditable, dateFor, ai, apiKey,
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
  const setup = createSetup({ readProfile, config: settings, storage, sandbox, fetchImpl, gatewayConfig, targets: feishuTargets, publicOrigin: config.publicOrigin,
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
  const r4 = createR4Routes({ setup, sandbox, ai, accounts, wecomLogin, storage, logger, profile, quality,
    connectionStatus: () => connections.status(), connect: ensureSyncDaemon, teamLogin });
  function archiveDeferred(lead) {
    if (!config.cloud || !lead) return false;
    const tenantId=companyIdentity()?.tenantKey;
    const person=accounts.directory.get(lead.owner?.id);
    if (!tenantId || person?.status!=='active' || person.feishu_tenant!==tenantId ||
        person.placeholder || person.sales_removed || !accounts.officeRolesFor(person).sales) return true;
    const actor=actorContext(person.id,accounts.rolesFor(person),null,{tenantId});
    const scope=customerAccess.forTeam(actor,()=>tenantId,id=>accounts.directory.get(id)?.feishu_tenant);
    return !scope.access(lead)?.writable;
  }
  followup = createFollowupServices({ deferred:archiveDeferred, logger, cloud:config.cloud, lastScreenshotAt: mobileEvidence.lastScreenshotAt, storage, settings, accounts, getLead, readMessages: analysisMessages, readRecordings:readMaterials, dossiers, gradeSuggestions,
    feishuAppId: feishu.appId, submittedMessages:mobileEvidence.submittedMessages,
    appointmentReviews, feishuTransport, feishuConfig, originalCustomers, wecomReportTable, customerMaster,
    // 云端只有工作台、没有 Harness 也没接任务桥时，一户一档直接用工作台配置的模型来写
    harness: config.followupHarness || (!config.followupBridge ? createDirectFollowupRunner({ hasModel:()=>!pauseAi && hasModel(), model: () => profileModel(env),
      generate: input => generateFollowupNotes(input, modelOptions()) }) : undefined), canWrite: () => !portraitAcceptance && !sandbox.settings().enabled,
    isSandbox: () => sandbox.settings().enabled, folder, now, companyIdentity, accessTokenFor: feishuLogin.followupAccessToken,
    aiExecution: ai, autoPublish, workbenchOrigin, dateFor, env, targets: feishuTargets, listLeads: () => activeLeads(), gradeFor: lead => chatGrading.view(lead),
    analysisFor: lead => tableAnalysis.latest(lead) || null });
  const configuredCorps = () => [wecomLoginConfig().corpId, ...(readSyncConfig().intakeMaster?.ownedCorpIds ?? [])];
  const explicitBoss = id => Object.hasOwn(officeConfig?.employeeRoles ?? {}, id) &&
    officeConfig.employeeRoles[id]?.boss === 'boss';
  const customerAccess = createCustomerAccess({ storage, now, configuredCorps, explicitBoss });
  function ownedLeadsFor(actor) {
    if (actor?.customers) return activeLeads().filter(lead => actor.customers.access(lead));
    const id = actorId(actor);
    const self = typeof actor === 'string' ? id !== 'manager' : actor?.dataScope === 'SELF';
    return id ? activeLeads(self ? id : undefined)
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
  const salesBoardProvider = { schemaVersion: 1, permission: 'sales:board:read', read(query, _context, _signal, actor) {
    const at = Date.parse(query.asOf);
    const excluded = new Set(dismissedMembers().map(person => person.id));
    const allowed = Array.isArray(query.personIds) ? new Set(query.personIds) : null;
    const dates = boardWindow(at, query.range, query.timezone).dates;
    const scoped = id => typeof id === 'string' && (!allowed || allowed.has(id)) && !id.startsWith('unclaimed-') && !excluded.has(id) &&
      canAccessOwner(actor, id, 'sales:board:read') && canAccessOwner(actor, id, 'boss:board');
    const reviewAllowed = can(actor, 'quality:review');
    const fullDirectory = ['boss:board','sales:board:read'].every(permission =>
      (actor.scopeOf?.(permission) ?? actor.dataScope) === 'ALL');
    const mobileAccess = !actor.boardSummaryOnly && actor.sessionKind === 'boss_feishu' && customerAccess.snapshot({
      actor, session: { sessionKind: actor.sessionKind }, workspaceTenant: mobileTenant,
      ownerTenantFor: id => accounts.directory.get(id)?.feishu_tenant,
    });
    const v2Signals = collectSalesBoardV2Signals({ storage, tenantKey: companyIdentity()?.tenantKey, at, dates,
      profile: readProfile(), fullDirectory, configuredCorps: configuredCorps(), mobileAccess,
      companyRollup:query.companyRollup === true && query.scope === 'ALL',
      allowedPersonIds: allowed, scoped, accounts, reviewAllowed, customerFactsCompact: chatWorkspace.customerFactsCompact,
      canReviewOwner: id => canAccessOwner(actor, id, 'quality:review') });
    return salesBoardProjection({ daily, v2Signals, allowedPersonIds: allowed, radar: actor.boardSummaryOnly ? null : scoped => bossRadar(scoped, allowed !== null, mobileAccess),
      handledRadar: () => storage.doc('boss-radar-handled').get(companyIdentity()?.tenantKey || 'default') || {},
      quality: quality.summaries, profile: readProfile(), reviewAllowed,
      customerDetails: can(actor, 'customers:read'), at, dates, scoped });
  } };
  const boardPeople = () => accounts.members().filter(row => row.status === 'active' && row.feishu_tenant === companyIdentity()?.tenantKey)
    .map(row => ({ personId: row.id, name: row.name,
      department: accounts.rolesFor(row).includes('sales_rep') ? 'sales' : null }));
  const bossBoard = createBossBoard({ registry: () => platform, profile: readProfile, now, people: boardPeople });
  const officeApp = () => getApp() || (oauth && { id: oauth.appId, secret: oauth.appSecret });
  const mobileRedirect = config.mobileFeishu?.redirect ?? oauth?.mobileRedirect;
  const mobileLogin = createMobileAuthRoutes({ storage, accounts, companyIdentity, getApp: officeApp, fetchImpl, now,
    refreshSalesProfile: person => offboarding.refreshProfile(person, { force: true }),
    settings: { ...oauth, mobileRedirect }, officeCallback: url => office.mobileCallback(url) });
  const privateReviews = createPrivateReviews({ readProfile, dossierFor:dossiers.view, storage, accounts, customerAccess, workspaceTenant:mobileTenant,
    contactView:lead=>customerFacts.enabled(lead) ? dossiers.view(lead) : undefined,
    mobileAuth:mobileLogin.mobileAuth, ratingFor:gradeSuggestions.rating, sourceEnv, now, logger });
  const salesTeam = accounts && createSalesTeam({
    issuePcSession(session, parentToken) {
      const issued = mobileLogin.issuePcSession(session, parentToken);
      if (!['sales_pc','sales_wecom'].includes(issued.sessionKind)) return issued;
      // UI hint only. The read still checks this ticket, its parent and live ownership.
      return { ...issued,
        ...(cohortReviewEnabled(sourceEnv, session.person.id) && { cohortReviewFor: session.person.id }),
        ...(dispositionEnabled(sourceEnv, session.person.id) && { disposition: true }),
        ...(materialFocusEnabled(sourceEnv, session.person.id) && { materialFocus: true }),
        ...(overnightCardEnabled(sourceEnv, session.person.id) && { overnightCard: true }),
        ...(privateReviewEnabled(sourceEnv, session.person.id) && { privateReview: true }),
        ...(sourceEnv.DSH_SALES_MATERIAL_REVIEW_UI === '1' && { materialReviewUi: true }),
        ...(sourceEnv.DSH_SALES_MD_BATCH === '1' && { mdBatch: true }) };
    },
    customersFor: actor => customerAccess.forTeam(actor, mobileTenant, id => accounts.directory.get(id)?.feishu_tenant),
    accounts, daily, chatWorkspace, feishuLogin, companyIdentity, wecomLogin, secure: config.secure, followup, knowledge, recordings,
    readOnlyResponse, notifySettings, businessLines, transferCustomer: (session, body) => leadServices.transferCustomer(session, body),
    leadsFor: (actor, options) => leadServices.projectCustomers(ownedLeadsFor(actor), actor, options), ownedLeadsFor,
    customerById: (id, actor) => leadServices.projectCustomerById(leadServices.getLead(id, { direct: true }), actor),
    masterConfigured, aiTableOnly, r4, transcriptionAvailable: !portraitAcceptance && !sandbox.settings().enabled,
    enableSalesView: true, bossBoard, timezone: profile.timezone,
    notificationStatus: async () => ({ notifications: notices.status(), newFriendGroup: newFriends.status(),
      intake: intakeStatus(), analysisCalls: customerAnalysis.status(),
      noContactPermission: contactPermissionWarnings(now()),
      feishu: await checkFeishu() }),
  });
  const leadServices = createLeadServices({ storage, reconcileAutoStage, lastScreenshotAt: mobileEvidence.lastScreenshotAt, dossierConfig, dossierQueue, accounts, wecomLoginConfig, chatGrading,
    chatWorkspace, autoGradeEnabled, gradeSuggestions, masterConfigured, originalCustomers, dossiers, customerMaster,
    callFeishu, wecomReportTable, readSyncConfig, readOnlyResponse, companyIdentity,
    retired: table => feishuTargets.retired(feishuTargets.table('wecom')?.base || feishuConfig.base, table).status === 'retired',
    onIntake: () => portraitAcceptance ? undefined : notices.tick(), legacyWorker: legacyDaemon,
    publish: (...args) => platform.context('sales').publish(...args),
    uploadNewCustomer, aiTableOnly, ensureAiRow, autoPublish,
    portraitCard(lead) {
      const latest=unifiedAnalysis()?.latest(lead);
      if (!latest) return;
      return withFactPortrait(latest,customerFacts.enabled(lead) && dossiers.view(lead))?.portrait?.card;
    }, followStatusOf,
    logger, now, sandbox, transcriptionAvailable: !portraitAcceptance && !sandbox.settings().enabled });
  const { payload, withLeadRefresh, importWeCom, changeWeComLifecycle } = leadServices;
  const wecomWorker = request => legacyDaemon && leadServices.wecomWorker(request);
  const recordingLinks = createRecordingLinks({ storage, now, recordings, signingKey: settings.recordingSigningKey });
  const screenshotLinks = createScreenshotLinks({ storage, now, directory: join(folder, 'sales-screenshots'), signingKey: settings.screenshotSigningKey });
  const privateReviewAvailable = () => !pauseAi && !portraitAcceptance && !config.pauseAi &&
    sourceEnv.DSH_SALES_PAUSE_AI !== '1' && sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && !sandbox.settings().enabled;
  const mobileAiBudget = createMobileAiBudget({ storage, mobileAi: config.mobileAi, now,
    ...privateReviewLimits(sourceEnv),privateReviewAvailable });
  // The queue owns retries. Do not multiply one charged attempt by transport retries.
  const reviewFetch = sandbox.guard(ai.wrapModel(rawFetch,{attempts:1,timeoutMs:25000}));
  const reviewWorker = createPrivateReviewWorker({ reviews:privateReviews, sourceEnv, clock, now,
    budget:mobileAiBudget, modelOptions:()=>({...modelOptions(),fetchImpl:reviewFetch}),
    generate:config.generatePrivateReview, loadKnowledge:loadCoachKnowledge,
    materials:{chatWorkspace,readRecordings:factMaterials,customerFacts,dossiers,gradeView:chatGrading.view},
    available:()=>privateReviewAvailable() && config.mobileAi?.enabled===true &&
      (typeof config.generatePrivateReview==='function' || hasModel()) });
  const planModel = createPlanModel({ modelOptions, budget: mobileAiBudget,
    latest: lead => customerAnalysis.latest(lead), signature: lead => customerAnalysis.signature(lead),
    available: () => config.mobileAi?.enabled === true && !pauseAi && !sandbox.settings().enabled && hasModel() });
  function cohortOptions(at) {
    const profile = readProfile();
    return { storage, sourceEnv, tenantKey:companyIdentity()?.tenantKey, at, profile, date:lastCompletedDate(at,profile),
      accounts, configuredCorps:configuredCorps(), customerAccess, ratingFor:gradeSuggestions.rating,
      checkpoint:cohortSync.checkpoint() };
  }
  const manualNotices = createManualCustomerNotices({ storage, businessLines, feishuTargets, readSyncConfig,
    workbenchOrigin, workspaceTenant: mobileTenant, aiTable, sendFeishuGroupText, now, logger, disabled: () => portraitAcceptance || sandbox.settings().enabled });
  const mobileCustomers = createMobileCustomersRoutes({
    manualNotices, configuredCorps,
    sourceEnv, enqueuePrivateReview, currentEvidenceSignature, recomputeAutoStage, reconcileAutoStage,
    cohortReview(identity, request) {
      if (!matchesDesktopLogin(request.headers.get('cookie'), identity.session))
        throw new RequestError(403, '请使用当前电脑登录会话', {code:'MOBILE_ACCESS_REVOKED'});
      return collectMyCohort(identity, sourceEnv, () => cohortOptions(now()));
    },
    ratingFor:gradeSuggestions.rating, gradeView:chatGrading.view, storage, dossiers, customerAccess, recordingLinks, recordings, screenshotLinks, readProfile, queueDossier: dossierQueue.queueDossier,
    queueMaterial: (id,db)=>{ dossierQueue.queueDossier(id,db); customerFacts.request(id,db); },
    archiveState:followup.archiveState, archivedCustomers:followup.archivedCustomers,
    planModel,
    regrade: chatGrading.enqueueRegrade, lastScreenshotAt: mobileEvidence.lastScreenshotAt, mobileAuth: mobileLogin.mobileAuth, deals, now,
    activeSalesMembers: accounts.activeSalesMembers,
    customerFactsCompact: chatWorkspace.customerFactsCompact, checkPromises: config.checkPromises ?? checkPromisesFromRedlines });
  const resolveMobileActor = config.resolveMobileActor ?? (request => mobileLogin.mobileAuth(request, { sessionKind: 'boss_feishu' }).actor);
  // The journal formerly inherited the platform-specific cutoff. Preserve its existing
  // schedule across upgrades, independently of subsequent sales report settings.
  function journalCutoff() {
    const clockSettings = storage.doc('work-journal-clock');
    const saved = clockSettings.get('cutoff');
    if (saved) return saved;
    const business = readProfile();
    const cutoff = business.revision > 1 ? business.daily.cutoff : hostArchiveCollection ? '21:30' : '19:00';
    if (!storage.readOnly) clockSettings.set('cutoff', cutoff);
    return cutoff;
  }
  const journalTime = config.createWorkJournal && journalCutoff();
  const journal = config.createWorkJournal?.({ storage, accounts, feishuLogin, companyIdentity, officeConfig: config.office,
    readTargets: () => settings.get('feishuTargets'), feishuApp: officeApp, fetchImpl, modelKey: apiKey,
    clock: { now, date: dateFor, at: dateFor.instant, timezone: profile.timezone, cutoff: () => journalTime },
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
  const directorySync = createDirectorySync({ storage, claimDatabase, directory: accounts?.directory, config: wecomLoginConfig,
    tenant: () => companyIdentity()?.tenantKey, env: sourceEnv, fetchImpl, now,
    paused: () => !automaticJobs || !accounts?.directory || sandbox.settings().enabled });
  const offboarding = createOffboarding({ storage, accounts, settings, initialMode: config.offboarding?.wecomInherit,
    initialReconcileAt: config.offboarding?.reconcileAt,
    departments: config.office?.departments,
    now, timezone: profile.timezone, logger,
    tenant: () => companyIdentity()?.tenantKey, appId: () => officeApp()?.id,
    rolesFor: person => accounts.officeRolesFor(person, config.office),
    onEmploymentRevoked: journal?.revoke,
    platforms,
    publish: (...args) => platform.context('sales').publish(...args) });
  const ownershipReview = createOwnershipReview({ storage, accounts, customerAccess, offboarding, office:officeConfig,
    tenant:()=>companyIdentity()?.tenantKey, config:wecomLoginConfig, database:claimDatabase,
    credentials:corp=>config.resolveWeComCorpCredentials?.(corp) ?? readSyncConfig(),
    env:sourceEnv, now, automaticJobs, paused:()=>!accounts?.directory || sandbox.settings().enabled || portraitAcceptance });
  const directoryCallback = createFeishuEventCallback({ now, allowed: botEditable, ingest: payload => {
    if (isEmployeeDirectoryEvent(payload)) return offboarding.feishuEvent(payload);
    return feishuBot.ingest(payload, 'callback');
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

  const connections = createConnectionRoutes({ configView, load, aiTableStatus: () => aiTableOnly() ? aiTable.status() : null, checkFeishu, notices, intakeStatus, newFriendStatus: () => newFriends.status(), notifySettings, customerAnalysis,
    readSyncConfig, writeSyncConfig, restartSyncDaemon, ensureSyncDaemon, payload, fetchImpl, workerHome,
    hostArchiveCollection, syncStatus: legacyDaemon ? undefined : daemon.health, workerPort: config.workerPort, workerLogStatus: config.harnessEntry === false ? daemon.logStatus : undefined });
  const teamRoutes = createTeamRoutes({ home: HERE, salesTeam, wecomLogin, harnessEntry: config.harnessEntry,
    workbenchOrigin, callbackUrl: () => wecomLoginConfig().redirectUrl });
  const accountsRoute = createAccountsRoute({
    accounts, teamLogin, feishuLogin, wecomLoginConfig, companyIdentity, readOnlyResponse, readSyncConfig, storage, settings,
  });
  const workspaceAsset = (file, type) => staticAsset(join(HERE, file), type);
  const readFollowupTarget=()=>{
    if (!followup.readTarget) return feishuTargets.value('followup',settings.get('followup'));
    // validateFollowupTarget only returns a target when enabled, and drops the enabled flag.
    const target=followup.readTarget();
    return target && {...target,enabled:true};
  };
  const archiveOptions={storage,accounts,readFollowupTarget};
  const models=config.distillModel===undefined
    ? createPlaybookModelAdapters({modelOptions,fetchImpl:rawFetch,ai,sandbox}) : {};
  const playbookService=createPlaybookService({storage,sourceEnv,config,sandbox,accounts,now,clock,logger,
    pauseAi,portraitAcceptance,readFollowupTarget,hasModel:models.distillModel && hasModel,
    distillModel:config.distillModel ?? models.distillModel,
    mergeModel:config.mergeModel===undefined ? models.mergeModel : config.mergeModel,
    ...(config.readArchiveMaterials===undefined && {
      readArchiveMaterials:createArchiveMaterialReader(archiveOptions),
      syncBoundArchiveCursors:config.syncBoundArchiveCursors ?? createBoundArchiveCursorSync(archiveOptions),
      readWorkbenchEvidence:config.readWorkbenchEvidence ?? createWorkbenchEvidenceReader(archiveOptions),
    }),
    readKnowledgeTarget:()=>feishuTargets.knowledge() ?? {tenantKey:mobileTenant()},
    transport:config.playbookTransport ?? (()=>{
      const api=feishuTransport.application();
      return api && createFollowupFeishuTransport(api,{accessTokenFor:feishuLogin.followupAccessToken});
    })});
  const coachInputAvailable = () => !portraitAcceptance && !config.pauseAi && sourceEnv.DSH_SALES_PAUSE_AI !== '1' &&
    sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && sourceEnv.DSH_SALES_SANDBOX !== '1' &&
    !sandbox.settings().enabled && !ai.isPaused();
  const voiceInput = createVoiceInputService({
    apiKey:sourceEnv.DSH_SALES_DOUBAO_ASR_KEY, mode:sourceEnv.DSH_VOICE_INPUT_MODE, env:sourceEnv,
    fetchImpl:rawFetch, now, doubaoAsr:config.doubaoAsr, adapter:config.voiceInput,
    available:coachInputAvailable,
  });
  const coachServices = { storage, sourceEnv, playbookService, restrictionPolicy:playbookService.restrictionPolicy,
    pricingSourceGuard:() => pricingSourceGuardEnabled(sourceEnv), mobileAuth: mobileLogin.mobileAuth, budget: mobileAiBudget, now,
    loadKnowledge: loadCoachKnowledge, generate: createCoachModel({ modelOptions, fetchImpl: rawFetch, ai, sandbox }) };
  const customerCoach = { ...coachServices, customerFacts, gradeView:chatGrading.view, customerAccess, chatWorkspace, dossiers, readRecordings:readMaterials,
    readProfile, ratingFor:gradeSuggestions.rating, confirmedBatch:config.confirmedBatch ?? mobileEvidence.confirmedBatch,
    log:row => logger.info?.(row) };
  const readDeps = {
    storage, sourceEnv, logger, now, accounts, explicitBoss, companyIdentity, readProfile,
    configuredCorps, customerAccess, cohortOptions, daily, ratingFor: gradeSuggestions.rating,
    customerFactsCompact: chatWorkspace.customerFactsCompact,
  };
  const readTools = createSalesReadTools({
    ...readDeps, mobileAuth: mobileLogin.mobileAuth, readTeamSession: cookie => office.readTeamSession(cookie),
  });
  const directivesEnabled = () => sourceEnv.DSH_BOSS_DIRECTIVES === '1' && automaticJobs &&
    sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && sourceEnv.DSH_SALES_SANDBOX !== '1';
  const directiveCards = createDirectiveFeishuCards({ storage, directory:accounts.directory, feishu, sandbox,
    publicOrigin:workbenchOrigin, enabled:directivesEnabled, now, logger,
    validateDelivery:(db,row) => directiveBus.validateDelivery(db,row) });
  const directiveBus = createDirectiveBus({ storage, now, accounts, notifications:directiveCards, sourceEnv });
  directiveBus.registerDepartmentAdapter(createSalesAdapter(readDeps));
  const overdueReminders = directivesEnabled() && sourceEnv.DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER === '1'
    ? createDirectiveOverdueReminders({ storage, accounts, sourceEnv, explicitBoss:currentBoss, companyIdentity,
        feishu, sandbox, publicOrigin:workbenchOrigin, enabled:directivesEnabled, now, validateDelivery:directiveBus.validateDelivery })
    : null;
  const handlers = new Map([
    [salesDirectivesSpec.path, createSalesDirectivesRoute({ mobileAuth:mobileLogin.mobileAuth, sourceEnv, bus:directiveBus })],
    ...readTools.routes,
    ...mobileLogin.handlers,
    ...createMobileBossRoutes({ mobileAuth: mobileLogin.mobileAuth, storage, now,
      explicitBoss,
      readBoard: (actor, range) => withReadProjectionSync(() => {
        const scope = actor.scopeOf('boss:board');
        const personIds = boardPeople().map(row => row.personId).filter(id => canAccessOwner(actor, id, 'boss:board'));
        return salesBoardProvider.read({ range, scope, personIds, companyRollup: scope === 'ALL',
          asOf: new Date(now()).toISOString(), timezone: readProfile().timezone }, null, null, actor);
      }) }),
    ...createMobileWecomRoutes({ storage, mobileLogin, wecomLoginConfig, sidebarConfig: () => config.wecom ?? readSyncConfig(), workbenchOrigin, fetchImpl, now }),
    ...createTacticRoutes({ storage, mobileAuth: mobileLogin.mobileAuth, sourceEnv, now }),
    ...createTeamCohortRoutes({ mobileAuth: mobileLogin.mobileAuth, sourceEnv, logger, getOptions: () => cohortOptions(now()) }),
    ...createEvidenceRoutes({ privateReviews, mobile: mobileEvidence, storage, mobileAuth: mobileLogin.mobileAuth, tenantKey: mobileTenant,
      sourceEnv, matchesDesktopLogin,
      customerAccess, recordingLinks, screenshotLinks, ratingFor: gradeSuggestions.rating, now,recordings,
      async analyzeSpeakers(actor,source,lead,contacts,signal) {
        if(pauseAi || !hasModel() || sandbox.settings().enabled)return;
        return mobileAiBudget.run(actor,async deadline=>{
          const {result}=await generateFollowupNotes({instructions:speakerInstructions,
            context:{...speakerPrompt(source,lead),contacts},signal:AbortSignal.any([signal,deadline])},modelOptions());
          return result;
        },{timeoutMs:55000});
      } }),
    [generalCoachRouteSpec.path, createGeneralCoachRoute(coachServices)],
    [coachRouteSpec.path, createCoachRoute(customerCoach)],
    [coachScreenshotRouteSpec.path, createCoachScreenshotRoute({
      mobileAuth:mobileLogin.mobileAuth, matchesDesktopLogin, now, screenshotVlm:mobileEvidence.screenshotParser,
      available:coachInputAvailable,
    })],
    [voiceRouteSpec.path, createVoiceRoute({ mobileAuth:mobileLogin.mobileAuth, matchesDesktopLogin, voiceInput })],
    [chatSpec.path, createChatRoute(customerCoach)],
    ...chatReadRoutes(customerCoach),
    [mobileCustomersRouteSpec.path, mobileCustomers], [dealsRouteSpec.path, mobileCustomers], [revokeDealRouteSpec.path, mobileCustomers], [mobileRecordingUploadSpec.path, mobileCustomers],
    [viewAuditRouteSpec.path, createViewAuditRoute({ storage, mobileAuth: mobileLogin.mobileAuth })],
    [wecomAccountsRouteSpec.path, createWecomAccountsRoute({ storage, observation: directorySync.observation, mobileAuth: mobileLogin.mobileAuth, now,
      configuredCorps })],
    [tagSuggestionsRouteSpec.path, createTagSuggestionsRoute({ storage, mobileAuth: mobileLogin.mobileAuth, readProfile, now })],
    [momentsRouteSpec.path, createMomentsRoute({ mobileAuth: mobileLogin.mobileAuth })],
    ...createMomentsScheduleRoutes({ mobileAuth: mobileLogin.mobileAuth }),
    ['/api/sales/knowledge', () => knowledge()],
    ...['session-info', 'setup', 'ai-shadow', 'onboarding', 'business-profile', 'behavior-quality'].map(name =>
      ['/api/sales/' + name, request => r4.handle(name, request)]),
    ['/api/sales/boss-board', salesTeam],
    ['/api/sales/boss-radar', salesTeam],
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
    ...connections.routes,
    ['/sales/api/lead', createLeadCallback({ load, payload, wecomWorker, importWeCom, changeWeComLifecycle,
      wecomRows: leadServices.wecomRows, discoverMembers,
      withLeadRefresh, analyzeLeads, readMessages, hasModel,
      customerAnalysis, repairEnvironment, connections, logger, now, portraitAcceptance,
      intakeAllowed: () => !residentSetting() || intakeEnabled() })],
    ['/sales/team', teamRoutes.handleSalesTeam],
    ['/sales/team-api', teamRoutes.handleSalesTeam],
    ['/sales/m', config.mobileSpaHandler ?? createMobileSpaHandler()],
    ['/sales/m-api', (request, ...rest) => {
      if (request?.url && new URL(request.url).pathname.startsWith(READ_TOOLS_PATH + '/'))
        return readToolError(new RequestError(404));
      return config.mobileApiHandler ? config.mobileApiHandler(request, ...rest)
        : reply(501, { code: 'NOT_IMPLEMENTED', error: '移动业务接口尚未启用' });
    }],
    ['/sales/team-static', teamRoutes.handleSalesTeam],
    ['/sales/wecom-return', teamRoutes.receiveWecomLogin],
    [disabledCollectorPaths.host, teamRoutes.handleHostWeComOnboarding],
    [feishuCallbackPath, feishuLogin.callback || (() => reply(404, { error: '找不到此操作' }))],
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
      if (storage.readOnly && request && request.method !== 'GET' && spec.path !== disabledCollectorPaths.host &&
          !(spec.path === '/sales/team-api' && disabledCollectorPaths.team.includes(new URL(request.url).pathname)) &&
          !['/api/sales/setup', '/api/sales/ai-shadow'].includes(spec.path) &&
          !(spec.path === '/sales/team-api' && /\/(?:setup|ai-shadow)$/.test(new URL(request.url).pathname))) throw storage.unavailable();
      const dispatch = () => platform.dispatch(dispatchPath(spec, request), request);
      return await (request?.method === 'GET' && projectionReads.has(new URL(request.url).pathname)
        ? withReadProjection(dispatch) : dispatch());
    } catch (error) {
      if (isReadToolsPath(spec.path) || (spec.path === '/sales/m-api' && isReadToolsPath(URL.parse(request?.url)?.pathname)))
        return readToolError(error);
      const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
      if (!known) logger.error('[sales-inbox]', error);
      return reply(error.status ?? 500, { error: known ? error.message : '暂时无法读取或保存客资',
        ...(error instanceof RequestError && error.code && { code: error.code }), ...error.customerFlags });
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
  const scheduledFollowup = config.followupHarness || config.followupBridge || !portraitAcceptance && followup.automatic();
  const intakeHostSync = automaticJobs && eventFeed
    ? createIntakeHostSync({ storage: receptionIntakeStorage(storage, accounts, officeConfig, sourceEnv), deals, now, tenantKey: () => companyIdentity()?.tenantKey,
      configuredCorps: () => [...configuredCorps(), readSyncConfig().corpId, ...(masterConfig.ownedCorpIds ?? [])],
      resolveOwner: (...args) => accounts.directory.leadOwner(...args),
      fetchEvents: masterConfig.fetchEvents ?? intakeEventsFetcher(masterConfig, fetchImpl),
      accountHealth: masterConfig.accountHealth ?? config.accountHealth,
      onError: error => logger.warn('[sales-inbox] 账号健康告警待重试', error.message) }) : null;
  const cohortSync = observeCohortSync(intakeHostSync, now);
  async function runFollowup(stopped) {
    if (sandbox.settings().enabled && !portraitAcceptance) return;
    await followup.tick({stopped,manualOnly:portraitAcceptance});
    followup.checkHealth();
    if (!portraitAcceptance && !stopped()) await followup.prepareNextFolder(stopped);
  }
  // A live file may revoke an in-memory grant, never add a new one.
  function currentBoss(id) {
    if (!explicitBoss(id)) return false;
    const file = config.brainConfigFile || sourceEnv.DSH_SALES_CORE_CONFIG;
    if (!file) return true;
    try {
      const live = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      const roles = live.office?.employeeRoles?.[id];
      return roles?.boss === 'boss' && roles.sales === officeConfig.employeeRoles[id].sales;
    } catch { return false; }
  }
  const brainDay = (at = now()) => lastCompletedDate(at, { timezone:'Asia/Shanghai', daily:{ cutoff:'22:00' } });
  const brainStore = createBrainStore({ storage, now, businessDate:brainDay });
  const turnProgress = createBrainTurnProgress({ now });
  const bossDeps = {
    accounts, explicitBoss:currentBoss, companyIdentity, teamAppId:() => feishuLogin.teamAppId(),
    businessDate:brainDay, hasModel:() => typeof config.generateBrainTurn === 'function' || hasModel(),
  };
  const brainTools = Object.freeze({
    ...createBrainToolRegistry(readDeps),
    resolveActor:request => resolveBossBrainActor({ request, deps:bossDeps, env:sourceEnv, touch:false }),
  });
  const budget = createBrainBudget({ ...bossDeps, storage, now, sourceEnv, ai, sandbox,
    pauseAi:() => pauseAi || portraitAcceptance || config.pauseAi });
  const generate = createBrainAdapter({ sourceEnv, modelOptions, fetchImpl:sandbox.guard(rawFetch),
    generateBrainTurn:config.generateBrainTurn });
  const briefEnabled = () => sourceEnv.DSH_BOSS_DAILY_BRIEF_PUSH === '1' && automaticJobs &&
    sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && sourceEnv.DSH_SALES_SANDBOX !== '1';
  const dailyBriefAi = briefEnabled()
    ? createBossDailyBriefAi({
        storage, sourceEnv, ai, sandbox,
        pauseAi: () => pauseAi || portraitAcceptance || config.pauseAi,
        hasModel: bossDeps.hasModel,
        modelOptions,
        fetchImpl: sandbox.guard(rawFetch),
        generateBrainTurn: config.generateBrainTurn,
      })
    : null;
  const dailyBriefDelivery = briefEnabled()
    ? createBossDailyBriefDelivery({ storage, accounts, sourceEnv, explicitBoss:currentBoss, companyIdentity,
        configuredCorps, cohortCheckpoint:cohortSync.checkpoint, feishu, sandbox, enabled:briefEnabled,
        buildAiComment: dailyBriefAi.buildAiComment,
        now, logger, backfillCutoffHour:10 })
    : null;
  const bossDmConfigured = automaticJobs &&
    sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && sourceEnv.DSH_SALES_SANDBOX !== '1' &&
    feishuBossBrainEntryEnabled(sourceEnv);
  if (bossDmConfigured) {
    if (feishuBossDirectivesEntryEnabled(sourceEnv)) {
      bossDraftCards = createFeishuBossDraftCards({
        ...bossDeps, storage, sourceEnv, directiveBus, feishu, sandbox,
        readBotConfig: readCurrentBotConfig, enabled: botEditable, now,
      });
    }
    bossDmQueue = createFeishuBossDmQueue({
      directiveBus,
      draftCards: bossDraftCards,
      publicOrigin: workbenchOrigin,
      storage, accounts, companyIdentity,
      explicitBoss: currentBoss,
      sourceEnv,
      businessDate: brainDay,
      brainStore,
      orchestrator: createBrainOrchestrator({ brainStore, brainTools, budget, generate, directiveBus }),
      feishu,
      readBotConfig: readCurrentBotConfig,
      sandbox,
      enabled: botEditable,
      now, logger,
    });
  }
  const scheduler = createScheduler(storage.readOnly ? [] : [
    ...(automaticJobs && ownershipReview.jobEnabled() ? [
      ['wecom-transfer-check', transferCheckInterval, stopped => ownershipReview.jobEnabled() &&
        !sandbox.settings().enabled && ownershipReview.checkTransfers({stopped}), '企微接替回执核验失败'],
    ] : []),
    ...(automaticJobs && directorySync.enabled() ? [
      ['wecom-directory', directoryInterval, stopped => directorySync.enabled() &&
        !sandbox.settings().enabled && directorySync.sync(stopped), '企微工作号目录同步失败'],
    ] : []),
    ...(automaticJobs ? [
      ['boss-brain-cleanup', 60 * 60_000, brainStore.cleanup, '老板大脑过期会话清理失败', { unref:true, immediate:true }],
    ] : []),
    ...(bossDraftCards ? [['feishu-boss-draft-patch', 5000, stopped => bossDraftCards.tick(stopped), '飞书交办预览卡刷新失败', { unref:true, immediate:true }]] : []),
    ...(bossDmQueue ? [['feishu-boss-dm', 1000, stopped => bossDmQueue.tick(stopped), '飞书老板私聊处理失败', { unref:true, immediate:true }]] : []),
    ...(!portraitAcceptance && !feishuTargets.legacyEnabled() ? [
      ['coach-knowledge', 30000, () => !sandbox.settings().enabled && coachKnowledge.sync(),
        '军师知识库同步失败', {unref:true, immediate:true}],
    ] : []),
    ...(intakeHostSync ? [['intake-consumer', 30000, cohortSync.syncOnce, '进客事件同步失败']] : []),
    ...(portraitAcceptance ? [] : journal?.tasks ?? []),
    ...(!portraitAcceptance ? [['office-offboarding', 60000, stopped => botEditable() && offboarding.tick(stopped), '员工离职任务待重试']] : []),
    ...(config.workPulseBridge && !portraitAcceptance ? [['work-pulse-attachments', 60000, async stopped => {
      if (!pauseDaily && reportServices().dailyConfigured && !sandbox.settings().enabled) await dailyUpload.retryAttachments(stopped);
    }, '工作详报补充字段待重试']] : []),
    ...(directivesEnabled() ? [['directive-feishu-cards', 15000, directiveCards.tick, '交办卡片投递失败']] : []),
    ...(overdueReminders ? [['directive-overdue-reminders', 60000, overdueReminders.tick, '交办超期提醒投递失败']] : []),
    ...(dailyBriefDelivery ? [['boss-daily-brief', 15000, dailyBriefDelivery.tick, '老板经营简报投递失败']] : []),
    ...(!portraitAcceptance ? [
      ['manual-customer-notices', 15000, manualNotices.tick, '手动客资群播报重试失败'],
      ['manual-table-deletions', 15000, stopped => aiTable.tickDeletions(() => stopped() || sandbox.settings().enabled), '手动客资总表删行补偿失败'],
      ['ai-table-fill', 60000, stopped => !sandbox.settings().enabled && aiTable.tick(stopped), '客户跟进总表自动填写失败'],
      ['ai-table-basics', 120000, stopped => !sandbox.settings().enabled && aiTable.basics(stopped), '客户跟进总表新客户建行失败'],
      // 整轮扫描共用一次读缓存：跟进状态、成交评级里的全局查询每轮只算一次（不加时 361 位客户约 50 秒，加了约 1 秒）
      ['ai-table-sync', 120000, stopped => !sandbox.settings().enabled && withReadProjection(() => aiTable.sync(stopped)), '客户跟进总表增量同步失败'],
    ] : []),
    ...(!portraitAcceptance && platform.hasSubscribers ? [['platform-outbox', 2000, platform.drain, '平台事件投递失败']] : []),
    // Each slot has its own timer so a slow request or speaker model cannot block the others.
    ...(!config.audioBridge && !portraitAcceptance && !(config.doubaoAsr && pauseAi)
      ? Array.from({ length: recordings.workerCount }, (_, index) => [
        index ? 'audio-transcription-' + (index + 1) : 'audio-transcription', 2000, recordings.tick, '录音转写任务处理失败',
      ]) : []),
    ...(!portraitAcceptance ? [['chat-grading', 60000, stopped => chatGrading.tick(stopped), '客户评级任务暂时无法处理']] : []),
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
        if (!storage.readOnly) pruneViewAudit(storage, at);
        if (!storage.readOnly) pruneChat(storage, at);
        recordings.cleanupRevokedMedia(30);
      }, '已撤销录音物理文件清理失败'],
      ['daily-upload', 60000, stopped => !pauseDaily && daily.tick(stopped), '日报自动上传任务失败'],
      ['customer-analysis', 10000, async stopped => {
        if (!scheduledFollowup && followup.automatic()) await runFollowup(stopped);
        if (!stopped()) await analysisTick(stopped);
      }, '客户档案任务暂时无法处理'],
    ] : []),
    ...(scheduledFollowup ? [
      ['customer-followup', 6000, runFollowup, '客户跟进档案任务暂时无法处理'],
    ] : []),
    ...(!legacyDaemon && !eventFeed && (!portraitAcceptance || intakeEnabled()) ? [['wecom-api-sync', 5000, daemon.tick, '企微同步失败']] : []),
    ...(capabilities.wecomApiSync === 'legacy-worker' && pollEnabled() ? [
      ['wecom-sync', 15000, () => pollEnabled() && daemon.ensure(), '企微同步器启动失败'],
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
      playbookService.prepare();
      try {
        const service = resolveScreenshotVlm(config.screenshotVlm, modelOptions);
        (logger.info ?? logger.log)?.call(logger, screenshotServiceLabel(service));
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        logger.warn?.(error.message);
      }
      if (automaticJobs) mobileEvidence.start();
    } catch (error) {
      storage.close();
      release?.();
      throw error;
    }
    if (portraitAcceptance) logger.log('[sales-inbox] 画像验收模式：' + (approvedIntake() ?
      '进线、原表和测试群提醒按确认范围常驻运行' : '仅处理手动发起的跟进整理'));
    followup.resume();
    recordings.resume();
    daemon.start();
    scheduler.start();
    // 这些任务独立持有计时器，不在 scheduler.health() 中。
    if (automaticJobs) {
      playbookService.start();
      reviewWorker.start();
      externalDelivery?.start();
      const services = [...(config.alertDeliveryServices ?? [])];
      if (onRedlineAlert) services.push({ retryPendingAlerts: mobileEvidence.services().redline.retryPendingAlerts });
      if (services.length) alertDelivery = startAlertDeliveryLoop({
        services, intervalMs: config.alertDeliveryIntervalMs, clock, now,
        onError: error => logger.error('[sales-inbox] 告警重试失败', error),
      });
    }
    active = true;
    feishuBot.start();
    startup = platform.start();
    return startup;
  }
  function quiesce() {
    active = false;
    reviewWorker.stop();
    coachKnowledge.stop();
    return Promise.all([playbookService.stop(), externalDelivery?.stop(), mobileEvidence.stop(), alertDelivery?.stop(), feishuBot.stop(), scheduler.stop(), followup.pause(), recordings.pause()]);
  }
  function stop() {
    return stopping ??= (async () => {
      const results = await Promise.allSettled([quiesce(), daemon.stop(), startup]);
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
      ...(config.doubaoAsr && { recordingAsr: { provider: 'volc.seedasr.auc', paused: pauseAi } }),
      ...(journal && { workJournal: journal.health() }),
    };
  }
  const harnessAdminRejection = createHarnessAdminGate({ accounts, companyIdentity, office: Boolean(officeConfig),
    teamAppId: async () => feishuLogin?.teamAppId?.() });
  const bossBusinessApi = createBossBusinessApi({ ...bossDeps, directiveBus, brainTools, brainStore, budget, generate, voiceInput, turnProgress }, sourceEnv);
  const bossBoardHost = {
    departments: platform.bossBoardDepartmentProviders().map(provider => ({ ...provider,
      async read(query, _signal, actor) {
        const { status, watermark, coverage, metrics, members } = await platform.bossBoardData(provider.id, query, actor);
        return { status, watermark, coverage, metrics,
          members: Array.isArray(members) ? members.map(row => ({ personId: row?.personId, attendance: row?.attendance,
            ...(row?.attributes && { attributes: row.attributes }) })) : [] };
      } })),
    readSalesBoard(query, actor) {
      if (!can(actor, 'boss:board') || !can(actor, 'sales:board:read')) throw new RequestError(403, '没有销售看板权限');
      return withReadProjection(() => {
        const board = salesBoardProvider.read(query, null, null, actor);
        if (actor.includeSalesCohort !== true || actor.transport !== 'desktop_cookie' ||
            (actor.includeSalesOperations !== true && sourceEnv.DSH_SALES_LEGACY_BOARD_COHORT !== '1') ||
            query.range !== 'today' || query.scope !== 'ALL' ||
            actor.boardSummaryOnly || board.status !== 'ok') return board;
        actor.assertCurrent();
        const person = accounts.directory.get(actor.realActorId);
        if (!explicitBoss(actor.realActorId) || !person || !accounts.officeRolesFor(person).sales ||
            !bossCohortEnabled(sourceEnv, actor.realActorId)) return board;
        // Period flow and current stock are separate from the prior intake batch.
        if (actor.includeSalesOperations === true) board.operations = {
          firstContacted:board.v2Funnel?.flow.find(item => item.key === 'firstContacted')?.count,
          saOverdue:board.v2Summary?.saOverdue,
        };
        try {
          const raw = collectSalesCohort({ ...cohortOptions(Date.parse(query.asOf)), actor, explicitBoss });
          board.cohort = cohortSummary(raw, query.asOf);
        } catch (error) {
          if (error?.status === 401 || error?.status === 403) throw error;
          logger.warn?.('[sales-cohort] 无法核对进线批次，原看板指标保留');
          board.cohort = { schemaVersion:1, status:'unavailable' };
        }
        actor.assertCurrent();
        return board;
      });
    },
    profile: readProfile,
    people: () => accounts.members()
      .filter(row => row.status === 'active' && row.feishu_tenant === companyIdentity()?.tenantKey)
      .map(row => ({ personId: row.id, name: row.name, department: accounts.rolesFor(row).includes('sales_rep') ? 'sales' : null })),
    async resolveTeamActor(request, { desktopOriginVerified = false } = {}) {
      const url = new URL(request.url);
      const isSummaryPath = url.pathname === bossBoardSummaryPath;
      const legacy = url.pathname === bossBoardPath + '/board' || url.pathname === bossSalesPath;
      const authorization = request.headers.get('authorization');
      if (url.pathname === bossSalesPath && authorization !== null) {
        if (!MOBILE_BEARER_PATTERN.test(authorization)) return reply(401, { code: 'INVALID_BEARER', error: '移动端登录凭证无效' });
        const unauthorized = () => reply(401, { error: '移动会话无效或已过期', code: 'UNAUTHORIZED' });
        const tenantKey = companyIdentity()?.tenantKey;
        if (!tenantKey) return unauthorized();
        try {
          const actor = await resolveMobileActor(request, { tenantKey });
          if (!actor?.realActorId || actor.tenantId !== tenantKey) return unauthorized();
          await actor.assertCurrent?.();
          const person = accounts.directory?.get(actor.realActorId);
          if (person?.feishu_tenant !== tenantKey || !accounts.boardRolesFor(person).includes('boss') ||
              (person.sales_removed && (!accounts.boardSummaryOnly(person) || !actor.boardSummaryOnly)) ||
              !can(actor, 'boss:board') || !can(actor, 'sales:board:read')) {
            return reply(403, { error: '没有销售看板权限', code: 'FORBIDDEN_SCOPE' });
          }
          return actor;
        } catch (error) {
          if (error.status === 401 || error.status === 403) return reply(error.status, { error: '移动会话验证失败', code: error.code });
          throw error;
        }
      }
      const appId = await feishuLogin?.teamAppId?.();
      const cookie = request.headers.get('cookie');
      const tenantKey = companyIdentity()?.tenantKey;
      const signedIn = accounts.teamSession(cookie, appId, tenantKey);
      if (!signedIn) return reply(401, { error: '请用公司的飞书账号扫码登录' });
      const actor = accounts.boardActorFor(signedIn);
      if (isSummaryPath &&
          (!actor || signedIn.configuredBoardRole !== 'boss' || !explicitBoss(signedIn.person.id))) {
        return reply(403, { error:'仅限本公司明确授权的老板', code:'PLUGIN_DENIED' });
      }
      if (!actor || (url.pathname === bossSalesPath && !can(actor, 'sales:board:read'))) {
        return reply(403, { error: '你没有老板看板岗位权限，请联系管理员', code: 'PLUGIN_DENIED' });
      }
      if (!legacy && !isSummaryPath) return actor;

      const today = request.method === 'GET' && authorization === null &&
        (!url.searchParams.size || (url.searchParams.size === 1 && url.searchParams.get('range') === 'today'));
      function eligible(session, current) {
        return today && (isSummaryPath || (desktopOriginVerified === true &&
          sourceEnv.DSH_SALES_LEGACY_BOARD_COHORT === '1')) &&
          !current.boardSummaryOnly && !session.salesRevoked && Boolean(session.pluginRoles?.sales) &&
          session.configuredBoardRole === 'boss' && explicitBoss(session.person.id) &&
          can(current, 'customers:read') && ['boss:board', 'sales:board:read'].every(permission =>
            can(current, permission) && current.scopeOf(permission) === 'ALL') &&
          bossCohortEnabled(sourceEnv, session.person.id);
      }
      const include = eligible(signedIn, actor);
      // Keep the cookie inside Core. The final check runs after all department reads, even with 4A off.
      async function verifyBoardResponse(asOf) {
        const currentApp = await feishuLogin?.teamAppId?.();
        const currentTenant = companyIdentity()?.tenantKey;
        const session = accounts.teamSession(cookie, currentApp, currentTenant, { touch: false });
        if (!session || currentApp !== appId || currentTenant !== tenantKey ||
            session.key !== signedIn.key || session.person.id !== actor.realActorId)
          throw new RequestError(401, '请重新登录工作台');
        const current = accounts.boardActorFor(session);
        if (!current || session.configuredBoardRole !== signedIn.configuredBoardRole ||
            current.boardSummaryOnly !== actor.boardSummaryOnly || !can(current, 'boss:board') ||
            (can(actor, 'sales:board:read') && !can(current, 'sales:board:read')) ||
            (isSummaryPath && !explicitBoss(session.person.id)))
          throw new RequestError(403, '看板权限已撤销');
        if (!include || !eligible(session, current)) return false;
        const profile = readProfile();
        return lastCompletedDate(Date.parse(asOf), profile) === lastCompletedDate(now(), profile);
      }
      return Object.freeze({ ...actor, verifyBoardResponse, ...(include && {
        transport: 'desktop_cookie', includeSalesCohort: true, includeSalesOperations: isSummaryPath,
      }) });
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
    plansFor: id => activeLeads(id).filter(lead => !lead.tenantKey || lead.tenantKey === tenantId()).flatMap(lead => followup.workPulsePlans(lead)),
    applyPlan: followup.applyWorkPulsePlanUpdate, checkPlanOwner: followup.workPulsePlanOwner,
    readDevices: pulseDevices?.devices, saveDevices: pulseDevices?.save,
    attachDaily(person, date, fields, options) {
      if (!reportServices().dailyConfigured || !dailyAllowed(person.id, date)) throw new RequestError(409, '此人员日报暂不可写');
      return dailyUpload.attachExtensions(person, date, fields, options);
    },
  });
  const hrRoles = config.createHrRoles?.({ database: sourceEnv.HR_WORKBENCH_NODE_DB, getApp: officeApp, tenant: tenantId,
    currentPerson: id => accounts.directory?.get(id), fetchImpl, now, logger });
  const mediaDeptIds = [
    ...(Array.isArray(config.office?.externalPlugins?.media?.allowedDepartmentIds)
      ? config.office.externalPlugins.media.allowedDepartmentIds : []),
    ...String(sourceEnv.OFFICE_MEDIA_DEPARTMENT_IDS || '').split(',').map(s => s.trim()).filter(Boolean),
  ];
  const mediaSuperAdminUnrestricted = config.office?.externalPlugins?.media?.superAdminUnrestricted === true ||
    sourceEnv.OFFICE_MEDIA_SUPER_ADMIN_UNRESTRICTED === 'true';
  const departmentCacheTtlMs = config.office?.externalPlugins?.media?.departmentCacheTtlMs ??
    (sourceEnv.OFFICE_MEDIA_DEPT_CACHE_TTL_MS ? Number(sourceEnv.OFFICE_MEDIA_DEPT_CACHE_TTL_MS) : undefined);
  let external;
  if (sourceEnv.OFFICE_MEDIA_ENABLED === 'true' && !storage.readOnly) {
    try {
      external = externalGrants(storage, now, {
        env: sourceEnv, trackSessions: true, allowedDepartmentIds: mediaDeptIds,
        adminEntry: sourceEnv.OFFICE_MEDIA_ADMIN_ENTRY === 'true',
        explicitBoss: person => officeConfig?.employeeRoles?.[person.id]?.boss === 'boss',
        superAdminUnrestricted: mediaSuperAdminUnrestricted, departmentCacheTtlMs
      });
    } catch { logger.error('[office] media storage unavailable'); }
  }
  let externalDelivery;
  if (external) {
    try {
      externalDelivery = createExternalDelivery({ storage, env: sourceEnv, now,
        reconcile: () => office.reconcileMedia(),
        alert: config.onOfficeDeliveryAlert ?? (detail => logger.error('[office] external delivery', detail)) });
    } catch { external = undefined; logger.error('[office] external delivery disabled, check signer configuration'); }
  }
  const office = createOfficeApi({ directorySync, ownershipReview, external, env: sourceEnv, accounts, feishuLogin, wecomLogin, wecomLoginConfig, companyIdentity, storage,
    verifyDesktop: request => mobileLogin.mobileAuth(request),
    readSyncConfig, claimFetch: fetchImpl,
    mobileFeishu: { callback: callbackUrl(mobileRedirect), getApp: officeApp, fetchImpl,
      origins: trustedHarnessOrigins(sourceEnv).map(url => url.origin) },
    hrRoles, offboarding, followup, customerAccess, publish: (...args) => platform.context('sales').publish(...args), officeConfig: config.office,
    workPulseAvailable: Boolean(sourceEnv.WORK_PULSE_CORE_URL && sourceEnv.WORK_PULSE_PROXY_TOKEN), workJournalAvailable: Boolean(journal), now, logger });
  return { routes, start, stop, quiesce, health, triggerCustomerFacts:id=>customerFacts.configured && customerFacts.trigger(id), syncIntakeOnce: cohortSync.syncOnce,
    office, externalDelivery, journal, workPulseBridge, mobileLogin, mobileAuth: mobileLogin.mobileAuth,
    harnessAdminRejection, isWorker: request => hostArchiveCollection && wecomWorker(request),
    gatewayConfig, wecomLoginConfig, allowFeishuCallback: () => Boolean(oauth && feishuLogin.callback),
    signedCallback, handleIntakeDirectoryEvent, capabilities, followup, recordings, platform, bossBoardHost, bossBusinessApi, brainTools, crmV2Migration,
    voiceSource:voiceInput.source,
    tickDirectiveFeishuCards:() => directiveCards.tick(() => !active),
    tickBossDailyBrief:dailyBriefDelivery ? () => dailyBriefDelivery.tick(() => !active) : null,
    tickFeishuBossDm:bossDmQueue ? () => bossDmQueue.tick(() => !active) : null,
    tickFeishuBossDraftCards:bossDraftCards ? () => bossDraftCards.tick(() => !active) : null,
    tickManualTableDeletions:() => aiTable.tickDeletions(() => !active || sandbox.settings().enabled),
    reconcileAutoStage };
}
