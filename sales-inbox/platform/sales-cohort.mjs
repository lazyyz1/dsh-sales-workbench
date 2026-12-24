import { can } from './authorization.mjs';
import { collectSalesBoardV2Signals } from './boss-board-v2-signals.mjs';
import { dailyWindow, effectiveCommunications, windowRecordings } from '../daily-metrics.mjs';
import { dateInTimezone, instantForDate, validBusinessDate } from '../business-clock.mjs';
import { RequestError } from '../core/request-error.mjs';
import { followupPool } from '../followup-pool.mjs';
import { isContactRestricted, purchasePlanApplies } from '../purchase-grading.mjs';
import { planInputs } from '../modules/mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../modules/mobile-api/followup-plan-logic.mjs';

const fields = ['total','first','unknownFirst','followed','attemptOnly','noEvidence','timePending',
  'transferred','restricted','closed','outOfPool','unassigned','actionable'];
const counts = value => Object.fromEntries(fields.map(key => [key, value]));
const iso = ms => new Date(ms).toISOString();

function authorize({ actor, accounts, tenantKey, explicitBoss }) {
  const person = actor?.realActorId && accounts.directory.get(actor.realActorId);
  if (!tenantKey || actor?.tenantId !== tenantKey || actor.boardSummaryOnly || !actor.roles?.includes('boss') ||
      person?.status !== 'active' || person.feishu_tenant !== tenantKey || !explicitBoss?.(person.id) ||
      !accounts.boardRolesFor(person).includes('boss') || !accounts.officeRolesFor(person).sales ||
      !can(actor,'customers:read') || typeof actor.assertCurrent !== 'function' ||
      !['boss:board','sales:board:read'].every(p => can(actor,p) && actor.scopeOf?.(p) === 'ALL')) {
    throw new RequestError(403, '需要本公司老板看板及有效销售资格', {code:'FORBIDDEN_SCOPE'});
  }
  actor.assertCurrent();
}

// The daily report uses the upload day. Here we also need the time of the
// actual message, which can predate a re-add or be an estimate. No raw text
// is selected or included in the response.
function screenshotTimes(db, tables, tenant, leads, start, now) {
  if (!leads.length || !tables.has('confirmed_screenshot_batches') || !tables.has('evidence_messages')) return new Map();
  const columns = table => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(r => r.name));
  const time = columns('evidence_messages').has('time_estimated') ? 'e.time_estimated' : 'NULL';
  const active = columns('confirmed_screenshot_batches').has('revoked_at') ? 'AND b.revoked_at IS NULL' : '';
  const keys = leads.map(lead => [lead.wecom.corpId,lead.id]);
  return Map.groupBy(db.prepare(`SELECT e.customer_id customer, e.occurred_at occurred, ${time} estimated
    FROM confirmed_screenshot_batches b JOIN json_each(b.evidence_ids_json) ref
    JOIN evidence_messages e ON e.id=ref.value AND e.batch_id=b.batch_id
      AND e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id
    WHERE b.tenant_id=? AND (b.corp_id,b.customer_id) IN (SELECT value->>0,value->>1 FROM json_each(?))
      AND b.committed_at<=? ${active}
      AND e.revoked_at IS NULL AND e.source='screenshot_vlm' AND e.direction IN ('incoming','outgoing')
      AND trim(e.content) NOT IN ('','未接通','对方未接听','对方已取消','已取消','未接听','无应答')
      AND round(unixepoch(e.observed_at,'subsec')*1000) BETWEEN ? AND ?`)
    .iterate(tenant, JSON.stringify(keys), now, start, now), row => row.customer);
}

function evidenceState(lead, entered, at, calls, shots) {
  let uncertain = false, attempted = false;
  const recent = value => {
    const ms = Date.parse(value);
    return ms >= entered && ms <= at;
  };
  // A late upload may earn daily activity credit, but never proves a new conversation.
  for (const shot of shots ?? []) {
    if (shot.estimated === 0 && recent(shot.occurred)) return 'followed';
    uncertain = true;
  }
  for (const call of calls(lead) ?? []) {
    if (!recent(call.uploadedAt)) continue;
    if (recent(call.occurredAt)) return 'followed';
    uncertain = true;
  }
  for (const event of lead.events ?? []) {
    if (event.revokedAt || !recent(event.recordedAt || event.at)) continue;
    const attempt = event.type === 'attempt' || event.quickTags?.includes('未接通');
    if (!attempt && !effectiveCommunications({ ...lead, events:[event] }, null, recent).length) continue;
    if (event.timeEstimated || !recent(event.occurredAt || event.at)) uncertain = true;
    else if (attempt) attempted = true;
    else return 'followed';
  }
  return uncertain ? 'timePending' : attempted ? 'attemptOnly' : 'noEvidence';
}

