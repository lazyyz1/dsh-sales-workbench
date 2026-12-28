import { actorContext, can } from '../../platform/authorization.mjs';
import { matchesDesktopLogin } from '../../sales-accounts.mjs';
import { customerTransfers } from '../../customer-transfers.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { assertSalesTenant, missing, tenantForbidden } from '../mobile-api/shared.mjs';
import { pricingSourceGuardEnabled, privateReviewEnabled, privateReviewDraftsEnabled, reviewTacticsEnabled, reviewPlaybookEnabled } from '../merge/auto-filing-policy.mjs';
import { followupPool } from '../../followup-pool.mjs';
import { contactPolicy } from '../../customer-ai-context.mjs';
import { contactType } from '../../customer-fact-materials.mjs';
import { dateInTimezone, instantForDate } from '../../business-clock.mjs';
import { planInputs } from '../mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../mobile-api/followup-plan-logic.mjs';
import { digest } from './materials.mjs';

const forbidden = () => new RequestError(403,'仅限本人电脑销售会话',{ code:'MOBILE_SCOPE_FORBIDDEN' });

function bindingVersion(db, owner, session, bindingId) {
  const bindings = db.prepare(`SELECT id,corp_id,user_id,bound_at,is_primary FROM employee_wecom_accounts
    WHERE employee_id=? AND status='active' AND binding_status='verified'`).all(owner);
  if (!bindings.length && !bindingId && (!session || session.sessionKind === 'sales_pc')) return 'unbound';
  const binding = bindingId ? bindings.find(b => String(b.id) === String(bindingId)) :
    bindings.length === 1 ? bindings[0] : bindings.find(b => b.is_primary);
  if (!binding || session && (session.sessionKind !== 'sales_wecom' || session.corpId !== binding.corp_id ||
      session.userId !== binding.user_id)) throw forbidden();
  return binding.id + ':' + digest([owner,binding.corp_id,binding.user_id,binding.bound_at,binding.is_primary]);
}

export function futureOpenPlans(items, at, today) {
  return items.filter(item => item.state==='open' && (item.day>today ||
    (item.day===today && item.start && instantForDate(item.day,item.start)>at)));
}

export function futurePlans(db, tenant, lead, rating, at) {
  const today = dateInTimezone(at);
  const input = planInputs(db,tenant,[lead]).get(lead.id);
  const { items } = projectPlans({...input,rating},at,today);
  return futureOpenPlans(items, at, today);
}

