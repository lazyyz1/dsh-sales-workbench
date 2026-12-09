import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { businessDate, businessDayStart, dailySettings, makeDailyReport } from './sales-daily.mjs';
import { ownershipPeriods } from './business-ownership.mjs';
import { collectionWindow, validCollectionHours } from './collector/collection-hours.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { weComOwnerId } from './sales-wecom-login.mjs';
import { buildFeishuNoticeCard, collectorSecurityNotice, validChatId } from './feishu-notify.mjs';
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
const labels = { assigned: '新客分配', due: '今日到期汇总', overdue: '逾期汇总',
  'daily-overdue': '昨日日报逾期汇总',
  handoff: '客户转交', 'collection-stale': '本机企微采集超时', 'daily-review': '今日日报',
  'trusted-ip-changed': '企业微信可信 IP 需要更新',
  'collector-circuit-open': '⚠️ 企微采集安全熔断已触发' };
const activeTypes = Object.keys(labels).map(() => '?').join(', ');
const cardTemplates = {
  'collector-circuit-open': 'red',
};
const collectionKey = row => JSON.stringify([row.tenant, row.employeeId]);

function timeOfDay(value, fallback) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || fallback);
  return match ? (Number(match[1]) * 60 + Number(match[2])) * minute : timeOfDay(fallback, fallback);
}

const deliveryUnconfirmed = '发送结果未确认，已停止自动重试';
const customerTime = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai',
  dateStyle: 'short', timeStyle: 'short' });
const cardFields = {
  channel: "TEXT NOT NULL DEFAULT 'wecom'", message_id: 'TEXT', card_app: 'TEXT',
  card_revision: 'TEXT', card_target: 'TEXT', card_next_at: 'INTEGER',
  card_attempts: 'INTEGER NOT NULL DEFAULT 0', card_issue: "TEXT NOT NULL DEFAULT ''",
  owner_id: 'TEXT', sent_at: 'INTEGER', round_since: 'TEXT', card_mentions: 'TEXT', card_tenant: 'TEXT', card_chat_id: 'TEXT',
};

export const assignmentHours = notify => validCollectionHours(notify?.workHours) ? notify.workHours : '09:00-21:00';

