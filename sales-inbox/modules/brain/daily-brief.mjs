import { validBusinessDate, dateInTimezone, localBusinessInstant } from '../../business-clock.mjs';
import { defaultBusinessProfile } from '../../business-profile.mjs';
import { readBusinessFact } from '../../business-facts.mjs';
import { isMasterCustomer } from '../../customer-keys.mjs';
import { createCustomerDeals } from '../../customer-deals.mjs';
import { dailyPreview, dailyWindow, effectiveCommunications, windowRecordings } from '../../daily-metrics.mjs';
import { can, canAccessOwner } from '../../platform/authorization.mjs';
import { collectSalesBoardV2Signals } from '../../platform/boss-board-v2-signals.mjs';
import { cohortCoverage, continuous, lastCompletedDate } from '../../platform/sales-cohort.mjs';
import { purchaseProjection } from '../../purchase-grading.mjs';
import { prefixHash } from '../intake-master/schema.mjs';
import { parseSinceMs } from '../merge/auto-filing-policy.mjs';
import { createCustomerAccess } from '../mobile-api/customer-access.mjs';
import { uploadedCustomerIds } from '../mobile-api/followup-plan-board.mjs';
import { containsContact, readSnapshot } from '../mobile-api/shared.mjs';
import { executeReadTool } from '../read-tools/executor.mjs';
import { toolEnabled } from '../read-tools/policy.mjs';
import { READ_TOOLS } from '../read-tools/registry.mjs';
import { validateArgs, validateScopeArgs } from '../read-tools/schema.mjs';
import { resolveDailyBriefBoss } from './channel-auth.mjs';
import { bossDirectivesEnabled } from './policy.mjs';

const profile = { ...defaultBusinessProfile(), timezone:'Asia/Shanghai', daily:{ cutoff:'22:00' } };
const iso = ms => new Date(ms).toISOString();
const all = (tables, ...names) => names.every(name => tables.has(name));
const calls = ['phone_recordings','transcript_materials','speaker_reviews'];
const shots = ['confirmed_screenshot_batches','evidence_messages'];

export function briefPeriod(at, date) {
  const ms = typeof at === 'number' ? at : parseSinceMs(at);
  if (!Number.isFinite(new Date(ms).getTime())) throw new Error('INVALID_AT');
  const lastCompletedBusinessDate = lastCompletedDate(ms, profile);
  const businessDate = date === undefined ? lastCompletedBusinessDate : date;
  if (!validBusinessDate(businessDate)) throw new Error('INVALID_DATE');
  if (businessDate > lastCompletedBusinessDate) throw new Error('BUSINESS_DAY_NOT_COMPLETED');
  return { at:ms, businessDate, lastCompletedBusinessDate, window:dailyWindow(businessDate, profile) };
}

function plain(value) {
  const text = String(value ?? '').normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,' ')
    .replace(/\p{Nd}(?:[\s\p{P}+]*\p{Nd}){10,}/gu,'＊＊＊')
    .replaceAll('<','＜').replaceAll('>','＞').trim();
  return containsContact(text) ? '已脱敏' : [...text].slice(0,120).join('');
}

function emptyDirectives(coverage) {
  return {
    coverage, stock:{ dispatched:null, accepted:null, overdue:null, totalOpen:null },
    periodActivity:{ confirmedCount:null, completedCount:null, cancelledCount:null },
    overdueItems:coverage === 'disabled' ? [] : null,
  };
}

