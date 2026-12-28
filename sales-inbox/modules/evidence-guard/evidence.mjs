import { installTacticSourceTriggers } from '../tactics/schema.mjs';
import { installPlaybookSourceTriggers } from '../playbook/source-triggers.mjs';
import { installSourceTriggers } from '../private-review/schema.mjs';
import { screenshotCall } from '../../customer-media.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { projectionValue } from '../../store/projection.mjs';
import { immediate } from '../../store/schema.mjs';
import { confirmedImages, screenshotMediaRefSql } from './screenshot-media.mjs';
import { DEFAULT_LIMITS, EVIDENCE_COVERAGE, EVIDENCE_SOURCES, MOBILE_ERROR_CODES,
  isWorkbenchCustomerId, normalizeBindingId, validWeComId, weComCustomerId } from '../shared/contracts.mjs';

const [covered, , none] = EVIDENCE_COVERAGE;
const scope = 'tenant_key=? AND corp_id=? AND customer_id=?';
const active = scope + ' AND revoked_at IS NULL';
const ordering = ' ORDER BY occurred_at DESC, id DESC';
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const normalizedText = value => hasText(value) ? value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '';

// SQLite 不能直接扩展 CHECK。原表可能已有日报触发器，重建时一并保留。
function upgradeEvidenceSources(db) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='evidence_messages'").get();
  if (sql.includes("'legacy_collector'")) return;
  const constraint = /CHECK\s*\(\s*source\s+IN\s*\([^)]+\)\s*\)/i;
  if (!constraint.test(sql)) return;
  const dependents = db.prepare(`SELECT sql FROM sqlite_schema WHERE tbl_name='evidence_messages'
    AND type IN ('index','trigger') AND sql IS NOT NULL`).all();
  const definition = sql.slice(sql.indexOf('(')).replace(constraint, sourceCheck);
  db.exec(`CREATE TABLE evidence_messages_upgrade ${definition};
    INSERT INTO evidence_messages_upgrade SELECT * FROM evidence_messages ORDER BY rowid;
    DROP TABLE evidence_messages;
    ALTER TABLE evidence_messages_upgrade RENAME TO evidence_messages`);
  for (const item of dependents) db.exec(item.sql);
}

const sourceCheck = `CHECK(source IN (${EVIDENCE_SOURCES.map(s => "'" + s + "'").join(',')}))`;

