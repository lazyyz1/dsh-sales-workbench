import { waitingCustomers } from '../wecom-takeovers.mjs';
import { followupPool } from '../followup-pool.mjs';
import { crmBusinessDate, dateInTimezone, instantForDate, shiftBusinessDate } from '../business-clock.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { boardScreenshotStats, dailyWindow, dealRegistrationTime, effectiveCommunications, windowRecordings } from '../daily-metrics.mjs';
import { businessOwnerAt, communicationMember } from '../business-ownership.mjs';
import { isManualCustomer, validWeComId, weComCustomerId } from '../customer-keys.mjs';
import { summarizeConfirmedDeals } from '../customer-deals.mjs';
import { sabcGradeView } from '../modules/crm-v2/legacy-mapping.mjs';
import { actionBucket, isPipelineProspect, screenshotUploadStatus } from '../modules/crm-v2/view.mjs';
import { boardWecomDirectory } from '../modules/mobile-api/wecom-accounts-routes.mjs';
import { CRM_STAGES } from '../modules/shared/contracts.mjs';
import { acquisitionSource, customerAcquisitions, countAcquisitions, emptyAcquisitions, ownershipConflicts } from '../daily-acquisitions.mjs';
import { uploadedCustomerIds } from '../modules/mobile-api/followup-plan-board.mjs';
import { planInputs } from '../modules/mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../modules/mobile-api/followup-plan-logic.mjs';
import { waivedDispositions } from '../modules/disposition/index.mjs';

