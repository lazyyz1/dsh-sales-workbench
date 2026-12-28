import { dailyWindow } from '../../../daily-metrics.mjs';
import { collectSalesBoardV2Signals } from '../../../platform/boss-board-v2-signals.mjs';
import { cohortCoverage, cohortEvaluator, continuous } from '../../../platform/sales-cohort.mjs';
import { dispositionApplyEnabled, dispositionShadowEnabled } from '../../merge/auto-filing-policy.mjs';
import { cohortCategoryAllowed } from '../policy.mjs';
import { readMaterialMetadata } from '../readers/material-metadata.mjs';
import { readOwnershipCounts } from '../readers/ownership-counts.mjs';
import { readPlanCounts } from '../readers/plan-counts.mjs';

function cohortReview({ db, context, deps, tables, companyProof }) {
  const { personId, scopeLevel, tenantKey, businessDate, profile, asOf, allowedPersonIds } = context;
  if (!(context.cohortAllowed ?? cohortCategoryAllowed(deps.sourceEnv, personId, scopeLevel))) return null;
  const at = Date.parse(asOf);
  const options = deps.cohortOptions(at);
  const window = dailyWindow(businessDate, profile);
  const team = scopeLevel === 'TEAM';
  const handles = id => allowedPersonIds.has(id);
  const coverage = cohortCoverage(db, tables, tenantKey, at);
  const apply = dispositionApplyEnabled(deps.sourceEnv);
  const missingDisposition = (apply || dispositionShadowEnabled(deps.sourceEnv)) &&
    !tables.has('sales_customer_dispositions');
  const unavailable = { status:'unavailable', actionableCount:null, waivedCount:null };
  if (coverage?.earliest == null || (apply && missingDisposition)) return unavailable;

  let partial = coverage.earliest > window.start || coverage.latest < window.end ||
    !continuous(db, tables, options.checkpoint, at);
  const rows = [];
  let winners = 0;
  // As in team-cohort/history, first select one company winner. Restrict by
  // current assignment *after* selection, so a transfer into the team survives.
  const signals = collectSalesBoardV2Signals({
    storage:deps.storage, accounts:deps.accounts, configuredCorps:options.configuredCorps,
    tenantKey, at, profile, dates:[businessDate], scoped:() => true,
    fullDirectory:true, companyRollup:true, reviewAllowed:false,
    onCohortPending(lead, result) {
      if (!team || handles(lead.owner?.id) || result.actual.some(r => handles(r.owner))) partial = true;
    },
    onCohortWinner(lead, result, flags) {
      const current = handles(lead.owner?.id) && !flags.waiting && !flags.queued && !flags.conflict;
      if (team && !current && !handles(result.winner.owner)) return;
      if (result.winner.ms > at || companyProof(lead).decision !== 'keep') {
        partial = true;
        return;
      }
      winners++;
      if (result.winner.legacy) partial = true;
      if (!team || current) rows.push({ lead, result, flags });
    },
  });
  if (!signals) return unavailable;
  if (partial) return winners ? { ...unavailable, status:'partial' } : unavailable;

  const evaluator = cohortEvaluator(db, tables, options, rows, window.start, signals.allowedPersonIds);
  const counts = () => ({ total:0, first:0, unknownFirst:0, followed:0, timePending:0,
    attemptOnly:0, noEvidence:0, restricted:0, closed:0, outOfPool:0, actionable:0, ...evaluator.disposition });
  const companyCohort = counts(), handlingAttribution = counts();
  const bySales = new Map([...allowedPersonIds].map(id => [id, counts()]));
  for (const row of rows) {
    const judgment = evaluator.evaluate(row);
    if (!team) evaluator.add(companyCohort, judgment);
    const owner = row.lead.owner?.id;
    if (!judgment.unassigned && handles(owner)) {
      if (team) evaluator.add(handlingAttribution, judgment);
      evaluator.add(bySales.get(owner), judgment);
    }
  }
  const result = counts => ({ status:'ok', actionableCount:counts.actionable,
    waivedCount:missingDisposition ? null : counts.waived ?? null });
  return { ...result(team ? handlingAttribution : companyCohort),
    bySales:new Map([...bySales].map(([id, counts]) => [id, result(counts)])) };
}