function directives({ db, tables, tenantKey, personId, epoch, at, window, names }) {
  if (!tables.has('directives')) return emptyDirectives('unavailable');
  const where = `tenant_key=? AND issuer_person_id=? AND issuer_epoch=?
    AND confirmed_at IS NOT NULL AND confirmed_at<=? AND status<>'draft'`;
  const overdue = "status IN ('dispatched','accepted') AND due_at IS NOT NULL AND due_at<?";
  const scope = [tenantKey, personId, epoch, at];
  const bounds = [window.start,window.end];
  const row = db.prepare(`SELECT count(*) FILTER (WHERE status='dispatched') dispatched,
    count(*) FILTER (WHERE status='accepted') accepted, count(*) FILTER (WHERE ${overdue}) overdue,
    count(*) FILTER (WHERE confirmed_at>=? AND confirmed_at<?) confirmedCount,
    count(*) FILTER (WHERE completed_at>=? AND completed_at<?) completedCount,
    count(*) FILTER (WHERE cancelled_at>=? AND cancelled_at<?) cancelledCount
    FROM directives WHERE ${where}`).get(at,...bounds,...bounds,...bounds,...scope);
  const overdueItems = db.prepare(`SELECT title,assignee_person_id,due_at FROM directives
    WHERE ${where} AND ${overdue} ORDER BY due_at,id LIMIT 5`).all(...scope,at).map(item => ({
    title:plain(item.title), assigneeName:names.get(item.assignee_person_id) ?? '未显示', dueAt:iso(item.due_at),
  }));
  const { dispatched, accepted, confirmedCount, completedCount, cancelledCount } = row;
  return { coverage:'ok', stock:{ dispatched, accepted, overdue:row.overdue, totalOpen:dispatched+accepted },
    periodActivity:{ confirmedCount, completedCount, cancelledCount }, overdueItems };
}

// The 4B readers discover optional sources through the catalog. Advertise only
// sources usable without raw messages or recording transcripts. Targeted
// metadata probes still see those tables. The offline CLI also enforces a
// connection authorizer, which must never be installed on a shared Core db.
function aggregateConnection(db, tables) {
  return {
    get isTransaction() { return db.isTransaction; },
    prepare(sql) {
      if (sql.trim() === "SELECT name FROM sqlite_schema WHERE type='table'")
        return db.prepare(sql+" AND name NOT IN ('confirmed_screenshot_batches','evidence_messages','phone_recordings')");
      // reviewedCalls joins both tables but probes just the first on old copies.
      if (!tables.has('speaker_reviews') && sql === "SELECT 1 FROM sqlite_schema WHERE name='transcript_materials'")
        return db.prepare(sql+' AND 0');
      return db.prepare(sql);
    },
  };
}

function runTool(input, id, body = {}) {
  const { context, deps } = input;
  const metadata = READ_TOOLS.find(t => t.id === id);
  if (!metadata?.readOnly || metadata.modelCalls !== 0) throw new Error('CONTEXT');
  if (!toolEnabled(deps.sourceEnv,context.personId,id,'ALL')) return null;
  const args = validateArgs(id,body);
  validateScopeArgs(id,args,context);
  return executeReadTool(metadata,{ ...input, args });
}

// A saved plan or the current CRM stage cannot establish when a customer agreed.
// Only the latest live confirmation counts. Never publish reasons or evidence.
function appointments({ db, window, businessDate, names }, leads) {
  const counts = new Map([...names.keys()].map(id => [id,0]));
  const byId = new Map(leads.map(lead => [lead.id,lead]));
  const rows = db.prepare(`SELECT key,body FROM documents WHERE namespace='appointment-reviews'`);
  for (const { key, body } of rows.iterate()) {
    const lead = byId.get(key.slice(11));
    if (!lead) continue;
    const { confirmation:item, legacyIncomplete, stale } = readBusinessFact(JSON.parse(body),lead,key.slice(0,10),'appointment');
    if (legacyIncomplete && key.slice(0,10) === businessDate) return null;
    if (!item?.scheduledAt || item.decision === 'none') continue;
    const time = parseSinceMs(localBusinessInstant(item.acceptedAt ?? item.occurredAt));
    if (!Number.isFinite(time)) return null;
    if (time < window.start || time >= window.end) continue;
    if (stale || !item.businessOwner) return null;
    if (counts.has(item.businessOwner)) counts.set(item.businessOwner,counts.get(item.businessOwner)+1);
  }
  return counts;
}

// The board credits the first eligible communication per customer. An earlier
// proven contact already fixes both the count and its owner, even if the later
// screenshot cannot be qualified without reading a message.
function communicationsCovered(shotRows, leads, names, recordings, window) {
  if (!shotRows || !recordings) return false;
  const pending = new Map();
  for (const { id, ms } of shotRows) {
    if (ms < window.end) pending.set(id,Math.min(pending.get(id) ?? Infinity,ms));
  }
  if (!pending.size) return true;
  for (const lead of leads) {
    if (!pending.has(lead.id)) continue;
    const earlier = value => Date.parse(value) >= window.start && Date.parse(value) < pending.get(lead.id);
    if (effectiveCommunications(lead,recordings,earlier).some(row => names.has(row.ownerId)))
      pending.delete(lead.id);
  }
  return pending.size === 0;
}

