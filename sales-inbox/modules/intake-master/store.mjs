import { createHash, randomUUID } from 'node:crypto';
import { HARD_CONSTRAINTS, INTAKE_EVENT_TYPES, WECOM_DELETE_TRANSFER_SOURCE, isWeComCustomerId,
  relationKey, validWeComId, validateIntakeEvent, weComCustomerId } from '../shared/contracts.mjs';
import { immediate, prefixHash } from './schema.mjs';
import { newFriendNoticeKey } from '../../wecom-new-friend-notices.mjs';
import { acquisitionKind, INTERNAL_TRANSFER_ADD_WAYS, isAddition, ledgerMethod } from './acquisition.mjs';

const windowMs = HARD_CONSTRAINTS.feishuIdempotencyWindowMs;
const iso = ms => new Date(ms).toISOString();
const backoff = attempt => Math.min(600_000, 15_000 * 2 ** Math.min(6, attempt - 1));
const corpColumns = ('name agent_id secret_enc callback_token_enc aes_key_enc feishu_app_id feishu_app_secret_enc ' +
  'feishu_base feishu_table feishu_chat_id business_line_routes_json cutoff_at status poll_interval_sec').split(' ');
export function selectPrimaryOwner(db, corpId, externalId) {
  return db.prepare(`SELECT follow_userid FROM intake_ledger WHERE corp_id=? AND external_userid=?
    AND friend_status='active' ORDER BY entered_at,follow_userid LIMIT 1`).get(corpId, externalId)?.follow_userid;
}

export function hasPublisherAuthority(db, corpId, targetKey) {
  return db.prepare(`SELECT owner FROM publisher_authority WHERE corp_id=? AND target_key IN (?, '*')
    ORDER BY (target_key=?) DESC LIMIT 1`).get(corpId, targetKey, targetKey)?.owner === 'm1';
}

function streamEvent(row) {
  return { ...row, timeProvisional: Boolean(row.timeProvisional), ...(row.type === 'profile_updated' && {
    memberName: row.followNameSnapshot, department: row.deptName, state: row.stateCode,
  }), stateChanged: Boolean(row.stateChanged), ...(row.type === 'owner_changed' && {
    previousOwnerUserid: row.prevFollowUserId, ownerUserid: row.followUserId,
  }) };
}

const eventColumns = `seq,prefix_hash AS prefixHash,event_key AS eventKey,corp_id AS corpId,customer_id AS customerId,
  event_version AS eventVersion,add_way AS addWay,time_provisional AS timeProvisional,
  external_userid AS externalId,follow_userid AS followUserId,prev_follow_userid AS prevFollowUserId,
  relation_epoch AS relationEpoch,customer_name AS customerName,follow_name_snapshot AS followNameSnapshot,
  primary_owner_userid AS primaryOwnerUserid,other_active_followers AS otherActiveFollowers,
  state_changed AS stateChanged,dept_name AS deptName,entered_at AS enteredAt,type,source,state_code AS stateCode,occurred_at AS occurredAt,created_at AS createdAt`;
// 恢复校验只能读取静态快照。沿用事件流的字段与类型，不启动写事务或迁移旧表。
export function* snapshotEvents(db) {
  for (const row of db.prepare('SELECT ' + eventColumns + ' FROM intake_events ORDER BY seq').iterate()) {
    yield streamEvent(row);
  }
}

const losses = new Map([
  ['deleted_by_customer', ['deleted_by_customer', 'customer']],
  ['deleted_by_staff', ['deleted_by_staff', 'staff']],
  ['transfer_deleted', ['transferred', 'transfer']],
]);
// WeCom internal transfer/share add_ways (201: 内部成员共享, 202: 管理员/负责人分配 / 在职或离职继承)
// still sync to Bitable, but must not spam new-lead group_notice alerts.
export { INTERNAL_TRANSFER_ADD_WAYS };
const isInternalTransfer = addWay => INTERNAL_TRANSFER_ADD_WAYS.has(Number(addWay));

function checkIds(...ids) {
  if (!ids.every(validWeComId)) throw new TypeError('Invalid WeCom identifier');
}

