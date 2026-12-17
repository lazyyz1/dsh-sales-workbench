export const queueLabels = { first: '待首联', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
export const manualQueueStates = new Set(['following', 'reactivate', 'closed']);

const retiredEvents = new Set(['first-response-confirmed', 'first-response-matched', 'followup-response-confirmed']);
export const visibleCustomerEvent = event => event && !retiredEvents.has(event.type);

export const isQuickNote = event => ['follow', 'attempt'].includes(event?.type) && ['note', 'paste'].includes(event.source);

// 评级的消息、上下文和缓存签名必须看到同一组事件。
export function withoutQuickNotes(lead) {
  return lead.events?.some(isQuickNote) ? { ...lead, events: lead.events.filter(event => !isQuickNote(event)) } : lead;
}

export function customerLifecycle(lead, firstOutgoingAt) {
  const contacted = Boolean(firstOutgoingAt || lead.firstFollowAt) || Number(lead.followStat?.outgoingCount) > 0 ||
    ['已首联', '已跟进'].includes(lead.stage) || Boolean(lead.events?.some(event => event.type === 'follow' && !event.revokedAt));
  const override = manualQueueStates.has(lead.queueOverride) ? lead.queueOverride : null;
  const queueStatus = override || (lead.stage === '已结束' ? 'closed' : contacted ? 'following' : 'first');
  const isClosed = queueStatus === 'closed';
  const crm = lead.crmV2;
  const rawPlan = crm?.terminalType === 'sleeping'
    ? { nextAt: crm.wakeAt || '', nextStep: crm.nextStep || '休眠到期，重新联系' }
    : crm && Object.hasOwn(crm, 'nextFollowAt')
      ? { nextAt: crm.nextFollowAt || '', nextStep: crm.nextStep || '' }
      : { nextAt: lead.nextAt || '', nextStep: lead.nextStep || '' };
  const terminal = ['won', 'lost'].includes(crm?.terminalType) || ['won', 'lost'].includes(crm?.stage);
  const activePlan = isClosed || terminal ? { nextAt: '', nextStep: '' } : rawPlan;
  const stage = queueStatus === 'following' && contacted ? '已跟进'
    : queueStatus === 'first' && !lead.owner ? lead.stage || '待分派' : queueLabels[queueStatus];
  return { queueStatus, isClosed, stage, activePlan, rawPlan };
}
