import { urgentFreshness } from './collector/protocol.mjs';
import { randomUUID } from 'node:crypto';
import { businessDate } from './sales-daily.mjs';
import { collectionWindow, validCollectionHours } from './setup/employee-harness/collection-hours.mjs';
import { RequestError } from './core/request-error.mjs';

const minute = 60000;
const day = 1440 * minute;
const fallbackHours = '09:00-21:00';
const rounded = milliseconds => Math.round(milliseconds / minute * 10) / 10;
const defaultStages = [5, 15, 30];
// Task A observed these source codes on archive messages classified as system.
const systemArchiveTypes = new Set([38, 501, 1002, 1017, 1022]);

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
  const kind = message.kind || message.type || 'text';
  const archivedNonText = kind === 'placeholder' && Number.isSafeInteger(message.raw_type) &&
    !systemArchiveTypes.has(message.raw_type);
  return (message.direction === 'outgoing' || message.from === '我') &&
    !message.system && !message.autoWelcome && !message.automated &&
    (archivedNonText || ['text', 'link', 'image', 'voice', 'video', 'file', 'sticker'].includes(kind));
}

export function trackedLead(lead, at, { enabledAt }) {
  return Boolean(lead?.wecom?.externalId && !lead.wecom.backfill && !lead.wecom.local &&
    Number.isFinite(enabledAt) && Date.parse(lead.enteredAt) >= enabledAt && Date.parse(lead.enteredAt) <= at);
}

export function createFirstResponse({ readConfig, readLocalEvidence, readArchiveEvidence = () => [],
  collectionEmployees, getLead, updateLead, transaction, legacyLinks, timeoutsFor = () => [], now = Date.now }) {
  function snapshot(leads, at = now()) {
    const timing = firstResponseTiming(readConfig().notify);
    const enrolled = leads.filter(lead => trackedLead(lead, at, timing));
    const evidence = enrolled.length && readLocalEvidence();
    const employees = new Map(enrolled.length ? collectionEmployees().map(row => [row.ownerId, row]) : []);
    const links = new Map(enrolled.length && legacyLinks ? legacyLinks.entries() : []);
    const byCustomer = Map.groupBy(links.values(), row => row.customerId);
    return new Map(leads.map(lead => {
      if (!trackedLead(lead, at, timing)) return [lead.id, { state: 'not-tracked' }];
      const entered = Date.parse(lead.enteredAt);
      const ownerId = lead.owner?.id;
      const local = evidence.byTarget.get(JSON.stringify([ownerId, lead.id]));
      const archive = readArchiveEvidence(lead);
      const handoffs = (lead.events || []).filter(row => row.type === 'handoff' && row.fromOwner?.id && Number.isFinite(Date.parse(row.at)))
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const verified = (byCustomer.get(lead.id) || []).flatMap(link => {
        const source = evidence.byTarget.get(JSON.stringify([link.ownerId, link.conversationId]));
        return source ? [{ ownerId: link.ownerId, messages: source.messages }] : [];
      });
      let replyAt = Infinity;
      let repliedBy;
      let since = entered;
      for (const { id, until } of [...handoffs.map(row => ({ id: row.fromOwner.id, until: Date.parse(row.at) })),
        { id: ownerId, until: at + 1 }]) {
        const messages = [...(evidence.byTarget.get(JSON.stringify([id, lead.id]))?.messages ?? []),
          ...verified.filter(link => link.ownerId === id).flatMap(link => link.messages), ...(id === ownerId ? archive : [])];
        for (const row of messages) {
          const time = Date.parse(row.at);
          if (time >= since && time < until && time <= at && time < replyAt && humanOutgoing(row)) {
            replyAt = time;
            repliedBy = id;
          }
        }
        since = Math.max(since, until);
      }
      const manual = (lead.events || []).filter(row => row.type === 'first-response-confirmed')
        .filter(row => Date.parse(row.at) >= entered && Date.parse(row.at) <= at)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
      const manualAt = manual ? Date.parse(manual.at) : Infinity;
      const replied = Math.min(replyAt, manualAt);
      if (Number.isFinite(replied)) return [lead.id, { state: 'replied', at: new Date(replied).toISOString(),
        source: replyAt <= manualAt ? 'chat' : 'manual', minutes: rounded(replied - entered),
        ownerId: replyAt <= manualAt ? repliedBy : manual.employeeId }];
      const employee = employees.get(ownerId);
      const cutoff = employee?.evidenceCutoffAt === undefined ? employee?.lastSuccessAt : employee.evidenceCutoffAt;
      const fresh = cutoff >= Math.max(entered, at - urgentFreshness) && cutoff <= at;
      const matched = local?.matched || archive.length || verified.some(link => link.ownerId === ownerId);
      if (matched && fresh) return [lead.id, { state: 'waiting' }];
      const candidates = (evidence.unmatched.get(ownerId) || []).filter(row =>
        !links.has(row.id) && Date.parse(row.firstAt) >= entered && Date.parse(row.firstAt) <= at &&
        row.messages.some(message => humanOutgoing(message) && Date.parse(message.at) >= entered && Date.parse(message.at) <= at));
      return [lead.id, { state: 'unknown', reason: candidates.length ? 'possible-reply' :
        matched ? 'collection-not-fresh' : 'unmatched',
      ...(candidates.length ? { claimIds: candidates.filter(row => row.claim).map(row => row.id) } : {}),
      ...(legacyLinks && candidates.some(row => !row.claim) ? { legacyIds: candidates.filter(row => !row.claim).map(row => row.id) } : {}) }];
    }));
  }

  function ownedLead(id, personId) {
    const lead = getLead(id);
    if (!lead || lead.owner?.id !== personId) throw new RequestError(404, '找不到此客户或你不是当前负责人');
    return lead;
  }

  function confirm(id, personId) {
    return transaction(() => {
      const lead = ownedLead(id, personId);
      const at = now();
      const response = snapshot([lead], at).get(id);
      if (response.state === 'not-tracked') throw new RequestError(409, '此客户未纳入首响统计');
      if (response.state === 'replied') return response;
      updateLead(id, current => ({ ...current, events: [{ id: randomUUID(), type: 'first-response-confirmed',
        employeeId: personId, actor: current.owner.name, at: new Date(at).toISOString(), text: '负责人确认已回复' },
      ...(current.events || [])] }));
      return snapshot([getLead(id)], at).get(id);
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

  function stats(leads, people, date, at = now()) {
    const cohort = leads.filter(lead => businessDate(lead.enteredAt) === date);
    const states = snapshot(cohort, at);
    const perOwner = Map.groupBy(cohort, lead => states.get(lead.id)?.ownerId ?? lead.owner?.id);
    const timeouts = Map.groupBy(timeoutsFor(date), row => row.owner);
    return people.map(person => {
      const responses = (perOwner.get(person.id) || []).map(lead => states.get(lead.id));
      const durations = responses.filter(row => row.state === 'replied').map(row => row.minutes).sort((a, b) => a - b);
      const mid = Math.floor(durations.length / 2);
      const mean = values => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10;
      return { id: person.id, name: person.name, replied: durations.length,
        averageMinutes: durations.length ? mean(durations) : null,
        medianMinutes: durations.length ? mean(durations.length % 2 ? [durations[mid]] : durations.slice(mid - 1, mid + 1)) : null,
        overdue: timeouts.get(person.id)?.length ?? 0, unknown: responses.filter(row => row.state === 'unknown').length };
    });
  }

  return { snapshot, confirm, confirmLegacyMatch, stats };
}
