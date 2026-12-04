import { join } from 'node:path';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';
import { createWorkbenchConfig, readLegacyConfig } from '../../sales-inbox/workbench-config.mjs';
import { createBusinessProfile, defaultBusinessProfile } from '../../sales-inbox/business-profile.mjs';
import { dateInTimezone, instantForDate } from '../../sales-inbox/business-clock.mjs';
import { createAiShadow } from '../../sales-inbox/ai-shadow.mjs';
import { readApiKey } from '../../sales-inbox/profile.mjs';
import { createSandbox } from '../../sales-inbox/sandbox.mjs';
import { readSalesGateway } from '../../sales-inbox/sales-team-gateway.mjs';
import { createFeishuEventCallback, feishuEventBodyLimit, isEmployeeDirectoryEvent } from '../../sales-inbox/feishu-event-callback.mjs';
import { createFeishuOAuth, feishuCallbackPath } from '../../sales-inbox/core/feishu-oauth.mjs';
import { createOffboarding, directoryEventPath, offboardingPlatforms } from '../../sales-inbox/core/offboarding.mjs';
import { createOfficeApi } from '../../sales-inbox/core/office-api.mjs';
import { createScheduler } from '../../sales-inbox/core/scheduler.mjs';
import { assembleWorkJournal } from './host.mjs';

// 仅装配共享办公身份与工作记录。现有人员库、飞书 OAuth、额度和本机调度照常复用。
export function createCompanyCore({ dataDir, config, clock = globalThis, fetch: rawFetch = globalThis.fetch, logger }) {
  const now = clock.now ? () => clock.now() : Date.now;
  const env = config.env || process.env;
  const storage = initializeWorkbench(dataDir, { requirePeople: true, log: (...args) => logger.error(...args) });
  const deployment = Object.fromEntries(Object.entries({
    company: config.company, gateway: config.gateway, oauth: config.feishuOAuth, feishuTargets: config.feishuTargets,
  }).filter(([, value]) => value !== undefined));
  const settings = createWorkbenchConfig(dataDir, { storage, readOnly: storage.readOnly, env, deployment,
    legacy: () => readLegacyConfig({ folder: dataDir, env }) });
  const companyIdentity = () => settings.get('company');
  const officeConfig = config.office ?? {};
  const accounts = createSalesAccounts({ file: join(dataDir, 'sales-accounts.json'), storage, now, office: officeConfig });
  const oauth = settings.get('oauth');
  const gatewayConfig = () => config.gateway ? readSalesGateway(config.gateway) : null;
  const loginTarget = () => gatewayConfig() || (oauth?.redirectUrl && { origin: new URL(oauth.redirectUrl) });
  const getApp = () => oauth && { id: oauth.appId, secret: oauth.appSecret };
  const business = createBusinessProfile({ settings, storage, defaults: () => defaultBusinessProfile({ dailyCutoff: '19:00',
    company: companyIdentity(), worker: settings.get('worker') }), opportunities: () => [] });
  const dateFor = value => dateInTimezone(value, business.timezone());
  const sandbox = createSandbox({ storage, now, readConfig: () => settings.get('sandbox') });
  const ai = createAiShadow({ storage, now, logger, dateFor, limit: config.modelQuota, retries: 2 });
  const fetchImpl = sandbox.guard(ai.wrapModel(rawFetch));
  const editable = () => !storage.readOnly && !sandbox.settings().enabled;
  const feishuLogin = createFeishuOAuth({ accounts, companyIdentity, settings: oauth, getApp, gatewayConfig: loginTarget, fetchImpl, now });
  const journal = assembleWorkJournal({ storage, accounts, feishuLogin, companyIdentity, officeConfig,
    readTargets: () => settings.get('feishuTargets'), feishuApp: getApp, fetchImpl, modelKey: () => readApiKey(settings.env, false),
    clock: { now, date: dateFor, at: (date, time) => instantForDate(date, time, business.timezone()),
      timezone: business.timezone, cutoff: () => business.read().daily.cutoff },
    canPublish: editable, logger });
  const tenant = () => companyIdentity()?.tenantKey;
  const offboarding = createOffboarding({ storage, accounts, settings, tenant, appId: () => oauth.appId,
    now, timezone: business.timezone, logger, initialReconcileAt: config.offboarding?.reconcileAt,
    departments: officeConfig.departments, companyOnly: true, onEmploymentRevoked: journal?.revoke,
    platforms: offboardingPlatforms({ getApp, readSyncConfig: () => ({}), fetchImpl, now, env: {} }) });
  const hrRoles = config.createHrRoles?.({ database: env.HR_WORKBENCH_NODE_DB, getApp, tenant,
    currentPerson: id => accounts.directory?.get(id), fetchImpl, now, logger });
  const office = createOfficeApi({ accounts, feishuLogin, companyIdentity, offboarding, hrRoles, storage,
    officeConfig, workJournalAvailable: Boolean(journal), salesEnabled: false, now, logger });
  const directoryCallback = createFeishuEventCallback({ now, allowed: editable, ingest: payload => {
    if (isEmployeeDirectoryEvent(payload)) offboarding.feishuEvent(payload);
  }, readConfig: () => ({ mode: 'callback', appId: oauth.appId, tenant: tenant(), ...oauth.callback }) });
  function signedCallback(path) {
    return path === directoryEventPath && editable() ? {
      methods: ['POST'], bodyLimit: feishuEventBodyLimit, fetch: directoryCallback,
    } : null;
  }
  const scheduler = createScheduler([
    ['office-offboarding', 60000, stopped => editable() && offboarding.tick(stopped), '员工离职任务待重试'],
    ...(journal?.tasks ?? []),
  ], { clock, logger });
  return {
    office, journal, gatewayConfig, signedCallback, allowFeishuCallback: () => true,
    routes: new Map([[feishuCallbackPath, feishuLogin.callback]]),
    wecomLoginConfig: () => ({}),
    start() { if (!storage.readOnly) { storage.open(); scheduler.start(); } },
    quiesce: scheduler.stop,
    async stop() {
      await scheduler.stop();
      journal?.dispose();
      settings.clear();
      storage.close();
    },
    health: () => ({ storage: { status: storage.readOnly ? 'read-only' : 'ready' }, scheduler: scheduler.health(),
      salesEnabled: false, ...(journal && { workJournal: journal.health() }) }),
  };
}
