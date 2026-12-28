import { invalid } from '../../mobile-api/shared.mjs';

const text = maxLength => ({ type:'string', minLength:1, maxLength });
const choice = (...values) => ({ type:'string', enum:values });

export const directivesDraft = {
  id:'directives.draft.v1', modelToolName:'directives_draft_v1', department:'directives',
  kind:'draft', permission:'boss:board', sensitivity:'directive_draft', metricVersion:'directives-draft-v1',
  title:'拟定交办草稿',
  description:'只生成待老板确认的草稿，不通知执行人。本轮先查在职销售名录，涉及客户先检索该销售主责客户并带上客户引用。内部核查禁止传渠道。全面勿扰只可内部核查。',
  inputSchema:{ type:'object', additionalProperties:false,
    required:['assigneePersonId','actionType','title','instruction'], properties:{
      department:{ ...choice('sales'), default:'sales' }, assigneePersonId:text(128),
      actionType:choice('internal_check','customer_followup'), channel:choice('wechat','phone','any'),
      title:text(120), instruction:text(2000), priority:choice('normal','high'),
      dueAt:{ type:'integer', minimum:1, maximum:8640000000000000, description:'截止时间，Unix 毫秒' },
      contextKind:choice('sales.customer'), contextId:text(128),
    } },
  execute({ actor, args, turn }) {
    const { lease, results, directiveBus, draftCalls } = turn;
    const { assigneePersonId, contextKind, contextId, actionType, channel } = args;
    const found = (id, key, match) => results.some(r => r.toolId === id && r.data[key].some(match));
    if (!found('sales.roster.v1','members', p => p.personId === assigneePersonId) ||
        (actionType === 'internal_check' && channel) || !!contextId !== !!contextKind ||
        (!contextId && found('sales.customers.search.v1','items',
          row => row.ownerPersonId === assigneePersonId && row.fullDnd)) ||
        (contextId && !found('sales.customers.search.v1','items',
          row => row.customerId === contextId && row.ownerPersonId === assigneePersonId)) ||
        (turn.blockedCustomer && (contextId !== turn.blockedCustomer || actionType !== 'internal_check')))
      throw invalid();
    const { directive } = directiveBus.createDraft(actor, { ...args, conversationId:lease.conversationId,
      idempotencyKey:'brain-draft:' + lease.requestId + ':' + draftCalls }, lease);
    turn.drafts.push(directive);
    // Do not send the draft body, links, or any idempotency or confirmation data to the model.
    return { status:'ok', asOf:new Date(directive.createdAt).toISOString(), coverage:{ directives:'ok' },
      data:{ status:'draft', fullDnd:!!directive.restrictionSnapshot?.fullDnd }, caveats:[] };
  },
};
