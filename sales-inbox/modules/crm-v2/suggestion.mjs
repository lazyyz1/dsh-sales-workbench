import { appendAudit } from './audit.mjs';

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;

export function aiSuggestion(outcome, outcomeStatus, lastIncomingAt) {
  // 旧记录的时间精度不同，保留迁移映射的一秒容差。
  if (!outcome || Date.parse(lastIncomingAt) > Date.parse(outcome.at) + 1000) return null;
  const source = { quote: text(outcome.quote, 200), evidenceId: outcome.evidenceId || null, at: outcome.at || null };
  if (outcome.state === 'closed') return { type: 'lost', reason: 'refused', ...source };
  if (outcome.state === 'later') return { type: 'sleeping', wakeAt: validDay(outcome.until), ...source };
  if (outcome.state === 'won' && !['confirmed', 'dismissed', 'revoked'].includes(outcomeStatus)) {
    const amount = Number(outcome.amount);
    return { type: 'won', product: text(outcome.product, 30) || null, amount: Number.isFinite(amount) && amount > 0 ? amount : null, ...source };
  }
  return null;
}

export function suggestionFromAnalysis({ outcome, outcomeStatus, lastIncomingAt, analysisId, signature, at }) {
  const suggestion = aiSuggestion(outcome, outcomeStatus, lastIncomingAt);
  return suggestion && { ...suggestion, analysisId, signature, createdAt: at };
}

// 没有建议时也需要本次分析的签名，才能判断原建议是否过期。
export function mergeSuggestion(crmV2, suggestion, { at, signature, type }) {
  if (!crmV2 || ['won', 'lost'].includes(crmV2.terminalType)) return;
  const grade = suggestion?.type === 'grade' || type === 'grade';
  const slot = grade ? 'gradeSuggestion' : 'aiPendingSuggestion';
  const pending = crmV2[slot] ?? null;
  if (suggestion) {
    if (crmV2.terminalType === 'sleeping' && suggestion.type === 'sleeping') return;
    const matches = prior => prior?.type === suggestion.type && prior.signature === suggestion.signature;
    if (matches(pending) || matches(grade ? crmV2.gradeSuggestionDismissed : crmV2.suggestionDismissed)) return;
  } else if (!pending || signature == null || pending.signature === signature) return;

  const changes = { [slot]: [pending, suggestion] };
  return { ...crmV2, [slot]: suggestion, audit: appendAudit(crmV2, { at, source: 'ai', changes }) };
}
