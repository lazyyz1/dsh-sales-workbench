import { createHash, randomUUID } from 'node:crypto';
import { HARD_CONSTRAINTS, INTAKE_EVENT_TYPES, WECOM_DELETE_TRANSFER_SOURCE, isWeComCustomerId,
  relationKey, validWeComId, validateIntakeEvent, weComCustomerId } from '../shared/contracts.mjs';
import { immediate } from './schema.mjs';

const windowMs = HARD_CONSTRAINTS.feishuIdempotencyWindowMs;
const iso = ms => new Date(ms).toISOString();
const backoff = attempt => Math.min(600_000, 15_000 * 2 ** Math.min(6, attempt - 1));
const corpColumns = ('name agent_id secret_enc callback_token_enc aes_key_enc feishu_app_id feishu_app_secret_enc ' +
  'feishu_base feishu_table feishu_chat_id business_line_routes_json cutoff_at status poll_interval_sec').split(' ');
const eventColumns = `seq,event_key AS eventKey,corp_id AS corpId,customer_id AS customerId,
  external_userid AS externalId,follow_userid AS followUserId,prev_follow_userid AS prevFollowUserId,
  relation_epoch AS relationEpoch,customer_name AS customerName,follow_name_snapshot AS followNameSnapshot,
  dept_name AS deptName,entered_at AS enteredAt,type,source,state_code AS stateCode,occurred_at AS occurredAt,created_at AS createdAt`;
const losses = new Map([
  ['deleted_by_customer', ['deleted_by_customer', 'customer']],
  ['deleted_by_staff', ['deleted_by_staff', 'staff']],
  ['transfer_deleted', ['transferred', 'transfer']],
]);

function checkIds(...ids) {
  if (!ids.every(validWeComId)) throw new TypeError('Invalid WeCom identifier');
}

