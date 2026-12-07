import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { businessDate, businessDayStart, dailySettings, makeDailyReport } from './sales-daily.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { weComOwnerId } from './sales-wecom-login.mjs';
import { firstResponseTiming, trackedLead, workingResponseClock } from './first-response.mjs';
import { buildFeishuNoticeCard, collectorSecurityNotice, firstResponseCardRevision, groupTimeoutType, validChatId } from './feishu-notify.mjs';
import { followupResponseTiming } from './followup-response.mjs';
import { isIP } from 'node:net';
import { trustedIpFix, trustedIpMessage } from './wecom-contact-api.mjs';
import { withReadProjectionSync } from './store/projection.mjs';
import { normalizeCollectorSettings } from './collector/protocol.mjs';

const minute = 60000;
const day = 1440 * minute;
const retryDelays = [minute, 5 * minute, 30 * minute];
const tokenErrors = new Set([42001, 40014]);
const retryCodes = new Set([-1, 45009, 45011, ...tokenErrors]);
const userId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
const labels = { assigned: '新客分配', 'first-response': '首响超时', due: '今日到期汇总', overdue: '逾期汇总',
  'first-response-5': '新客待回复 · 已等 5 分钟', 'first-response-15': '新客催回复 · 已等 15 分钟',
  'first-response-30': '新客已超时 · 已等 30 分钟（已提醒主管）', 'daily-overdue': '昨日日报逾期汇总',
  'followup-response-30': '客户消息待回复 · 已等 30 分钟', 'followup-response-60': '客户消息超时 · 已等 60 分钟（已提醒主管）',
  handoff: '客户转交', 'collection-stale': '本机企微采集超时', 'daily-review': '今日日报',
  'trusted-ip-changed': '企业微信可信 IP 需要更新',
  'collector-circuit-open': '⚠️ 企微采集安全熔断已触发' };
const cardTemplates = {
  'first-response-5': 'blue',
  'first-response-15': 'orange',
  'first-response-30': 'red',
  'followup-response-30': 'orange',
  'followup-response-60': 'red',
  'collector-circuit-open': 'red',
};
const collectionKey = row => JSON.stringify([row.tenant, row.employeeId]);

function timeOfDay(value, fallback) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || fallback);
  return match ? (Number(match[1]) * 60 + Number(match[2])) * minute : timeOfDay(fallback, fallback);
}

const tiers = ['first-response-5', 'first-response-15', 'first-response-30'];
const timeoutDestinationChanged = '超时播报群或通道已变化';
const timeoutDeliveryUnconfirmed = '发送结果未确认，已停止自动重试';
const followupTiers = ['followup-response-30', 'followup-response-60'];
const disabledTimeout = (type, cfg) => (type === 'first-response' || tiers.includes(type)) && !cfg.firstResponseAlerts
  ? '首响超时提醒已关闭' : followupTiers.includes(type) && !cfg.followupResponseAlerts ? '跟进超时提醒已关闭' : '';
const highestTier = (stages, elapsed) => stages.findLastIndex(stage => elapsed >= stage * minute);
const firstNotice = type => type === 'assigned' || tiers.includes(type);
function titleFor(type, cfg) {
  const followup = followupTiers.includes(type);
  const tier = (followup ? followupTiers : tiers).indexOf(type);
  const label = labels[type] || '销售工作台提醒';
  return tier < 0 ? label : label.replace(/\d+ 分钟/, (followup ? cfg.followupStages : cfg.stages)[tier] + ' 分钟');
}
const customerTime = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai',
  dateStyle: 'short', timeStyle: 'short' });
const cardFields = {
  channel: "TEXT NOT NULL DEFAULT 'wecom'", message_id: 'TEXT', card_app: 'TEXT',
  card_revision: 'TEXT', card_target: 'TEXT', card_next_at: 'INTEGER',
  card_attempts: 'INTEGER NOT NULL DEFAULT 0', card_issue: "TEXT NOT NULL DEFAULT ''",
  owner_id: 'TEXT', sent_at: 'INTEGER', round_since: 'TEXT', card_mentions: 'TEXT', card_tenant: 'TEXT', card_chat_id: 'TEXT',
};

function settings(raw) {
  const notify = raw.notify ?? {};
  const daily = dailySettings(raw.daily);
  const followup = followupResponseTiming(notify);
  const collector = normalizeCollectorSettings(raw);
  return {
    enabled: notify.enabled === true, corpId: raw.corpId, secret: notify.secret || raw.secret,
    channel: notify.channel === 'wecom' ? 'wecom' : 'feishu',
    agentId: Number(notify.agentId), managers: [...new Set(Array.isArray(notify.managerUserIds) ? notify.managerUserIds.filter(userId) : [])],
    ...firstResponseTiming(notify),
    firstResponseAlerts: collector.firstResponseAlerts,
    followupResponseAlerts: collector.followupResponseAlerts,
    collectorMode: collector.mode,
    deliveryEnabledAt: followup.deliveryEnabledAt, followupStages: followup.stages,
    remindUnmatchedFirstResponse: notify.remindUnmatchedFirstResponse !== false,
    chatId: validChatId(notify.feishu?.chatId) ? notify.feishu.chatId : '',
    callback: notify.cardCallback?.enabled === true && Boolean(notify.cardCallback.encryptKey && notify.cardCallback.verificationToken),
    digestAt: timeOfDay(notify.dueDigestAt, '09:30'),
    reviewAt: timeOfDay(daily.reviewAt, '20:30'),
    autoUpload: daily.autoUpload, autoUploadAt: timeOfDay(daily.autoUploadAt, '10:00'),
    workbenchUrl: /^https?:\/\/\S+$/i.test(notify.workbenchUrl || '') ? notify.workbenchUrl : '',
  };
}

export function resolveNoticeRecipient(lead, corpId, knownMembers) {
  if (!lead || (lead.wecom?.corpId && lead.wecom.corpId !== corpId)) return '';
  if (userId(lead.wecom?.memberId)) return lead.wecom.memberId;
  if (!corpId) return '';
  const ownerIds = new Set([lead.wecomOwnerId, lead.owner?.id].filter(Boolean));
  const candidates = [...new Set(knownMembers)].filter(id => userId(id) && ownerIds.has(weComOwnerId(corpId, id)));
  return candidates.length === 1 ? candidates[0] : '';
}