const stageLabels = { new: '新客 · 待上传', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间', won: '已成交' };
const counters = () => ({ customers: 0, totalCustomers: 0, historicalHoldCustomers: 0,
  uploadedCustomers: 0, unuploadedCustomers: 0, uploadedActiveCustomers: 0, unuploadedActiveCustomers: 0,
  explicitOverduePlans: 0, newCustomers: 0, deletedByCustomer: 0, firstContacted: 0,
  effectiveComm: 0, p0Urgent: 0, p1Overdue: 0, saPipeline: 0, saTeachers: 0, saOverdue: 0, uploadWeekDone: 0, uploadSuggested: 0, redlineOpen: 0 });
const accountKey = (corp, user) => corp && user ? JSON.stringify([corp,user]) : null;
const byName = (a,b) => a.localeCompare(b, 'zh-CN');
const healthOrder = ['healthy','warning','danger'];

// Attribute the first eligible follow-up independently on each business day.
function effectiveOwners(lead, recordings, contains, known, eligible, windows, shots) {
  const first=new Map();
  for (const {ownerId,at,member} of effectiveCommunications(lead,recordings,contains,known,shots)) {
    if (!eligible(ownerId,member,at)) continue;
    const time=Date.parse(at);
    const day=windows.findIndex(w=>time>=w.start && time<w.end);
    if (day>=0 && (!first.has(day)||time<first.get(day).time)) first.set(day,{time,ownerId,member});
  }
  return first.values();
}

function canonicalContact(lead) {
  const { corpId, memberId, externalId } = lead.wecom ?? {};
  return [corpId, memberId, externalId].every(validWeComId) && lead.id === weComCustomerId(corpId, externalId);
}

// Only the company aggregate may recover a missing tenant from the local employee
// and verified account. No recovered card is placed in the roster or drilldown.
function historicalCards(db, tenant, ids, source) {
  const cards = new Map();
  for (const { body } of db.prepare(`SELECT c.body FROM customers c JOIN people p ON p.id=c.owner_id
    WHERE p.feishu_tenant=? AND c.owner_id NOT IN (SELECT value FROM json_each(?))
      AND c.id=c.body->>'$.id' AND c.owner_id=c.body->>'$.owner.id'
      AND c.body->>'$.tenantKey' IS NULL AND json_type(c.body,'$.wecom')='object'
      AND NOT coalesce(c.body->>'$.feishuPilot',0)`).iterate(tenant,ids)) {
    const lead = JSON.parse(body);
    if (canonicalContact(lead) && source.companyAccount(lead.wecom.corpId,lead.wecom.memberId))
      cards.set(lead.id,lead);
  }
  return cards;
}

function visibleAccounts(directory, sales, includeUnclaimed) {
  const visible = new Map();
  for (const a of directory) {
    const key = accountKey(a.corpId, a.userId);
    const inScope = a.ownerId ? sales.has(a.ownerId) : a.customerCount > 0 || (includeUnclaimed && a.status === 'unclaimed');
    if (!inScope || visible.has(key)) continue;
    visible.set(key, { corpId: a.corpId, userId: a.userId, displayName: a.displayName, personId: a.ownerId ?? null,
      personName: a.ownerName || null, deputyId: null, deputyName: null, health: null });
  }
  return visible;
}

function deletionCounts(db, tenant, dates, ids, verified) {
  return db.prepare(`WITH bindings AS (
      SELECT value->>0 AS corp,value->>1 AS userid,value->>2 AS person FROM json_each(?)
    ), events AS (
      SELECT f.corp_id,f.follow_userid,coalesce(nullif(f.owner_id,''),b.person) AS ownerId,f.customer_id,f.business_date,
        f.occurred_at,f.event_key
      FROM intake_event_facts f LEFT JOIN bindings b ON f.corp_id=b.corp AND f.follow_userid=b.userid
      WHERE f.tenant_key=? AND f.business_date IN (SELECT value FROM json_each(?)) AND f.state_changed=1
        AND f.event_type='deleted_by_customer'
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY corp_id,customer_id,business_date
        ORDER BY occurred_at,event_key) AS seq FROM events WHERE ownerId IN (SELECT value FROM json_each(?))
    ) SELECT corp_id,follow_userid,ownerId,count(*) AS n FROM ranked WHERE seq=1
      GROUP BY corp_id,follow_userid,ownerId`).all(JSON.stringify(verified),tenant,JSON.stringify(dates),ids);
}

export function collectSalesBoardV2Signals({ storage, tenantKey, at, dates, allowedPersonIds, scoped,
  accounts, reviewAllowed, canReviewOwner, customerFactsCompact, profile, fullDirectory = allowedPersonIds == null,
  configuredCorps = [], mobileAccess, companyRollup = false, includeReplay = false, followupHoldScope, onCohortWinner, onCohortPending }) {
  // The cohort observer only needs the original acquisition selection and its scope.
  const cohortOnly = typeof onCohortWinner === 'function';
  if (!tenantKey || storage.readOnly && !storage.sqlite) return;
  return storage.read(db => {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
    const allowed = allowedPersonIds == null ? null : new Set(allowedPersonIds);
    const roster = accounts.activeSalesMembers?.(tenantKey) ?? accounts.members().filter(p =>
      p.feishu_tenant === tenantKey && p.status === 'active' && !p.sales_removed);
    const canSeePerson = id => (!allowed || allowed.has(id)) && scoped(id);
    const people = roster.filter(p => canSeePerson(p.id));
    const includeUnclaimed = fullDirectory && roster.length === people.length && (!allowed || companyRollup);
    const sales = new Map(people.map(p => [p.id, { personId: p.id, personName: p.name, accounts: [], health: null, ...counters() }]));
    const authorizedIds = new Set(sales.keys());
    const ids = JSON.stringify([...authorizedIds]);
    const totals = counters();
    const saPipelineIds = mobileAccess ? new Set() : null;
    const accountCounts = new Map([[null,counters()]]);
    const stageCounts = new Map(CRM_STAGES.map(key => [key,0]));
    const stageAllCounts = new Map(CRM_STAGES.map(key => [key,0]));
    const selectedDates = new Set(dates);
    const acquisitions = emptyAcquisitions();
    const customerAccounts = new Map();
    const verified = [];
    const bindings = [];
    for (const p of people) for (const binding of p.wecomAccounts ?? []) {
      if (binding.status !== 'active') continue;
      bindings.push({ ...binding, displayName: binding.name || binding.userId, ownerId: p.id, ownerName: p.name });
      if (binding.bindingStatus === 'verified') verified.push([binding.corpId,binding.userId,p.id]);
    }
    function add(key, ownerId, field, n = 1) {
      if (!accountCounts.has(key)) accountCounts.set(key,counters());
      accountCounts.get(key)[field] += n;
      if (sales.has(ownerId)) sales.get(ownerId)[field] += n;
      totals[field] += n;
    }

    const today = dateInTimezone(at);
    const monday = shiftBusinessDate(today, -(new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7);
    const sortedDates = [...selectedDates].sort();
    const windows = sortedDates.map(date => dailyWindow(date, profile));
    const recordings = !cohortOnly && windows.length && (sales.size || includeUnclaimed) ? windowRecordings(db, tenantKey, windows[0].start, windows.at(-1).end) : null;
    const contains = value => {
      const time = new Date(value).getTime();
      return windows.some(w => time >= w.start && time < w.end);
    };
    const batches = !cohortOnly && tables.has('confirmed_screenshot_batches') && (sales.size || includeUnclaimed) ? Map.groupBy(
      boardScreenshotStats(db, tenantKey, windows, instantForDate(monday), at),
      b => b.customerId) : new Map();
    let legacyMetricsEnabled = ['intake_event_facts','account_health','redline_alerts'].some(t => tables.has(t));
    const cards = tables.has('customers') && sales.size ? storage.listCustomers({ ownerIds: authorizedIds }) : [];
    const inPool = followupHoldScope ? followupPool(storage, followupHoldScope) : followupPool(storage);
    const activeScopedLeads = [];
    const scopedPoolLeads = [];
    for (const { body: lead } of cards) {
      if (cohortOnly && isManualCustomer(lead)) continue;
      const owner = lead.owner?.id;
      if (!sales.has(owner) || !isMasterCustomer(lead) || (lead.tenantKey && lead.tenantKey !== tenantKey)) continue;
      const wecom = lead.wecom;
      const key = accountKey(wecom?.corpId,wecom?.memberId);
      const isInPool = inPool(lead);
      if (!cohortOnly) {
        scopedPoolLeads.push({ lead, owner, key, isInPool });
        add(key,owner,'totalCustomers');
        if (!isInPool) add(key,owner,'historicalHoldCustomers');
      }
      if (!isInPool) continue;
      customerAccounts.set(lead.id, { key, corpId: wecom?.corpId });
      add(key,owner,'customers');
      if (cohortOnly) continue;
      activeScopedLeads.push({ lead, owner, key });
      const groups = batches.get(lead.id) ?? [];
      const batch = groups.find(b => b.corpId === wecom?.corpId);
      if (batch?.doneThisWeek) add(key,owner,'uploadWeekDone');

      const crm = lead.crmV2;
      if (!crm) continue;
      legacyMetricsEnabled = true;
      const deleted = wecom?.removed && (!wecom.removedBy || wecom.removedBy === 'customer');
      if (!deleted && stageCounts.has(crm.stage)) stageCounts.set(crm.stage,stageCounts.get(crm.stage) + 1);
      const facts = crm.stage === 'new' && !crm.firstContactAt ? customerFactsCompact?.(lead) : null;
      const grade = sabcGradeView(crm,at);
      const { bucket } = actionBucket(crm,facts,{ now: at, grade });
      if (bucket === 'P0_URGENT') add(key,owner,'p0Urgent');
      if (bucket === 'P1_OVERDUE') add(key,owner,'p1Overdue');
      if (isPipelineProspect(lead, grade) && (!mobileAccess || mobileAccess.access(lead))) {
        saPipelineIds?.add(lead.id);
        add(key,owner,'saPipeline');
        if (crm.identity==='teacher') add(key,owner,'saTeachers');
        if (bucket === 'P1_OVERDUE') add(key,owner,'saOverdue');
      }
      if (screenshotUploadStatus(lead,batch?.lastAt,at).suggested) add(key,owner,'uploadSuggested');
    }
    // Count only explicit user-created overdue plans (origin !== 'legacy') so unuploaded screenshots never create fake overdue noise.
    if (!cohortOnly && tables.has('documents') && activeScopedLeads.length) {
      const planLeadMap = new Map(activeScopedLeads.map(item => [item.lead.id, item]));
      const leadsWithPlans = [];
      for (const { lead } of activeScopedLeads) {
        if (lead.crmV2 && lead.wecom?.corpId) leadsWithPlans.push(lead);
      }
      if (leadsWithPlans.length) {
        for (const input of planInputs(db, tenantKey, leadsWithPlans, null, null).values()) {
          if (!input.saved.length) continue;
          const saved = new Set(input.saved.map(item => item.id));
          const hasExplicitLate = projectPlans(input, at, today).items.some(item =>
            saved.has(item.id) && item.origin !== 'legacy' &&
            (item.state === 'open' || item.state === 'retry') && item.bucket === 'late');
          if (hasExplicitLate) {
            const meta = planLeadMap.get(input.lead.id);
            if (meta) add(meta.key, meta.owner, 'explicitOverduePlans');
          }
        }
      }
    }

    const customerPairs = [...accountCounts].filter(([key]) => key).map(([key,c]) => [...JSON.parse(key),c.customers]);
    const directory = tables.has('wecom_account_profiles') ? boardWecomDirectory(db,tenantKey,customerPairs,configuredCorps)
      : [...bindings, ...customerPairs.map(([corpId,userId,customerCount]) => ({ corpId,userId,customerCount,displayName: userId }))];
    const visible = visibleAccounts(directory, sales, includeUnclaimed);
    let companyTotals;
    let customerPool = null;
    const poolLeadsById = new Map();
    if (!cohortOnly) {
      for (const { lead } of scopedPoolLeads) poolLeadsById.set(lead.id, lead);
    }
    const hasFacts = tables.has('intake_event_facts');
    if (!cohortOnly && sales.size && hasFacts) {
      for (const r of deletionCounts(db,tenantKey,dates,ids,verified))
        add(accountKey(r.corp_id,r.follow_userid),r.ownerId,'deletedByCustomer',r.n);
    }
    if ((sales.size || includeUnclaimed) && tables.has('customers')) {
      const source = acquisitionSource(db, tenantKey, { includeReplay });
      const candidates = new Map(cards.map(({body}) => [body.id, body]));
      const currentCards = new Set(candidates.keys());
      const historical = includeUnclaimed && tables.has('people') ? historicalCards(db,tenantKey,ids,source) : new Map();
      for (const [id,lead] of historical) candidates.set(id,lead);
      // The current holder may differ from the original employee. Apply the
      // employee scope to the winning event, never to a runner-up.
      for (const row of db.prepare(`SELECT body->>'$.id' AS id,body FROM customers WHERE body->>'$.tenantKey'=?
        AND body->>'$.owner.id' NOT IN (SELECT value FROM json_each(?)) AND json_type(body,'$.wecom')='object'`).iterate(tenantKey,ids))
        candidates.set(row.id, JSON.parse(row.body));
      // Aggregate only exact queue matches. Historical cards without tenant evidence
      // remain inaccessible to individuals and never enter a restricted team view.
      const waiting = includeUnclaimed ? waitingCustomers(db,tenantKey) : new Map();
      const verifiedQueue = new Set();
      const conflicts = includeUnclaimed ? ownershipConflicts(db, tables, tenantKey, configuredCorps, waiting, verifiedQueue) : new Set();
      acquisitions.conflictHeld = conflicts.size;
      // A queue mismatch can still have a proven corporate source. Retain only
      // its historical imported company count, never the card or individual credit.
      if (conflicts.size) {
        for (const { body } of db.prepare(`SELECT body FROM customers
            WHERE id IN (SELECT value FROM json_each(?)) AND body->>'$.wecom.backfill'=1`)
          .iterate(JSON.stringify([...conflicts]))) {
          const lead = JSON.parse(body);
          if (canonicalContact(lead)) candidates.set(lead.id,lead);
        }
      }
      for (const [id,lead] of waiting) candidates.set(id,lead);
      const queued = new Set();
      if (includeUnclaimed && tables.has('unclaimed_wecom_accounts')) {
        for (const {body} of db.prepare(`SELECT c.body FROM customers c JOIN unclaimed_wecom_accounts u
          ON u.owner_key=c.body->>'$.owner.id' AND u.corp_id=c.body->>'$.wecom.corpId'
          AND u.user_id=c.body->>'$.wecom.memberId' WHERE u.ignored=0 AND
          (u.tenant_key=? OR (u.tenant_key IS NULL AND u.corp_id IN (SELECT value FROM json_each(?))))
          AND (c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=?)`).iterate(tenantKey,JSON.stringify(configuredCorps),tenantKey)) {
          const lead = JSON.parse(body);
          queued.add(lead.id);
          candidates.set(lead.id,lead);
        }
      }
      // Include all non-active company master customers in the company total pool rollup
      // without leaking individual cards or assigning them to active sales reps.
      if (!cohortOnly && includeUnclaimed) {
        for (const lead of candidates.values()) {
          if (poolLeadsById.has(lead.id) || !isMasterCustomer(lead)) continue;
          if (lead.tenantKey && lead.tenantKey !== tenantKey) continue;
          if (lead.tenantKey === tenantKey || historical.has(lead.id) || waiting.has(lead.id) || queued.has(lead.id)) {
            poolLeadsById.set(lead.id, lead);
          }
        }
      }
      // Older installations can have a receipt but no local card yet. Keep the
      // historical fallback only for pre-versioned facts with no recorded owner.
      const legacyOwners = new Map(verified.map(([corp,user,person]) => [accountKey(corp,user),person]));
      for (const [id, facts] of source.facts) {
        if (!candidates.has(id)) candidates.set(id, { id, wecom: { corpId: facts[0].corp } });
        for (const fact of facts) if (!fact.kind && !fact.owner)
          fact.owner = legacyOwners.get(accountKey(fact.corp,fact.member));
      }
      const historic = r => includeUnclaimed && r.owner && !sales.has(r.owner) &&
        source.ownerAt?.(r.corp,r.member,r.ms) === r.owner;
      // A known actor outside the current roster must not fall back to the new holder.
      const known = tables.has('people') ? new Map(db.prepare(
        'SELECT id,feishu_tenant,placeholder FROM people').all().map(p=>[p.id,p])) : sales;
      const deals = !cohortOnly && includeUnclaimed && tables.has('documents') ? Map.groupBy(
        storage.doc('customer-deals').entries().map(([,deal])=>deal)
          .filter(deal=>deal.status==='confirmed' && contains(dealRegistrationTime(deal))), d=>d.customerId) : null;
      const confirmed = [];
      let dailyCommunications = 0;
      for (const lead of candidates.values()) {
        // Manual additions count in reports but are not consumed M1 cohort facts.
        if (cohortOnly && isManualCustomer(lead)) continue;
        if (!isMasterCustomer(lead) || lead.tenantKey && lead.tenantKey !== tenantKey) continue;
        const corp = lead.wecom?.corpId;
        const conflict = conflicts.has(lead.id);
        const legacy = includeUnclaimed && canonicalContact(lead) && (lead.initialOwnerId || lead.wecom.backfill);
        const companyOnly = r => {
          if (!legacy || !r.legacy || r.member !== lead.wecom.memberId || r.corp !== corp) return false;
          const original = known.get(r.owner);
          if (!original || (original.feishu_tenant !== tenantKey &&
              !(original.placeholder && !original.feishu_tenant))) return false;
          return source.companyAccount(corp,r.member) || verifiedQueue.has(lead.id) ||
            (conflict && original.placeholder && lead.wecom.backfill);
        };
        const visibleAdd = r => {
          if (conflict) return companyOnly(r);
          if (sales.has(r.owner) || historic(r) || companyOnly(r)) return true;
          if (!includeUnclaimed || (r.owner && !r.owner.startsWith('unclaimed-'))) return false;
          return r.paused || visible.has(accountKey(r.corp, r.member)) ||
            (canonicalContact(lead) && source.companyAccount(r.corp,r.member));
        };
        if (!cohortOnly && (currentCards.has(lead.id) || (includeUnclaimed && (historical.has(lead.id) ||
            waiting.has(lead.id) || lead.tenantKey === tenantKey)))) {
          const eligible = (owner,member,at) => sales.has(owner) ||
            historic({owner,corp,member,ms:Date.parse(at)});
          for (const contact of effectiveOwners(lead,recordings,contains,known,eligible,windows,batches.get(lead.id)?.find(b=>b.corpId===corp)?.receipts)) {
            add(accountKey(corp,contact.member), contact.ownerId, 'effectiveComm');
            dailyCommunications++;
          }
          const at = lead.crmV2?.firstContactAt;
          if (selectedDates.has(crmBusinessDate(at))) {
            const owner = businessOwnerAt(lead,at), member = communicationMember(lead,owner,at);
            if (eligible(owner,member,at)) add(accountKey(corp,member),owner,'firstContacted');
          }
          for (const deal of deals?.get(lead.id) ?? []) {
            const time = dealRegistrationTime(deal);
            if (eligible(deal.ownerId,communicationMember(lead,deal.ownerId,time),time)) confirmed.push(deal);
          }
        }
        if (inPool(lead) && waiting.has(lead.id)) acquisitions.takeoverHeld++;
        else if (inPool(lead) && includeUnclaimed && !conflicts.has(lead.id) && (queued.has(lead.id) || lead.owner?.id?.startsWith('unclaimed-') &&
            visible.has(accountKey(lead.wecom?.corpId,lead.wecom?.memberId)))) acquisitions.unclaimedHeld++;
        for (const [index, window] of windows.entries()) {
          const result = customerAcquisitions(lead, source, window, sortedDates[index]);
          countAcquisitions(acquisitions, result, visibleAdd);
          if (sales.has(lead.owner?.id)) {
            acquisitions.pending += result.pending;
            if (result.pending) onCohortPending?.(lead, result, sortedDates[index]);
          }
          const w = result.winner;
          if (w && visibleAdd(w)) {
            // Internal observer only. Never attach individual winners to the board response.
            onCohortWinner?.(lead, result, { conflict, waiting:waiting.has(lead.id), queued:queued.has(lead.id) }, sortedDates[index]);
            if (cohortOnly) continue;
            const account = accountKey(w.corp, w.member);
            if (!conflict && historic(w)) acquisitions.former++;
            const owner = conflict ? null : w.owner;
            add(conflict ? null : account, owner, 'newCustomers');
            if (sales.has(owner)) (sales.get(owner).acquisitionRefs ??= []).push(w.ref);
          }
        }
      }
      acquisitions.held = totals.customers;
      if (deals) {
        const money = summarizeConfirmedDeals(confirmed);
        companyTotals = { wechatAdded:totals.newCustomers, communicationConfirmed:dailyCommunications,
          sales:money.count, payments:money.payments };
      }
    }
    if (cohortOnly) return { acquisitions, allowedPersonIds:authorizedIds };
    // Compute upload-driven full-pool rollup and per-row uploaded/unuploaded counts (same criteria as customer list).
    if (tables.has('customers')) {
      const allPoolLeads = [...poolLeadsById.values()];
      const uploadedSet = allPoolLeads.length ? uploadedCustomerIds(storage, tenantKey, allPoolLeads) : new Set();
      for (const { lead, owner, key, isInPool } of scopedPoolLeads) {
        const isUp = uploadedSet.has(lead.id);
        add(key, owner, isUp ? 'uploadedCustomers' : 'unuploadedCustomers');
        if (isInPool) add(key, owner, isUp ? 'uploadedActiveCustomers' : 'unuploadedActiveCustomers');
      }
      let activePool = 0, historicalHold = 0, unclaimedOrFormer = 0;
      let uploadedTotal = 0, uploadedActivePool = 0;
      const activePoolLeads = [];
      for (const lead of allPoolLeads) {
        const isInPool = inPool(lead);
        const ownedByActive = sales.has(lead.owner?.id);
        const isUp = uploadedSet.has(lead.id);
        if (isUp) uploadedTotal++;
        if (ownedByActive && isInPool) {
          activePool++;
          activePoolLeads.push(lead);
          if (isUp) uploadedActivePool++;
        } else if (!isInPool) {
          historicalHold++;
        } else {
          unclaimedOrFormer++;
        }
        const stage = lead.crmV2?.stage || 'new';
        const deleted = lead.wecom?.removed && (!lead.wecom.removedBy || lead.wecom.removedBy === 'customer');
        if (!deleted && stageAllCounts.has(stage)) stageAllCounts.set(stage, stageAllCounts.get(stage) + 1);
      }
      const waivedMap = tables.has('sales_customer_dispositions') && activePoolLeads.length
        ? waivedDispositions(db, tenantKey, activePoolLeads) : new Map();
      let waived = 0;
      for (const lead of activePoolLeads) {
        if (!uploadedSet.has(lead.id) && waivedMap.has(lead.id)) waived++;
      }
      const total = allPoolLeads.length;
      customerPool = {
        total,
        activePool,
        historicalHold,
        unclaimedOrFormer,
        uploadedTotal,
        unuploadedTotal: total - uploadedTotal,
        uploadedActivePool,
        unuploadedActivePool: activePool - uploadedActivePool,
        uploadRate: total > 0 ? Math.round((uploadedTotal / total) * 1000) / 1000 : null,
        activeUploadRate: activePool > 0 ? Math.round((uploadedActivePool / activePool) * 1000) / 1000 : null,
        waived,
        explicitOverduePlans: totals.explicitOverduePlans,
        stagesAll: CRM_STAGES.filter(k => !['sleeping','lost'].includes(k)).map(key => ({
          key, label: stageLabels[key] ?? key, count: stageAllCounts.get(key) })),
        closedAll: { sleeping: stageAllCounts.get('sleeping'), lost: stageAllCounts.get('lost') },
      };
    }
    const redlineAlerts = [];
    if (reviewAllowed && tables.has('redline_alerts') && sales.size) {
      const reviewIds = JSON.stringify([...authorizedIds].filter(id => canReviewOwner(id)));
      const rows = db.prepare(`SELECT owner_id AS ownerId,corp_id,customer_id,level,count(*) AS n FROM redline_alerts
        WHERE tenant_key=? AND status='open' AND owner_id IN (SELECT value FROM json_each(?))
        GROUP BY owner_id,corp_id,customer_id,level`).all(tenantKey,reviewIds);
      for (const r of rows) {
        const card = customerAccounts.get(r.customer_id);
        add(card?.corpId === r.corp_id ? card.key : null,r.ownerId,'redlineOpen',r.n);
        redlineAlerts.push({ ownerId: r.ownerId, level: r.level, status: 'open', count: r.n });
      }
    }
    const riskyAccounts = [];
    let accountHealthEnabled = false;
    if (tables.has('account_health') && visible.size) {
      const keys = JSON.stringify([...visible.values()].map(a => [a.corpId,a.userId]));
      for (const h of db.prepare(`SELECT corp_id,userid,status FROM account_health
        WHERE (corp_id,userid) IN (SELECT value->>0,value->>1 FROM json_each(?))`).all(keys)) {
        accountHealthEnabled = true;
        const a = visible.get(accountKey(h.corp_id,h.userid));
        a.health = h.status;
        const person = sales.get(a.personId);
        if (person && healthOrder.indexOf(h.status) > healthOrder.indexOf(person.health)) person.health = h.status;
        if (['warning','danger'].includes(h.status)) riskyAccounts.push({
          corpId: a.corpId, userid: a.userId, personId: a.personId, status: h.status });
      }
    }
    // Retain a proven work account in the company history, without reintroducing
    // the former employee, active workload, health records or customer drilldown.
    if (includeUnclaimed) {
      for (const item of directory) {
        const key = accountKey(item.corpId,item.userId);
        const counts = accountCounts.get(key);
        if (!key || visible.has(key) || item.bindingStatus !== 'verified' ||
            !(counts?.newCustomers || counts?.effectiveComm || counts?.firstContacted)) continue;
        visible.set(key, { corpId:item.corpId, userId:item.userId, displayName:item.displayName,
          personId:null, personName:null, deputyId:null, deputyName:null, health:null });
      }
    }
    // Fold missing and out-of-scope account keys into one anonymous row, preserving the authorized totals.
    const unlinked = accountCounts.get(null);
    for (const [key,counts] of accountCounts) {
      if (key && !visible.has(key)) for (const field of Object.keys(counts)) unlinked[field] += counts[field];
    }
    const byWecomAccount = [...visible].map(([key,a]) => ({ ...a,...(accountCounts.get(key) ?? counters()) }))
      .sort((a,b) => Number(!a.personId) - Number(!b.personId) || byName(a.displayName,b.displayName) ||
        byName(a.corpId,b.corpId) || byName(a.userId,b.userId));
    for (const { personId,corpId,userId,displayName } of byWecomAccount) {
      sales.get(personId)?.accounts.push({ corpId,userId,displayName });
    }
    if (Object.values(unlinked).some(Boolean)) byWecomAccount.push({ corpId: null,userId: null,displayName: '未关联企微号',
      personId: null,personName: null,deputyId: null,deputyName: null,health: null,...unlinked });
    const bySales = [...sales.values()].sort((a,b) => byName(a.personName,b.personName) || byName(a.personId,b.personId));
    if (!reviewAllowed) for (const row of [...byWecomAccount,...bySales]) row.redlineOpen = null;
    // Legacy clients switch metric sets tenant-wide, even for a seller with no V2 cards of their own.
    if (!legacyMetricsEnabled && tables.has('customers')) {
      legacyMetricsEnabled = Boolean(db.prepare(`SELECT 1 FROM customers WHERE json_type(body,'$.crmV2')='object'
        AND (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=?) LIMIT 1`).get(tenantKey));
    }
    return { ...totals, acquisitions, companyTotals, ...(customerPool && { customerPool }), saPipelineIds, legacyMetricsEnabled, scopedToActor: true, allowedPersonIds: authorizedIds,
      departmentRoster: accounts.governed?.(tenantKey) === true,
      allowedAccounts: [...visible.values()].map(a => ({ corpId: a.corpId, userid: a.userId })),
      accountHealthEnabled, riskyAccounts, redlineAlerts, byWecomAccount, bySales,
      stages: CRM_STAGES.filter(k => !['sleeping','lost'].includes(k)).map(key => ({
        key, label: stageLabels[key] ?? key, count: stageCounts.get(key) })),
      closed: { sleeping: stageCounts.get('sleeping'), lost: stageCounts.get('lost') },
      uploadByPerson: Object.fromEntries(bySales.map(p => [p.personId,{ suggested: p.uploadSuggested, weekDone: p.uploadWeekDone }])) };
  });
}
