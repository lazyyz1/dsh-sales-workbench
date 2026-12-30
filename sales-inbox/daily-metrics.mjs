import { legacyArchiveActor } from './followup-events.mjs';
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

// Confirmed, new screenshot evidence counts on the upload day, regardless of
// message direction or the historical chat timestamp. A replay has no new rows.
function screenshotSource(db) {
  const columns = name=>new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(r=>r.name));
  const batches=columns('confirmed_screenshot_batches');
  const drafts=columns('pending_screenshot_batches');
  const owners=['owner_id','person_id'].filter(key=>batches.has(key)).map(key=>"nullif(b."+key+",'')");
  if (drafts.has('person_id')) owners.push("nullif(p.person_id,'')");
  return {
    owner:owners.length?'coalesce('+[...owners,'NULL'].join(',')+')':'NULL',
    joins:drafts.size?'LEFT JOIN pending_screenshot_batches p ON p.batch_id=b.batch_id AND p.tenant_key=b.tenant_id AND p.corp_id=b.corp_id AND p.customer_id=b.customer_id':'',
    at:"coalesce(round(unixepoch(e.observed_at,'subsec')*1000),b.committed_at)",
    active:batches.has('revoked_at')?'b.revoked_at IS NULL':'1',
  };
}

// Each batch is returned once. Old schemas without messages still provide
// the confirmation timestamps used by upload reminders, but no follow-up credit.
function screenshotBatches(db, tenant, {start,end}={}) {
  if (!tenant) return [];
  const source=screenshotSource(db);
  const evidence=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_messages'").get();
  const join=evidence ? `LEFT JOIN json_each(b.evidence_ids_json) ref
    LEFT JOIN evidence_messages e ON e.id=ref.value AND e.batch_id=b.batch_id
      AND e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id
      AND e.revoked_at IS NULL AND e.source='screenshot_vlm'
      AND e.direction IN ('incoming','outgoing') AND trim(e.content)<>''
      AND trim(e.content) NOT IN ('未接通','对方未接听','对方已取消','已取消','未接听','无应答')` : '';
  const time=evidence ? 'min('+source.at+') FILTER (WHERE e.id IS NOT NULL)' : 'NULL';
  const range=start!=null?'HAVING uploadedAt>=? AND uploadedAt<?':'';
  return db.prepare(`SELECT b.corp_id AS corpId,b.customer_id AS customerId,b.committed_at AS confirmedAt,
    ${time} AS uploadedAt,${source.owner} AS ownerId
    FROM confirmed_screenshot_batches b ${source.joins} ${join}
    WHERE b.tenant_id=? AND ${source.active}
    GROUP BY b.batch_id ${range} ORDER BY uploadedAt,b.batch_id`).all(tenant,...(range?[start,end]:[]));
}

export function screenshotCustomers(db,tenant,start,end) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='confirmed_screenshot_batches'").get()) return [];
  return screenshotBatches(db,tenant,{start,end});
}

export function boardScreenshotStats(db,tenant,windows,weekStart,at) {
  const grouped=new Map();
  for (const batch of screenshotBatches(db,tenant)) {
    const {corpId,customerId,confirmedAt,uploadedAt}=batch;
    const key=JSON.stringify([corpId,customerId]);
    if (!grouped.has(key)) grouped.set(key,{corpId,customerId,lastAt:0,doneThisWeek:false,receipts:[]});
    const row=grouped.get(key);
    row.lastAt=Math.max(row.lastAt,confirmedAt);
    if (confirmedAt>=weekStart && confirmedAt<=at) row.doneThisWeek=true;
    if (uploadedAt!=null && windows.some(w=>uploadedAt>=w.start && uploadedAt<w.end)) row.receipts.push(batch);
  }
  return [...grouped.values()];
}

