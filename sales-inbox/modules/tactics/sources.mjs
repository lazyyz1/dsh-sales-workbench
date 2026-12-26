import { createHash } from 'node:crypto';
import { customerTenant } from '../mobile-api/shared.mjs';

// 原件只取归属、版本和撤销信息，案例库不保存原文。
const lookups = {
  screenshot_batch: `SELECT customer_id customer,corp_id corp,committed_at version,person_id actor,owner_id owner
    FROM confirmed_screenshot_batches WHERE batch_id=? AND tenant_id=? AND revoked_at IS NULL`,
  evidence_message: `SELECT customer_id customer,corp_id corp,version FROM evidence_messages
    WHERE id=? AND tenant_key=? AND revoked_at IS NULL`,
  recording: `SELECT customer_id customer,body->>'$.corpId' corp,body->>'$.transcriptVersion' version,
    body->>'$.uploadedBy' actor FROM phone_recordings WHERE recording_id=? AND tenant=?
    AND json_valid(body) AND body->>'$.revokedAt' IS NULL AND coalesce(body->>'$.tenant',tenant)=tenant
    AND coalesce(body->>'$.customerId',customer_id)=customer_id AND coalesce(body->>'$.id',recording_id)=recording_id`,
  // 先取最新版再校验，不能因新版损坏或撤销而回退到旧版。
  speaker_review: `SELECT customer,corp,version,actor,body->>'$.revokedAt' revoked_at FROM (
      SELECT customer,corp,version,actor,body FROM speaker_reviews
      WHERE id=? AND tenant=? AND NOT EXISTS (
        SELECT 1 FROM speaker_reviews other WHERE other.id=speaker_reviews.id AND other.tenant=speaker_reviews.tenant
          AND (other.customer<>speaker_reviews.customer OR other.corp<>speaker_reviews.corp))
      ORDER BY version DESC LIMIT 1
    ) WHERE json_valid(body)`,
  deal: `SELECT body->>'$.customerId' customer,body->>'$.customerName' customerName,
    body->>'$.ownerId' owner,body->>'$.ownerName' ownerName,body->>'$.confirmedBy' confirmedBy,
    body->>'$.wecomAccountName' accountName,version FROM documents
    WHERE namespace='customer-deals' AND key=? AND coalesce(body->>'$.tenantKey',?)=?
    AND body->>'$.status'='confirmed' AND body->>'$.revokedAt' IS NULL`,
};

export function resolveSources(db, tenantKey, sources) {
  if (!sources.length || sources.length > 32) return null;
  const names = new Set(), employees = new Set(), corps = new Set();
  let customerId, dealId;
  const revisions = [];
  for (const {sourceType:type,sourceId:id,sourceVersion} of sources) {
    if (type === 'paste_note') continue;
    let row;
    if (type === 'customer') row = { customer:id };
    else {
      if (!Object.hasOwn(lookups,type)) return null;
      try {
        row = db.prepare(lookups[type]).get(id,tenantKey,...(type === 'deal' ? [tenantKey] : []));
      } catch (error) {
        // An absent or pre-migration material store cannot prove a live source.
        if (/no such (table|column)|malformed JSON/.test(error.message)) return null;
        throw error;
      }
    }
    if (!row?.customer || row.revoked_at != null || (customerId && customerId !== row.customer)) return null;
    customerId = row.customer;
    if (type === 'deal') {
      if (dealId) return null;
      dealId = id;
      for (const name of [row.customerName,row.ownerName,row.confirmedBy,row.accountName]) names.add(name);
    }
    if (row.corp) corps.add(row.corp);
    employees.add(row.actor);
    employees.add(row.owner);
    const version = String(row.version ?? '');
    if (sourceVersion && sourceVersion !== version) return null;
    revisions.push({sourceType:type,sourceId:id,sourceVersion:version});
  }
  if (!customerId) return null;
  const customer = db.prepare('SELECT body,owner_id FROM customers WHERE id=?').get(customerId);
  if (!customer) return null;
  const lead = JSON.parse(customer.body), w = lead.wecom ?? {};
  const tenantFor = id => db.prepare('SELECT feishu_tenant FROM people WHERE id=?').get(id)?.feishu_tenant;
  const ownerTenant = customer.owner_id && tenantFor(customer.owner_id);
  if (customerTenant(lead,tenantFor) !== tenantKey || (ownerTenant && ownerTenant !== tenantKey) ||
      lead.deleted || lead.deletedAt != null ||
      (lead.id != null && lead.id !== customerId) || [...corps].some(corp => corp !== w.corpId)) return null;
  for (const name of [lead.name,lead.remark,lead.nickname,lead.owner?.name,w.name,w.nickname,w.nickName,w.remark,w.memberName,
    w.externalName,lead.customerName,lead.ownerName])
    names.add(name);
  for (const id of [tenantKey,customerId,dealId,w.externalId,...sources.map(source=>source.sourceId)])
    if (typeof id === 'string' && id.length>=4) names.add(id);
  employees.add(customer.owner_id);
  employees.add(lead.owner?.id);
  for (const source of sources) {
    if (source.sourceType !== 'paste_note') continue;
    const events = Array.isArray(lead.events) ? lead.events.filter(e=>e?.id === source.sourceId) : [];
    const [event] = events;
    if (events.length !== 1 || event.source !== 'paste' || event.type !== 'follow' || event.revokedAt != null || event.revoked)
      return null;
    const version = createHash('sha256').update(JSON.stringify(event)).digest('hex');
    if (source.sourceVersion && source.sourceVersion !== version) return null;
    revisions.push({...source,sourceVersion:version});
    employees.add(event.actorId);
    names.add(event.actorName);
  }
  for (const id of employees) {
    if (typeof id !== 'string' || !id) continue;
    names.add(id);
    names.add(db.prepare('SELECT name FROM people WHERE id=? AND feishu_tenant=?').get(id,tenantKey)?.name);
  }
  return {customerId,dealId:dealId ?? null,names,revisions};
}

export function verifyCaseSources(db, tenantKey, caseId, context = {}) {
  const card = db.prepare('SELECT source_customer_ref,source_deal_ref FROM sales_case_cards WHERE tenant_key=? AND case_id=?')
    .get(tenantKey,caseId);
  if (!card) return false;
  const sources = db.prepare(`SELECT source_type sourceType,source_id sourceId,source_version sourceVersion
    FROM sales_case_sources WHERE tenant_key=? AND case_id=?`).all(tenantKey,caseId);
  const proof = resolveSources(db,tenantKey,sources);
  if (!proof || card.source_customer_ref !== proof.customerId || card.source_deal_ref !== proof.dealId) return false;
  context.names = proof.names;
  return true;
}
