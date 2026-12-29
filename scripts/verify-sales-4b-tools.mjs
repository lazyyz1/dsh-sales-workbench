// Offline company aggregates only. No service startup, HTTP sessions, model or publication adapters.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { constants as sqlite } from 'node:sqlite';
import { isDeepStrictEqual as equal, parseArgs } from 'node:util';
import { requireCopy, withReadonlyCopy, checkReadOnly, authorizeRead,
  inspectIntake, resolveRoster, evidenceReaders } from './verify-boss-4a-cohort.mjs';
import { createWorkbench } from '../sales-inbox/store/index.mjs';
import { defaultBusinessProfile } from '../sales-inbox/business-profile.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { dailyInputs, dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { isMasterCustomer } from '../sales-inbox/customer-keys.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { parseSinceMs } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { can, canAccessOwner } from '../sales-inbox/platform/authorization.mjs';
import { boardWindow, salesBoardProjection } from '../sales-inbox/platform/boss-board.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { collectSalesCohort, lastCompletedDate } from '../sales-inbox/platform/sales-cohort.mjs';
import { READ_TOOLS } from '../sales-inbox/modules/read-tools/registry.mjs';
import { switchHash, toolEnabled } from '../sales-inbox/modules/read-tools/policy.mjs';
import { validateArgs, validateScopeArgs } from '../sales-inbox/modules/read-tools/schema.mjs';
import { envelope } from '../sales-inbox/modules/read-tools/coverage.mjs';
import { execute as summary } from '../sales-inbox/modules/read-tools/tools/summary.mjs';
import { execute as cohort } from '../sales-inbox/modules/read-tools/tools/cohort.mjs';
import { execute as focus } from '../sales-inbox/modules/read-tools/tools/focus-customers.mjs';
import { execute as work } from '../sales-inbox/modules/read-tools/tools/work-items.mjs';
import { project as projectSummary } from '../sales-inbox/modules/read-tools/projections/summary.mjs';
import { project as projectCohort } from '../sales-inbox/modules/read-tools/projections/cohort.mjs';
import { project as projectFocus } from '../sales-inbox/modules/read-tools/projections/focus-customers.mjs';
import { project as projectWork } from '../sales-inbox/modules/read-tools/projections/work-items.mjs';

const observationMode = 'offline_readonly_copy';
const iso = ms => new Date(ms).toISOString();
const count = n => Number.isSafeInteger(n) && n >= 0;
const pick = (row, fields) => Object.fromEntries(fields.map(k => [k, row[k]]));
const exact = (row, keys) => !!row && equal(Object.keys(row).sort(), [...keys].sort());
const counters = (row, keys, fixed = {}) => exact(row, [...keys,...Object.keys(fixed)]) &&
  keys.every(k => row[k] === null || count(row[k])) && equal(pick(row, Object.keys(fixed)), fixed);

function switches(personId, mode) {
  if (!['off','shadow','apply'].includes(mode)) throw new Error('CONTEXT');
  return {
    DSH_SALES_COHORT:'1', DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOLS_EMPLOYEES:personId,
    DSH_SALES_READ_TOOL_SUMMARY:'1', DSH_SALES_READ_TOOL_COHORT:'1',
    DSH_SALES_READ_TOOL_FOCUS:'1', DSH_SALES_READ_TOOL_WORK_ITEMS:'1',
    DSH_SALES_DISPOSITION:mode === 'off' ? '0' : '1',
    DSH_SALES_DISPOSITION_SHADOW:mode === 'shadow' ? '1' : '0',
    DSH_SALES_DISPOSITION_APPLY:mode === 'apply' ? '1' : '0',
  };
}

function observation(db, at) {
  if (at !== undefined) return { at:typeof at === 'number' ? at : parseSinceMs(at), timeSource:'explicit' };
  const hasState = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='intake_consumer_state'").get();
  const updated = hasState && db.prepare("SELECT updated_at FROM intake_consumer_state WHERE source_key='default'").get();
  // Reproduce the last recorded observation. Never synthesize a fresh checkpoint at the requested time.
  return updated ? { at:parseSinceMs(updated.updated_at), timeSource:'updated_at' }
    : { at:Date.now(), timeSource:'clock' };
}