export function createReviewAccess({ storage, accounts, customerAccess, workspaceTenant, ratingFor, contactView, sourceEnv, mobileAuth, now = Date.now }) {
  const ownerTenantFor = id => accounts.directory.get(id)?.feishu_tenant;
  function scope(db, customerId, personId, identity, bindingId) {
    const person = accounts.directory.get(personId);
    if (person?.status !== 'active' || person.sales_removed || person.roster_dismissed ||
        !person.feishu_tenant || person.feishu_tenant !== workspaceTenant() ||
        !accounts.officeRolesFor(person).sales) throw forbidden();
    // A binding-only revocation can preserve other mobile tickets but revokes desktop credentials.
    const credential = accounts.credentialEpoch(personId);
    if (!Number.isSafeInteger(credential) || !Number.isSafeInteger(person.sales_epoch)) throw forbidden();
    const session = identity?.session;
    if (session && (session.credentialEpoch !== accounts.credentialEpoch(personId,{mobile:true}) || session.salesEpoch !== person.sales_epoch ||
        identity.actor.tenantId !== person.feishu_tenant)) throw forbidden();
    const lead = storage.getCustomer(customerId)?.body;
    if (!lead || lead.owner?.id !== personId || lead.wecom?.removed) throw forbidden();
    // Background triggers and commits check current sales rights without issuing a ticket.
    const access = identity ? customerAccess.snapshot(identity) : customerAccess.forTeam(
      actorContext(personId,accounts.rolesFor(person),undefined,{ tenantId:person.feishu_tenant }),
      workspaceTenant,ownerTenantFor);
    if (!access.access(lead)?.canEdit) throw forbidden();
    const rating = ratingFor?.(lead);
    const view = contactView?.(lead);
    const manual = view?.fields.contact.manual ? view.fields.contact.value : '';
    const policy = contactPolicy(lead.contactRestriction,{value:manual,correction:view?.contactCorrection});
    if (isContactRestricted(lead,rating) || view?.controls.permission?.kind==='stop' ||
        (!rating?.active?.restriction?.allowance && (policy.stopped || contactType(lead.contactRestriction)==='stop' ||
          contactType(manual)==='stop' || lead.grade==='D' || rating?.legacy?.grade==='D')))
      throw new RequestError(409,'客户已设勿扰',{code:'CONTACT_RESTRICTED'});
    if (!followupPool(storage)(lead) || lead.queueOverride === 'closed' || lead.stage === '已结束' || lead.crmV2.terminalType ||
        ['won','lost'].includes(lead.crmV2.stage)) throw missing();
    // 旧承诺守卫或不同核价模式的回执不能被本人卡、隔夜卡复用。
    const mode = '2:' + (pricingSourceGuardEnabled(sourceEnv) ? 'official:' : 'legacy:') +
      (privateReviewDraftsEnabled(sourceEnv,personId) ? 'drafts' : 'review') +
      (reviewTacticsEnabled(sourceEnv,personId) ? ':tactics' : '') +
      (reviewPlaybookEnabled(sourceEnv,personId) ? ':playbook-v1' : '');
    const limits = [lead.contactRestriction,lead.crmV2.nextFollowAt,manual,view?.contactCorrection,
      view?.controls.channel,view?.controls.visit,view?.controls.permission,
      rating?.canProactiveOutreach===false,rating?.globalStop,
      ...(rating?.items ?? []).map(item => [item.id,item.name,item.permittedOutreach,item.restriction])];
    const plans = futurePlans(db,person.feishu_tenant,lead,rating,now());
    if (plans.length) limits.push(plans.map(item=>[item.id,item.version,item.day,item.start,item.end,
      ...(mode.includes(':playbook-v1') ? [item.purchaseId] : [])]));
    return { lead, rating, plans, hasFuturePlan:plans.length>0, fields:{
      tenant_key:person.feishu_tenant, corp_id:lead.wecom.corpId, owner_person_id:personId,
      creator_person_id:personId, employment_epoch:JSON.stringify([person.sales_epoch, credential]),
      customer_id:customerId, owner_relation_version:digest([personId,customerTransfers(lead)]),
      binding_version:bindingVersion(db,personId,session,bindingId),
      purchase_id:rating?.active?.id ?? '', prompt_version:'1',
      rule_version:limits.some(Boolean) ? mode + ':' + digest(limits) : mode, knowledge_version:'1',
    } };
  }
  function desktopIdentity(request) {
    const identity = mobileAuth(request);
    const { actor, person, session } = identity;
    actor.assertCurrent();
    assertSalesTenant(identity,tenantForbidden);
    if (session.origin !== 'pc' || !session.pcSessionKey || actor.boardSummaryOnly || session.boardSummaryOnly ||
        !(session.sessionKind === 'sales_pc' && !session.bindingId || session.sessionKind === 'sales_wecom' && session.bindingId) ||
        !matchesDesktopLogin(request.headers.get('cookie'),session) ||
        !person?.id || actor.realActorId !== person.id || person.feishu_tenant !== actor.tenantId ||
        !can(actor,'customers:read') || !can(actor,'customers:write')) throw forbidden();
    return identity;
  }
  function desktop(db, request, customerId) {
    const identity = desktopIdentity(request);
    const { person, session } = identity;
    if (!privateReviewEnabled(sourceEnv,person.id)) throw missing();
    return scope(db,customerId,person.id,identity,session.bindingId);
  }
  function forCommit(db,row) {
    if (!privateReviewEnabled(sourceEnv,row.owner_person_id)) throw missing();
    const expectedBindingId = row.binding_version === 'unbound' ? null : row.binding_version.split(':')[0];
    return scope(db,row.customer_id,row.owner_person_id,null,expectedBindingId);
  }
  return { desktop, desktopIdentity, scope, forCommit, forTrigger:(db,t) => scope(db,t.customerId,t.ownerId,null,t.bindingId) };
}
