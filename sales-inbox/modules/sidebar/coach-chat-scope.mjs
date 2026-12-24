import { createHash } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';

export const retention = 30 * 86_400_000;
export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const changed = () => new RequestError(409, '参考资料已变化，请重新提问', { code:'VERSION_CONFLICT' });

export function owner({ person, actor, session }) {
  return fingerprint([actor.tenantId, person.id, session.sessionKind, session.bindingId ?? null,
    session.salesEpoch, session.credentialEpoch]);
}

// Only explicit manager appointment/removal enters here. Keep the existing
// revocation, stream cancellation and SQL triggers intact, even on old databases.
// The transaction restores completed turns under the exact successor scope;
// neither the old credential nor a lookup across scopes is ever accepted.
export function carryManagerChats(db, person, credentialEpoch, nextEpoch, now, change) {
  if (!db.isTransaction || !Number.isSafeInteger(credentialEpoch) || nextEpoch !== person.sales_epoch + 1)
    throw new RequestError(409, '无法核对军师历史的授权版本');
  const scopes = new Map();
  function include(sessionKind, bindingId) {
    const key = salesEpoch => owner({ person, actor:{ tenantId:person.feishu_tenant },
      session:{ sessionKind, bindingId, salesEpoch, credentialEpoch } });
    scopes.set(key(person.sales_epoch), { bindingId, next:key(nextEpoch) });
  }
  include('sales_pc', null);
  include('sales_feishu', null);
  for (const row of db.prepare(`SELECT id FROM employee_wecom_accounts
    WHERE employee_id=? AND status='active' AND binding_status='verified'`).all(person.id)) {
    include('sales_wecom', row.id);
  }
  const saved = [];
  const query = db.prepare(`SELECT t.*
    FROM coach_chat_turns t WHERE t.person_id=? AND t.at>? AND t.body IS NOT NULL
      AND t.lease IS NULL AND (t.customer_id IS NULL OR EXISTS (
        SELECT 1 FROM customers c WHERE c.id=t.customer_id AND c.owner_id=t.person_id
      ))`);
  for (const row of query.iterate(person.id, now-retention)) {
    const scope = scopes.get(row.scope);
    if (!scope || scope.bindingId !== row.binding_id) continue;
    const meta = JSON.parse(row.body)?.meta;
    if (typeof meta?.requestId !== 'string' || meta.customerId !== row.customer_id ||
        meta.conversationId !== row.conversation_id || row.request_key !== fingerprint([row.scope, meta.requestId])) continue;
    saved.push([row.id, scope.next, person.id, row.binding_id, row.customer_id, row.conversation_id,
      fingerprint([scope.next,meta.requestId]), row.input_hash, row.at, row.body]);
  }
  change();
  const restore = db.prepare(`INSERT INTO coach_chat_turns
    (id,scope,person_id,binding_id,customer_id,conversation_id,request_key,input_hash,at,body)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const row of saved) {
    if (restore.run(...row).changes !== 1) throw changed();
  }
}
