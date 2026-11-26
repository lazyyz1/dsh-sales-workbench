import { collectionFreshness, createEmployeeCollectionStatus } from '../employee-collection-status.mjs';
import { createNotifications } from '../wecom-notify.mjs';
import { validCollectionHours } from '../setup/employee-harness/collection-hours.mjs';
import { createFeishuNotify, noticeLink, validChatId } from '../feishu-notify.mjs';
import { firstResponseTiming } from '../first-response.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus } from '../people.mjs';
import { actorContext, can } from './authorization.mjs';

export function updateNotificationSettings(config, body, at) {
  const old = config.notify ?? {};
  if (typeof body?.enabled !== 'boolean' || !['feishu', 'wecom'].includes(body.channel) ||
      (body.chatId != null && (typeof body.chatId !== 'string' || (body.chatId && !validChatId(body.chatId))))) {
    throw new RequestError(400, '通知设置有误');
  }
  const enabledAt = Number.isFinite(Date.parse(old.enabledAt)) ? old.enabledAt : body.enabled ? new Date(at).toISOString() : undefined;
  return { ...config, notify: { ...old, enabled: body.enabled, channel: body.channel, enabledAt,
    feishu: { ...old.feishu, chatId: body.chatId || '' } } };
}

export function createNotificationServices({ folder, companyIdentity, readSyncConfig, writeSyncConfig, accounts, load, firstResponse, peopleFor,
  includeDailyLead, daily, readWeComSyncState, gatewayConfig, env, fetchImpl = fetch, now = Date.now, deviceCollection = () => new Map(),
  sandbox, readRating }) {
  const collectionStatus = createEmployeeCollectionStatus(folder, { now });
  function collectionEmployees(includeAdmins = false) {
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return [];
    const config = readSyncConfig();
    const hours = config.notify?.collectionWorkHours;
    const roster = accounts.collectionMembers(tenant, config.corpId);
    const active = new Set(roster.filter(row => includeAdmins || row.role !== 'owner').map(row => row.employeeId));
    const fallback = validCollectionHours(hours) ? hours : undefined;
    const desktop = deviceCollection(tenant);
    return collectionStatus.list(tenant, roster, fallback).filter(row => active.has(row.employeeId)).map(row => {
      const observed = desktop.get(row.ownerId);
      return observed ? collectionFreshness({ ...row, ...observed }, now(), fallback) : row;
    });
  }
  const gatewayOrigin = () => gatewayConfig()?.origin?.origin || '';
  const isBoss = person => accounts.rolesFor(person).some(role => ['boss', 'admin'].includes(role));
  const canReceiveCustomer = person => person && person.status !== 'disabled' &&
    can(actorContext(person.id, accounts.rolesFor(person)), 'customers:read');
  const feishu = createFeishuNotify({ readConfig: readSyncConfig, env, now, fetchImpl, directory: accounts.directory, companyIdentity, sandbox });
  const notices = createNotifications({
    folder, fetchImpl, now, readConfig: readSyncConfig, loadLeads: load, firstResponse, feishu, gatewayOrigin, sandbox,
    peopleFor, includeDailyLead, collectionEmployees, readRating,
    trustedIpChanges: () => readWeComSyncState().trustedIpChanges || [],
    dailyReviewRows: daily.reviewRows, overdueDailyRows: daily.overdueRows,
    recipients: {
      admins() {
        return accounts.members().filter(person => isBoss(person) && person.status === 'active' &&
          person.feishu_tenant === companyIdentity()?.tenantKey &&
          !['pending-verify', 'mismatch'].includes(wecomBindingStatus(person))).map(person => person.id);
      },
      byWeCom(corpId, userId) {
        const person = accounts.directory?.resolvePerson({ wecomCorpId: corpId, wecomUserId: userId });
        return canReceiveCustomer(person) ? person.id : '';
      },
      forLead(lead, corpId) {
        const person = accounts.directory?.get(lead?.owner?.id ?? '');
        return canReceiveCustomer(person) && person.wecom_corp_id === corpId && person.status !== 'disabled' ? person.id : '';
      },
      toWeCom(id, corpId) {
        const person = accounts.directory?.get(id);
        return canReceiveCustomer(person) && person.wecom_corp_id === corpId && person.status !== 'disabled' ? person.wecom_user_id : '';
      },
      canReceiveCustomer: id => canReceiveCustomer(accounts.directory?.get(id)),
      canReceiveTeam: id => {
        const person = accounts.directory?.get(id);
        return canReceiveCustomer(person) && (!accounts.directory.access(id).roles || isBoss(person));
      },
    },
    knownMembers(corpId) {
      const state = readWeComSyncState();
      return [...(state.members || []), ...Object.values(state.seen || {}).map(row => row.owner),
        ...accounts.members().filter(person => person.wecom_corp_id === corpId).map(person => person.wecom_user_id)];
    },
  });
  function settingsView() {
    const cfg = readSyncConfig().notify ?? {};
    const { hours, stages } = firstResponseTiming(cfg);
    return { enabled: cfg.enabled === true, enabledAt: cfg.enabledAt || '', channel: cfg.channel === 'wecom' ? 'wecom' : 'feishu',
      chatId: cfg.feishu?.chatId || '', hours, stages, feishuConfigured: feishu.configured(),
      linkConfigured: Boolean(noticeLink(cfg.workbenchUrl || gatewayOrigin())) };
  }
  function saveSettings(body) {
    const current = readSyncConfig();
    const next = updateNotificationSettings(current, body, now());
    if (body.enabled && body.channel === 'feishu' &&
        (!feishu.configured() || !noticeLink(next.notify.workbenchUrl || gatewayOrigin()))) {
      throw new RequestError(409, '请先配置飞书通知应用和销售工作台链接');
    }
    writeSyncConfig(next);
    return settingsView();
  }
  async function groups() {
    try { return await feishu.groups(); }
    catch (error) { throw new RequestError(error.status || 502, error.message, { cause: error }); }
  }
  async function modelPaused() {
    const admins = accounts.members().filter(person => can(actorContext(person.id, accounts.rolesFor(person)), 'settings:manage') && person.status === 'active' &&
      person.feishu_tenant === companyIdentity()?.tenantKey);
    const results = await Promise.allSettled(admins.map(person => feishu.send({
      type: 'model-paused', lead: '', batch: String(now()), recipient: person.id,
    }, { elements: [{ tag: 'markdown', content: 'AI 模型连续失败 5 次，已暂停 30 分钟。请检查模型密钥和服务状态。' }] })));
    if (!admins.length || results.some(row => row.status === 'rejected')) throw new Error('模型暂停提醒未能送达所有管理员');
  }
  return { collectionStatus, collectionEmployees, notices: { ...notices, modelPaused }, feishu,
    notifySettings: { view: settingsView, save: saveSettings, groups } };
}
