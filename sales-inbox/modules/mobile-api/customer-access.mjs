import { isMasterCustomer } from '../../customer-master.mjs';
import { can, canReadOwner, canWriteOwner } from '../../platform/authorization.mjs';
import { customerTenant, inScope, missing, readOnly, readOnlyFlags } from './shared.mjs';

const accountKey = (corp, user) => JSON.stringify([corp, user]);

// Customer data cannot register its own enterprise. Only directory records and workspace configuration can.
function directory(storage, tenant, configuredCorps) {
  return storage.read(db => {
    const corps = new Set(configuredCorps().filter(Boolean));
    const accounts = new Map();
    const rows = db.prepare(`SELECT a.corp_id, a.user_id, a.name, f.display_name, f.deputy_id, f.deputy_until
      FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
      LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
      WHERE p.feishu_tenant=? AND a.status='active'
      UNION ALL
      SELECT u.corp_id,u.user_id,u.name,f.display_name,f.deputy_id,f.deputy_until
      FROM unclaimed_wecom_accounts u LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
      WHERE u.tenant_key=? AND u.ignored=0 AND NOT EXISTS
        (SELECT 1 FROM employee_wecom_accounts a WHERE a.corp_id=u.corp_id AND a.user_id=u.user_id AND a.status='active')`).all(tenant, tenant);
    for (const row of rows) {
      corps.add(row.corp_id);
      accounts.set(accountKey(row.corp_id, row.user_id), row);
    }
    // Older unclaimed rows have no tenant_key. Accept them only inside an independently registered corp.
    const legacy = db.prepare(`SELECT u.corp_id,u.user_id,u.name,f.display_name,f.deputy_id,f.deputy_until
      FROM unclaimed_wecom_accounts u LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
      WHERE u.tenant_key IS NULL AND u.ignored=0 AND u.corp_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM employee_wecom_accounts a WHERE a.corp_id=u.corp_id AND a.user_id=u.user_id AND a.status='active')`);
    for (const row of legacy.all(JSON.stringify([...corps]))) accounts.set(accountKey(row.corp_id, row.user_id), row);
    return { corps, accounts };
  });
}

export function createCustomerAccess({ storage, configuredCorps = () => [], viewers = () => process.env.DSH_SALES_READONLY_VIEWERS, now = Date.now }) {
  function listed(actor) {
    const allow = (viewers() ?? '').split(',').map(s => s.trim());
    return allow.includes('*') || allow.includes(actor.realActorId);
  }
  function enabled({ actor, session }) {
    return listed(actor) && can(actor, 'customers:read') &&
      (session.sessionKind === 'boss_feishu' || ['sales_pc', 'sales_wecom'].includes(session.sessionKind) && ['ALL', 'TEAM'].includes(actor.dataScope));
  }
  function snapshot(identity) {
    const { session, actor } = identity;
    const tenant = identity.workspaceTenant();
    const { corps, accounts } = directory(storage, tenant, configuredCorps);
    const viewer = enabled(identity);
    const at = now();
    const deputyEnabled = listed(actor) && session.sessionKind === 'sales_wecom';
    const isDeputy = account => deputyEnabled && account?.deputy_id === actor.realActorId && Date.parse(account.deputy_until) > at;
    const hasDeputies = deputyEnabled && [...accounts.values()].some(isDeputy);
    function access(lead) {
      const corp = lead?.wecom?.corpId;
      if (!tenant || tenant !== actor.tenantId || !isMasterCustomer(lead) || !corp ||
          customerTenant(lead, identity.ownerTenantFor) !== tenant) return null;
      const account = accounts.get(accountKey(corp, lead.wecom.memberId));
      const self = lead.owner?.id === actor.realActorId;
      const deputy = isDeputy(account);
      const ordinary = session.sessionKind === 'sales_wecom' && corp === session.corpId;
      const legacyRead = ordinary && canReadOwner(actor, lead.owner?.id);
      const mayRead = viewer ? corps.has(corp) : legacyRead || (deputy && can(actor, 'customers:read'));
      if (!mayRead) return null;
      const canEdit = session.sessionKind !== 'boss_feishu' && (self || deputy) && can(actor, 'customers:write');
      return { canEdit, readOnly: !canEdit, audited: viewer && !self && !deputy,
        wecomAccountName: account?.display_name || account?.name || lead.wecom.memberId || '' };
    }
    return { viewer, hasDeputies, access };
  }
  function authorize(lead, identity, mutation) {
    const scope = snapshot(identity);
    const result = scope.access(lead);
    if (result?.canEdit) return;
    if (mutation === '/portrait') {
      if (!result) throw missing();
      // Explicit read-only viewers keep that restriction even when their role has ALL scope.
      if (!scope.viewer && identity.session.sessionKind === 'sales_wecom' &&
          (identity.actor.scopeOf?.('customers:write') ?? identity.actor.dataScope) === 'ALL' &&
          canWriteOwner(identity.actor, lead.owner?.id)) return;
      throw Object.assign(readOnly(), { customerFlags: readOnlyFlags });
    }
    if (mutation === '/recordings' || scope.viewer || identity.session.sessionKind !== 'sales_wecom') {
      if (result) throw Object.assign(readOnly(), { customerFlags: readOnlyFlags });
      throw missing();
    }
    // Keep the pre-rollout TEAM/ALL write rules for sessions outside the allowlist.
    if (['/quick-note', '/crm'].includes(mutation) && inScope(lead, identity, () => true) &&
        lead.owner?.id !== identity.actor.realActorId) throw readOnly();
    if (!inScope(lead, identity, canWriteOwner)) throw missing();
  }
  return { listed, enabled, snapshot, authorize };
}