// customerCompany left-joins optional display names. On older copies supply an
// empty relation only for these reads, keeping the real company proof and ACLs.
function customerStorage(storage, tables) {
  if (tables.has('wecom_account_profiles')) return storage;
  const names = 'WITH wecom_account_profiles(corp_id,user_id,display_name) AS (SELECT NULL,NULL,NULL WHERE 0) ';
  return { read:fn => storage.read(db => fn({
    prepare:sql => db.prepare(sql.includes('LEFT JOIN wecom_account_profiles') ? names + sql : sql),
  })) };
}

function prepare(db, storage, input, at, tables) {
  const { tenantKey, configuredCorps = [], profile = defaultBusinessProfile(), dispositionMode = 'apply' } = input;
  if (!Number.isFinite(at) || profile.timezone !== 'Asia/Shanghai' || profile.daily?.cutoff !== '22:00' ||
      !Array.isArray(configuredCorps) || !configuredCorps.every(id => typeof id === 'string' && id.trim()))
    throw new Error('CONTEXT');
  const now = () => at;
  const { actor, accounts, explicitBoss, people } = resolveRoster(storage, input, now);
  const personId = actor.realActorId;
  const roster = people.filter(p => !p.placeholder && !p.roster_dismissed && !p.id.startsWith('unclaimed-'));
  const allowedPersonIds = new Set(roster.map(p => p.id).sort());
  if (!allowedPersonIds.has(personId)) throw new Error('CONTEXT');
  const sourceEnv = switches(personId, dispositionMode);
  const date = lastCompletedDate(at, profile);
  const window = dailyWindow(date, profile);
  const { checkpoint, coverage } = inspectIntake(db, tenantKey, at, window, input.checkpoint);
  const scopeVersion = createHash('sha256').update(JSON.stringify([observationMode, tenantKey, personId,
    date, switchHash(sourceEnv), [...allowedPersonIds]])).digest('hex');
  const context = { actor, personId, tenantKey, profile, allowedPersonIds, fullDirectory:true, companyRollup:true,
    asOf:iso(at), businessDate:date, observationMode, scopeLevel:'ALL', scopeVersion,
    canReviewOwner:id => allowedPersonIds.has(id) && canAccessOwner(actor, id, 'quality:review') };
  const customerAccess = createCustomerAccess({ storage:customerStorage(storage, tables),
    configuredCorps:() => configuredCorps, explicitBoss, now });
  const { messages, ratingFor } = evidenceReaders(db, storage, tenantKey, at, profile);
  // actionBucket needs only the first dated outbound chat, excluding calls.
  function customerFactsCompact(lead) {
    const rows = messages(lead).filter(row => row.kind !== 'call');
    return { count:rows.length, firstOutgoingAt:rows.find(r => r.direction === 'outgoing' && !r.timeEstimated)?.at };
  }
  const daily = createSalesDaily({
    storage, now, readProfile:() => profile, tenantForDaily:() => tenantKey, peopleFor:() => roster,
    loadLeads:() => storage.listCustomers().map(r => r.body), includeLead:isMasterCustomer,
    deals:createCustomerDeals({ storage, now }), readInputs:(start,end) => dailyInputs(db, tenantKey, start, end),
  });
  const options = { actor, accounts, explicitBoss, storage, sourceEnv, tenantKey, at, profile, date,
    configuredCorps, customerAccess, ratingFor, checkpoint };
  const deps = { storage, sourceEnv, accounts, customerAccess, ratingFor, customerFactsCompact, daily,
    configuredCorps:() => configuredCorps, cohortOptions:() => options };
  return { db, context, deps, options, coverage, dispositionMode, tables };
}

