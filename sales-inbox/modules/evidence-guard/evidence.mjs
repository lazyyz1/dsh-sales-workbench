import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { immediate } from '../../store/schema.mjs';
import { DEFAULT_LIMITS, EVIDENCE_COVERAGE, EVIDENCE_SOURCES, MOBILE_ERROR_CODES,
  isWeComCustomerId, validWeComId, weComCustomerId } from '../shared/contracts.mjs';

const [covered, partial, none] = EVIDENCE_COVERAGE;
const overlapWindowMs = 24 * 60 * 60 * 1000;
const scope = 'tenant_key=? AND corp_id=? AND customer_id=?';
const active = scope + ' AND revoked_at IS NULL';
const ordering = ' ORDER BY occurred_at DESC, id DESC';
const columns = `id, tenant_key AS tenantKey, corp_id AS corpId, customer_id AS customerId,
  external_userid AS externalUserid, owner_userid AS ownerUserid, direction, msg_type AS msgType,
  content, media_ref AS mediaRef, source, native_id AS nativeId, batch_id AS batchId, version,
  revoked_at AS revokedAt, confidence, occurred_at AS occurredAt, observed_at AS observedAt`;
const hasText = value => typeof value === 'string' && value.trim().length > 0;

export function ensureEvidenceSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS evidence_messages (
    id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    external_userid TEXT, owner_userid TEXT,
    direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing','unknown')),
    msg_type TEXT NOT NULL DEFAULT 'text', content TEXT NOT NULL, media_ref TEXT,
    source TEXT NOT NULL CHECK(source IN (${EVIDENCE_SOURCES.map(s => "'" + s + "'").join(',')})),
    native_id TEXT, batch_id TEXT, version INTEGER NOT NULL DEFAULT 1, revoked_at TEXT, confidence REAL,
    occurred_at TEXT NOT NULL, observed_at TEXT NOT NULL, text_fingerprint TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ev_corp_cust_time ON evidence_messages(corp_id, customer_id, occurred_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ev_native ON evidence_messages(corp_id, source, native_id);
  CREATE INDEX IF NOT EXISTS idx_ev_batch ON evidence_messages(batch_id);
  CREATE INDEX IF NOT EXISTS idx_ev_overlap ON evidence_messages
    (tenant_key, corp_id, customer_id, direction, text_fingerprint, observed_at)
    WHERE source='screenshot_vlm' AND revoked_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_ev_archive ON evidence_messages(tenant_key, corp_id, customer_id)
    WHERE source='wecom_archive' AND revoked_at IS NULL;
  CREATE TABLE IF NOT EXISTS pending_screenshot_batches (
    batch_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, binding_id TEXT, tenant_key TEXT NOT NULL,
    corp_id TEXT NOT NULL, customer_id TEXT NOT NULL, partner_title TEXT, customer_name TEXT,
    mismatch_reason TEXT NOT NULL, payload_json TEXT NOT NULL, media_refs_json TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, confirmed_at INTEGER
  );`);
}

export function checkEvidenceScope(tenantKey, corpId, customerId) {
  if (!hasText(tenantKey) || !validWeComId(corpId) || !isWeComCustomerId(customerId)) {
    throw new RequestError(400, '无效的证据归属');
  }
}

function timestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new RequestError(400, '无效的证据时间');
  return date.toISOString();
}

function cursorKey(cursor) {
  try {
    const { occurredAt, id } = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (hasText(id) && timestamp(occurredAt) === occurredAt) return [occurredAt, id];
  } catch { /* Report malformed cursors consistently. */ }
  throw new RequestError(400, '无效的证据分页游标');
}

export function createEvidenceStore(db, { now = Date.now } = {}) {
  ensureEvidenceSchema(db);
  const sql = statement => db.prepare(statement);
  const native = sql(`SELECT tenant_key, customer_id, version FROM evidence_messages
    WHERE corp_id=? AND source=? AND native_id=? ORDER BY version DESC LIMIT 1`);
  const revokeNative = sql(`UPDATE evidence_messages SET revoked_at=?
    WHERE tenant_key=? AND corp_id=? AND source=? AND native_id=? AND revoked_at IS NULL`);
  const overlap = sql(`SELECT 1 FROM evidence_messages WHERE ${active} AND source='screenshot_vlm'
    AND direction=? AND text_fingerprint=? AND observed_at BETWEEN ? AND ? LIMIT 1`);
  const insert = sql(`INSERT INTO evidence_messages (id, tenant_key, corp_id, customer_id, external_userid,
    owner_userid, direction, msg_type, content, media_ref, source, native_id, batch_id, version,
    confidence, occurred_at, observed_at, text_fingerprint) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  function write(rows) {
    const ids = [];
    const at = timestamp(now());
    const windowStart = timestamp(Date.parse(at) - overlapWindowMs);
    for (const row of rows) {
      const { tenantKey, corpId, customerId, source, direction = 'unknown', content,
        version = 1, nativeId = null, batchId = null, externalUserid = null } = row;
      checkEvidenceScope(tenantKey, corpId, customerId);
      if (!EVIDENCE_SOURCES.includes(source) || typeof content !== 'string' ||
          !Number.isSafeInteger(version) || version < 1 || (nativeId !== null && !hasText(nativeId)) ||
          (externalUserid !== null && (!validWeComId(externalUserid) || weComCustomerId(corpId, externalUserid) !== customerId))) {
        throw new RequestError(400, '无效的证据消息');
      }
      const previous = nativeId && native.get(corpId, source, nativeId);
      if (previous && (previous.tenant_key !== tenantKey || previous.customer_id !== customerId)) {
        throw new RequestError(403, '原生证据归属不一致', { code: MOBILE_ERROR_CODES.FORBIDDEN_SCOPE });
      }
      if (previous && previous.version >= version) continue;
      const observedAt = timestamp(row.observedAt ?? at);
      let fingerprint = null;
      if (source === 'screenshot_vlm' && hasText(content)) {
        const normalized = content.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
        fingerprint = createHash('sha256').update(normalized).digest('hex');
        // A pending batch may be confirmed after a more recently observed overlapping batch.
        if (!previous && overlap.get(tenantKey, corpId, customerId, direction, fingerprint, windowStart, at)) continue;
      }
      if (previous) revokeNative.run(at, tenantKey, corpId, source, nativeId);
      const id = row.id ?? randomUUID();
      if (!hasText(id)) throw new RequestError(400, '无效的证据 ID');
      insert.run(id, tenantKey, corpId, customerId, externalUserid, row.ownerUserid ?? null,
        direction, row.msgType ?? 'text', content, row.mediaRef ?? null, source, nativeId, batchId, version,
        row.confidence ?? null, timestamp(row.occurredAt ?? observedAt), observedAt, fingerprint);
      ids.push(id);
    }
    return { inserted: ids.length, deduped: rows.length - ids.length, ids };
  }

  const selectActive = `SELECT ${columns} FROM evidence_messages WHERE ${active}`;
  const firstPage = sql(selectActive + ordering + ' LIMIT ?');
  const nextPage = sql(selectActive + ' AND (occurred_at, id) < (?, ?)' + ordering + ' LIMIT ?');
  const archive = sql(`SELECT 1 FROM evidence_messages WHERE ${active} AND source='wecom_archive' LIMIT 1`);

  function listForCustomer({ tenantKey, corpId, customerId, cursor, limit = DEFAULT_LIMITS.evidencePageSize }) {
    checkEvidenceScope(tenantKey, corpId, customerId);
    const size = Math.max(1, Math.min(DEFAULT_LIMITS.evidenceMaxPageSize, Math.trunc(limit) || 1));
    const key = [tenantKey, corpId, customerId];
    const after = cursor == null ? null : cursorKey(cursor);
    // The page and its customer-wide summary must see the same committed revisions.
    const ownSnapshot = !db.isTransaction;
    if (ownSnapshot) db.exec('BEGIN');
    try {
      const messages = after ? nextPage.all(...key, ...after, size + 1) : firstPage.all(...key, size + 1);
      const latestActive = (after ? firstPage.get(...key, 1) : messages[0]) ?? null;
      const coverage = latestActive ? (archive.get(...key) ? covered : partial) : none;
      let nextCursor = null;
      if (messages.length > size) {
        messages.pop();
        const { occurredAt, id } = messages.at(-1);
        nextCursor = Buffer.from(JSON.stringify({ occurredAt, id })).toString('base64url');
      }
      return { messages, nextCursor, coverage, latestActive };
    } finally {
      if (ownSnapshot) db.exec('END');
    }
  }

  function checkRevocation(tenantKey, corpId, key) {
    if (!hasText(tenantKey) || !validWeComId(corpId) || !hasText(key)) throw new RequestError(400, '无效的证据撤销范围');
  }

  return {
    // Confirmation already holds BEGIN IMMEDIATE and owns rollback for both writes.
    appendMessages: rows => db.isTransaction ? write(rows) : immediate(db, () => write(rows)),
    revokeByNativeId({ tenantKey, corpId, source, nativeId }) {
      checkRevocation(tenantKey, corpId, nativeId);
      if (!EVIDENCE_SOURCES.includes(source)) throw new RequestError(400, '无效的证据来源');
      return revokeNative.run(timestamp(now()), tenantKey, corpId, source, nativeId).changes;
    },
    revokeByBatchId({ tenantKey, corpId, batchId }) {
      checkRevocation(tenantKey, corpId, batchId);
      return sql(`UPDATE evidence_messages SET revoked_at=?
        WHERE tenant_key=? AND corp_id=? AND batch_id=? AND revoked_at IS NULL`)
        .run(timestamp(now()), tenantKey, corpId, batchId).changes;
    },
    listForCustomer,
    getConfirmedBatch({ tenantKey, corpId, customerId, batchId }) {
      checkEvidenceScope(tenantKey, corpId, customerId);
      if (!hasText(batchId)) throw new RequestError(400, '无效的证据批次');
      const messages = sql(selectActive + ' AND batch_id=? ORDER BY occurred_at, id')
        .all(tenantKey, corpId, customerId, batchId);
      return messages.length ? messages : null;
    },
  };
}
