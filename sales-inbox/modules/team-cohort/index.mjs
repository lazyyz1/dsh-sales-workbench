import { createHash } from 'node:crypto';
import { shiftBusinessDate, validBusinessDate } from '../../business-clock.mjs';
import { dailyWindow } from '../../daily-metrics.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { collectSalesBoardV2Signals } from '../../platform/boss-board-v2-signals.mjs';
import { cohortCoverage, cohortEvaluator, continuous, lastCompletedDate } from '../../platform/sales-cohort.mjs';
import { teamCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { invalid, missing, parameters, readSnapshot } from '../mobile-api/shared.mjs';

const iso = ms => new Date(ms).toISOString();
const version = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const validTeam = id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);
const validTeams = ids => Array.isArray(ids) && ids.length > 0 && ids.every(validTeam);
export const forbidden = () => new RequestError(403, '无权查看该团队的历史批次', {code:'FORBIDDEN_SCOPE'});

function query(params, { at, profile }) {
  const { date, from, to, teamId } = parameters(params, ['date','from','to','teamId']);
  if ((teamId !== undefined && !validTeam(teamId)) || (from === undefined) !== (to === undefined) ||
      (date !== undefined && from !== undefined)) throw invalid();
  const last = lastCompletedDate(at, profile);
  const first = date ?? from ?? last, end = date ?? to ?? last;
  if (!validBusinessDate(first) || !validBusinessDate(end) || first > end || end > last) throw invalid();
  const dates = [first];
  while (dates.at(-1) < end) {
    if (dates.length === 31) throw invalid();
    dates.push(shiftBusinessDate(dates.at(-1), 1));
  }
  return { dates, teamId };
}

function authorize({actor, person, session}, {accounts, tenantKey, sourceEnv}, teamId) {
  if (!teamCohortEnabled(sourceEnv, actor.realActorId)) throw missing();
  actor.assertCurrent();
  const caller = accounts.directory.get(actor.realActorId);
  if (!tenantKey || actor.tenantId !== tenantKey || person?.id !== actor.realActorId || caller?.id !== actor.realActorId ||
      person.feishu_tenant !== tenantKey || caller?.feishu_tenant !== tenantKey ||
      caller.status !== 'active' || caller.sales_removed || caller.roster_dismissed || caller.placeholder ||
      !Array.isArray(actor.roles) || actor.boardSummaryOnly || session.salesView === true ||
      !accounts.officeRolesFor(caller).sales) throw forbidden();

  const all = actor.roles.includes('boss') || actor.roles.includes('admin');
  const granted = accounts.directory.access(caller.id).teamIds;
  if (!all && (!actor.roles.includes('sales_manager') || !validTeams(granted) ||
      (teamId !== undefined && !granted.includes(teamId)))) throw forbidden();

  // Use only current local assignments. Never fall back to actor.dataScope,
  // former assignments or a company total when TEAM is empty.
  const authorized = new Set(all ? [] : granted);
  const members = new Map();
  for (const p of accounts.activeSalesMembers(tenantKey)) {
    if (p.feishu_tenant !== tenantKey || p.status !== 'active' || p.sales_removed || p.roster_dismissed ||
        p.id.startsWith('unclaimed-')) continue;
    const ids = accounts.directory.access(p.id).teamIds;
    if (!validTeams(ids)) continue;
    if (all) for (const id of ids) authorized.add(id);
    const teams = [...new Set(ids.filter(id => authorized.has(id)))].sort();
    if (teams.length) members.set(p.id, teams);
  }
  if (!authorized.size || (teamId !== undefined && !authorized.has(teamId))) throw forbidden();
  const teamIds = teamId === undefined ? [...authorized].sort() : [teamId];
  const scopeVersion = version([tenantKey, [...authorized].sort(), teamIds,
    [...members.keys()].sort().map(id => [id, members.get(id)])]);
  function teamsOf(id) {
    const teams = members.get(id) ?? [];
    return teamId === undefined ? teams : teams.filter(t => t === teamId);
  }
  return { teamIds, scopeVersion, teamsOf };
}

function attribution(disposition) {
  const base = { total:0, first:0, unknownFirst:0, followed:0, timePending:0, attemptOnly:0, noEvidence:0,
    restricted:0, closed:0, outOfPool:0, actionable:0, ...disposition };
  return {
    acquisitionAttribution: { ...base, transferredOut:0, transferredOutOfScope:0, unassigned:0 },
    handlingAttribution: { ...base, transferredIn:0, transferredInFromOutside:0 },
  };
}

