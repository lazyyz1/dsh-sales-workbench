import { randomUUID } from 'node:crypto';

export function handoffCustomer({ storage, lead, person, actor, reason, now = Date.now, publish, claimOwnerKey, handoffKind, serviceAccount, project = value => value }) {
  if (handoffKind !== undefined && !['account-inventory-claim', 'account-seat-reassign'].includes(handoffKind))
    throw new TypeError('Invalid handoff kind');
  const at = new Date(now()).toISOString();
  const eventId = 'handoff-' + randomUUID();
  const owner = { id: person.id, name: person.name };
  const updated = storage.updateCustomer(lead.id, raw => {
    const current = project(raw);
    const previousAccountOwner = handoffKind === 'account-seat-reassign' && !current.wecomOwnerId
      ? current.owner?.id : current.wecomOwnerId ?? current.owner?.id;
    const wecom = { ...current.wecom };
    if (serviceAccount) {
      wecom.addedMemberId ||= wecom.memberId;
      wecom.memberId = serviceAccount.userId;
      wecom.memberName = serviceAccount.name;
      delete wecom.transferReview;
    }
    return { ...current, owner,
      ...((claimOwnerKey || serviceAccount) && { archiveReview: { claimEventId:eventId, ownerId:person.id, at } }),
      initialOwnerId: current.initialOwnerId ?? current.owner?.id,
      ...(serviceAccount ? { wecom, wecomOwnerId:person.id } : current.wecom?.externalId && !current.wecom.local ? {
        wecomOwnerId: claimOwnerKey && claimOwnerKey === previousAccountOwner ? person.id : previousAccountOwner,
      } : {}),
      events: [{ id: eventId, type: 'handoff', at, actor: actor.name, employeeId: actor.id,
        ...(handoffKind && { handoffKind }),
        fromOwner: current.owner, toOwner: owner, text: '客户转交至 ' + owner.name,
        ...(current.wecom?.memberId && { fromMemberId: current.wecom.memberId }),
        ...(serviceAccount && { toMemberId:serviceAccount.userId, takeoverAt:serviceAccount.takeoverAt }),
        ...(reason && { reason }) }, ...(current.events || [])],
    };
  }).body;
  publish?.('sales.customer-transferred', eventId,
    { customerId: lead.id, fromOwner: lead.owner?.id, toOwner: person.id, realActorId: actor.id, at });
  return updated;
}

export function transferCustomerBatch({ storage, rows, person, actor, reason, now, publish, claimOwnerKey, handoffKind, project }) {
  return storage.transaction(() => {
    for (const { body } of rows) handoffCustomer({ storage, lead: body, person, actor, reason, now, publish, claimOwnerKey, handoffKind, project });
    return rows.length;
  });
}