// Share one company rollup across the completed flow and the current pool.
function boardSignals({ storage, tenantKey, at, businessDate, names }, { deps, context }) {
  // boardWindow('today') rolls at midnight. Pin a single completed date instead.
  return collectSalesBoardV2Signals({
    storage, tenantKey, at, dates:[businessDate], profile, accounts:deps.accounts,
    allowedPersonIds:context.allowedPersonIds, scoped:id => names.has(id), reviewAllowed:false,
    configuredCorps:deps.configuredCorps(), fullDirectory:true, companyRollup:true,
  });
}

function periodFlow(input, board, directory, shotRows) {
  const { db, storage, tables, tenantKey, businessDate, window, at, people, names, intake } = input;
  const leads = directory ? storage.listCustomers().map(r => r.body)
    .filter(lead => isMasterCustomer(lead) && directory.companyProof(lead).decision === 'keep') : [];
  const ids = new Set(leads.map(lead => lead.id));
  const deals = tables.has('documents') ? createCustomerDeals({ storage }).all()
    .filter(d => ids.has(d.customerId) && (!d.tenantKey || d.tenantKey === tenantKey)) : [];
  const recorded = all(tables,...calls);
  const recordings = recorded ? windowRecordings(db,tenantKey,window.start,window.end) : undefined;
  const daily = dailyPreview({ date:businessDate, today:dateInTimezone(at), window, people, leads,
    tenant:tenantKey, deals, recordings });
  const byId = new Map(board ? board.bySales.map(row => [row.personId,row]) : []);
  const booked = directory && tables.has('documents') ? appointments(input,leads) : null;
  const pending = board?.acquisitions.pending;
  const source = (available, complete = true) => !available || !directory ? 'unavailable' : complete ? 'ok' : 'partial';
  const coverage = {
    acquisitions:source(tables.has('intake_event_facts'),intake.complete && pending === 0),
    communications:source(board,communicationsCovered(shotRows,leads,names,recordings,window)),
    calls:source(tables.has('phone_recordings'),recorded),
    appointments:source(tables.has('documents'),!!booked),
    deals:source(tables.has('documents')),
  };
  function metrics(row, signals, appointments) {
    return {
      newCustomers:coverage.acquisitions === 'ok' ? signals.newCustomers : null,
      effectiveComm:coverage.communications === 'ok' ? signals.effectiveComm : null,
      phoneCalls:coverage.calls === 'ok' ? row.phoneCalls : null,
      appointments:coverage.appointments === 'ok' ? appointments : null,
      dealsConfirmed:coverage.deals === 'ok' ? row.sales : null,
      saleAmount:coverage.deals === 'ok' ? row.saleAmount : null,
    };
  }
  return { businessDate, windowStart:iso(window.start), windowEnd:iso(window.end), coverage,
    ...metrics(daily.totals,board,booked && [...booked.values()].reduce((a,b) => a+b,0)),
    bySales:daily.rows.map(row => ({ personId:row.id, personName:names.get(row.id),
      ...metrics(row,byId.get(row.id),booked?.get(row.id)) })) };
}

function screenshotMetadata({ db, tables, tenantKey, window, at }) {
  if (!all(tables,...shots)) return null;
  const live = db.prepare("PRAGMA table_info(confirmed_screenshot_batches)").all().some(r => r.name==='revoked_at');
  return db.prepare(`SELECT DISTINCT e.customer_id id, coalesce(round(unixepoch(e.observed_at,'subsec')*1000),b.committed_at) ms
    FROM confirmed_screenshot_batches b JOIN json_each(b.evidence_ids_json) j
    JOIN evidence_messages e ON e.id=j.value AND e.batch_id=b.batch_id AND e.tenant_key=b.tenant_id
      AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id
    WHERE b.tenant_id=? AND b.committed_at<=? ${live ? 'AND b.revoked_at IS NULL' : ''}
      AND e.source='screenshot_vlm' AND e.revoked_at IS NULL AND e.direction IN ('incoming','outgoing')
      AND ms BETWEEN ? AND ?`).all(tenantKey,at,window.start,at);
}

