import { receptionProtectedTenant, receptionProtected } from '../single-reception.mjs';

// The host writes the reconciled fact and local card in the same transaction.
// Intercept only new workbench cards. Never edit the feed, receipts or old owners.
export function receptionIntakeStorage(storage, accounts, office) {
  if (!receptionProtectedTenant(office, office?.salesGovernance?.tenantKey)) return storage;
  const { directory } = accounts;
  return {
    read: storage.read, transaction: storage.transaction, getCustomer: storage.getCustomer,
    updateCustomer: storage.updateCustomer,
    insertCustomer(card) {
      const person = directory.get(card.owner.id);
      if (!receptionProtected(office, person)) return storage.insertCustomer(card);
      const { corpId, memberId, memberName } = card.wecom;
      const fact = storage.read(db => db.prepare(`
        SELECT f.follow_userid, f.owner_id, f.acquisition_kind, a.employee_id
        FROM intake_event_facts f LEFT JOIN employee_wecom_accounts a
          ON a.id=f.binding_id AND a.corp_id=f.corp_id AND a.user_id=f.follow_userid
          AND a.status='active' AND a.binding_status='verified'
        WHERE f.tenant_key=? AND f.corp_id=? AND f.customer_id=? AND f.state_changed=1
          AND f.event_type IN ('added','re_added') ORDER BY f.source_seq DESC LIMIT 1
      `).get(card.tenantKey, corpId, card.id));
      if (accounts.receptionState(person) === 'ready' && fact?.acquisition_kind === 'external' &&
          fact.follow_userid === memberId && fact.owner_id === person.id && fact.employee_id === person.id) {
        return storage.insertCustomer(card);
      }
      const slot = directory.leadOwner(corpId, memberId, memberName, { defer: true });
      return storage.insertCustomer({ ...card, owner: { id: slot.id, name: slot.name } });
    },
  };
}
