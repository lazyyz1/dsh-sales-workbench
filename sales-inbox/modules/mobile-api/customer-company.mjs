import { isManualCustomer, isMasterCustomer, validWeComId, weComCustomerId } from '../../customer-keys.mjs';

const accountKey = (corp, user) => JSON.stringify([corp, user]);

// One snapshot for live access, reporting and offline audits. No route handlers
// or report dependencies here: importing a report must not initialize the CRM.
export function customerCompany(db, tenant, configuredCorps, actorTenant, lookupOwnerTenant) {
  const verified = new Set(configuredCorps.filter(Boolean));
  const corps = new Set(verified);
  const accounts = new Map();
  const conflicts = new Set(db.prepare(`SELECT a.corp_id FROM employee_wecom_accounts a
    JOIN people p ON p.id=a.employee_id WHERE a.status='active' AND p.feishu_tenant<>?
    UNION SELECT corp_id FROM unclaimed_wecom_accounts WHERE tenant_key<>? AND ignored=0`)
    .all(tenant, tenant).map(row => row.corp_id));
  const rows = db.prepare(`SELECT a.corp_id, a.user_id, a.name, f.display_name, NULL AS owner_key, a.binding_status
    FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
    LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
    WHERE p.feishu_tenant=? AND a.status='active'
    UNION ALL
    SELECT u.corp_id,u.user_id,u.name,f.display_name,u.owner_key,NULL
    FROM unclaimed_wecom_accounts u LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
    WHERE u.tenant_key=? AND u.ignored=0 AND NOT EXISTS
      (SELECT 1 FROM employee_wecom_accounts a WHERE a.corp_id=u.corp_id AND a.user_id=u.user_id AND a.status='active')`).all(tenant, tenant);
  for (const row of rows) {
    corps.add(row.corp_id);
    if (row.binding_status === 'verified') verified.add(row.corp_id);
    accounts.set(accountKey(row.corp_id, row.user_id), row);
  }
  // Older unclaimed rows have no tenant_key. Accept them only inside an independently registered corp.
  const legacy = db.prepare(`SELECT u.corp_id,u.user_id,u.name,f.display_name,u.owner_key
    FROM unclaimed_wecom_accounts u LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
    WHERE u.tenant_key IS NULL AND u.ignored=0 AND u.corp_id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM employee_wecom_accounts a WHERE a.corp_id=u.corp_id AND a.user_id=u.user_id AND a.status='active')`);
  for (const row of legacy.all(JSON.stringify([...corps]))) accounts.set(accountKey(row.corp_id, row.user_id), row);

  const tenants = new Map();
  function ownerTenantFor(id) {
    if (!tenants.has(id)) tenants.set(id, lookupOwnerTenant?.(id));
    return tenants.get(id);
  }
  // The offline audit calls the same proof as live reads. A proposed repair never mutates the card.
  function companyProof(lead) {
    const corp = lead?.wecom?.corpId;
    const review = reason => ({ decision: 'review', reason });
    if (!tenant || tenant !== actorTenant) return review('workspace_mismatch');
    if (isManualCustomer(lead)) {
      if (lead.tenantKey !== tenant) return review('tenant_conflict');
      if (!lead.owner?.id || ownerTenantFor(lead.owner.id) !== tenant) return review('owner_tenant_conflict');
      return { decision: 'keep', reason: 'manual_customer' };
    }
    if (!isMasterCustomer(lead) || !corp || !corps.has(corp)) return review('unverified_company');
    if (lead.tenantKey != null && lead.tenantKey !== tenant) return review('tenant_conflict');
    const owner = lead.owner?.id;
    const ownerTenant = owner && ownerTenantFor(owner);
    if (ownerTenant && ownerTenant !== tenant) return review('owner_tenant_conflict');
    if (lead.tenantKey === tenant || ownerTenant === tenant)
      return { decision: 'keep', reason: lead.tenantKey ? 'explicit_tenant' : 'employee_tenant' };

    // Legacy queue slots prove company membership only with independent enterprise evidence.
    if (conflicts.has(corp)) return review('ambiguous_company');
    if (!verified.has(corp)) return review('unverified_company');
    const { externalId, memberId } = lead.wecom;
    if (![corp, externalId, memberId].every(validWeComId) || weComCustomerId(corp, externalId) !== lead.id)
      return review('invalid_source');
    const slot = accounts.get(accountKey(corp, memberId));
    if (!slot) return review('missing_member');
    if (!owner || owner !== slot.owner_key) return review('owner_conflict');
    return { decision: 'propose', reason: 'verified_queue' };
  }
  return { companyProof, accountFor: (corp, member) => accounts.get(accountKey(corp, member)) };
}
