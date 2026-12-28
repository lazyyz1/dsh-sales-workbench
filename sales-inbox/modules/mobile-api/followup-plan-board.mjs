import { dateInTimezone } from '../../business-clock.mjs';
import { sabcGrades, sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { timestampMs } from '../shared/contracts.mjs';
import { addConflicts, comparePlans, projectPlans } from './followup-plan-logic.mjs';
import { fingerprint, planInputs } from './followup-plan-store.mjs';
import { filterFinancial } from '../../customer-finance.mjs';
import { manualFields } from '../crm-v2/view.mjs';
import { organization } from './followup-plan-profile.mjs';
import { correctedOrganizations } from './plan-profile-edit.mjs';

export const planBuckets = ['all', 'late', 'today', 'wait', 'done', 'stop'];
export const uploadStates = ['all', 'uploaded', 'unuploaded'];
export const planSorts = ['uncontacted', 'newest', 'oldest', 'plan', 'unuploaded', 'grade', 'recentTouch'];
export const accountKey = lead => lead.wecom.corpId + ':' + lead.wecom.memberId;
// 同公司有销售资格即可读（customer-access 已判定）；未升级的旧客户没有计划。
export const mayReadPlans = (actor, lead, access) => Boolean(access && lead?.crmV2);
const isToday = (item, today) => !item.day || item.day === today;
const isPending = item => item.state === 'open' || item.state === 'retry';
// 重排沿用原任务编号。未接或未谈完的尝试仍属于今天，但未来的提醒不能画到今日日程。
const movedAfterAttempt = (item, today) => isPending(item) && !isToday(item, today) &&
  item.lastAttemptAt && dateInTimezone(item.lastAttemptAt) === today;
const minimal = ({ id, title, kind, state, bucket, day, start, end, conflictCount, readOnly }) =>
  ({ id, title, kind, state, bucket, day, start, end, conflictCount, readOnly });

export function queueItems(input, at, today) {
  const { items, restriction } = projectPlans(input, at, today);
  const current = items.filter(item => item.state !== 'cancel' &&
    (item.state !== 'done' || dateInTimezone(item.completedAt) === today));
  return { items: current, restriction };
}

// 环按客户去重。已发资料但回电未完成、未接通待重排都不能增加完成客户数。
export function todayBoard(items, day) {
  const people = new Map(), times = new Map();
  for (const item of items) {
    if (movedAfterAttempt(item, day)) {
      people.set(item.customerId, false);
      continue;
    }
    if (!isToday(item, day) || !(isPending(item) || item.state === 'done')) continue;
    const { customerId, customerName, start } = item;
    people.set(customerId, people.get(customerId) !== false && item.state === 'done');
    if (item.state !== 'open' || !start) continue;
    const slot = times.get(start);
    if (slot) {
      slot.count++;
      if (comparePlans(slot.first, item) <= 0) continue;
    }
    const first = { ...minimal(item), customerId, customerName };
    times.set(start, { time: start, count: slot?.count ?? 1, first });
  }
  return { day, donePeople: [...people.values()].filter(Boolean).length, totalPeople: people.size,
    slots: [...times.values()].sort((a,b) => a.time.localeCompare(b.time)) };
}

function taskGroup(items, restriction, today) {
  if (restriction === 'stop') return 'stop';
  if (restriction === 'closed') return null;
  if (items.some(item => item.bucket === 'late')) return 'late';
  if (items.some(item => isPending(item) && isToday(item, today))) return 'today';
  if (items.some(item => movedAfterAttempt(item, today))) return 'wait';
  if (items.some(item => item.state === 'done' && isToday(item, today))) return 'done';
  if (restriction === 'wait' || items.some(item => item.state !== 'done')) return 'wait';
  return null;
}

function summary(items, today) {
  const pending = items.filter(item => item.state !== 'done').sort(comparePlans);
  const first = pending[0];
  const pair = items.filter(item => (item.state === 'done' || isPending(item)) && isToday(item, today)).sort(comparePlans);
  const paper = pair.find(item => item.kind === 'paper'), call = pair.find(item => item.kind === 'call');
  const actions = paper && call ? [paper, call] : (pending.length ? pending : pair).slice(0, 2);
  return { count: pending.length, first: first ? minimal(first) : null, actions: actions.map(minimal) };
}

export function summaries(items, visibleAuthorized, today) {
  // 取消最后一项时也要覆盖客户端旧摘要。只能为空间内已授权且本次明确请求的本人客户补空值。
  const grouped = new Map([...visibleAuthorized].map(id => [id, []]));
  for (const item of items) grouped.get(item.customerId)?.push(item);
  return Object.fromEntries([...grouped].map(([id, group]) => [id, summary(group, today)]));
}

const stages = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
const normalize = value => String(value ?? '').replace(/\s+/gu, '').toLowerCase();

const hasPastedChat = lead => Array.isArray(lead?.events) && lead.events.some(ev =>
  !ev?.revokedAt && ev?.source === 'paste' && ev?.type !== 'attempt' && !ev?.quickTags?.includes('未接通'));

// 单次批量核对四类已上传材料：已确认聊天截图、通话录音、已核 MD 转录、粘贴聊天（不含仅手写速记/未接通）。
export function uploadedCustomerIds(storage, tenantId, leads) {
  const uploaded = new Set();
  if (!Array.isArray(leads) || !leads.length) return uploaded;
  const pending = [];
  for (const lead of leads) {
    if (!lead?.id) continue;
    if (hasPastedChat(lead)) uploaded.add(lead.id);
    else pending.push(lead);
  }
  if (!pending.length || !tenantId || (storage.readOnly && !storage.sqlite)) return uploaded;
  storage.read(db => {
    const tables = new Set(db.prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('evidence_messages','phone_recordings','transcript_materials','speaker_reviews')"
    ).all().map(r => r.name));
    const corpPairs = pending.filter(l => l.wecom?.corpId).map(l => [l.wecom.corpId, l.id]);
    if (corpPairs.length && tables.has('evidence_messages')) {
      for (const row of db.prepare(
        "SELECT DISTINCT customer_id FROM evidence_messages WHERE tenant_key=? AND source='screenshot_vlm' AND revoked_at IS NULL " +
        "AND (corp_id,customer_id) IN (SELECT value->>0,value->>1 FROM json_each(?))"
      ).iterate(tenantId, JSON.stringify(corpPairs))) uploaded.add(row.customer_id);
    }
    const needAudio = pending.filter(l => !uploaded.has(l.id));
    if (needAudio.length && tables.has('phone_recordings')) {
      for (const row of db.prepare(
        "SELECT DISTINCT customer_id FROM phone_recordings WHERE tenant=? AND customer_id IN (SELECT value FROM json_each(?)) " +
        "AND json_extract(body,'$.revokedAt') IS NULL"
      ).iterate(tenantId, JSON.stringify(needAudio.map(l => l.id)))) uploaded.add(row.customer_id);
    }
    const needMd = pending.filter(l => !uploaded.has(l.id) && l.wecom?.corpId);
    if (needMd.length && tables.has('transcript_materials') && tables.has('speaker_reviews')) {
      for (const row of db.prepare(
        "SELECT DISTINCT m.customer FROM transcript_materials m WHERE m.tenant=? " +
        "AND (m.corp,m.customer) IN (SELECT value->>0,value->>1 FROM json_each(?)) " +
        "AND EXISTS (SELECT 1 FROM speaker_reviews r WHERE r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer AND r.id=m.id)"
      ).iterate(tenantId, JSON.stringify(needMd.map(l => [l.wecom.corpId, l.id])))) uploaded.add(row.customer);
    }
  });
  return uploaded;
}

