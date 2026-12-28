import { can } from './authorization.mjs';
import { collectSalesBoardV2Signals } from './boss-board-v2-signals.mjs';
import { dailyWindow, effectiveCommunications, windowRecordings } from '../daily-metrics.mjs';
import { dateInTimezone, instantForDate, shiftBusinessDate, validBusinessDate } from '../business-clock.mjs';
import { RequestError } from '../core/request-error.mjs';
import { followupPool } from '../followup-pool.mjs';
import { isContactRestricted, purchasePlanApplies } from '../purchase-grading.mjs';
import { readSnapshot, missing } from '../modules/mobile-api/shared.mjs';
import { planInputs } from '../modules/mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../modules/mobile-api/followup-plan-logic.mjs';
import { waivedDispositions } from '../modules/disposition/index.mjs';
import { dispositionApplyEnabled, dispositionShadowEnabled } from '../modules/merge/auto-filing-policy.mjs';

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
  return Map.groupBy(db.prepare(`SELECT e.customer_id customer, e.occurred_at occurred, round(unixepoch(e.observed_at,'subsec')*1000) observed, ${time} estimated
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

export function lastCompletedDate(at, profile) {
  const today = dateInTimezone(at, profile.timezone);
  return at >= dailyWindow(today, profile).end ? today : shiftBusinessDate(today,-1);
}

// Observe the existing strict consumer. Never poll, advance or reset a cursor on a read.
export function observeCohortSync(host, now) {
  let latest, generation=0;
  return {
    syncOnce:!host ? undefined : async () => {
      const id=++generation;
      latest=null;
      const state=await host.syncOnce();
      if (id===generation) latest={...state, observed:now()};
      return state;
    },
    checkpoint:() => latest ?? null,
  };
}

export function continuous(db,tables,checkpoint,at) {
  if (tables.has('intake_pauses') && db.prepare('SELECT 1 FROM intake_pauses WHERE resumed_at IS NULL').get()) return false;
  if (!checkpoint || !tables.has('intake_consumer_state') || !tables.has('intake_consumed_events') ||
      !(at-checkpoint.observed >= 0 && at-checkpoint.observed <= 90_000)) return false;
  const current=db.prepare("SELECT * FROM intake_consumer_state WHERE source_key='default'").get();
  if (!current?.instance_epoch || !current.last_prefix_hash || !current.last_event_key ||
      ['instance_epoch','last_seq','last_event_key','last_prefix_hash'].some(k=>current[k]!==checkpoint[k])) return false;
  const receipt=db.prepare('SELECT seq FROM intake_consumed_events WHERE event_key=?').get(current.last_event_key);
  if (receipt?.seq!==current.last_seq) return false;
  const range=db.prepare('SELECT min(seq) first, max(seq) last, count(*) total, count(DISTINCT seq) n FROM intake_consumed_events').get();
  return range.first===1 && range.last===current.last_seq && range.n===range.total && range.n===current.last_seq;
}

// Hold and future bookings suppress only their own target. A second target
// needs a real due plan, never an inferred permission to contact the customer.
function reviewReason(state, plan, rating, at, today) {
  if (!['attemptOnly','noEvidence'].includes(state) || !plan ||
      (plan.restriction && plan.restriction!=='text')) return null;
  const targets=rating?.items ?? [];
  const key=p=>p.purchaseId ?? (targets.length===1 ? targets[0].id : null);
  const held=new Set(), due=[];
  let ambiguous=false;
  for (const item of plan.items) {
    if (item.state==='hold') {
      const code=item.holdCode==='permission' && plan.permission(item).code;
      // A rejected call does not freeze a permitted text plan for the same target.
      if (item.holdCode==='text' || code==='CONTACT_CHANNEL_BLOCKED') continue;
      if (code==='PURCHASE_SELECTION_REQUIRED') ambiguous=true;
      else held.add(key(item));
    }
    if (!['open','retry'].includes(item.state)) continue;
    if (item.day>today || (item.day===today && item.start && instantForDate(item.day,item.start)>at))
      held.add(key(item));
    else due.push(item);
  }
  if (due.some(p=>!held.has(key(p)) && (targets.length<=1 || key(p)) &&
      plan.permission(p).actionType==='outreach')) return state;
  if (held.size) return null;
  if (targets.length>1 && (ambiguous || !rating.active)) {
    return targets.some(t=>!plan.permission({purchaseId:t.id,kind:'message',channel:'wecom_text',day:today}).code)
      ? 'verifyTarget' : null;
  }
  const allowance=rating?.active?.restriction?.allowance;
  const decision=plan.permission({kind:allowance?.channel==='电话'?'call':'message',
    channel:allowance?.channel ?? 'wecom_text', day:today, purchaseId:rating?.active?.id ?? null});
  return decision.code ? null : state;
}

export function cohortCoverage(db, tables, tenantKey, at) {
  return tables.has('intake_event_facts') && db.prepare(`SELECT
      min(round(unixepoch(occurred_at,'subsec')*1000)) earliest,
      max(round(unixepoch(occurred_at,'subsec')*1000)) latest
    FROM intake_event_facts WHERE tenant_key=? AND round(unixepoch(occurred_at,'subsec')*1000)<=?`).get(tenantKey,at);
}

// One bulk load for all selected days. A repeat acquisition still has its own
// screenshot upload window and its own lower bound for actual communication.
export function cohortEvaluator(db, tables, options, rows, start, allowedPersonIds, { evidenceOnly = false } = {}) {
  const { storage, tenantKey, at, profile, ratingFor } = options;
  const leads = [...new Map(rows.map(({lead}) => [lead.id, lead])).values()];
  const apply = dispositionApplyEnabled(options.sourceEnv);
  const shadow = !apply && dispositionShadowEnabled(options.sourceEnv);
  const waived = apply || shadow ? waivedDispositions(db, tenantKey, leads) : null;
  const plans = evidenceOnly ? null : planInputs(db, tenantKey, leads.filter(lead => lead.crmV2));
  const calls = windowRecordings(db, tenantKey, start, at + 1, leads.map(l=>l.id));
  const shots = screenshotTimes(db,tables,tenantKey,leads,start,at);
  const inPool = followupPool(storage);
  const nowDay = dateInTimezone(at,profile.timezone);
  const disposition = waived ? { waived:0, ...(shadow && { shadowActionable:0 }),
    actionableRuleVersion:apply ? 'disposition-v1' : 'legacy-v1' } : {};
  function evaluate({lead, result, flags, editable=true}, windowStart=start) {
    const {winner} = result;
    const current = lead.owner?.id;
    const unassigned = flags.waiting || flags.queued || flags.conflict || !allowedPersonIds.has(current);
    const transferred = !unassigned && winner.owner && !winner.owner.startsWith('unclaimed-') && winner.owner !== current;
    const state = evidenceState(lead,winner.ms,at,calls,shots.get(lead.id)?.filter(shot => shot.observed >= windowStart));
    // Detail search needs the same four states, never plan text or outreach advice.
    if (evidenceOnly) return { state, marked:apply && waived.has(lead.id), unassigned };
    const rating = ratingFor?.(lead);
    const plan = lead.crmV2 && projectPlans({...plans.get(lead.id),rating}, at, nowDay);
    const restriction = plan?.restriction;
    const globalBlock = !purchasePlanApplies({grade:lead.grade,contactRestriction:lead.contactRestriction}, null) &&
      !rating?.active?.restriction?.allowance;
    const restricted = restriction === 'stop' || isContactRestricted(lead, rating) || !purchasePlanApplies(lead,null);
    const closed = restriction === 'closed' || lead.wecom.removed || lead.queueOverride === 'closed' ||
      lead.stage === '已结束' || ['won','lost'].includes(lead.crmV2?.terminalType) || ['won','lost'].includes(lead.crmV2?.stage);
    const excluded = !inPool(lead);
    const marked = waived?.has(lead.id);
    const blocked = !editable || globalBlock || unassigned || lead.wecom.transferReview || closed || excluded;
    const reason = blocked || (apply && marked) ? null : reviewReason(state,plan,rating,at,nowDay);
    return { result, state, marked, transferred, restricted, closed, unassigned, excluded, reason };
  }
  function add(totals, {result, state, marked, restricted, closed, unassigned, excluded, reason}) {
    totals.total++;
    totals.first += Number(result.first);
    totals.unknownFirst += Number(result.unknownFirst);
    totals[state]++;
    if (marked) totals.waived++;
    if (restricted) totals.restricted++;
    if (closed) totals.closed++;
    if (unassigned && 'unassigned' in totals) totals.unassigned++;
    if (excluded) totals.outOfPool++;
    if (!reason) return;
    if (shadow && !marked) totals.shadowActionable++;
    totals.actionable++;
  }
  const dispositionFields = totals => Object.fromEntries(Object.keys(disposition).map(key => [key,totals[key]]));
  return { evaluate, add, disposition, dispositionFields };
}

function personalResult(meta,status,totals,items=[]) {
  const ready=status==='ok';
  return {schemaVersion:1,businessDate:meta.date,asOf:meta.asOf,status,
    total:ready?totals.total:null,followed:ready?totals.followed:null,
    actionable:ready?items.length:null,items:ready?items:[]};
}

function readCohort(db, options, window, identity) {
  const {storage, actor, tenantKey, date, at, profile, accounts, configuredCorps, customerAccess} = options;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  const meta = {schemaVersion:1, date, asOf:iso(at), window:{start:iso(window.start), end:iso(window.end)}};
  const unavailable = () => identity ? personalResult(meta,'unavailable') : {...meta,status:'unavailable',...counts(null)};
  const directory = customerAccess.snapshot(identity ?? {
    actor, session:{sessionKind:'boss_feishu'}, workspaceTenant:() => tenantKey,
    ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant,
  });
  const rows = [];
  let partial = false, winners=0;
  const signals = collectSalesBoardV2Signals({
    storage, tenantKey, at, dates:[date], profile, accounts, configuredCorps,
    scoped:() => true, fullDirectory:true, companyRollup:true, reviewAllowed:false,
    onCohortWinner(lead, result, flags) {
      if (result.winner.ms > at || directory.companyProof(lead).decision!=='keep') { partial = true; return; }
      winners++;
      if (result.winner.legacy) partial = true;
      if (identity && lead.owner?.id!==identity.actor.realActorId) return;
      const access=directory.access(lead);
      if (!access || (identity && access.access.relation!=='owner')) return;
      rows.push({lead, result, flags, editable:!identity || access.canEdit});
    },
  });
  if (!signals) return unavailable();
  const coverage = cohortCoverage(db,tables,tenantKey,at);
  if (!coverage || coverage.earliest === null || coverage.earliest > window.start ||
      coverage.latest < Math.min(window.end, at) || signals.acquisitions.pending ||
      !continuous(db,tables,options.checkpoint,at)) partial = true;
  if ((identity && coverage?.earliest == null) || (!winners && partial)) return unavailable();
  if (identity && partial) return personalResult(meta,'partial');
  if (identity) rows.sort((a,b)=>a.result.winner.ms-b.result.winner.ms ||
    (a.lead.id<b.lead.id?-1:a.lead.id>b.lead.id?1:0));

  const evaluator = cohortEvaluator(db, tables, options, rows, window.start, signals.allowedPersonIds);
  const totals = { ...counts(0), ...evaluator.disposition }, items=[];
  for (const row of rows) {
    const { lead } = row;
    const judgment = evaluator.evaluate(row);
    evaluator.add(totals, judgment);
    const { reason, transferred } = judgment;
    if (transferred) totals.transferred++;
    if (identity && reason) items.push({customerId:lead.id,customerName:lead.name || lead.id,reason});
  }
  if (identity) return { ...personalResult(meta,'ok',totals,items), ...evaluator.dispositionFields(totals) };
  return { ...meta, status:partial ? 'partial' : 'ok', ...totals };
}

function snapshot(options, identity) {
  const { storage, date, at, profile } = options;
  if (!validBusinessDate(date) || !Number.isFinite(at))
    throw new RequestError(400, '请选择有效业务日', {code:'INVALID_ARGUMENT'});
  const window = dailyWindow(date, profile);
  if (window.start > at) throw new RequestError(400, '不支持未来业务日', {code:'INVALID_ARGUMENT'});
  return readSnapshot(storage,()=>storage.read(db=>readCohort(db,options,window,identity)));
}

export function collectSalesCohort(options) {
  authorize(options);
  const result = snapshot(options);
  authorize(options);
  return result;
}

export function cohortReviewEnabled(env, personId) {
  const ids=env.DSH_SALES_COHORT_REVIEW_EMPLOYEES?.split(',').map(s=>s.trim());
  return env.DSH_SALES_COHORT_REVIEW==='1' && Boolean(personId) &&
    (!ids || (ids.includes(personId) && ids.every(id=>/^P-[A-Za-z0-9_-]{1,120}$/.test(id))));
}

export function collectMyCohort(identity, env, getOptions) {
  const {session,actor,person}=identity;
  function check() {
    actor.assertCurrent();
    if (session.origin!=='pc' || !session.pcSessionKey || actor.boardSummaryOnly ||
        !(session.sessionKind==='sales_pc' || session.sessionKind==='sales_wecom' && session.bindingId) ||
        !person?.id || person.id!==actor.realActorId || person.feishu_tenant!==actor.tenantId ||
        !can(actor,'customers:read') || !can(actor,'customers:write'))
      throw new RequestError(403,'仅限本人电脑销售会话',{code:'MOBILE_SCOPE_FORBIDDEN'});
    if (!cohortReviewEnabled(env, person.id)) throw missing();
  }
  check();
  const options=getOptions();
  if (!options.tenantKey || options.tenantKey!==actor.tenantId) throw missing();
  const result=snapshot({ ...options, sourceEnv:options.sourceEnv ?? env },identity);
  check();
  return result;
}
