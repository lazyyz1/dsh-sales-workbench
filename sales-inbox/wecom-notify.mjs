import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { businessDate, businessDayStart, dailySettings, makeDailyReport } from './sales-daily.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { weComOwnerId } from './sales-wecom-login.mjs';

const minute = 60000;
const day = 1440 * minute;
const retryDelays = [minute, 5 * minute, 30 * minute];
const tokenErrors = new Set([42001, 40014]);
const retryCodes = new Set([-1, 45009, 45011, ...tokenErrors]);
const userId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
const labels = { assigned: '新客分配', 'first-response': '首响超时', due: '今日到期汇总', overdue: '逾期汇总',
  handoff: '客户转交', 'collection-stale': '本机企微采集超时', 'daily-review': '日报待提交' };
const collectionKey = row => JSON.stringify([row.tenant, row.employeeId]);

function timeOfDay(value, fallback) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || fallback);
  return match ? (Number(match[1]) * 60 + Number(match[2])) * minute : timeOfDay(fallback, fallback);
}

function settings(raw) {
  const notify = raw.notify ?? {};
  const [start, end] = String(notify.workHours || '').split('-');
  const open = timeOfDay(start, '09:00');
  const close = timeOfDay(end, '21:00');
  const minutes = Number(notify.firstResponseMinutes);
  const daily = dailySettings(raw.daily);
  return {
    enabled: notify.enabled === true, corpId: raw.corpId, secret: notify.secret || raw.secret,
    agentId: Number(notify.agentId), managers: [...new Set(Array.isArray(notify.managerUserIds) ? notify.managerUserIds.filter(userId) : [])],
    threshold: Number.isFinite(minutes) && minutes > 0 ? minutes * minute : 30 * minute,
    open, close: close > open ? close : close + day,
    digestAt: timeOfDay(notify.dueDigestAt, '09:30'),
    reviewAt: timeOfDay(daily.reviewAt, '20:30'),
    autoUpload: daily.autoUpload, autoUploadAt: timeOfDay(daily.autoUploadAt, '10:00'),
    workbenchUrl: /^https?:\/\/\S+$/i.test(notify.workbenchUrl || '') ? notify.workbenchUrl : '',
  };
}

