// A 侧独立工作台投影。只读取已授权的客户和证据，写入仅限独立计划与操作回执。
import { dateInTimezone, shiftBusinessDate, validClockTime } from '../../business-clock.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { validWeComId } from '../../wecom-leads.mjs';
import { authorizeWrite, boundedText, invalid, jsonBody, missing, parameters, readOnly, readOnlyFlags, readSnapshot, wrongMethod } from './shared.mjs';
import { recordView } from './view-audit.mjs';
import { activeBuckets, addConflicts, applyAction, buckets, comparePlans, kinds, projectPlans, validateCommand } from './followup-plan-logic.mjs';
import { fingerprint, planInputs, planStore } from './followup-plan-store.mjs';
import { accountKey, mayReadPlans, queueItems, summaries, todayBoard } from './followup-plan-board.mjs';
import { customerProfile, interactionDays, interactionStart } from './followup-plan-profile.mjs';

const canWrite = (identity, access) => access.canEdit && !access.readOnly &&
  identity.session.sessionKind !== 'boss_feishu' && !identity.actor.roles?.includes('boss');
const stamp = ms => new Date(ms).toISOString();
const normal = text => text.replace(/\s+/gu, '').toLowerCase();
const queueBuckets = ['active', 'conflict', ...buckets.filter(key => key !== 'cancel')];

function queryParams(params) {
  const { bucket = 'active', q = '', kind = '', limit = '20', cursor, visible, wecomAccount, time } =
    parameters(params, ['bucket', 'q', 'kind', 'limit', 'cursor', 'visible', 'wecomAccount', 'time']);
  if (time !== undefined && (bucket !== 'active' || !validClockTime(time))) throw invalid();
  if (wecomAccount !== undefined && (wecomAccount.split(':').length !== 2 ||
      !wecomAccount.split(':').every(validWeComId))) throw invalid();
  const ids = visible?.split(',');
  if (ids && (ids.length > 50 || !ids.every(id => /^[A-Za-z0-9_.-]{1,128}$/.test(id)))) throw invalid();
  if (!queueBuckets.includes(bucket) || kind && !kinds.includes(kind) || !/^[1-9]\d?$/.test(limit) || +limit > 50) throw invalid();
  return { bucket, q: normal(boundedText(q, 40, true)), kind, limit: +limit, cursor, visible: ids && new Set(ids), wecomAccount, time };
}

// 到期提醒取自本人所有仍可执行的计划，不受当前页、搜索或标签影响。
function reminders(items, at) {
  let count = 0, first = null;
  let next = Date.parse(shiftBusinessDate(dateInTimezone(at), 1) + 'T00:00:00+08:00');
  const upcoming = value => { if (value > at && value < next) next = value; };
  for (const item of items) {
    if (item.state !== 'open' || !item.day || !item.start || item.readOnly) continue;
    const clock = time => Date.parse(item.day + 'T' + time + ':00+08:00');
    const start = clock(item.start);
    const until = clock(item.end ?? item.start) + 60000;
    upcoming(start - 3600000);
    upcoming(start);
    upcoming(until);
    if (!item.remindAt) continue;
    const remind = Date.parse(item.remindAt);
    upcoming(remind);
    if (remind <= at && at < until) {
      count++;
      if (!first || comparePlans(item, first) < 0) first = item;
    }
  }
  return { due: { count, first }, nextChangeAt: stamp(next) };
}

function ownItems(storage, identity, at, skipId, visit) {
  const { realActorId, tenantId } = identity.actor;
  const scope = identity.customerAccess.snapshot(identity);
  const leads = [];
  const viewers = new Set();
  for (const { body: lead } of storage.listCustomers({ ownerId: realActorId })) {
    if (!lead.crmV2 || lead.id === skipId || lead.owner?.id !== realActorId) continue;
    const access = scope.access(lead);
    if (!access) continue;
    if (!canWrite(identity, access)) viewers.add(lead.id);
    leads.push(lead);
  }
  const items = [];
  const today = dateInTimezone(at);
  const inputs = storage.read(db => planInputs(db, tenantId, leads));
  for (const input of inputs.values()) {
    const current = queueItems(input, at, today);
    visit?.(input.lead, current);
    for (const item of current.items) {
      if (viewers.has(item.customerId)) item.readOnly = true;
      items.push(item);
    }
  }
  return items;
}

