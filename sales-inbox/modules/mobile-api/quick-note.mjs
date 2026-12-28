import { autoResumeDisposition } from '../disposition/index.mjs';
import { dispositionEnabled } from '../merge/auto-filing-policy.mjs';
import { recordArchiveChange } from '../../followup-submissions.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { dateInTimezone, validBusinessDate } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { touchedCustomer } from '../crm-v2/touch.mjs';
import { MOBILE_ERROR_CODES } from '../shared/contracts.mjs';
import { fields, invalid } from './shared.mjs';

const allowedTags = new Set(['已核规模', '挖出痛点', '已约时间', '未接通', '已接通', '嫌贵', '需商量']);

// 调用方已在客户写事务内验权。重试先查回执，避免首次写入后版本或业务日期变化。
export function recordQuickNote({ sourceEnv, enqueuePrivateReview, storage, reconcileAutoStage, queueDossier, id, identity, body, now, version, detail, checkSchedule }) {
  fields(body, ['version', 'text', 'quickTags', 'source', 'nextFollowAt', 'action', 'idempotencyKey']);
  const { source = 'note', quickTags = [], nextFollowAt, idempotencyKey } = body;
  if (typeof body.text !== 'string' || !['note', 'paste'].includes(source) ||
      !Array.isArray(quickTags) || quickTags.some(tag => !allowedTags.has(tag))) throw invalid();
  const tags = new Set(quickTags);
  const { action = tags.has('未接通') ? 'attempt' : 'note' } = body;
  if (!['note', 'attempt', 'connected'].includes(action)) throw invalid();
  if (action === 'attempt') {
    if (tags.has('已接通') || tags.has('挖出痛点') || nextFollowAt !== undefined) throw invalid();
    tags.add('未接通');
  } else if (tags.has('未接通')) throw invalid();
  if (action === 'connected') tags.add('已接通');
  const text = body.text.normalize('NFKC').trim();
  if ((!text && !tags.size) || [...text].length > 2000) throw invalid();
  if (nextFollowAt !== undefined && !validBusinessDate(nextFollowAt)) throw invalid();
  const employeeId = identity.actor.realActorId;
  let receipts, key, digest;
  if (idempotencyKey !== undefined) {
    if (typeof idempotencyKey !== 'string' || !idempotencyKey || [...idempotencyKey].length > 128) throw invalid();
    receipts = storage.doc('quick-note-receipts');
    key = JSON.stringify([identity.actor.tenantId, employeeId, id, idempotencyKey]);
    digest = createHash('sha256').update(JSON.stringify([action, source, text, [...tags].sort(), nextFollowAt])).digest('hex');
    const saved = receipts.get(key);
    if (saved?.expiresAt > now) {
      if (saved.digest !== digest) throw new RequestError(409, '该幂等键已用于不同的速记内容', { code: MOBILE_ERROR_CODES.IDEMPOTENCY_KEY_REUSED });
      if (!dispositionEnabled(sourceEnv, employeeId)) {
        delete saved.result.customer.disposition;
        delete saved.result.customer.dispositionVersion;
      }
      return saved.result;
    }
  }
  if (body.version !== version) return { conflict: version };
  // 与客户状态修改接口同口径：任意今天及以后的日期均可（不限工作日）。
  if (nextFollowAt !== undefined && nextFollowAt < dateInTimezone(now)) throw invalid();

  storage.doc('quick-note-rate').update(employeeId, (timestamps = []) => {
    const recent = timestamps.filter(time => time > now - 60_000);
    if (recent.length >= 20) throw new RequestError(429, '补记过于频繁，请稍后再试', { code: 'RATE_LIMITED' });
    return [...recent, now];
  });
  const at = new Date(now).toISOString();
  // 旧队列、成交撤销和人工跟进统计也会把任一 follow 视为已联系。
  const event = { id: randomUUID(), type: action === 'attempt' ? 'attempt' : 'follow', at, occurredAt: at, recordedAt: at,
    actor: identity.person.name, employeeId,
    channel: source === 'paste' ? '粘贴' : '速记', text, nextAt: nextFollowAt ?? '', source, quickTags: [...tags] };
  const row = storage.updateCustomer(id, lead => {
    if (lead.wecom?.memberId) event.workMemberId = lead.wecom.memberId;
    const crm = lead.crmV2;
    if (!crm) throw new RequestError(409, '客户数据还没升级，请稍后再试', { code: 'CRM_NOT_MIGRATED' });
    // 与 crm-v2/command.mjs 一致：结案客户、勿扰客户不能排下次跟进（记录本身仍允许）。
    if (nextFollowAt !== undefined && crm.terminalType) throw new RequestError(409, '客户已结案，重新激活后才能安排跟进', { code: 'CUSTOMER_CLOSED' });
    if (nextFollowAt !== undefined && crm.contactRestricted) throw new RequestError(409, '客户已设勿扰，不能安排主动跟进', { code: 'CONTACT_RESTRICTED' });
    // A saved note is historical evidence. Only the optional future appointment
    // is subject to outreach checks, after idempotency and version validation.
    if (nextFollowAt !== undefined) checkSchedule?.(crm.nextStep, nextFollowAt);
    const updated = action === 'attempt'
      ? { ...lead, events: [event, ...(lead.events ?? [])], crmV2: { ...crm, lastAttemptAt: at } }
      : touchedCustomer(lead, 'quick-note', event);
    if (nextFollowAt !== undefined) updated.crmV2.nextFollowAt = nextFollowAt;
    return updated;
  }, { expectedVersion: body.version, crmV2Written: true });
  recordArchiveChange(storage, id, event.type, event.id, at);
  storage.read(db => queueDossier(id, db));
  if (source === 'paste' && action !== 'attempt' && enqueuePrivateReview)
    storage.read(db => enqueuePrivateReview(db, { kind:'paste', sourceId:event.id, customerId:id,
      ownerId:employeeId, bindingId:identity.session.bindingId }));
  if (source === 'paste' && action !== 'attempt' && text)
    storage.read(db => autoResumeDisposition(db, { sourceEnv, tenantKey:identity.actor.tenantId, corpId:row.body.wecom?.corpId,
      customerId:id, actorId:employeeId, reason:'new_paste', at:now }));
  if (action !== 'attempt' && reconcileAutoStage) {
    reconcileAutoStage(id, { triggerGrade:false, evidenceChanged:true, inTransaction:true });
    if (source === 'paste' && text) storage.afterCommit(() => reconcileAutoStage(id));
  }
  const result = detail(storage.getCustomer(id));
  if (receipts) {
    if ((receipts.get('cleanupAt') ?? 0) <= now) {
      storage.read(db => db.prepare("DELETE FROM documents WHERE namespace='quick-note-receipts' AND body->>'$.expiresAt'<=?").run(now));
      receipts.set('cleanupAt', now + 3600000);
    }
    receipts.set(key, { digest, expiresAt: now + 86400000, result });
  }
  return result;
}
