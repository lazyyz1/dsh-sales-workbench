import { createHash, randomUUID } from 'node:crypto';
import { businessFile } from './store/index.mjs';
import { actorId, assertActorCurrent, can, canAccessOwner, canReadOwner, canWriteOwner } from './core/authorization.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { localBusinessInstant } from './business-clock.mjs';

const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
export const validBusinessTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  /^\d{4}-\d{2}-\d{2}T/.test(value);

export function factActor(actor, ownerId, ErrorType) {
  assertActorCurrent(actor);
  const realActorId = actorId(actor);
  if (realActorId && realActorId === ownerId && canWriteOwner(actor, ownerId)) return { realActorId, onBehalfOf: null };
  if (realActorId && actor?.onBehalfOf === ownerId && canReadOwner(actor, ownerId) && canAccessOwner(actor, ownerId, 'facts:confirm-for-owner')) {
    return { realActorId, onBehalfOf: ownerId };
  }
  throw new ErrorType(403, '由负责人或获授权的代办人员核验业务事实');
}

export const funnelKinds = Object.freeze({ lead: 'newLeads', sale: 'sales', payment: 'payments' });
const sourceKinds = { lead: ['form', 'lead-pool', 'channel-import'], sale: ['order', 'contract', 'payment'], payment: ['payment'] };
const identifier = value => typeof value === 'string' && /^[\w.-]{1,120}$/.test(value);
const difference = (before, after, fields) => Object.fromEntries(fields.filter(key =>
  JSON.stringify(before?.[key]) !== JSON.stringify(after[key])).map(key => [key, { from: before?.[key] ?? null, to: after[key] ?? null }]));
const funnelFields = ['customerId', 'leadEventId', 'occurredAt', 'source', 'status', 'reason'];

export function createFunnelLedger({ storage, dateFor, ErrorType }) {
  const records = storage.doc('funnel-business-facts');
  const coverage = storage.doc('funnel-coverage');
  const read = () => ({ histories: records.entries().map(([, revisions]) => revisions),
    coverage: Object.fromEntries(coverage.entries()) });
  function declareCoverage(actor, kind, start, today) {
    assertActorCurrent(actor);
    if (!can(actor, 'settings:manage')) throw new ErrorType(403, '仅配置管理员可登记来源覆盖起始日');
    if (typeof kind !== 'string' || !Object.hasOwn(funnelKinds, kind) ||
        typeof start !== 'string' || dateFor(localBusinessInstant(start + 'T00:00', dateFor)) !== start || start > today) {
      throw new ErrorType(400, '请选择有效来源和覆盖起始日');
    }
    coverage.set(kind, { start, realActorId: actorId(actor) });
  }

  function save(actor, lead, body, at) {
    const { kind, opportunityId, source, operation = 'confirm' } = body;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (typeof kind !== 'string' || !Object.hasOwn(sourceKinds, kind) || !sourceKinds[kind].includes(source?.type) || !identifier(source?.id) ||
        !['confirm', 'revise', 'refund', 'revoke'].includes(operation) || (operation === 'refund' && kind === 'lead') ||
        (operation !== 'confirm' && (!reason || reason.length > 500)) ||
        (kind !== 'lead' && (!lead || !identifier(opportunityId)))) {
      throw new ErrorType(400, '请提供有效的事实类型、凭据和修订说明');
    }
    const eventId = body.eventId || hash(kind === 'lead' ? [kind, source.type, source.id] :
      [kind, lead.id, opportunityId, kind === 'payment' ? source.id : null]);
    if (!identifier(eventId)) throw new ErrorType(400, '业务事实编号有误');
    return records.update(eventId, (history = []) => {
      const previous = history.at(-1);
      if ((body.eventId || operation !== 'confirm') && !previous) throw new ErrorType(404, '找不到业务事实');
      if (previous && (previous.kind !== kind || (previous.customerId && previous.customerId !== lead?.id) ||
          (kind !== 'lead' && previous.opportunityId !== opportunityId))) throw new ErrorType(409, '事实标识与原事件不一致');
      const occurredAt = body.occurredAt ?? previous?.occurredAt;
      if (!validBusinessTime(occurredAt) || Date.parse(occurredAt) > Date.parse(at)) throw new ErrorType(400, '请选择已经发生的事实时间');
      const businessOwner = previous?.businessOwner ?? (lead ? businessOwnerAt(lead, occurredAt) : actor.onBehalfOf || actorId(actor));
      if (!businessOwner) throw new ErrorType(409, '事实发生时的归属待核');
      const audit = factActor(actor, lead?.owner?.id ?? businessOwner, ErrorType);
      if (previous && !previous.customerId && lead && businessOwner !== lead.owner?.id) factActor(actor, businessOwner, ErrorType);
      const leadEventId = body.leadEventId ?? previous?.leadEventId ?? null;
      const linkedLead = identifier(leadEventId) && records.get(leadEventId)?.at(-1);
      if (leadEventId && (kind === 'lead' || linkedLead?.kind !== 'lead' ||
          linkedLead.customerId !== lead?.id)) throw new ErrorType(400, '线索与成交客户不一致');
      const status = operation === 'revoke' ? 'revoked' : operation === 'refund' ? 'refunded' :
        operation === 'revise' ? previous.status : 'confirmed';
      const next = { ...audit, kind, eventId, customerId: lead?.id ?? null, leadEventId,
        opportunityId: kind === 'lead' ? null : opportunityId, occurredAt: new Date(occurredAt).toISOString(),
        businessDate: dateFor(occurredAt), verifiedAt: at, businessOwner, status, reason,
        source: { type: source.type, id: source.id },
        adjustmentEvidence: previous?.adjustmentEvidence ?? null, adjustmentAt: previous?.adjustmentAt ?? null };
      if (operation === 'refund' || operation === 'revoke') {
        if (operation === 'refund' && previous.status === 'revoked') throw new ErrorType(409, '已撤销的事实不能登记退款');
        const adjustmentAt = body.adjustmentAt ?? (previous.status === status ? previous.adjustmentAt : at);
        if (!validBusinessTime(adjustmentAt) || Date.parse(adjustmentAt) < Date.parse(previous.occurredAt) ||
            Date.parse(adjustmentAt) > Date.parse(at)) throw new ErrorType(400, '退款或撤销时间需在原事件发生后且已发生');
        next.occurredAt = previous.occurredAt;
        next.businessDate = previous.businessDate;
        next.source = previous.source;
        next.adjustmentAt = new Date(adjustmentAt).toISOString();
        next.adjustmentEvidence = { type: source.type, id: source.id };
      }
      const fields = [...funnelFields, 'adjustmentEvidence', 'adjustmentAt'];
      const changes = difference(previous, next, fields);
      if (previous && !Object.keys(changes).length) return history;
      if (previous && (operation === 'confirm' || body.revision !== previous.revision)) {
        throw new ErrorType(409, '事实已登记或版本已变化，请按最新版本修订');
      }
      const start = coverage.get(kind)?.start ?? null;
      return [...history, { ...next, revision: (previous?.revision ?? 0) + 1, changes,
        historicalCoverageMissing: !start || next.businessDate < start, coverageStart: start }];
    }).at(-1);
  }
  return { read, declareCoverage, save };
}

