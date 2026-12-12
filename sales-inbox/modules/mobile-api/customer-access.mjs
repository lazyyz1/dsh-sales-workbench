import { isMasterCustomer } from '../../customer-master.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { canWriteOwner } from '../../platform/authorization.mjs';
import { recordView } from './view-audit.mjs';
import { customerTenant, missing, readOnly } from './shared.mjs';

const accountKey = (corp, user) => JSON.stringify([corp, user]);

// Customer data cannot register its own enterprise. Only directory records and workspace configuration can.
function directory(storage, tenant, configuredCorps) {
  return storage.read(db => {
    const corps = new Set(configuredCorps().filter(Boolean));
    const accounts = new Map();
    const rows = db.prepare(`SELECT a.corp_id, a.user_id, a.name, f.display_name
      FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
      LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
      WHERE p.feishu_tenant=? AND a.status='active'
      UNION ALL
      SELECT u.corp_id,u.user_id,u.name,f.display_name
      FROM unclaimed_wecom_accounts u LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
      WHERE u.tenant_key=? AND u.ignored=0 AND NOT EXISTS
        (SELECT 1 FROM employee_wecom_accounts a WHERE a.corp_id=u.corp_id AND a.user_id=u.user_id AND a.status='active')`).all(tenant, tenant);
    for (const row of rows) {
      corps.add(row.corp_id);
      accounts.set(accountKey(row.corp_id, row.user_id), row);
    }
    // Older unclaimed rows have no tenant_key. Accept them only inside an independently registered corp.
    const legacy = db.prepare(`SELECT u.corp_id,u.user_id,u.name,f.display_name
      FROM unclaimed_wecom_accounts u LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
      WHERE u.tenant_key IS NULL AND u.ignored=0 AND u.corp_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM employee_wecom_accounts a WHERE a.corp_id=u.corp_id AND a.user_id=u.user_id AND a.status='active')`);
    for (const row of legacy.all(JSON.stringify([...corps]))) accounts.set(accountKey(row.corp_id, row.user_id), row);
    return { corps, accounts };
  });
}

export function customerFlags({ canEdit, readOnly, access }) {
  return { canEdit, readOnly, access };
}

export function createCustomerAccess({ storage, configuredCorps = () => [], now = Date.now }) {
  function snapshot(identity) {
    const { session, actor } = identity;
    const tenant = identity.workspaceTenant();
    const { corps, accounts } = directory(storage, tenant, configuredCorps);
    const names = new Map(), tenants = new Map();
    function ownerTenantFor(id) {
      if (!tenants.has(id)) tenants.set(id, identity.ownerTenantFor?.(id));
      return tenants.get(id);
    }
    function ownerName(owner) {
      if (owner?.name || !owner?.id) return owner?.name ?? '';
      if (!names.has(owner.id)) names.set(owner.id, storage.read(db =>
        db.prepare('SELECT name FROM people WHERE id=? AND feishu_tenant=?').get(owner.id, tenant)?.name ?? ''));
      return names.get(owner.id);
    }
    function access(lead) {
      const corp = lead?.wecom?.corpId;
      if (!tenant || tenant !== actor.tenantId || !isMasterCustomer(lead) || !corp ||
          !corps.has(corp) || customerTenant(lead, ownerTenantFor) !== tenant) return null;
      const account = accounts.get(accountKey(corp, lead.wecom.memberId));
      const self = Boolean(actor.realActorId && lead.owner?.id === actor.realActorId);
      const writable = self && session.sessionKind !== 'boss_feishu' && canWriteOwner(actor, lead.owner.id);
      const canEdit = writable && Boolean(lead.crmV2);
      const screenshots = canEdit && Boolean(session.bindingId);
      return { writable, canEdit, readOnly: !canEdit, audited: !self, access: {
        relation: self ? 'owner' : 'colleague', readOnlyReason: !self ? 'not_owner' : canEdit ? null : 'restricted',
        ownerName: ownerName(lead.owner),
        wecomAccountName: account?.display_name || account?.name || lead.wecom.memberId || '',
        actions: { quickNote: canEdit, portrait: canEdit, crm: canEdit, uploadScreenshot: screenshots,
          confirmScreenshot: screenshots, uploadRecording: canEdit,
          coach: canEdit && !lead.wecom.removed && !lead.crmV2.contactRestricted,
          handoffSave: canEdit && lead.crmV2.terminalType === 'won' },
      } };
    }
    return { access };
  }

  function authorize(lead, identity) {
    const result = snapshot(identity).access(lead);
    if (!result) throw missing();
    if (result.canEdit) return;
    if (result.writable) {
      throw new RequestError(409, '客户数据还没升级，请稍后再试', { code: 'CRM_NOT_MIGRATED' });
    }
    throw Object.assign(readOnly(), { customerFlags: customerFlags(result) });
  }
  // Legacy team handlers operate on pre-CRM records too. They share the directory and ownership checks.
  function forTeam(actor, workspaceTenant, ownerTenantFor) {
    const identity = { actor, workspaceTenant, ownerTenantFor, session: { sessionKind: 'sales_pc' } };
    let scope;
    function access(lead) {
      scope ??= snapshot(identity);
      return scope.access(lead);
    }
    function requireCustomer(lead, write = false) {
      const result = write ? snapshot(identity).access(lead) : access(lead);
      if (!result) throw missing();
      if (write && !result.writable) {
        throw Object.assign(readOnly(), { customerFlags: customerFlags(result) });
      }
      return result;
    }
    function audit(lead, type = 'detail', resource = '') {
      const result = requireCustomer(lead);
      if (result.audited) storage.transaction(() => recordView(storage, identity, lead.id, result, type, resource, now()));
      return customerFlags(result);
    }
    return { access, requireCustomer, audit };
  }
  return { snapshot, authorize, forTeam };
}