export function operationKey(parts) {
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

const noticeReceipts = `SELECT corp_id AS corpId,external_userid AS externalId,target_key AS chatId,
  idempotency_uuid AS idempotencyKey,first_attempt_at AS firstAttemptAt,attempts,status,
  feishu_msg_id AS messageId,json_extract(payload_json,'$.text') AS text,
  next_attempt_at AS nextAttemptAt, CASE WHEN status='sent' THEN updated_at END AS sentAtIso FROM publish_receipts
  WHERE kind='group_notice' AND status IN ('pending','sending','sent','needs-review')`;

function noticeReceipt(row) {
  if (!row) return null;
  const { sentAtIso, ...receipt } = row;
  return sentAtIso ? { ...receipt, sentAt: Date.parse(sentAtIso) } : receipt;
}

function noticeIdempotencyKey(chat, customerId, relationEpoch = 1) {
  const epoch = Number(relationEpoch) || 1;
  return newFriendNoticeKey(chat, epoch > 1 ? `${customerId}#epoch=${epoch}` : customerId);
}

export function readNoticeReceipt(db, corpId, externalId, chatId) {
  // Pre-routing databases have no awaiting_enrichment column.
  const routed = db.prepare("SELECT 1 FROM pragma_table_info('publish_receipts') WHERE name='awaiting_enrichment'").get();
  return noticeReceipt(db.prepare(noticeReceipts + ` AND corp_id=? AND external_userid=? AND target_key=?
    ${routed ? 'AND awaiting_enrichment=0' : ''} ORDER BY coalesce(json_extract(payload_json,'$.relationEpoch'),1) DESC,rowid DESC LIMIT 1`).get(corpId, externalId, chatId));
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

  const customerState = (corpId, externalId) => sql('SELECT * FROM intake_customer_state WHERE corp_id=? AND external_id=?').get(corpId, externalId);

  function appendEvent(e) {
    const prev = sql('SELECT seq,prefix_hash FROM intake_events ORDER BY seq DESC LIMIT 1').get();
    const seq = (prev?.seq ?? 0) + 1;
    const row = sql(`INSERT INTO intake_events(seq,prefix_hash,event_key,corp_id,customer_id,external_userid,
      follow_userid,prev_follow_userid,relation_epoch,customer_name,follow_name_snapshot,dept_name,entered_at,
      type,source,state_code,occurred_at,created_at,state_changed,primary_owner_userid,other_active_followers,
      event_version,add_way,time_provisional) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,2,?,?)
      RETURNING ${eventColumns}`).get(seq, prefixHash(prev?.prefix_hash, seq, e.eventKey), e.eventKey, e.corpId,
        e.customerId, e.externalId, e.followUserId, e.prevFollowUserId ?? null, e.relationEpoch,
        e.customerName ?? null, e.followNameSnapshot ?? null, e.deptName ?? null, e.enteredAt ?? null,
        e.type, e.source ?? null, e.stateCode ?? null, e.occurredAt, iso(now()), Number(e.stateChanged),
        selectPrimaryOwner(db, e.corpId, e.externalId) ?? null, activeOthers(e.corpId, e.customerId, e.followUserId),
        e.addWay ?? null, Number(Boolean(e.timeProvisional)));
    const event = streamEvent(row);
    if (!validateIntakeEvent(event)) throw new TypeError('Invalid intake event');
    return event;
  }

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

  function enqueuePublishes(corp, event, facts, restoredObservation = false, noticeOnly = false) {
    const { corpId, customerId, externalId, followUserId, relationEpoch, eventKey, deptName, type } = event;
    if (isIgnored(corpId, followUserId)) return;
    const base = corp.feishu_base;
    const table = corp.feishu_table;
    const tableKey = JSON.stringify([base, table]);
    const payload = { ...event, ...facts, base, table, tableKey };
    const added = type === 'added' || type === 're_added';
    function queue(kind, target, identity, waiting = false) {
      const key = operationKey([corpId, customerId, kind, target, ...identity]);
      sql(`INSERT INTO publish_receipts(op_key,kind,corp_id,customer_id,external_userid,target_key,
        idempotency_uuid,next_attempt_at,status,payload_json,updated_at,awaiting_enrichment,ledger_version) VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?,?)
        ON CONFLICT(op_key) DO NOTHING`).run(key, kind, corpId, customerId, externalId, target,
        kind === 'group_notice' ? noticeIdempotencyKey(target, customerId, relationEpoch) : null, now(), JSON.stringify(payload), iso(now()),
        Number(waiting), customerState(corpId, externalId)?.ledger_version ?? 0);
    }
    if (!noticeOnly && base && table) {
      if (added && !restoredObservation) queue('bitable_create', tableKey, []);
      const reopen = added && sql(`SELECT 1 FROM publish_receipts WHERE corp_id=? AND customer_id=?
        AND target_key=? AND kind='bitable_update' LIMIT 1`).get(corpId, customerId, tableKey);
      if (facts.profileUpdate || type === 'owner_changed' || reopen || (losses.has(type) && !facts.otherActiveFollowers)) {
        queue('bitable_update', tableKey, restoredObservation ? [eventKey, randomUUID()] : [eventKey]);
      }
    }
    if (added && !restoredObservation && !isInternalTransfer(facts.addWay) &&
        Date.parse(event.enteredAt || event.occurredAt) >= Date.parse(corp.cutoff_at)) {
      const imported = sql(`SELECT op_key,payload_json FROM publish_receipts WHERE corp_id=? AND external_userid=? AND kind='group_notice'
        AND (json_extract(payload_json,'$.handoff')=1 OR json_extract(payload_json,'$.text') IS NOT NULL)
        AND coalesce(json_extract(payload_json,'$.followUserId'),?)=?
        AND coalesce(json_extract(payload_json,'$.relationEpoch'),1)=? LIMIT 1`).get(corpId, externalId, followUserId, followUserId, relationEpoch);
      if (imported) {
        const legacy = JSON.parse(imported.payload_json);
        if (!legacy.followUserId) {
          sql('UPDATE publish_receipts SET payload_json=? WHERE op_key=?')
            .run(JSON.stringify({ ...payload, ...legacy, followUserId, relationEpoch }), imported.op_key);
        }
        return;
      }
      const chat = chatFor(corp, followUserId, deptName);
      const waiting = (eventKey.startsWith('poll:') && acquisitionKind(event) === 'pending') ||
        (facts.needsEnrichment && (event.timeProvisional || acquisitionKind(event) === 'pending' || facts.hasDepartmentRouting ||
        Object.keys(JSON.parse(corp.business_line_routes_json || '{}')?.deptName || {}).length > 0));
      if (chat || waiting) queue('group_notice', chat || '', [followUserId, relationEpoch], Boolean(waiting));
      if (waiting) sql(`UPDATE intake_ledger SET needs_enrichment=1 WHERE corp_id=? AND external_userid=?
        AND follow_userid=? AND relation_epoch=? AND friend_status='active'`).run(corpId,externalId,followUserId,relationEpoch);
    }
  }

  function record(input) {
    const { corpId, externalId, followUserId, prevFollowUserId = null, eventKey, source = null } = input;
    const key = relationKey(corpId, externalId, followUserId);
    if (prevFollowUserId !== null) checkIds(prevFollowUserId);
    const existing = input.type !== 'unknown_missing' &&
      sql('SELECT ' + eventColumns + ' FROM intake_events WHERE event_key=?').get(eventKey);
    if (existing) return { duplicated: true, event: streamEvent(existing) };
    if (sql('SELECT 1 FROM intake_deliveries WHERE event_key=?').get(eventKey)) return { duplicated: true, event: null };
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
      if (prev?.friend_status === 'active') {
        sql(`UPDATE intake_ledger SET friend_status='unknown_missing',last_observed_at=?,updated_at=?
        WHERE corp_id=? AND external_userid=? AND follow_userid=?`).run(occurredAt, stamp, corpId, externalId, followUserId);
        cancelWaitingNotice(prev);
        reconcileCustomerOwnerAndVersion(corp, externalId, randomUUID(), stamp);
      }
      return { event: null, otherActiveFollowers };
    }
    if (!eventKey?.trim()) throw new TypeError('Invalid intake event key');
    const activeAdd = added && prev?.friend_status === 'active';
    const fillsMissingProfile = activeAdd && occurredAt >= prev.entered_at && Boolean(
      (input.customerName && !prev.customer_name) ||
      (input.stateCode && !prev.state_code) ||
      (input.followNameSnapshot && (!prev.follow_name_snapshot || prev.follow_name_snapshot === followUserId)) ||
      (input.deptName && !prev.dept_name),
    );
    if ((activeAdd && (occurredAt >= prev.last_observed_at || fillsMissingProfile)) || type === 'profile_edit') {
      let current = prev;
      sql('INSERT INTO intake_deliveries VALUES (?)').run(eventKey);
      if (prev?.friend_status === 'active' && (occurredAt >= prev.last_observed_at || fillsMissingProfile)) {
        sql(`UPDATE intake_ledger SET customer_name=coalesce(?,customer_name),state_code=coalesce(?,state_code),
          follow_name_snapshot=coalesce(?,follow_name_snapshot),dept_name=coalesce(?,dept_name),
          needs_enrichment=max(needs_enrichment,?),profile_version=profile_version+1,updated_at=?
          WHERE corp_id=? AND external_userid=? AND follow_userid=?`).run((added ? prev.customer_name || input.customerName : input.customerName) ?? null,
          (added ? prev.state_code || input.stateCode : input.stateCode) ?? null,
          (prev.follow_name_snapshot === followUserId || !prev.follow_name_snapshot ? input.followNameSnapshot : prev.follow_name_snapshot) ?? null,
          (prev.dept_name || input.deptName) ?? null,
          Number(Boolean(input.needsEnrichment)), stamp, corpId, externalId, followUserId);
        current = getRelation(corpId, externalId, followUserId);
        publishProfileChange(corp, prev, current, occurredAt);
      }
      // A signed callback can confirm the exact add already discovered by polling.
      const confirmsPoll = activeAdd && (occurredAt === prev.entered_at || fillsMissingProfile) &&
        sql(`SELECT 1 FROM intake_events WHERE corp_id=? AND external_userid=? AND follow_userid=? AND relation_epoch=?
          AND type IN ('added','re_added') AND event_key LIKE 'poll:%' AND state_changed=1`)
          .get(corpId, externalId, followUserId, prev.relation_epoch);
      if (activeAdd && !confirmsPoll) {
        const event = appendEvent({ ...relationSnapshot(current), eventKey, type, source, occurredAt, stateChanged: false });
        return { duplicated: false, event, otherActiveFollowers };
      }
      return { duplicated: true, event: null, otherActiveFollowers };
    }
    if (type === 'profile_updated' || type === 'owner_changed' || !INTAKE_EVENT_TYPES.includes(type) || (type === 'transfer_deleted') !== (source === WECOM_DELETE_TRANSFER_SOURCE)) {
      throw new TypeError('Invalid intake event type or source');
    }
    const stale = prev && (occurredAt < prev.last_observed_at ||
      (losses.has(type) && prev.friend_status === 'active' && occurredAt < prev.entered_at));
    const reactivated = added && prev && prev.friend_status !== 'active' && !stale;
    if (reactivated) type = 're_added';
    const epoch = (prev?.relation_epoch ?? 1) + (reactivated ? 1 : 0);
    const loss = losses.get(type);
    const status = loss?.[0] ?? (added ? 'active' : prev?.friend_status ?? 'unknown_missing');
    const deletedBy = loss?.[1] ?? (added ? null : prev?.deleted_by ?? null);
    const deletedAt = loss ? occurredAt : added ? null : prev?.deleted_at ?? null;
    const name = input.customerName ?? prev?.customer_name ?? null;
    const followName = input.followNameSnapshot ?? prev?.follow_name_snapshot ?? followUserId;
    const dept = input.deptName ?? (reactivated ? null : prev?.dept_name ?? null);
    let entered = input.enteredAt != null ? iso(input.enteredAt) :
      reactivated ? occurredAt : prev?.entered_at ?? (added ? occurredAt : null);
    const inconsistentTime = reactivated && prev.deleted_at && entered <= prev.deleted_at;
    if (inconsistentTime) entered = occurredAt;
    const timeProvisional = added ? Boolean(!input.enteredAt || inconsistentTime) : Boolean(prev?.time_provisional);
    const state = input.stateCode ?? (reactivated ? null : prev?.state_code ?? null);
    const addWay = input.addWay ?? (reactivated ? null : prev?.add_way ?? null);
    const stateChanged = !stale && (prev?.friend_status !== status || prev?.relation_epoch !== epoch) && type !== 'transfer_fail';
    if (!stale && loss && !stateChanged) {
      sql(`UPDATE intake_ledger SET last_observed_at=? WHERE corp_id=? AND external_userid=? AND follow_userid=?`)
        .run(occurredAt, corpId, externalId, followUserId);
    } else if (stateChanged) {
      if (loss && prev) cancelWaitingNotice(prev);
      sql(`INSERT INTO intake_ledger(corp_id,external_userid,follow_userid,customer_id,relation_epoch,customer_name,
        follow_name_snapshot,dept_name,add_way,state_code,entered_at,friend_status,deleted_by,deleted_at,last_observed_at,updated_at,needs_enrichment,time_provisional)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(corp_id,external_userid,follow_userid) DO UPDATE SET
        relation_epoch=excluded.relation_epoch,customer_name=excluded.customer_name,follow_name_snapshot=excluded.follow_name_snapshot,
        dept_name=excluded.dept_name,add_way=excluded.add_way,state_code=excluded.state_code,entered_at=excluded.entered_at,
        friend_status=excluded.friend_status,deleted_by=excluded.deleted_by,deleted_at=excluded.deleted_at,
        last_observed_at=excluded.last_observed_at,updated_at=excluded.updated_at,needs_enrichment=excluded.needs_enrichment,
        time_provisional=excluded.time_provisional,profile_version=profile_version+1,enrichment_failures=0`).run(corpId, externalId, followUserId,
        customerId, epoch, name, followName, dept, addWay, state, entered, status, deletedBy, deletedAt, occurredAt, stamp,
        Number(Boolean(input.needsEnrichment)), Number(timeProvisional));
      sql("UPDATE master_meta SET value=json_remove(value,?) WHERE key='poll_missing_counts'").run('$."' + key + '"');
    }
    const created = appendEvent({ eventKey, corpId, customerId, externalId, followUserId, prevFollowUserId,
      relationEpoch: epoch, customerName: name, followNameSnapshot: followName, deptName: dept, enteredAt: entered,
      type, source, stateCode: state, occurredAt, stateChanged, addWay, timeProvisional });
    if (stateChanged) {
      reconcileCustomerOwnerAndVersion(corp, externalId, eventKey, occurredAt);
      enqueuePublishes(corp, created, { addWay, friendStatus: status, otherActiveFollowers,
        needsEnrichment: Boolean(input.needsEnrichment), hasDepartmentRouting: Boolean(input.hasDepartmentRouting) });
    }
    return { duplicated: false, event: created, otherActiveFollowers };
  }

  function cancelWaitingNotice(r) {
    sql(`UPDATE publish_receipts SET status='cancelled',awaiting_enrichment=0,last_error='relation_ended_before_enrichment',
      updated_at=? WHERE kind='group_notice' AND status IN ('pending','sending') AND first_attempt_at IS NULL
      AND awaiting_enrichment=1 AND corp_id=? AND external_userid=?
      AND json_extract(payload_json,'$.followUserId')=? AND json_extract(payload_json,'$.relationEpoch')=?`)
      .run(iso(now()), r.corp_id, r.external_userid, r.follow_userid, r.relation_epoch);
  }

  function relationSnapshot(r) {
    return { corpId: r.corp_id, customerId: r.customer_id, externalId: r.external_userid, followUserId: r.follow_userid,
      relationEpoch: r.relation_epoch, customerName: r.customer_name, followNameSnapshot: r.follow_name_snapshot,
      deptName: r.dept_name, enteredAt: r.entered_at, stateCode: r.state_code, addWay: r.add_way,
      timeProvisional: Boolean(r.time_provisional) };
  }

  function reconcileCustomerOwnerAndVersion(corp, externalId, cause, occurredAt) {
    const corpId = corp.corp_id;
    const state = customerState(corpId, externalId);
    const previous = state?.primary_owner || state?.last_published_owner || '';
    const owner = selectPrimaryOwner(db, corpId, externalId) ?? '';
    sql(`INSERT INTO intake_customer_state(corp_id,external_id,primary_owner,last_published_owner,ledger_version,updated_at)
      VALUES (?,?,?,?,1,?) ON CONFLICT(corp_id,external_id) DO UPDATE SET primary_owner=excluded.primary_owner,
      last_published_owner=excluded.last_published_owner,ledger_version=ledger_version+1,updated_at=excluded.updated_at`)
      .run(corpId, externalId, owner, owner || previous, iso(now()));
    if (!previous || !owner || owner === previous) return;
    const event = appendEvent({ ...relationSnapshot(getRelation(corpId, externalId, owner)), type: 'owner_changed',
      eventKey: 'owner:' + cause, prevFollowUserId: previous, occurredAt, stateChanged: true });
    enqueuePublishes(corp, event, { friendStatus: 'active' });
  }

  function publishProfileChange(corp, previous, current, occurredAt) {
    const improved = ['customer_name', 'follow_name_snapshot', 'dept_name', 'state_code', 'entered_at', 'add_way', 'time_provisional']
      .some(key => previous[key] !== current[key]);
    if (!improved) return;
    const event = appendEvent({ ...relationSnapshot(current), type: 'profile_updated', eventKey: 'profile:' + randomUUID(),
      occurredAt, stateChanged: false });
    reconcileCustomerOwnerAndVersion(corp, current.external_userid, event.eventKey, occurredAt);
    enqueuePublishes(corp, event, { friendStatus: current.friend_status, addWay: current.add_way, profileUpdate: true });
  }

  function applyEnrichment(previous, details) {
    return immediate(db, () => {
      const { corp_id: corpId, external_userid: externalId, follow_userid: user } = previous;
      const updated = sql(`UPDATE intake_ledger SET needs_enrichment=0,enrichment_failures=0,profile_version=profile_version+1,customer_name=coalesce(?,customer_name),
        follow_name_snapshot=?,dept_name=CASE WHEN ? THEN ? ELSE dept_name END,state_code=coalesce(state_code,?),remark=?,
        add_way=coalesce(?,add_way),entered_at=coalesce(?,entered_at),time_provisional=CASE WHEN ? THEN 0 ELSE time_provisional END,updated_at=?
        WHERE corp_id=? AND external_userid=? AND follow_userid=? AND friend_status='active' AND needs_enrichment=1
        AND relation_epoch=? AND profile_version=?`).run(details.customerName ?? null, details.followNameSnapshot,
        Number(details.employeeLookupSucceeded === true), details.deptName ?? '', details.stateCode ?? null, details.remark ?? null, details.addWay ?? null,
        details.enteredAt ?? null, Number(Boolean(details.enteredAt)), iso(now()), corpId, externalId, user, previous.relation_epoch, previous.profile_version);
      if (!updated.changes) return;
      const corp = getCorp(corpId);
      const r = getRelation(corpId, externalId, user);
      const original = sql(`SELECT ${eventColumns} FROM intake_events WHERE corp_id=? AND external_userid=?
        AND follow_userid=? AND state_changed=1 AND type IN ('added','re_added') ORDER BY seq DESC LIMIT 1`).get(corpId, externalId, user);
      if (!original) return;
      const profile = { ...streamEvent(original), ...relationSnapshot(r) };
      const facts = { friendStatus: 'active', addWay: r.add_way };
      publishProfileChange(corp, previous, r, iso(now()));
      if (original.eventVersion === 1) return;
      if (profile.timeProvisional || acquisitionKind(profile) === 'pending') {
        const waiting = sql(`SELECT op_key FROM publish_receipts WHERE kind='group_notice' AND corp_id=?
          AND customer_id=? AND json_extract(payload_json,'$.eventKey')=? AND awaiting_enrichment=1
          AND status='pending' AND first_attempt_at IS NULL`).get(corpId,profile.customerId,original.eventKey);
        if (!waiting) return;
        const attempts = previous.enrichment_failures + 1;
        if (attempts >= 5) {
          sql(`UPDATE publish_receipts SET status='needs-review',awaiting_enrichment=0,last_error='missing_add_method',
            updated_at=? WHERE op_key=?`).run(iso(now()),waiting.op_key);
        } else {
          sql(`UPDATE intake_ledger SET needs_enrichment=1,enrichment_failures=? WHERE corp_id=? AND external_userid=?
            AND follow_userid=? AND relation_epoch=?`).run(attempts,corpId,externalId,user,previous.relation_epoch);
        }
        return;
      }
      resolveNotice(corp, profile, facts);
    });
  }

  function resolveNotice(corp, profile, facts) {
    const notice = sql(`SELECT * FROM publish_receipts WHERE corp_id=? AND customer_id=? AND kind='group_notice'
      AND json_extract(payload_json,'$.eventKey')=?`).get(profile.corpId, profile.customerId, profile.eventKey);
    if (!notice) return enqueuePublishes(corp, profile, facts, false, true);
    if (notice.first_attempt_at !== null || !['pending','sending'].includes(notice.status)) return;
    const chat = chatFor(corp, profile.followUserId, profile.deptName);
    if (!chat || isInternalTransfer(facts.addWay) || Date.parse(profile.enteredAt) < Date.parse(corp.cutoff_at)) {
      sql('DELETE FROM publish_receipts WHERE op_key=?').run(notice.op_key);
      return;
    }
    sql(`UPDATE publish_receipts SET target_key=?,idempotency_uuid=?,payload_json=?,awaiting_enrichment=0,status='pending',
      next_attempt_at=?,lease_generation=lease_generation+1 WHERE op_key=?`).run(chat,
      noticeIdempotencyKey(chat, profile.customerId, profile.relationEpoch), JSON.stringify({ ...JSON.parse(notice.payload_json), ...profile, ...facts, chatId: chat }), now(), notice.op_key);
  }

  function failedEnrichment(row, observation) {
    return immediate(db, () => {
      const updated = sql(`UPDATE intake_ledger SET enrichment_failures=enrichment_failures+1
        WHERE corp_id=? AND external_userid=? AND follow_userid=? AND relation_epoch=? AND profile_version=?
        AND needs_enrichment=1 RETURNING enrichment_failures`).get(row.corp_id,row.external_userid,row.follow_userid,
          row.relation_epoch,row.profile_version);
      // After five failed lookups release just the notice. The ledger keeps retrying missing details.
      if (!updated || updated.enrichment_failures < 5) return;
      const notice = sql(`SELECT payload_json FROM publish_receipts WHERE corp_id=? AND external_userid=?
        AND awaiting_enrichment=1 AND json_extract(payload_json,'$.followUserId')=?
        AND json_extract(payload_json,'$.relationEpoch')=?`).get(row.corp_id,row.external_userid,row.follow_userid,row.relation_epoch);
      if (notice) {
        const degraded = { ...JSON.parse(notice.payload_json), ...observation, deptName: null };
        if (degraded.eventVersion !== 2 || acquisitionKind(degraded) === 'pending') return;
        resolveNotice(getCorp(row.corp_id), degraded, { addWay: degraded.addWay, routingDegraded: true });
      }
    });
  }

  // A callback accepted while a scan was in flight wins over that scan's snapshot.
  function finishScan(corpId, startCursor, seen, additions, skippedUsers = new Set(), visibleUsers, startedAt = now()) {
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
          reconcileCustomerOwnerAndVersion(getCorp(corpId), input.externalId, randomUUID(), iso(now()));
          const original = sql(`SELECT ${eventColumns} FROM intake_events WHERE corp_id=? AND external_userid=?
            AND follow_userid=? AND state_changed=1 AND type IN ('added','re_added') ORDER BY seq DESC LIMIT 1`).get(...ids);
          if (original) enqueuePublishes(getCorp(corpId), original, { friendStatus: 'active',
            addWay: prev.add_way, otherActiveFollowers: activeOthers(corpId, prev.customer_id, input.followUserId) }, true);
        } else record(input);
      }
      const counts = JSON.parse(sql("SELECT value FROM master_meta WHERE key='poll_missing_counts'").get().value);
      const rows = sql("SELECT * FROM intake_ledger WHERE corp_id=? AND friend_status='active'").all(corpId);
      for (const r of rows) {
        const key = relationKey(corpId, r.external_userid, r.follow_userid);
        if (changed.has(key) || seen.has(key) || skippedUsers.has(r.follow_userid) ||
            (visibleUsers && !visibleUsers.has(r.follow_userid))) delete counts[key];
        else if (counts[key]) {
          record({ eventKey: key, corpId, externalId: r.external_userid, followUserId: r.follow_userid,
            type: 'unknown_missing', occurredAt: now() });
          delete counts[key];
        } else counts[key] = 1;
      }
      sql("UPDATE master_meta SET value=? WHERE key='poll_missing_counts'").run(JSON.stringify(counts));
      // Only a completed scan can attest to uniqueness. Include raw sightings even if
      // a stale add was suppressed, and invalidate callbacks racing this scan.
      const verified = new Set(), ambiguous = new Set();
      for (const key of seen) {
        const [, external, member] = key.split(':');
        if (verified.has(external) || !visibleUsers?.has(member) || skippedUsers.has(member)) ambiguous.add(external);
        verified.add(external);
      }
      for (const key of changed) ambiguous.add(key.split(':')[1]);
      const singles = rows.filter(r => {
        const key = relationKey(corpId, r.external_userid, r.follow_userid);
        return seen.has(key) && !ambiguous.has(r.external_userid);
      }).map(r => [r.external_userid, r.follow_userid, r.relation_epoch, r.entered_at]);
      sql('INSERT INTO master_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run('claim-scan:' + corpId, JSON.stringify({ startedAt, cursor: watermark(),
          // Old readers must still see no eligible rows on a partial scan.
          ...(skippedUsers.size ? { singles: [], needsDetail: singles } : { singles }) }));
    });
  }

  function listEventsSince(cursor = 0, limit = 200, { checkpointSeq = 0, includeProfileUpdates = false } = {}) {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1 ||
        !Number.isSafeInteger(checkpointSeq) || checkpointSeq < 0) {
      throw new TypeError('Invalid event cursor or limit');
    }
    return immediate(db, () => {
      const filter = includeProfileUpdates === true ? '' :
        " AND type IN ('added','re_added','deleted_by_customer','deleted_by_staff','transfer_deleted','owner_changed','transfer_fail')";
      const events = sql('SELECT ' + eventColumns + ' FROM intake_events WHERE seq>?' + filter + ' ORDER BY seq LIMIT ?').all(cursor, limit);
      const head = watermark();
      // A v1 reader stops only at watermark and cannot advance over a metadata-only tail.
      const visibleHead = filter ? sql('SELECT coalesce(max(seq),0) AS n FROM intake_events WHERE 1=1' + filter).get().n : head;
      const nextCursor = events.at(-1)?.seq ?? cursor;
      const checkpoint = sql('SELECT event_key,prefix_hash FROM intake_events WHERE seq=?').get(checkpointSeq);
      const checkpointEventKey = checkpoint?.event_key ?? null;
      const checkpointPrefixHash = checkpoint?.prefix_hash ?? null;
      const page = events.map(streamEvent);
      for (const event of page) {
        if (event.eventVersion !== 1 || !event.stateChanged || !isAddition(event.type)) continue;
        const method = ledgerMethod(event, getRelation(event.corpId, event.externalId, event.followUserId));
        if (method) event.ledgerAddWay = method;
      }
      return { instanceEpoch: getInstanceEpoch(), checkpointSeq, checkpointEventKey, checkpointPrefixHash, events: page,
        nextCursor, nextCursorSeq: nextCursor >= visibleHead ? head : nextCursor, watermark: visibleHead };
    });
  }

  function claimDuePublishes(limit = 50, at = now()) {
    return immediate(db, () => {
      const next = sql(`SELECT r.op_key FROM publish_receipts r WHERE r.awaiting_enrichment=0
        AND r.status IN ('pending','sending') AND r.next_attempt_at<=?
        AND NOT EXISTS (SELECT 1 FROM publish_receipts active WHERE active.corp_id=r.corp_id
          AND active.target_key=r.target_key AND active.external_userid=r.external_userid AND active.op_key<>r.op_key
          AND active.status='sending' AND active.next_attempt_at>?)
        ORDER BY r.next_attempt_at,r.rowid LIMIT 1`);
      const claim = sql(`UPDATE publish_receipts SET status='sending',lease_generation=lease_generation+1,
        claimed_at=?,next_attempt_at=?,updated_at=? WHERE op_key=? RETURNING *,lease_generation AS leaseGeneration`);
      const rows = [];
      while (rows.length < limit) {
        const row = next.get(at, at);
        if (!row) break;
        rows.push(claim.get(at, at + 60_000, iso(at), row.op_key));
      }
      return rows;
    });
  }

  const leaseFilter = " WHERE op_key=? AND lease_generation=? AND status='sending'";
  function markAttemptStarted(key, generation, at = now()) {
    return sql('UPDATE publish_receipts SET first_attempt_at=coalesce(first_attempt_at,?),attempts=attempts+1' +
      leaseFilter + ' AND next_attempt_at>?').run(at, key, generation, at).changes > 0;
  }
  function setNeedsReview(key, generation, reason = '飞书幂等窗口已到期') {
    return sql("UPDATE publish_receipts SET status='needs-review',last_error=?,updated_at=?" + leaseFilter)
      .run(reason, iso(now()), key, generation).changes > 0;
  }
  function deferReceipt(key, generation, reason, delayMs = 10_000) {
    return sql("UPDATE publish_receipts SET status='pending',last_error=?,next_attempt_at=?,updated_at=?" + leaseFilter)
      .run(String(reason).slice(0, 500), now() + delayMs, iso(now()), key, generation).changes > 0;
  }
  function cancelReceipt(key, generation, reason) {
    return sql("UPDATE publish_receipts SET status='cancelled',awaiting_enrichment=0,last_error=?,updated_at=?" + leaseFilter + ' AND first_attempt_at IS NULL')
      .run(String(reason).slice(0, 500), iso(now()), key, generation).changes > 0;
  }
  function reconcileCard(row) {
    const state = customerState(row.corp_id, row.external_userid);
    if (!state || state.ledger_version <= row.ledger_version) return;
    const queued = sql(`SELECT op_key,status,attempts FROM publish_receipts WHERE corp_id=? AND external_userid=? AND target_key=?
      AND kind='bitable_update' AND status IN ('pending','sending') AND ledger_version=?
      ORDER BY (status='pending') DESC LIMIT 1`).get(row.corp_id, row.external_userid, row.target_key, state.ledger_version);
    if (queued) {
      // A newer PUT might already have landed, with its response still in flight.
      if (queued.status === 'sending' && queued.attempts > 0) {
        sql(`UPDATE publish_receipts SET status='pending',lease_generation=lease_generation+1,
          next_attempt_at=?,updated_at=? WHERE op_key=?`).run(now(), iso(now()), queued.op_key);
      }
      return;
    }
    const current = state.primary_owner ? getRelation(row.corp_id, row.external_userid, state.primary_owner) :
      sql(`SELECT * FROM intake_ledger WHERE corp_id=? AND external_userid=?
        ORDER BY (friend_status<>'unknown_missing') DESC,last_observed_at DESC,follow_userid LIMIT 1`).get(row.corp_id, row.external_userid);
    if (!current) return;
    const [base, table] = JSON.parse(row.target_key);
    const target = { ...getCorp(row.corp_id), feishu_base: base, feishu_table: table };
    // An unconfirmed absence retains the last confirmed card status.
    const confirmed = current.friend_status === 'unknown_missing' ? sql(`SELECT payload_json FROM publish_receipts
      WHERE corp_id=? AND customer_id=? AND target_key=? AND kind IN ('bitable_update','bitable_create')
      ORDER BY ledger_version DESC,rowid DESC LIMIT 1`).get(row.corp_id, row.customer_id, row.target_key) : null;
    const lastCard = confirmed && JSON.parse(confirmed.payload_json);
    enqueuePublishes(target, { ...relationSnapshot(current), eventKey: 'correct:' + randomUUID(), type: 'profile_updated',
      occurredAt: lastCard?.occurredAt ?? current.deleted_at ?? current.last_observed_at },
      { profileUpdate: true, addWay: current.add_way, friendStatus: lastCard?.friendStatus ?? current.friend_status });
  }

  function finishAttempt(key, generation, writeback) {
    return immediate(db, () => {
      const row = sql('SELECT * FROM publish_receipts WHERE op_key=?').get(key);
      if (!row) return false;
      const saved = writeback(row);
      // A timeout or a fenced-out writeback can follow a successful remote PUT.
      if (row.kind === 'bitable_create' || (row.kind === 'bitable_update' &&
          (row.attempts > 0 || row.lease_generation !== generation || row.next_attempt_at <= now()))) reconcileCard(row);
      return saved;
    });
  }

  function markPublished(key, generation, { recordId = null, messageId = null }) {
    return finishAttempt(key, generation, () => sql("UPDATE publish_receipts SET status='sent',feishu_record_id=?,feishu_msg_id=?,last_error=NULL,updated_at=?" +
      leaseFilter).run(recordId, messageId, iso(now()), key, generation).changes > 0);
  }
  function markNeedsReview(key, generation, reason) {
    return finishAttempt(key, generation, () => setNeedsReview(key, generation, reason));
  }
  function markRetry(key, generation, reason) {
    return finishAttempt(key, generation, row => {
      const remaining = row.first_attempt_at === null ? Infinity : row.first_attempt_at + windowMs - now();
      if (remaining <= 0) return setNeedsReview(key, generation);
      return deferReceipt(key, generation, reason, Math.min(remaining, backoff(Math.max(row.attempts, 1))));
    });
  }

  function setPublisherOwner(corpId, targetKey, owner, { ifAbsent = false } = {}) {
    checkIds(corpId);
    if (!targetKey || typeof targetKey !== 'string' || !owner || typeof owner !== 'string') throw new TypeError('Invalid publisher authority');
    sql(`INSERT INTO publisher_authority VALUES (?,?,?,?) ON CONFLICT(corp_id,target_key)
      DO UPDATE SET owner=excluded.owner,updated_at=excluded.updated_at WHERE ?=0`).run(corpId, targetKey, owner, now(), Number(ifAbsent));
  }

  function handoffNoticeReceipt({ corpId, externalId, chatId, idempotencyKey, firstAttemptAt, attempts, text, status = 'sending', messageId, payload = {} }) {
    checkIds(corpId, externalId);
    if (!chatId || !idempotencyKey || !Number.isSafeInteger(firstAttemptAt) || firstAttemptAt < 0 ||
        !Number.isSafeInteger(attempts) || attempts < 1 || !['sending','sent','needs-review'].includes(status) ||
        (status === 'sending' && (typeof text !== 'string' || !text))) throw new TypeError('Invalid legacy notice');
    return immediate(db, () => {
      const customerId = weComCustomerId(corpId, externalId);
      const candidates = sql(`SELECT * FROM publish_receipts WHERE corp_id=? AND external_userid=? AND kind='group_notice'
        AND (? IS NULL OR json_extract(payload_json,'$.followUserId')=?)
        AND (? IS NULL OR json_extract(payload_json,'$.relationEpoch')=?)`).all(corpId, externalId,
          payload.followUserId ?? null, payload.followUserId ?? null, payload.relationEpoch ?? null, payload.relationEpoch ?? null);
      const matchingChat = candidates.filter(row => row.target_key === chatId);
      const matches = matchingChat.length ? matchingChat : candidates;
      if (matches.length > 1) throw new Error('Ambiguous legacy notice handoff');
      const original = matches[0];
      if (original && (original.first_attempt_at !== null || original.status === 'sent')) {
        if (original.idempotency_uuid === idempotencyKey) return original.op_key;
        throw new Error('M1 notice already attempted');
      }
      const key = original?.op_key ?? operationKey([corpId, customerId, 'legacy_notice', idempotencyKey]);
      const body = { ...(original && JSON.parse(original.payload_json)), ...payload, customerId, corpId, externalId, chatId, text, handoff: true };
      sql(`INSERT INTO publish_receipts(op_key,kind,corp_id,customer_id,external_userid,target_key,idempotency_uuid,
        first_attempt_at,attempts,payload_json,status,next_attempt_at,updated_at,feishu_msg_id) VALUES (?,'group_notice',?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(op_key) DO UPDATE SET target_key=excluded.target_key,idempotency_uuid=excluded.idempotency_uuid,
        first_attempt_at=excluded.first_attempt_at,attempts=excluded.attempts,payload_json=excluded.payload_json,
        status=excluded.status,feishu_msg_id=excluded.feishu_msg_id,awaiting_enrichment=0,next_attempt_at=excluded.next_attempt_at,lease_generation=lease_generation+1,
        updated_at=excluded.updated_at`).run(key,corpId,customerId,externalId,chatId,idempotencyKey,firstAttemptAt,attempts,
          JSON.stringify(body),status === 'sending' ? 'pending' : status,now(),iso(now()),messageId ?? null);
      return key;
    });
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
    // 跨租约、跨进程的建字段/建行栅栏。超时后只许查证，不能靠重新领取任务解除。
    reserveCreate: token => sql('INSERT OR IGNORE INTO master_meta(key,value) VALUES (?,?)')
      .run('create:' + token, iso(now())).changes > 0,
    releaseCreate: token => sql('DELETE FROM master_meta WHERE key=?').run('create:' + token),
    hasNoticeReceiptFor: (corpId, externalId, chatId) => readNoticeReceipt(db, corpId, externalId, chatId),
    exportNoticeReceipts: () => sql(noticeReceipts + ' AND awaiting_enrichment=0 ORDER BY rowid').all().map(noticeReceipt),
    setPublisherOwner, isM1UniquePublisher: (id, target) => hasPublisherAuthority(db, id, target), handoffNoticeReceipt, upsertCorp, getCorp, listCorps, getDefaultCorp: () => sql("SELECT * FROM wecom_corps WHERE status='active' ORDER BY rowid LIMIT 1").get(),
    getInstanceEpoch, getRelation, watermark, finishScan, listEventsSince, listEventsAfter: listEventsSince, claimDuePublishes,
    claimNextReceipt: at => claimDuePublishes(1, at)[0], markAttemptStarted, markPublished, markNeedsReview, deferReceipt, cancelReceipt, markRetry,
    ownsLease: (key, generation) => Boolean(sql('SELECT 1 FROM publish_receipts' + leaseFilter).get(key, generation)),
    pendingEnrichment: corpId => sql(`SELECT * FROM intake_ledger WHERE corp_id=? AND friend_status='active'
      AND needs_enrichment=1 ORDER BY updated_at,external_userid,follow_userid LIMIT 200`).all(corpId),
    applyEnrichment, failedEnrichment,
    isOriginalRelation(row) {
      const first = sql(`SELECT follow_userid,relation_epoch FROM intake_events WHERE corp_id=? AND customer_id=?
        AND state_changed=1 AND type IN ('added','re_added') ORDER BY seq LIMIT 1`).get(row.corp_id, row.customer_id);
      return first?.follow_userid === row.follow_userid && first.relation_epoch === row.relation_epoch;
    },
    primaryRelation(corpId, externalId) {
      const owner = selectPrimaryOwner(db, corpId, externalId);
      return owner && getRelation(corpId, externalId, owner);
    },
    addIgnoredMember(corpId, userid, reason = null) {
      checkIds(corpId, userid);
      sql(`INSERT INTO ignored_members VALUES (?,?,?,?) ON CONFLICT(corp_id,userid) DO UPDATE SET reason=excluded.reason`)
        .run(corpId, userid, reason, iso(now()));
    },
    removeIgnoredMember: (id, user) => sql('DELETE FROM ignored_members WHERE corp_id=? AND userid=?').run(id, user),
    isIgnored, recordRelationEvent: input => immediate(db, () => record(input)),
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
