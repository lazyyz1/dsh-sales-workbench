import { materialRows } from './speaker-store.mjs';
import { randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { screenshotCall } from '../../customer-media.mjs';
import { invalid, missing } from '../mobile-api/shared.mjs';

// One immutable screenshot evidence ID survives overlapping batches. Manual calls
// anchor to a neighbour instead. No operation here rewrites a message or media.
export function setupCallPositions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS call_positions (
    tenant TEXT NOT NULL, corp TEXT NOT NULL, customer TEXT NOT NULL,
    id TEXT NOT NULL, anchor TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(tenant,corp,customer,id));
    CREATE TABLE IF NOT EXISTS call_position_history (
    tenant TEXT, corp TEXT, customer TEXT, id TEXT, version INTEGER,
    actor TEXT, changed_at INTEGER, body TEXT,
    PRIMARY KEY(tenant,corp,customer,id,version))`);
}

const conflict = () => new RequestError(409, '通话已经变更，请刷新后重试', { code:'CALL_CHANGED' });
const key = scope => [scope.tenantId, scope.corpId, scope.customerId];
const anchorSql = `SELECT id,source,content,occurred_at AS at,time_estimated AS estimated
  FROM evidence_messages WHERE tenant_key=? AND corp_id=? AND customer_id=?
  AND revoked_at IS NULL AND source IN ('screenshot_vlm','legacy_collector')`;

function audioMetadata(db,scope) {
  const {tenantId,customerId}=scope;
  const documents=materialRows(db,scope,true);
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='phone_recordings'").get()) return documents;
  return db.prepare(`SELECT recording_id AS recordingId,body->>'$.state' AS state,body->>'$.speakerReviewPending' AS speakerReviewPending
    FROM phone_recordings WHERE tenant=? AND customer_id=? AND body->>'$.revokedAt' IS NULL`).all(tenantId,customerId).concat(documents);
}

export function callPositions(db, scope, recordings = audioMetadata(db,scope)) {
  const args = key(scope);
  const active = new Map(recordings.filter(r => !r.revokedAt).map(r => [r.recordingId ?? r.id, r]));
  const slots = new Map();
  const columns = db.prepare("SELECT 1 FROM pragma_table_info('evidence_messages') WHERE name='time_estimated'").get()
    ? anchorSql : anchorSql.replace('time_estimated','1');
  const rows = db.prepare(columns + ` AND source='screenshot_vlm' AND content LIKE '%通话%'`).all(...args);
  for (const row of rows) {
    const call = screenshotCall(row.content);
    if (!call) continue;
    const id = 'shot:' + row.id;
    slots.set(id, { id, ...call, anchor: row.id, side:'at', at:row.at, estimated:!!row.estimated,
      version:0, recordingIds:[], note:'', disposition:'pending' });
  }
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='call_positions'").get()) {
    const changes = db.prepare(`SELECT p.body FROM call_positions p JOIN evidence_messages e ON
      e.id=p.anchor AND e.tenant_key=p.tenant AND e.corp_id=p.corp AND e.customer_id=p.customer
      AND e.revoked_at IS NULL WHERE p.tenant=? AND p.corp=? AND p.customer=? ORDER BY p.rowid`);
    for (const { body } of changes.iterate(...args)) {
      const slot = JSON.parse(body);
      if (!slot.removed) slots.set(slot.id, slot);
    }
  }
  for (const slot of slots.values()) {
    slot.recordingIds = slot.recordingIds.filter(id => active.has(id));
    const states = slot.recordingIds.map(id => active.get(id).state);
    slot.status = states.includes('failed') ? 'failed' : slot.recordingIds.some(id=>active.get(id).speakerReviewPending) ?
      'review' : states.some(s => s !== 'ready') ? 'processing' :
      states.length ? 'ready' : slot.note ? 'noted' : slot.disposition;
  }
  return [...slots.values()];
}

export function editCallPosition(db, scope, input, actor, at) {
  const { id, version, action, anchor, side, channel, note, recordingId } = input;
  if (!Number.isSafeInteger(version) || version < 0 || (id !== undefined && typeof id !== 'string')) throw invalid();
  const recordings = audioMetadata(db,scope);
  const slots = callPositions(db, scope, recordings);
  const args = key(scope);
  let slot = slots.find(s => s.id === id);
  if (id !== undefined && !slot) throw missing();
  if ((slot?.version ?? 0) !== version) throw conflict();
  if (!slot || action === 'move') {
    if (slot?.side === 'at' || !['before','after'].includes(side) || typeof anchor !== 'string') throw invalid();
    const row = db.prepare(anchorSql + ' AND id=?').get(...args,anchor);
    if (!row) throw missing();
    if (!slot) {
      if (!['手机通话','座机通话','线下沟通','其他录音'].includes(channel)) throw invalid();
      slot = { id:randomUUID(), channel, note:'', recordingIds:[], disposition:'pending' };
    }
    Object.assign(slot, { anchor, side, at:row.at, estimated:true });
  }
  if (note !== undefined && (typeof note !== 'string' || note.length > 1000)) throw invalid();
  if (action === 'link') {
    if (note !== undefined) slot.note=note.trim();
    if (typeof recordingId !== 'string' || !recordings.some(r => r.recordingId === recordingId && !r.revokedAt)) throw missing();
    if (slots.some(s => s.recordingIds.includes(recordingId))) throw conflict();
    slot.recordingIds.push(recordingId);
    slot.disposition = 'pending';
  } else if (action === 'unlink') {
    if (!slot.recordingIds.includes(recordingId)) throw conflict();
    slot.recordingIds = slot.recordingIds.filter(value => value !== recordingId);
  } else if (action === 'note') {
    if (typeof note !== 'string') throw invalid();
    slot.note = note.trim();
  } else if (['pending','later','none'].includes(action)) {
    if (slot.recordingIds.length) throw conflict();
    slot.disposition = action;
  } else if (action === 'remove' && id && slot.side !== 'at' && !slot.recordingIds.length) {
    slot.removed = true;
  } else if (action !== 'move' || !id) throw invalid();
  delete slot.status;
  slot.version = version + 1;
  const body = JSON.stringify(slot);
  db.prepare(`INSERT INTO call_positions VALUES(?,?,?,?,?,?)
    ON CONFLICT(tenant,corp,customer,id) DO UPDATE SET anchor=excluded.anchor,body=excluded.body`)
    .run(...args,slot.id,slot.anchor,body);
  db.prepare('INSERT INTO call_position_history VALUES(?,?,?,?,?,?,?,?)')
    .run(...args,slot.id,slot.version,actor,at,body);
  return { id:slot.id, version:slot.version };
}

export function decorateCalls(db, tenantId, corpId, customerId, messages) {
  if (!messages.length) return messages;
  if (!messages.some(row => row.source === '截图' && screenshotCall(row.text)) &&
      (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='call_positions'").get() ||
       !db.prepare("SELECT 1 FROM call_positions WHERE tenant=? AND corp=? AND customer=? LIMIT 1").get(tenantId,corpId,customerId))) return messages;
  const slots = callPositions(db, {tenantId,corpId,customerId});
  if (!slots.length) return messages;
  const groups = Map.groupBy(slots, slot => slot.anchor);
  for (const row of db.prepare("SELECT id,native_id FROM evidence_messages WHERE tenant_key=? AND corp_id=? AND customer_id=? AND source='legacy_collector' AND revoked_at IS NULL").iterate(tenantId,corpId,customerId)) {
    if (row.native_id && groups.has(row.id)) groups.set(row.native_id,groups.get(row.id));
  }
  return messages.map(message => {
    const positions = groups.get(message.source === '截图' ? message.id.slice(5) : message.id);
    if (!positions) return message;
    return { ...message, positions, ...(positions.some(p => p.side === 'at') && {direction:'system',kind:'call'}) };
  });
}
