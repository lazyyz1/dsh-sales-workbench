import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { customerTransfers } from '../../customer-transfers.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { dispositionEnabled } from '../merge/auto-filing-policy.mjs';
import { authorizeWrite, boundedText, fields, invalid, missing } from '../mobile-api/shared.mjs';

const reasons = new Set(['wrong_contact', 'non_buyer', 'duplicate_intake', 'no_need_now']);
const uploads = new Set(['new_screenshot', 'new_recording', 'new_markdown', 'new_paste']);
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const pairs = leads => JSON.stringify(leads.map(lead => [lead.wecom?.corpId, lead.id]));

// 只读已消费事实。旧版事实没有 acquisition_kind 时沿用原新增口径，不读回放表。
function acquisitionRefs(db, tenant, leads) {
  const refs = new Map();
  const columns = new Set(db.prepare("PRAGMA table_info('intake_event_facts')").all().map(row => row.name));
  if (!columns.size) return refs;
  const external = columns.has('acquisition_kind') ? "AND coalesce(acquisition_kind,'external')='external'" : '';
  const order = columns.has('source_seq') ? 'source_seq DESC,' : '';
  const rows = db.prepare(`SELECT customer_id, event_key, occurred_at FROM intake_event_facts
    WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added') ${external}
      AND (corp_id,customer_id) IN (SELECT value->>0,value->>1 FROM json_each(?))
      AND unixepoch(occurred_at,'subsec') IS NOT NULL
    ORDER BY unixepoch(occurred_at,'subsec') DESC, ${order} event_key DESC`).iterate(tenant, pairs(leads));
  for (const row of rows) {
    if (!refs.has(row.customer_id)) refs.set(row.customer_id, JSON.stringify([row.event_key, row.occurred_at]));
  }
  return refs;
}

function cycle(lead, refs) {
  const acquisition = refs.get(lead.id) ?? String(lead.wecom?.addedAt || lead.createdAt || 'initial');
  const transfers = customerTransfers(lead).map(t => [t.id, t.at, t.from?.id, t.to?.id]);
  const inherited = (lead.events ?? []).filter(e => e?.type === 'wecom-inherited')
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map(e => [e.at, e.memberId, e.takeoverAt]);
  // 无继承事件时沿用原摘要，避免已有标记失效。
  const relation = [lead.owner?.id, transfers];
  if (inherited.length) relation.push(inherited);
  return { acquisition, relation: digest(relation) };
}

function scope(db, tenant, lead) {
  const { acquisition, relation } = cycle(lead, acquisitionRefs(db, tenant, [lead]));
  return [tenant, lead.wecom?.corpId, lead.id, acquisition, relation];
}

function projection(row) {
  if (row?.status !== 'waived') return null;
  return { status: row.status, reasonCode: row.reason_code, note: row.note,
    markedAt: row.marked_at, markedBy: row.marked_by, version: row.version };
}

const hasDispositionTable = db => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sales_customer_dispositions'").get());

// 列表只对已获准且有处置记录的客户批量核实周期，不逐户查询进线表。
export function waivedDispositions(db, tenant, leads) {
  const result = new Map();
  if (!leads.length || !hasDispositionTable(db)) return result;
  const rows = db.prepare(`SELECT * FROM sales_customer_dispositions WHERE tenant_key=? AND status='waived'
    AND (corp_id,customer_id) IN (SELECT value->>0,value->>1 FROM json_each(?))`).all(tenant, pairs(leads));
  if (!rows.length) return result;
  const byId = new Map(leads.map(lead => [lead.id, lead]));
  const candidates = [...new Set(rows.map(row => byId.get(row.customer_id)))];
  const refs = acquisitionRefs(db, tenant, candidates);
  const current = new Map(candidates.map(lead => [lead.id, cycle(lead, refs)]));
  for (const row of rows) {
    const { acquisition, relation } = current.get(row.customer_id);
    if (row.acquisition_ref === acquisition && row.owner_relation_version === relation)
      result.set(row.customer_id, projection(row));
  }
  return result;
}

function currentRow(db, key) {
  if (!hasDispositionTable(db)) return null;
  return db.prepare(`SELECT * FROM sales_customer_dispositions WHERE tenant_key=? AND corp_id=? AND customer_id=?
    AND acquisition_ref=? AND owner_relation_version=?`).get(...key);
}