// 客户列表始终先按宿主授权，再批量读计划。关键词、客户分组与上传状态在分页前计算，禁止逐客读取画像。
export function customerPlanList(storage, identity, rows, at, q, planBucket, ratingFor, uploadState = 'all', dispositions) {
  const today = dateInTimezone(at);
  const allowed = rows.filter(({lead,access}) => mayReadPlans(identity.actor,lead,access));
  const inputs = storage.read(db => planInputs(db, identity.actor.tenantId, allowed.map(row => row.lead), null, ratingFor));
  const corrections = storage.read(db => correctedOrganizations(db,allowed.map(row => row.lead.id)));
  const planCounts = Object.fromEntries(planBuckets.map(key => [key, 0]));
  const uploadCounts = Object.fromEntries(uploadStates.map(key => [key, 0]));
  let waived = 0;
  const runs = new Map(), matched = [], selected = [];
  for (const row of allowed) {
    const { lead, access } = row;
    const { items, restriction } = queueItems(inputs.get(lead.id), at, today);
    // 冲突来自同一销售可见的全部安排，工作号、搜索、分组只限制返回哪些客户。
    const owner = lead.owner?.id;
    if (owner) {
      if (!runs.has(owner)) runs.set(owner, []);
      for (const item of items) runs.get(owner).push(item);
    }
    if (!row.matchesFilters) continue;
    const manual = filterFinancial(manualFields(lead), access);
    const org = corrections.get(lead.id) ?? manual.organization ?? organization(lead);
    const work = accountKey(lead);
    if (q && ![lead.name, manual.organization, manual.contact, manual.sourceNote, lead.wecom.name, lead.wecom.remark, lead.owner?.name, org, access.access.wecomAccountName, work,
      stages[lead.crmV2.stage], ...items.map(item => item.title)].some(value => normalize(value).includes(q))) continue;
    matched.push({ row, items, restriction, org, work, group: taskGroup(items, restriction, today) });
  }
  const uploaded = uploadedCustomerIds(storage, identity.actor.tenantId, matched.map(item => item.row.lead));
  for (const { row, items, restriction, org, work, group } of matched) {
    const { lead } = row;
    const hasUploadedMaterial = uploaded.has(lead.id);
    const state = hasUploadedMaterial ? 'uploaded' : 'unuploaded';
    planCounts.all++;
    if (group) planCounts[group]++;
    uploadCounts.all++;
    uploadCounts[state]++;
    if (!hasUploadedMaterial && dispositions?.has(lead.id)) waived++;
    if (planBucket !== 'all' && planBucket !== group) continue;
    if (uploadState !== 'all' && uploadState !== state) continue;
    const entered = timestampMs(lead.enteredAt);
    const gradeIdx = sabcGrades.indexOf(sabcGradeView(lead.crmV2, at).grade);
    selected.push({ ...row, items, gradeRank: gradeIdx >= 0 ? gradeIdx : sabcGrades.length, extra: {
      enteredAt: Number.isFinite(entered) ? lead.enteredAt : null,
      organization: org, wecomAccount: work, planBucket: group, planRestriction: restriction,
      uploadState: state, hasUploadedMaterial,
    } });
  }
  for (const tasks of runs.values()) addConflicts(tasks);
  for (const row of selected) row.extra.planSummary = summary(row.items, today);
  return { rows: selected, planCounts, uploadCounts, ...(dispositions && { waived }) };
}

