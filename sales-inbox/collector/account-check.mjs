// A name alone cannot identify a local account. Count distinct, uniquely matched customers.
const minimumMatches = 2;
const minimumRatio = 0.3;
export const maxAccountSample = 24;
const normalize = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, '') : '';

export function checkArchiveAccount(observed, expected, leads) {
  if (typeof observed?.userId === 'string' && observed.userId) return observed.userId === expected.userId;
  if (!normalize(expected.name) || normalize(observed?.name) !== normalize(expected.name) ||
    !Array.isArray(observed?.customers) || observed.customers.length > maxAccountSample) return false;
  const names = new Map();
  for (const lead of leads) {
    if (!lead.wecom?.externalId || lead.wecom.local || lead.wecom.removed) continue;
    for (const label of new Set([lead.name, lead.wecom.name, lead.wecom.remark].map(normalize).filter(Boolean))) {
      if (!names.has(label)) names.set(label, []);
      names.get(label).push(lead.id);
    }
  }
  const matched = new Set();
  const labels = new Set(observed.customers.map(normalize).filter(Boolean));
  for (const label of labels) {
    const candidates = names.get(label);
    if (candidates?.length === 1) matched.add(candidates[0]);
  }
  return matched.size >= minimumMatches && matched.size / labels.size >= minimumRatio;
}