function complianceAndRisk({ db, context, tables }) {
  const owners = [...context.allowedPersonIds];
  const reviewableOwners = owners.filter(id => context.canReviewOwner(id) === true);
  const empty = () => ({ redlineOpen:null, p0RedlineOpen:null, riskyWecomAccounts:null });
  const totals = empty();
  const bySales = new Map(owners.map(id => [id, empty()]));
  let compliance = 'disabled', accountHealth = 'disabled';
  if (reviewableOwners.length && tables.has('redline_alerts')) {
    compliance = reviewableOwners.length === owners.length ? 'ok' : 'partial';
    for (const row of [totals, ...reviewableOwners.map(id => bySales.get(id))]) {
      row.redlineOpen = row.p0RedlineOpen = 0;
    }
    for (const row of db.prepare(`SELECT owner_id,count(*) AS n,sum(level='P0') AS p0
        FROM redline_alerts WHERE tenant_key=? AND status='open'
          AND owner_id IN (SELECT value FROM json_each(?)) GROUP BY owner_id`)
      .iterate(context.tenantKey, JSON.stringify(reviewableOwners))) {
      totals.redlineOpen += row.n;
      totals.p0RedlineOpen += row.p0;
      bySales.get(row.owner_id).redlineOpen = row.n;
      bySales.get(row.owner_id).p0RedlineOpen = row.p0;
    }
  } else if (reviewableOwners.length) compliance = 'unavailable';

  // Like the board, health is enabled by a visible health record, not by
  // table existence or quality:review. Bind by current (corp, user), never
  // by the potentially historical person_id in account_health.
  if (tables.has('account_health')) {
    const rows = db.prepare(`SELECT a.employee_id,sum(h.status IN ('warning','danger')) AS risky
      FROM employee_wecom_accounts a JOIN account_health h ON h.corp_id=a.corp_id AND h.userid=a.user_id
      JOIN people p ON p.id=a.employee_id AND p.feishu_tenant=?
      WHERE a.status='active' AND a.binding_status='verified'
        AND a.employee_id IN (SELECT value FROM json_each(?)) GROUP BY a.employee_id`)
      .iterate(context.tenantKey, JSON.stringify(owners));
    for (const row of rows) {
      accountHealth = 'ok';
      bySales.get(row.employee_id).riskyWecomAccounts = row.risky;
      totals.riskyWecomAccounts = (totals.riskyWecomAccounts ?? 0) + row.risky;
    }
  }
  return { ...totals, bySales, compliance, accountHealth };
}

export function execute({ db, context, args, deps }) {
  const include = key => !args.categories || args.categories.includes(key);
  const raw = {};
  if (include('ownershipAndIntake')) {
    const ownership = readOwnershipCounts({ context, args, deps });
    if (ownership !== undefined) raw.ownershipAndIntake = ownership;
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  let directory;
  let ownerTenant;
  function companyProof(lead) {
    directory ??= deps.customerAccess.snapshot({
      actor:context.actor, workspaceTenant:() => context.tenantKey,
      ownerTenantFor(id) {
        ownerTenant ??= db.prepare('SELECT feishu_tenant FROM people WHERE id=?');
        return ownerTenant.get(id)?.feishu_tenant;
      },
    });
    return directory.companyProof(lead);
  }
  const input = { db, context, deps, tables, companyProof };
  if (include('materialPending')) raw.materialPending = readMaterialMetadata(input);
  if (include('scheduledPlans')) raw.scheduledPlans = readPlanCounts(input);
  if (include('cohortReview')) raw.cohortReview = cohortReview(input);
  if (include('complianceAndRisk')) raw.complianceAndRisk = complianceAndRisk(input);
  return raw;
}