// 排序在整组内完成，同一时刻按客户编号稳定翻页。默认保留旧客户端的计划顺序。
const rank = new Map(['late','today','wait','done',null,'stop'].map((key,index) => [key,index]));
export function planPage(rows, cursor, limit, sort = 'plan') {
  for (const row of rows) {
    const { planBucket, planSummary, planRestriction, enteredAt, hasUploadedMaterial } = row.extra;
    const ms = timestampMs(enteredAt);
    const timeKey = Number.isFinite(ms) ? (sort === 'oldest' ? ms : -ms) : Number.MAX_SAFE_INTEGER;
    if (sort === 'recentTouch') {
      const touched = timestampMs(row.lead.crmV2.lastTouchAt);
      row.order = [Number.isFinite(touched) ? -touched : Number.MAX_SAFE_INTEGER, timeKey, row.lead.id];
      continue;
    }
    if (sort === 'unuploaded') {
      row.order = [hasUploadedMaterial ? 1 : 0, timeKey, row.lead.id];
      continue;
    }
    if (sort === 'grade') {
      row.order = [row.gradeRank ?? sabcGrades.length, timeKey, row.lead.id];
      continue;
    }
    const priority = sort === 'uncontacted' && row.actionBucket?.reason === 'never_contacted' &&
      !['closed', 'stop', 'wait'].includes(planRestriction);
    if (priority || sort === 'newest' || sort === 'oldest') {
      row.order = [0, timeKey, row.lead.id];
      continue;
    }
    const { day, start } = planSummary.first ?? {};
    row.order = [1, rank.get(planBucket), day ?? '9999-12-31', start ?? '24:00', row.lead.id];
  }
  rows.sort((a,b) => {
    for (let i = 0; i < a.order.length; i++) {
      if (a.order[i] !== b.order[i]) return a.order[i] < b.order[i] ? -1 : 1;
    }
    return 0;
  });
  const revision = fingerprint(rows.map(row => row.order));
  if (cursor && cursor.revision !== revision) return { stale: true };
  const offset = cursor?.offset ?? 0;
  return { rows: rows.slice(offset,offset+limit), last: offset + limit < rows.length ? { revision, offset:offset+limit } : null };
}