function invoke(input, id, execute, project, body = {}) {
  const { context, deps } = input;
  const metadata = READ_TOOLS.find(tool => tool.id === id);
  if (!metadata?.readOnly || !toolEnabled(deps.sourceEnv, context.personId, id, context.scopeLevel))
    throw new Error('CONTEXT');
  const args = validateArgs(id, body);
  validateScopeArgs(id, args, context);
  const raw = execute({ ...input, args });
  return envelope(metadata, context, project(raw, context, args));
}

function todayBoard({ context, deps, options }) {
  const { at, profile, tenantKey, configuredCorps, actor } = options;
  const { allowedPersonIds, canReviewOwner } = context;
  const { storage, accounts, customerFactsCompact, daily } = deps;
  const { dates } = boardWindow(at, 'today', profile.timezone);
  const scoped = id => allowedPersonIds.has(id);
  const reviewAllowed = can(actor, 'quality:review');
  const v2Signals = collectSalesBoardV2Signals({ storage, accounts, tenantKey, configuredCorps, at, dates, profile,
    fullDirectory:true, companyRollup:true, allowedPersonIds, scoped, canReviewOwner, reviewAllowed, customerFactsCompact });
  return salesBoardProjection({ daily, v2Signals, allowedPersonIds, profile, reviewAllowed, at, dates, scoped,
    quality:() => [], customerDetails:false, radar:null });
}

const cohortFields = ['total','first','unknownFirst','followed','timePending','attemptOnly','noEvidence',
  'restricted','closed','outOfPool','actionable','transferred','unassigned'];
const acquisitionFields = ['actual','daily','first','unknownFirst','held','unclaimedHeld','takeoverHeld','conflictHeld','pending'];
const stages = ['new','contacting','proposal','appointed','won'];
const signals = ['screenshotSuggested7d','uploadedMaterialCount','overduePipelineCount','nonManualGradeCount',
  'reviewDueOrDowngradedCount','textOnlyLimitCount'];
const materials = ['pendingScreenshots','highRiskScreenshots','recognizingScreenshots','multiSpeakerAudioReviews',
  'mdPrimarySpeakerReviews','pendingCallSlots','gradeBlockingLongAudioReviews'];
const sources = {
  summary:['acquisitions','communications','calls','deals'],
  cohort:['intake','disposition'],
  focusCustomers:['pipeline','screenshots','materials'],
  workItems:['materials','callSlots','gradeBlockingLongAudio','plans','cohort','ownership','compliance','accountHealth'],
};

const customerPoolFields = ['total','activePool','historicalHold','unclaimedOrFormer',
  'uploadedTotal','unuploadedTotal','uploadedActivePool','unuploadedActivePool','waived','explicitOverduePlans'];
function safeSummary(s, { at, profile }) {
  const { from, to } = boardWindow(at, 'today', profile.timezone);
  const { start, end } = dailyWindow(from, profile);
  const rate = s.flow?.singleDeleteRate;
  const stock = s.currentStock;
  const pool = s.customerPool;
  const poolKeys = pool !== undefined ? ['customerPool'] : [];
  return exact(s, ['period','flow','currentStock',...poolKeys,'rollingWindows','acquisitions','breakdown']) &&
    equal(s.period, { range:'today', from, to, datesCount:1, businessWindows:[{ date:from, start, end }] }) &&
    equal(s.breakdown, []) && (s.flow === null || ((rate === null || Number.isFinite(rate)) &&
      counters(s.flow, ['newCustomers','effectiveComm','phoneCalls','dealsConfirmed','paymentCount','deletedByCustomer'],
        { singleDeleteRate:rate }))) &&
    (stock === null || (counters(stock, ['held','saPipeline','saOverdue'],
      { stageDistribution:stock.stageDistribution, closed:stock.closed }) &&
      counters(stock.stageDistribution, [...stages,'sleeping','lost']) && counters(stock.closed, ['sleeping','lost']))) &&
    (pool === undefined || pool === null || ((pool.uploadRate === null || Number.isFinite(pool.uploadRate)) &&
      counters(pool, customerPoolFields, { uploadRate:pool.uploadRate }))) &&
    (s.rollingWindows === null || counters(s.rollingWindows, ['uploadWeekDone','screenshotSuggested7d'])) &&
    (s.acquisitions === null || counters(s.acquisitions, acquisitionFields));
}