// Collect only the customers actually admitted by 4B's company winner and ACL checks.
// Upload is a separate material flag, independent of a follow-up or a waiver.
function cohort(input, toolInput, directory, shotRows) {
  const { storage, tables, tenantKey, businessDate, lastCompletedBusinessDate, intake } = input;
  const { context, deps } = toolInput;
  const empty = { batchDate:businessDate, asOf:context.asOf, status:'unavailable',
    total:null, followed:null, timePending:null, attemptOnly:null, noEvidence:null,
    uploaded:null, unuploaded:null, waived:null, unassigned:null };
  if (businessDate !== lastCompletedBusinessDate) return { ...empty, reason:'HISTORICAL_COHORT_OUT_OF_SCOPE' };
  if (!directory || !intake.complete || !tables.has('documents')) return { ...empty, reason:'INCOMPLETE_SOURCE' };
  const members = new Map();
  const customerAccess = { snapshot(identity) {
    const scope = deps.customerAccess.snapshot(identity);
    return { ...scope, access(lead) {
      const result = scope.access(lead);
      if (result) members.set(lead.id,lead);
      return result;
    } };
  } };
  const result = runTool({ ...toolInput, deps:{ ...deps, cohortOptions:() => ({
    ...deps.cohortOptions(), customerAccess,
  }) } },'sales.cohort.v1',{ date:businessDate });
  if (!result) return { ...empty, reason:'COHORT_DISABLED' };
  const batch = result.data.companyCohort;
  if (result.coverage.intake !== 'ok' || members.size !== batch.total)
    return { ...empty, status:result.status === 'ok' ? 'partial' : result.status, reason:'INCOMPLETE_INTAKE' };
  const materials = all(tables,...calls,'evidence_messages');
  const uploaded = materials ? uploadedCustomerIds(storage,tenantKey,[...members.values()]).size : null;
  // Additional screenshot evidence cannot displace an already proven follow-up.
  const complete = materials && shotRows !== null &&
    (batch.followed === batch.total || !shotRows.some(r => members.has(r.id)));
  return { ...empty, status:complete ? batch.status : 'partial', coverage:result.coverage,
    ...(!complete && { reason:'INCOMPLETE_EVIDENCE' }),
    total:batch.total, unassigned:batch.unassigned, waived:batch.waived ?? null,
    uploaded, unuploaded:materials ? batch.total-uploaded : null,
    followed:complete ? batch.followed : null, timePending:complete ? batch.timePending : null,
    attemptOnly:complete ? batch.attemptOnly : null, noEvidence:complete ? batch.noEvidence : null };
}

function projectPool(pool, tables, uncertainPlans) {
  const materials = all(tables,...calls,'evidence_messages');
  const count = (key, available = true) => available && Number.isSafeInteger(pool?.[key]) &&
    pool[key] >= 0 ? pool[key] : null;
  const total = count('total'), activePool = count('activePool');
  const uploadedTotal = count('uploadedTotal',materials), uploadedActivePool = count('uploadedActivePool',materials);
  return { total, activePool, historicalHold:count('historicalHold'), unclaimedOrFormer:count('unclaimedOrFormer'),
    uploadedTotal, unuploadedTotal:count('unuploadedTotal',materials),
    uploadedActivePool, unuploadedActivePool:count('unuploadedActivePool',materials),
    waived:count('waived',materials && tables.has('sales_customer_dispositions')),
    explicitOverduePlans:count('explicitOverduePlans',!uncertainPlans),
    fullPoolUploadRate:total > 0 && uploadedTotal != null ? uploadedTotal / total : null,
    activePoolUploadRate:activePool > 0 && uploadedActivePool != null ? uploadedActivePool / activePool : null };
}

