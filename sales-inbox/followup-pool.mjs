import { readFileSync } from 'node:fs';
import { projectionValue } from './store/projection.mjs';

// A deployment-local selection, never a new permission or a change of owner.
// Deliberately leave getCustomer, raw lists, historical reports and M1 untouched.
const allowAll = () => true;
const path = process.env.DSH_SALES_FOLLOWUP_HOLD_FILE;
const selection = path ? JSON.parse(readFileSync(path, 'utf8')) : null;

export function wakesFollowupPool(event, cutoff) {
  if (event.revokedAt) return false;
  if (event.type === 'handoff' && ['account-inventory-claim', 'account-seat-reassign'].includes(event.handoffKind)) return false;
  return ['follow','attempt','touch','handoff'].includes(event.type) && Date.parse(event.recordedAt || event.at) >= cutoff;
}

export function followupPool(storage, scope = selection) {
  if (!scope) return allowAll;
  return projectionValue([followupPool, storage, scope], () => {
    const { tenant, corp, ids, afterSeq, since } = scope;
    if (!tenant || !corp || !Array.isArray(ids) || !Number.isSafeInteger(afterSeq) || afterSeq < 0 ||
        !Number.isFinite(Date.parse(since)) || !ids.every(id => /^WECOM-[a-f0-9]{24}$/.test(id)))
      throw new Error('无效的跟进池名单');
    const cutoff = Date.parse(since);
    const held = new Set(ids);
    if (!held.size) return allowAll;
    // Only the selected company on the original data source can be affected.
    storage.read(db => {
      for (const { id } of db.prepare(`
        SELECT customer_id AS id FROM intake_event_facts
        WHERE tenant_key=? AND corp_id=? AND source_seq>? AND state_changed=1
          AND event_type IN ('added','re_added','owner_changed')
        UNION ALL SELECT key FROM documents WHERE namespace='customer-followup'
        UNION ALL SELECT key FROM documents WHERE namespace='customer-followup-create-claims'
        UNION ALL SELECT json_extract(key,'$[2]') FROM documents
          WHERE namespace='a-followup-plans-v1' AND json_valid(key)
        UNION ALL SELECT body->>'$.customerId' FROM documents WHERE namespace='customer-deals'
        UNION ALL SELECT customer_id FROM evidence_messages WHERE tenant_key=? AND corp_id=?
          AND julianday(observed_at)>=julianday(?) AND revoked_at IS NULL
      `).iterate(tenant, corp, afterSeq, tenant, corp, since)) held.delete(id);
    });
    return lead => !held.has(lead?.id) || lead.wecom?.corpId !== corp ||
      (lead.tenantKey != null && lead.tenantKey !== tenant) ||
      Boolean(lead.events?.some(event => wakesFollowupPool(event, cutoff)));
  });
}