function safeCohort({ data, status }, { date, profile }, mode) {
  const batch = dailyWindow(date, profile);
  const fields = [...cohortFields, ...(mode === 'off' ? [] : ['waived']), ...(mode === 'shadow' ? ['shadowActionable'] : [])];
  return exact(data, ['companyCohort']) && counters(data.companyCohort, fields, {
    date, window:{ start:iso(batch.start), end:iso(batch.end) }, status, observationMode,
    recomputedFromCurrentEvidence:true, dispositionMode:mode,
    actionableRuleVersion:mode === 'apply' ? 'disposition-v1' : 'legacy-v1',
  });
}

function safeFocus(f) {
  return exact(f, ['totalPipeline','byGrade','byStage','signals','bySales']) && equal(f.bySales, []) &&
    (f.totalPipeline === null || count(f.totalPipeline)) && (f.byGrade === null || counters(f.byGrade,['S','A'])) &&
    (f.byStage === null || counters(f.byStage, stages.slice(0,4))) && counters(f.signals, signals);
}

function safeWork({ data:w, coverage }, businessDate) {
  return exact(w, ['materialPending','scheduledPlans','cohortReview','ownershipAndIntake','complianceAndRisk']) &&
    counters(w.materialPending, materials) && (w.scheduledPlans === null || counters(w.scheduledPlans,['overduePlans','dueTodayPlans'])) &&
    (w.ownershipAndIntake === null || counters(w.ownershipAndIntake,['takeoverHeld','unclaimedHeld','conflictHeld','pendingAcquisitions'])) &&
    counters(w.complianceAndRisk,['redlineOpen','p0RedlineOpen','riskyWecomAccounts']) &&
    counters(w.cohortReview,['actionableCount','waivedCount'], { businessDate, status:coverage.cohort });
}

// Validate independently of the projectors before any envelope can reach stdout.
function safeEnvelopes(tools, { context, options, dispositionMode }) {
  for (const [key, result] of Object.entries(tools)) {
    const meta = READ_TOOLS.find(t => t.id === 'sales.' + key + '.v1');
    const caveats = ['未上传材料不代表销售未联系，仅反映系统已入档证据。'];
    if (key === 'focusCustomers') caveats.push('截图提示按最近一次确认时间计算，已入档材料按截图、录音、已核转录或粘贴聊天去重计户。');
    if (!exact(result.coverage, sources[key]) || !['ok','partial','unavailable'].includes(result.status) ||
        !Object.values(result.coverage).every(v => ['ok','partial','unavailable','disabled'].includes(v)) ||
        !equal(result, { schemaVersion:1, tool:meta.id, metricVersion:meta.metricVersion, asOf:context.asOf,
          timezone:'Asia/Shanghai', status:result.status, scope:{ level:'ALL', scopeVersion:context.scopeVersion },
          semantics:{ businessCutoff:'22:00', modelCalls:0, noRawContent:true, caveats },
          coverage:result.coverage, data:result.data })) return false;
  }
  return safeSummary(tools.summary.data, options) && safeCohort(tools.cohort, options, dispositionMode) &&
    safeFocus(tools.focusCustomers.data) && safeWork(tools.workItems, options.date);
}

