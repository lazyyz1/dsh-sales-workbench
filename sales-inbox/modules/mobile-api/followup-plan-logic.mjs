import { channelLimited, planPermission } from '../../plan-contact.mjs';
import { randomUUID } from 'node:crypto';
import { crmBusinessDate, dateInTimezone, validBusinessDate, validClockTime } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { boundedText, fields, invalid } from './shared.mjs';
import { futurePlan, suggestPlans } from './plan-suggestions.mjs';
import { noteSuggestions } from './plan-language.mjs';
import { changedSource, linkedRow } from './plan-recognition.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { fingerprint } from './followup-plan-store.mjs';

const minute = 60000;
export const kinds = ['call', 'paper', 'message', 'check'];
export const buckets = ['late', 'soon', 'later', 'free', 'review', 'retry', 'future', 'hold', 'done', 'cancel'];
export const activeBuckets = buckets.slice(0, 4);
const finished = item => ['done', 'cancel'].includes(item.state);
const actions = ['create', 'edit', 'accept', 'ignore', 'cancel', 'result', 'retry', 'pause', 'resume'];
const outcomes = { call: ['talked', 'miss', 'partial'], paper: ['sent', 'partial'], message: ['sent', 'partial'], check: ['checked', 'partial'] };
const blockReasons = {
  manual: '人工暂停，可恢复或取消。',
  closed: '客户已结案或移除，需先核对客户状态。',
  stop: '客户已设勿扰，请先核实联系许可或更正原始依据。',
  wait: '客户要求等待，请先核对原话或等待新的明确约定。',
  text: '客户只接受文字，请先核实联系偏好。',
  source: '原始依据已撤销、更正或不在近期窗口内，请核对后再手动恢复。',
  change: '客户提出变更，请核对新安排，再明确恢复或取消原计划。',
};

