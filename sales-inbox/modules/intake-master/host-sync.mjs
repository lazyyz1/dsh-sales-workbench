import { requireIntakeRunning } from './rollback.mjs';
import { ensureIntakeFacts, recordIntakeFact } from './facts.mjs';
import { createIntakeConsumer } from './consumer.mjs';

const losses = new Set(['deleted_by_customer', 'deleted_by_staff', 'transfer_deleted']);

export function createIntakeHostSync({ storage, fetchEvents, resolveOwner, deals, accountHealth, tenantKey, configuredCorps,
  now = Date.now, limit = 200, replayOnly = false, onError = error => process.emitWarning(error) }) {
  const runTransaction = work => storage.transaction(() => storage.read(work));
  runTransaction(db => { requireIntakeRunning(db); ensureIntakeFacts(db); });
  const consumer = createIntakeConsumer({ readDb: work => storage.read(work), runTransaction, fetchEvents, limit, now,
    strictContinuity: true, replayOnly });
  function applyEvent(event, db) {
    const { corpId, customerId, externalId, followUserId, followNameSnapshot, type } = event;
    const tenant = typeof tenantKey === 'function' ? tenantKey() :
      tenantKey ?? storage.readFile?.('sales-feishu-company.json', null)?.tenantKey;
    if (!tenant || (event.tenantKey && event.tenantKey !== tenant)) throw new Error('Invalid intake tenant');
    if (configuredCorps && !configuredCorps().includes(corpId)) throw new Error('Invalid intake enterprise');
    if (event.ownerUserid && event.ownerUserid !== followUserId) throw new Error('Invalid intake member');
    if (!replayOnly && event.eventVersion == null)
      throw new Error('Unversioned M1 feed: upgrade the source before advancing the live cursor');
    const lead = storage.getCustomer(customerId)?.body;
    if (lead && ((lead.tenantKey && lead.tenantKey !== tenant) || (lead.wecom?.corpId && lead.wecom.corpId !== corpId) ||
        (lead.wecom?.externalId && lead.wecom.externalId !== externalId))) throw new Error('Intake customer tenant mismatch');
    if (replayOnly || event.eventVersion !== 2) {
      // Pre-upgrade events describe history, not actions to apply to today's CRM.
      // Do not resolve a live queue slot, edit a card or trigger account alerts.
      recordIntakeFact(db, tenant, event, '', new Date(now()).toISOString(), true);
      return;
    }
    const userId = followUserId;
    const owner = resolveOwner(corpId, userId, followNameSnapshot || userId);
    if (!owner?.id) throw new Error('Unresolved intake owner');
    const changed = event.stateChanged === true;
    if (!recordIntakeFact(db, tenant, event, owner.id, new Date(now()).toISOString())) return;
    const health = accountHealth?.recordEvent(event, { db });
    if (typeof health?.then === 'function') {
      Promise.resolve(health).catch(onError);
      throw new TypeError('Account health event writes must be synchronous');
    }
    const added = type === 'added' || type === 're_added';
    const otherPrimary = event.primaryOwnerUserid && event.primaryOwnerUserid !== userId;
    if (!lead) {
      if (!changed || !added) return;
      const primary = otherPrimary ? resolveOwner(corpId, event.primaryOwnerUserid, event.primaryOwnerUserid) : owner;
      storage.insertCustomer({ id: customerId, tenantKey: tenant, owner: { id: primary.id, name: primary.name },
        name: event.customerName || externalId, source: '企微客户联系', enteredAt: event.enteredAt || event.occurredAt,
        stage: '待首联', events: [], wecom: { corpId, externalId, memberId: event.primaryOwnerUserid || userId,
          ...(primary.takeoverId && {takeoverId:primary.takeoverId}),
          ...(primary.pausedBindingId && {pausedBindingId:primary.pausedBindingId}),
          memberName: otherPrimary ? primary.name : followNameSnapshot || owner.name, state: event.stateCode,
          addedMemberId: followUserId, addWay: event.timeProvisional ? null : event.addWay ?? null, removed: false } });
      return;
    }
    const wecom = { ...lead.wecom, corpId, externalId };
    const latest = Math.max(Date.parse(lead.enteredAt) || 0, Date.parse(wecom.intakeChangedAt) || 0,
      ...(lead.events ?? []).filter(e => e.type === 'handoff').map(e => Date.parse(e.at) || 0));
    if (changed && Date.parse(added ? event.enteredAt || event.occurredAt : event.occurredAt) < latest) return;
    let name = lead.name, nextOwner = lead.owner;
    const protectedWon = () => lead.crmV2?.terminalType === 'won' || Boolean(deals?.latestConfirmed?.(lead.id));
    const metadataOnly = !changed || type === 'profile_updated';
    if (metadataOnly || added && protectedWon()) {
      if (metadataOnly && (!name || name === externalId) && event.customerName) name = event.customerName;
      if ((!wecom.memberId || wecom.memberId === userId) && (!wecom.memberName || wecom.memberName === userId))
        wecom.memberName = followNameSnapshot || wecom.memberName;
      if (wecom.addedMemberId === userId && event.relationEpoch === 1) wecom.state ||= event.stateCode;
    } else if (type === 'owner_changed') {
      // M1 chooses a primary follower, not a CRM owner. Only an independent
      // transfer receipt can authorize a handoff.
      if (!event.previousOwnerUserid || event.previousOwnerUserid !== wecom.memberId || userId === wecom.memberId) return;
      wecom.transferReview = { from:wecom.memberId, to:userId,
        reason:event.otherActiveFollowers > 0 ? 'multiple' : 'unverified' };
    } else if (added) {
      if (!name || name === externalId) name = event.customerName || name;
      if (!otherPrimary && !nextOwner?.id) {
        nextOwner = { id: owner.id, name: owner.name };
        Object.assign(wecom, { memberId: userId, memberName: followNameSnapshot || owner.name });
      }
      if (type === 're_added') {
        wecom.removed = false;
        delete wecom.removedAt;
        delete wecom.removedBy;
      }
    } else if (losses.has(type) && event.otherActiveFollowers === 0 && !protectedWon()) {
      Object.assign(wecom, { removed: true, removedAt: event.occurredAt,
        removedBy: type === 'deleted_by_customer' ? 'customer' : type === 'deleted_by_staff' ? 'staff' : 'transfer' });
    } else return;
    if (!metadataOnly && !added) wecom.intakeChangedAt = event.occurredAt;
    const next = { ...lead, name, owner: nextOwner, wecom };
    if (JSON.stringify(next) !== JSON.stringify(lead)) storage.updateCustomer(customerId, () => next);
  }
  async function syncOnce() {
    const state = await consumer.pollOnce({ applyEvent });
    storage.read(requireIntakeRunning);
    if (!replayOnly) await Promise.resolve().then(() => accountHealth?.retryPendingAlerts?.()).catch(onError);
    return state;
  }
  return { syncOnce };
}

export function intakeEventsFetcher({ eventsUrl, internalToken }, fetchImpl) {
  return async ({ afterSeq, checkpointSeq, limit }) => {
    const url = new URL(eventsUrl);
    for (const [key, value] of Object.entries({ after_seq: afterSeq, checkpoint_seq: checkpointSeq,
      limit, include_profile_updates: 1 })) url.searchParams.set(key, value);
    const response = await fetchImpl(url, { headers: { 'x-intake-token': internalToken }, redirect: 'error',
      signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Intake events HTTP ' + response.status);
    return response.json();
  };
}
