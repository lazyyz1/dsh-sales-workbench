import { createHash } from 'node:crypto';
import { customerLifecycle } from '../customer-lifecycle.mjs';
import { validWeComId, weComCustomerId } from '../customer-keys.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function scopeVersions(db, customers) {
  const ids = JSON.stringify(customers.map(c => c.customerId));
  const archives = db.prepare(`SELECT key,version FROM documents WHERE namespace='customer-followup-bindings'
    AND substr(key,1,instr(key,'|')-1) IN (SELECT value FROM json_each(?)) ORDER BY key`).all(ids);
  const plans = db.prepare(`SELECT namespace,key,version FROM documents WHERE
    (namespace='a-followup-plans-v1' AND json_valid(key) AND key->>'$[2]' IN (SELECT value FROM json_each(?))) OR
    (namespace IN ('customer-followup','customer-followup-create-claims') AND key IN (SELECT value FROM json_each(?))) OR
    (namespace='customer-followup-tasks' AND body->>'$.customerId' IN (SELECT value FROM json_each(?)))
    ORDER BY namespace,key`).all(ids,ids,ids);
  const jobs = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_dossier_jobs'").get() ?
    db.prepare('SELECT lead,generation FROM customer_dossier_jobs WHERE lead IN (SELECT value FROM json_each(?)) ORDER BY lead').all(ids) : [];
  return { archiveVersion:digest([archives,jobs]), planVersion:digest(plans), archives:archives.length, plans:plans.length };
}

function exclusion(row, card, tenant, binding, pending) {
  const { employee_id: from, corp_id: corp, user_id: user } = binding;
  const wx = card.wecom;
  if (row.owner_id !== from || card.owner?.id !== from || (card.wecomOwnerId && card.wecomOwnerId !== from) ||
      wx?.corpId !== corp || wx.memberId !== user || (card.tenantKey != null && card.tenantKey !== tenant) ||
      !validWeComId(wx.externalId) || card.id !== row.id || row.id !== weComCustomerId(corp, wx.externalId))
    return 'identity';
  if (card.deleted || card.deletedAt || card.removed || card.local || card.localWeComImported || card.feishuPilot ||
      wx.removed || wx.local || wx.deleted || wx.pausedBindingId) return 'inactive';
  if (pending.has(row.id) || card.pendingHandoff || card.pendingHandover || card.transferReview ||
      card.pendingInheritance || card.takeoverId || wx.pendingHandoff || wx.transferReview ||
      wx.pendingInheritance || wx.takeoverId || card.conflict || wx.conflict || card.conflictHeld || wx.conflictHeld ||
      (wx.relations && (!Array.isArray(wx.relations) || wx.relations.some(r => !r || r.conflict))))
    return 'handover';
}

// Retirement keeps ownership. Reassignment also fires coach_chat_transfer for each eligible card.
export function accountImpact(db, binding, accounts, tenant, inPool, now, mode) {
  const { employee_id, corp_id, user_id, id } = binding;
  const moving = mode === 'reassign';
  const pending = moving && new Set(db.prepare(`SELECT body->>'$.customerId' AS id FROM documents
    WHERE namespace='sales-active-handovers' AND body->>'$.state'='pending'`).all().map(r => r.id));
  const refs = [], rows = [], excluded = [], breakdown = {};
  let legacyPlans = 0;
  const candidates = db.prepare(`SELECT id,owner_id,version,body FROM customers
    WHERE (body->>'$.wecom.memberId'=? AND (body->>'$.wecom.corpId'=? OR owner_id=?))
      OR (? AND owner_id=? AND body->>'$.wecom.corpId'=? AND body->>'$.wecom.addedMemberId'=?)
    ORDER BY id`).all(user_id,corp_id,employee_id,Number(moving),employee_id,corp_id,user_id);
  for (const row of candidates) {
    const lead = JSON.parse(row.body);
    if (moving) {
      const reason = exclusion(row, lead, tenant, binding, pending);
      if (reason) {
        excluded.push([row.id,row.version,reason]);
        breakdown[reason] = (breakdown[reason] || 0) + 1;
        continue;
      }
    } else if (row.owner_id !== employee_id || lead.wecom.corpId !== corp_id || lead.wecom.memberId !== user_id ||
        (lead.tenantKey != null && lead.tenantKey !== tenant)) continue;
    const { activePlan } = customerLifecycle(lead);
    if (activePlan.nextAt || activePlan.nextStep) legacyPlans++;
    refs.push([row.id, row.version, inPool(lead)]);
    rows.push({ body:lead, version:row.version });
  }
  const activeCustomers = refs.filter(row => row[2]).length;
  const ids = JSON.stringify(refs.map(row => row[0]));
  const has = table => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  // OR on a single row set counts each turn once, including PC turns without a binding.
  const turns = !has('coach_chat_turns') ? [] : db.prepare(`SELECT id,request_key,at,body IS NULL AS running,
    (person_id=? AND binding_id IS ?) AS removed FROM coach_chat_turns
    WHERE (person_id=? AND binding_id=?) OR customer_id IN (SELECT value FROM json_each(?)) ORDER BY id`)
    .all(employee_id, id, employee_id, id, ids);
  const batches = new Set();
  for (const [table, condition] of [['screenshot_jobs', "state IN ('queued','running')"],
    ['pending_screenshot_batches', 'confirmed_at IS NULL AND expires_at>?']]) {
    if (!has(table)) continue;
    const rows = db.prepare(`SELECT batch_id FROM ${table} WHERE (? OR (tenant_key=? AND corp_id=?))
      AND ((person_id=? AND binding_id=?) OR customer_id IN (SELECT value FROM json_each(?))) AND ${condition}`)
      .all(Number(moving), tenant, corp_id, employee_id, String(id), ids, ...(table === 'screenshot_jobs' ? [] : [now]));
    for (const row of rows) batches.add(row.batch_id);
  }
  const plans = db.prepare(`SELECT d.key,d.version,p.key AS ordinal FROM json_each(?) c JOIN documents d
    ON d.namespace='a-followup-plans-v1' AND d.key=json_array(?,?,c.value), json_each(d.body) p
    WHERE p.value->>'$.state' IN ('open','retry') ORDER BY d.key,p.key`).all(ids,tenant,corp_id);
  const versions = scopeVersions(db, rows.map(r => ({customerId:r.body.id})));
  const alias = db.prepare('SELECT display_name,updated_at FROM wecom_account_profiles WHERE corp_id=? AND user_id=?')
    .get(corp_id,user_id);
  const remaining = accounts.filter(row => row.id !== id);
  const verified = remaining.find(row => row.binding_status === 'verified');
  const primary = binding.is_primary ? verified || (!moving && remaining[0]) : remaining.find(row => row.is_primary);
  const counts = { activeCustomers, historicalHold: refs.length - activeCustomers,
    coachTurns: turns.length, removedCoachTurns: moving ? turns.length : turns.filter(t => t.removed).length,
    pendingScreenshots: batches.size, openPlans: plans.length + legacyPlans, archives: versions.archives,
    lastAccount: moving ? !verified : !remaining.length,
    primary: primary ? { corpId:primary.corp_id, userId:primary.user_id, name:primary.name,
      verified:primary.binding_status === 'verified' } : null,
    ...(moving && { transferable:rows.length, anomalies:excluded.length, excluded:excluded.length, breakdown,
      customAlias:alias?.display_name ?? null }) };
  return { rows, counts, proof:digest([refs,excluded,turns,[...batches].sort(),plans,versions,alias,accounts,counts]) };
}
