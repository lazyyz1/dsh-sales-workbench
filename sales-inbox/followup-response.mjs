import { randomUUID } from 'node:crypto';
import { ownershipPeriods } from './business-ownership.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { outgoingMessageKind, nonTextPlaceholder, systemArchiveTypes } from './collector/archive-messages.mjs';
import { urgentFreshness } from './collector/protocol.mjs';
import { firstResponseTiming, workingResponseClock } from './first-response.mjs';
import { RequestError } from './core/request-error.mjs';

export const validResponseStages = (values, length, max) => Array.isArray(values) && values.length === length &&
  values.every((value, i) => Number.isInteger(value) && value > (values[i - 1] ?? 0) && value <= max);

export function followupResponseTiming(notify = {}) {
  return { hours: firstResponseTiming(notify).hours, deliveryEnabledAt: Date.parse(notify.deliveryEnabledAt || notify.enabledAt),
    stages: validResponseStages(notify.followupStages, 2, 480) ? notify.followupStages : [30, 60] };
}

const incoming = row => row.direction === 'incoming' && !row.system && !row.autoWelcome && !row.automated &&
  !systemArchiveTypes.includes(Number(row.raw_type)) && !['placeholder', 'unsupported', 'system'].includes(row.kind || row.type) &&
  typeof row.text === 'string' && Boolean(row.text.trim()) && row.text.trim() !== nonTextPlaceholder;
const roundKey = row => String(row.id || row.at);
const time = row => Date.parse(row.at);
const minutes = elapsed => Math.round(elapsed / 6000) / 10;

export function createFollowupResponse({ readConfig, readMessages, collectionEmployees, firstResponse, followStatusOf,
  getLead, updateLead, transaction, now = Date.now }) {
  function evidence(lead, period, at) {
    const within = row => time(row) >= period.start && time(row) < period.end && time(row) <= at;
    const chats = readMessages({ ...lead, owner: period.owner }).filter(within).sort((a, b) => time(a) - time(b));
    const replies = chats.filter(row => outgoingMessageKind(row) === 'human').map(row => ({ at: row.at, source: 'chat' }));
    const manual = new Map();
    for (const row of lead.events || []) {
      if (row.type !== 'followup-response-confirmed' || row.actorId !== period.owner.id || !within(row)) continue;
      const key = JSON.stringify([row.roundId, row.since]);
      const previous = manual.get(key);
      if (!previous || time(row) < time(previous)) manual.set(key, { at: row.at, source: 'manual' });
    }
    return { chats, replies, manual };
  }

  function result(start, hours, at, reply, employee) {
    const base = { roundId: roundKey(start), since: start.at };
    const clock = workingResponseClock(time(start), reply ? time(reply) : at, hours);
    if (reply) return { ...base, state: 'replied', repliedAt: reply.at, workingMinutes: minutes(clock.elapsed), source: reply.source };
    const cutoff = employee?.evidenceCutoffAt === undefined ? employee?.lastSuccessAt : employee.evidenceCutoffAt;
    return { ...base, state: 'waiting', elapsedWorkingMinutes: minutes(clock.elapsed), working: clock.working,
      snippet: '客户发来企微消息', ...(!(cutoff >= Math.max(time(start), at - urgentFreshness) && cutoff <= at) ||
        employee?.lastFailureAt > employee?.lastSuccessAt ? { collectionUncertain: true } : {}) };
  }

  function replyFor(start, chatReply, manual) {
    const click = manual.get(JSON.stringify([roundKey(start), start.at]));
    return click && time(click) >= time(start) && (!chatReply || time(click) < time(chatReply)) ? click : chatReply;
  }

  function snapshot(leads, at = now(), first = firstResponse?.snapshot(leads, at) ?? new Map(), knownStatuses) {
    const timing = followupResponseTiming(readConfig().notify);
    const output = new Map();
    if (!Number.isFinite(timing.deliveryEnabledAt)) return output;
    let employees;
    for (const lead of leads) {
      const status = first.get(lead.id);
      if (!lead.wecom || !lead.owner?.id || lead.wecom.removed || customerLifecycle(lead).isClosed || status?.state === 'waiting' ||
          (status?.state === 'unknown' && Date.parse(status.enteredAt) >= timing.deliveryEnabledAt)) continue;
      const period = ownershipPeriods(lead).at(-1);
      const state = evidence(lead, period, at);
      const starts = state.chats.filter(row => incoming(row) && time(row) >= timing.deliveryEnabledAt);
      if (!starts.length || (knownStatuses ? knownStatuses.get(lead.id) : followStatusOf?.(lead)?.queueStatus) === 'closed') continue;
      // Once a round has been answered, later customer messages start a distinct round.
      let start;
      let reply;
      let cursor = 0;
      for (const row of starts) {
        if (start && (!reply || time(row) <= time(reply))) continue;
        start = row;
        while (cursor < state.replies.length && time(state.replies[cursor]) <= time(row)) cursor++;
        reply = replyFor(row, state.replies[cursor], state.manual);
      }
      if (!reply) employees ??= new Map(collectionEmployees().map(row => [row.ownerId, row]));
      output.set(lead.id, result(start, timing.hours, at, reply, employees?.get(lead.owner.id)));
    }
    return output;
  }

  function responseForRound(lead, ownerId, roundId, since, at = now()) {
    const startAt = Date.parse(since);
    const period = ownershipPeriods(lead).find(row => row.owner?.id === ownerId && startAt >= row.start && startAt < row.end);
    if (!period || startAt > at) return;
    const state = evidence(lead, period, at);
    const reply = replyFor({ id: roundId, at: since }, state.replies.find(row => time(row) > startAt), state.manual);
    if (reply) return result({ id: roundId, at: since }, followupResponseTiming(readConfig().notify).hours, at, reply);
  }

  function confirm(id, ownerId, roundId, { expectedSince } = {}) {
    return transaction(() => {
      const lead = getLead(id);
      if (!lead || lead.owner?.id !== ownerId) throw new RequestError(404, '找不到此客户或你不是当前负责人');
      const at = now();
      const current = snapshot([lead], at).get(id);
      if (!current || current.roundId !== roundId || (expectedSince !== undefined && current.since !== expectedSince)) {
        throw new RequestError(409, '该轮跟进已变化，请刷新客户卡');
      }
      if (current.state === 'replied') return current;
      const event = { id: randomUUID(), type: 'followup-response-confirmed', actor: lead.owner.name, actorId: ownerId, roundId,
        since: current.since, at: new Date(at).toISOString(), text: '负责人确认已回复跟进' };
      const saved = updateLead(id, old => ({ ...old, events: [event, ...(old.events || [])] }));
      return responseForRound(saved, ownerId, roundId, current.since, at);
    });
  }
  return { snapshot, responseForRound, confirm };
}
