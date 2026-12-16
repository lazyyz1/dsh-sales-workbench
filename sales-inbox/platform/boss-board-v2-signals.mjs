import { crmBusinessDate, dateInTimezone, instantForDate, shiftBusinessDate } from '../business-clock.mjs';
import { businessOwnerAt } from '../business-ownership.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { boardScreenshotStats, dailyWindow, effectiveCommunications, windowRecordings } from '../daily-metrics.mjs';
import { sabcGradeView } from '../modules/crm-v2/legacy-mapping.mjs';
import { actionBucket, isPipelineProspect, screenshotUploadStatus } from '../modules/crm-v2/view.mjs';
import { boardWecomDirectory } from '../modules/mobile-api/wecom-accounts-routes.mjs';
import { CRM_STAGES } from '../modules/shared/contracts.mjs';
import { hasAcquisitionKind } from '../modules/intake-master/acquisition.mjs';

const stageLabels = { new: '未首联', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间', won: '已成交' };
const counters = () => ({ customers: 0, newCustomers: 0, deletedByCustomer: 0, firstContacted: 0,
  effectiveComm: 0, p0Urgent: 0, p1Overdue: 0, saPipeline: 0, saOverdue: 0, uploadWeekDone: 0, uploadSuggested: 0, redlineOpen: 0 });
const accountKey = (corp, user) => corp && user ? JSON.stringify([corp,user]) : null;
const byName = (a,b) => a.localeCompare(b, 'zh-CN');
const healthOrder = ['healthy','warning','danger'];

// 沿用所选期间按客户去重的口径，归给期间内第一条可见的有效沟通。
function effectiveOwner(lead, recordings, contains, sales) {
  let first;
  for (const { ownerId, at } of effectiveCommunications(lead, recordings, contains, sales)) {
    if (!sales.has(ownerId)) continue;
    const time = new Date(at).getTime();
    if (!first || time < first.time) first = { time, ownerId };
  }
  return first?.ownerId;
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

function intakeCounts(db, tenant, dates, ids, verified, restored, hasFacts) {
  const classified = hasFacts && hasAcquisitionKind(db);
  const owner = "coalesce(nullif(f.owner_id,''),b.person)";
  // 轮询可能没有接待事实表。两种来源按企业、客户、业务日去重，已有事实优先保留原归属。
  return db.prepare(`WITH bindings AS (
      SELECT value->>0 AS corp,value->>1 AS userid,value->>2 AS person FROM json_each(?)
    ), events(corp_id,follow_userid,ownerId,customer_id,business_date,deleted,occurred_at,event_key,polled) AS (
      ${hasFacts ? `SELECT f.corp_id,f.follow_userid,${classified ?
        'CASE WHEN f.acquisition_kind IS NULL THEN ' + owner + ' ELSE f.owner_id END' : owner},f.customer_id,f.business_date,
        f.event_type='deleted_by_customer',f.occurred_at,f.event_key,0
      FROM intake_event_facts f LEFT JOIN bindings b ON f.corp_id=b.corp AND f.follow_userid=b.userid
      WHERE f.tenant_key=? AND f.business_date IN (SELECT value FROM json_each(?)) AND f.state_changed=1
        AND f.event_type IN ('added','re_added','deleted_by_customer')
        ${classified ? "AND (f.acquisition_kind IS NULL OR f.acquisition_kind='external')" : ''}
      UNION ALL` : ''}
      SELECT value->>0,value->>1,value->>2,value->>3,value->>4,0,value->>5,'',1 FROM json_each(?)
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY corp_id,customer_id,business_date,deleted
        ORDER BY polled,occurred_at,event_key) AS seq FROM events WHERE ownerId IN (SELECT value FROM json_each(?))
    ) SELECT corp_id,follow_userid,ownerId,deleted,count(*) AS n FROM ranked WHERE seq=1
      GROUP BY corp_id,follow_userid,ownerId,deleted`).all(JSON.stringify(verified),
        ...(hasFacts ? [tenant, JSON.stringify(dates)] : []), JSON.stringify(restored), ids);
}

export function collectSalesBoardV2Signals({ storage, tenantKey, at, dates, allowedPersonIds, scoped,
  accounts, reviewAllowed, canReviewOwner, customerFactsCompact, profile, fullDirectory = allowedPersonIds == null,
  configuredCorps = [], mobileAccess }) {
  if (!tenantKey || storage.readOnly && !storage.sqlite) return;
  return storage.read(db => {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
    const allowed = allowedPersonIds == null ? null : new Set(allowedPersonIds);
    const roster = accounts.activeSalesMembers?.(tenantKey) ?? accounts.members().filter(p =>
      p.feishu_tenant === tenantKey && p.status === 'active' && !p.sales_removed);
    const canSeePerson = id => (!allowed || allowed.has(id)) && scoped(id);
    const people = roster.filter(p => canSeePerson(p.id));
    const sales = new Map(people.map(p => [p.id, { personId: p.id, personName: p.name, accounts: [], health: null, ...counters() }]));
    const authorizedIds = new Set(sales.keys());
    const ids = JSON.stringify([...authorizedIds]);
    const totals = counters();
    const saPipelineIds = mobileAccess ? new Set() : null;
    const accountCounts = new Map([[null,counters()]]);
    const stageCounts = new Map(CRM_STAGES.map(key => [key,0]));
    const selectedDates = new Set(dates);
    const restored = [];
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
      sales.get(ownerId)[field] += n;
      totals[field] += n;
    }

    const today = dateInTimezone(at);
    const monday = shiftBusinessDate(today, -(new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7);
    const sortedDates = [...selectedDates].sort();
    const windows = sortedDates.map(date => dailyWindow(date, profile));
    const recordings = windows.length && sales.size ? windowRecordings(db, tenantKey, windows[0].start, windows.at(-1).end) : null;
    const contains = value => {
      const time = new Date(value).getTime();
      return windows.some(w => time >= w.start && time < w.end);
    };
    const batches = tables.has('confirmed_screenshot_batches') && sales.size ? Map.groupBy(
      boardScreenshotStats(db, tenantKey, windows, instantForDate(monday), at),
      b => b.customerId) : new Map();
    let legacyMetricsEnabled = ['intake_event_facts','account_health','redline_alerts'].some(t => tables.has(t));
    const cards = tables.has('customers') && sales.size ? storage.listCustomers({ ownerIds: authorizedIds }) : [];
    for (const { body: lead } of cards) {
      const owner = lead.owner?.id;
      if (!sales.has(owner) || !isMasterCustomer(lead) || (lead.tenantKey && lead.tenantKey !== tenantKey)) continue;
      const wecom = lead.wecom;
      const key = accountKey(wecom?.corpId,wecom?.memberId);
      customerAccounts.set(lead.id, { key, corpId: wecom?.corpId });
      add(key,owner,'customers');
      for (const event of lead.events ?? []) {
        if (event?.type !== 'wecom-restored' || event.revokedAt) continue;
        // 和日报一样按业务日窗口（含 22 点切日）归日。
        const instant = Date.parse(event.at), index = windows.findIndex(w => instant >= w.start && instant < w.end);
        const day = index >= 0 ? sortedDates[index] : null;
        if (day) restored.push([wecom?.corpId, wecom?.memberId, businessOwnerAt(lead, event.at), lead.id, day, event.at]);
      }
      const groups = batches.get(lead.id) ?? [];
      const batch = groups.find(b => b.corpId === wecom?.corpId);
      if (batch?.doneThisWeek) add(key,owner,'uploadWeekDone');
      const contactedBy = effectiveOwner(lead, recordings, contains, sales);
      if (contactedBy) add(key, contactedBy, 'effectiveComm');

      const crm = lead.crmV2;
      if (!crm) continue;
      legacyMetricsEnabled = true;
      const deleted = wecom?.removed && (!wecom.removedBy || wecom.removedBy === 'customer');
      if (!deleted && stageCounts.has(crm.stage)) stageCounts.set(crm.stage,stageCounts.get(crm.stage) + 1);
      if (selectedDates.has(crmBusinessDate(crm.firstContactAt))) add(key,owner,'firstContacted');
      const facts = crm.stage === 'new' && !crm.firstContactAt ? customerFactsCompact?.(lead) : null;
      const grade = sabcGradeView(crm,at);
      const { bucket } = actionBucket(crm,facts,{ now: at, grade });
      if (bucket === 'P0_URGENT') add(key,owner,'p0Urgent');
      if (bucket === 'P1_OVERDUE') add(key,owner,'p1Overdue');
      if (isPipelineProspect(lead, grade) && (!mobileAccess || mobileAccess.access(lead))) {
        saPipelineIds?.add(lead.id);
        add(key,owner,'saPipeline');
        if (bucket === 'P1_OVERDUE') add(key,owner,'saOverdue');
      }
      if (screenshotUploadStatus(lead,batch?.lastAt,at).suggested) add(key,owner,'uploadSuggested');
    }

    const customerPairs = [...accountCounts].filter(([key]) => key).map(([key,c]) => [...JSON.parse(key),c.customers]);
    const directory = tables.has('wecom_account_profiles') ? boardWecomDirectory(db,tenantKey,customerPairs,configuredCorps)
      : [...bindings, ...customerPairs.map(([corpId,userId,customerCount]) => ({ corpId,userId,customerCount,displayName: userId }))];
    const includeUnclaimed = fullDirectory && roster.length === people.length && (!allowed || allowed.size > 0);
    const visible = visibleAccounts(directory, sales, includeUnclaimed);
    const hasFacts = tables.has('intake_event_facts');
    if ((hasFacts || restored.length) && sales.size) {
      for (const r of intakeCounts(db,tenantKey,dates,ids,verified,restored,hasFacts)) {
        add(accountKey(r.corp_id,r.follow_userid),r.ownerId,r.deleted ? 'deletedByCustomer' : 'newCustomers',r.n);
      }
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
    return { ...totals, saPipelineIds, legacyMetricsEnabled, scopedToActor: true, allowedPersonIds: authorizedIds,
      allowedAccounts: [...visible.values()].map(a => ({ corpId: a.corpId, userid: a.userId })),
      accountHealthEnabled, riskyAccounts, redlineAlerts, byWecomAccount, bySales,
      stages: CRM_STAGES.filter(k => !['sleeping','lost'].includes(k)).map(key => ({
        key, label: stageLabels[key] ?? key, count: stageCounts.get(key) })),
      closed: { sleeping: stageCounts.get('sleeping'), lost: stageCounts.get('lost') },
      uploadByPerson: Object.fromEntries(bySales.map(p => [p.personId,{ suggested: p.uploadSuggested, weekDone: p.uploadWeekDone }])) };
  });
}