function stock(input, toolInput, directory, pool) {
  const { db, tenantKey, tables } = input;
  const base = { snapshotScope:'current_as_of_not_historical', asOf:toolInput.context.asOf };
  if (!directory) return { ...base, customerPool:projectPool(null,tables,true), saPipeline:null,
    saOverdue:null, workItems:null, coverage:{ pipeline:'unavailable', customerPool:'unavailable' } };
  const focus = runTool(toolInput,'sales.focusCustomers.v1');
  const categories = ['scheduledPlans','complianceAndRisk'];
  if (tables.has('documents') && tables.has('intake_event_facts')) categories.push('ownershipAndIntake');
  const work = runTool(toolInput,'sales.workItems.v1',{ categories });
  // Only the metadata reader may discover all material tables. In particular
  // planInputs must not load the complete body of ready recordings.
  const materials = runTool({ ...toolInput, db },'sales.workItems.v1',{ categories:['materialPending'] });
  const uncertain = !all(tables,'documents','evidence_messages','phone_recordings') || db.prepare(`SELECT 1 FROM documents d
    JOIN evidence_messages e ON d.key=json_array(e.tenant_key,e.corp_id,e.customer_id)
    WHERE d.namespace='a-followup-plans-v1' AND json_array_length(d.body)>0
      AND e.tenant_key=? AND e.revoked_at IS NULL AND e.source IN ('screenshot_vlm','wecom_archive')
    UNION ALL SELECT 1 FROM documents d JOIN phone_recordings p
      ON CASE WHEN json_valid(d.key) THEN d.key->>0=p.tenant AND d.key->>2=p.customer_id END
    WHERE d.namespace='a-followup-plans-v1' AND json_array_length(d.body)>0
      AND p.tenant=? AND p.body->>'$.state'='ready' AND p.body->>'$.revokedAt' IS NULL LIMIT 1`)
    .get(tenantKey,tenantKey);
  const customerPool = projectPool(pool,tables,uncertain);
  const coverage = { pipeline:focus?.coverage.pipeline ?? 'disabled',
    customerPool:!pool ? 'unavailable' : Object.values(customerPool).includes(null) ? 'partial' : 'ok' };
  const result = { ...base, customerPool, saPipeline:focus?.data.totalPipeline ?? null,
    saOverdue:tables.has('evidence_messages') ? focus?.data.signals.overduePipelineCount ?? null : null };
  if (!work || !materials) return { ...result, workItems:null, coverage:{ ...coverage, workItems:'disabled' } };
  if (uncertain && work.data.scheduledPlans) {
    work.data.scheduledPlans = null;
    work.coverage.plans = 'partial';
  }
  if (!work.data.ownershipAndIntake) work.coverage.ownership = 'unavailable';
  else if (!input.intake.continuous || !input.intake.fresh || input.intake.paused) {
    work.data.ownershipAndIntake.pendingAcquisitions = null;
    work.coverage.ownership = 'partial';
  }
  return { ...result, workItems:{ ...materials.data, ...work.data },
    coverage:{ ...coverage, ...materials.coverage, ...work.coverage } };
}

