import { reviewedCalls } from './markdown-calls.mjs';
import { businessTimezone, instantForDate, shiftBusinessDate } from './business-clock.mjs';
import { businessOwnerAt, communicationMember } from './business-ownership.mjs';
import { summarizeConfirmedDeals } from './customer-deals.mjs';
import { hasAcquisitionKind } from './modules/intake-master/acquisition.mjs';
import { acquisitionSource, customerAcquisitions, countAcquisitions, emptyAcquisitions, intakeFactSource } from './daily-acquisitions.mjs';

export const dailyMetrics = [
  ['wechatAdded', '新加好友'], ['communicationConfirmed', '有效沟通'], ['phoneCalls', '打电话'],
  ['sales', '成交单数'], ['saleAmount', '成交金额'], ['paymentAmount', '收款'],
].map(([id, label]) => ({ id, label }));

export function dailyWindow(date, profile) {
  const timezone = profile?.timezone || businessTimezone;
  const cutoff = profile?.daily?.cutoff || '22:00';
  const previous = shiftBusinessDate(date, -1);
  return { start: instantForDate(previous, cutoff, timezone), end: instantForDate(date, cutoff, timezone),
    label: previous + ' ' + cutoff + ' 至 ' + date + ' ' + cutoff, timezone };
}

// 按确认时间归日；草稿可跨 22:00（21:50 上传、22:05 确认计入次日），但识别出的消息若是旧截图去重回来的则不计。
const DRAFT_GRACE_MS = 6 * 3600000;
function screenshotSource(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(confirmed_screenshot_batches)").all().map(r => r.name));
  const hasDrafts = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pending_screenshot_batches'").get();
  const owners = ['owner_id','person_id'].filter(key => columns.has(key)).map(key => "nullif(b." + key + ",'')");
  if (hasDrafts) owners.push("nullif(p.person_id,'')");
  // Upload observation precedes recognition. A fully deduplicated receipt can only date its own draft.
  const observed = `(SELECT round(unixepoch(min(e.observed_at),'subsec')*1000) FROM evidence_messages e
    WHERE e.batch_id=b.batch_id AND e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id)`;
  const uploaded = hasDrafts ? 'coalesce(' + observed + ',p.created_at)' : observed;
  return { owner: owners.length ? 'coalesce(' + [...owners,'NULL'].join(',') + ')' : 'NULL',
    from: `FROM confirmed_screenshot_batches b
      ${hasDrafts ? 'LEFT JOIN pending_screenshot_batches p ON p.batch_id=b.batch_id AND p.tenant_key=b.tenant_id AND p.corp_id=b.corp_id AND p.customer_id=b.customer_id' : ''}`,
    active: columns.has('revoked_at') ? 'b.revoked_at IS NULL' : '1',
    effectiveSince: start => `${uploaded} >= (${start} - ${DRAFT_GRACE_MS}) AND EXISTS (
        SELECT 1 FROM json_each(b.evidence_ids_json) ref JOIN evidence_messages e ON e.id=ref.value
        WHERE e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id
          AND e.direction='incoming' AND e.revoked_at IS NULL)` };
}

