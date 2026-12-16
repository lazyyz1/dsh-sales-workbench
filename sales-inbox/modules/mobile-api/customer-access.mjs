import { isMasterCustomer } from '../../customer-master.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { can, canWriteOwner } from '../../platform/authorization.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { recordView } from './view-audit.mjs';
import { missing, readOnly } from './shared.mjs';

const accountKey = (corp, user) => JSON.stringify([corp, user]);

// Customer data cannot register its own enterprise. Only directory records and workspace configuration can.
function directory(storage, tenant, configuredCorps) {
  return storage.read(db => {
    const verified = new Set(configuredCorps().filter(Boolean));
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
    return { corps, accounts, verified, conflicts };
  });
}

export function customerFlags({ canEdit, readOnly, access }) {
  return { canEdit, readOnly, access };
}

export function createCustomerAccess({ storage, configuredCorps = () => [], now = Date.now }) {
  function snapshot(identity) {
    const { session, actor } = identity;
    const tenant = identity.workspaceTenant();
    const { corps, accounts, verified, conflicts } = directory(storage, tenant, configuredCorps);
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
    // The offline audit calls the same proof as live reads. A proposed repair never mutates the card.
    function companyProof(lead) {
      const corp = lead?.wecom?.corpId;
      const review = reason => ({ decision: 'review', reason });
      if (!tenant || tenant !== actor.tenantId) return review('workspace_mismatch');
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
    function access(lead) {
      if (!actor.realActorId || !can(actor, 'customers:read')) return null;
      const proof = companyProof(lead);
      // Historical proposals stay offline until explicitly approved and applied.
      if (proof.decision !== 'keep') return null;
      const corp = lead.wecom.corpId;
      const account = accounts.get(accountKey(corp, lead.wecom.memberId));
      const self = account?.owner_key !== actor.realActorId && lead.owner?.id === actor.realActorId;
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
    function viewed(lead, resource) {
      const result = access(lead);
      if (result?.audited) recordView(storage,identity,lead.id,result,'detail',resource,now());
      return result;
    }
    return { access, companyProof, viewed };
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
