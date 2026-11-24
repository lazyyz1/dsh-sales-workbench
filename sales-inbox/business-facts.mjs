import { createHash, randomUUID } from 'node:crypto';
import { businessFile } from './store/index.mjs';

const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
export const validBusinessTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  /^\d{4}-\d{2}-\d{2}T/.test(value);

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
    customerId: lead.id, occurredAt: old.acceptedAt ?? null, businessDate: date, confirmed: true,
    evidence: entry.suggestion?.version === old.version ? entry.suggestion.evidence || [] : [] };
}

export function readBusinessFact(entry, lead, date, kind, sources) {
  const history = entry?.businessEvents ?? [];
  const fact = history.at(-1) ?? legacyFact(entry, lead, date, kind);
  const evidence = new Map((sources || []).map(item => [item.evidenceId, item.evidenceVersion]));
  const changes = (fact?.evidence || []).filter(item => item.evidenceId && evidence.get(item.evidenceId) !== item.evidenceVersion);
  const reason = changes.length ? '原引用的消息或人工记录已修订、撤销或不再关联。'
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
    customerId: lead.id, kind, businessDate: date, at, businessOwner: previous?.businessOwner || lead.owner.id,
  }] };
}

export function saveBusinessFact({ file, key, load, store, kind, lead, date, actor, body, values, evidence, ErrorType, ai, suggestion, positiveStatus }) {
  if (actor !== lead.owner?.id) throw new ErrorType(403, '由该客户的负责人记录实际业务结果');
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
    if (body.eventId && body.eventId !== previous?.eventId) throw new ErrorType(409, '记录已更新，请刷新后重试');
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
      customerId: lead.id, kind, businessDate: date, by: actor, byName: lead.owner.name, at: new Date().toISOString(),
      businessOwner: previous?.businessOwner || previous?.by || actor,
    });
    store(key, { businessEvents: events });
  });
}

export function manualTime(value, date, dateFor, ErrorType) {
  const at = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? value + ':00+08:00' : value;
  if (!validBusinessTime(at) || dateFor(at) !== date || Date.parse(at) > Date.now()) {
    throw new ErrorType(400, '请填写统计日当天已发生的新加坡时间');
  }
  return new Date(at).toISOString();
}