function settings(raw) {
  const notify = raw.notify ?? {};
  const daily = dailySettings(raw.daily);
  const collector = normalizeCollectorSettings(raw);
  return {
    enabled: notify.enabled === true, corpId: raw.corpId, secret: notify.secret || raw.secret,
    channel: notify.channel === 'wecom' ? 'wecom' : 'feishu',
    agentId: Number(notify.agentId), managers: [...new Set(Array.isArray(notify.managerUserIds) ? notify.managerUserIds.filter(userId) : [])],
    collectorMode: collector.mode, workHours: assignmentHours(notify),
    enabledAt: Date.parse(notify.enabledAt), deliveryEnabledAt: Date.parse(notify.deliveryEnabledAt || notify.enabledAt),
    chatId: validChatId(notify.feishu?.chatId) ? notify.feishu.chatId : '',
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
  peopleFor, feishu, gatewayOrigin = () => '',
  includeDailyLead = () => true, knownMembers = () => [], collectionEmployees = () => [],
  dailyReviewRows, overdueDailyRows, recipients: directory, trustedIpChanges = () => [], collectorCircuitAlerts = () => [], fetchImpl = fetch, now = Date.now, sandbox, readRating, gradeOf }) {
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
    const title = labels[row.type];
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

  function cardFor(row, cfg) {
    return buildFeishuNoticeCard({ title: labels[row.type], body: row.body, base: cfg.workbenchUrl || gatewayOrigin(),
      leadId: ['assigned', 'handoff'].includes(row.type) ? row.lead : undefined,
      template: cardTemplates[row.type] || 'blue' });
  }

  const intakeSummary = (lead, entered) =>
    [String(lead.name).slice(0, 80), lead.source, customerTime.format(entered)].filter(Boolean).join(' · ');

  function eligibleAssignment(lead, cfg, at) {
    if (!lead?.wecom?.externalId || !lead.owner?.id || lead.wecom.local || lead.wecom.backfill ||
        lead.wecom.removed || customerLifecycle(lead).isClosed) return false;
    const period = ownershipPeriods(lead).at(-1);
    return !period.isHandoff && period.start >= cfg.enabledAt && period.start <= at &&
      (cfg.channel !== 'feishu' || period.start >= cfg.deliveryEnabledAt);
  }

  function planAssigned(db, cfg, lead, recipient, at) {
    const created = (lead.events || []).find(event => event.type === 'import' && event.wecomNotice?.type === 'assigned');
    const entered = Date.parse(lead.enteredAt);
    if (!created || !eligibleAssignment(lead, cfg, at) || !collectionWindow(at, cfg.workHours).working) return;
    const existing = db.prepare("SELECT 1 FROM wecom_notifications WHERE type = 'assigned' AND lead = ? AND batch = ? AND recipient <> ''");
    if (!existing.get(lead.id, created.id)) enqueue(db, cfg, 'assigned', lead.id, created.id, recipient, intakeSummary(lead, entered), at, lead.owner.id);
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

  function plan(db, at, cfg, leads) {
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
      planAssigned(db, cfg, lead, recipient, at);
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

  function skipDelivery(reason) {
    return Object.assign(new Error(reason), { noticeSkip: true, definitelyNotSent: true });
  }

  async function tick(stopped = () => false) {
    if (busy || stopped()) return;
    busy = true;
    let db;
    try {
      const cfg = settings(readConfig());
      const at = now();
      db = open();
      withReadProjectionSync(() => {
        const leads = loadLeads();
        db.exec('BEGIN IMMEDIATE');
        try {
          plan(db, at, cfg, leads);
          db.exec('COMMIT');
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch {}
          throw error;
        }
      });
      lastDailyPlanMinute = Math.floor(at / minute);
      const due = db.prepare(`SELECT * FROM wecom_notifications WHERE type IN (${activeTypes}) AND next_at <= ? ORDER BY next_at, rowid`).all(...Object.keys(labels), at);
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
        let reason = '';
        if (row.recipient && !forceFeishu &&
            directory?.canReceiveCustomer && !directory.canReceiveCustomer(row.recipient)) reason = '收件人已无客资权限';
        if (['daily-overdue', 'overdue'].includes(row.type)) {
          if (!managers(cfg).includes(row.recipient)) reason = '主管收件权限已变化';
        }
        if (row.type === 'daily-review' && row.batch !== businessDate(time)) reason = '业务日已结束';
        if (row.type === 'collection-stale') {
          const employee = collectionEmployees().find(item => collectionKey(item) === row.lead);
          reason = row.batch !== businessDate(time) || employee?.freshness !== 'stale' ? '采集或工作时段已变化'
            : employeeRecipient(employee, cfg, knownMembers(cfg.corpId)) !== row.recipient ? '收件人已变化' : '';
        }
        if (row.type === 'assigned') {
          const lead = getLead(row.lead);
          if (!eligibleAssignment(lead, cfg, time) || (row.owner_id && lead.owner.id !== row.owner_id)) reason = '客户或负责人已变化';
          else if (!reason && !collectionWindow(time, cfg.workHours).working) {
            finishUnsent.run(row.status, row.reason, time + 15000, row.updated, row.channel, ...compare);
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
        if (!claim.run(deliveryUnconfirmed, time, channel, ...compare).changes) continue;
        const originalBody = row.body;
        try {
          let messageId;
          let appId;
          let chatId;
          let tenant;
          const preSend = securityNotice ? () => {
            const latest = settings(readConfig());
            if (stopped() || sandbox?.settings?.().enabled) throw skipDelivery('通知投递状态已变化');
            const eligible = validChatId(row.recipient) ? row.recipient === latest.chatId : circuitAdmins().includes(row.recipient);
            if (!eligible || appId !== feishu.appId()) throw skipDelivery('安全告警收件人或飞书应用已变化');
          } : undefined;
          if (channel === 'wecom') await sendWeCom(row, cfg, preSend);
          else {
            if (!feishu?.configured()) throw deliveryError('飞书通知应用尚未配置', true);
            appId = feishu.appId();
            tenant = feishu.tenantKey?.();
            if (securityNotice) preSend();
            messageId = await feishu.send(row, cardFor(row, cfg), { preSend: preSend && (() => {
              preSend();
              if (feishu.tenantKey?.() !== tenant) throw skipDelivery('通知租户已变化');
            }), onReceipt: receipt => { chatId = receipt.chatId; } });
          }
          const when = now();
          result.run('sent', '', row.attempts + 1, null, when, channel, messageId ?? null, appId ?? null,
            null, when, null, row.body,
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
        FROM wecom_notifications WHERE type IN (${activeTypes}) ORDER BY updated DESC, rowid DESC LIMIT 20`).all(...Object.keys(labels))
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

  return { tick, status, cardReceipt, uniqueCardReceipt, timeouts: () => [] };
}
