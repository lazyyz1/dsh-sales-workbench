import { collectionFreshness, createEmployeeCollectionStatus } from '../employee-collection-status.mjs';
import { createNotifications } from '../wecom-notify.mjs';
import { validCollectionHours } from '../setup/employee-harness/collection-hours.mjs';
import { createFeishuNotify, noticeLink, validChatId } from '../feishu-notify.mjs';
import { firstResponseTiming } from '../first-response.mjs';
import { followupResponseTiming, validResponseStages } from '../followup-response.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus } from '../people.mjs';
import { actorContext, can } from './authorization.mjs';
import { projectionValue } from '../store/projection.mjs';
import { botSettings, updateBotSettings } from './feishu-bot-config.mjs';
import { dailyTimePattern, normalizeCollectorSettings } from '../collector/protocol.mjs';
import { businessLineIds, lineChatIds } from '../business-lines.mjs';

export function updateNotificationSettings(config, body, at) {
  const old = config.notify ?? {};
  const oldCollector = config.collector ?? {};
  const invalid = message => new RequestError(400, message, { code: 'INVALID_NOTIFY' });
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean' ||
      body.channel !== undefined && !['feishu', 'wecom'].includes(body.channel) ||
      body.collectorMode !== undefined && !['daily_once', 'realtime'].includes(body.collectorMode) ||
      body.dailyCollectAt !== undefined && (typeof body.dailyCollectAt !== 'string' || !dailyTimePattern.test(body.dailyCollectAt.trim())) ||
      body.catchupMissedDay !== undefined && typeof body.catchupMissedDay !== 'boolean' ||
      body.firstResponseAlerts !== undefined && typeof body.firstResponseAlerts !== 'boolean' ||
      body.followupResponseAlerts !== undefined && typeof body.followupResponseAlerts !== 'boolean' ||
      [body.chatId, body.dailyChatId].some(id => id !== undefined && (typeof id !== 'string' || (id && !validChatId(id)))) ||
      body.lineChatIds !== undefined && (!body.lineChatIds || typeof body.lineChatIds !== 'object' || Array.isArray(body.lineChatIds) ||
        Object.entries(body.lineChatIds).some(([line, id]) => !businessLineIds.includes(line) || typeof id !== 'string' || (id && !validChatId(id))))) {
    throw invalid('请核对提醒开关、采集时间、通道和播报群');
  }
  const current = notificationFields(old, oldCollector);
  const { enabled = current.enabled, channel = current.channel, chatId = current.chatId, dailyChatId = current.dailyChatId } = body;
  const collectorMode = body.collectorMode ?? current.collectorMode;
  const dailyCollectAt = body.dailyCollectAt !== undefined ? body.dailyCollectAt.trim() : current.dailyCollectAt;
  const catchupMissedDay = body.catchupMissedDay !== undefined ? body.catchupMissedDay : current.catchupMissedDay;
  const firstResponseAlerts = body.firstResponseAlerts !== undefined
    ? body.firstResponseAlerts
    : (body.collectorMode !== undefined ? collectorMode === 'realtime' : current.firstResponseAlerts);
  const followupResponseAlerts = body.followupResponseAlerts !== undefined
    ? body.followupResponseAlerts
    : (body.firstResponseAlerts !== undefined ? body.firstResponseAlerts : (body.collectorMode !== undefined ? collectorMode === 'realtime' : current.followupResponseAlerts));
  const workHours = (body.start ?? current.start) + '-' + (body.end ?? current.end);
  const values = (prefix, defaults) => defaults.map((value, i) => {
    const input = body[prefix + (i + 1)];
    if (input === undefined) return value;
    return typeof input === 'number' || typeof input === 'string' && /^\d+$/.test(input) ? Number(input) : NaN;
  });
  const escalationMinutes = values('minutes', current.stages);
  const followupStages = values('followupMinutes', current.followupStages);
  if (!validCollectionHours(workHours) || !validResponseStages(escalationMinutes, 3, 120) || !validResponseStages(followupStages, 2, 480)) {
    throw invalid('请核对工作时段及递增的首响和跟进提醒分钟数');
  }
  if (enabled && channel === 'feishu' && !chatId) throw invalid('开启飞书超时提醒前，请选择播报群');
  const timestamp = new Date(at).toISOString();
  const enabledAt = Number.isFinite(Date.parse(old.enabledAt)) ? old.enabledAt : enabled ? timestamp : undefined;
  const deliveryEnabledAt = enabled && (old.enabled !== true || !Number.isFinite(Date.parse(old.deliveryEnabledAt)) ||
    current.channel !== channel || current.chatId !== chatId)
    ? timestamp : old.deliveryEnabledAt || enabledAt;
  const bot = updateBotSettings(old, body, at);
  // B/C 业务线群：第一次配上时记下时间，新客提醒只发这之后加的好友，避免把历史客户补发一遍
  const lines = body.lineChatIds === undefined ? current.lineChatIds : { ...current.lineChatIds, ...body.lineChatIds };
  const linesOn = Object.values(lines).some(Boolean);
  const lineChatIdsAt = !linesOn ? undefined : Number.isFinite(Date.parse(old.feishu?.lineChatIdsAt)) ? old.feishu.lineChatIdsAt : timestamp;
  return {
    ...config,
    collector: { ...oldCollector, mode: collectorMode, dailyAt: dailyCollectAt, catchupMissedDay },
    notify: { ...old, enabled, channel, enabledAt, deliveryEnabledAt, workHours, escalationMinutes, followupStages,
      firstResponseAlerts, followupResponseAlerts,
      ...(bot && { bot }),
      feishu: { ...old.feishu, chatId, dailyChatId, lineChatIds: lines, lineChatIdsAt } },
  };
}