function aggregate(day, scope, evaluator) {
  const totals = attribution(evaluator.disposition);
  const teams = new Map(scope.teamIds.map(teamId => [teamId, {teamId, ...attribution(evaluator.disposition)}]));
  for (const row of day.rows) {
    const judgment = evaluator.evaluate(row, day.window.start);
    const original = row.original, current = judgment.unassigned ? [] : row.current;
    const changed = row.result.winner.owner !== row.lead.owner?.id;
    function acquired({acquisitionAttribution: counts}, retained) {
      evaluator.add(counts, judgment);
      if (changed) counts.transferredOut++;
      if (!retained) counts.transferredOutOfScope++;
    }
    function handled({handlingAttribution: counts}, internal) {
      evaluator.add(counts, judgment);
      if (changed) counts.transferredIn++;
      if (!internal) counts.transferredInFromOutside++;
    }
    // One company winner per customer/day. Count once in the union even for
    // overlapping teams, then project the same judgment into each team.
    if (original.length) acquired(totals, current.length);
    if (current.length) handled(totals, original.length);
    for (const id of original) acquired(teams.get(id), current.includes(id));
    for (const id of current) handled(teams.get(id), original.includes(id));
  }
  return { ...totals, byTeam:[...teams.values()] };
}

function history(db, identity, options, dates, scope) {
  const {storage, at, tenantKey, accounts, profile, configuredCorps, customerAccess, checkpoint} = options;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  const coverage = cohortCoverage(db, tables, tenantKey, at);
  const connected = continuous(db, tables, checkpoint, at);
  const days = new Map(dates.map(date => [date, {window:dailyWindow(date, profile), rows:[], partial:false}]));
  const { companyProof } = customerAccess.snapshot(identity);
  const signals = collectSalesBoardV2Signals({
    storage, tenantKey, at, dates, profile, accounts, configuredCorps,
    scoped:() => true, fullDirectory:true, companyRollup:true, reviewAllowed:false,
    onCohortPending(lead, result, date) {
      if (scope.teamsOf(lead.owner?.id).length || result.actual.some(r => scope.teamsOf(r.owner).length))
        days.get(date).partial = true;
    },
    onCohortWinner(lead, result, flags, date) {
      const original = scope.teamsOf(result.winner.owner);
      const current = flags.waiting || flags.queued || flags.conflict ? [] : scope.teamsOf(lead.owner?.id);
      if (!original.length && !current.length) return;
      const day = days.get(date);
      if (result.winner.ms > at || companyProof(lead).decision !== 'keep') {
        day.partial = true;
        return;
      }
      if (result.winner.legacy) day.partial = true;
      day.rows.push({lead, result, flags, original, current});
    },
  });
  const rows = [...days.values()].flatMap(day => day.rows);
  const evaluator = cohortEvaluator(db, tables, options, rows, days.get(dates[0]).window.start, signals?.allowedPersonIds);
  const watermark = checkpoint && [checkpoint.instance_epoch, checkpoint.last_seq,
    checkpoint.last_event_key, checkpoint.last_prefix_hash];
  return dates.map(businessDate => {
    const day = days.get(businessDate);
    const window = {start:iso(day.window.start), end:iso(day.window.end)};
    const partial = day.partial || !connected || coverage?.earliest > day.window.start || coverage?.latest < day.window.end;
    const unavailable = !signals || coverage?.earliest == null || (partial && !day.rows.length);
    const status = unavailable ? 'unavailable' : partial ? 'partial' : 'ok';
    const data = unavailable ? {acquisitionAttribution:null, handlingAttribution:null, byTeam:[]}
      : aggregate(day, scope, evaluator);
    const batchVersion = version(['team-cohort-v1', businessDate, window, watermark, coverage, connected,
      evaluator.disposition, scope.scopeVersion, status, data]);
    return {businessDate, window, observedAt:iso(at), batchVersion, status, ...data};
  });
}

export function collectTeamCohort(identity, params, options) {
  const { dates, teamId } = query(params, options);
  const { storage } = options;
  const result = readSnapshot(storage, () => {
    const scope = authorize(identity, options, teamId);
    const batches = storage.read(db => history(db, identity, options, dates, scope));
    return {schemaVersion:1, scopeVersion:scope.scopeVersion, batches};
  });
  // Leave the data snapshot before rechecking the live session and memberships.
  const latest = readSnapshot(storage, () => authorize(identity, options, teamId));
  if (latest.scopeVersion !== result.scopeVersion) throw forbidden();
  return result;
}