function summaryParity({ data, coverage, status }, board, tables) {
  const { v2Summary:s, v2Funnel:f, acquisitions:a } = board;
  if (!f) return status === 'unavailable' && [data.flow,data.currentStock,data.rollingWindows,data.acquisitions].every(v => v === null);
  const intake = v => coverage.acquisitions === 'ok' ? v : null;
  const metric = name => board.metrics.find(row => row.metricId === 'sales.funnel.' + name)?.value;
  const closed = pick(f.closed, ['sleeping','lost']);
  const stageDistribution = Object.fromEntries(stages.map(k => [k, f.stages.find(row => row.key === k)?.count]));
  const shots = tables.has('confirmed_screenshot_batches');
  const queues = tables.has('unclaimed_wecom_accounts') && tables.has('wecom_account_profiles');
  const deals = key => tables.has('documents') && board.coverage.sources[key]?.missing === false &&
    (!board.coverage.sources[key].start || board.coverage.sources[key].start <= data.period.from);
  return equal(data.flow, {
    newCustomers:intake(s.newCustomers), deletedByCustomer:intake(s.deletedByCustomer), singleDeleteRate:intake(s.singleDeleteRate),
    effectiveComm:coverage.communications === 'ok' ? f.flow.find(row => row.key === 'effectiveComm')?.count : null,
    phoneCalls:coverage.calls === 'ok' ? board.members.reduce((sum,row) => sum + row.businessActivity.phoneCalls, 0) : null,
    dealsConfirmed:deals('sale') ? metric('sales') : null, paymentCount:deals('payment') ? metric('payments') : null,
  }) && equal(data.currentStock, { held:a.held, stageDistribution:{ ...stageDistribution, ...closed },
    closed, saPipeline:s.saPipeline, saOverdue:s.saOverdue }) &&
    equal(data.rollingWindows, { uploadWeekDone:shots ? s.uploadWeekDone : null, screenshotSuggested7d:shots ? s.uploadSuggested : null }) &&
    equal(data.acquisitions, { actual:intake(a.actual), daily:intake(a.daily), first:intake(a.first),
      unknownFirst:intake(a.unknownFirst), pending:intake(a.pending), held:a.held,
      unclaimedHeld:queues ? a.unclaimedHeld : null, conflictHeld:queues ? a.conflictHeld : null,
      takeoverHeld:tables.has('documents') ? a.takeoverHeld : null });
}

function cohortParity({ data:{ companyCohort:c }, coverage }, original, mode, tables) {
  const missing = mode !== 'off' && !tables.has('sales_customer_dispositions');
  const expected = pick(original, cohortFields);
  if (missing && mode === 'apply') expected.actionable = null;
  return coverage.intake === original.status && coverage.disposition === (mode === 'off' ? 'disabled' : missing ? 'unavailable' : 'ok') &&
    c.status === (missing && original.status === 'ok' ? 'partial' : original.status) &&
    c.date === original.date && equal(c.window, original.window) && equal(pick(c, cohortFields), expected) &&
    (mode === 'off' || c.waived === (missing ? null : original.waived ?? null)) &&
    (mode !== 'shadow' || c.shadowActionable === (missing ? null : original.shadowActionable ?? null)) &&
    (c.total === null || (c.total === c.followed + c.timePending + c.attemptOnly + c.noEvidence &&
      c.first + c.unknownFirst <= c.total && (c.actionable === null || c.actionable <= c.attemptOnly + c.noEvidence) &&
      (c.waived == null || c.waived <= c.total) && (c.shadowActionable == null || c.shadowActionable <= c.actionable)));
}

function focusParity({ data:f }, board) {
  const n = f.totalPipeline;
  return n === board.v2Summary?.saPipeline && f.signals.overduePipelineCount === board.v2Summary?.saOverdue &&
    f.byGrade.S + f.byGrade.A === n && (!f.byStage || Object.values(f.byStage).reduce((a,b) => a+b, 0) === n) &&
    Object.values(f.signals).every(value => value === null || value <= n);
}