export function notificationFields(notify = {}, collector = {}) {
  const { hours, stages } = firstResponseTiming(notify);
  const followupStages = followupResponseTiming(notify).stages;
  const normalized = normalizeCollectorSettings({ notify, collector });
  const [start, end] = hours.split('-');
  const [minutes1, minutes2, minutes3] = stages;
  const [followupMinutes1, followupMinutes2] = followupStages;
  return { enabled: notify.enabled === true, enabledAt: notify.enabledAt || '', deliveryEnabledAt: notify.deliveryEnabledAt || notify.enabledAt || '',
    channel: notify.channel === 'wecom' ? 'wecom' : 'feishu', chatId: notify.feishu?.chatId || '', dailyChatId: notify.feishu?.dailyChatId || '',
    lineChatIds: lineChatIds(notify),
    collectorMode: normalized.mode, dailyCollectAt: normalized.dailyAt, catchupMissedDay: normalized.catchupMissedDay,
    firstResponseAlerts: normalized.firstResponseAlerts, followupResponseAlerts: normalized.followupResponseAlerts,
    hours, stages, followupStages, start, end, minutes1, minutes2, minutes3, followupMinutes1, followupMinutes2 };
}

export function createNotificationServices({ gradeOf, folder, companyIdentity, readSyncConfig, writeSyncConfig, accounts, load, getLead, firstResponse, followupResponse, peopleFor,
  includeDailyLead, daily, readWeComSyncState, gatewayConfig, env, fetchImpl = fetch, now = Date.now, deviceCollection = () => new Map(), workPulseDevices,
  timeoutAllowed = () => true, collectorCircuitAlerts = () => [], sandbox, readRating, groupTarget = (_, fallback) => fallback, mutes, bot = () => undefined }) {
  const collectionStatus = createEmployeeCollectionStatus(folder, { now, workPulseDevices,
    isCollectorEnabled: () => readSyncConfig().collector?.enabled !== false });
  function collectionEmployees(includeAdmins = false) {
    return projectionValue([collectionEmployees, includeAdmins], () => readCollectionEmployees(includeAdmins));
  }
  function readCollectionEmployees(includeAdmins) {
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return [];
    const config = readSyncConfig();
    const collectorCfg = normalizeCollectorSettings(config);
    const hours = config.notify?.collectionWorkHours;
    const roster = accounts.collectionMembers(tenant, config.corpId);
    const active = new Set(roster.filter(row => includeAdmins || row.role !== 'owner').map(row => row.employeeId));
    const fallback = validCollectionHours(hours) ? hours : undefined;
    const desktop = deviceCollection(tenant);
    return collectionStatus.list(tenant, roster, fallback).filter(row => active.has(row.employeeId)).map(row => {
      const observed = desktop.get(row.ownerId);
      return collectionFreshness(observed ? { ...row, ...observed } : row, now(), fallback, collectorCfg);
    });
  }
  const gatewayOrigin = () => gatewayConfig()?.origin?.origin || '';
  const isBoss = person => accounts.rolesFor(person).some(role => ['boss', 'admin'].includes(role));
  const canReceiveCustomer = person => person?.status === 'active' && !person.sales_removed &&
    can(actorContext(person.id, accounts.rolesFor(person)), 'customers:read');
  const notificationConfig = () => {
    const config = readSyncConfig();
    const feishu = config.notify?.feishu;
    const chatId = groupTarget('notifications', feishu?.chatId);
    const dailyChatId = groupTarget('daily', feishu?.dailyChatId);
    return chatId === feishu?.chatId && dailyChatId === feishu?.dailyChatId ? config :
      { ...config, notify: { ...config.notify, feishu: { ...feishu, chatId, dailyChatId } } };
  };
  const feishu = createFeishuNotify({ readConfig: notificationConfig, env, now, fetchImpl, directory: accounts.directory,
    wecomName: accounts.memberName, companyIdentity, sandbox });
  const notices = createNotifications({
    folder, fetchImpl, now, loadLeads: load, getLead, firstResponse, followupResponse, gradeOf, feishu, gatewayOrigin, sandbox,
    readConfig() {
      const config = notificationConfig();
      const notify = config.notify ?? {};
      const wsCallback = notify.bot?.mode === 'ws' && bot()?.status?.()?.state === 'connected';
      return { ...config, notify: { ...notify, wsCallback } };
    },
    peopleFor, includeDailyLead, collectionEmployees, readRating, timeoutAllowed,
    timeoutMuteIssue(lead, roundStart, at) {
      const tenant = companyIdentity()?.tenantKey;
      const ownerId = lead.owner?.id;
      if (!timeoutAllowed(ownerId, roundStart)) return '首次整理历史会话，免发超时提醒';
      if (!mutes || !tenant || (lead.tenantKey && lead.tenantKey !== tenant)) return '';
      const teamIds = ownerId ? accounts.directory?.access(ownerId).teamIds ?? [] : [];
      return mutes.issue({ tenant, customerId: lead.id, ownerId, teamIds }, roundStart, at);
    },
    trustedIpChanges: () => readWeComSyncState().trustedIpChanges || [],
    collectorCircuitAlerts,
    dailyReviewRows: daily.reviewRows, overdueDailyRows: daily.overdueRows,
    recipients: {
      circuitAdmins() {
        return accounts.members().filter(person => {
          if (person.status !== 'active' || person.sales_removed || person.feishu_tenant !== companyIdentity()?.tenantKey) return false;
          const actor = actorContext(person.id, accounts.rolesFor(person));
          return can(actor, 'people:manage') || can(actor, 'settings:manage');
        }).map(person => person.id);
      },
      admins() {
        return accounts.members().filter(person => isBoss(person) && person.status === 'active' && !person.sales_removed &&
          person.feishu_tenant === companyIdentity()?.tenantKey &&
          !['pending-verify', 'mismatch'].includes(wecomBindingStatus(person))).map(person => person.id);
      },
      groupAdmins() {
        return accounts.members().filter(person => person.status === 'active' && !person.sales_removed && person.feishu_tenant === companyIdentity()?.tenantKey &&
          accounts.rolesFor(person).some(role => ['boss', 'admin', 'owner', 'manager', 'sales_manager'].includes(role))).map(person => person.id);
      },
      byWeCom(corpId, userId) {
        const person = accounts.directory?.resolvePerson({ wecomCorpId: corpId, wecomUserId: userId });
        return canReceiveCustomer(person) ? person.id : '';
      },
      forLead(lead, corpId) {
        const person = accounts.directory?.get(lead?.owner?.id ?? '');
        return canReceiveCustomer(person) && person.wecomAccounts.some(account => account.corpId === corpId) ? person.id : '';
      },
      toWeCom(id, corpId) {
        const person = accounts.directory?.get(id);
        return canReceiveCustomer(person) ? person.wecomAccounts.find(account => account.corpId === corpId && account.bindingStatus === 'verified')?.userId || '' : '';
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
        ...accounts.members().flatMap(person => person.wecomAccounts.filter(account => account.corpId === corpId).map(account => account.userId))];
    },
  });
  function settingsView() {
    const full = notificationConfig();
    const cfg = full.notify ?? {};
    const service = bot();
    return { ...notificationFields(cfg, full.collector ?? {}), feishuConfigured: feishu.configured(),
      bot: { ...botSettings(cfg), status: service?.status() ?? { state: 'off' } },
      mutes: service?.viewMutes() ?? { active: [], globalUntil: null },
      linkConfigured: Boolean(noticeLink(cfg.workbenchUrl || gatewayOrigin())) };
  }
  function saveSettings(body, origin) {
    const current = readSyncConfig();
    const next = updateNotificationSettings(current, body, now());
    const link = origin?.protocol === 'https:' && noticeLink(origin.origin);
    if (link) next.notify.workbenchUrl = link;
    writeSyncConfig(next);
    return settingsView();
  }
  async function groups() {
    try { return await feishu.groups(); }
    catch (error) { throw new RequestError(error.status || 502, error.message, { cause: error }); }
  }
  async function checkSettings(body = {}, listedGroups) {
    const view = body.chatId !== undefined || body.dailyChatId !== undefined || body.lineChatIds !== undefined
      ? notificationFields(updateNotificationSettings(readSyncConfig(),
        { enabled: false, chatId: body.chatId, dailyChatId: body.dailyChatId, lineChatIds: body.lineChatIds }, now()).notify)
      : settingsView();
    const selected = [...new Set([view.chatId, view.dailyChatId, ...Object.values(view.lineChatIds)].filter(Boolean))];
    if (!selected.length) return { ok: false, summary: '请先选择播报群', groups: [] };
    const available = listedGroups ?? await groups();
    const tenant = companyIdentity()?.tenantKey;
    const { corpId } = readSyncConfig();
    const sales = accounts.members().filter(person => canReceiveCustomer(person) && (person.feishu_tenant ? person.feishu_tenant === tenant :
      corpId && person.wecom_corp_id === corpId));
    const checked = await Promise.all(selected.map(async chatId => {
      const group = available.find(row => row.id === chatId);
      let info;
      try { if (group) info = await feishu.groupInfo(chatId); } catch (error) {
        info = { issue: error.code === 232009 ? '群已解散' : '无法读取群详情或发言权限' };
      }
      const matches = group ? await feishu.resolveGroupMentions(chatId, sales.map(row => row.id), { fresh: true }) : new Map();
      const mentions = sales.map(person => {
        const match = matches.get(person.id);
        return { personId: person.id, name: person.name, inGroup: match?.inGroup === true, matchedBy: match?.matchedBy,
          reason: match?.reason ?? (!group ? 'bot-not-in-group' : undefined) };
      });
      const display = row => row.inGroup ? row.name : row.name + ({ 'ambiguous-name': '群内重名',
        'members-unavailable': '群成员暂时无法核验', 'not-in-group': '暂未在群内识别' }[row.reason] || '暂无法识别');
      const identified = mentions.filter(row => row.inGroup).length;
      const botInGroup = Boolean(group);
      const active = Boolean(info && !info.issue && !info.dissolved &&
        !['dissolved', 'disabled', 'deleted', 'archived'].includes(String(info.chat_status || info.status).toLowerCase()));
      const canSpeak = active && info.moderation_permission === 'all_members';
      const summary = [(group?.name || '已选飞书群') + ' · ' + (!botInGroup ? '机器人未在群内或群不可用' :
        !active ? info?.issue || '群不可用' : !canSpeak ? '请将群发言权限设为所有成员' : '机器人在群内，群发言权限为所有成员'),
        '已识别 ' + identified + '/' + mentions.length + ' 位活跃成员可 @' + (mentions.length ? '（' + mentions.map(display).join('；') + '）' : '')].join('。');
      return { chatId, botInGroup, active, canSpeak, mentions, summary };
    }));
    return { ok: checked.every(group => group.botInGroup && group.active && group.canSpeak),
      summary: checked.map(group => group.summary).join('。'), groups: checked };
  }
  async function testNotify(actorId) {
    const { chatId } = settingsView();
    if (!validChatId(chatId)) throw new RequestError(400, '请先保存超时提醒播报群', { code: 'INVALID_NOTIFY' });
    try { return await feishu.sendTestCard(chatId, actorId); }
    catch (error) { throw new RequestError(error.status || 502, error.message, { cause: error, code: 'NOTIFY_TEST_FAILED' }); }
  }
  function handleSettings(body, actorId) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError(400, '请填写通知设置');
    if (body.action === 'check') return checkSettings(body);
    if (body.action === 'test-notify') return testNotify(actorId);
    if (body.action === 'unmute' && bot()) return bot().unmute(body, actorId);
    if (body.action === undefined || ['save-notify', 'save'].includes(body.action)) return saveSettings(body);
    throw new RequestError(400, '请选择有效的通知设置操作');
  }
  async function modelPaused({ pauseMs }) {
    const admins = accounts.members().filter(person => can(actorContext(person.id, accounts.rolesFor(person)), 'settings:manage') && person.status === 'active' && !person.sales_removed &&
      person.feishu_tenant === companyIdentity()?.tenantKey);
    const results = await Promise.allSettled(admins.map(person => feishu.send({
      type: 'model-paused', lead: '', batch: String(now()), recipient: person.id,
    }, { elements: [{ tag: 'markdown', content: 'AI 模型连续失败 5 次，已暂停 ' + Math.ceil(pauseMs / 60_000) +
      ' 分钟。请检查模型密钥和服务状态。管理员可在工作台「设置 → AI 与跟进档案」点击「立即恢复」。' }] })));
    if (!admins.length || results.some(row => row.status === 'rejected')) throw new Error('模型暂停提醒未能送达所有管理员');
  }
  async function firstBackfillReady(batch) {
    const { totals, grades, pipeline } = batch.report;
    const admins = accounts.members().filter(p => p.status === 'active' && !p.sales_removed && p.feishu_tenant === batch.tenant &&
      accounts.rolesFor(p).includes('admin') && can(actorContext(p.id, accounts.rolesFor(p)), 'settings:manage'));
    const content = ['**首次导入完成报告**', batch.report.personName + ' · 历史截至 ' + batch.report.cutoffDate,
      '客户 ' + totals.total + ' 位，其中 S 级 ' + grades.S + ' 位、A 级 ' + grades.A + ' 位。',
      '总表已写 ' + pipeline.tableWritten + ' 位，一户一档已同步 ' + pipeline.followupSynced + ' 位，例外 ' + pipeline.exceptionsCount + ' 位。',
      '请前往工作台「团队首次整理」查看报告，确认验收并切入日常。'].join('\n');
    const sent = await Promise.allSettled(admins.map(p => feishu.send({
      type: 'first-import-ready', lead: '', batch: batch.id + ':' + batch.generation, recipient: p.id,
    }, { elements: [{ tag: 'markdown', content }] })));
    if (sent.some(result => result.status === 'rejected')) throw new Error('首次导入通知未能送达所有管理员');
  }
  return { collectionStatus, collectionEmployees, notices: { ...notices, modelPaused, firstBackfillReady }, feishu,
    notifySettings: { view: settingsView, save: saveSettings, groups, check: checkSettings, testNotify, handle: handleSettings } };
}