// Shared deterministic computation. Both adapters pin the roster, grants,
// source settings and period to the caller's synchronous snapshot.
function calculateBrief(input, sourceEnv, observationMode) {
  const { db, storage, tenantKey, tables, actor, accounts, explicitBoss, configuredCorps,
    at, businessDate, lastCompletedBusinessDate, window, intake, checkpoint } = input;
  const personId = actor.realActorId;
  const people = input.people.filter(p => p.feishu_tenant === tenantKey && p.status === 'active' && !p.sales_removed &&
    !p.placeholder && !p.roster_dismissed && !p.company_departure_source &&
    !p.id.startsWith('unclaimed-')).sort((a,b) => a.id.localeCompare(b.id,'en'));
  const boss = people.find(p => p.id === personId);
  if (!boss || actor.tenantId !== tenantKey || !accounts.officeRolesFor(boss).sales ||
      !Number.isSafeInteger(boss.sales_epoch) || !explicitBoss(personId) ||
      !accounts.boardRolesFor(boss).includes('boss') || !can(actor,'customers:read') ||
      !['boss:board','sales:board:read'].every(k => can(actor,k) && actor.scopeOf(k) === 'ALL'))
    throw new Error('CONTEXT');
  actor.assertCurrent();
  const names = new Map(people.map(p => [p.id,plain(p.name)]));
  const roster = { ...accounts, activeSalesMembers:() => people };
  const args = { ...input, names, people, personId, epoch:boss.sales_epoch };
  const context = { actor, personId, tenantKey, profile, allowedPersonIds:new Set(names.keys()),
    fullDirectory:true, companyRollup:true, observationMode, scopeLevel:'ALL',
    businessDate:lastCompletedBusinessDate, asOf:iso(at),
    canReviewOwner:id => names.has(id) && canAccessOwner(actor,id,'quality:review') };
  const customerAccess = createCustomerAccess({ storage, configuredCorps:() => configuredCorps, explicitBoss, now:() => at });
  const directory = all(tables,'customers','wecom_account_profiles','unclaimed_wecom_accounts') &&
    customerAccess.snapshot({ actor, session:{ sessionKind:'boss_feishu' }, workspaceTenant:() => tenantKey,
      ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant });
  const timed = db.prepare("PRAGMA table_info(evidence_messages)").all().some(r => r.name === 'time_estimated');
  const outgoing = tables.has('evidence_messages') && db.prepare(`SELECT min(occurred_at) firstOutgoingAt
    FROM evidence_messages WHERE tenant_key=? AND corp_id=? AND customer_id=? AND revoked_at IS NULL
      AND source IN ('screenshot_vlm','legacy_collector') AND direction='outgoing'
      ${timed ? 'AND coalesce(time_estimated,0)=0' : ''}`);
  const ratingFor = lead => purchaseProjection(lead,storage.doc('sales-grade-suggestions').get(lead.id),
    { profile, today:dateInTimezone(at) });
  const deps = { storage, sourceEnv, accounts:roster, customerAccess, ratingFor, configuredCorps:() => configuredCorps,
    customerFactsCompact(lead) {
      const firstOutgoingAt = outgoing && outgoing.get(tenantKey,lead.wecom?.corpId ?? '',lead.id).firstOutgoingAt;
      return { count:firstOutgoingAt ? 1 : 0, firstOutgoingAt };
    },
    cohortOptions:() => ({ storage, tenantKey, sourceEnv, profile, checkpoint, at, accounts:roster,
      customerAccess, configuredCorps, ratingFor }) };
  const toolInput = { db:aggregateConnection(db,tables), context, deps };
  const shotRows = screenshotMetadata(args);
  return storage.runOn(toolInput.db,() => {
    const board = directory && boardSignals(args,toolInput);
    const period = periodFlow(args,board,directory,shotRows);
    const cohortSection = cohort(args,toolInput,directory,shotRows);
    const currentStock = stock(args,toolInput,directory,board?.customerPool);
    const bossDirectives = bossDirectivesEnabled(sourceEnv,personId) ? directives(args) : emptyDirectives('disabled');
    const coverage = { intake, periodFlow:period.coverage, cohort:cohortSection.status,
      currentStock:currentStock.coverage, bossDirectives:bossDirectives.coverage };
    const meta = { schemaVersion:1, mode:'deterministic_readonly', observationMode, businessDate, lastCompletedBusinessDate,
      isHistoricalDate:businessDate !== lastCompletedBusinessDate, windowStart:iso(window.start), windowEnd:iso(window.end),
      asOf:context.asOf, bossPersonId:personId, tenantKey, aiCalls:0, readOnly:true, coverage };
    return { meta, periodFlow:period, cohortSection, currentStock, bossDirectives };
  });
}

// Offline only. The CLI owns the copy checks, authorizer and transaction.
export function buildBossDailyBrief(input) {
  // P2-07: synthetic switches for the offline read-only copy only, never evidence of live grants.
  const sourceEnv = { DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOLS_EMPLOYEES:input.actor.realActorId,
    DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:input.actor.realActorId,
    DSH_SALES_READ_TOOL_FOCUS:'1', DSH_SALES_READ_TOOL_WORK_ITEMS:'1', DSH_SALES_READ_TOOL_COHORT:'1',
    DSH_SALES_COHORT:'1', DSH_SALES_DISPOSITION:'1', DSH_SALES_DISPOSITION_APPLY:'1' };
  return calculateBrief(input,sourceEnv,'offline_readonly_copy');
}