export function windowRecordings(db, tenant, start, end, customerIds) {
  if (!tenant || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='phone_recordings'").get()) return () => [];
  const filter = customerIds ? 'AND customer_id IN (SELECT value FROM json_each(?))' : '';
  const recordings = db.prepare(`SELECT customer_id AS customerId,
    body->>'$.workMemberId' AS workMemberId, body->>'$.occurredAt' AS occurredAt,
    body->>'$.businessOwner' AS businessOwner, body->>'$.uploadedBy' AS uploadedBy, body->>'$.uploadedAt' AS uploadedAt
    FROM phone_recordings WHERE tenant=? AND body->>'$.revokedAt' IS NULL
      AND unixepoch(body->>'$.uploadedAt','subsec')*1000>=? AND unixepoch(body->>'$.uploadedAt','subsec')*1000<? ${filter}`).all(tenant, start, end, ...(customerIds ? [JSON.stringify(customerIds)] : []));
  const byCustomer = Map.groupBy(recordings, r => r.customerId);
  const docs=Map.groupBy(reviewedCalls(db,tenant,start,end,customerIds),r=>JSON.stringify([r.corpId,r.customerId]));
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
export function effectiveCommunications(lead, recordings, contains = () => true, people, screenshots) {
  const result = [];
  for (const event of lead.events ?? []) {
    const tags=Array.isArray(event.quickTags)?event.quickTags:[];
    if (event.revokedAt || event.type==='attempt' || tags.includes('未接通') || event.actor===legacyArchiveActor) continue;
    // Screenshot pain points are saved alongside the batch. Use its live evidence
    // so revocation and late confirmation cannot create a second activity.
    if (event.source==='screenshot' && event.sourceId && event.type==='follow') continue;
    const follow=event.type==='follow' && (event.text?.trim() || tags.length);
    if (!follow && !tags.includes('挖出痛点') && !tags.includes('已接通')) continue;
    const at=event.recordedAt || event.at;
    if (!contains(at)) continue;
    const actor=event.employeeId || event.recordedBy;
    const ownerId = !actor || people && !people.has(actor) ? businessOwnerAt(lead,at) : actor;
    result.push({ ownerId, at, member:event.workMemberId || communicationMember(lead,ownerId,at) });
  }
  for (const shot of screenshots ?? []) {
    const time=shot.uploadedAt ?? shot.confirmedAt;
    if (shot.customerId!==lead.id || shot.corpId!==lead.wecom?.corpId || !Number.isFinite(time)) continue;
    const at=new Date(time).toISOString();
    if (!contains(at)) continue;
    const ownerId=shot.ownerId || businessOwnerAt(lead,at);
    result.push({ownerId,at,member:communicationMember(lead,ownerId,at)});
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

// Current deal rows carry paid on the confirmed sale. Honor an explicit payment
// operator when supplied, otherwise both facts belong to the frozen deal owner.
export function dealOperators(deal) {
  const owners = [deal.ownerId];
  if (deal.paid > 0) owners.push(deal.paymentOwnerId || deal.paidBy || deal.ownerId);
  return owners;
}

export const dealRegistrationTime = row => row.confirmedAt || (row.source === 'manual' && row.createdAt);

export function dailyPreview({ date, today, window, people, leads, recordings, screenshots=[], tenant, friends = [], deals, acquisition }) {
  const contains = value => {
    if (!value) return false;
    const at = new Date(value).getTime();
    return at >= window.start && at < window.end;
  };
  const rows = people.map(({ id, name, status }) => ({ id, name, ...(status === 'disabled' && { status }),
    wechatAdded: 0, communicationConfirmed: 0, phoneCalls: 0, sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0,
    appointmentConfirmed: 0, diagnosisConfirmed: 0, newLeads: 0 }));
  const byId = new Map(rows.map(row => [row.id, row]));
  const byCustomer=Map.groupBy(screenshots,s=>s.customerId);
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
    const activity=effectiveCommunications(lead,recordings,contains,byId,byCustomer.get(lead.id)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    for (const [index,{ownerId,recording}] of activity.entries()) {
      if (!byId.has(ownerId)) continue;
      if (!index) customers.get(ownerId).add(lead.id);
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