export function ensureEvidenceSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS evidence_messages (
    id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    external_userid TEXT, owner_userid TEXT,
    direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing','unknown')),
    msg_type TEXT NOT NULL DEFAULT 'text', content TEXT NOT NULL, media_ref TEXT,
    source TEXT NOT NULL ${sourceCheck},
    native_id TEXT, batch_id TEXT, version INTEGER NOT NULL DEFAULT 1, revoked_at TEXT, confidence REAL,
    occurred_at TEXT NOT NULL, observed_at TEXT NOT NULL, text_fingerprint TEXT, time_estimated INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ev_corp_cust_time ON evidence_messages(corp_id, customer_id, occurred_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ev_native ON evidence_messages(corp_id, source, native_id);
  CREATE INDEX IF NOT EXISTS idx_ev_batch ON evidence_messages(batch_id);
  CREATE INDEX IF NOT EXISTS idx_ev_archive ON evidence_messages(tenant_key, corp_id, customer_id)
    WHERE source='wecom_archive' AND revoked_at IS NULL;
  CREATE TABLE IF NOT EXISTS confirmed_screenshot_batches (
    batch_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL, committed_at INTEGER NOT NULL, revoked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS screenshot_evidence_media (
    evidence_id TEXT NOT NULL, batch_id TEXT NOT NULL, media_ref TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (evidence_id,batch_id,media_ref)
  );
  CREATE INDEX IF NOT EXISTS idx_screenshot_media_latest ON screenshot_evidence_media(evidence_id,created_at);
  CREATE TABLE IF NOT EXISTS pending_screenshot_batches (
    batch_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, binding_id TEXT, tenant_key TEXT NOT NULL,
    corp_id TEXT NOT NULL, customer_id TEXT NOT NULL, partner_title TEXT, customer_name TEXT,
    mismatch_reason TEXT NOT NULL, payload_json TEXT NOT NULL, media_refs_json TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, confirmed_at INTEGER
  );`);
  const migrate = () => {
    upgradeEvidenceSources(db);
    db.exec(`DROP INDEX IF EXISTS idx_ev_overlap;
      CREATE INDEX IF NOT EXISTS idx_ev_screenshots ON evidence_messages(tenant_key,corp_id,customer_id)
      WHERE source='screenshot_vlm' AND revoked_at IS NULL`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('confirmed_screenshot_batches') WHERE name='revoked_at'").get())
      db.exec('ALTER TABLE confirmed_screenshot_batches ADD COLUMN revoked_at INTEGER');
    db.exec(`CREATE INDEX IF NOT EXISTS idx_active_screenshot_batches ON confirmed_screenshot_batches(tenant_id,corp_id,customer_id)
      WHERE revoked_at IS NULL`);
    for (const [table, column, definition] of [
      ['evidence_messages', 'time_estimated', 'INTEGER'],
      ['evidence_messages', 'legacy_sender_id', 'TEXT'],
      ['evidence_messages', 'legacy_raw_type', 'INTEGER'],
      ['evidence_messages', 'legacy_sent_at', 'TEXT'],
      ['confirmed_screenshot_batches', 'person_id', "TEXT NOT NULL DEFAULT ''"],
      ['confirmed_screenshot_batches', 'binding_id', "TEXT NOT NULL DEFAULT ''"],
      ['confirmed_screenshot_batches', 'owner_id', 'TEXT'],
      ['pending_screenshot_batches', 'owner_id', 'TEXT'],
      ['pending_screenshot_batches', 'discarding_at', 'INTEGER'],
      ['pending_screenshot_batches', 'image_hashes_json', 'TEXT'],
      ['pending_screenshot_batches', 'upload_json', 'TEXT'],
    ]) {
      if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column))
        db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_pending_shots_person ON pending_screenshot_batches
      (tenant_key,person_id,binding_id,expires_at) WHERE confirmed_at IS NULL AND discarding_at IS NULL`);
    // Batch revocation may leave shared messages live. Watch both tombstones.
    installSourceTriggers(db,'evidence');
    installTacticSourceTriggers(db,'evidence');
    installPlaybookSourceTriggers(db, 'evidence');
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
  if (!hasText(tenantKey) || !validWeComId(corpId) || !isWorkbenchCustomerId(customerId)) {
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
export function readChatMessages(db, tenant, corp, customer, committedSince) {
  // Filter before legacy overlap removal. A newly confirmed batch can reuse
  // an older evidence ID, so neither occurred_at nor observed_at is the cutoff.
  const submitted = Number.isFinite(committedSince);
  const sources = submitted ? `source='screenshot_vlm' AND id IN (
    SELECT j.value FROM confirmed_screenshot_batches b, json_each(b.evidence_ids_json) j
    WHERE b.tenant_id=? AND b.corp_id=? AND b.customer_id=? AND b.revoked_at IS NULL AND b.committed_at>=?
  )` : "source IN ('screenshot_vlm','legacy_collector')";
  const filter = `${active} AND ${sources} AND direction IN ('incoming','outgoing')`;
  const schema = db.prepare('PRAGMA schema_version').get().schema_version;
  const versionQuery = projectionValue([readChatMessages, db, schema, submitted], () => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_messages'").get()) return null;
    return db.prepare(`SELECT count(*) AS count,max(rowid) AS latest FROM evidence_messages WHERE ${filter}`);
  });
  if (!versionQuery) return [];
  const args = [tenant, corp, customer];
  if (submitted) args.push(tenant,corp,customer,committedSince);
  const { count, latest } = versionQuery.get(...args);
  return projectionValue([versionQuery, ...args, count, latest], () => {
    if (!count) return [];
    const messages = projectionValue([versionQuery], () => {
      const fields = new Set(db.prepare("SELECT name FROM pragma_table_info('evidence_messages')").all().map(r => r.name));
      const optional = name => fields.has(name) ? name : 'NULL';
      // 旧工作台先取 sent_at、id 有序的历史消息，再追加截图，最后按实际时刻稳定排序。
      // 分析签名包含整个消息对象，原时间字符串、属性顺序和可选字段都要保持一致。
      return db.prepare(`SELECT id, native_id, coalesce(${optional('legacy_sent_at')}, occurred_at) AS at,
        observed_at AS observedAt, direction, content AS text,
        source, msg_type, ${optional('time_estimated')} AS timeEstimated,
        ${optional('legacy_sender_id')} AS sender, ${optional('legacy_raw_type')} AS raw_type
        FROM evidence_messages WHERE ${filter}
        ORDER BY source='screenshot_vlm', at, CASE WHEN source='legacy_collector' THEN native_id ELSE id END`);
    });
    let rows = messages.all(...args);
    // SQL 已按来源分组。仅混合来源需要规范化原文并跨来源去重。
    if (rows[0]?.source !== rows.at(-1)?.source) {
      const legacy = new Set();
      rows = rows.filter(({ source, at, direction, text }) => {
        const key = Math.floor(Date.parse(at) / 60000) + direction + normalizedText(text);
        if (source === 'screenshot_vlm') return !legacy.has(key);
        legacy.add(key);
        return true;
      });
    }
    // 聊天消息对象进入分析签名，不带原图引用，避免补传或撤销来源让分析失效。
    return rows
      .map(({ id, native_id, msg_type, sender, raw_type, source, timeEstimated, at, observedAt, direction, text }) =>
        source === 'screenshot_vlm'
          ? { id: 'shot-' + id, at, observedAt, direction, text, source: '截图', type: 'text', timeEstimated: Boolean(timeEstimated) }
          : { id: native_id ?? id, at, direction, text, source: 'employee-local', type: msg_type,
            ...(direction === 'outgoing' && { senderOwnerId: sender }),
            ...(msg_type !== 'text' && { kind: msg_type }), ...(raw_type != null && { raw_type }) })
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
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

function screenshotText(content) {
  const text = normalizedText(content);
  return { fingerprint: text ? createHash('sha256').update(text).digest('hex') : null, long: [...text].length >= 8 };
}

// 同批只合并相邻图片的首尾，跨批只和写入前的有效截图对齐。
function screenshotMatches(rows, history, sameImage) {
  const groups = new Map();
  const matches = new Map();
  for (const [index, row] of rows.entries()) {
    if (row.source !== 'screenshot_vlm') continue;
    const scope = [evidenceTenant(row), row.corpId, row.customerId];
    checkEvidenceScope(...scope);
    const group = JSON.stringify([...scope, row.batchId ?? null]);
    if (!groups.has(group)) groups.set(group, { scope, items: [] });
    const { fingerprint, long } = screenshotText(row.content);
    // A common duration alone cannot establish that two calls are the same.
    const item = { row, newId: row.id ?? randomUUID(), fingerprint, long:long && !screenshotCall(row.content), key: fingerprint && (row.direction ?? 'unknown') + fingerprint };
    groups.get(group).items.push(item);
    matches.set(index, item);
  }
  for (const { scope, items: batch } of groups.values()) {
    const images = Map.groupBy(batch.filter(item => Number.isInteger(item.row.imageIndex)), item => item.row.imageIndex);
    for (const [index, right] of images) {
      // 新草稿已在展示前比对接缝。不能在销售核对后再按旧规则删除刻意保留的短句。
      if (right[0].row.seamsMerged) continue;
      const left = images.get(index - 1);
      if (!left) continue;
      for (let n = Math.min(left.length, right.length); n > 0; n--) {
        if (n === 1 && !right[0].long) break;
        const tail = left.slice(-n);
        if (!tail.every((item, i) => item.key && item.key === right[i].key)) continue;
        for (let i = 0; i < n; i++) right[i].overlap = tail[i];
        break;
      }
    }
    const items = batch.filter(item => !item.overlap);
    const previous = history.all(...scope);
    for (const row of previous) {
      // 早期证据的指纹可为空。只在内存中补算，保持旧行原样。
      const hash = row.fingerprint ?? screenshotText(row.content).fingerprint;
      row.key = hash && row.direction + hash;
    }
    const positions = Map.groupBy(previous.keys(), i => previous[i].key);
    const used = new Set();
    // 草稿生成后也可能有别的批次先确认或被撤销，在写事务内重新核对原图。
    const byId = new Map(previous.map(row => [row.id, row]));
    for (const image of images.values()) {
      const hash = image[0].row.imageHash;
      if (!hash || !previous.length) continue;
      // 上次可能只确认了部分行，未匹配的行继续查同图更早的有效批次。
      for (const prior of sameImage.iterate(...scope, hash)) {
        const slots = JSON.parse(prior.slots), refs = JSON.parse(prior.refs);
        const old = JSON.parse(prior.ids).map(id => byId.get(id)).filter((row, i) =>
          row && (slots ? slots[i] === prior.slot : prior.count === 1 || row.mediaRef === refs[prior.slot]));
        let start = 0;
        for (const item of image) {
          if (item.overlap || item.id || !item.key) continue;
          const i = old.findIndex((row, i) => i >= start && row.key === item.key && !used.has(row.id));
          if (i < 0) continue;
          item.id = old[i].id;
          used.add(item.id);
          start = i + 1;
        }
        if (image.every(item => item.overlap || item.id)) break;
      }
    }
    for (let i = 0; i < items.length; i++) {
      if (!items[i].key || items[i].id) continue;
      let best = 0, start;
      for (const pos of positions.get(items[i].key) ?? []) {
        let length = 0;
        while (items[i + length]?.key && !items[i + length].id && previous[pos + length]?.key === items[i + length].key &&
            !used.has(previous[pos + length].id)) {
          const { row } = items[i + length], old = previous[pos + length];
          if (!row.timeEstimated && row.occurredAt != null && old.timeEstimated === 0 &&
              Math.abs(new Date(row.occurredAt).getTime() - Date.parse(old.occurredAt)) > 30 * 60000) break;
          length++;
        }
        if (length > best) { best = length; start = pos; }
        if (best === items.length - i) break;
      }
      if (best < 2 && !(best === 1 && items[i].long)) continue;
      for (let n = 0; n < best; n++) {
        items[i + n].id = previous[start + n].id;
        used.add(items[i + n].id);
      }
      i += best - 1;
    }
    // 调整行序后，重叠行可能先于原行出现。先确定整批引用，再按确认顺序插入。
    for (const item of batch) {
      if (!item.overlap) continue;
      let first = item.overlap;
      while (first.overlap) first = first.overlap;
      item.id = first.id ?? first.newId;
    }
  }
  return matches;
}

export function createEvidenceStore(db, { now = Date.now, onBatchRevoked } = {}) {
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
  const history = sql(`SELECT id, direction, text_fingerprint AS fingerprint, occurred_at AS occurredAt, time_estimated AS timeEstimated,
    media_ref AS mediaRef,
    CASE WHEN text_fingerprint IS NULL THEN content END AS content FROM evidence_messages
    WHERE ${active} AND source='screenshot_vlm' ORDER BY rowid`);
  const sameImage = sql(`SELECT ids, slots, refs, h.key AS slot, json_array_length(hashes) AS count FROM (
    SELECT b.evidence_ids_json AS ids, p.payload_json->'$.imageSlots' AS slots, p.media_refs_json AS refs,
      p.image_hashes_json AS hashes, b.committed_at, b.rowid AS seq ${confirmedImages}
    ), json_each(hashes) h WHERE h.value=? ORDER BY committed_at DESC,seq DESC`);
  const addMedia = sql(`INSERT INTO screenshot_evidence_media(evidence_id,batch_id,media_ref,created_at)
    VALUES(?,?,?,?) ON CONFLICT DO NOTHING`);
  const insert = sql(`INSERT INTO evidence_messages (id, tenant_key, corp_id, customer_id, external_userid,
    owner_userid, direction, msg_type, content, media_ref, source, native_id, batch_id, version,
    confidence, occurred_at, observed_at, text_fingerprint, time_estimated, legacy_sender_id, legacy_raw_type, legacy_sent_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  function write(rows) {
    const ids = [], evidenceIds = [];
    let revoked = false;
    const at = timestamp(now());
    const matches = screenshotMatches(rows, history, sameImage);
    for (const [index, row] of rows.entries()) {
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
      if (Math.max(state?.max_version ?? 0, previous?.version ?? 0) >= version ||
          (source === 'legacy_collector' && previous)) continue;
      const observedAt = timestamp(row.observedAt ?? at);
      const match = matches.get(index);
      if (!previous && match?.id) {
        if (batchId && row.mediaRef) addMedia.run(match.id, batchId, row.mediaRef, Date.parse(at));
        evidenceIds.push(match.id);
        continue;
      }
      if (previous) revokeNative.run(at, tenantKey, corpId, source, nativeId);
      const id = match?.newId ?? row.id ?? randomUUID();
      if (!hasText(id)) throw new RequestError(400, '无效的证据 ID');
      insert.run(id, tenantKey, corpId, customerId, externalUserid, row.ownerUserid ?? null,
        direction, row.msgType ?? 'text', content, row.mediaRef ?? null, source, nativeId, batchId, version,
        row.confidence ?? null, timestamp(row.occurredAt ?? observedAt), observedAt, match?.fingerprint ?? null,
        source === 'screenshot_vlm' && row.timeEstimated ? 1 : 0, row.legacySenderId ?? null, row.legacyRawType ?? null,
        source === 'legacy_collector' && typeof row.occurredAt === 'string' ? row.occurredAt : null);
      if (nativeId) saveState.run(tenantKey, corpId, source, nativeId, version, null, Date.parse(at));
      ids.push(id);
      evidenceIds.push(id);
    }
    return { inserted: ids.length, deduped: rows.length - ids.length, ids, evidenceIds, revoked };
  }

  const columns = `id, tenant_key AS tenantKey, corp_id AS corpId, customer_id AS customerId,
    external_userid AS externalUserid, owner_userid AS ownerUserid, direction, msg_type AS msgType,
    content, ${screenshotMediaRefSql(db)} AS mediaRef, source, native_id AS nativeId, batch_id AS batchId, version,
    revoked_at AS revokedAt, confidence, occurred_at AS occurredAt, observed_at AS observedAt`;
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
    let affected;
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
      affected = batch.customer_id;
      return sql(`UPDATE evidence_messages AS e SET revoked_at=? WHERE ${active}
        AND source<>'legacy_collector' AND id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM confirmed_screenshot_batches owner WHERE owner.batch_id=e.batch_id AND owner.revoked_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM confirmed_screenshot_batches b,json_each(b.evidence_ids_json) ref
          WHERE b.tenant_id=e.tenant_key AND b.corp_id=e.corp_id AND b.customer_id=e.customer_id
          AND b.revoked_at IS NULL AND ref.value=e.id)`)
        .run(iso, tenantKey, corpId, batch.customer_id, batch.evidence_ids_json).changes;
    };
    const count = db.isTransaction ? revoke() : immediate(db, revoke);
    if (count) {
      try { onBatchRevoked?.(affected); } catch { /* 撤销结果优先 */ }
    }
    return count;
  }
  return {
    getActiveEvidenceById, insertMessage, upsertNativeMessage: insertMessage,
    // Confirmation already holds BEGIN IMMEDIATE and owns rollback for both writes.
    appendMessages,
    revokeByNativeId(options) {
      const tenantKey = evidenceTenant(options);
      const { corpId, source, nativeId, at = now() } = options;
      checkRevocation(tenantKey, corpId, nativeId);
      if (source === 'legacy_collector') throw new RequestError(403, '历史聊天只读');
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