function queue(storage, identity, params, cursors, at) {
  const { actor, session } = identity;
  const { bucket, q, kind, limit, cursor, visible, wecomAccount, time } = queryParams(params);
  const query = fingerprint(['followup-v1', actor.realActorId, actor.tenantId, session.sessionKind, session.corpId, bucket, q, kind, limit, wecomAccount, time]);
  const saved = cursor === undefined ? null : cursors.decode(cursor, query, undefined, at);
  const day = dateInTimezone(at);
  const scoped = [], forBoard = [], visibleAuthorized = new Set();
  const all = readSnapshot(storage, () => {
    actor.assertCurrent();
    return ownItems(storage, identity, at, undefined, (lead, current) => {
      if (wecomAccount && accountKey(lead) !== wecomAccount) return;
      if (visible?.has(lead.id)) visibleAuthorized.add(lead.id);
      for (const item of current.items) {
        scoped.push(item);
        if (current.restriction !== 'stop' && current.restriction !== 'closed') forBoard.push(item);
      }
    });
  });
  addConflicts(all);
  const counts = Object.fromEntries([...queueBuckets, 'people'].map(key => [key, 0]));
  const people = new Set();
  const matches = [];
  for (const item of scoped) {
    if (time && (item.start !== time || item.day !== day || item.state !== 'open')) continue;
    if (kind && item.kind !== kind || q && ![item.customerName, item.title].some(text => normal(text).includes(q))) continue;
    counts[item.bucket]++;
    const active = activeBuckets.includes(item.bucket);
    if (active) {
      counts.active++;
      people.add(item.customerId);
    }
    const conflict = item.conflictCount > 1;
    if (conflict) counts.conflict++;
    if (bucket === 'active' ? active : bucket === 'conflict' ? conflict : item.bucket === bucket) matches.push(item);
  }
  counts.people = people.size;
  matches.sort(comparePlans);
  // 顺序、版本或归属变化时要求重新取第一页，避免翻页跳项或复用失效权限。
  const revision = fingerprint(matches.map(item => [item.id, item.version, item.bucket]));
  if (saved && saved.last.revision !== revision) {
    throw new RequestError(400, '计划已变化，请刷新列表', { code: 'CURSOR_INVALID' });
  }
  const offset = saved?.last.offset ?? 0;
  const items = matches.slice(offset, offset + limit);
  const nextCursor = offset + limit >= matches.length ? null :
    cursors.encode(saved?.asOf ?? stamp(at), query, { revision, offset: offset + limit });
  return reply(200, { items, nextCursor, counts, serverNow: stamp(at), ...reminders(all, at),
    today: todayBoard(forBoard, day), ...(visible && { summaryByCustomer: summaries(scoped, visibleAuthorized, day) }) });
}

function detail(storage, identity, id, body, at, dossiers) {
  const { actor } = identity;
  actor.assertCurrent();
  const lead = storage.getCustomer(id)?.body;
  const access = identity.customerAccess.snapshot(identity).access(lead);
  if (!mayReadPlans(actor, lead, access)) throw missing();
  const canEdit = canWrite(identity, access);
  const self = actor.realActorId === lead.owner?.id;
  if (body) {
    if (!canEdit) throw Object.assign(readOnly(), { customerFlags: readOnlyFlags });
    authorizeWrite(lead, identity, '/followups');
    validateCommand(body);
  }
  if (!self) recordView(storage, identity, id, { audited: true }, 'detail', 'followups', at);
  const input = storage.read(db => planInputs(db, actor.tenantId, [lead], interactionStart(at)).get(id));
  let projection = projectPlans(input, at);
  let result;
  if (body) {
    const { receipt, digest, save } = planStore(storage, actor.tenantId, lead, actor.realActorId, body);
    if (receipt && receipt.digest !== digest) {
      throw new RequestError(409, '请求编号已被其他操作使用。', { code: 'IDEMPOTENCY_KEY_REUSED' });
    }
    if (!receipt) {
      const { plans, item } = applyAction(input, projection, body, actor.realActorId, at);
      save(plans, item, stamp(at));
      input.saved = plans;
      projection = projectPlans(input, at);
      result = { changedId: item.id, replayed: false };
    } else result = { changedId: receipt.id, replayed: true };
  }
  const { items, restriction, restrictionSource } = projection;
  if (items.some(item => ['open', 'review'].includes(item.state) && item.start)) {
    const others = self ? ownItems(storage, identity, at, id) : [];
    addConflicts([...items, ...others]);
  }
  items.sort(comparePlans);
  return reply(200, { items, restriction, restrictionSource, canEdit, wecomAccountName: access.wecomAccountName, serverNow: stamp(at),
    nextChangeAt: reminders(items, at).nextChangeAt, ...result,
    interactionDays: interactionDays(input, at), ...customerProfile(lead, dossiers) });
}

export function createFollowupPlans({ storage, now, cursors, dossiers }) {
  return async (request, identity, params, id) => {
    if (!id) {
      if (request.method !== 'GET') throw wrongMethod();
      return queue(storage, identity, params, cursors, now());
    }
    parameters(params, []);
    if (!['GET', 'POST'].includes(request.method)) throw wrongMethod();
    const body = request.method === 'POST' ? await jsonBody(request) : null;
    // 写入及跨人查看留痕都必须与当前归属、角色、代管有效期绑定在同一事务。
    return storage.transaction(() => detail(storage, identity, id, body, now(), dossiers));
  };
}