function onlineIntake(db, tables, tenantKey, { at, window }, checkpoint) {
  const bounds = cohortCoverage(db,tables,tenantKey,at);
  const covered = bounds?.earliest != null && bounds.earliest <= window.start && bounds.latest >= window.end;
  const paused = tables.has('intake_pauses') && !!db.prepare('SELECT 1 FROM intake_pauses WHERE resumed_at IS NULL').get();
  // Local timestamps alone cannot attest to a successful, up-to-date sync.
  const observed = checkpoint?.observed;
  const updated = tables.has('intake_consumer_state') &&
    db.prepare("SELECT updated_at FROM intake_consumer_state WHERE source_key='default'").get()?.updated_at;
  const fresh = Number.isSafeInteger(observed) && observed >= parseSinceMs(updated) &&
    at >= observed && at-observed <= 90_000;
  let connected = fresh && continuous(db,tables,checkpoint,at);
  if (connected) {
    let hash = '';
    for (const { seq, event_key } of db.prepare('SELECT seq,event_key FROM intake_consumed_events ORDER BY seq').iterate())
      hash = prefixHash(hash,seq,event_key);
    connected = hash === checkpoint.last_prefix_hash;
  }
  return { covered, paused, fresh, continuous:connected, complete:covered && connected && !paused };
}

export function buildOnlineBossDailyBrief({ storage, accounts, sourceEnv, explicitBoss, companyIdentity,
  configuredCorps = [], cohortCheckpoint, personId, at = Date.now(), businessDate }) {
  return readSnapshot(storage,() => storage.read(db => {
    const grant = resolveDailyBriefBoss({ accounts, sourceEnv, explicitBoss, companyIdentity, personId });
    if (!grant) throw new Error('CONTEXT');
    const { tenantKey, boardActor:actor } = grant;
    const period = briefPeriod(at,businessDate);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
    const live = typeof cohortCheckpoint === 'function' ? cohortCheckpoint() : cohortCheckpoint;
    const checkpoint = typeof live?.observed === 'string' ? { ...live, observed:parseSinceMs(live.observed) } : live;
    const intake = onlineIntake(db,tables,tenantKey,period,checkpoint);
    const corps = typeof configuredCorps === 'function' ? configuredCorps() : configuredCorps;
    const people = accounts.activeSalesMembers(tenantKey);
    const result = calculateBrief({ db, storage, accounts, actor, explicitBoss, tenantKey, people,
      configuredCorps:corps, tables, ...period, intake, checkpoint },sourceEnv,'online_readonly_snapshot');
    actor.assertCurrent();
    return result;
  }));
}

