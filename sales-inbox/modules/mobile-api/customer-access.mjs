import { isManualCustomer } from '../../customer-keys.mjs';
import { customerCompany } from './customer-company.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { can, canWriteOwner } from '../../platform/authorization.mjs';
import { recordView } from './view-audit.mjs';
import { missing, readOnly } from './shared.mjs';

export function customerFlags({ canEdit, readOnly, access }) {
  return { canEdit, readOnly, access };
}

export function createCustomerAccess({ storage, configuredCorps = () => [], explicitBoss = () => false, now = Date.now }) {
  function snapshot(identity) {
    const { session, actor } = identity;
    const tenant = identity.workspaceTenant();
    const { companyProof, accountFor } = storage.read(db => customerCompany(db, tenant, configuredCorps(),
      actor.tenantId, id => identity.ownerTenantFor?.(id)));
    const names = new Map();
    function ownerName(owner) {
      if (owner?.name || !owner?.id) return owner?.name ?? '';
      if (!names.has(owner.id)) names.set(owner.id, storage.read(db =>
        db.prepare('SELECT name FROM people WHERE id=? AND feishu_tenant=?').get(owner.id, tenant)?.name ?? ''));
      return names.get(owner.id);
    }
    function access(lead) {
      if (!actor.realActorId || !can(actor, 'customers:read')) return null;
      const proof = companyProof(lead);
      // Historical proposals stay offline until explicitly approved and applied.
      if (proof.decision !== 'keep') return null;
      const corp = lead.wecom?.corpId;
      const account = accountFor(corp, lead.wecom?.memberId);
      const self = account?.owner_key !== actor.realActorId && lead.owner?.id === actor.realActorId;
      const writable = self && session.sessionKind !== 'boss_feishu' && canWriteOwner(actor, lead.owner.id);
      const canEdit = writable && Boolean(lead.crmV2);
      const screenshots = canEdit && Boolean(session.bindingId);
      return { financial:self || explicitBoss(actor.realActorId), writable, canEdit, readOnly: !canEdit, audited: !self, access: {
        relation: self ? 'owner' : 'colleague', readOnlyReason: !self ? 'not_owner' : canEdit ? null : 'restricted',
        ownerName: ownerName(lead.owner),
        wecomAccountName: account?.display_name || account?.name || lead.wecom?.memberId || '',
        actions: { deleteManualCustomer: Boolean(canEdit && isManualCustomer(lead)), quickNote: canEdit, portrait: canEdit, crm: canEdit, uploadScreenshot: screenshots,
          confirmScreenshot: screenshots, uploadRecording: canEdit,
          coach: canEdit && !lead.wecom?.removed && !lead.crmV2.contactRestricted,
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

  function authorize(lead, identity, operation) {
    const result = snapshot(identity).access(lead);
    if (!result) throw missing();
    if (result.canEdit) return;
    if (result.writable) {
      // 处置独立存表，不写客户 CRM，未迁移客户仍须通过本人写权核验。
      if (operation === '/disposition') return;
      // 旧卡只通过主责核验，交给删除入口明确拒绝其来源。
      if (operation === 'deleteManualCustomer' && !isManualCustomer(lead)) return;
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