function collectionRecipient(employee, corpId, known) {
  if (!employee) return '';
  return userId(employee.memberId) ? employee.memberId :
    resolveNoticeRecipient({ owner: { id: employee.ownerId } }, corpId, known);
}

function deliveryError(message, retryable = false, unknown = false) {
  return Object.assign(new Error(message), { retryable, unknown });
}

export function createNotifications({ folder, readConfig, loadLeads, getLead = id => loadLeads().find(lead => lead.id === id),
  firstResponse, followupResponse, peopleFor, feishu, gatewayOrigin = () => '',
  includeDailyLead = () => true, knownMembers = () => [], collectionEmployees = () => [],
  dailyReviewRows, overdueDailyRows, recipients: directory, trustedIpChanges = () => [], collectorCircuitAlerts = () => [], fetchImpl = fetch, now = Date.now, sandbox, readRating, gradeOf,
  timeoutAllowed = () => true, timeoutMuteIssue = () => '' }) {
  // Keep outbox locks and delivery recovery independent of chat ingestion.
  const filename = join(folder, 'wecom-notifications.sqlite');
  const circuitAdmins = () => directory?.circuitAdmins?.() ?? directory?.admins?.() ?? [];
  let token;
  let busy = false;
  let lastDailyPlanMinute;
  const leadRecipient = (lead, cfg, known) => cfg.channel === 'feishu' ? lead?.owner?.id ?? ''
    : directory ? directory.forLead(lead, cfg.corpId) : resolveNoticeRecipient(lead, cfg.corpId, known);
  const employeeRecipient = (row, cfg, known) => cfg.channel === 'feishu' ? row?.ownerId ?? ''
    : directory ? directory.forLead({ owner: { id: row?.ownerId } }, cfg.corpId) : collectionRecipient(row, cfg.corpId, known);
  const managers = cfg => cfg.channel === 'feishu' ? directory?.admins() ?? [] :
    directory ? cfg.managers.map(id => directory.byWeCom(cfg.corpId, id))
      .filter(id => id && (!directory.canReceiveTeam || directory.canReceiveTeam(id))) : cfg.managers;
  const existingColumns = db => new Set(db.prepare('PRAGMA table_info(wecom_notifications)').all().map(row => row.name));

  function open() {
    const db = new DatabaseSync(filename);
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS wecom_notifications (
        type TEXT NOT NULL, lead TEXT NOT NULL, batch TEXT NOT NULL, recipient TEXT NOT NULL,
        body TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, updated INTEGER NOT NULL,
        PRIMARY KEY (type, lead, batch, recipient)
      );
      CREATE INDEX IF NOT EXISTS notice_due ON wecom_notifications (next_at);
      CREATE INDEX IF NOT EXISTS notice_recent ON wecom_notifications (updated DESC);`);
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = existingColumns(db);
      for (const [name, type] of Object.entries(cardFields)) {
        if (!columns.has(name)) db.exec('ALTER TABLE wecom_notifications ADD COLUMN ' + name + ' ' + type);
      }
      db.exec(`CREATE INDEX IF NOT EXISTS notice_message ON wecom_notifications (message_id) WHERE message_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS first_response_timeouts (
          lead TEXT NOT NULL, batch TEXT NOT NULL, owner TEXT NOT NULL, date TEXT NOT NULL, at INTEGER NOT NULL,
          PRIMARY KEY (lead, batch)
        );
        CREATE INDEX IF NOT EXISTS response_timeout_date ON first_response_timeouts (date);
        COMMIT`);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  async function api(path, params, body, preSend) {
    const url = new URL(path, 'https://qyapi.weixin.qq.com/cgi-bin/');
    url.search = new URLSearchParams(params);
    const sending = Boolean(body);
    let response;
    preSend?.();
    try {
      response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: 'error', ...(sending ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      } : {}) });
    } catch (error) {
      const code = error.cause?.code || error.code;
      const notConnected = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
      throw deliveryError(`企微网络请求失败（${path}）${notConnected ? '：未连通' : ''}`, !sending || notConnected, sending && !notConnected);
    }
    if (!response.ok) throw deliveryError(`企微 HTTP ${response.status}（${path}）`, !sending && response.status >= 500, sending);
    try { return await response.json(); }
    catch { throw deliveryError(`企微响应无法读取（${path}）`, !sending, sending); }
  }

  function rejected(path, data) {
    return deliveryError(`企微接口失败（/${path}）：errcode=${data?.errcode ?? '未知'} ${String(data?.errmsg || '').slice(0, 160)}`,
      retryCodes.has(data?.errcode), !Number.isInteger(data?.errcode));
  }

  async function accessToken(cfg) {
    if (token?.corpId === cfg.corpId && token?.secret === cfg.secret && token.until > now()) return token.value;
    const result = await api('gettoken', { corpid: cfg.corpId, corpsecret: cfg.secret });
    if (result?.errcode !== 0) throw rejected('gettoken', result);
    if (!result.access_token) throw deliveryError('企微未返回通知应用的 access_token', true);
    token = { corpId: cfg.corpId, secret: cfg.secret, value: result.access_token,
      until: now() + Math.max(0, (Number(result.expires_in || 7200) - 120) * 1000) };
    return token.value;
  }

  async function sendWeCom(row, cfg, preSend) {
    if (!cfg.corpId || !cfg.secret || !Number.isSafeInteger(cfg.agentId) || cfg.agentId <= 0) {
      throw deliveryError('缺少企微通知 CorpID、Secret 或 AgentId', true);
    }
    const title = titleFor(row.type, cfg);
    const touser = directory ? directory.toWeCom(row.recipient, cfg.corpId) : row.recipient;
    if (!touser) throw deliveryError('收件人未绑定当前公司企微或已停用');
    const body = { touser, agentid: cfg.agentId };
    if (cfg.workbenchUrl) {
      body.msgtype = 'textcard';
      const description = row.body.split('\n').map(line => line.replace(/[&<>]/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[value]));
      while (description.length > 1 && Buffer.byteLength(description.join('<br>')) > 500) description.pop();
      body.textcard = { title, description: description.join('<br>'),
        url: cfg.workbenchUrl, btntxt: '打开工作台' };
    } else {
      body.msgtype = 'text';
      body.text = { content: title + '\n' + row.body };
    }
    sandbox?.check('wecom', false, '发消息', { path: '/cgi-bin/message/send', method: 'POST', body });
    const gate = preSend && (() => {
      preSend();
      if (directory && directory.toWeCom(row.recipient, cfg.corpId) !== touser) throw skipDelivery('收件人已变化');
    });
    let result = await api('message/send', { access_token: await accessToken(cfg) }, body, gate);
    if (tokenErrors.has(result?.errcode)) {
      token = undefined;
      result = await api('message/send', { access_token: await accessToken(cfg) }, body, gate);
    }
    if (result?.errcode !== 0) throw rejected('message/send', result);
    if (result.invaliduser || result.unlicenseduser) throw deliveryError('企微未接受此收件人，请核对应用可见范围和账号权限');
  }

  function enqueue(db, cfg, type, lead, batch, recipient, body, at, owner = null, since = null) {
    db.prepare(`INSERT OR IGNORE INTO wecom_notifications
      (type, lead, batch, recipient, body, status, reason, next_at, updated, channel, owner_id, round_since)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(type, lead, batch, recipient, body, recipient ? 'pending' : 'skipped',
        recipient ? '' : '无法确定收件人', recipient ? at : null, at, cfg.channel, owner, since);
  }

  function enqueueGroupTimeout(db, cfg, types, lead, batch, body, at, owner, since = null) {
    const existing = db.prepare(`SELECT 1 FROM wecom_notifications
      WHERE type = ? AND lead = ? AND batch = ? AND round_since IS ? AND (round_since IS NULL OR owner_id = ?)
        AND (status = 'sent' OR (status = 'failed' AND (reason = ? OR reason LIKE '%送达结果待核对'))
          OR (recipient = ? AND (status <> 'skipped' OR reason <> ?)))`);
    if (types.some(type => existing.get(type, lead, batch, since, owner, timeoutDeliveryUnconfirmed, cfg.chatId, timeoutDestinationChanged))) return;
    db.prepare(`UPDATE wecom_notifications SET body = ?, status = 'pending', reason = '', attempts = 0, next_at = ?,
      updated = ?, channel = 'feishu', owner_id = ?, round_since = ?
      WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND status = 'skipped' AND reason = ?`)
      .run(body, at, at, owner, since, types[0], lead, batch, cfg.chatId, timeoutDestinationChanged);
    enqueue(db, cfg, types[0], lead, batch, cfg.chatId, body, at, owner, since);
  }

  function cardFor(row, cfg, response, mentions = row.card_mentions ? JSON.parse(row.card_mentions) : []) {
    const timeout = groupTimeoutType(row.type);
    const followup = followupTiers.includes(row.type);
    const wsCallback = (timeout || row.type === 'assigned') && readConfig().notify?.wsCallback === true;
    const done = response?.state === 'replied';
    const needsSync = response?.state === 'unknown' && ['unmatched', 'collection-not-fresh'].includes(response.reason);
    const original = done && timeout ? row.body.replace(/，待(?:人工首响|回复客户来信)。/g, '。') : row.body;
    const body = [original, needsSync && '暂未同步到企微聊天，如已回复请点工作台确认。',
      response?.collectionUncertain && '企微采集待核，如已回复请点工作台确认。'].filter(Boolean).join('\n');
    return buildFeishuNoticeCard({ title: titleFor(row.type, cfg), body, base: cfg.workbenchUrl || gatewayOrigin(),
      leadId: timeout || ['assigned', 'handoff'].includes(row.type) ? row.lead : undefined, response, mentions,
      followup, roundId: followup ? row.batch : undefined, callback: (cfg.callback && row.type === 'assigned') || wsCallback,
      allowReply: timeout || row.type === 'assigned', template: cardTemplates[row.type] || 'blue' });
  }

  const isWaiting = (lead, response) => response?.state === 'waiting' && !lead.wecom?.removed && !customerLifecycle(lead).isClosed;
  const canRemind = (lead, response, cfg) => isWaiting(lead, response) || (cfg.channel === 'feishu' &&
    cfg.remindUnmatchedFirstResponse && response?.state === 'unknown' && ['unmatched', 'collection-not-fresh'].includes(response.reason));
  const cardRevision = response => response?.since
    ? response.state === 'replied' ? ['replied', response.repliedAt, response.source].join(':') : response.collectionUncertain ? 'collection-uncertain' : 'unconfirmed'
    : response?.state === 'unknown' && ['unmatched', 'collection-not-fresh'].includes(response.reason) ? 'collection-uncertain' : firstResponseCardRevision(response);

  const intakeSummary = (lead, entered) =>
    [String(lead.name).slice(0, 80), lead.source, customerTime.format(entered)].filter(Boolean).join(' · ');

  function planAssigned(db, cfg, lead, response, recipient, at) {
    const created = (lead.events || []).find(event => event.type === 'import' && event.wecomNotice?.type === 'assigned');
    if (!created || !response || response.state === 'not-tracked' || response.cohort === 'handoff' ||
        lead.wecom.removed || customerLifecycle(lead).isClosed) return;
    const entered = Date.parse(response.enteredAt || lead.enteredAt);
    if (!workingResponseClock(entered, at, cfg.hours).working || (cfg.channel === 'feishu' && !(entered >= cfg.deliveryEnabledAt))) return;
    const existing = db.prepare("SELECT 1 FROM wecom_notifications WHERE type = 'assigned' AND lead = ? AND batch = ? AND recipient <> ''");
    if (!existing.get(lead.id, created.id)) enqueue(db, cfg, 'assigned', lead.id, created.id, recipient, intakeSummary(lead, entered), at, lead.owner.id);
  }

  function planFirstResponse(db, cfg, lead, response, recipient, at) {
    if (!response || response.state === 'not-tracked' || lead.wecom?.removed || customerLifecycle(lead).isClosed) return;
    const entered = Date.parse(response.enteredAt || lead.enteredAt);
    if (!timeoutAllowed(lead.owner?.id, entered)) return;
    const { working, elapsed } = workingResponseClock(entered, at, cfg.hours);
    if (!working) return;
    const owner = lead.owner?.id;
    const batch = response.batch || lead.enteredAt;
    const summary = intakeSummary(lead, entered);
    const existing = db.prepare("SELECT 1 FROM wecom_notifications WHERE type = ? AND lead = ? AND batch = ? AND recipient <> ''");
    if (cfg.channel === 'feishu') {
      const index = highestTier(cfg.stages, elapsed);
      if (index === 2 && isWaiting(lead, response)) db.prepare('INSERT OR IGNORE INTO first_response_timeouts VALUES (?, ?, ?, ?, ?)')
        .run(lead.id, batch, owner, businessDate(at), at);
      if (index < 0 || !(entered >= cfg.deliveryEnabledAt) || !cfg.enabled || !cfg.chatId || !canRemind(lead, response, cfg) ||
          timeoutMuteIssue(lead, entered, at)) return;
      enqueueGroupTimeout(db, cfg, tiers.slice(index), lead.id, batch,
        summary + '\n已达 ' + cfg.stages[index] + ' 个工作分钟，待人工首响。', at, owner);
      return;
    }
    if (!isWaiting(lead, response) || elapsed < cfg.stages[0] * minute) return;
    const muteIssue = timeoutMuteIssue(lead, entered, at);
    for (const [index, type] of tiers.entries()) {
      if (elapsed < cfg.stages[index] * minute || existing.get(type, lead.id, batch)) continue;
      const body = summary + '\n已达 ' + cfg.stages[index] + ' 个工作分钟，待人工首响（负责人：' +
        String(lead.owner?.name || '').slice(0, 40) + '）。';
      if (index === 2) {
        const added = db.prepare('INSERT OR IGNORE INTO first_response_timeouts VALUES (?, ?, ?, ?, ?)')
          .run(lead.id, batch, owner, businessDate(at), at);
        if (added.changes && !muteIssue) for (const manager of managers(cfg)) enqueue(db, cfg, type, lead.id, batch, manager, body, at, owner);
        continue;
      }
      const receivers = index === 0 ? [recipient] : managers(cfg);
      if (!muteIssue) for (const id of receivers) enqueue(db, cfg, type, lead.id, batch, id, body, at, owner);
    }
  }

  function planFollowupResponse(db, cfg, lead, response, at) {
    if (cfg.channel !== 'feishu' || !cfg.enabled || !cfg.chatId || response?.state !== 'waiting' ||
        !(Date.parse(response.since) >= cfg.deliveryEnabledAt) || !timeoutAllowed(lead.owner?.id, Date.parse(response.since)) || timeoutMuteIssue(lead, Date.parse(response.since), at)) return;
    const clock = workingResponseClock(Date.parse(response.since), at, cfg.hours);
    const index = highestTier(cfg.followupStages, clock.elapsed);
    if (!clock.working || index < 0) return;
    enqueueGroupTimeout(db, cfg, followupTiers.slice(index), lead.id, response.roundId,
      String(lead.name).slice(0, 80) + ' · ' + customerTime.format(Date.parse(response.since)) + '\n已达 ' +
      cfg.followupStages[index] + ' 个工作分钟，待回复客户来信。', at, lead.owner.id, response.since);
  }

  function planDailyNotices(db, at, cfg, leads, recipients, employees, known) {
    const elapsed = at - businessDayStart(at);
    const date = businessDate(at);
    const hasNotice = db.prepare('SELECT 1 FROM wecom_notifications WHERE type = ? AND lead = ? AND batch = ?');
    if (dailyReviewRows && elapsed >= cfg.reviewAt) {
      for (const row of dailyReviewRows(at)) {
        const key = 'owner:' + row.id;
        if (!row.hasBusiness || hasNotice.get('daily-review', key, date)) continue;
        const ids = new Set(leads.filter(lead => lead.owner?.id === row.id).map(lead => recipients.get(lead.id)).filter(Boolean));
        const mapped = employees.find(employee => employee.ownerId === row.id);
        const account = employeeRecipient(mapped, cfg, known) ||
          leadRecipient({ owner: { id: row.id } }, cfg, known);
        if (account) ids.add(account);
        const body = '今天 ' + row.automaticallyCounted + ' 位客户已自动统计。' +
          (row.aiRecognized ? 'AI 识别 ' + row.aiRecognized + ' 项，可修改。' : '');
        enqueue(db, cfg, 'daily-review', key, date, ids.size === 1 ? [...ids][0] : '', body, at);
      }
    }
    if (overdueDailyRows && cfg.autoUpload && managers(cfg).length && elapsed >= cfg.autoUploadAt) {
      const yesterday = businessDate(at - day);
      if (hasNotice.get('daily-overdue', 'daily:team', yesterday) || db.prepare(
        "SELECT 1 FROM wecom_notifications WHERE type = 'overdue' AND lead = 'daily:team' AND batch = ? AND status = 'sent'").get(yesterday)) return;
      const rows = overdueDailyRows(at);
      if (!rows.length) return;
      for (const id of managers(cfg)) enqueue(db, cfg, 'daily-overdue', 'daily:team', yesterday, id, dailyOverdueNotice(rows), at);
    }
  }

  function plan(db, at, cfg, leads, responses, followups) {
    const admins = directory?.admins?.() ?? [];
    for (const event of trustedIpChanges()) {
      if (event.corpId !== cfg.corpId || !isIP(event.ip) || typeof event.id !== 'string') continue;
      const body = trustedIpMessage(event.ip) + '，请加到：' + trustedIpFix;
      for (const admin of admins) enqueue(db, { ...cfg, channel: 'feishu' }, 'trusted-ip-changed', event.ip, event.id, admin, body, at);
    }
    for (const alert of collectorCircuitAlerts()) {
      const target = alert.scope === 'global' ? 'global' : (alert.deviceId || alert.personId || 'device');
      const who = alert.scope === 'global' ? '全公司采集助手（全局熔断）' : `${alert.personName || '员工'}（${alert.deviceName || '电脑'}）`;
      const ver = alert.wecomVersion ? `\n当前企业微信版本：${alert.wecomVersion}` : '';
      const actionHint = alert.reason === 'wecom-version-changed'
        ? '请在工作台「我的采集」先对此电脑点「解除并重新采集」验证，验证通过后全公司将自动静默放行该版本（也可直接点「放行此版本（全公司）」）。'
        : '请排查兼容性后在工作台「我的采集」手动解除熔断。';
      const body = `${who} 已触发安全熔断并自动停止企微聊天采集，以防封号。${ver}\n原因：${alert.detail || '企微版本更新或采集接口拒绝'}\n${actionHint}`;
      for (const admin of circuitAdmins()) enqueue(db, { ...cfg, channel: 'feishu' }, 'collector-circuit-open', target, String(alert.id), admin, body, at);
      if (cfg.chatId) {
        enqueue(db, { ...cfg, channel: 'feishu' }, 'collector-circuit-open', target, String(alert.id), cfg.chatId, body, at);
      }
    }
    const date = businessDate(at);
    const known = knownMembers(cfg.corpId);
    const recipients = new Map(leads.map(lead => [lead.id, leadRecipient(lead, cfg, known)]));
    const hasCollectionNotice = db.prepare("SELECT 1 FROM wecom_notifications WHERE type = 'collection-stale' AND lead = ? AND batch = ?");
    const employees = collectionEmployees();
    if (cfg.collectorMode !== 'daily_once') {
      for (const employee of employees) {
        const key = collectionKey(employee);
        if (employee.freshness !== 'stale' || hasCollectionNotice.get(key, date)) continue;
        const recipient = employeeRecipient(employee, cfg, known);
        enqueue(db, cfg, 'collection-stale', key, date, recipient,
          '工作时段已超过两小时没有成功采集。请检查电脑企微登录、办公室网络和同事版 Harness。', at);
      }
    }
    for (const lead of leads) {
      if (!lead.wecom || !lead.owner) continue;
      const recipient = recipients.get(lead.id);
      // A persisted handoff is safe to plan again after a restart.
      for (const event of (lead.events || []).filter(event => event.type === 'handoff' && (event.wecomNotice || event.toOwner))) {
        const notice = event.wecomNotice;
        const receiver = notice?.recipient ?? (cfg.channel === 'feishu' || directory ? event.toOwner?.id : notice?.memberId) ??
          (directory ? directory.byWeCom(cfg.corpId, notice?.memberId) : notice?.memberId) ?? '';
        const body = String(lead.name).slice(0, 80) + ' · ' + labels.handoff + '，请查看客户卡。';
        enqueue(db, cfg, 'handoff', lead.id, event.id, receiver, body, at, event.toOwner?.id);
      }
      planAssigned(db, cfg, lead, responses.get(lead.id), recipient, at);
      if (cfg.firstResponseAlerts) planFirstResponse(db, cfg, lead, responses.get(lead.id), recipient, at);
      if (cfg.followupResponseAlerts) planFollowupResponse(db, cfg, lead, followups.get(lead.id), at);
    }
    if (lastDailyPlanMinute !== Math.floor(at / minute)) {
      planDailyNotices(db, at, cfg, leads, recipients, employees, known);
    }
    if (at < businessDayStart(at) + cfg.digestAt) return;
    const dailyLeads = leads.filter(includeDailyLead);
    const report = makeDailyReport(dailyLeads, peopleFor(dailyLeads), new Date(at).toISOString(), undefined, undefined, readRating, undefined, undefined, gradeOf);
    const leadById = new Map(dailyLeads.map(lead => [lead.id, lead]));
    const groups = Map.groupBy(report.pending, row => leadById.get(row.id)?.owner?.id);
    for (const [owner, rows] of groups) {
      const ids = [...new Set(rows.map(row => recipients.get(row.id)).filter(Boolean))];
      const batchKey = 'owner:' + owner;
      if (!db.prepare("SELECT 1 FROM wecom_notifications WHERE type = 'due' AND lead = ? AND batch = ?").get(batchKey, date)) {
        enqueue(db, cfg, 'due', batchKey, date, ids.length === 1 ? ids[0] : '', dueNotice(rows), at);
      }
    }
    const overdue = report.pending.filter(row => row.overdue);
    if (overdue.length) for (const id of managers(cfg)) enqueue(db, cfg, 'overdue', 'team', date, id, dueNotice(overdue), at);
  }

  function dueNotice(rows) {
    const listed = rows.slice(0, 12).map(row => (row.overdue ? '逾期' : '到期') + ' · ' + String(row.name).slice(0, 24) +
      (row.purchase ? ' · ' + row.purchase : '') + ' ' + row.nextAt);
    return ['共 ' + rows.length + ' 位客户，请在工作台查看跟进计划。', ...listed].join('\n');
  }

  function dailyOverdueNotice(rows) {
    return ['还有 ' + rows.length + ' 位销售的昨日日报待上传。', ...rows.slice(0, 12)
      .map(row => String(row.name).slice(0, 24) + ' · ' + (row.dailyStatus || '待上传'))].join('\n');
  }

  async function updateCards(db, cfg, leads, responses, followups, stopped) {
    if (!feishu?.configured()) return;
    const byLead = new Map(leads.map(lead => [lead.id, lead]));
    const due = db.prepare(`SELECT * FROM wecom_notifications WHERE channel = 'feishu' AND message_id IS NOT NULL
      AND type IN ('assigned', 'first-response-5', 'first-response-15', 'first-response-30', 'followup-response-30', 'followup-response-60')
      AND sent_at > ? ORDER BY sent_at`).all(now() - 14 * day);
    const schedule = db.prepare(`UPDATE wecom_notifications SET card_target = ?, card_attempts = 0, card_next_at = ?, card_issue = ''
      WHERE message_id = ? AND card_target IS NOT ?`);
    const claim = db.prepare(`UPDATE wecom_notifications SET card_attempts = card_attempts + 1, card_next_at = ?, card_issue = ?
      WHERE message_id = ? AND card_target = ? AND card_next_at <= ?`);
    const finish = db.prepare(`UPDATE wecom_notifications SET card_revision = ?, card_target = NULL, card_next_at = NULL, card_issue = ''
      WHERE message_id = ? AND card_target = ?`);
    const fail = db.prepare(`UPDATE wecom_notifications SET card_next_at = ?, card_issue = ?
      WHERE message_id = ? AND card_target IS ?`);
    for (const row of due) {
      if (stopped()) break;
      const group = validChatId(row.recipient);
      if (!group && row.type !== 'first-response-15' && directory?.canReceiveCustomer && !directory.canReceiveCustomer(row.recipient)) continue;
      if (!group && row.type === 'first-response-30' && directory && !directory.admins().includes(row.recipient)) continue;
      const states = responses.get(row.lead);
      let response = Array.isArray(states) ? states.find(item => item.ownerId === row.owner_id &&
        (row.type === 'assigned' ? item.cohort === 'intake' : item.batch === row.batch)) : states;
      if (followupTiers.includes(row.type)) {
        const current = followups.get(row.lead);
        const lead = byLead.get(row.lead);
        response = current?.roundId === row.batch && current.since === row.round_since && lead?.owner?.id === row.owner_id
          ? current : lead && followupResponse?.responseForRound(lead, row.owner_id, row.batch, row.round_since);
      }
      if (!response || response.state === 'not-tracked') continue;
      if (response.state !== 'replied' && (!settings(readConfig()).enabled || group && row.recipient !== cfg.chatId)) continue;
      const revision = cardRevision(response);
      if (revision === row.card_revision || (row.card_revision?.startsWith('replied:') && response.state !== 'replied')) continue;
      if (row.card_app !== feishu.appId()) {
        fail.run(null, '通知应用已变化，须使用原应用更新卡片', row.message_id, row.card_target);
        continue;
      }
      const at = now();
      if (schedule.run(revision, at, row.message_id, revision).changes) row.card_attempts = 0;
      if (!claim.run(at + 30000, '待确认卡片更新结果', row.message_id, revision, at).changes) continue;
      try {
        await feishu.update(row.message_id, cardFor(row, cfg, response));
        finish.run(revision, row.message_id, revision);
      } catch (error) {
        const permanent = error.forbidden || [230011, 230031].includes(error.code);
        const delay = !permanent && retryDelays[row.card_attempts];
        fail.run(delay ? now() + delay : null, error.message, row.message_id, revision);
      }
    }
  }

  function groupTimeoutIssue(row, cfg, lead, first, followup, at) {
    if (cfg.channel !== 'feishu' || row.channel !== 'feishu' || row.recipient !== cfg.chatId || !cfg.chatId) return timeoutDestinationChanged;
    if (!lead || lead.owner?.id !== row.owner_id || lead.wecom?.removed || customerLifecycle(lead).isClosed) return '客户或负责人已变化';
    const isFollowup = followupTiers.includes(row.type);
    const response = isFollowup ? followup : first;
    const since = Date.parse(isFollowup ? row.round_since : first?.enteredAt || lead.enteredAt);
    const muteIssue = timeoutMuteIssue(lead, since, at);
    if (muteIssue) return muteIssue;
    if (!(since >= cfg.deliveryEnabledAt)) return '提醒轮次早于投递生效时间';
    if (!response || (isFollowup ? response.roundId !== row.batch || response.since !== row.round_since :
      (response.batch || lead.enteredAt) !== row.batch)) return '提醒轮次已变化';
    if (response.state === 'replied') return '客户已回复';
    if (isFollowup ? response.state !== 'waiting' : !canRemind(lead, response, cfg)) return '等待核对聊天采集';
    const { working, elapsed } = workingResponseClock(since, at, cfg.hours);
    if (!working) return '等待工作时段';
    const level = highestTier(isFollowup ? cfg.followupStages : cfg.stages, elapsed);
    const current = (isFollowup ? followupTiers : tiers).indexOf(row.type);
    if (level < current) return '等待提醒时间';
    return level > current ? '已达到更高提醒档位' : '';
  }

  function skipDelivery(reason) {
    return Object.assign(new Error(reason), { noticeSkip: true, definitelyNotSent: true });
  }

  function timeoutGate(row, cfg, channel, appId, stopped, groupDelivery) {
    if (stopped() || sandbox?.settings?.().enabled) throw skipDelivery('通知投递状态已变化');
    const latest = settings(readConfig());
    const disabled = disabledTimeout(row.type, latest);
    if (disabled) throw skipDelivery(disabled);
    if (!latest.enabled || latest.channel !== channel || row.channel !== channel ||
        (channel === 'feishu' && appId !== feishu.appId()) ||
        (channel === 'wecom' && ['corpId', 'agentId', 'secret'].some(key => latest[key] !== cfg[key]))) {
      throw skipDelivery(timeoutDestinationChanged);
    }
    const at = now();
    const lead = getLead(row.lead);
    if (!lead || lead.owner?.id !== row.owner_id || !lead.wecom || lead.wecom.removed || customerLifecycle(lead).isClosed) {
      throw skipDelivery('客户或负责人已变化');
    }
    if ((channel === 'wecom' && lead.wecom.corpId && lead.wecom.corpId !== latest.corpId) ||
        (channel === 'feishu' && lead.tenantKey && feishu.tenantKey && lead.tenantKey !== feishu.tenantKey())) {
      throw skipDelivery(timeoutDestinationChanged);
    }
    const first = firstResponse?.snapshot([lead], at, { scopeLocalEvidence: true }).get(lead.id);
    const followup = followupTiers.includes(row.type) && followupResponse?.snapshot([lead], at,
      new Map([[lead.id, first]])).get(lead.id);
    if (groupDelivery) {
      const reason = groupTimeoutIssue(row, latest, lead, first, followup, at);
      if (reason) throw skipDelivery(reason);
    } else {
      const since = Date.parse(followup ? followup.since : first?.enteredAt || lead.enteredAt);
      const issue = timeoutMuteIssue(lead, since, at);
      if (issue) throw skipDelivery(issue);
      const timing = workingResponseClock(since, at, latest.hours);
      const currentRound = followupTiers.includes(row.type)
        ? followup?.roundId === row.batch && followup?.since === row.round_since && followup?.state === 'waiting'
        : first && (first.batch || lead.enteredAt) === row.batch && trackedLead(lead, at, latest) && isWaiting(lead, first);
      const stages = followupTiers.includes(row.type) ? latest.followupStages : latest.stages;
      const tier = (followupTiers.includes(row.type) ? followupTiers : tiers).indexOf(row.type);
      const receivers = tier === 0 ? [leadRecipient(lead, latest, knownMembers(latest.corpId))] : managers(latest);
      if (!currentRound || !timing.working || timing.elapsed < stages[tier] * minute || !receivers.includes(row.recipient) ||
          (directory?.canReceiveCustomer && !directory.canReceiveCustomer(row.recipient))) throw skipDelivery('提醒轮次或收件人已变化');
    }
    return followup || first;
  }

  function skipIneligibleTimeouts(db, cfg, leads, responses, at) {
    const byId = new Map(leads.map(lead => [lead.id, lead]));
    const queued = db.prepare(`SELECT * FROM wecom_notifications WHERE next_at IS NOT NULL AND
      type IN ('first-response','first-response-5','first-response-15','first-response-30','followup-response-30','followup-response-60')`);
    const skip = db.prepare(`UPDATE wecom_notifications SET status = 'skipped', reason = ?, next_at = NULL, updated = ?
      WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at IS NOT NULL`);
    for (const row of queued.all()) {
      const disabled = disabledTimeout(row.type, cfg);
      if (disabled) {
        skip.run(disabled, at, row.type, row.lead, row.batch, row.recipient);
        continue;
      }
      const lead = byId.get(row.lead);
      if (!lead || (row.owner_id && lead.owner?.id !== row.owner_id)) continue;
      const since = Date.parse(row.round_since || responses.get(row.lead)?.enteredAt || lead.enteredAt);
      const issue = timeoutMuteIssue(lead, since, at);
      if (issue) skip.run(issue, at, row.type, row.lead, row.batch, row.recipient);
    }
  }

  async function tick(stopped = () => false) {
    if (busy || stopped()) return;
    busy = true;
    let db;
    try {
      const cfg = settings(readConfig());
      const at = now();
      db = open();
      const { responses } = withReadProjectionSync(() => {
        const leads = loadLeads();
        const responses = firstResponse?.snapshot(leads, at) ?? new Map();
        const followups = (cfg.enabled && cfg.channel === 'feishu' && cfg.chatId ? followupResponse?.snapshot(leads, at, responses) : null) ?? new Map();
        db.exec('BEGIN IMMEDIATE');
        try {
          plan(db, at, cfg, leads, responses, followups);
          skipIneligibleTimeouts(db, cfg, leads, responses, at);
          db.exec('COMMIT');
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch {}
          throw error;
        }
        return { responses };
      });
      lastDailyPlanMinute = Math.floor(at / minute);
      const due = db.prepare('SELECT * FROM wecom_notifications WHERE next_at <= ? ORDER BY next_at, rowid').all(at);
      const result = db.prepare(`UPDATE wecom_notifications SET status = ?, reason = ?, attempts = ?, next_at = ?, updated = ?,
        channel = ?, message_id = ?, card_app = ?, card_revision = ?, sent_at = ?, card_mentions = ?, body = ?, card_tenant = ?, card_chat_id = ?
        WHERE type = ? AND lead = ? AND batch = ? AND recipient = ?`);
      const finishUnsent = db.prepare(`UPDATE wecom_notifications SET status = ?, reason = ?, next_at = ?, updated = ?, channel = ?
        WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at = ? AND attempts = ?`);
      const claim = db.prepare(`UPDATE wecom_notifications SET status = 'failed', reason = ?,
        next_at = NULL, attempts = attempts + 1, updated = ?, channel = ?
        WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at = ? AND attempts = ?`);
      for (const row of due) {
        if (stopped()) break;
        const securityNotice = collectorSecurityNotice(row.type);
        const forceFeishu = securityNotice || row.type === 'trusted-ip-changed';
        const channel = forceFeishu ? 'feishu' : cfg.channel;
        const key = [row.type, row.lead, row.batch, row.recipient];
        const compare = [...key, row.next_at, row.attempts];
        const time = now();
        const disabled = disabledTimeout(row.type, settings(readConfig()));
        if (disabled) {
          finishUnsent.run('skipped', disabled, null, time, row.channel, ...compare);
          continue;
        }
        let response;
        let lead;
        let reason = '';
        const groupDelivery = groupTimeoutType(row.type) && (channel === 'feishu' || row.channel === 'feishu');
        if (row.recipient && !groupDelivery && !forceFeishu &&
            directory?.canReceiveCustomer && !directory.canReceiveCustomer(row.recipient)) reason = '收件人已无客资权限';
        if (['daily-overdue', 'overdue'].includes(row.type) ||
            (!groupDelivery && ['first-response-15', 'first-response-30'].includes(row.type))) {
          if (!managers(cfg).includes(row.recipient)) reason = '主管收件权限已变化';
        }
        if (row.type === 'daily-review' && row.batch !== businessDate(time)) reason = '业务日已结束';
        if (row.type === 'collection-stale') {
          const employee = collectionEmployees().find(item => collectionKey(item) === row.lead);
          reason = row.batch !== businessDate(time) || employee?.freshness !== 'stale' ? '采集或工作时段已变化'
            : employeeRecipient(employee, cfg, knownMembers(cfg.corpId)) !== row.recipient ? '收件人已变化' : '';
        }
        if (row.type === 'first-response') reason = '已停止旧版首响规则';
        if (groupDelivery) {
          lead = getLead(row.lead);
          const first = lead && firstResponse?.snapshot([lead], time, { scopeLocalEvidence: true }).get(lead.id);
          const followup = lead && followupTiers.includes(row.type) && followupResponse?.snapshot([lead], time,
            new Map([[lead.id, first]])).get(lead.id);
          response = followupTiers.includes(row.type) ? followup : first;
          reason = groupTimeoutIssue(row, settings(readConfig()), lead, first, followup, time);
          if (reason.startsWith('等待')) {
            finishUnsent.run(row.status, row.reason, time + 15000, row.updated, row.channel, ...compare);
            continue;
          }
        } else if (firstNotice(row.type)) {
          lead = getLead(row.lead);
          response = lead && firstResponse?.snapshot([lead], time, { scopeLocalEvidence: true }).get(lead.id);
          if (!trackedLead(lead, time, cfg) || !response || lead.wecom.removed || customerLifecycle(lead).isClosed) {
            reason = '客户不在当前首响提醒范围';
          } else if (row.type !== 'assigned' && response.state === 'replied') {
            reason = '客户已首响';
          } else if ((row.owner_id && row.owner_id !== lead.owner?.id) ||
              (row.type === 'assigned' ? response.cohort === 'handoff' : response.batch && response.batch !== row.batch)) {
            reason = '负责人已变化';
          } else if (cfg.channel === 'feishu' && !(Date.parse(response.enteredAt || lead.enteredAt) >= cfg.deliveryEnabledAt)) {
            reason = '提醒轮次早于投递生效时间';
          } else if (!workingResponseClock(Date.parse(lead.enteredAt), time, cfg.hours).working ||
                     (row.type !== 'assigned' && !isWaiting(lead, response))) {
            finishUnsent.run(row.status, row.reason, time + 15000, row.updated, cfg.channel, ...compare);
            continue;
          }
        }
        if (!reason && row.type === 'daily-overdue') {
          const rows = row.batch === businessDate(time - day) && cfg.autoUpload && managers(cfg).includes(row.recipient)
            ? overdueDailyRows?.(time) || [] : [];
          if (!rows.length) reason = '昨日日报已无待上传记录';
          else row.body = dailyOverdueNotice(rows);
        }
        if (!reason && readRating && ['due', 'overdue'].includes(row.type)) {
          const current = loadLeads().filter(includeDailyLead);
          const scoped = row.type === 'due' ? current.filter(item => 'owner:' + item.owner?.id === row.lead) : current;
          const pending = makeDailyReport(scoped, peopleFor(scoped), new Date(time).toISOString(), undefined, undefined, readRating, undefined, undefined, gradeOf).pending;
          const reminders = row.type === 'overdue' ? pending.filter(item => item.overdue) : pending;
          if (row.batch !== businessDate(time) || !reminders.length) reason = '跟进计划已到期或受限';
          else row.body = dueNotice(reminders);
        }
        if (reason) {
          finishUnsent.run('skipped', reason, null, time, row.channel, ...compare);
          continue;
        }
        if (!securityNotice && !settings(readConfig()).enabled) {
          finishUnsent.run('dry-run', '', null, time, channel, ...compare);
          continue;
        }
        if (!claim.run(timeoutDeliveryUnconfirmed, time, channel, ...compare).changes) continue;
        const originalBody = row.body;
        try {
          let messageId;
          let appId;
          let mentions;
          let chatId;
          let tenant;
          const preSend = securityNotice ? () => {
            const latest = settings(readConfig());
            if (stopped() || sandbox?.settings?.().enabled) throw skipDelivery('通知投递状态已变化');
            const eligible = validChatId(row.recipient) ? row.recipient === latest.chatId : circuitAdmins().includes(row.recipient);
            if (!eligible || appId !== feishu.appId()) throw skipDelivery('安全告警收件人或飞书应用已变化');
          } : groupTimeoutType(row.type) ? () => timeoutGate(row, cfg, channel, appId, stopped, groupDelivery) : undefined;
          if (channel === 'wecom') await sendWeCom(row, cfg, preSend);
          else {
            if (!feishu?.configured()) throw deliveryError('飞书通知应用尚未配置', true);
            appId = feishu.appId();
            tenant = feishu.tenantKey?.();
            if (securityNotice) preSend();
            if (groupDelivery) {
              const people = [row.owner_id, ...(['first-response-30', 'followup-response-60'].includes(row.type) ? directory?.groupAdmins?.() ?? managers(cfg) : [])];
              const matches = await feishu.resolveGroupMentions(row.recipient, people,
                { names: new Map([[row.owner_id, lead.owner.name]]) });
              mentions = [...new Set([...matches.values()].map(match => match.openId).filter(Boolean))];
              row.body += '\n负责人：' + String(lead.owner.name || '未命名').slice(0, 40) +
                (matches.get(row.owner_id)?.inGroup ? '' : '（暂未在群内识别到飞书账号，拉进群或登录后自动 @）');
              response = preSend();
              chatId = row.recipient;
            }
            messageId = await feishu.send(row, cardFor(row, cfg, response, mentions), { preSend: preSend && (() => {
              preSend();
              if (feishu.tenantKey?.() !== tenant) throw skipDelivery(timeoutDestinationChanged);
            }), onReceipt: receipt => { chatId = receipt.chatId; } });
          }
          const when = now();
          result.run('sent', '', row.attempts + 1, null, when, channel, messageId ?? null, appId ?? null,
            messageId && response ? cardRevision(response) : null, when, mentions ? JSON.stringify(mentions) : null, row.body,
            tenant ?? null, chatId ?? null, ...key);
        } catch (error) {
          if (error.noticeSkip) {
            result.run('skipped', error.message, row.attempts + 1, null, now(), channel, null, null, null, null, null, originalBody, null, null, ...key);
            continue;
          }
          const delay = (error.retryable || error.definitelyNotSent && !error.forbidden) && retryDelays[row.attempts];
          const reason = error.message + (error.unknown ? '；送达结果待核对' : '');
          result.run('failed', reason, row.attempts + 1, delay ? now() + delay : null, now(), channel, null, null, null, null, null,
            originalBody, null, null, ...key);
        }
      }
      const { latestLeads, first, latest, latestFollowups } = withReadProjectionSync(() => {
        const latestLeads = loadLeads();
        const latestAt = now();
        const first = firstResponse?.snapshotBatches?.(latestLeads, latestAt) ?? firstResponse?.snapshot(latestLeads, latestAt) ?? responses;
        const latestFirst = new Map([...first].map(([id, state]) => [id, Array.isArray(state) ? state.at(-1) : state]));
        const latest = settings(readConfig());
        const latestFollowups = latest.enabled && feishu?.configured() ? followupResponse?.snapshot(latestLeads, latestAt, latestFirst) : null;
        return { latestLeads, first, latest, latestFollowups };
      });
      await updateCards(db, latest, latestLeads, first, latestFollowups ?? new Map(), stopped);
    } finally {
      db?.close();
      busy = false;
    }
  }

  function readLedger(work, fallback) {
    if (!existsSync(filename)) return fallback;
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000');
      return work(db);
    } finally { db.close(); }
  }

  function status() {
    const cfg = settings(readConfig());
    const recent = readLedger(db => {
      const columns = existingColumns(db);
      if (!columns.size) return [];
      return db.prepare(`SELECT type, lead, batch, recipient, status, reason, attempts, updated,
        ${columns.has('channel') ? 'channel, message_id, card_issue, card_next_at' : "'wecom' channel"}
        FROM wecom_notifications ORDER BY updated DESC, rowid DESC LIMIT 20`).all()
        .map(row => ({ ...row, label: labels[row.type] }));
    }, []);
    return { enabled: cfg.enabled, channel: cfg.channel, recent };
  }

  const cardReceipt = messageId => readLedger(db => existingColumns(db).has('message_id')
    ? db.prepare("SELECT * FROM wecom_notifications WHERE message_id = ? AND channel = 'feishu' AND status = 'sent'").get(messageId) : undefined);
  const uniqueCardReceipt = messageId => readLedger(db => {
    if (!existingColumns(db).has('message_id')) return;
    const rows = db.prepare("SELECT * FROM wecom_notifications WHERE message_id = ? AND channel = 'feishu' AND status = 'sent' LIMIT 2").all(messageId);
    return rows.length === 1 ? rows[0] : undefined;
  });
  const timeouts = date => readLedger(db => db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'first_response_timeouts'").get()
    ? db.prepare('SELECT lead, owner, at FROM first_response_timeouts WHERE date = ?').all(date) : [], []);

  return { tick, status, cardReceipt, uniqueCardReceipt, timeouts, callbackCard: (row, response) => cardFor(row, settings(readConfig()), response) };
}