function workingState(enteredAt, now, cfg) {
  const entered = Date.parse(enteredAt);
  if (!Number.isFinite(entered) || entered > now) return { working: false, overdue: false };
  let start = businessDayStart(now) + cfg.open;
  if (now < start) start -= day;
  const duration = cfg.close - cfg.open;
  if (now >= start + duration) return { working: false, overdue: false };
  const fullDays = Math.max(0, Math.floor((start - entered) / day));
  const previous = start - fullDays * day;
  const elapsed = fullDays * duration + now - Math.max(start, entered) +
    (entered < start ? Math.max(0, previous - day + duration - entered) : 0);
  return { working: true, overdue: elapsed > cfg.threshold };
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

export function createWeComNotifications({ folder, readConfig, loadLeads, localWeCom, peopleFor,
  includeDailyLead = () => true, knownMembers = () => [], collectionEmployees = () => [],
  dailyReviewRows, overdueDailyRows, recipients: directory, fetchImpl = fetch, now = Date.now }) {
  // Keep outbox locks and delivery recovery independent of chat ingestion.
  const filename = join(folder, 'wecom-notifications.sqlite');
  let token;
  let busy = false;
  let lastDailyPlanMinute;
  const leadRecipient = (lead, corp, known) => directory ? directory.forLead(lead, corp) : resolveNoticeRecipient(lead, corp, known);
  const employeeRecipient = (row, corp, known) => directory ? directory.forLead({ owner: { id: row?.ownerId } }, corp)
    : collectionRecipient(row, corp, known);
  const managers = cfg => directory ? cfg.managers.map(id => directory.byWeCom(cfg.corpId, id)).filter(Boolean) : cfg.managers;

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
    return db;
  }

  async function api(path, params, body) {
    const url = new URL(path, 'https://qyapi.weixin.qq.com/cgi-bin/');
    url.search = new URLSearchParams(params);
    const sending = Boolean(body);
    let response;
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

  async function send(row, cfg) {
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
    let result = await api('message/send', { access_token: await accessToken(cfg) }, body);
    if (tokenErrors.has(result?.errcode)) {
      token = undefined;
      result = await api('message/send', { access_token: await accessToken(cfg) }, body);
    }
    if (result?.errcode !== 0) throw rejected('message/send', result);
    if (result.invaliduser || result.unlicenseduser) throw deliveryError('企微未接受此收件人，请核对应用可见范围和账号权限');
  }

  function enqueue(db, type, lead, batch, recipient, body, at) {
    db.prepare(`INSERT OR IGNORE INTO wecom_notifications
      (type, lead, batch, recipient, body, status, reason, next_at, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(type, lead, batch, recipient, body, recipient ? 'pending' : 'skipped',
        recipient ? '' : '无法确定收件人', recipient ? at : null, at);
  }

  const timeoutEligible = (lead, at, cfg) => lead?.wecom && !lead.wecom.backfill &&
    customerLifecycle(lead, localWeCom.summary(lead).firstOutgoingAt).queueStatus === 'first' &&
    workingState(lead.enteredAt, at, cfg).overdue;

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
        const account = employeeRecipient(mapped, cfg.corpId, known) ||
          leadRecipient({ owner: { id: row.id } }, cfg.corpId, known);
        if (account) ids.add(account);
        const body = '今天 ' + row.automaticallyCounted + ' 位客户已自动统计，' +
          (row.needsConfirmation ? row.needsConfirmation + ' 项待你确认。' : '可以直接提交。');
        enqueue(db, 'daily-review', key, date, ids.size === 1 ? [...ids][0] : '', body, at);
      }
    }
    if (overdueDailyRows && cfg.autoUpload && managers(cfg).length && elapsed >= cfg.autoUploadAt) {
      const yesterday = businessDate(at - day);
      if (hasNotice.get('overdue', 'daily:team', yesterday)) return;
      const rows = overdueDailyRows(at);
      if (!rows.length) return;
      const body = ['昨日日报还有 ' + rows.length + ' 位销售待确认。', ...rows.slice(0, 12)
        .map(row => String(row.name).slice(0, 24) + '昨日日报待确认 ' + row.needsConfirmation + ' 项')].join('\n');
      for (const id of managers(cfg)) enqueue(db, 'overdue', 'daily:team', yesterday, id, body, at);
    }
  }

  function plan(db, at, cfg, leads) {
    const date = businessDate(at);
    const known = knownMembers(cfg.corpId);
    const recipients = new Map(leads.map(lead => [lead.id, leadRecipient(lead, cfg.corpId, known)]));
    const hasCollectionNotice = db.prepare("SELECT 1 FROM wecom_notifications WHERE type = 'collection-stale' AND lead = ? AND batch = ?");
    const employees = collectionEmployees();
    for (const employee of employees) {
      const key = collectionKey(employee);
      if (employee.freshness !== 'stale' || hasCollectionNotice.get(key, date)) continue;
      const recipient = employeeRecipient(employee, cfg.corpId, known);
      enqueue(db, 'collection-stale', key, date, recipient,
        '工作时段已超过两小时没有成功采集。请检查电脑企微登录、办公室网络和同事版 Harness。', at);
    }
    for (const lead of leads) {
      if (!lead.wecom || !lead.owner) continue;
      const recipient = recipients.get(lead.id);
      // Import and handoff events are durable, including a crash after persisting the lead.
      const events = (lead.events || []).filter(event => event.wecomNotice);
      for (const event of events) {
        const notice = event.wecomNotice;
        if (notice.type === 'assigned' && lead.wecom.backfill) continue;
        const receiver = notice.recipient ?? (directory ? directory.byWeCom(cfg.corpId, notice.memberId) : notice.memberId);
        enqueue(db, notice.type, lead.id, event.id, receiver,
          `${String(lead.name).slice(0, 80)} · ${labels[notice.type]}，请查看客户卡。`, at);
      }
      // One escalation for the customer's first-response window, including a restart across days.
      if (timeoutEligible(lead, at, cfg)) {
        const batch = lead.enteredAt;
        const body = `${String(lead.name).slice(0, 80)} · 已超过 ${cfg.threshold / minute} 分钟未首响（负责人：${String(lead.owner.name).slice(0, 40)}）。`;
        for (const id of new Set([recipient, ...managers(cfg)])) enqueue(db, 'first-response', lead.id, batch, id, body, at);
      }
    }
    if (lastDailyPlanMinute !== Math.floor(at / minute)) {
      planDailyNotices(db, at, cfg, leads, recipients, employees, known);
    }
    if (at < businessDayStart(at) + cfg.digestAt) return;
    const dailyLeads = leads.filter(includeDailyLead);
    const report = makeDailyReport(dailyLeads, peopleFor(dailyLeads), new Date(at).toISOString());
    const leadById = new Map(dailyLeads.map(lead => [lead.id, lead]));
    const groups = Map.groupBy(report.pending, row => leadById.get(row.id)?.owner?.id);
    const lines = rows => {
      const listed = rows.slice(0, 12).map(row => `${row.overdue ? '逾期' : '到期'} · ${String(row.name).slice(0, 24)} ${row.nextAt}`);
      return [`共 ${rows.length} 位客户，请在工作台查看跟进计划。`, ...listed].join('\n');
    };
    for (const [owner, rows] of groups) {
      const ids = [...new Set(rows.map(row => recipients.get(row.id)).filter(Boolean))];
      const batchKey = 'owner:' + owner;
      if (!db.prepare("SELECT 1 FROM wecom_notifications WHERE type = 'due' AND lead = ? AND batch = ?").get(batchKey, date)) {
        enqueue(db, 'due', batchKey, date, ids.length === 1 ? ids[0] : '', lines(rows), at);
      }
    }
    const overdue = report.pending.filter(row => row.overdue);
    if (overdue.length) for (const id of managers(cfg)) enqueue(db, 'overdue', 'team', date, id, lines(overdue), at);
  }

  async function tick(stopped = () => false) {
    if (busy || stopped()) return;
    busy = true;
    let db;
    try {
      const cfg = settings(readConfig());
      const at = now();
      const leads = loadLeads();
      db = open();
      db.exec('BEGIN IMMEDIATE');
      plan(db, at, cfg, leads);
      db.exec('COMMIT');
      lastDailyPlanMinute = Math.floor(at / minute);
      const due = db.prepare('SELECT * FROM wecom_notifications WHERE next_at <= ? ORDER BY next_at, rowid').all(at);
      const update = db.prepare(`UPDATE wecom_notifications SET status = ?, reason = ?, attempts = ?, next_at = ?, updated = ?
        WHERE type = ? AND lead = ? AND batch = ? AND recipient = ?`);
      const claim = db.prepare(`UPDATE wecom_notifications SET status = 'failed', reason = '发送结果未确认，已停止自动重试',
        next_at = NULL, attempts = attempts + 1, updated = ?
        WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at = ? AND attempts = ?`);
      for (const row of due) {
        if (stopped()) break;
        const key = [row.type, row.lead, row.batch, row.recipient];
        const time = now();
        if (row.type === 'daily-review' && row.batch !== businessDate(time)) {
          update.run('skipped', '业务日已结束', row.attempts, null, time, ...key);
          continue;
        } else if (row.type === 'collection-stale') {
          const employee = collectionEmployees().find(item => collectionKey(item) === row.lead);
          const reason = row.batch !== businessDate(time) || employee?.freshness !== 'stale' ? '采集或工作时段已变化'
            : employeeRecipient(employee, cfg.corpId, knownMembers(cfg.corpId)) !== row.recipient ? '收件人已变化' : '';
          if (reason) {
            db.prepare(`UPDATE wecom_notifications SET status = 'skipped', reason = ?, next_at = NULL, updated = ?
              WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at = ? AND attempts = ?`)
              .run(reason, time, ...key, row.next_at, row.attempts);
            continue;
          }
        } else if (row.type === 'first-response') {
          const lead = loadLeads().find(item => item.id === row.lead);
          if (!workingState(lead?.enteredAt, time, cfg).working && lead) continue;
          const receiver = leadRecipient(lead, cfg.corpId, knownMembers(cfg.corpId));
          const reason = !timeoutEligible(lead, time, cfg) ? '客户已首响或状态已变化'
            : row.recipient !== receiver && !managers(cfg).includes(row.recipient) ? '收件人已变化' : '';
          if (reason) {
            db.prepare(`UPDATE wecom_notifications SET status = 'skipped', reason = ?, next_at = NULL, updated = ?
              WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at = ? AND attempts = ?`)
              .run(reason, time, ...key, row.next_at, row.attempts);
            continue;
          }
        }
        if (!cfg.enabled) {
          db.prepare(`UPDATE wecom_notifications SET status = 'dry-run', reason = '', next_at = NULL, updated = ?
            WHERE type = ? AND lead = ? AND batch = ? AND recipient = ? AND next_at = ? AND attempts = ?`)
            .run(time, ...key, row.next_at, row.attempts);
          continue;
        }
        if (!claim.run(time, ...key, row.next_at, row.attempts).changes) continue;
        try {
          await send(row, cfg);
          update.run('sent', '', row.attempts + 1, null, now(), ...key);
        } catch (error) {
          const delay = error.retryable && retryDelays[row.attempts];
          const reason = error.message + (error.unknown ? '；送达结果待核对' : '');
          update.run('failed', reason, row.attempts + 1, delay ? now() + delay : null, now(), ...key);
        }
      }
    } finally {
      db?.close();
      busy = false;
    }
  }

  function status() {
    let recent = [];
    if (existsSync(filename)) {
      const db = new DatabaseSync(filename, { readOnly: true });
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'wecom_notifications'").get()) {
          recent = db.prepare(`SELECT type, lead, batch, recipient, status, reason, attempts, updated
            FROM wecom_notifications ORDER BY updated DESC, rowid DESC LIMIT 20`).all()
            .map(row => ({ ...row, label: labels[row.type] }));
        }
      } finally { db.close(); }
    }
    return { enabled: settings(readConfig()).enabled, recent };
  }

  return { tick, status };
}
