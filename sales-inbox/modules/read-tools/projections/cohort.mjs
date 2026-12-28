import { createHash } from 'node:crypto';

const common = ['total', 'first', 'unknownFirst', 'followed', 'timePending', 'attemptOnly', 'noEvidence',
  'restricted', 'closed', 'outOfPool', 'actionable'];
const company = [...common, 'transferred', 'unassigned'];
const acquisition = [...common, 'transferredOut', 'transferredOutOfScope', 'unassigned'];
const handling = [...common, 'transferredIn', 'transferredInFromOutside'];
const iso = ms => new Date(ms).toISOString();
const windowOf = ({ start, end }) => ({ start:iso(start), end:iso(end) });

function counts(source, fields, rules, disposition) {
  const number = key => {
    if (!source) return null;
    const value = source[key];
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError();
    return value;
  };
  const result = Object.fromEntries(fields.map(key => [key, number(key)]));
  const { dispositionMode, actionableRuleVersion } = rules;
  if (dispositionMode !== 'off') {
    result.actionableRuleVersion = actionableRuleVersion;
    result.waived = disposition === 'ok' ? number('waived') : null;
    if (dispositionMode === 'shadow')
      result.shadowActionable = disposition === 'ok' ? number('shadowActionable') : null;
    // A pre-upgrade database can establish the legacy count only.
    if (dispositionMode === 'apply' && disposition !== 'ok') result.actionable = null;
  }
  return result;
}

function combined(intake, disposition) {
  return intake === 'ok' && disposition === 'unavailable' ? 'partial' : intake;
}

function teamBatch({ date, window, intake, totals }, context, breakdown, rules, disposition) {
  const attribution = source => ({
    acquisitionAttribution: source ? counts(source.acquisitionAttribution, acquisition, rules, disposition) : null,
    handlingAttribution: source ? counts(source.handlingAttribution, handling, rules, disposition) : null,
  });
  const batch = { businessDate:date, window:windowOf(window), status:combined(intake, disposition),
    ...attribution(totals) };
  if (breakdown) batch.byTeam = totals ? context.teamIds.map(teamId => ({
    teamId, ...attribution(totals.teams.get(teamId)),
  })) : [];
  // Only the authorized aggregate affects the digest. A new observation of
  // unchanged results (including unrelated intake activity) keeps its version.
  const batchVersion = createHash('sha256').update(JSON.stringify([context.scopeVersion, rules, batch])).digest('hex');
  return { ...batch, observedAt:context.asOf, batchVersion };
}

export function project(raw, context, args) {
  const { dispositionMode, disposition, batches } = raw;
  const rules = {
    recomputedFromCurrentEvidence:true, dispositionMode,
    actionableRuleVersion:dispositionMode === 'apply' ? 'disposition-v1' : 'legacy-v1',
  };
  const observation = context.observationMode === 'offline_readonly_copy'
    ? { observationMode:'offline_readonly_copy' } : {};
  const intake = batches.every(b => b.intake === 'ok') ? 'ok'
    : batches.every(b => b.intake === 'unavailable') ? 'unavailable' : 'partial';
  const status = combined(intake, disposition);
  const coverage = { intake, disposition };
  if (context.scopeLevel === 'ALL') {
    const [{ date, window, totals }] = batches;
    const companyCohort = { date, window:windowOf(window), status, ...observation, ...rules,
      ...counts(totals, company, rules, disposition) };
    return { status, coverage, data:{ companyCohort } };
  }
  const teamCohort = { ...observation, ...rules, batches:batches.map(batch =>
    teamBatch(batch, context, args.includeTeamBreakdown, rules, disposition)) };
  return { status, coverage, data:{ teamCohort } };
}