function workItemsInvariants({ data:w, coverage }, board, c, isolated) {
  const { materialPending:m, cohortReview:r, complianceAndRisk:risk } = w;
  const a = board.acquisitions;
  return equal(m, isolated.data.materialPending) && coverage.materials === isolated.coverage.materials &&
    m.pendingCallSlots === null && m.gradeBlockingLongAudioReviews === null &&
    coverage.callSlots === 'unavailable' && coverage.gradeBlockingLongAudio === 'unavailable' &&
    (m.highRiskScreenshots === null || m.highRiskScreenshots <= m.pendingScreenshots) &&
    (risk.p0RedlineOpen === null || risk.p0RedlineOpen <= risk.redlineOpen) &&
    (coverage.compliance !== 'ok' || risk.redlineOpen === board.v2Summary.redlineOpen) &&
    (coverage.accountHealth !== 'ok' || risk.riskyWecomAccounts === board.v2Summary.riskyAccounts) &&
    (a ? equal(w.ownershipAndIntake, { ...pick(a, ['takeoverHeld','unclaimedHeld','conflictHeld']),
      pendingAcquisitions:a.pending }) : w.ownershipAndIntake === null) &&
    (r.status === 'ok' ? r.actionableCount === c.actionable && r.waivedCount === (c.waived ?? null)
      : r.actionableCount === null && r.waivedCount === null && c.status !== 'ok');
}

const unavailableHealth = { expectedAccounts:null, coveredAccounts:null, missingAccounts:null,
  accountHealthCoverage:'unavailable', oldestHealthUpdatedAt:null, newestHealthUpdatedAt:null };

// This is coverage of the copy's current health rows compatible with the
// observation time. It cannot reconstruct a previous status from a newer row.
function inspectAccountHealth(db, tables, { tenantKey, allowedPersonIds }, at) {
  if (!(allowedPersonIds instanceof Set) || !allowedPersonIds.size ||
      ![...allowedPersonIds].every(id => typeof id === 'string' && id.trim())) return unavailableHealth;
  const hasHealth = tables.has('account_health');
  const expected = `WITH expected AS (
    SELECT DISTINCT a.corp_id,a.user_id FROM employee_wecom_accounts a
    JOIN people p ON p.id=a.employee_id AND p.feishu_tenant=?
    WHERE p.status='active' AND COALESCE(p.roster_dismissed,0)=0 AND p.company_departure_source IS NULL
      AND a.status='active' AND a.binding_status='verified'
      AND a.employee_id IN (SELECT value FROM json_each(?)))`;
  const params = [tenantKey, JSON.stringify([...allowedPersonIds])];
  let expectedAccounts = 0, coveredAccounts = 0, oldest = Infinity, newest = -Infinity;
  if (!hasHealth) {
    expectedAccounts = db.prepare(expected + ' SELECT count(*) AS n FROM expected').get(...params).n;
  } else {
    const rows = db.prepare(`${expected} SELECT h.status,h.updated_at FROM expected e
      LEFT JOIN account_health h ON h.corp_id=e.corp_id AND h.userid=e.user_id`).iterate(...params);
    for (const h of rows) {
      expectedAccounts++;
      if (!['healthy','warning','danger'].includes(h.status) ||
          typeof h.updated_at !== 'string' || !h.updated_at.trim()) continue;
      const updated = Date.parse(h.updated_at);
      if (!Number.isFinite(updated) || updated > at) continue;
      coveredAccounts++;
      oldest = Math.min(oldest, updated);
      newest = Math.max(newest, updated);
    }
  }
  const missingAccounts = expectedAccounts - coveredAccounts;
  const accountHealthCoverage = !expectedAccounts ? 'not_applicable' : (!hasHealth || !coveredAccounts) ? 'unavailable'
    : missingAccounts ? 'partial' : 'complete';
  return { expectedAccounts, coveredAccounts, missingAccounts, accountHealthCoverage,
    oldestHealthUpdatedAt:coveredAccounts ? iso(oldest) : null, newestHealthUpdatedAt:coveredAccounts ? iso(newest) : null };
}

function summaryComplete({ status, coverage, data }, board, tables) {
  if (status === 'ok') return true;
  // A16: keep the actual partial projection. Only optional profile names may
  // be absent. Independently check all other acquisition prerequisites.
  const lead = board.coverage.sources.lead;
  return status === 'partial' && !tables.has('wecom_account_profiles') && tables.has('unclaimed_wecom_accounts') &&
    tables.has('intake_event_facts') && coverage.acquisitions === 'partial' &&
    (!lead || lead.missing === false && (!lead.start || lead.start <= data.period.from)) &&
    ['communications','calls','deals'].every(key => coverage[key] === 'ok');
}

