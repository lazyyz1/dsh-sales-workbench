import { businessTimezone, instantForDate, shiftBusinessDate } from './business-clock.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { summarizeConfirmedDeals } from './customer-deals.mjs';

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
export function screenshotCustomers(db, tenant, start, end) {
  if (!tenant || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='confirmed_screenshot_batches'").get()) return [];
  const columns = new Set(db.prepare("PRAGMA table_info(confirmed_screenshot_batches)").all().map(r => r.name));
  const hasDrafts = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pending_screenshot_batches'").get();
  const owners = ['owner_id','person_id'].filter(key => columns.has(key)).map(key => "nullif(b." + key + ",'')");
  if (hasDrafts) owners.push("nullif(p.person_id,'')");
  // Upload observation precedes recognition. A fully deduplicated receipt can only date its own draft.
  const observed = `(SELECT round(unixepoch(min(e.observed_at),'subsec')*1000) FROM evidence_messages e
    WHERE e.batch_id=b.batch_id AND e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id)`;
  const uploaded = hasDrafts ? 'coalesce(' + observed + ',p.created_at)' : observed;
  return db.prepare(`SELECT b.corp_id AS corpId, b.customer_id AS customerId, b.committed_at AS confirmedAt,
      ${owners.length ? 'coalesce(' + [...owners,'NULL'].join(',') + ')' : 'NULL'} AS ownerId
    FROM confirmed_screenshot_batches b
    ${hasDrafts ? 'LEFT JOIN pending_screenshot_batches p ON p.batch_id=b.batch_id AND p.tenant_key=b.tenant_id AND p.corp_id=b.corp_id AND p.customer_id=b.customer_id' : ''}
    WHERE b.tenant_id=? AND ${columns.has('revoked_at') ? 'b.revoked_at IS NULL AND' : ''} b.committed_at>=? AND b.committed_at<?
      AND ${uploaded}>=? AND EXISTS (
        SELECT 1 FROM json_each(b.evidence_ids_json) ref JOIN evidence_messages e ON e.id=ref.value
        WHERE e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id
          AND e.direction='incoming' AND e.revoked_at IS NULL)`).all(tenant, start, end, start - DRAFT_GRACE_MS);
}

export function dailyInputs(db, tenant, start, end) {
  const exists = name => db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(name);
  const friends = tenant && exists('intake_event_facts') ? db.prepare(`SELECT DISTINCT customer_id AS customerId, owner_id AS ownerId
    FROM intake_event_facts WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added')
      AND unixepoch(occurred_at,'subsec')*1000>=? AND unixepoch(occurred_at,'subsec')*1000<?`).all(tenant,start,end) : [];
  const recordings = tenant && exists('phone_recordings') ? db.prepare(`SELECT customer_id AS customerId,
    body->>'$.businessOwner' AS businessOwner, body->>'$.uploadedBy' AS uploadedBy, body->>'$.uploadedAt' AS uploadedAt
    FROM phone_recordings WHERE tenant=? AND body->>'$.revokedAt' IS NULL
      AND unixepoch(body->>'$.uploadedAt','subsec')*1000>=? AND unixepoch(body->>'$.uploadedAt','subsec')*1000<?`).all(tenant, start, end) : [];
  const byCustomer = Map.groupBy(recordings, r => r.customerId);
  return { friends, screenshots: screenshotCustomers(db, tenant, start, end), recordings: lead => byCustomer.get(lead.id) };
}

export const dealRegistrationTime = row => row.confirmedAt || (row.source === 'manual' && row.createdAt);

export function dailyPreview({ date, today, window, people, leads, recordings, screenshots, friends = [], deals }) {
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
  const friendIds = new Map(people.map(p => [p.id, new Set()]));
  const intakeCustomers = new Set(friends.map(r => r.customerId));
  for (const { ownerId, customerId } of friends) {
    if (included.has(customerId)) friendIds.get(ownerId)?.add(customerId);
  }
  for (const lead of included.values()) {
    const added = lead.wecom?.addedAt || lead.enteredAt;
    if (lead.wecom && !intakeCustomers.has(lead.id) && contains(added)) {
      const owner = byId.get(lead.initialOwnerId ?? businessOwnerAt(lead, added));
      if (owner) friendIds.get(owner.id).add(lead.id);
    }
    for (const call of recordings?.(lead) || []) {
      const owner = byId.get(call.businessOwner ?? call.uploadedBy);
      if (owner && !call.revokedAt && contains(call.uploadedAt)) owner.phoneCalls++;
    }
  }
  const customers = new Map();
  for (const batch of screenshots) {
    const { customerId, corpId } = batch;
    const lead = included.get(customerId);
    const ownerId = batch.ownerId || (lead && businessOwnerAt(lead, new Date(batch.confirmedAt).toISOString()));
    if (!byId.has(ownerId) || !lead || (lead.wecom?.corpId && lead.wecom.corpId !== corpId)) continue;
    if (!customers.has(ownerId)) customers.set(ownerId, new Set());
    customers.get(ownerId).add(customerId);
  }
  const dayDeals = (deals || []).filter(row => byId.has(row.ownerId) && row.status === 'confirmed' &&
    contains(dealRegistrationTime(row)));
  const groups = Map.groupBy(dayDeals, row => row.ownerId);
  for (const row of rows) {
    const { count, amount, paid, payments } = summarizeConfirmedDeals(groups.get(row.id) || []);
    Object.assign(row, { wechatAdded: friendIds.get(row.id).size, communicationConfirmed: customers.get(row.id)?.size || 0, sales: count,
      saleAmount: amount, paymentAmount: paid, payments });
  }
  const totals = Object.fromEntries([...dailyMetrics.map(m => m.id), 'payments', 'newLeads', 'appointmentConfirmed',
    'diagnosisConfirmed'].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  totals.wechatAdded = new Set([...friendIds.values()].flatMap(ids => [...ids])).size;
  totals.communicationConfirmed = new Set([...customers.values()].flatMap(ids => [...ids])).size;
  const money = summarizeConfirmedDeals(dayDeals);
  Object.assign(totals, { saleAmount: money.amount, paymentAmount: money.paid });
  return { date, today, window, metrics: dailyMetrics, rows, totals, reviews: [], appointments: [], diagnoses: [],
    coverage: { sale: { missing: false }, payment: { missing: false } }, availableDates: [date] };
}
