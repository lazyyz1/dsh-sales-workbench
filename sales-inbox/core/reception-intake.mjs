import { receptionProtected, receptionProtectedTenant } from '../single-reception.mjs';

// The host writes the reconciled fact and local card in the same transaction.
// Intercept only new workbench cards. Never edit the feed, receipts or old owners.
export function receptionIntakeStorage(storage, accounts, office, env = process.env) {
  // Both scan flows can create protected bindings after this host starts.
  if (env.DSH_SALES_WECOM_SEAT_REASSIGN !== '1' && !accounts.claimDatabase && !receptionProtectedTenant(office,office?.salesGovernance?.tenantKey) &&
      !storage.read(db=>db.prepare("SELECT 1 FROM documents WHERE namespace='wecom-binding-origins' LIMIT 1").get())) return storage;
  const { directory } = accounts;
  return {
    read: storage.read, transaction: storage.transaction, getCustomer: storage.getCustomer,
    updateCustomer: storage.updateCustomer,
    insertCustomer(card) {
      const { corpId, memberId, memberName } = card.wecom;
      const binding = storage.read(db=>db.prepare(`
        SELECT a.id,a.bound_at FROM employee_wecom_accounts a
        JOIN documents d ON d.namespace='wecom-binding-origins' AND d.key=cast(a.id AS TEXT)
        WHERE a.corp_id=? AND a.user_id=? AND a.employee_id=? AND a.status='active'
          AND d.body->>'$.kind' IN ('account-inventory-claim','account-seat-reassign')
      `).get(corpId,memberId,card.owner.id));
      const person = directory.get(card.owner.id);
      const pilot = receptionProtected(office, person);
      if (!binding && !pilot) return storage.insertCustomer(card);
      const fact = storage.read(db => db.prepare(`
        SELECT f.follow_userid, f.owner_id, f.acquisition_kind, a.employee_id, f.binding_id,
          f.entered_at, f.time_provisional, f.method_conflict
        FROM intake_event_facts f LEFT JOIN employee_wecom_accounts a
          ON a.id=f.binding_id AND a.corp_id=f.corp_id AND a.user_id=f.follow_userid
          AND a.status='active' AND a.binding_status='verified'
        WHERE f.tenant_key=? AND f.corp_id=? AND f.customer_id=? AND f.state_changed=1
          AND f.event_type IN ('added','re_added') ORDER BY f.source_seq DESC LIMIT 1
      `).get(card.tenantKey, corpId, card.id));
      const proven = !binding || (binding.id === fact?.binding_id && fact.time_provisional === 0 &&
        !fact.method_conflict && Date.parse(fact.entered_at) >= Date.parse(binding.bound_at) &&
        Date.parse(card.enteredAt) === Date.parse(fact.entered_at));
      if (proven && (!pilot || (accounts.receptionState(person) === 'ready' && fact?.acquisition_kind === 'external')) &&
          fact.follow_userid === memberId && fact.owner_id === person.id && fact.employee_id === person.id) {
        return storage.insertCustomer(card);
      }
      const slot = directory.leadOwner(corpId, memberId, memberName, { defer: true });
      return storage.insertCustomer({ ...card, owner: { id: slot.id, name: slot.name } });
    },
  };
}