const show = n => n ?? '未知';
function uploadRate(uploaded, total, rate) {
  return uploaded != null && total > 0 && Number.isFinite(rate)
    ? `${uploaded}/${total}（${(rate * 100).toFixed(1)}%）` : '未知';
}
const local = time => new Date(Date.parse(time)+8*3600000).toISOString().slice(0,19).replace('T',' ');
const state = value => ({ ok:'完整', partial:'部分可用', unavailable:'不可用' })[value] ?? '未知';
const safeMd = value => plain(value).replace(/([\\*~[\]()`_#|!{}+\-.])/g,'\\$1').replaceAll('@','＠');

function sections({ meta:m, periodFlow:f, cohortSection:c, currentStock:s, bossDirectives:d }, escape) {
  const { stock, periodActivity:p } = d;
  const work = s.workItems;
  const pool = s.customerPool ?? {};
  const flow = r => `新增好友 ${show(r.newCustomers)} · 有效沟通 ${show(r.effectiveComm)} 户 · 电话 ${show(r.phoneCalls)} 通 · 预约 ${show(r.appointments)} · 成交 ${show(r.dealsConfirmed)} 单 / ${show(r.saleAmount)} 元`;
  const sources = { acquisitions:'进线', communications:'有效沟通', calls:'电话', appointments:'预约', deals:'成交' };
  const gaps = Object.keys(sources).filter(k => f.coverage[k] !== 'ok').map(k => sources[k]);
  return [
    ['业务日流量',`北京时间 [${local(m.windowStart)}, ${local(m.windowEnd)})`,flow(f),
      ...f.bySales.map(r => escape(r.personName)+'　'+flow(r))],
    ['刚结束业务日同批新客 · '+state(c.status), c.reason === 'HISTORICAL_COHORT_OUT_OF_SCOPE' ?
      '历史批次不在本次查询范围内。' :
      `${c.batchDate} 进线 ${show(c.total)} 户 · 已跟进 ${show(c.followed)} · 时间待核 ${show(c.timePending)} · 未分配 ${show(c.unassigned)}`,
      `仅尝试 ${show(c.attemptOnly)} · 暂无依据 ${show(c.noEvidence)}`,
      `已上传 ${show(c.uploaded)} · 未上传 ${show(c.unuploaded)} · 本次无需上传 ${show(c.waived)}`],
    ['当前存量 · 非历史快照', ...(m.isHistoricalDate ? ['以下为当前时点存量，非该历史日快照'] : []),
      `截至北京时间 ${local(m.asOf)}，S/A 重点客户 ${show(s.saPipeline)} 户，其中逾期 ${show(s.saOverdue)} 户`,
      `全池 ${show(pool.total)} 户 · 在池 ${show(pool.activePool)} · 历史暂存 ${show(pool.historicalHold)} · 待认领或原负责人已离开 ${show(pool.unclaimedOrFormer)}`,
      `全池上传率 ${uploadRate(pool.uploadedTotal,pool.total,pool.fullPoolUploadRate)} · 在池上传率 ${uploadRate(pool.uploadedActivePool,pool.activePool,pool.activePoolUploadRate)}`,
      `全池未上传 ${show(pool.unuploadedTotal)} · 在池未上传 ${show(pool.unuploadedActivePool)} · 免上传 ${show(pool.waived)} · 明确计划逾期 ${show(pool.explicitOverduePlans)}`,
      `逾期跟进计划 ${show(work?.scheduledPlans?.overduePlans)} · 今日到期 ${show(work?.scheduledPlans?.dueTodayPlans)} · 待核截图 ${show(work?.materialPending?.pendingScreenshots)} · 待核多人录音 ${show(work?.materialPending?.multiSpeakerAudioReviews)}`,
      `待认领 ${show(work?.ownershipAndIntake?.unclaimedHeld)} · 归属冲突 ${show(work?.ownershipAndIntake?.conflictHeld)} · 未结红线 ${show(work?.complianceAndRisk?.redlineOpen)}`],
    ...(d.coverage === 'disabled' ? [] : [['本人本任期交办 · '+state(d.coverage),
      `业务日内确认 ${show(p.confirmedCount)} · 完成 ${show(p.completedCount)} · 撤回或取消 ${show(p.cancelledCount)}`,
      `当前未结 ${show(stock.totalOpen)} · 待接收 ${show(stock.dispatched)} · 已接收 ${show(stock.accepted)} · 逾期 ${show(stock.overdue)}`,
      ...(d.overdueItems ?? []).map(i => `${escape(i.title)} · ${escape(i.assigneeName)} · 截止 ${local(i.dueAt)}`)]]),
    ['口径与覆盖', '北京 22:00 切日，含起点、不含终点。新增含手动客资，刚结束业务日同批新客只统计企微进线。',
      '预约按客户同意时刻，成交按确认登记时刻。未上传不代表未联系。未知表示来源不足或受限。',
      ...(gaps.length ? ['流量覆盖不足（'+gaps.join('、')+'）'] : []),
      ...(!m.coverage.intake.complete ? ['进线范围、连续性或检查点未通过核验。'] : []),
      ...(c.reason === 'INCOMPLETE_EVIDENCE' || f.coverage.communications === 'partial'
        ? ['材料缺失或需读取受限正文才能判定，相关计数保留未知。'] : [])],
  ];
}

const commentTitle = 'AI 公共经营短评（仅供参考）';

export function formatBossDailyBriefText(brief, { aiComment } = {}) {
  const parts = sections(brief,plain);
  if (aiComment) parts.push([commentTitle,aiComment]);
  return ['经营简报 · '+brief.meta.businessDate,...parts.map(lines => lines.join('\n'))].join('\n\n');
}

export function buildBossDailyBriefCard(brief, { aiComment } = {}) {
  const parts = sections(brief,safeMd);
  if (aiComment) parts.push([commentTitle,aiComment]);
  return { schema:'2.0', config:{ enable_forward:false },
    header:{ template:'blue', title:{ tag:'plain_text', content:'经营简报 · '+plain(brief.meta.businessDate) } },
    body:{ elements:parts.map(([title,...lines]) => ({
      tag:'markdown', content:['**'+title+'**',...lines].join('\n'),
    })) } };
}
