import { dateInTimezone, instantForDate, shiftBusinessDate } from '../business-clock.mjs';
import { computeActionBucket } from '../modules/shared/contracts.mjs';

export function collectSalesBoardV2Signals({ storage, tenantKey, at, dates, allowedPersonIds, scoped,
  accounts, reviewAllowed, canReviewOwner }) {
  if (!tenantKey || storage.readOnly && !storage.sqlite) return;
  return storage.read(db => {
    const tables = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
      AND name IN ('intake_event_facts','account_health','redline_alerts','customers')`).all().map(row => row.name));
    const hasCustomers = tables.delete('customers');
    if (!tables.size && (!hasCustomers || !db.prepare(`SELECT 1 FROM customers WHERE json_type(body,'$.crmV2')='object'
      AND (json_extract(body,'$.tenantKey') IS NULL OR json_extract(body,'$.tenantKey')=?) LIMIT 1`).get(tenantKey))) return;

    const allowed = allowedPersonIds == null ? null : new Set(allowedPersonIds);
    const people = accounts.members().filter(person => person.feishu_tenant === tenantKey && person.status === 'active' &&
      !person.sales_removed && (!allowed || allowed.has(person.id)) && scoped(person.id));
    const authorizedIds = new Set(people.map(person => person.id));
    const pairs = [];
    for (const person of people) {
      for (const binding of person.wecomAccounts ?? []) {
        if (binding.status === 'active' && binding.bindingStatus === 'verified')
          pairs.push([binding.corpId, binding.userId, person.id]);
      }
    }
    const result = { scopedToActor: true, allowedPersonIds: authorizedIds,
      allowedAccounts: pairs.map(([corpId, userid]) => ({ corpId, userid })),
      newCustomers: 0, deletedByCustomer: 0, p0Urgent: 0, p1Overdue: 0, saPipeline: 0,
      riskyAccounts: [], redlineOpen: 0, redlineAlerts: [] };
    if (!authorizedIds.size) return result;
    const ids = JSON.stringify([...authorizedIds]);
    const accountScope = `SELECT value->>0 AS corp,value->>1 AS userid,value->>2 AS person FROM json_each(?)`;
    if (tables.has('intake_event_facts')) {
      const counts = db.prepare(`WITH pairs AS (${accountScope}), events AS (
        SELECT DISTINCT corp_id,customer_id,business_date,event_type='deleted_by_customer' AS deleted
        FROM intake_event_facts WHERE tenant_key=? AND business_date IN (SELECT value FROM json_each(?))
          AND state_changed=1 AND event_type IN ('added','re_added','deleted_by_customer')
          AND (owner_id IN (SELECT value FROM json_each(?)) OR (corp_id,follow_userid) IN (SELECT corp,userid FROM pairs)))
        SELECT count(*) FILTER (WHERE NOT deleted) AS newCustomers,
          count(*) FILTER (WHERE deleted) AS deletedByCustomer FROM events`)
        .get(JSON.stringify(pairs), tenantKey, JSON.stringify(dates), ids);
      Object.assign(result, counts);
    }
    const todayEndMs = instantForDate(shiftBusinessDate(dateInTimezone(at), 1)) - 1;
    const cards = hasCustomers ? storage.listCustomers({ ownerIds: authorizedIds }) : [];
    for (const { body: lead } of cards) {
      const crmV2 = lead.crmV2;
      if (!crmV2 || lead.tenantKey && lead.tenantKey !== tenantKey) continue;
      const firstContacted = lead.firstContacted ?? crmV2.firstContacted ??
        Boolean(lead.firstFollowAt || lead.followStat?.outgoingCount > 0 ||
          ['contacting', 'proposal', 'appointed'].includes(crmV2.stage));
      const bucket = computeActionBucket({ crmV2, firstContacted, latestEvidence: lead.latestEvidence ?? crmV2.latestEvidence,
        nowMs: at, todayEndMs });
      if (bucket === 'P0_URGENT') result.p0Urgent++;
      if (bucket === 'P1_OVERDUE') result.p1Overdue++;
      if (!crmV2.terminalType && !lead.wecom?.removed && ['S', 'A'].includes(crmV2.sabcGrade)) result.saPipeline++;
    }
    if (tables.has('account_health') && pairs.length) {
      result.riskyAccounts = db.prepare(`WITH pairs AS (${accountScope})
        SELECT h.corp_id AS corpId,h.userid,h.status,p.person AS personId FROM pairs p
        JOIN account_health h ON h.corp_id=p.corp AND h.userid=p.userid WHERE h.status IN ('warning','danger')`)
        .all(JSON.stringify(pairs));
    }
    if (reviewAllowed === true && tables.has('redline_alerts')) {
      result.redlineAlerts = db.prepare(`SELECT owner_id AS ownerId,level,status FROM redline_alerts
        WHERE tenant_key=? AND status='open' AND owner_id IN (SELECT value FROM json_each(?))`)
        .all(tenantKey, ids).filter(row => canReviewOwner(row.ownerId));
      result.redlineOpen = result.redlineAlerts.length;
    }
    return result;
  });
}