function readCohort(db, options, window) {
  const {storage, actor, tenantKey, date, at, profile, accounts, configuredCorps, customerAccess, ratingFor} = options;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  const meta = {schemaVersion:1, date, asOf:iso(at), window:{start:iso(window.start), end:iso(window.end)}};
  const unavailable = () => ({...meta,status:'unavailable',...counts(null)});
  const directory = customerAccess.snapshot({
    actor, session:{sessionKind:'boss_feishu'}, workspaceTenant:() => tenantKey,
    ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant,
  });
  const rows = [];
  let partial = false;
  // Reuse the board's same-day winner *after* visibility and historical
  // ownership checks. Never filter the denominator by today's follow-up pool.
  const signals = collectSalesBoardV2Signals({
    storage, tenantKey, at, dates:[date], profile, accounts, configuredCorps,
    scoped:() => true, fullDirectory:true, companyRollup:true, reviewAllowed:false,
    onCohortWinner(lead, result, flags) {
      if (result.winner.ms > at || !directory.access(lead)) { partial = true; return; }
      if (result.winner.legacy) partial = true;
      rows.push({lead, result, flags});
    },
  });
  if (!signals) return unavailable();
  // An empty or missing feed is not independent proof that nothing happened.
  const coverage = tables.has('intake_event_facts') && db.prepare(`SELECT
      min(round(unixepoch(occurred_at,'subsec')*1000)) earliest,
      max(round(unixepoch(occurred_at,'subsec')*1000)) latest
    FROM intake_event_facts WHERE tenant_key=? AND round(unixepoch(occurred_at,'subsec')*1000)<=?`).get(tenantKey,at);
  if (!coverage || coverage.earliest === null || coverage.earliest > window.start ||
      coverage.latest < Math.min(window.end, at) || signals.acquisitions.pending) partial = true;
  if (!rows.length && partial) return unavailable();

  const leads = rows.map(row => row.lead);
  const plans = planInputs(db, tenantKey, leads.filter(lead => lead.crmV2));
  const calls = windowRecordings(db, tenantKey, window.start, at + 1);
  const shots = screenshotTimes(db,tables,tenantKey,leads,window.start,at);
  const inPool = followupPool(storage);
  const nowDay = dateInTimezone(at);
  const totals = counts(0);
  for (const {lead, result, flags} of rows) {
    const {winner} = result;
    const current = lead.owner?.id;
    const unassigned = flags.waiting || flags.queued || flags.conflict || !signals.allowedPersonIds.has(current);
    const transferred = !unassigned && winner.owner && !winner.owner.startsWith('unclaimed-') && winner.owner !== current;
    const state = evidenceState(lead,winner.ms,at,calls,shots.get(lead.id));
    const plan = lead.crmV2 && projectPlans(plans.get(lead.id), at, nowDay);
    const restriction = plan?.restriction;
    const rating = ratingFor?.(lead);
    const restricted = restriction === 'stop' || isContactRestricted(lead, rating) || !purchasePlanApplies(lead, null);
    const closed = restriction === 'closed' || lead.wecom.removed || lead.queueOverride === 'closed' ||
      lead.stage === '已结束' || ['won','lost'].includes(lead.crmV2?.terminalType) || ['won','lost'].includes(lead.crmV2?.stage);
    const excluded = !inPool(lead);
    const later = plan?.items.some(item => item.state === 'hold' ||
      (['open','retry'].includes(item.state) && (item.day > nowDay ||
        (item.day === nowDay && item.start && instantForDate(item.day,item.start) > at))));
    totals.total++;
    totals.first += Number(result.first);
    totals.unknownFirst += Number(result.unknownFirst);
    totals[state]++;
    if (transferred) totals.transferred++;
    if (restricted) totals.restricted++;
    if (closed) totals.closed++;
    if (unassigned) totals.unassigned++;
    if (excluded) totals.outOfPool++;
    if (plan && !unassigned && !closed && !restricted && !excluded && !restriction && !later &&
        purchasePlanApplies(lead, rating) &&
        ['attemptOnly','noEvidence'].includes(state)) totals.actionable++;
  }
  return { ...meta, status:partial ? 'partial' : 'ok', ...totals };
}

export function collectSalesCohort(options) {
  const { storage, date, at, profile } = options;
  authorize(options);
  if (!validBusinessDate(date) || !Number.isFinite(at))
    throw new RequestError(400, '请选择有效业务日', {code:'INVALID_ARGUMENT'});
  const window = dailyWindow(date, profile);
  if (window.start > at) throw new RequestError(400, '不支持未来业务日', {code:'INVALID_ARGUMENT'});
  const result = storage.read(db => storage.runOn(db, () => {
    if (db.isTransaction) return readCohort(db, options, window);
    db.exec('BEGIN');
    try { return readCohort(db, options, window); }
    finally { db.exec('ROLLBACK'); }
  }));
  authorize(options);
  return result;
}