export function factEvidence(item, id, raw) {
  return { ...item, evidenceId: id || 'history-' + hash([item.at, item.from, raw]),
    evidenceVersion: hash([Date.parse(item.at), item.from, raw]) };
}

export function legacyFact(entry, lead, date, kind) {
  const old = entry?.confirmation;
  if (!old?.by || !validBusinessTime(old.at) ||
      (kind === 'communication' && !['effective', 'none'].includes(old.decision)) ||
      (kind === 'appointment' && (!validBusinessTime(old.acceptedAt) || !validBusinessTime(old.scheduledAt))) ||
      (kind === 'diagnosis' && old.completedOn !== date)) return null;
  return { ...old, eventId: 'legacy-' + hash([kind, lead.id, date, old.by]), revision: 1, legacy: true,
    customerId: lead.id, occurredAt: old.acceptedAt ?? old.occurredAt ?? null, businessDate: date, confirmed: true,
    businessOwner: old.businessOwner || (old.by === 'system' ? businessOwnerAt(lead, old.acceptedAt || old.occurredAt) : old.by),
    historicalEvidenceMissing: !entry.suggestion?.evidence?.length || entry.suggestion.version !== old.version,
    evidence: entry.suggestion?.version === old.version ? entry.suggestion.evidence || [] : [] };
}

export function readBusinessFact(entry, lead, date, kind, sources) {
  const history = entry?.businessEvents ?? [];
  const fact = history.at(-1) ?? legacyFact(entry, lead, date, kind);
  const evidence = fact?.evidence?.length ? new Map((sources || []).map(item => [item.evidenceId, item.evidenceVersion])) : null;
  const changed = evidence && fact.evidence.some(item => item.evidenceId && evidence.get(item.evidenceId) !== item.evidenceVersion);
  const reason = changed ? '原引用的消息或人工记录已修订、撤销或不再关联。'
    : fact?.legacy && !(fact.evidence || []).length ? '旧确认仍保留，原核对依据暂无法定位。' : '';
  const confirmation = fact?.confirmed ? fact : null;
  const revokedByOwner = fact?.confirmed === false && fact.by !== 'system';
  const sourceLabel = confirmation?.source === '系统判定' ? '系统判定' : confirmation || revokedByOwner ? '人工确认' : '待确认';
  return { confirmation, sourceLabel, revokedByOwner, stale: Boolean(confirmation && reason), needsReview: confirmation ? reason : '',
    legacyIncomplete: Boolean(entry?.confirmation && !fact), factHistory: history.length ? history : fact ? [fact] : [] };
}

