import { contactType } from '../../customer-fact-materials.mjs';
import { contactPolicy } from '../../customer-ai-context.mjs';
import { planPermission } from '../../plan-contact.mjs';

export function contactRestrictions(lead, rating, today) {
  const policy = contactPolicy(lead.contactRestriction);
  const formal = contactType(lead.contactRestriction);
  const blocked = plan => planPermission(lead, rating, { ...plan, day:today }).code;
  const fullDnd = lead.contactRestricted === true || lead.contactRestricted === 1 ||
    ['stop','全面禁联'].includes(lead.contactRestriction) || policy.stopped || formal === 'stop' ||
    blocked({ kind:'check', actionType:'internal_verify' }) === 'CONTACT_RESTRICTED';
  const textOnly = policy.calls || formal === 'textOnly' || lead.contactRestriction === 'textOnly';
  const contactRestricted = fullDnd || textOnly || Boolean(blocked({ kind:'call', channel:'phone' }) ||
    blocked({ kind:'message', channel:'wecom_text' }));
  return { contactRestricted, fullDnd, textOnly };
}
