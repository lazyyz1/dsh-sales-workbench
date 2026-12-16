export const otherDailyAccountId = 'WA-other';
const component = value => encodeURIComponent(value).replaceAll('-', '%2D');
export const dailyAccountId = (corp, user) => corp && user ? 'WA-' + component(corp) + '-' + component(user) : otherDailyAccountId;

export function ownershipPeriods(lead) {
  const entered = Date.parse(lead.enteredAt);
  const handoffs = (lead.events || []).flatMap(row => {
    const exact = Date.parse(row.handoffAt);
    const at = Number.isFinite(exact) ? exact : Date.parse(row.at);
    return row.type === 'handoff' && row.fromOwner?.id && Number.isFinite(at) ? [{ ...row, time: at }] : [];
  }).sort((a, b) => a.time - b.time);
  let start = entered;
  const periods = handoffs.map((row, index) => {
    const archived = lead.wecom?.createtime * 1000;
    const mayUseArchived = !row.handoffAt && index === handoffs.length - 1 && row.actor === '企业微信' &&
      row.toOwner?.id === lead.owner?.id && row.toOwner?.id === lead.wecomOwnerId && archived > start && archived <= row.time;
    const end = mayUseArchived ? archived : row.time;
    const period = { owner: row.fromOwner, start, end, isHandoff: index > 0 };
    start = end;
    return period;
  });
  const handoffAt = Date.parse(lead.handoffAt);
  if (!handoffs.length && Number.isFinite(handoffAt) && (!Number.isFinite(entered) || handoffAt > entered)) {
    periods.push({ owner: { id: lead.initialOwnerId }, start, end: handoffAt, isHandoff: false });
    start = handoffAt;
  }
  periods.push({ owner: lead.owner, start, end: Infinity, isHandoff: periods.length > 0 });
  return periods;
}

export function businessOwnerAt(lead, at) {
  const occurred = Date.parse(at);
  if (!Number.isFinite(occurred)) return null;
  return ownershipPeriods(lead).find(row => occurred < row.end)?.owner?.id ?? null;
}

// Preserve the actual work account on new activities. For an old row, use the
// account recorded at handoff or the original acquisition account when provable.
export function communicationMember(lead, ownerId, at) {
  const member = lead.wecom?.memberId;
  const atMs = Date.parse(at);
  const transfer = (lead.events || []).filter(e => e.type === 'handoff' && e.fromOwner?.id === ownerId &&
    e.fromMemberId && Date.parse(e.handoffAt || e.at) >= atMs)
    .sort((a,b) => Date.parse(a.handoffAt || a.at) - Date.parse(b.handoffAt || b.at))[0];
  if (transfer) return transfer.fromMemberId;
  if (ownerId && lead.initialOwnerId === ownerId && lead.owner?.id !== ownerId && lead.wecom?.addedMemberId)
    return lead.wecom.addedMemberId;
  return member;
}