function contentHash(next, version = null) {
  const fields = [next.confirmed, next.reason, next.decision, next.scheduledAt, next.acceptedAt, next.completedOn,
    next.occurredAt, next.revokeReason, next.evidence?.map(item => [item.evidenceId, item.evidenceVersion])];
  if (version) fields.push(version);
  return hash(fields);
}

export function projectSystemBusinessFact({ kind, lead, date, entry, suggestion, at }) {
  if (!lead.owner?.id || entry?.confirmation) return {};
  const events = entry?.businessEvents || [];
  const previous = events.at(-1);
  if (previous && previous.by !== 'system') return {};
  const { status, confidence, reason, evidence, version, scheduledAt, acceptedAt, completedOn } = suggestion;
  let values;
  if (confidence === 'high' && evidence.length) {
    if (kind === 'communication' && ['effective', 'none'].includes(status)) {
      values = { decision: status, occurredAt: evidence.at(-1).at };
    } else if (kind === 'appointment' && status === 'ready' && validBusinessTime(acceptedAt) && validBusinessTime(scheduledAt)) {
      values = { acceptedAt, scheduledAt, occurredAt: acceptedAt };
    } else if (kind === 'diagnosis' && status === 'completed' && completedOn === date) {
      values = { completedOn, occurredAt: evidence[0].at };
    }
  }
  if (!values && !previous?.confirmed) return {};
  const next = values ? { ...values, reason, evidence, confirmed: true } :
    { ...previous, confirmed: false, revokeReason: reason, evidence };
  const content = contentHash(next, version);
  if (previous?.content === content) return {};
  return { businessEvents: [...events, { ...next, content, source: '系统判定', by: 'system', byName: '系统',
    eventId: previous?.eventId || randomUUID(), revision: (previous?.revision || 0) + 1,
    customerId: lead.id, kind, businessDate: date, at, realActorId: 'system', onBehalfOf: null,
    businessOwner: previous ? previous.businessOwner : businessOwnerAt(lead, next.occurredAt),
    changes: difference(previous, next, ['confirmed', 'occurredAt', 'evidence', 'reason', 'revokeReason']),
  }] };
}

export function saveBusinessFact({ file, key, load, store, kind, lead, date, actor, body, values, evidence, ErrorType, ai, suggestion, positiveStatus }) {
  const audit = factActor(actor, lead.owner?.id, ErrorType);
  const data = businessFile(file);
  return data.transaction(() => {
    const records = load();
    const row = records[key];
    const events = [...(row?.businessEvents ?? [])];
    const previous = events.at(-1) ?? legacyFact(row, lead, date, kind);
    if (previous && !events.length) {
      data.archiveLegacy(records);
      events.push(previous);
    }
    if (body.operation === 'revoke' && !previous?.confirmed) return;
    if ((body.eventId && body.eventId !== previous?.eventId) ||
        (body.revision !== undefined && body.revision !== previous?.revision)) throw new ErrorType(409, '记录已更新，请刷新后重试');
    const cancelled = body.operation === 'revoke';
    const next = cancelled ? { ...previous, confirmed: false, source: '人工记录',
      revokeReason: String(body.reason || '').trim().slice(0, 200) }
      : { ...values, confirmed: true, evidence, source: body.manual ? '人工记录' : '聊天核对' };
    if (!cancelled && body.aiVerdict !== undefined && !['adopt', 'override'].includes(body.aiVerdict)) {
      throw new ErrorType(400, 'AI 复核结果只能是采纳或改判');
    }
    const submitted = values?.decision === 'none' ? 'none' : positiveStatus;
    if (!cancelled && suggestion?.judgment && ai) {
      next.aiVerdict = ai.confirm(kind, key, suggestion, body.aiVerdict, submitted === suggestion.status);
    }
    const content = contentHash(next);
    if (previous?.content === content && previous.aiVerdict === next.aiVerdict && previous.aiJudgment === suggestion?.judgment) return;
    events.push({
      ...next, ...(next.aiVerdict && { aiJudgment: suggestion?.judgment || previous?.aiJudgment }), content, eventId: previous?.eventId || randomUUID(), revision: (previous?.revision || 0) + 1,
      ...audit, customerId: lead.id, kind, businessDate: date, by: audit.realActorId,
      byName: audit.onBehalfOf ? audit.realActorId : lead.owner.name, at: new Date().toISOString(),
      businessOwner: previous ? previous.businessOwner ?? (previous.by !== 'system' ? previous.by : null) : businessOwnerAt(lead, next.occurredAt),
      changes: difference(previous, next, ['confirmed', 'decision', 'occurredAt', 'scheduledAt', 'evidence', 'reason', 'revokeReason']),
    });
    store(key, { businessEvents: events });
  });
}

export function manualTime(value, date, dateFor, ErrorType) {
  const at = localBusinessInstant(value, dateFor);
  if (!validBusinessTime(at) || dateFor(at) !== date || Date.parse(at) > Date.now()) {
    throw new ErrorType(400, '请填写统计日当天已发生的业务时间');
  }
  return new Date(at).toISOString();
}
