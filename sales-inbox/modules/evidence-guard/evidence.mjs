import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { projectionValue } from '../../store/projection.mjs';
import { immediate } from '../../store/schema.mjs';
import { DEFAULT_LIMITS, EVIDENCE_COVERAGE, EVIDENCE_SOURCES, MOBILE_ERROR_CODES,
  isWeComCustomerId, normalizeBindingId, validWeComId, weComCustomerId } from '../shared/contracts.mjs';

const [covered, , none] = EVIDENCE_COVERAGE;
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
    occurred_at TEXT NOT NULL, observed_at TEXT NOT NULL, text_fingerprint TEXT, time_estimated INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ev_corp_cust_time ON evidence_messages(corp_id, customer_id, occurred_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ev_native ON evidence_messages(corp_id, source, native_id);
  CREATE INDEX IF NOT EXISTS idx_ev_batch ON evidence_messages(batch_id);
  CREATE INDEX IF NOT EXISTS idx_ev_overlap ON evidence_messages
    (tenant_key, corp_id, customer_id, direction, text_fingerprint, observed_at)
    WHERE source='screenshot_vlm' AND revoked_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_ev_archive ON evidence_messages(tenant_key, corp_id, customer_id)
    WHERE source='wecom_archive' AND revoked_at IS NULL;
  CREATE TABLE IF NOT EXISTS confirmed_screenshot_batches (
    batch_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL, committed_at INTEGER NOT NULL, revoked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS pending_screenshot_batches (
    batch_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, binding_id TEXT, tenant_key TEXT NOT NULL,
    corp_id TEXT NOT NULL, customer_id TEXT NOT NULL, partner_title TEXT, customer_name TEXT,
    mismatch_reason TEXT NOT NULL, payload_json TEXT NOT NULL, media_refs_json TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, confirmed_at INTEGER
  );`);
  const migrate = () => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('confirmed_screenshot_batches') WHERE name='revoked_at'").get())
      db.exec('ALTER TABLE confirmed_screenshot_batches ADD COLUMN revoked_at INTEGER');
    db.exec(`CREATE INDEX IF NOT EXISTS idx_active_screenshot_batches ON confirmed_screenshot_batches(tenant_id,corp_id,customer_id)
      WHERE revoked_at IS NULL`);
    for (const [table, column, definition] of [
      ['evidence_messages', 'time_estimated', 'INTEGER'],
      ['confirmed_screenshot_batches', 'person_id', "TEXT NOT NULL DEFAULT ''"],
      ['confirmed_screenshot_batches', 'binding_id', "TEXT NOT NULL DEFAULT ''"],
      ['confirmed_screenshot_batches', 'owner_id', 'TEXT'],
      ['pending_screenshot_batches', 'owner_id', 'TEXT'],
      ['pending_screenshot_batches', 'discarding_at', 'INTEGER'],
      ['pending_screenshot_batches', 'image_hashes_json', 'TEXT'],
    ]) {
      if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column))
        db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='evidence_native_state'").get()) return;
    db.exec(`CREATE TABLE IF NOT EXISTS evidence_native_state (
      tenant_id TEXT NOT NULL, corp_id TEXT NOT NULL, source TEXT NOT NULL, native_id TEXT NOT NULL,
      max_version INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER, updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_id,corp_id,source,native_id)
    );
    INSERT INTO evidence_native_state
      SELECT tenant_key,corp_id,source,native_id,version,
        CASE WHEN revoked_at IS NOT NULL THEN coalesce(round(unixepoch(revoked_at,'subsec')*1000),0) END,
        round(unixepoch('now','subsec')*1000)
      FROM (SELECT *, row_number() OVER (PARTITION BY tenant_key,corp_id,source,native_id
        ORDER BY version DESC,id DESC) AS revision FROM evidence_messages WHERE native_id IS NOT NULL)
      WHERE revision=1`);
  };
  if (db.isTransaction) migrate();
  else immediate(db, migrate);
}

function evidenceTenant({ tenantId, tenantKey }) {
  if (tenantId != null && tenantKey != null && tenantId !== tenantKey) {
    throw new RequestError(403, '证据租户不一致', { code: MOBILE_ERROR_CODES.FORBIDDEN_SCOPE });
  }
  return tenantId ?? tenantKey;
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

// Read projections also run against older, read-only workbenches before evidence schema creation.
export function readScreenshotMessages(db, tenant, corp, customer) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_messages'").get()) return [];
  const filter = `${active} AND source='screenshot_vlm' AND direction IN ('incoming','outgoing')`;
  const args = [tenant, corp, customer];
  const { count, latest } = db.prepare(`SELECT count(*) AS count,max(rowid) AS latest FROM evidence_messages WHERE ${filter}`).get(...args);
  return projectionValue([readScreenshotMessages, db, ...args, count, latest], () => {
    if (!count) return [];
    const hasEstimate = db.prepare("SELECT 1 FROM pragma_table_info('evidence_messages') WHERE name='time_estimated'").get();
    return db.prepare(`SELECT 'shot-' || id AS id, occurred_at AS at, observed_at AS observedAt, direction, content AS text,
      '截图' AS source, 'text' AS type, ${hasEstimate ? 'time_estimated' : 'NULL'} AS timeEstimated
      FROM evidence_messages WHERE ${filter} ORDER BY occurred_at, id`).all(...args)
      .map(row => ({ ...row, timeEstimated: Boolean(row.timeEstimated) }));
  });
}

export function lastScreenshotCommit(db, tenant, corp, customer) {
  const schema = projectionValue([lastScreenshotCommit, db, db.prepare('PRAGMA schema_version').get().schema_version], () =>
    db.prepare("SELECT name FROM pragma_table_info('confirmed_screenshot_batches')").all().map(row => row.name));
  if (!schema.length) return null;
  const activeBatch = schema.includes('revoked_at') ? ' AND revoked_at IS NULL' : '';
  return db.prepare(`SELECT max(committed_at) AS at FROM confirmed_screenshot_batches
    WHERE tenant_id=? AND corp_id=? AND customer_id=?` + activeBatch).get(tenant, corp, customer).at;
}

export function createEvidenceStore(db, { now = Date.now } = {}) {
  ensureEvidenceSchema(db);
  const sql = statement => db.prepare(statement);
  const native = sql(`SELECT tenant_key, customer_id, version FROM evidence_messages
    WHERE corp_id=? AND source=? AND native_id=? ORDER BY version DESC LIMIT 1`);
  const nativeState = sql('SELECT max_version, revoked_at FROM evidence_native_state WHERE tenant_id=? AND corp_id=? AND source=? AND native_id=?');
  const saveState = sql(`INSERT INTO evidence_native_state (tenant_id,corp_id,source,native_id,max_version,revoked_at,updated_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id,corp_id,source,native_id) DO UPDATE SET
    max_version=max(max_version,excluded.max_version), revoked_at=coalesce(revoked_at,excluded.revoked_at), updated_at=excluded.updated_at`);
  const revokeNative = sql(`UPDATE evidence_messages SET revoked_at=?
    WHERE tenant_key=? AND corp_id=? AND source=? AND native_id=? AND revoked_at IS NULL`);
  const overlap = sql(`SELECT id FROM evidence_messages WHERE ${active} AND source='screenshot_vlm'
    AND direction=? AND text_fingerprint=? AND observed_at BETWEEN ? AND ? LIMIT 1`);
  const insert = sql(`INSERT INTO evidence_messages (id, tenant_key, corp_id, customer_id, external_userid,
    owner_userid, direction, msg_type, content, media_ref, source, native_id, batch_id, version,
    confidence, occurred_at, observed_at, text_fingerprint, time_estimated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  function write(rows) {
    const ids = [], evidenceIds = [];
    let revoked = false;
    const at = timestamp(now());
    const windowStart = timestamp(Date.parse(at) - overlapWindowMs);
    for (const row of rows) {
      const tenantKey = evidenceTenant(row);
      const { corpId, customerId, source, direction = 'unknown', content,
        version = 1, nativeId = null, batchId = null, externalUserid = null } = row;
      checkEvidenceScope(tenantKey, corpId, customerId);
      if (!EVIDENCE_SOURCES.includes(source) || typeof content !== 'string' ||
          !Number.isSafeInteger(version) || version < 1 || (nativeId !== null && !hasText(nativeId)) ||
          (externalUserid !== null && (!validWeComId(externalUserid) || weComCustomerId(corpId, externalUserid) !== customerId))) {
        throw new RequestError(400, '无效的证据消息');
      }
      const state = nativeId && nativeState.get(tenantKey, corpId, source, nativeId);
      if (state?.revoked_at != null) {
        revoked = true;
        continue;
      }
      const previous = nativeId && native.get(corpId, source, nativeId);
      if (previous && (previous.tenant_key !== tenantKey || previous.customer_id !== customerId)) {
        throw new RequestError(403, '原生证据归属不一致', { code: MOBILE_ERROR_CODES.FORBIDDEN_SCOPE });
      }
      if (Math.max(state?.max_version ?? 0, previous?.version ?? 0) >= version) continue;
      const observedAt = timestamp(row.observedAt ?? at);
      let fingerprint = null;
      if (source === 'screenshot_vlm' && hasText(content)) {
        const normalized = content.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
        fingerprint = createHash('sha256').update(normalized).digest('hex');
        // A pending batch may be confirmed after a more recently observed overlapping batch.
        const existing = !previous && overlap.get(tenantKey, corpId, customerId, direction, fingerprint, windowStart, at);
        if (existing) {
          evidenceIds.push(existing.id);
          continue;
        }
      }
      if (previous) revokeNative.run(at, tenantKey, corpId, source, nativeId);
      const id = row.id ?? randomUUID();
      if (!hasText(id)) throw new RequestError(400, '无效的证据 ID');
      insert.run(id, tenantKey, corpId, customerId, externalUserid, row.ownerUserid ?? null,
        direction, row.msgType ?? 'text', content, row.mediaRef ?? null, source, nativeId, batchId, version,
        row.confidence ?? null, timestamp(row.occurredAt ?? observedAt), observedAt, fingerprint,
        source === 'screenshot_vlm' && row.timeEstimated ? 1 : 0);
      if (nativeId) saveState.run(tenantKey, corpId, source, nativeId, version, null, Date.parse(at));
      ids.push(id);
      evidenceIds.push(id);
    }
    return { inserted: ids.length, deduped: rows.length - ids.length, ids, evidenceIds, revoked };
  }

  const selectActive = `SELECT ${columns} FROM evidence_messages WHERE ${active}`;
  const firstPage = sql(selectActive + ordering + ' LIMIT ?');
  const nextPage = sql(selectActive + ' AND (occurred_at, id) < (?, ?)' + ordering + ' LIMIT ?');

  function listForCustomer(options) {
    const tenantKey = evidenceTenant(options);
    const { corpId, customerId, cursor, limit = DEFAULT_LIMITS.evidencePageSize } = options;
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
      const coverage = latestActive ? covered : none;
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

  function appendMessages(rows) {
    return db.isTransaction ? write(rows) : immediate(db, () => write(rows));
  }
  function insertMessage(row) {
    const result = appendMessages([row]);
    return { inserted: Boolean(result.inserted), ...(result.revoked && { revoked: true }) };
  }
  function getActiveEvidenceById(options, externalDb = db) {
    const tenantKey = evidenceTenant(options);
    const { corpId, customerId, id, version } = options;
    checkEvidenceScope(tenantKey, corpId, customerId);
    const query = selectActive + ' AND id=?' + (version == null ? '' : ' AND version=?');
    return externalDb.prepare(query).get(tenantKey, corpId, customerId, id, ...(version == null ? [] : [version])) ?? null;
  }
  function revokeByBatchId(options) {
    const tenantKey = evidenceTenant(options);
    const { corpId, customerId = null, batchId, at = now() } = options;
    checkRevocation(tenantKey, corpId, batchId);
    if (customerId !== null) checkEvidenceScope(tenantKey, corpId, customerId);
    const iso = timestamp(at);
    const revoke = () => {
      // Give pre-receipt batches a tombstone too, even when later batches share their evidence.
      sql(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at)
        SELECT batch_id,tenant_key,corp_id,customer_id,json_group_array(id),min(round(unixepoch(observed_at,'subsec')*1000))
        FROM evidence_messages WHERE tenant_key=? AND corp_id=? AND batch_id=? AND (? IS NULL OR customer_id=?)
        GROUP BY batch_id,tenant_key,corp_id,customer_id ON CONFLICT(batch_id) DO NOTHING`)
        .run(tenantKey, corpId, batchId, customerId, customerId);
      const batch = sql(`UPDATE confirmed_screenshot_batches SET revoked_at=coalesce(revoked_at,?)
        WHERE tenant_id=? AND corp_id=? AND batch_id=? AND (? IS NULL OR customer_id=?)
        RETURNING customer_id,evidence_ids_json`).get(Date.parse(iso), tenantKey, corpId, batchId, customerId, customerId);
      if (!batch) return 0;
      return sql(`UPDATE evidence_messages AS e SET revoked_at=? WHERE ${active}
        AND id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM confirmed_screenshot_batches owner WHERE owner.batch_id=e.batch_id AND owner.revoked_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM confirmed_screenshot_batches b,json_each(b.evidence_ids_json) ref
          WHERE b.tenant_id=e.tenant_key AND b.corp_id=e.corp_id AND b.customer_id=e.customer_id
          AND b.revoked_at IS NULL AND ref.value=e.id)`)
        .run(iso, tenantKey, corpId, batch.customer_id, batch.evidence_ids_json).changes;
    };
    return db.isTransaction ? revoke() : immediate(db, revoke);
  }
  return {
    getActiveEvidenceById, insertMessage, upsertNativeMessage: insertMessage,
    // Confirmation already holds BEGIN IMMEDIATE and owns rollback for both writes.
    appendMessages,
    revokeByNativeId(options) {
      const tenantKey = evidenceTenant(options);
      const { corpId, source, nativeId, at = now() } = options;
      checkRevocation(tenantKey, corpId, nativeId);
      if (!EVIDENCE_SOURCES.includes(source)) throw new RequestError(400, '无效的证据来源');
      const revoke = () => {
        const iso = timestamp(at);
        const changes = revokeNative.run(iso, tenantKey, corpId, source, nativeId).changes;
        saveState.run(tenantKey, corpId, source, nativeId, 0, Date.parse(iso), Date.parse(iso));
        return changes;
      };
      return db.isTransaction ? revoke() : immediate(db, revoke);
    },
    revokeByBatchId,
    revokeBatch(options) {
      checkEvidenceScope(evidenceTenant(options), options.corpId, options.customerId);
      return revokeByBatchId(options);
    },
    listForCustomer,
    getConfirmedBatch(options, { allowUnscopedSystem = false } = {}) {
      const scopedPerson = hasText(options.personId);
      if (!scopedPerson && allowUnscopedSystem !== true) return null;
      const tenantKey = evidenceTenant(options);
      const { corpId, customerId, batchId } = options;
      checkEvidenceScope(tenantKey, corpId, customerId);
      if (!hasText(batchId)) throw new RequestError(400, '无效的证据批次');
      const checkBinding = options.bindingId !== undefined;
      const binding = normalizeBindingId(options.bindingId);
      if (checkBinding && !binding) return null;
      const messages = sql(`WITH refs AS (
        SELECT j.value AS evidence_id,j.key AS position FROM confirmed_screenshot_batches batch,json_each(batch.evidence_ids_json) j
        WHERE batch.batch_id=? AND batch.tenant_id=? AND batch.corp_id=? AND batch.customer_id=?
          AND batch.revoked_at IS NULL AND batch.person_id<>''
          ${scopedPerson ? 'AND batch.person_id=?' : ''} ${checkBinding ? 'AND batch.binding_id=?' : ''})
        SELECT ${columns} FROM refs JOIN evidence_messages ON id=evidence_id
        WHERE ${active} ORDER BY position`)
        .all(batchId, tenantKey, corpId, customerId, ...(scopedPerson ? [options.personId] : []),
          ...(checkBinding ? [binding] : []), tenantKey, corpId, customerId);
      return messages.length ? messages : null;
    },
  };
}
