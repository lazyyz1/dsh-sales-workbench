import { createAlertDelivery, ensureAlertDelivery } from './alert-delivery.mjs';
import { randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { actorId, assertActorCurrent, can, canAccessOwner } from '../../platform/authorization.mjs';
import { immediate } from '../../store/schema.mjs';
import { REDLINE_ACTIONS } from '../shared/contracts.mjs';

export function ensureRedlineSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS redline_alerts (
    id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    owner_id TEXT, level TEXT NOT NULL, category TEXT NOT NULL, evidence_id TEXT NOT NULL,
    evidence_version INTEGER NOT NULL DEFAULT 1, quote_redacted TEXT NOT NULL, reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', version INTEGER NOT NULL DEFAULT 1, resolved_by TEXT,
    resolved_action TEXT, resolved_note TEXT, resolved_at TEXT, card_message_id TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS redline_status ON redline_alerts(tenant_key,status,created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS redline_evidence ON redline_alerts(tenant_key,evidence_id,evidence_version,category);`);
  ensureAlertDelivery(db, 'redline_alerts');
}

// Match only the risk phrase. Surrounding conversation and personal handles never enter the alert.
const rules = [
  ['P0', 'private_contact', '引导私下联系', /(?:加|添加|搜)(?:一下|下)?(?:我(?:的)?|本人)?(?:个人|私人)?(?:微信|私微)|(?:我的?|个人|私人)微信(?:号|是|[:：])|(?:加我|联系我|打我(?:电话)?|手机号(?:码)?|我的电话|电话联系)[\s:：是为]*1[3-9]\d{9}(?!\d)|(?<!\d)1[3-9]\d{9}(?!\d)[\s,，]*(?:加我|联系我)/gu],
  ['P0', 'private_payment', '引导向个人账户付款', /扫我(?:的)?微信收款|(?:个人|私人)(?:收款(?:二维)?码|(?:支付宝|微信)(?:收款|转账)|银行卡(?:号)?)|(?:转(?:账)?(?:到|给)|打到)(?:我的?|本人)(?:个人|私人)?(?:支付宝|微信|银行卡)|收款(?:二维)?码|(?:我的(?:银行)?卡号|转到卡号)[\s:：是为]*(?:\d[ -]?){12,18}\d(?!\d)/gu],
  ['P0', 'illegal_promise', '绝对化或违规承诺', /包过|保证通过|稳赚不赔|100\s*%\s*(?:退款|拿结果)|保本保收益/gu],
  ['P1', 'service_attitude', '辱骂或人身攻击', /傻[逼比叉]|蠢货|白痴|废物(?!利用|回收|处理)|脑残|滚蛋/gu],
];

export function scanTextRedlines(rawText) {
  const text = typeof rawText === 'string' ? rawText.normalize('NFKC') : '';
  const hits = [];
  for (const [level, category, reason, pattern] of rules) {
    const match = text.matchAll(pattern).find(hit =>
      !/(?:不|不会|不能|不许|不要|不得|切勿|严禁|禁止|拒绝)\s*(?:(?:向|对|跟|给)(?:任何)?(?:客户|学员)|销售人员|销售|客服|以任何形式|向外|宣传|声称|说|承诺|保证|使用|提供|发送|引导|扫描|扫|所谓的|的|\s)*$/u.test(text.slice(Math.max(0, hit.index - 64), hit.index)));
    if (!match) continue;
    const quoteRedacted = match[0].replace(/\d(?:[ -]?\d){10,18}/g, value => {
      const digits = value.replace(/\D/g, '');
      return digits.slice(0, 3) + '****' + digits.slice(-4);
    });
    hits.push({ level, category, reason, quoteRedacted });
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

export function createRedlineService(db, { evidenceStore, canResolve = canAccessOwner, now = Date.now, onAlertCreated, onAlert = onAlertCreated } = {}) {
  if (typeof evidenceStore?.getActiveEvidenceById !== 'function') throw new TypeError('Redline service requires an active evidence store');
  ensureRedlineSchema(db);
  const byId = db.prepare('SELECT ' + fields + ' FROM redline_alerts WHERE id=?');
  const delivery = createAlertDelivery(db, 'redline_alerts', { now, onAlert, loadAlert: id => byId.get(id) });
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
  return {
    retryPendingAlerts: delivery.retryPendingAlerts,
    scanAndCreate({ tenantKey, corpId, customerId, ownerId = null, evidence }) {
      if (evidence?.direction !== 'outgoing' || revoked(evidence)) return [];
      if (![tenantKey, corpId, customerId, evidence.id].every(present)) throw new RequestError(400, '缺少证据归属');
      if (Object.entries({ tenantKey, corpId, customerId }).some(([key, value]) => evidence[key] != null && evidence[key] !== value))
        throw forbidden();
      const version = evidence.version ?? 1;
      if (!Number.isSafeInteger(version) || version < 1) throw new RequestError(400, '证据版本有误');
      const created = immediate(db, () => {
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
      });
      for (const alert of created) delivery.deliver(alert.id);
      return created;
    },
    attachCardMessage(alertId, messageId) {
      if (!present(messageId)) throw new RequestError(400, '缺少卡片标识');
      return db.prepare(`UPDATE redline_alerts SET card_message_id=?,delivery_message_id=?,delivery_status='sent',
        delivered_at=coalesce(delivered_at,?),delivery_error=NULL,next_retry_at=0,delivery_token=NULL,delivery_lease_until=NULL
        WHERE id=?`).run(messageId, messageId, now(), alertId).changes;
    },
    listAlerts({ actor, tenantKey, status = 'open', limit = 50 }) {
      requireReviewer(actor, tenantKey);
      const rows = db.prepare('SELECT ' + fields + ' FROM redline_alerts WHERE tenant_key=? AND status=? ORDER BY created_at DESC,id');
      const result = [];
      if (!Number.isSafeInteger(limit) || limit <= 0) return result;
      for (const row of rows.iterate(tenantKey, status)) {
        if (canAccessOwner(actor, row.ownerId, 'quality:review')) result.push(row);
        if (result.length >= limit) break;
      }
      return result;
    },
    resolveAlert({ actor, tenantKey, alertId, expectedVersion, expectedEvidenceVersion, action, note = '', messageId }) {
      if (!REDLINE_ACTIONS.includes(action)) throw new RequestError(400, '红线处置操作有误');
      const resolve = () => {
        requireReviewer(actor, tenantKey);
        const row = select.get(tenantKey, alertId);
        if (!row) throw new RequestError(404, '未找到红线告警');
        if (!canAccessOwner(actor, row.ownerId, 'quality:review') ||
            (canResolve !== canAccessOwner && canResolve(actor, row.ownerId, 'quality:review') !== true)) throw forbidden();
        if (messageId !== undefined && (!present(messageId) || messageId !== row.cardMessageId)) throw forbidden();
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
      return db.isTransaction ? resolve() : immediate(db, resolve);
    },
  };
}
