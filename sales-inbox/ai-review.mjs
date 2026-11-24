import { RequestError } from './core/request-error.mjs';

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
