import { RequestError } from './core/request-error.mjs';
import { createHash } from 'node:crypto';
import { ownershipPeriods } from './business-ownership.mjs';

export function versionedSuggestion(kind, lead, sources, saved) {
  const hashFor = owner => createHash('sha256').update(kind + '-v1')
    .update(JSON.stringify([owner, sources])).digest('hex');
  const current = lead.owner?.id;
  const version = hashFor(current);
  if (saved?.version === version) return { version, suggestion: saved };
  if (!saved?.version || !sources?.length || !saved.evidence?.length) return { version, suggestion: null };

  // 转交前的识别结果仍须匹配完整原证据；编辑时始终使用当前负责人的版本。
  const through = sources.reduce((latest, source) => Math.max(latest, Date.parse(source.at)), -Infinity);
  const prior = ownershipPeriods(lead).some(({ owner, end }) => owner?.id && owner.id !== current &&
    Number.isFinite(end) && through < end && saved.version === hashFor(owner.id));
  return { version, suggestion: prior ? saved : null };
}

export const aiConfidence = value => ['high', 'medium', 'low'].includes(value) ? value : 'low';

export function verdictFor(explicit, same) {
  if (explicit !== undefined && explicit !== 'adopt' && explicit !== 'override') {
    throw new RequestError(400, 'AI 复核结果只能是采纳或改判');
  }
  return explicit ?? (same ? 'adopt' : 'override');
}

export function reviewProjection(facts, suggestion) {
  return {
    ...(suggestion ? { suggestion: { ...suggestion, confidence: aiConfidence(suggestion.confidence) } } : { suggestion: null }),
    source: facts.confirmation?.source === '系统判定' ? 'system'
      : facts.confirmation || facts.revokedByOwner ? 'manual' : suggestion?.unified ? 'ai-shadow' : 'pending',
  };
}
