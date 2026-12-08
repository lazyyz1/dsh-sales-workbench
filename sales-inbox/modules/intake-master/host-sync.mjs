import { dateInTimezone } from '../../business-clock.mjs';
import { createIntakeConsumer } from './consumer.mjs';

const losses = new Set(['deleted_by_customer', 'deleted_by_staff', 'transfer_deleted']);

export function createIntakeHostSync({ storage, fetchEvents, resolveOwner, deals, accountHealth, tenantKey,
  now = Date.now, limit = 200, onError = error => process.emitWarning(error) }) {
  const runTransaction = work => storage.transaction(() => storage.read(work));
  runTransaction(db => db.exec(`CREATE TABLE IF NOT EXISTS intake_event_facts (
    event_key TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    follow_userid TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', event_type TEXT NOT NULL,
    occurred_at TEXT NOT NULL, business_date TEXT NOT NULL, state_changed INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ief_tenant_date ON intake_event_facts(tenant_key,business_date,event_type);
  CREATE INDEX IF NOT EXISTS idx_ief_corp_user_date ON intake_event_facts(corp_id,follow_userid,business_date)`));
  const consumer = createIntakeConsumer({ readDb: work => storage.read(work), runTransaction, fetchEvents, limit, now });
  function applyEvent(event, db) {
    const { corpId, customerId, externalId, followUserId, followNameSnapshot, type } = event;
    const tenant = typeof tenantKey === 'function' ? tenantKey() :
      tenantKey ?? storage.readFile?.('sales-feishu-company.json', null)?.tenantKey ?? event.tenantKey;
    if (!tenant || (event.tenantKey && event.tenantKey !== tenant)) throw new Error('Invalid intake tenant');
    const userId = event.ownerUserid || followUserId;
    const owner = resolveOwner(corpId, userId, followNameSnapshot || userId);
    if (!owner?.id) throw new Error('Unresolved intake owner');
    const changed = event.stateChanged === true;
    db.prepare(`INSERT OR IGNORE INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,state_changed,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(event.eventKey, tenant, corpId, customerId, followUserId, owner.id, type, event.occurredAt,
        dateInTimezone(event.occurredAt), Number(changed), new Date(now()).toISOString());
    const health = accountHealth?.recordEvent(event, { db });
    if (typeof health?.then === 'function') {
      Promise.resolve(health).catch(onError);
      throw new TypeError('Account health event writes must be synchronous');
    }
    const lead = storage.getCustomer(customerId)?.body;
    if (lead?.tenantKey && lead.tenantKey !== tenant) throw new Error('Intake customer tenant mismatch');
    const added = type === 'added' || type === 're_added';
    const otherPrimary = event.primaryOwnerUserid && event.primaryOwnerUserid !== userId;
    if (!lead) {
      if (!changed || !added) return;
      const primary = otherPrimary ? resolveOwner(corpId, event.primaryOwnerUserid, event.primaryOwnerUserid) : owner;
      storage.insertCustomer({ id: customerId, tenantKey: tenant, owner: { id: primary.id, name: primary.name },
        name: event.customerName || externalId, source: '企微客户联系', enteredAt: event.enteredAt || event.occurredAt,
        stage: '待首联', events: [], wecom: { corpId, externalId, memberId: event.primaryOwnerUserid || userId,
          memberName: otherPrimary ? primary.name : followNameSnapshot || owner.name, state: event.stateCode, removed: false } });
      return;
    }
    const wecom = { ...lead.wecom, corpId, externalId };
    let name = lead.name, nextOwner = lead.owner;
    const protectedWon = () => lead.crmV2?.terminalType === 'won' || Boolean(deals?.latestConfirmed?.(lead.id));
    const metadataOnly = !changed || type === 'profile_updated';
    if (metadataOnly || added && protectedWon()) {
      if (metadataOnly && (!name || name === externalId) && event.customerName) name = event.customerName;
      if ((!wecom.memberId || wecom.memberId === userId) && (!wecom.memberName || wecom.memberName === userId))
        wecom.memberName = followNameSnapshot || wecom.memberName;
      wecom.state ||= event.stateCode;
    } else if (type === 'owner_changed') {
      nextOwner = { id: owner.id, name: owner.name };
      Object.assign(wecom, { memberId: userId, memberName: followNameSnapshot || owner.name });
    } else if (added) {
      name = event.customerName || name;
      if (!otherPrimary && (event.primaryOwnerUserid || !nextOwner?.id || wecom.memberId === userId)) {
        nextOwner = { id: owner.id, name: owner.name };
        Object.assign(wecom, { memberId: userId, memberName: followNameSnapshot || owner.name });
      }
      wecom.state = event.stateCode || wecom.state;
      if (type === 're_added') {
        wecom.removed = false;
        delete wecom.removedAt;
        delete wecom.removedBy;
      }
    } else if (losses.has(type) && event.otherActiveFollowers === 0 && !protectedWon()) {
      Object.assign(wecom, { removed: true, removedAt: event.occurredAt,
        removedBy: type === 'deleted_by_customer' ? 'customer' : type === 'deleted_by_staff' ? 'staff' : 'transfer' });
    } else return;
    const next = { ...lead, name, owner: nextOwner, wecom };
    if (JSON.stringify(next) !== JSON.stringify(lead)) storage.updateCustomer(customerId, () => next);
  }
  async function syncOnce() {
    const state = await consumer.pollOnce({ applyEvent });
    await Promise.resolve().then(() => accountHealth?.retryPendingAlerts?.()).catch(onError);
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
