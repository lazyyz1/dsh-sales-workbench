import { shiftBusinessDate } from '../../../business-clock.mjs';
import { dailyWindow } from '../../../daily-metrics.mjs';
import { collectSalesBoardV2Signals } from '../../../platform/boss-board-v2-signals.mjs';
import { cohortCoverage, cohortEvaluator, continuous, lastCompletedDate } from '../../../platform/sales-cohort.mjs';
import { dispositionApplyEnabled, dispositionShadowEnabled } from '../../merge/auto-filing-policy.mjs';
import { forbidden } from '../scope.mjs';

function counts(evaluator) {
  return { total:0, first:0, unknownFirst:0, followed:0, timePending:0, attemptOnly:0, noEvidence:0,
    restricted:0, closed:0, outOfPool:0, actionable:0, ...evaluator.disposition };
}

function companyCohort(day, evaluator) {
  const totals = { ...counts(evaluator), transferred:0, unassigned:0 };
  for (const row of day.rows) {
    const judgment = evaluator.evaluate(row);
    evaluator.add(totals, judgment);
    if (judgment.transferred) totals.transferred++;
  }
  return totals;
}

function teamCohort(day, evaluator, context, breakdown) {
  const attribution = () => ({
    acquisitionAttribution: { ...counts(evaluator), transferredOut:0, transferredOutOfScope:0, unassigned:0 },
    handlingAttribution: { ...counts(evaluator), transferredIn:0, transferredInFromOutside:0 },
  });
  const union = attribution();
  const teams = new Map(breakdown ? context.teamIds.map(id => [id, attribution()]) : []);
  for (const row of day.rows) {
    const judgment = evaluator.evaluate(row, day.window.start);
    const original = row.original;
    const current = judgment.unassigned ? [] : row.current;
    const changed = row.result.winner.owner !== row.lead.owner?.id;
    function acquire({ acquisitionAttribution: target }, retained) {
      evaluator.add(target, judgment);
      if (changed) target.transferredOut++;
      if (!retained) target.transferredOutOfScope++;
    }
    function handle({ handlingAttribution: target }, internal) {
      evaluator.add(target, judgment);
      if (changed) target.transferredIn++;
      if (!internal) target.transferredInFromOutside++;
    }
    // The union counts a winner once even if either owner belongs to several teams.
    if (original.length) acquire(union, current.length);
    if (current.length) handle(union, original.length);
    if (!breakdown) continue;
    for (const id of original) acquire(teams.get(id), current.includes(id));
    for (const id of current) handle(teams.get(id), original.includes(id));
  }
  return { ...union, teams };
}

// Like 4A and P2-E, select the company winner before applying either attribution.
// A team-filtered roster here would promote a runner-up or lose a transfer.
function winners(options, context, days) {
  const { storage, tenantKey, at, profile, accounts, configuredCorps, customerAccess } = options;
  const { actor, teamsOf, scopeLevel } = context;
  const team = scopeLevel === 'TEAM';
  const directory = customerAccess.snapshot({
    actor, session:{ sessionKind:actor.sessionKind }, workspaceTenant:() => tenantKey,
    ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant,
  });
  return collectSalesBoardV2Signals({
    storage, tenantKey, at, profile, accounts, configuredCorps, dates:[...days.keys()],
    scoped:() => true, fullDirectory:true, companyRollup:true, reviewAllowed:false,
    onCohortPending(lead, result, date) {
      if (team && (teamsOf(lead.owner?.id).length || result.actual.some(r => teamsOf(r.owner).length)))
        days.get(date).partial = true;
    },
    onCohortWinner(lead, result, flags, date) {
      const day = days.get(date);
      const row = { lead, result, flags };
      if (team) {
        row.original = teamsOf(result.winner.owner);
        row.current = flags.waiting || flags.queued || flags.conflict ? [] : teamsOf(lead.owner?.id);
        if (!row.original.length && !row.current.length) return;
      }
      if (result.winner.ms > at || directory.companyProof(lead).decision !== 'keep') {
        day.partial = true;
        return;
      }
      if (result.winner.legacy) day.partial = true;
      day.winners++;
      if (team || directory.access(lead)) day.rows.push(row);
    },
  });
}

// F1 has already validated the interval and pinned storage.runOn to this db.
export function execute(input) {
  return readBatches(input);
}

// A separate, single completed business day for detail search. Never extend
// the public ALL aggregate's date/range contract.
export function companyCohortStates(input, date) {
  const { context } = input;
  if (context.scopeLevel !== 'ALL' || !context.cohortAllowed || date > context.businessDate) return null;
  const states = new Map();
  const result = readBatches(input, { date, states });
  return result.batches[0].intake === 'ok' && result.disposition !== 'unavailable' ? states : null;
}

function readBatches({ db, context, args, deps }, detail) {
  const at = Date.parse(context.asOf);
  const options = deps.cohortOptions(at);
  const { tenantKey, sourceEnv, profile, checkpoint } = options;
  const { businessDate, scopeLevel } = context;
  if (!db.isTransaction || options.storage.read(current => current !== db) || options.at !== at)
    throw new TypeError('同批查询必须使用调用方的快照与观察时刻');
  if (tenantKey !== context.tenantKey || lastCompletedDate(at, profile) !== businessDate ||
      !['ALL', 'TEAM'].includes(scopeLevel)) throw forbidden();
  const team = scopeLevel === 'TEAM';
  const first = team ? args.date ?? args.from ?? businessDate : detail?.date ?? businessDate;
  const end = team ? args.to ?? first : first;
  const days = new Map();
  for (let date = first; date <= end; date = shiftBusinessDate(date, 1))
    days.set(date, { window:dailyWindow(date, profile), rows:[], winners:0, partial:false });

  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  const dispositionMode = dispositionApplyEnabled(sourceEnv) ? 'apply' : dispositionShadowEnabled(sourceEnv) ? 'shadow' : 'off';
  const disposition = dispositionMode === 'off' ? 'disabled'
    : tables.has('sales_customer_dispositions') ? 'ok' : 'unavailable';
  const coverage = cohortCoverage(db, tables, tenantKey, at);
  const connected = continuous(db, tables, checkpoint, at);
  const signals = winners(options, context, days);
  if (!team && signals?.acquisitions.pending) days.get(first).partial = true;
  let evaluator;
  const batches = [];
  for (const [date, day] of days) {
    const { window } = day;
    const partial = day.partial || !connected || coverage?.earliest == null ||
      coverage.earliest > window.start || coverage.latest < window.end;
    const unavailable = !signals || (team && coverage?.earliest == null) || (partial && !day.winners);
    const intake = unavailable ? 'unavailable' : partial ? 'partial' : 'ok';
    let totals = null;
    if (detail && intake === 'ok') {
      const evidence = cohortEvaluator(db, tables, options, day.rows, window.start,
        signals.allowedPersonIds, { evidenceOnly:true });
      for (const row of day.rows) {
        const judgment = evidence.evaluate(row);
        if (!judgment.unassigned) detail.states.set(row.lead.id, judgment);
      }
    } else if (!detail && !unavailable) {
      // Load evidence once for the whole interval, then evaluate each day's own lower bound.
      evaluator ??= cohortEvaluator(db, tables, options, [...days.values()].flatMap(d => d.rows),
        days.get(first).window.start, signals.allowedPersonIds);
      totals = team ? teamCohort(day, evaluator, context, args.includeTeamBreakdown) : companyCohort(day, evaluator);
    }
    batches.push({ date, window, intake, totals });
  }
  return { dispositionMode, disposition, batches };
}
