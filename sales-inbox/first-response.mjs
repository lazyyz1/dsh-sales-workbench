import { urgentFreshness } from './collector/protocol.mjs';
import { randomUUID } from 'node:crypto';
import { businessDate } from './sales-daily.mjs';
import { collectionWindow, validCollectionHours } from './setup/employee-harness/collection-hours.mjs';
import { RequestError } from './core/request-error.mjs';
import { ownershipPeriods } from './business-ownership.mjs';
import { outgoingMessageKind } from './collector/archive-messages.mjs';

const minute = 60000;
const day = 1440 * minute;
const fallbackHours = '09:00-21:00';
const rounded = milliseconds => Math.round(milliseconds / minute * 10) / 10;
const defaultStages = [5, 15, 30];
const rulesVersion = 'first-response-v2';

export function firstResponseTiming(notify = {}) {
  const times = notify.escalationMinutes ?? [5, 15, notify.firstResponseMinutes ?? 30];
  const stages = Array.isArray(times) && times.length === 3 && times.every((value, index) =>
    Number.isFinite(value) && value > (times[index - 1] ?? 0)) ? times : defaultStages;
  return { enabledAt: Date.parse(notify.enabledAt), stages,
    hours: validCollectionHours(notify.workHours) ? notify.workHours : fallbackHours };
}

export function workingResponseClock(entered, at, hours) {
  const start = collectionWindow(entered, hours);
  const end = collectionWindow(at, hours);
  const duration = start.end - start.start;
  const cumulative = (time, window) => Math.min(duration, time - window.start);
  return { working: end.working, elapsed: (end.start - start.start) / day * duration +
    cumulative(at, end) - cumulative(entered, start) };
}

export function humanOutgoing(message) {
  return outgoingMessageKind(message) === 'human';
}

export function trackedLead(lead, at, { enabledAt }, period = lead && ownershipPeriods(lead).at(-1)) {
  return Boolean(lead?.wecom?.externalId && !lead.wecom.local && (!lead.wecom.backfill || period.isHandoff) &&
    period.owner?.id && Number.isFinite(enabledAt) && period.start >= enabledAt && period.start <= at);
}