export function screenshotCustomers(db, tenant, start, end) {
  if (!tenant || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='confirmed_screenshot_batches'").get()) return [];
  const source = screenshotSource(db);
  return db.prepare(`SELECT b.corp_id AS corpId,b.customer_id AS customerId,b.committed_at AS confirmedAt,
    ${source.owner} AS ownerId ${source.from} WHERE b.tenant_id=? AND ${source.active}
    AND b.committed_at>=? AND b.committed_at<? AND ${source.effectiveSince('?')}`).all(tenant,start,end,start);
}

// One group per customer and corp, retaining receipt ownership for historical handoffs.
export function boardScreenshotStats(db, tenant, windows, weekStart, at) {
  const source = screenshotSource(db);
  const evidence = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_messages'").get();
  const effective = evidence ? `w.start IS NOT NULL AND ${source.effectiveSince('w.start')}` : '0';
  return db.prepare(`WITH windows AS MATERIALIZED (
      SELECT value->>0 AS start,value->>1 AS end FROM json_each(?))
    SELECT b.corp_id AS corpId,b.customer_id AS customerId,max(b.committed_at) AS lastAt,
      max(b.committed_at BETWEEN ? AND ?) AS doneThisWeek,
      json_group_array(json_object('ownerId',${source.owner},'confirmedAt',b.committed_at)
        ORDER BY b.committed_at,b.batch_id) FILTER (WHERE ${effective}) AS receipts
    ${source.from} LEFT JOIN windows w ON b.committed_at>=w.start AND b.committed_at<w.end
    WHERE b.tenant_id=? AND ${source.active} GROUP BY b.corp_id,b.customer_id`)
    .all(JSON.stringify(windows.map(w => [w.start,w.end])),weekStart,at,tenant);
}

export function windowRecordings(db, tenant, start, end) {
  if (!tenant || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='phone_recordings'").get()) return () => [];
  const recordings = db.prepare(`SELECT customer_id AS customerId,
    body->>'$.workMemberId' AS workMemberId, body->>'$.occurredAt' AS occurredAt,
    body->>'$.businessOwner' AS businessOwner, body->>'$.uploadedBy' AS uploadedBy, body->>'$.uploadedAt' AS uploadedAt
    FROM phone_recordings WHERE tenant=? AND body->>'$.revokedAt' IS NULL
      AND unixepoch(body->>'$.uploadedAt','subsec')*1000>=? AND unixepoch(body->>'$.uploadedAt','subsec')*1000<?`).all(tenant, start, end);
  const byCustomer = Map.groupBy(recordings, r => r.customerId);
  const docs=Map.groupBy(reviewedCalls(db,tenant,start,end),r=>JSON.stringify([r.corpId,r.customerId]));
  return lead => {
    const md=docs.get(JSON.stringify([lead.wecom?.corpId,lead.id]));
    const rows=byCustomer.get(lead.id);
    return md ? [...(rows||[]),...md] : rows;
  };
}

export function dailyInputs(db, tenant, start, end, rosterStart, options) {
  const exists = name => db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(name);
  const hasIntake = tenant && exists('intake_event_facts');
  const facts = intakeFactSource(db, options?.includeReplay);
  const classified = hasIntake && hasAcquisitionKind(db);
  const eligible = classified ? "(acquisition_kind IS NULL OR acquisition_kind='external')" : '1';
  const friends = rosterStart == null && hasIntake ? db.prepare(`SELECT customer_id AS customerId, owner_id AS ownerId
    FROM ${facts} WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added') AND ${eligible}
      AND unixepoch(occurred_at,'subsec')*1000>=? AND unixepoch(occurred_at,'subsec')*1000<?
    ORDER BY unixepoch(occurred_at,'subsec'),owner_id`).all(tenant,start,end) : [];
  // Keep customers with older facts too, so a fallback timestamp cannot count them a second time.
  const additions = rosterStart != null && hasIntake ? db.prepare(`WITH added AS (
    SELECT customer_id, CASE WHEN ${eligible} THEN round(unixepoch(occurred_at,'subsec')*1000) ELSE -1 END AS at FROM ${facts}
    WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added'))
    SELECT customer_id, max(at>=? AND at<?) AS today, max(at>=? AND at<?) AS recent
    FROM added GROUP BY customer_id`).all(tenant,start,end,rosterStart,end) : [];
  return { tenant, friends, acquisition: acquisitionSource(db, tenant, options), additions: new Map(additions.map(row => [row.customer_id,row])),
    screenshots: exists('evidence_messages') ? screenshotCustomers(db, tenant, start, end) : [],
    recordings: windowRecordings(db, tenant, start, end) };
}

// 同一份客户事件和录音供按人、按号及看板统计。录音按上传时间，不能用通话时间或入档 touch。
export function effectiveCommunications(lead, recordings, contains = () => true, people) {
  const result = [];
  for (const event of lead.events ?? []) {
    if (!Array.isArray(event?.quickTags) || event.type === 'attempt' || event.revokedAt ||
        !(event.quickTags.includes('挖出痛点') || event.quickTags.includes('已接通')) || !contains(event.at)) continue;
    const ownerId = people && !people.has(event.employeeId) ? businessOwnerAt(lead, event.at) : event.employeeId;
    result.push({ ownerId, at: event.at, member:event.workMemberId || communicationMember(lead,ownerId,event.at) });
  }
  for (const call of recordings?.(lead) ?? []) {
    if (!call.revokedAt && contains(call.uploadedAt)) {
      const ownerId = call.businessOwner ?? call.uploadedBy;
      result.push({ ownerId, at: call.uploadedAt, recording: true,
        member:call.workMemberId || communicationMember(lead,ownerId,call.occurredAt || call.uploadedAt) });
    }
  }
  return result;
}

export const dealRegistrationTime = row => row.confirmedAt || (row.source === 'manual' && row.createdAt);

export function dailyPreview({ date, today, window, people, leads, recordings, tenant, friends = [], deals, acquisition }) {
  const contains = value => {
    if (!value) return false;
    const at = new Date(value).getTime();
    return at >= window.start && at < window.end;
  };
  const rows = people.map(({ id, name, status }) => ({ id, name, ...(status === 'disabled' && { status }),
    wechatAdded: 0, communicationConfirmed: 0, phoneCalls: 0, sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0,
    appointmentConfirmed: 0, diagnosisConfirmed: 0, newLeads: 0 }));
  const byId = new Map(rows.map(row => [row.id, row]));
  const included = new Map(leads.map(lead => [lead.id, lead]));
  const customers = new Map(people.map(p => [p.id, new Set()]));
  // 同日跨人重加只归首条可见接待事实。即便事实不在人员范围内，也不能回退到首次添加重复归账。
  const intakeOwners = new Map();
  const acquisitions = emptyAcquisitions();
  for (const { ownerId, customerId } of friends) {
    if (!intakeOwners.get(customerId)) intakeOwners.set(customerId, byId.get(ownerId));
  }
  for (const lead of included.values()) {
    if (tenant && lead.tenantKey && lead.tenantKey !== tenant) continue;
    const result = customerAcquisitions(lead, acquisition, window, date);
    const owner = !acquisition && intakeOwners.has(lead.id) ? intakeOwners.get(lead.id) : byId.get(result.winner?.owner);
    countAcquisitions(acquisitions, result, r => byId.has(r.owner));
    if (byId.has(lead.owner?.id)) {
      acquisitions.held++;
      acquisitions.pending += result.pending;
    }
    if (owner) {
      owner.wechatAdded++;
      if (result.winner) (owner.acquisitionRefs ??= []).push(result.winner.ref);
    }
    for (const { ownerId, recording } of effectiveCommunications(lead, recordings, contains, byId)) {
      if (!byId.has(ownerId)) continue;
      customers.get(ownerId).add(lead.id);
      if (recording) byId.get(ownerId).phoneCalls++;
    }
  }
  const dayDeals = (deals || []).filter(row => byId.has(row.ownerId) && row.status === 'confirmed' &&
    contains(dealRegistrationTime(row)));
  const groups = Map.groupBy(dayDeals, row => row.ownerId);
  for (const row of rows) {
    const { count, amount, paid, payments } = summarizeConfirmedDeals(groups.get(row.id) || []);
    Object.assign(row, { communicationConfirmed: customers.get(row.id).size, sales: count,
      saleAmount: amount, paymentAmount: paid, payments });
  }
  const totals = Object.fromEntries([...dailyMetrics.map(m => m.id), 'payments', 'newLeads', 'appointmentConfirmed',
    'diagnosisConfirmed'].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  totals.communicationConfirmed = new Set([...customers.values()].flatMap(ids => [...ids])).size;
  const money = summarizeConfirmedDeals(dayDeals);
  Object.assign(totals, { saleAmount: money.amount, paymentAmount: money.paid });
  return { date, today, window, acquisitions, metrics: dailyMetrics, rows, totals, reviews: [], appointments: [], diagnoses: [],
    coverage: { sale: { missing: false }, payment: { missing: false } }, availableDates: [date] };
}