export function validateCommand(body) {
  const { action, requestId, id, version } = body;
  if (!actions.includes(action) || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw invalid();
  const names = ['action', 'requestId', 'reason'];
  if (action === 'create' && body.anchor !== undefined) {
    if (typeof body.anchor !== 'string' || !/^[a-f0-9]{64}$/.test(body.anchor)) throw invalid();
    names.push('anchor');
  }
  if (action !== 'create') {
    if (typeof id !== 'string' || !id || id.length > 180 || !Number.isSafeInteger(version) || version < 1) throw invalid();
    names.push('id','version');
  }
  if (action === 'result') names.push('result');
  if (['create','edit','accept','retry'].includes(action)) {
    names.push('kind','title','day','start','end','leadMinutes','purchaseId','actionType','channel');
    if (body.purchaseId != null && (typeof body.purchaseId !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(body.purchaseId))) throw invalid();
    if (body.actionType !== undefined && !['internal_verify','outreach'].includes(body.actionType)) throw invalid();
    if (body.channel != null && !['phone','wecom_text'].includes(body.channel)) throw invalid();
  }
  fields(body, names);
  if (body.reason !== undefined) boundedText(body.reason, 240, true);
}

function schedule(body, prior, today) {
  const { title, kind, day = null, start = null, end = null, leadMinutes = null } = { ...prior, ...body };
  const text = boundedText(title, 120);
  if (!kinds.includes(kind) ||
      day !== null && (!validBusinessDate(day) || day < today) ||
      start !== null && (!day || !validClockTime(start)) ||
      end !== null && (!start || !validClockTime(end) || end <= start) ||
      leadMinutes !== null && (!start || !Number.isSafeInteger(leadMinutes) || leadMinutes < 0 || leadMinutes > 1440)) {
    throw invalid();
  }
  return { title: text, kind, day, start, end, leadMinutes };
}

const clock = (day, time) => Date.parse(day + 'T' + time + ':00+08:00');
const first = item => item.day && item.start ? clock(item.day,item.start) : null;
const last = item => item.day && item.start ? clock(item.day,item.end ?? item.start) : null;

function bucketOf(item, at, today) {
  if (item.state !== 'open') return item.state;
  if (!item.start || !item.day) return !item.day || item.day === today ? 'free' : item.day < today ? 'late' : 'future';
  if (at >= last(item) + minute) return 'late';
  if (first(item) <= at + 60 * minute) return 'soon';
  return item.day > today ? 'future' : 'later';
}

function legacy(lead) {
  const day = crmBusinessDate(lead.crmV2?.nextFollowAt === undefined ? lead.nextAt : lead.crmV2.nextFollowAt);
  const title = ((lead.crmV2?.nextStep === undefined ? lead.nextStep : lead.crmV2.nextStep) || '').trim();
  if (!day && !title) return null;
  return { id: 'legacy-' + lead.id, title: title || '旧跟进计划', kind: 'check', day, start: null, end: null,
    actionType:'outreach', purchaseId:lead.nextPurchaseId ?? null, channel:lead.nextOutreachChannel ?? null,
    leadMinutes: null, version: 1, state: 'open', origin: 'legacy', readOnly: true, reason: '旧计划请在原来的跟进计划入口维护。' };
}

function restricted(lead) {
  const crm = lead.crmV2 ?? {};
  if (crm.contactRestricted || lead.grade === 'D') return 'stop';
  if (lead.wecom.removed || lead.queueOverride === 'closed' || lead.stage === '已结束' ||
      ['won','lost'].includes(crm.stage) || ['won','lost'].includes(crm.terminalType)) return 'closed';
  if (crm.stage === 'sleeping' || crm.terminalType === 'sleeping') return 'wait';
  return null;
}

const blockFor = (mode, kind) => mode === 'text' && kind !== 'call' ? null : mode;
const conflict = (message, code = 'INVALID_TRANSITION') => { throw new RequestError(409, message, { code }); };
function changedPlans(tasks, candidate) {
  if (!candidate.change) return [];
  const kind = candidate.changeKind ?? candidate.kind;
  const targets = tasks.filter(item => !finished(item) && item.kind === kind && candidate.id !== item.id &&
    Date.parse(candidate.sourceAt) > Date.parse(item.updatedAt ?? item.sourceAt ?? '1970-01-01'));
  if (kind !== 'paper') return targets;
  // 不要因客户取消合同而一并冻结同一客户的排期表。
  const material = candidate.title.startsWith('发送') ? candidate.title.slice(2) : '';
  if (!material || ['资料','材料'].includes(material)) return targets;
  return targets.filter(item => item.title.includes(material) || item.quote?.includes(material));
}

export function projectPlans(input, at, today = dateInTimezone(at)) {
  const { lead, saved, messages, recordings } = input;
  const customerId = lead.id;
  const candidates = suggestPlans({ customerId, messages, recordings, saved, now: at });
  const restriction = restricted(lead) || (input.rating?.globalStop && !input.rating?.canProactiveOutreach ? 'stop' : null) ||
    candidates.restriction ||
    (channelLimited(lead, input.rating?.items?.length === 1 ? input.rating.active : null) ? 'text' : null);
  const permission = plan => planPermission(lead, input.rating, plan,
    { textOnly:restriction==='text', refused:candidates.refused });
  const resolved = new Set(saved.flatMap(item => [item.id,item.actionKey].filter(Boolean)));
  const pending = candidates.items.filter(item => {
    if (resolved.has(item.id) || item.actionKey && resolved.has(item.actionKey)) return false;
    // 先匹配已存计划变更，普通建议的时效和窗口不能解除改约保护。
    if (changedPlans(saved, item).length) return true;
    if (item.kind === 'check' || item.hasIssue || item.proposed || item.timeLink ||
        item.change === 'cancel' || !futurePlan(item, today, at)) return false;
    const source = item.sourceType === 'phone_asr' ? item.sourceId.slice(0,item.sourceId.lastIndexOf(':') + 1) : item.sourceId;
    const occurred = Date.parse(item.sourceAt);
    return occurred >= at - 7 * 86400000 && !input.older?.has(source) &&
      !(item.kind === 'call' && candidates.latestCall > occurred + 60 * minute);
  }).map(({ hasIssue, sourceDay, ...item }) => item);
  const notes = noteSuggestions(lead, saved, pending, at, today);
  for (const note of notes.items) if (!blockFor(restriction, note.kind) &&
      !(note.kind === 'call' && candidates.latestCall > Date.parse(note.sourceAt) + 60 * minute)) pending.push(note);
  const old = legacy(lead);
  const tasks = [...saved, ...pending, ...(old ? [old] : [])];
  const sources = new Set(candidates.sourceIds);
  const { quotes, timeQuotes } = candidates;
  const changes = new Map();
  for (const candidate of pending) {
    for (const target of changedPlans(tasks,candidate)) changes.set(target.id, candidate.id);
  }
  const items = tasks.map(task => {
    const item = { ...task, customerId, customerName: lead.name || lead.id };
    if (item.origin === 'note') {
      item.quote = notes.sources.get(item.sourceId);
      if (!item.sourceReviewedAt && !item.quote && !finished(item)) item.holdCode = 'source';
    }
    if (item.origin === 'assisted') {
      const row = linkedRow(input,item.anchor);
      if (row) item.quote = redactFollowupText(row.text,240);
      else if (!item.sourceReviewedAt && !finished(item)) item.holdCode = 'source';
    }
    if (item.origin === 'evidence') {
      item.quote = quotes.get(item.id);
      if (item.timeLink) item.timeQuote = timeQuotes.get(item.id);
      if (!item.sourceReviewedAt && !sources.has(item.id) && !finished(item)) item.holdCode = 'source';
    }
    if (!finished(item)) {
      let code = blockFor(restriction, item.kind);
      const decision = permission(item);
      if (!code && decision.code && item.change !== 'cancel') {
        code = 'permission';
        item.blockedReason = decision.message;
      }
      if (!code && changes.has(item.id)) code = 'change';
      if (!code) code = item.holdCode ?? (item.state === 'hold' ? 'manual' : null);
      if (code) {
        item.holdCode = code;
        item.blockedReason ??= blockReasons[code];
        if (item.state !== 'review') item.state = 'hold';
      }
    }
    // 证据导致的冻结或过期复核尚未落库，仍须让两个终端识别旧版本并重新核对。
    if (item.holdCode && task.holdCode !== item.holdCode || item.state === 'review' && item.kind === 'check') {
      const token = [item.id, task.version, item.kind, item.holdCode, changes.get(item.id), candidates.restrictionSource?.sourceId, item.proposed];
      item.version = Number.parseInt(fingerprint(token).slice(0, 12), 16) + 1;
    }
    item.bucket = bucketOf(item, at, today);
    if (item.state === 'open' && first(item) !== null && item.leadMinutes != null) {
      item.remindAt = new Date(first(item) - item.leadMinutes * minute).toISOString();
    }
    return item;
  });
  return { restriction, restrictionSource: candidates.restrictionSource, items, pending, permission };
}

// 仅持久化人工动作；读到建议不会产生任何数据库写入或通知。
export function applyAction(input, projection, body, actorId, at) {
  const { action, id, version } = body;
  const { items, pending, restriction } = projection;
  const now = new Date(at).toISOString();
  const shown = items.find(item => item.id === id);
  const current = input.saved.find(item => item.id === id) ?? pending.find(item => item.id === id);
  if (shown?.origin === 'legacy') conflict('请在原来的跟进计划入口维护旧计划。', 'LEGACY_READ_ONLY');
  if (action !== 'create' && (!current || shown?.version !== version)) conflict('计划已变化，请刷新后重试。', 'VERSION_CONFLICT');
  if (shown && finished(shown)) conflict('计划已经处理。');
  const state = shown?.state;
  const next = current ? { ...current, version: current.version + 1 } :
    { id: randomUUID(), origin: 'manual', version: 1, createdAt: now };
  delete next.proposed;
  if (action === 'create' && body.anchor) {
    const row = linkedRow(input,body.anchor);
    if (!row || !row.timed || !['incoming','outgoing'].includes(row.direction)) throw changedSource();
    Object.assign(next, { origin:'assisted', anchor:body.anchor, sourceId:row.sourceId,
      sourceVersion:row.sourceVersion, sourceType:row.sourceType, sourceAt:row.sourceAt });
  }
  if (body.reason !== undefined) next.reason = body.reason.trim();
  if (action === 'cancel' || action === 'ignore') {
    if ((state === 'review') !== (action === 'ignore')) throw invalid();
    next.state = 'cancel';
  } else {
    if (shown?.holdCode === 'permission') {
      const decision = projection.permission(current);
      if (decision.code) conflict(decision.message,decision.code);
    }
    if (shown?.holdCode && blockFor(restriction, shown.kind)) conflict(shown.blockedReason, 'CONTACT_RESTRICTED');
    if (action === 'resume') {
      if (state !== 'hold') conflict('只有暂停的计划可以恢复。');
      const decision = projection.permission(current);
      if (decision.code) conflict(decision.message,decision.code);
      next.state = current.pausedState ?? (current.state === 'retry' ? 'retry' : 'open');
      delete next.pausedState;
      if (shown.holdCode === 'source') {
        next.sourceReviewedAt = now;
        delete next.quote;
      }
    } else if (action === 'pause') {
      if (!['open','retry'].includes(state)) conflict('请先核对计划状态。');
      next.state = 'hold';
      next.pausedState = state;
      next.holdCode = 'manual';
    } else if (action === 'result') {
      if (!['open','retry'].includes(state)) conflict('当前计划不可登记结果。');
      if (!outcomes[next.kind].includes(body.result)) throw invalid();
      next.result = body.result;
      if (next.kind === 'call') {
        next.attemptCount = (current.attemptCount ?? 0) + 1;
        next.lastAttemptAt = now;
        if (body.result !== 'miss') next.lastConnectedAt = now;
      }
      next.state = ['miss','partial'].includes(body.result) ? 'retry' : 'done';
      if (next.state === 'done') next.completedAt = now;
    } else {
      if (action === 'accept' && state !== 'review' || action === 'edit' && state !== 'open' ||
          action === 'retry' && state !== 'retry' || shown?.holdCode) conflict('当前计划不可执行此操作。');
      const plan = schedule(body, action === 'accept' ? current : null, dateInTimezone(at));
      if (current?.origin === 'evidence' && !current.originalSchedule) {
        next.originalSchedule = { day: current.day, start: current.start, end: current.end };
      }
      if (blockFor(restriction, plan.kind)) conflict(blockReasons[restriction], 'CONTACT_RESTRICTED');
      if (!(action === 'accept' && current.change === 'cancel')) {
        const purchaseId = body.purchaseId === undefined ? current?.purchaseId : body.purchaseId;
        const decision = projection.permission({ ...plan, purchaseId, actionType:body.actionType, channel:body.channel });
        if (decision.code) conflict(decision.message,decision.code);
        Object.assign(next, decision, {
          permissionVersion: fingerprint([decision, input.rating?.evidenceVersion,
            input.rating?.items?.find(p => p.id === decision.purchaseId)?.version, restriction, projection.restrictionSource?.sourceVersion]),
        });
      }
      if (current?.origin === 'evidence' && action !== 'retry' && !body.reason?.trim() &&
          ['day','start','end'].some(key => (current[key] ?? null) !== plan[key])) throw invalid();
      if (items.some(item => item.origin === 'legacy' && item.title === plan.title && item.day === plan.day && !plan.start)) {
        conflict('已存在相同旧计划，请在原入口维护。', 'LEGACY_READ_ONLY');
      }
      Object.assign(next, plan);
      if (action === 'accept' && current.change === 'cancel') {
        // 取消请求的确认仅关闭这条建议，不能增加今日完成或替旧任务报完成。
        next.state = 'cancel';
      } else next.state = 'open';
      delete next.bucket;
      if (action === 'retry') delete next.result;
    }
  }
  if (next.state !== 'hold') delete next.holdCode;
  next.updatedAt = now;
  next.updatedBy = actorId;
  // 提示已处置时不让先前被冻结的计划静默复活。
  const held = new Set(current?.change && current.state === 'review' ? changedPlans(input.saved, current) : []);
  const plans = input.saved.filter(row => row.id !== next.id).map(row =>
    held.has(row) && ['open','retry'].includes(row.state)
      ? { ...row, state: 'hold', pausedState: row.state, holdCode: 'change', version: row.version + 1,
        updatedAt: now, updatedBy: actorId } : row);
  plans.push(next);
  return { plans, item: next };
}

const priority = new Map(buckets.map((key, index) => [key, index]));
export const comparePlans = (a,b) => priority.get(a.bucket) - priority.get(b.bucket) ||
  (a.day || '').localeCompare(b.day || '') || (a.start || '').localeCompare(b.start || '') || a.id.localeCompare(b.id);

// 以分钟为粒度，对跨客户同一人的时间段做区间计数，避免两两相交扫描。
export function addConflicts(items) {
  const timed = items.filter(item => item.state === 'open' && item.bucket !== 'late' && first(item) !== null);
  const starts = timed.map(first).sort((a,b) => a-b);
  const ends = timed.map(last).sort((a,b) => a-b);
  function before(sorted, t) {
    let a = 0, b = sorted.length;
    while (a < b) {
      const mid = (a+b) >>> 1;
      if (sorted[mid] < t) a = mid + 1;
      else b = mid;
    }
    return a;
  }
  for (const item of timed) {
    const count = before(starts, last(item) + minute) - before(ends, first(item));
    if (count > 1) item.conflictCount = count;
  }
  // 候选本身不占用时间。只预警与已排事项的重叠，不计入冲突队列。
  for (const item of items) {
    if (item.state !== 'review' || item.holdCode || first(item) === null) continue;
    const count = before(starts, last(item) + minute) - before(ends, first(item));
    if (count) item.overlapCount = count;
  }
}