function operationKey(parts) {
  // Stable UUID-shaped client_token for retries across process restarts.
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x40;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function chatFor(corp, member, dept) {
  const routes = JSON.parse(corp.business_line_routes_json || '{}');
  for (const [map, key] of [[routes?.followUserId, member], [routes?.deptName, dept]]) {
    if (key && map && Object.hasOwn(map, key) && typeof map[key] === 'string' && map[key]) return map[key];
  }
  return corp.feishu_chat_id;
}

export function createIntakeStore(db, { now = Date.now } = {}) {
  const sql = statement => db.prepare(statement);
  const getCorp = id => sql('SELECT * FROM wecom_corps WHERE corp_id=?').get(id);
  const listCorps = ({ activeOnly = false } = {}) =>
    sql('SELECT * FROM wecom_corps' + (activeOnly ? " WHERE status='active'" : '') + ' ORDER BY rowid').all();
  const getInstanceEpoch = () => sql("SELECT value FROM master_meta WHERE key='instance_epoch'").get().value;
  const watermark = () => sql('SELECT coalesce(max(seq),0) AS n FROM intake_events').get().n;
  const getRelation = (...ids) =>
    sql('SELECT * FROM intake_ledger WHERE corp_id=? AND external_userid=? AND follow_userid=?').get(...ids);
  const isIgnored = (corpId, userid) => !!sql('SELECT 1 FROM ignored_members WHERE corp_id=? AND userid=?').get(corpId, userid);
  const activeOthers = (corpId, customerId, follower) => sql(`SELECT count(*) AS n FROM intake_ledger WHERE
    corp_id=? AND customer_id=? AND follow_userid<>? AND friend_status='active'`).get(corpId, customerId, follower).n;

  function upsertCorp(corp) {
    const id = corp.corp_id ?? corp.corpId;
    checkIds(id);
    const values = {};
    for (const key of corpColumns) {
      const alias = key.replace(/_(.)/g, (_, c) => c.toUpperCase());
      const field = Object.hasOwn(corp, key) ? key : alias;
      if (Object.hasOwn(corp, field)) values[key] = corp[field];
    }
    if (values.business_line_routes_json && typeof values.business_line_routes_json !== 'string') {
      values.business_line_routes_json = JSON.stringify(values.business_line_routes_json);
    }
    if (values.business_line_routes_json) JSON.parse(values.business_line_routes_json);
    if (values.poll_interval_sec !== undefined && !(Number.isSafeInteger(values.poll_interval_sec) && values.poll_interval_sec > 0)) {
      throw new TypeError('Invalid poll interval');
    }
    values.updated_at = iso(now());
    const keys = Object.keys(values);
    sql(`INSERT INTO wecom_corps(corp_id,${keys}) VALUES (?,${keys.map(() => '?')})
      ON CONFLICT(corp_id) DO UPDATE SET ${keys.map(k => k + '=excluded.' + k)}`).run(id, ...Object.values(values));
    return getCorp(id);
  }

  function enqueuePublishes(corp, event, facts, restoredObservation = false) {
    const { corpId, customerId, externalId, followUserId, relationEpoch, eventKey, deptName, type } = event;
    if (isIgnored(corpId, followUserId)) return;
    const base = corp.feishu_base;
    const table = corp.feishu_table;
    const tableKey = JSON.stringify([base, table]);
    const payload = { ...event, ...facts, base, table, tableKey };
    const added = type === 'added' || type === 're_added';
    function queue(kind, target, identity) {
      const key = operationKey([corpId, customerId, kind, target, ...identity]);
      sql(`INSERT INTO publish_receipts(op_key,kind,corp_id,customer_id,external_userid,target_key,
        idempotency_uuid,next_attempt_at,status,payload_json,updated_at) VALUES (?,?,?,?,?,?,?,?,'pending',?,?)
        ON CONFLICT(op_key) DO NOTHING`).run(key, kind, corpId, customerId, externalId, target,
        kind === 'group_notice' ? randomUUID() : null, now(), JSON.stringify(payload), iso(now()));
    }
    if (base && table) {
      if (added && !restoredObservation) queue('bitable_create', tableKey, []);
      const reopen = added && sql(`SELECT 1 FROM publish_receipts WHERE corp_id=? AND customer_id=?
        AND target_key=? AND kind='bitable_update' LIMIT 1`).get(corpId, customerId, tableKey);
      if (reopen || (losses.has(type) && !facts.otherActiveFollowers)) {
        queue('bitable_update', tableKey, restoredObservation ? [eventKey, randomUUID()] : [eventKey]);
      }
    }
    if (added && !restoredObservation && Date.parse(event.enteredAt || event.occurredAt) >= Date.parse(corp.cutoff_at)) {
      const chat = chatFor(corp, followUserId, deptName);
      if (typeof chat === 'string' && chat) queue('group_notice', chat, [followUserId, relationEpoch]);
    }
  }

  function record(input) {
    const { corpId, externalId, followUserId, prevFollowUserId = null, eventKey, source = null } = input;
    const key = relationKey(corpId, externalId, followUserId);
    if (prevFollowUserId !== null) checkIds(prevFollowUserId);
    const existing = input.type !== 'unknown_missing' &&
      sql('SELECT ' + eventColumns + ' FROM intake_events WHERE event_key=?').get(eventKey);
    if (existing) return { duplicated: true, event: existing };
    const corp = getCorp(corpId);
    if (!corp) throw new TypeError('Unknown WeCom enterprise');
    const customerId = weComCustomerId(corpId, externalId);
    const prev = getRelation(corpId, externalId, followUserId);
    const stamp = iso(now());
    if (input.occurredAt == null) throw new TypeError('Missing occurrence time');
    const occurredAt = iso(input.occurredAt);
    let type = input.type;
    const added = type === 'added' || type === 're_added';
    const otherActiveFollowers = activeOthers(corpId, customerId, followUserId);
    if (type === 'unknown_missing') {
      if (prev?.friend_status === 'active') sql(`UPDATE intake_ledger SET friend_status='unknown_missing',updated_at=?
        WHERE corp_id=? AND external_userid=? AND follow_userid=?`).run(stamp, corpId, externalId, followUserId);
      return { event: null, otherActiveFollowers };
    }
    if (!INTAKE_EVENT_TYPES.includes(type) || (type === 'transfer_deleted') !== (source === WECOM_DELETE_TRANSFER_SOURCE)) {
      throw new TypeError('Invalid intake event type or source');
    }
    const stale = prev && occurredAt < prev.last_observed_at;
    const reactivated = added && prev && prev.friend_status !== 'active' && !stale;
    if (reactivated) type = 're_added';
    const epoch = (prev?.relation_epoch ?? 1) + (reactivated ? 1 : 0);
    const loss = losses.get(type);
    const status = loss?.[0] ?? (added ? 'active' : prev?.friend_status ?? 'unknown_missing');
    const deletedBy = loss?.[1] ?? (added ? null : prev?.deleted_by ?? null);
    const deletedAt = loss ? occurredAt : added ? null : prev?.deleted_at ?? null;
    const name = input.customerName ?? prev?.customer_name ?? null;
    const followName = input.followNameSnapshot ?? prev?.follow_name_snapshot ?? followUserId;
    const dept = input.deptName ?? prev?.dept_name ?? null;
    let entered = input.enteredAt != null ? iso(input.enteredAt) :
      reactivated ? occurredAt : prev?.entered_at ?? (added ? occurredAt : null);
    if (reactivated && prev.deleted_at && entered <= prev.deleted_at) entered = occurredAt;
    const state = input.stateCode ?? (reactivated ? null : prev?.state_code ?? null);
    const addWay = input.addWay ?? (reactivated ? 0 : prev?.add_way ?? 0);
    const created = sql(`INSERT INTO intake_events(event_key,corp_id,customer_id,external_userid,follow_userid,
      prev_follow_userid,relation_epoch,customer_name,follow_name_snapshot,dept_name,entered_at,type,source,
      state_code,occurred_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING ${eventColumns}`)
      .get(eventKey, corpId, customerId, externalId, followUserId, prevFollowUserId, epoch, name, followName,
        dept, entered, type, source, state, occurredAt, stamp);
    if (!validateIntakeEvent(created)) throw new TypeError('Invalid intake event');
    if (!stale) {
      sql(`INSERT INTO intake_ledger(corp_id,external_userid,follow_userid,customer_id,relation_epoch,customer_name,
        follow_name_snapshot,dept_name,add_way,state_code,entered_at,friend_status,deleted_by,deleted_at,last_observed_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(corp_id,external_userid,follow_userid) DO UPDATE SET
        relation_epoch=excluded.relation_epoch,customer_name=excluded.customer_name,follow_name_snapshot=excluded.follow_name_snapshot,
        dept_name=excluded.dept_name,add_way=excluded.add_way,state_code=excluded.state_code,entered_at=excluded.entered_at,
        friend_status=excluded.friend_status,deleted_by=excluded.deleted_by,deleted_at=excluded.deleted_at,
        last_observed_at=excluded.last_observed_at,updated_at=excluded.updated_at`).run(corpId, externalId, followUserId,
        customerId, epoch, name, followName, dept, addWay, state, entered, status, deletedBy, deletedAt, occurredAt, stamp);
      sql("UPDATE master_meta SET value=json_remove(value,?) WHERE key='poll_missing_counts'").run('$."' + key + '"');
      enqueuePublishes(corp, created, { addWay, friendStatus: status, otherActiveFollowers });
    }
    return { duplicated: false, event: created, otherActiveFollowers };
  }

  // A callback accepted while a scan was in flight wins over that scan's snapshot.
  function finishScan(corpId, startCursor, seen, additions) {
    return immediate(db, () => {
      const changed = new Set(sql('SELECT external_userid,follow_userid FROM intake_events WHERE corp_id=? AND seq>?')
        .all(corpId, startCursor).map(r => relationKey(corpId, r.external_userid, r.follow_userid)));
      for (const input of additions) {
        const ids = [corpId, input.externalId, input.followUserId];
        if (changed.has(relationKey(...ids))) continue;
        const prev = getRelation(...ids);
        if (prev?.friend_status === 'unknown_missing' && prev.entered_at === input.enteredAt) {
          // The same WeCom creation timestamp confirms continuity, not a second add.
          sql(`UPDATE intake_ledger SET friend_status='active',last_observed_at=?,updated_at=?
            WHERE corp_id=? AND external_userid=? AND follow_userid=?`).run(iso(now()), iso(now()), ...ids);
          const original = sql(`SELECT ${eventColumns} FROM intake_events WHERE corp_id=? AND external_userid=?
            AND follow_userid=? AND type IN ('added','re_added') ORDER BY seq DESC LIMIT 1`).get(...ids);
          if (original) enqueuePublishes(getCorp(corpId), original, { friendStatus: 'active',
            addWay: prev.add_way, otherActiveFollowers: activeOthers(corpId, prev.customer_id, input.followUserId) }, true);
        } else record(input);
      }
      const counts = JSON.parse(sql("SELECT value FROM master_meta WHERE key='poll_missing_counts'").get().value);
      const rows = sql("SELECT * FROM intake_ledger WHERE corp_id=? AND friend_status='active'").all(corpId);
      for (const r of rows) {
        const key = relationKey(corpId, r.external_userid, r.follow_userid);
        if (changed.has(key) || seen.has(key)) delete counts[key];
        else if (counts[key]) {
          record({ eventKey: key, corpId, externalId: r.external_userid, followUserId: r.follow_userid,
            type: 'unknown_missing', occurredAt: now() });
          delete counts[key];
        } else counts[key] = 1;
      }
      sql("UPDATE master_meta SET value=? WHERE key='poll_missing_counts'").run(JSON.stringify(counts));
    });
  }

  function listEventsSince(cursor = 0, limit = 100) {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1) {
      throw new TypeError('Invalid event cursor or limit');
    }
    return immediate(db, () => {
      const events = sql('SELECT ' + eventColumns + ' FROM intake_events WHERE seq>? ORDER BY seq LIMIT ?').all(cursor, limit);
      return { instanceEpoch: getInstanceEpoch(), events, nextCursor: events.at(-1)?.seq ?? cursor, watermark: watermark() };
    });
  }

  function claimDuePublishes(limit = 50) {
    return immediate(db, () => {
      const at = now();
      sql(`UPDATE publish_receipts SET status='needs-review',last_error='飞书幂等窗口已到期',updated_at=?
        WHERE status IN ('pending','sending') AND first_attempt_at<=?`).run(iso(at), at - windowMs);
      const rows = sql(`SELECT op_key FROM publish_receipts WHERE status IN ('pending','sending') AND next_attempt_at<=?
        ORDER BY next_attempt_at,rowid LIMIT ?`).all(at, limit);
      const claim = sql(`UPDATE publish_receipts SET status='sending',attempts=attempts+1,
        first_attempt_at=coalesce(first_attempt_at,?),next_attempt_at=?,updated_at=? WHERE op_key=? RETURNING *`);
      return rows.map(r => claim.get(at, at + 60_000, iso(at), r.op_key));
    });
  }

  function markPublishRetry(opKey, errorMessage, delayMs) {
    const at = now();
    const row = sql("SELECT * FROM publish_receipts WHERE op_key=? AND status='sending'").get(opKey);
    if (!row) return;
    const deadline = row.first_attempt_at + windowMs;
    sql(`UPDATE publish_receipts SET status=?,last_error=?,next_attempt_at=?,updated_at=?
      WHERE op_key=? AND status='sending' AND attempts=?`).run(at >= deadline ? 'needs-review' : 'pending',
      String(errorMessage).slice(0, 500), Math.min(deadline, at + (delayMs ?? backoff(row.attempts))), iso(at), opKey, row.attempts);
  }

  function enqueueDirectoryEvent({ eventId, corpId, eventType, memberId, occurred, payload }) {
    checkIds(corpId, memberId);
    if (!eventId || eventType !== 'delete_user' || !Number.isSafeInteger(occurred) || occurred <= 0) {
      throw new TypeError('Invalid directory event');
    }
    sql(`INSERT INTO host_forward_queue(event_id,corp_id,event_type,member_id,occurred,payload_json,next_attempt_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING`).run(eventId, corpId, eventType, memberId,
      occurred, JSON.stringify(payload ?? {}), now(), iso(now()));
  }

  function markDirectoryEvent(eventId, { ok, error }) {
    const row = sql("SELECT attempts FROM host_forward_queue WHERE event_id=? AND status='pending'").get(eventId);
    if (!row) return;
    sql(`UPDATE host_forward_queue SET status=?,attempts=attempts+1,next_attempt_at=?,last_error=?,updated_at=?
      WHERE event_id=? AND status='pending'`).run(ok ? 'sent' : 'pending', now() + backoff(row.attempts + 1),
      ok ? null : String(error).slice(0, 500), iso(now()), eventId);
  }

  return {
    upsertCorp, getCorp, listCorps, getDefaultCorp: () => sql("SELECT * FROM wecom_corps WHERE status='active' ORDER BY rowid LIMIT 1").get(),
    getInstanceEpoch, getRelation, watermark, finishScan, listEventsSince, claimDuePublishes, markPublishRetry,
    addIgnoredMember(corpId, userid, reason = null) {
      checkIds(corpId, userid);
      sql(`INSERT INTO ignored_members VALUES (?,?,?,?) ON CONFLICT(corp_id,userid) DO UPDATE SET reason=excluded.reason`)
        .run(corpId, userid, reason, iso(now()));
    },
    removeIgnoredMember: (id, user) => sql('DELETE FROM ignored_members WHERE corp_id=? AND userid=?').run(id, user),
    isIgnored, recordRelationEvent: input => immediate(db, () => record(input)),
    markPublishSent(opKey, { recordId = null, messageId = null }) {
      sql(`UPDATE publish_receipts SET status='sent',feishu_record_id=?,feishu_msg_id=?,last_error=NULL,updated_at=?
        WHERE op_key=? AND status='sending'`).run(recordId, messageId, iso(now()), opKey);
    },
    getCustomerRecordId(corpId, customerId, targetKey) {
      if (!isWeComCustomerId(customerId)) throw new TypeError('Invalid customer ID');
      return sql(`SELECT feishu_record_id FROM publish_receipts WHERE corp_id=? AND customer_id=? AND target_key=?
        AND kind IN ('bitable_create','bitable_update') AND status='sent' AND feishu_record_id IS NOT NULL
        ORDER BY rowid DESC LIMIT 1`).get(corpId, customerId, targetKey)?.feishu_record_id ?? null;
    },
    latestCardUpdate(row) {
      const latest = sql(`SELECT payload_json FROM publish_receipts WHERE corp_id=? AND customer_id=? AND target_key=?
        AND kind='bitable_update' ORDER BY rowid DESC LIMIT 1`).get(row.corp_id, row.customer_id, row.target_key);
      return latest && JSON.parse(latest.payload_json);
    },
    enqueueDirectoryEvent, markDirectoryEvent,
    listDueDirectoryEvents: (limit = 50) => sql(`SELECT * FROM host_forward_queue WHERE status='pending'
      AND next_attempt_at<=? ORDER BY next_attempt_at,rowid LIMIT ?`).all(now(), limit),
    health() {
      const count = query => sql('SELECT count(*) AS n FROM ' + query).get().n;
      return { instanceEpoch: getInstanceEpoch(), corps: sql('SELECT corp_id,name,status,poll_interval_sec FROM wecom_corps ORDER BY rowid').all(),
        eventCount: count('intake_events'), pendingPublishes: count("publish_receipts WHERE status IN ('pending','sending')"),
        needsReview: count("publish_receipts WHERE status='needs-review'"),
        pendingDirectory: count("host_forward_queue WHERE status='pending'") };
    },
  };
}
