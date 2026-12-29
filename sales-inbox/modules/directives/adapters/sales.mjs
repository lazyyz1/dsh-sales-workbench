import { resolveSalesDrilldown } from '../../shared/drilldowns.mjs';
import { dateInTimezone } from '../../../business-clock.mjs';
import { RequestError } from '../../../core/request-error.mjs';
import { followupPool } from '../../../followup-pool.mjs';
import { channelLimited, explicitPlanLimit, planPermission } from '../../../plan-contact.mjs';
import { purchaseProjection } from '../../../purchase-grading.mjs';
import { label, maskedIdentity } from '../../brain/tools/sales-roster.mjs';
import { customerCompany } from '../../mobile-api/customer-company.mjs';
import { invalid } from '../../mobile-api/shared.mjs';
import { contactRestrictions } from '../../shared/contact-restrictions.mjs';

const contextError = () => new RequestError(409, '客户或购买事项已变化，请核对主责和跟进范围', { code:'DIRECTIVE_CONTEXT_INVALID' });
const channelError = () => new RequestError(409, '该交办不符合客户联系限制', { code:'DIRECTIVE_CHANNEL_BLOCKED' });
const drilldown = ref => resolveSalesDrilldown({ target:'sales.customer', ref }, 'sales');

export function buildActionLinks({ id, actionType, contextId, status }) {
  const key = encodeURIComponent(id);
  const links = { desktopHref:'/sales/team?directive=' + key, mobileHref:'/sales/m/#directives/' + key };
  if (actionType === 'customer_followup' && contextId && status !== 'cancelled' && status !== 'completed')
    links.customer = drilldown(contextId);
  return links;
}

export function eligibleAssignees(accounts, tenantKey) {
  return accounts.activeSalesMembers(tenantKey).filter(p => p.feishu_tenant === tenantKey && p.status === 'active' &&
    !p.sales_removed && !p.roster_dismissed && !p.placeholder && !p.id.startsWith('unclaimed-') && Number.isSafeInteger(p.sales_epoch));
}

export function createSalesAdapter({ storage, accounts, configuredCorps, customerAccess, now }) {
  function validateAssignee(db, tenantKey, id) {
    const person = eligibleAssignees(accounts, tenantKey).find(p => p.id === id);
    if (!person)
      throw new RequestError(409, '执行人已无当前销售资格', { code:'DIRECTIVE_ASSIGNEE_INVALID' });
    return { id, salesEpoch:person.sales_epoch };
  }

  function validateContext(db, tenantKey, assignee, kind, id, actionType, channel, input = {}, identity, snapshot = {}) {
    const internal = actionType === 'internal_check';
    const title = [input.title,input.instruction].join(' ');
    // An internal task may never encode a call/outreach action, even on an unrestricted account.
    if (internal && channel != null) throw invalid();
    if (internal && planPermission({}, null, { title, kind:'check', actionType:'internal_verify' }).code) throw channelError();
    if (kind == null && id == null && input.purchaseItemId == null) return { label:null, restrictionSnapshot:null };
    if (kind !== 'sales.customer' || !id || !drilldown(id)) throw contextError();
    // Reuse only within this synchronous snapshot, never across requests or grants.
    snapshot.customers ??= db.prepare('SELECT body FROM customers WHERE id=? AND owner_id=?');
    snapshot.inPool ??= followupPool(storage);
    const row = snapshot.customers.get(id, assignee);
    const lead = row && JSON.parse(row.body);
    if (!lead || lead.id !== id || lead.owner?.id !== assignee || lead.deleted || lead.deletedAt != null ||
        lead.wecom?.removed || !snapshot.inPool(lead)) throw contextError();
    if (identity) {
      snapshot.access ??= customerAccess.snapshot(identity);
      if (!snapshot.access.access(lead)?.writable) throw contextError();
    } else {
      const company = customerCompany(db, tenantKey, configuredCorps(), tenantKey, key => accounts.directory.get(key)?.feishu_tenant);
      if (company.companyProof(lead).decision !== 'keep') throw contextError();
    }
    const today = dateInTimezone(now());
    snapshot.gradeSuggestions ??= db.prepare("SELECT body FROM documents WHERE namespace='sales-grade-suggestions' AND key=?");
    const saved = snapshot.gradeSuggestions.get(id);
    const rating = purchaseProjection(lead, saved && JSON.parse(saved.body), { today });
    const { fullDnd, textOnly, contactRestricted } = contactRestrictions(lead, rating, today);
    const history = input.status === 'cancelled' || input.status === 'completed';
    if (fullDnd && !internal && !history)
      throw new RequestError(409, '勿扰客户只能交办内部核查', { code:'DIRECTIVE_DND_BLOCKS_FOLLOWUP' });
    const purchaseId = input.purchaseItemId ?? null;
    const target = purchaseId === null ? rating.active : rating.items.find(item => item.id === purchaseId);
    if (!history && purchaseId && !target) throw contextError();
    const phoneBlocked = textOnly || channelLimited(lead, target);
    if (!internal && !history) {
      const limit = explicitPlanLimit(lead.contactRestriction);
      const channels = channel === 'phone' ? ['phone'] : channel === 'wechat' ? ['wecom_text'] : ['wecom_text','phone'];
      for (const medium of channels) {
        if (phoneBlocked && medium === 'phone') throw channelError();
        const result = planPermission(lead, rating, { title, purchaseId, actionType:'outreach',
          kind:medium === 'phone' ? 'call' : 'message', channel:medium, day:today },
          { textOnly:phoneBlocked, refused:limit.target ? [limit.target] : [] });
        if (result.code === 'CONTACT_CHANNEL_BLOCKED') throw channelError();
        if (result.code) throw contextError();
      }
    }
    const warnings = [];
    if (fullDnd) warnings.push({ code:'fullDnd', message:'全面勿扰，仅限内部核查，禁止对客联系。' });
    else if (phoneBlocked) warnings.push({ code:'textOnly', message:'客户拒绝电话，请仅使用许可的文字渠道。' });
    const rawCustomer = lead.displayName || lead.name;
    const customerLabel = label(lead.displayName) || label(lead.name);
    return { label:customerLabel, identityRedacted:customerLabel !== rawCustomer || maskedIdentity(customerLabel) || maskedIdentity(rawCustomer), restrictionSnapshot:{
      contactRestricted:contactRestricted || phoneBlocked, fullDnd, blockedChannels:fullDnd ? ['wechat','phone'] : phoneBlocked ? ['phone'] : [], warnings,
    } };
  }
  return { department:'sales', validateAssignee, validateContext, buildActionLinks };
}