function reconcile(input, guard, timeSource) {
  const { db, context, options, coverage, dispositionMode, tables } = input;
  const health = inspectAccountHealth(db, tables, context, options.at);
  const original = collectSalesCohort(options);
  const board = todayBoard(input);
  const tools = {
    summary:invoke(input, 'sales.summary.v1', summary, projectSummary),
    cohort:invoke(input, 'sales.cohort.v1', cohort, projectCohort),
    focusCustomers:invoke(input, 'sales.focusCustomers.v1', focus, projectFocus),
    workItems:invoke(input, 'sales.workItems.v1', work, projectWork),
  };
  // Evidence is required by the original board. Re-run just the metadata path
  // with a stricter column policy and compare it with the all-category result.
  guard.metadataOnly = true;
  let isolated;
  try {
    isolated = invoke(input, 'sales.workItems.v1', work, projectWork, { categories:['materialPending'] });
  } finally { guard.metadataOnly = false; }
  checkReadOnly(db);
  const totalChanges = db.prepare('SELECT total_changes() AS n').get().n;
  const invariants = {
    summaryParity:summaryParity(tools.summary, board, tables),
    cohortParity:cohortParity(tools.cohort, original, dispositionMode, tables),
    focusParity:focusParity(tools.focusCustomers, board),
    workItemsInvariants:workItemsInvariants(tools.workItems, board, tools.cohort.data.companyCohort, isolated),
    zeroWrites:totalChanges === 0 && guard.deniedOperations === 0,
    zeroModelCalls:READ_TOOLS.every(t => t.modelCalls === 0) &&
      Object.values(tools).every(t => t.semantics.modelCalls === 0),
    privacySafe:guard.forbiddenReads === 0 && guard.metadataContentReads === 0 && safeEnvelopes(tools, input),
  };
  // F5 always has two deliberately unavailable counters. Evaluate supported sources individually.
  const complete = coverage.complete && summaryComplete(tools.summary, board, tables) &&
    [tools.cohort,tools.focusCustomers].every(t => t.status === 'ok') &&
    ['materials','plans','cohort','ownership','compliance'].every(k => tools.workItems.coverage[k] === 'ok');
  const invariantsPassed = Object.values(invariants).every(v => v === true);
  const healthComplete = ['complete','not_applicable'].includes(health.accountHealthCoverage);
  const verdict = !invariantsPassed ? 'fail' : (complete && healthComplete ? 'pass' : 'degraded');
  return { verdict, observationMode, asOf:context.asOf, timeSource, businessDate:context.businessDate, dispositionMode,
    ...health,
    readOnly:true, totalChanges, forbiddenReads:guard.forbiddenReads, metadataContentReads:guard.metadataContentReads,
    coverage:pick(coverage, ['covered','paused','continuous','fresh','complete']), invariants,
    tools:invariants.privacySafe ? tools : null };
}

// The caller owns this dedicated read-only connection and closes it after use.
// Leave the restrictive authorizer installed until close.
export async function verifySales4bSnapshot({ db, ...input }) {
  requireCopy(db.location());
  if (!db.isTransaction) throw new Error('READ_ONLY');
  const guard = { metadataOnly:false, forbiddenReads:0, metadataContentReads:0, deniedOperations:0 };
  db.setAuthorizer((action, table, column) => {
    if (guard.metadataOnly && action === sqlite.SQLITE_READ &&
        table?.toLowerCase() === 'evidence_messages' && column?.toLowerCase() === 'content') {
      guard.metadataContentReads++;
      return sqlite.SQLITE_DENY;
    }
    // Share the offline 4A restrictions, including private reviews and playbooks.
    const decision = authorizeRead(action, table, column);
    if (decision === sqlite.SQLITE_DENY) {
      if (action === sqlite.SQLITE_READ) guard.forbiddenReads++;
      else guard.deniedOperations++;
    }
    return decision;
  });
  checkReadOnly(db);
  const { at, timeSource } = observation(db, input.at ?? input.asOf);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  // Both tables are required by resolveRoster itself. Never proceed without a verified scope.
  if (!tables.has('employee_wecom_accounts') || !tables.has('people'))
    return { verdict:'fail', issue:'CONTEXT', ...unavailableHealth, tools:null };
  const storage = createWorkbench(dirname(db.location()), null, { sqlite:true, previewOnly:true, log:() => {} });
  return storage.runOn(db, () => reconcile(prepare(db, storage, input, at, tables), guard, timeSource));
}

