import { randomUUID } from 'node:crypto';
import { dateInTimezone, validBusinessDate } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { fields, invalid } from './shared.mjs';

const allowedTags = new Set(['已核规模', '挖出痛点', '已约时间', '未接通', '嫌贵', '需商量']);

// 调用方已在客户写事务内校验归属和版本；频控与档案排队随该事务提交。
export function recordQuickNote({ storage, queueDossier, id, identity, body, now }) {
  fields(body, ['version', 'text', 'quickTags', 'source', 'nextFollowAt']);
  const { source = 'note', quickTags = [], nextFollowAt } = body;
  if (typeof body.text !== 'string' || !['note', 'paste'].includes(source) ||
      !Array.isArray(quickTags) || quickTags.some(tag => !allowedTags.has(tag))) throw invalid();
  const text = body.text.normalize('NFKC').trim();
  if ((!text && !quickTags.length) || [...text].length > 2000) throw invalid();
  // 与客户状态修改接口同口径：任意今天及以后的日期均可（不限工作日）。
  if (nextFollowAt !== undefined && (!validBusinessDate(nextFollowAt) || nextFollowAt < dateInTimezone(now))) throw invalid();

  const employeeId = identity.actor.realActorId;
  storage.doc('quick-note-rate').update(employeeId, (timestamps = []) => {
    const recent = timestamps.filter(time => time > now - 60_000);
    if (recent.length >= 20) throw new RequestError(429, '补记过于频繁，请稍后再试', { code: 'RATE_LIMITED' });
    return [...recent, now];
  });
  const at = new Date(now).toISOString();
  const event = { id: randomUUID(), type: 'follow', at, occurredAt: at, recordedAt: at, actor: identity.person.name, employeeId,
    channel: source === 'paste' ? '粘贴' : '速记', text, nextAt: nextFollowAt ?? '', source, quickTags: [...new Set(quickTags)] };
  const row = storage.updateCustomer(id, lead => {
    const crm = lead.crmV2;
    if (!crm) throw new RequestError(409, '客户数据还没升级，请稍后再试', { code: 'CRM_NOT_MIGRATED' });
    // 与 crm-v2/command.mjs 一致：结案客户、勿扰客户不能排下次跟进（记录本身仍允许）。
    if (nextFollowAt !== undefined && crm.terminalType) throw new RequestError(409, '客户已结案，重新激活后才能安排跟进', { code: 'CUSTOMER_CLOSED' });
    if (nextFollowAt !== undefined && crm.contactRestricted) throw new RequestError(409, '客户已设勿扰，不能安排主动跟进', { code: 'CONTACT_RESTRICTED' });
    return { ...lead, events: [event, ...(lead.events ?? [])], crmV2: { ...crm,
      ...(crm.stage === 'new' && { stage: 'contacting', firstContactAt: crm.firstContactAt || at }),
      ...(nextFollowAt !== undefined && { nextFollowAt }), lastTouchAt: at, lastTouchSource: 'quick-note' } };
  }, { expectedVersion: body.version, crmV2Written: true });
  storage.read(db => queueDossier(id, db));
  return row;
}