export function createFirstResponse({ readConfig, readLocalEvidence, readArchiveEvidence = () => [],
  collectionEmployees, getLead, updateLead, transaction, legacyLinks, timeoutsFor = () => [], now = Date.now }) {
  function collect(leads, at, manualOnly = false, scopeLocalEvidence = false) {
    const timing = firstResponseTiming(readConfig().notify);
    const periods = leads.map(lead => [lead, ownershipPeriods(lead)]);
    const enrolled = !manualOnly && periods.some(([lead, rows]) => rows.some(row => trackedLead(lead, at, timing, row)));
    const owners = scopeLocalEvidence ? [...new Set(periods.flatMap(([, rows]) => rows.map(row => row.owner?.id).filter(Boolean)))].sort() : undefined;
    const evidence = enrolled ? readLocalEvidence(owners) : { byTarget: new Map(), unmatched: new Map() };
    const employees = new Map(enrolled ? collectionEmployees().map(row => [row.ownerId, row]) : []);
    const links = new Map(enrolled && legacyLinks ? legacyLinks.entries() : []);
    const byCustomer = Map.groupBy(links.values(), row => row.customerId);
    return new Map(periods.map(([lead, rows]) => [lead.id, rows.map(period => {
      if (!trackedLead(lead, at, timing, period)) return { state: 'not-tracked' };
      const { start: entered, end, owner } = period;
      const ownerId = owner.id;
      const enteredAt = new Date(entered).toISOString();
      const base = { ownerId, enteredAt, repliedAt: null, naturalMinutes: null, workingMinutes: null, workHours: timing.hours,
        ruleVersion: rulesVersion, batch: period.isHandoff ? enteredAt : lead.enteredAt,
        cohort: period.isHandoff ? 'handoff' : 'intake' };
      const inPeriod = value => {
        const time = Date.parse(value);
        return time >= entered && time < end && time <= at;
      };
      const local = evidence.byTarget.get(JSON.stringify([ownerId, lead.id]));
      const archive = manualOnly ? [] : readArchiveEvidence({ ...lead, owner });
      const linked = (byCustomer.get(lead.id) || []).filter(link => link.ownerId === ownerId)
        .flatMap(link => evidence.byTarget.get(JSON.stringify([ownerId, link.conversationId]))?.messages || []);
      const messages = [...(local?.messages || []), ...archive, ...linked].filter(row => inPeriod(row.at));
      const manual = (lead.events || []).filter(row => row.type === 'first-response-confirmed' && row.employeeId === ownerId &&
        inPeriod(row.repliedAt || row.at) && Date.parse(row.at) <= at);
      const replies = [...messages.filter(humanOutgoing).map(row => ({ at: row.at, source: 'chat' })),
        ...manual.map(row => ({ at: row.repliedAt || row.at, source: row.repliedAt ? 'backfill' : 'manual' }))]
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const reply = replies[0];
      const click = manual.filter(row => !row.repliedAt).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
      if (reply) {
        const replied = Date.parse(reply.at);
        const elapsed = workingResponseClock(entered, replied, timing.hours).elapsed;
        const workingMinutes = rounded(elapsed);
        return { ...base, state: 'replied', at: reply.at, repliedAt: reply.at, source: reply.source, minutes: workingMinutes,
          naturalMinutes: rounded(replied - entered), workingMinutes, confirmedByClick: Boolean(click), confirmedAt: click?.at ?? null,
          metSla: elapsed <= timing.stages.at(-1) * minute };
      }
      const employee = employees.get(ownerId);
      const cutoff = employee?.evidenceCutoffAt === undefined ? employee?.lastSuccessAt : employee.evidenceCutoffAt;
      const asOf = Math.min(end, at);
      const { elapsed, working } = workingResponseClock(entered, asOf, timing.hours);
      const clock = { working, elapsedWorkingMinutes: rounded(elapsed) };
      if (messages.some(row => outgoingMessageKind(row) === 'unknown')) return { ...base, ...clock, state: 'unknown', reason: 'unverified-message-type' };
      const fresh = cutoff >= Math.max(entered, asOf - urgentFreshness) && cutoff <= at;
      const matched = local?.matched || archive.length || linked.length;
      if (matched && fresh) return { ...base, ...clock, state: 'waiting',
        metSla: elapsed >= timing.stages.at(-1) * minute ? false : null };
      const candidates = (evidence.unmatched.get(ownerId) || []).filter(row =>
        !links.has(row.id) && inPeriod(row.firstAt) && row.messages.some(message => humanOutgoing(message) && inPeriod(message.at)));
      return { ...base, ...clock, state: 'unknown', reason: candidates.length ? 'possible-reply' :
        matched ? 'collection-not-fresh' : 'unmatched',
        ...(candidates.length && { claimIds: candidates.filter(row => row.claim).map(row => row.id) }),
        ...(legacyLinks && candidates.some(row => !row.claim) && { legacyIds: candidates.filter(row => !row.claim).map(row => row.id) }) };
    })]));
  }

  function snapshot(leads, at = now(), { scopeLocalEvidence = false } = {}) {
    return new Map([...collect(leads, at, false, scopeLocalEvidence)].map(([id, rows]) => [id, rows.at(-1)]));
  }

  function ownedLead(id, personId) {
    const lead = getLead(id);
    if (!lead || lead.owner?.id !== personId) throw new RequestError(404, '找不到此客户或你不是当前负责人');
    return lead;
  }

  function confirm(id, personId, { repliedAt, evidence, batch, intakeOnly, realActorId = personId, fastClick = false } = {}) {
    return transaction(() => {
      const lead = ownedLead(id, personId);
      const at = now();
      const clickOnly = fastClick && repliedAt === undefined;
      const response = collect([lead], at, clickOnly).get(id).at(-1);
      if (response.state === 'not-tracked') throw new RequestError(409, '此客户未纳入首响统计');
      if ((intakeOnly && response.cohort !== 'intake') || (batch && batch !== response.batch)) {
        throw new RequestError(409, '首响卡片所属接管批次已结束');
      }
      const actual = Date.parse(repliedAt);
      const reference = typeof evidence === 'string' ? evidence.trim() : '';
      if (repliedAt !== undefined && (!Number.isFinite(actual) || actual < Date.parse(response.enteredAt) ||
          actual > at || reference.length < 3 || reference.length > 500)) {
        throw new RequestError(400, '补录须提供当前接管期内的实际回复时间和核对凭据');
      }
      if (response.state === 'replied' && (repliedAt === undefined ? response.confirmedByClick : actual >= Date.parse(response.repliedAt))) {
        return response;
      }
      const resultAt = repliedAt === undefined ? at : actual;
      const entered = Date.parse(response.enteredAt);
      const timing = firstResponseTiming(readConfig().notify);
      updateLead(id, current => ({ ...current, events: [{ id: randomUUID(), type: 'first-response-confirmed',
        employeeId: personId, businessOwner: personId, realActorId, onBehalfOf: realActorId === personId ? null : personId,
        actor: current.owner.name, at: new Date(at).toISOString(), confirmedByClick: repliedAt === undefined,
        enteredAt: response.enteredAt, ruleVersion: rulesVersion, workHours: timing.hours,
        naturalMinutes: rounded(resultAt - entered), workingMinutes: rounded(workingResponseClock(entered, resultAt, timing.hours).elapsed),
        ...(repliedAt !== undefined && { repliedAt: new Date(actual).toISOString(), evidence: reference,
          previousRepliedAt: response.repliedAt }), text: repliedAt === undefined ? '负责人确认已回复' : '补录实际首响时间' },
      ...(current.events || [])] }));
      return collect([getLead(id)], at, clickOnly).get(id).at(-1);
    });
  }

  function confirmLegacyMatch(id, personId, conversationId) {
    return transaction(() => {
      const lead = ownedLead(id, personId);
      const at = now();
      const response = snapshot([lead], at).get(id);
      if (legacyLinks.get(conversationId)?.customerId === id) return response;
      if (!response.legacyIds?.includes(conversationId)) throw new RequestError(409, '此会话已处理或不在待匹配范围内');
      legacyLinks.set(conversationId, { ownerId: personId, customerId: id, conversationId });
      updateLead(id, current => ({ ...current, events: [{ id: randomUUID(), type: 'first-response-matched',
        employeeId: personId, actor: current.owner.name, at: new Date(at).toISOString(), conversationId,
        text: '负责人核对本机会话与客户相符' }, ...(current.events || [])] }));
      return snapshot([getLead(id)], at).get(id);
    });
  }

  function report(leads, people, date, at = now(), dateFor = businessDate, batchStates) {
    const states = [...(batchStates || collect(leads, at)).values()].flat();
    const perOwner = Map.groupBy(states.filter(row => row.enteredAt && dateFor(row.enteredAt) === date), row => row.ownerId);
    const timeouts = Map.groupBy(timeoutsFor(date), row => row.owner);
    function summarize(responses, overdue) {
      const durations = responses.filter(row => row.state === 'replied').map(row =>
        workingResponseClock(Date.parse(row.enteredAt), Date.parse(row.repliedAt), row.workHours).elapsed).sort((a, b) => a - b);
      const mid = Math.floor(durations.length / 2);
      const mean = values => rounded(values.reduce((sum, value) => sum + value, 0) / values.length);
      return { replied: durations.length,
        averageMinutes: durations.length ? mean(durations) : null,
        medianMinutes: durations.length ? mean(durations.length % 2 ? [durations[mid]] : durations.slice(mid - 1, mid + 1)) : null,
        overdue, unknown: responses.filter(row => row.state === 'unknown').length,
        cohort: { intake: responses.filter(row => row.cohort === 'intake').length,
          handoff: responses.filter(row => row.cohort === 'handoff').length,
          withinSla: responses.filter(row => row.metSla === true).length,
          missed: responses.filter(row => row.metSla === false).length,
          lateReply: responses.filter(row => row.state === 'replied' && row.metSla === false).length } };
    }
    const rows = people.map(person => ({ id: person.id, name: person.name,
      ...summarize(perOwner.get(person.id) || [], timeouts.get(person.id)?.length ?? 0) }));
    const total = summarize(people.flatMap(person => perOwner.get(person.id) || []), rows.reduce((sum, row) => sum + row.overdue, 0));
    const samples = people.flatMap(person => (perOwner.get(person.id) || []).filter(row => row.state === 'replied').map(row =>
      workingResponseClock(Date.parse(row.enteredAt), Date.parse(row.repliedAt), row.workHours).elapsed));
    return { rows, total, samples };
  }

  const snapshotBatches = (leads, at = now()) => collect(leads, at);
  return { snapshot, snapshotBatches, confirm, confirmLegacyMatch, report,
    stats: (...args) => report(...args).rows };
}