export async function verifySales4bCopy({ dbPath, allowReadonlyCopy = false, ...input }) {
  return withReadonlyCopy(dbPath, allowReadonlyCopy, db => verifySales4bSnapshot({ ...input, db }));
}

function readConfig(values) {
  const file = values.config ?? values['office-json'];
  if (values.config !== undefined ? values.tenant !== undefined || values['office-json'] !== undefined
    : !values.tenant || !file) throw new Error('CONTEXT');
  requireCopy(file);
  const path = realpathSync(file);
  requireCopy(path);
  const config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const office = values.config ? config.office : config.office ?? config;
  const tenants = [values.tenant, config.company?.tenantKey, config.tenantKey, office?.salesGovernance?.tenantKey]
    .filter(t => t !== undefined);
  if (new Set(tenants).size !== 1) throw new Error('CONTEXT');
  const owned = config.worker?.intakeMaster?.ownedCorpIds ?? config.intakeMaster?.ownedCorpIds ?? config.configuredCorps ?? [];
  if (!Array.isArray(owned)) throw new Error('CONTEXT');
  const primary = config.worker?.corpId ?? config.wecom?.corpId ?? config.wecomLogin?.corpId ?? config.corpId;
  const configuredCorps = [...new Set(primary ? [primary,...owned] : owned)];
  return { office, tenantKey:tenants[0], configuredCorps };
}

export async function main(args = process.argv.slice(2)) {
  try {
    const string = { type:'string' };
    const { values } = parseArgs({ args, options:{
      db:string, config:string, tenant:string, 'office-json':string, 'boss-id':string, at:string,
      'disposition-mode':string, 'allow-readonly-copy':{ type:'boolean' }, json:{ type:'boolean' },
    } });
    requireCopy(values.db);
    const report = await verifySales4bCopy({ dbPath:values.db, ...readConfig(values), bossId:values['boss-id'],
      at:values.at, dispositionMode:values['disposition-mode'], allowReadonlyCopy:values['allow-readonly-copy'] });
    if (values.json) console.log(JSON.stringify(report));
    else {
      console.log('4B', report.verdict, report.issue ?? report.businessDate, report.asOf ?? '', report.dispositionMode ?? '');
      console.log('fileUnchanged', report.fileUnchanged, 'fileHashUnchanged', report.fileHashUnchanged);
      console.log(pick(report, Object.keys(unavailableHealth)));
      for (const [key, ok] of Object.entries(report.invariants ?? {})) console.log(key, ok);
      for (const [key, tool] of Object.entries(report.tools ?? {})) console.log(key, tool.status, tool.coverage);
    }
    return report.verdict === 'pass' ? 0 : report.verdict === 'degraded' ? 2 : 1;
  } catch (error) {
    const issue = ['COPY_REQUIRED','COPY_CHANGED','CONTEXT','READ_ONLY'].includes(error.message)
      ? error.message : 'VERIFY_ERROR';
    if (args.includes('--json')) console.log(JSON.stringify({ verdict:'fail', issue, ...(issue === 'CONTEXT' && unavailableHealth) }));
    else console.error(issue, '请使用独立副本 --db snapshot.sqlite (--config core.json 或 --tenant 租户 --office-json office.json)');
    return 1;
  }
}
if (import.meta.main) process.exitCode = await main();
