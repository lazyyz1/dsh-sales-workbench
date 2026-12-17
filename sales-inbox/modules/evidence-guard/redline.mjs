import { createAlertDelivery, ensureAlertDelivery } from './alert-delivery.mjs';
import { randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { actorId, assertActorCurrent, can, canAccessOwner } from '../../platform/authorization.mjs';
import { immediate } from '../../store/schema.mjs';
import { REDLINE_ACTIONS, REDLINE_CATEGORIES, REDLINE_LEVELS } from '../shared/contracts.mjs';

const levelRank = "CASE level WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END";

export function ensureRedlineSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS redline_alerts (
    id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    owner_id TEXT, level TEXT NOT NULL, category TEXT NOT NULL, evidence_id TEXT NOT NULL,
    evidence_version INTEGER NOT NULL DEFAULT 1, quote_redacted TEXT NOT NULL, reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', version INTEGER NOT NULL DEFAULT 1, resolved_by TEXT,
    resolved_action TEXT, resolved_note TEXT, resolved_at TEXT, card_message_id TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS redline_status ON redline_alerts(tenant_key,status,created_at DESC);
  CREATE INDEX IF NOT EXISTS redline_priority_page ON redline_alerts(tenant_key,status,(${levelRank}),created_at DESC,id);
  CREATE TABLE IF NOT EXISTS redline_alert_cards (
    alert_id TEXT NOT NULL REFERENCES redline_alerts(id), open_id TEXT NOT NULL,
    message_id TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY(alert_id,open_id)
  );
  CREATE TABLE IF NOT EXISTS redline_pending_scans (
    tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL, owner_id TEXT,
    evidence_id TEXT NOT NULL, evidence_version INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, next_retry_at INTEGER NOT NULL DEFAULT 0, last_error TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(tenant_key,evidence_id,evidence_version)
  );
  CREATE INDEX IF NOT EXISTS redline_scans_due ON redline_pending_scans(status,next_retry_at);
  CREATE UNIQUE INDEX IF NOT EXISTS redline_evidence ON redline_alerts(tenant_key,evidence_id,evidence_version,category);`);
  ensureAlertDelivery(db, 'redline_alerts');
}

// Keep the deadline and result in one clause. Mastery and doubling are measurable endpoints.
const number = String.raw`(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百千万]+)`;
const duration = String.raw`(?<![\d.一二两三四五六七八九十百千万])` + number + String.raw`[ \t]*(?:天|周|个月|月|年)`;
const resultGap = String.raw`(?:(?!不|未|没|无法|禁止|拒绝)[\p{Script=Han} \t]){0,12}?`;
const amount = String.raw`[ \t]*(?:百分之)?` + number + String.raw`(?:[ \t]*(?:%|倍|人|名|元|万))?`;
const outcome = new RegExp(duration + resultGap +
  '(?:翻倍|翻番|学会|(?:提升|增长|招到|招满|招生|回本|赚)(?:业绩|收益|收入|率)?(?:达到|达|到|至少|超过)?' + amount + ')', 'gu');

// Match only the risk phrase. Surrounding conversation and personal handles never enter the alert.
const rules = [
  ['P0', 'private_contact', /(?:加|添加|搜)(?:一下|下)?(?:我(?:的)?|本人)?(?:个人|私人)?(?:微信|私微)|(?:我的?|个人|私人)微信(?:号|是|[:：])|(?:加我|联系我|打我(?:电话)?|手机号(?:码)?|我的电话|电话联系)[\s:：是为]*1[3-9]\d{9}(?!\d)|(?<!\d)1[3-9]\d{9}(?!\d)[\s,，]*(?:加我|联系我)/gu],
  ['P0', 'private_payment', /扫我(?:的)?微信收款|(?:个人|私人)(?:收款(?:二维)?码|(?:支付宝|微信)(?:收款|转账)|银行卡(?:号)?)|(?:转(?:账)?(?:到|给)|打到)(?:我的?|本人)(?:个人|私人)?(?:支付宝|微信|银行卡)|收款(?:二维)?码|(?:我的(?:银行)?卡号|转到卡号)[\s:：是为]*(?:\d[ -]?){12,18}\d(?!\d)/gu],
  ['P0', 'illegal_promise', /保证(?:通过|招生|招满|业绩|效果|结果|收益|赚钱|回本|有效|学会|拿证|就业)|(?<!打)包(?:过(?!来|去)|招生|招满|回本|学会|就业|拿证|有效|满意)|稳赚(?:不赔)?|(?:百分百|(?<![\d.])100\s*%)\s*(?:有效|成功|招满|回本|提升|满意|通过)|(?<![\d.])100\s*%\s*(?:退款|拿结果)|无效(?:全额)?退款|(?<!确)保本(?:保收益)?/gu],
  ['P0', 'outcome_promise', outcome],
  ['P1', 'ad_absolute', /最(?:好(?!是|先|能|在|还是|别|不要|您|你|的(?:办法|方式|时间|时机|做法))|佳|强|优|低价|便宜|专业|权威|有效|先进|全|快见效)|(?:全网|全国|行业|业内|国内)第一|第一品牌|(?<![a-z0-9_])(?:no\.?1|top1)(?![a-z0-9_])|唯一(?!的方式|的?联系)|首选(?!的?时间|哪|什么|几)|顶级|史上最|国家级(?![^。！？!?\n]*证书考试)|绝对(?:有效|保证|没问题)/giu],
  ['P1', 'service_attitude', /傻[逼比叉]|蠢货|白痴|废物(?!利用|回收|处理)|脑残|滚蛋/gu],
];

export function scanTextRedlines(rawText) {
  const text = typeof rawText === 'string' ? rawText.normalize('NFKC') : '';
  const hits = [];
  for (const [level, category, pattern] of rules) {
    const match = text.matchAll(pattern).find(hit => {
      const prefix = text.slice(Math.max(0, hit.index - 64), hit.index);
      if (category === 'outcome_promise' && /(?:过去|此前|上个|最近|近)\s*$/u.test(prefix)) return false;
      if (['illegal_promise', 'outcome_promise', 'ad_absolute'].includes(category) &&
          /(?:并非|不是|无法)\s*(?:保证|承诺|宣传)?\s*$/u.test(prefix)) return false;
      return !/(?:不|不会|不能|不许|不要|不得|切勿|严禁|禁止|拒绝)\s*(?:(?:向|对|跟|给)(?:任何)?(?:客户|学员)|销售人员|销售|客服|以任何形式|向外|宣传|声称|说|承诺|保证|使用|提供|发送|引导|扫描|扫|所谓的|的|\s)*$/u.test(prefix);
    });
    if (!match) continue;
    const quoteRedacted = match[0].replace(/\d(?:[ -]?\d){10,18}/g, value => {
      const digits = value.replace(/\D/g, '');
      return digits.slice(0, 3) + '****' + digits.slice(-4);
    });
    hits.push({ level, category, reason: REDLINE_CATEGORIES[category], quoteRedacted });
  }
  return { hits };
}

const fields = `id, tenant_key AS tenantKey, corp_id AS corpId, customer_id AS customerId, owner_id AS ownerId,
  level, category, evidence_id AS evidenceId, evidence_version AS evidenceVersion, quote_redacted AS quoteRedacted,
  reason, status, version, resolved_by AS resolvedBy, resolved_action AS resolvedAction, resolved_note AS resolvedNote,
  resolved_at AS resolvedAt, card_message_id AS cardMessageId, created_at AS createdAt,
  delivery_status AS deliveryStatus, delivery_error AS deliveryError, delivered_at AS deliveredAt,
  delivery_message_id AS deliveryMessageId, delivery_attempts AS deliveryAttempts, next_retry_at AS nextRetryAt`;
const present = value => typeof value === 'string' && value.trim().length > 0;
const revoked = row => row.revokedAt != null || row.revoked_at != null || row.revoked || row.status === 'revoked';
const stale = () => new RequestError(409, '证据已撤销或版本已变化', { code: 'EVIDENCE_REVOKED' });
const forbidden = () => new RequestError(403, '无权处理该红线告警', { code: 'FORBIDDEN_SCOPE' });
const statuses = { confirm: 'confirmed', dismiss: 'dismissed', remediate: 'remediated' };

function decodeCursor(cursor) {
  const invalid = new RequestError(400, '红线列表游标无效', { code: 'CURSOR_INVALID' });
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid;
  const buffer = Buffer.from(cursor, 'base64url');
  if (buffer.toString('base64url') !== cursor) throw invalid;
  let key;
  try { key = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); }
  catch { throw invalid; }
  if (!Array.isArray(key) || key.length !== 3 || !Number.isInteger(key[0]) ||
      key[0] < 0 || key[0] >= REDLINE_LEVELS.length || !present(key[1]) ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(key[1]) ||
      !Number.isFinite(Date.parse(key[1])) || !present(key[2])) throw invalid;
  return key;
}

export function createRedlineService(db, { evidenceStore, resolveOwnerId, reviewOwnerForCard, canResolve = canAccessOwner, now = Date.now, onAlertCreated, onAlert = onAlertCreated, onResolve, afterCommit } = {}) {
  if (typeof evidenceStore?.getActiveEvidenceById !== 'function') throw new TypeError('Redline service requires an active evidence store');
  ensureRedlineSchema(db);
  const byId = db.prepare('SELECT ' + fields + ' FROM redline_alerts WHERE id=?');
  const cardRows = db.prepare('SELECT open_id AS openId, message_id AS messageId FROM redline_alert_cards WHERE alert_id=? ORDER BY rowid');
  const directory = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='people'").get();
  const reviewerName = directory && db.prepare('SELECT name FROM people WHERE feishu_tenant=? AND id=?');
  function forCard(row) {
    if (!row.resolvedBy || !reviewerName) return row;
    return { ...row, resolvedByName: reviewerName.get(row.tenantKey, row.resolvedBy)?.name };
  }
  const cardStore = {
    list: id => cardRows.all(id),
    record(id, openId, messageId) {
      return immediate(db, () => {
        db.prepare(`INSERT INTO redline_alert_cards(alert_id,open_id,message_id,sent_at) VALUES (?,?,?,?)
          ON CONFLICT(alert_id,open_id) DO NOTHING`).run(id, openId, messageId, now());
        db.prepare(`UPDATE redline_alerts SET card_message_id=? WHERE id=? AND coalesce(card_message_id,'')=''`)
          .run(messageId, id);
        return forCard(byId.get(id));
      });
    },
  };
  const delivery = createAlertDelivery(db, 'redline_alerts', { now, loadAlert: id => byId.get(id),
    onAlert: onAlert && (alert => onAlert(alert, cardStore)) });
  const select = db.prepare('SELECT ' + fields + ' FROM redline_alerts WHERE tenant_key=? AND id=?');
  const insert = db.prepare(`INSERT INTO redline_alerts(id, tenant_key, corp_id, customer_id, owner_id, level,
    category, evidence_id, evidence_version, quote_redacted, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tenant_key,evidence_id,evidence_version,category) DO NOTHING`);
  function requireReviewer(actor, tenantKey) {
    assertActorCurrent(actor);
    if (!present(tenantKey) || actor?.tenantId !== tenantKey || !can(actor, 'quality:review')) throw forbidden();
  }
  function currentEvidence({ tenantKey, corpId, customerId, evidenceId, evidenceVersion }) {
    return evidenceStore.getActiveEvidenceById({ tenantId: tenantKey, corpId, customerId, id: evidenceId, version: evidenceVersion }, db);
  }
  const due = "status IN ('pending','failed') AND next_retry_at<=?";
  function enqueuePendingScan({ tenantKey, corpId, customerId, ownerId, evidenceId, evidenceVersion = 1 }, externalDb = db) {
    const at = now();
    const enqueue = () => externalDb.prepare(`INSERT OR IGNORE INTO redline_pending_scans
      (tenant_key,corp_id,customer_id,owner_id,evidence_id,evidence_version,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(tenantKey, corpId, customerId, ownerId ?? null, evidenceId, evidenceVersion, at, at);
    return externalDb.isTransaction ? enqueue() : immediate(externalDb, enqueue);
  }
  function drainPendingScans({ limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1) return;
    const candidates = db.prepare('SELECT rowid FROM redline_pending_scans WHERE ' + due +
      ' ORDER BY next_retry_at,rowid LIMIT ?').all(now(), limit);
    for (const { rowid } of candidates) {
      try {
        const alerts = immediate(db, () => {
          const row = db.prepare('SELECT * FROM redline_pending_scans WHERE rowid=? AND ' + due).get(rowid, now());
          if (!row) return [];
          const scope = { tenantKey: row.tenant_key, corpId: row.corp_id, customerId: row.customer_id };
          const evidence = currentEvidence({ ...scope, evidenceId: row.evidence_id, evidenceVersion: row.evidence_version });
          let ownerId = row.owner_id;
          let created = [];
          if (evidence) {
            if (!present(ownerId)) ownerId = resolveOwnerId?.(db, scope);
            if (!present(ownerId)) throw new Error('Missing customer owner');
            created = scanAndCreate({ ...scope, ownerId, evidence });
          }
          db.prepare('UPDATE redline_pending_scans SET status=?,owner_id=?,updated_at=?,last_error=NULL,next_retry_at=0 WHERE rowid=?')
            .run(evidence ? 'done' : 'skipped', ownerId ?? null, now(), rowid);
          return created;
        });
        for (const alert of alerts) delivery.deliver(alert.id);
      } catch (error) {
        const at = now();
        db.prepare(`UPDATE redline_pending_scans SET status='failed',last_error=?,updated_at=?,
          next_retry_at=? + min(3600000,30000 * (1 << min(attempts,7))),attempts=attempts+1 WHERE rowid=? AND ${due}`)
          .run(String(error.message).slice(0,512), at, at, rowid, at);
      }
    }
  }

  function scanAndCreate({ tenantKey, corpId, customerId, ownerId = null, evidence }) {
    if (evidence?.direction !== 'outgoing' || revoked(evidence)) return [];
    if (![tenantKey, corpId, customerId, evidence.id].every(present)) throw new RequestError(400, '缺少证据归属');
    if (Object.entries({ tenantKey, corpId, customerId }).some(([key, value]) => evidence[key] != null && evidence[key] !== value))
      throw forbidden();
    const version = evidence.version ?? 1;
    if (!Number.isSafeInteger(version) || version < 1) throw new RequestError(400, '证据版本有误');
    const scan = () => {
      const source = currentEvidence({ tenantKey, corpId, customerId, evidenceId: evidence.id, evidenceVersion: version });
      if (!source || revoked(source) || source.direction !== 'outgoing' || (source.version ?? 1) !== version) return [];
      const { hits } = scanTextRedlines(source.content);
      const alerts = [];
      for (const hit of hits) {
        const id = randomUUID();
        if (insert.run(id, tenantKey, corpId, customerId, ownerId, hit.level, hit.category, evidence.id,
          version, hit.quoteRedacted, hit.reason, new Date(now()).toISOString()).changes) alerts.push(select.get(tenantKey, id));
      }
      return alerts;
    };
    const created = db.isTransaction ? scan() : immediate(db, scan);
    for (const alert of created) delivery.deliver(alert.id);
    return created;
  }
  return {
    scanAndCreate, enqueuePendingScan, drainPendingScans, retryPendingAlerts: delivery.retryPendingAlerts,
    attachCardMessage(alertId, messageId) {
      if (!present(messageId)) throw new RequestError(400, '缺少卡片标识');
      return db.prepare(`UPDATE redline_alerts SET card_message_id=?,delivery_message_id=?,delivery_status='sent',
        delivered_at=coalesce(delivered_at,?),delivery_error=NULL,next_retry_at=0,delivery_token=NULL,delivery_lease_until=NULL
        WHERE id=?`).run(messageId, messageId, now(), alertId).changes;
    },
    listAlerts({ actor, tenantKey, status = 'open', limit = 50, level, category, ownerId, customerId, cursor, paged = false, canReadCustomer }) {
      requireReviewer(actor, tenantKey);
      const key = cursor === undefined ? null : decodeCursor(cursor);
      const where = ['tenant_key=?', 'status=?'];
      const params = [tenantKey, status];
      for (const [column, value] of [['category', category], ['owner_id', ownerId], ['customer_id', customerId]]) {
        if (value !== undefined) {
          where.push(column + '=?');
          params.push(value);
        }
      }
      const counts = { P0: 0, P1: 0, P2: 0 };
      if (paged) {
        const groups = db.prepare(`SELECT level, customer_id, corp_id, count(*) AS total FROM redline_alerts
          WHERE ${where.join(' AND ')} GROUP BY customer_id, corp_id, level`);
        for (const group of groups.iterate(...params)) {
          if (Object.hasOwn(counts, group.level) && (!canReadCustomer || canReadCustomer(group.customer_id, group.corp_id)))
            counts[group.level] += group.total;
        }
      }
      if (level !== undefined) {
        where.push('level=?');
        params.push(level);
      }
      if (key) {
        const [rank, createdAt, id] = key;
        where.push(`${levelRank} >= ? AND (${levelRank} > ? OR created_at < ? OR (created_at = ? AND id > ?))`);
        params.push(rank, rank, createdAt, createdAt, id);
      }
      const rows = db.prepare(`SELECT ${fields} FROM redline_alerts WHERE ${where.join(' AND ')}
        ORDER BY ${levelRank}, created_at DESC, id`);
      const result = [];
      let nextCursor = null;
      if (!Number.isSafeInteger(limit) || limit <= 0) return paged ? { items: [], nextCursor, counts } : [];
      const pageSize = Math.min(limit, 200);
      for (const row of rows.iterate(...params)) {
        if (canReadCustomer && !canReadCustomer(row.customerId, row.corpId)) continue;
        if (result.length === pageSize) {
          const last = result.at(-1);
          nextCursor = Buffer.from(JSON.stringify([REDLINE_LEVELS.indexOf(last.level), last.createdAt, last.id])).toString('base64url');
          break;
        }
        result.push(row);
        if (!paged && result.length === pageSize) break;
      }
      // 只批量查询本页可见告警的同租户员工，独立告警库可能没有员工目录。
      const names = new Map();
      if (result.length && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='people'").get()) {
        const ids = new Set(result.flatMap(row => [row.ownerId, row.resolvedBy]).filter(Boolean));
        const people = db.prepare('SELECT id,name FROM people WHERE feishu_tenant=? AND id IN (SELECT value FROM json_each(?))');
        for (const person of people.iterate(tenantKey, JSON.stringify([...ids]))) names.set(person.id, person.name);
      }
      const items = result.map(row => ({ ...row, ownerName: names.get(row.ownerId) ?? '', resolvedByName: names.get(row.resolvedBy) ?? '' }));
      return paged ? { items, nextCursor, counts } : items;
    },
    resolveAlert({ actor, tenantKey, alertId, expectedVersion, expectedEvidenceVersion, action, note = '', messageId }) {
      if (!REDLINE_ACTIONS.includes(action)) throw new RequestError(400, '红线处置操作有误');
      const resolve = () => {
        requireReviewer(actor, tenantKey);
        const row = select.get(tenantKey, alertId);
        if (!row) throw new RequestError(404, '未找到红线告警');
        const ownerId = messageId !== undefined && reviewOwnerForCard ? reviewOwnerForCard(row) : row.ownerId;
        // Mobile reviewers have already passed the customer read check. Keep the original card recipient scope.
        if ((messageId !== undefined && ((reviewOwnerForCard && !ownerId) || !canAccessOwner(actor, ownerId, 'quality:review'))) ||
            (canResolve !== canAccessOwner && canResolve(actor, ownerId, 'quality:review') !== true)) throw forbidden();
        if (messageId !== undefined && (!present(messageId) || (messageId !== row.cardMessageId &&
            !cardStore.list(alertId).some(card => card.messageId === messageId)))) throw forbidden();
        if (expectedEvidenceVersion !== row.evidenceVersion) throw stale();
        const evidence = currentEvidence(row);
        if (!evidence || revoked(evidence) || evidence.version !== row.evidenceVersion) throw stale();
        if (row.status !== 'open') throw new RequestError(409, '告警已处置', { code: 'ALREADY_RESOLVED' });
        if (row.version !== expectedVersion) throw new RequestError(409, '告警版本已变化', { code: 'VERSION_CONFLICT' });
        db.prepare(`UPDATE redline_alerts SET status=?, version=version+1, resolved_by=?, resolved_action=?,
          resolved_note=?, resolved_at=? WHERE tenant_key=? AND id=?`).run(statuses[action], actorId(actor), action,
          note, new Date(now()).toISOString(), tenantKey, alertId);
        return select.get(tenantKey, alertId);
      };
      // A Feishu click already owns the write transaction for its deduplication receipt.
      const outer = db.isTransaction;
      const resolved = outer ? resolve() : immediate(db, resolve);
      if (onResolve) {
        const cards = cardStore.list(alertId);
        const alert = forCard(resolved);
        const notify = () => Promise.resolve().then(() => onResolve(alert, cards)).catch(error => process.emitWarning(error));
        if (outer) afterCommit(notify);
        else notify();
      }
      return resolved;
    },
  };
}
