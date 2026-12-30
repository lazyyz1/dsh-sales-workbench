import { RequestError } from './request-error.mjs';
import { transferCustomerBatch } from './customer-handoff.mjs';
import { requireFreeAccount } from '../wecom-takeovers.mjs';
import { receptionPilot, receptionProtectedTenant, receptionState } from '../single-reception.mjs';
import { validWeComId, weComCustomerId } from '../customer-keys.mjs';
import { claimEvidence } from '../modules/intake-master/claim-evidence.mjs';

export function reservation(db, corp, user, at, except = '') {
  return db.prepare(`SELECT key FROM documents WHERE namespace IN ('wecom-claim-orders','wecom-seat-reassignments')
    AND key<>? AND body->>'$.corpId'=? AND body->>'$.userId'=?
    AND body->>'$.status' IN ('authorized','bound_pending','retryable')
    AND body->>'$.expiresAt'>? LIMIT 1`).get(except,corp,user,at);
}

export function validateClaimAuthority(db, { storage, office, tenant, corpId, userId, employee, actor,
  isSalesAdmin, canReceive, pausedQueue, selective, pending, now }, order) {
  requireFreeAccount(storage,corpId,userId);
  const slot = db.prepare('SELECT * FROM unclaimed_wecom_accounts WHERE corp_id=? AND user_id=?').get(corpId,userId);
  if (!tenant || !slot || actor?.feishu_tenant !== tenant || employee?.feishu_tenant !== tenant ||
      slot.tenant_key && slot.tenant_key !== tenant) throw new RequestError(404, '找不到本公司的待认领工作号');
  if (slot.ignored || employee.status !== 'active' || employee.sales_removed || actor.status !== 'active')
    throw new RequestError(409, '员工或企微号状态已变化');
  const pilot = receptionPilot(office, tenant);
  const binding = db.prepare(`SELECT id,employee_id,binding_status FROM employee_wecom_accounts
    WHERE corp_id=? AND user_id=? AND status='active'`).get(corpId,userId);
  const customerOnly = !order && pausedQueue(slot,tenant,binding);
  if (order) {
    if (!isSalesAdmin(actor) || !canReceive(employee)) throw new RequestError(403,'请核对超管和接手人的销售资格');
    if (office?.singleReception?.guardOnly || receptionProtectedTenant(office,tenant))
      throw new RequestError(409,'接待号试点期间暂不可预授权');
    if (order.bindingId ? binding?.id !== order.bindingId || binding.employee_id !== employee.id ||
        binding.binding_status !== 'verified' : binding)
      throw new RequestError(409,'工作号绑定已变化');
  } else {
    if (receptionProtectedTenant(office, tenant) && (!pilot || !isSalesAdmin(actor)))
      throw new RequestError(403, '请由销售超级管理员在接待号试点期间处理待分配客户');
    if (pilot && !selective && !pending) throw new RequestError(400, '请逐户预览并勾选待分配客户');
    if (customerOnly && !canReceive(employee)) throw new RequestError(409, '请选择本公司有销售资格的接手人');
    if (!customerOnly && (!binding || binding.employee_id !== employee.id || binding.binding_status !== 'verified'))
      throw new RequestError(409, '请先由本人核验并绑定此企微工作号，再预览认领');
    if (pilot && (!canReceive(employee) || (!customerOnly && receptionState(office, employee) === 'conflict')))
      throw new RequestError(409, '请核实接待号与销售资格后再分配客户');
  }
  if (reservation(db,corpId,userId,now(),order?.id)) throw new RequestError(409,'工作号已有待办授权');
  if (db.prepare('SELECT 1 FROM people WHERE id=? AND (placeholder=0 OR feishu_tenant IS NOT NULL)').get(slot.owner_key))
    throw new RequestError(409, '队列与真实员工身份冲突，请先核对');
  return { slot, binding, customerOnly, pilot };
}

