import { maxAccountSample } from './protocol.mjs';

export { maxAccountSample };

// A name alone cannot identify a local account. Count distinct, uniquely matched customers.
const minimumMatches = 2;
const minimumRatio = 0.3;
const normalize = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, '') : '';

export function archiveNameConflicts(observed, expected) {
  if (observed?.userId) return observed.userId !== expected.userId;
  const name = normalize(observed?.name);
  const intended = normalize(expected?.name);
  return Boolean(name && intended && name !== intended);
}

export function archiveScopeConflicts(observed, expected) {
  return ['tenant', 'corpId', 'deviceSource'].some(key =>
    observed?.[key] != null && observed[key] !== expected[key]);
}

export function confirmableArchiveAccount(observed, expected) {
  if (observed?.userId || !/^[a-f0-9]{64}$/.test(observed?.fingerprint || '')) return null;
  const name = typeof observed.name === 'string' ? observed.name.trim().slice(0, 100) : '';
  const organization = typeof observed.organization === 'string' ? observed.organization.trim().slice(0, 120) : '';
  if (!name || !organization || normalize(name) !== normalize(expected.name)) return null;
  return { name, organization, fingerprint: observed.fingerprint };
}

export function checkArchiveAccount(observed, expected, leads) {
  if (archiveScopeConflicts(observed, expected)) return false;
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