function audit(db, row, action, actor, at) {
  const { changes } = db.prepare(`INSERT INTO sales_customer_disposition_audit
    (disposition_id,tenant_key,corp_id,customer_id,acquisition_ref,owner_relation_version,
     action,reason_code,resume_reason,note,actor_id,at,version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(row.id, row.tenant_key, row.corp_id, row.customer_id, row.acquisition_ref, row.owner_relation_version,
      action, row.reason_code, row.resume_reason, row.note, actor, at, row.version);
  if (changes !== 1) throw new Error('处置审计未写入');
}

function resume(db, row, reason, actor, at) {
  if (row?.status !== 'waived') return row;
  const updated = db.prepare(`UPDATE sales_customer_dispositions SET status='resumed', resumed_at=?, resumed_by=?,
    resume_reason=?, version=version+1, updated_at=? WHERE id=? AND status='waived' RETURNING *`)
    .get(at, actor, reason, at, row.id);
  audit(db, updated, reason === 'manual_resume' ? 'resume' : 'auto_resume', actor, at);
  return updated;
}

function closed(lead) {
  return ['won','lost'].includes(lead.crmV2?.terminalType) || ['won','lost'].includes(lead.crmV2?.stage) ||
    lead.queueOverride === 'closed' || ['已结束','已成交'].includes(lead.stage);
}

// 撤销与自动恢复也会递增版本。标记为 null 时不能把版本推断成 0。
export function dispositionDetail(db, tenant, lead, writable, ratingFor) {
  const row = currentRow(db, scope(db, tenant, lead));
  const allowed = writable && !closed(lead) && !isContactRestricted(lead, ratingFor?.(lead));
  return { disposition: projection(row), ...(allowed && { dispositionVersion: row?.version ?? 0 }) };
}

function waive(db, key, lead, ratingFor, reasonCode, note, actor, at) {
  if (closed(lead))
    throw new RequestError(409, '客户已结案，请使用原结案流程', { code: 'CUSTOMER_CLOSED' });
  if (isContactRestricted(lead, ratingFor?.(lead)))
    throw new RequestError(409, '客户已设勿扰，请使用原联系限制流程', { code: 'CONTACT_RESTRICTED' });
  const row = db.prepare(`INSERT INTO sales_customer_dispositions
    (id,tenant_key,corp_id,customer_id,acquisition_ref,owner_relation_version,status,reason_code,note,marked_by,marked_at,updated_at)
    VALUES (?,?,?,?,?,?,'waived',?,?,?,?,?)
    ON CONFLICT(tenant_key,corp_id,customer_id,acquisition_ref,owner_relation_version) DO UPDATE SET
      status='waived', reason_code=excluded.reason_code, note=excluded.note, marked_by=excluded.marked_by,
      marked_at=excluded.marked_at, updated_at=excluded.updated_at, version=version+1,
      resumed_at=NULL, resumed_by=NULL, resume_reason=NULL RETURNING *`)
    .get(randomUUID(), ...key, reasonCode, note, actor, at, at);
  audit(db, row, 'waive', actor, at);
  return row;
}

export function setDisposition({ storage, sourceEnv, identity, id, body, ratingFor, now }) {
  const { realActorId: actor, tenantId: tenant } = identity.actor;
  return storage.transaction(() => storage.read(db => {
    if (!dispositionEnabled(sourceEnv, actor)) throw missing();
    const lead = storage.getCustomer(id)?.body;
    authorizeWrite(lead, identity, '/disposition');
    const { action, reasonCode, expectedVersion, idempotencyKey } = body;
    fields(body, ['action', 'expectedVersion', 'idempotencyKey', ...(action === 'waive' ? ['reasonCode','note'] : [])]);
    if (!['waive','resume'].includes(action) || (action === 'waive' && !reasons.has(reasonCode)) ||
        (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0))) throw invalid();
    const note = body.note === undefined ? '' : boundedText(body.note, 500, true);
    const at = now();
    let receipts, receiptKey, hash;
    if (idempotencyKey !== undefined) {
      boundedText(idempotencyKey, 128);
      receiptKey = JSON.stringify([tenant, actor, id, idempotencyKey]);
      hash = digest([action, reasonCode, note, expectedVersion]);
      receipts = storage.doc('disposition-receipts');
      const saved = receipts.get(receiptKey);
      if (saved?.expiresAt > at) {
        if (saved.digest !== hash) throw new RequestError(409, '请求编号已用于其他内容', { code: 'IDEMPOTENCY_KEY_REUSED' });
        return saved.result;
      }
    }
    const key = scope(db, tenant, lead);
    const current = currentRow(db, key);
    const willWrite = action === 'waive' || current?.status === 'waived';
    if (willWrite && expectedVersion !== undefined && expectedVersion !== (current?.version ?? 0))
      throw new RequestError(409, '处置已更新，请刷新', { code: 'VERSION_CONFLICT' });
    const row = action === 'waive' ? waive(db, key, lead, ratingFor, reasonCode, note, actor, at)
      : resume(db, current, 'manual_resume', actor, at);
    const result = { status: row?.status ?? null, version: row?.version ?? 0, disposition: projection(row) };
    if (receipts) {
      if ((receipts.get('cleanupAt') ?? 0) <= at) {
        db.prepare("DELETE FROM documents WHERE namespace='disposition-receipts' AND body->>'$.expiresAt'<=?").run(at);
        receipts.set('cleanupAt', at + 3600000);
      }
      receipts.set(receiptKey, { digest: hash, expiresAt: at + 86400000, result });
    }
    return result;
  }));
}

// 与材料入档共用连接，局部失败时处置与审计一并回滚，不阻断上传。
export function autoResumeDisposition(db, { sourceEnv, tenantKey, corpId, customerId, actorId, reason, at, recording }) {
  if (!dispositionEnabled(sourceEnv, actorId) || !uploads.has(reason)) return false;
  let started = false;
  try {
    // 旧电脑端按文件和通话时间联合去重。不同时间复用同一文件仍沿用原入档逻辑，但不恢复处置。
    if (reason === 'new_recording' && recording && db.prepare(`SELECT 1 FROM phone_recordings
        WHERE tenant=? AND customer_id=? AND content_hash=? AND recording_id<>? LIMIT 1`)
        .get(tenantKey, customerId, recording.sha256, recording.id)) return false;
    db.exec('SAVEPOINT disposition_upload');
    started = true;
    const lead = JSON.parse(db.prepare('SELECT body FROM customers WHERE id=?').get(customerId)?.body ?? 'null');
    let changed = false;
    if (lead?.owner?.id === actorId && lead.wecom?.corpId === corpId && (lead.tenantKey ?? tenantKey) === tenantKey) {
      const row = currentRow(db, scope(db, tenantKey, lead));
      if (row?.status === 'waived') {
        resume(db, row, reason, actorId, at);
        changed = true;
      }
    }
    db.exec('RELEASE disposition_upload');
    return changed;
  } catch (error) {
    if (started && db.isTransaction) db.exec('ROLLBACK TO disposition_upload; RELEASE disposition_upload');
    console.warn('[disposition] 自动恢复失败', error.code);
    return false;
  }
}