// Only metadata is needed to guard against the destructive coach_chat_transfer trigger.
function risks(db, ids, at) {
  const blocked = new Map();
  const mark = (kind, sql, ...args) => {
    for (const { id } of db.prepare(sql).iterate(ids,...args)) blocked.set(id,kind);
  };
  const inScope = ' IN (SELECT value FROM json_each(?))';
  mark('deal', `SELECT body->>'$.customerId' id FROM documents WHERE namespace='customer-deals'
    AND body->>'$.customerId'${inScope} AND body->>'$.status'='confirmed'`);
  mark('handover', `SELECT body->>'$.customerId' id FROM documents WHERE namespace='sales-active-handovers'
    AND body->>'$.customerId'${inScope} AND body->>'$.state'='pending'`);
  const has = table => db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table);
  if (has('coach_chat_turns')) mark('cleanup', 'SELECT customer_id id FROM coach_chat_turns WHERE customer_id'+inScope);
  if (has('screenshot_jobs')) mark('screenshot', `SELECT customer_id id FROM screenshot_jobs
    WHERE customer_id${inScope} AND state IN ('queued','running')`);
  if (has('pending_screenshot_batches')) mark('screenshot', `SELECT customer_id id FROM pending_screenshot_batches
    WHERE customer_id${inScope} AND confirmed_at IS NULL AND expires_at>?`,at);
  return blocked;
}

export function collectClaimCandidates(db, {storage, tenant, corpId, userId, now}, {slot, binding, customerOnly}, frozen) {
  const candidates = storage.listCustomers({ ownerId:slot.owner_key }).filter(({body}) =>
    (body.tenantKey == null || body.tenantKey === tenant) && (!frozen || frozen.has(body.id)));
  const blocked = risks(db,JSON.stringify(candidates.map(r=>r.body.id)),now());
  const excluded = {};
  function exclude(reason) {
    excluded[reason] = (excluded[reason] || 0) + 1;
    return false;
  }
  const eligible = candidates.filter(({body:card}) => {
    const wx = card.wecom;
    if (card.deleted || card.deletedAt || card.feishuPilot || wx?.local || card.owner?.id !== slot.owner_key ||
        wx?.corpId !== corpId || wx.memberId !== userId || !validWeComId(wx.externalId) ||
        card.id !== weComCustomerId(corpId,wx.externalId) || (card.wecomOwnerId && card.wecomOwnerId !== slot.owner_key))
      return exclude('identity');
    if (wx.removed || wx.transferReview || wx.pendingInheritance || wx.takeoverId || card.pendingHandoff ||
        (wx.relations || []).some(r => r.conflict || r.memberId !== userId)) return exclude('handover');
    if (customerOnly ? wx.pausedBindingId !== binding.id || wx.backfill : wx.pausedBindingId) return exclude('paused');
    if (card.crmV2?.terminalType === 'won' || card.crmV2?.stage === 'won' || card.stage === '已成交') return exclude('deal');
    if (card.cleanupRisk || wx.cleanupRisk) return exclude('cleanup');
    return !blocked.has(card.id) || exclude(blocked.get(card.id));
  });
  return { candidates, eligible, excluded };
}

export function clearEmptyQueue(db, corpId, userId) {
  db.prepare(`DELETE FROM unclaimed_wecom_accounts WHERE corp_id=? AND user_id=?
    AND NOT EXISTS (SELECT 1 FROM customers WHERE owner_id=unclaimed_wecom_accounts.owner_key)`).run(corpId,userId);
}

// The caller owns the outer write transaction, including its receipt and status CAS.
export function commitClaimBatch(db, { storage, rows, employee, actor, slot, now, reason, claimDatabase,
  until, verified, proof, project, handoffKind, audit, excluded, orderId, expectedEpoch }) {
  const { corp_id:corpId, user_id:userId } = slot;
  transferCustomerBatch({storage, rows, person:employee, actor, reason, now, claimOwnerKey:slot.owner_key, project, handoffKind});
  clearEmptyQueue(db,corpId,userId);
  audit(db,employee.id,actor.id,'wecom-claim',new Date(now()).toISOString(),{corpId,userId,
    previousOwner:slot.owner_key,customers:rows.length,excluded,reason,orderId});
  if (rows.length) {
    const latest = claimEvidence(claimDatabase,corpId,userId,now(),{verified,expectedEpoch});
    if (now() >= until || rows.some(({body}) => latest.get(body.wecom.externalId) !== proof.get(body.wecom.externalId)))
      throw new RequestError(409,'接待关系或核验时效已变化，请重新预览');
  }
  return {ok:true,transferred:rows.length,excluded};
}
