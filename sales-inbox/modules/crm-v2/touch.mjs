import { randomUUID } from 'node:crypto';
import { applyAutoStage, deriveAutoStage } from './auto-stage.mjs';

export function touchedCustomer(lead, source, event) {
  const crm = lead.crmV2;
  const first = crm.stage === 'new' && !crm.terminalType && !lead.wecom?.removed;
  const updated = { ...lead, events: [event, ...(lead.events ?? [])], crmV2: { ...crm,
    ...(first && !crm.firstContactAt && { firstContactAt: event.at }),
    lastTouchAt: event.at, lastTouchSource: source } };
  return first ? applyAutoStage(updated, deriveAutoStage({ lead, hasUploadedEvidence:true }), { now:event.at }) ?? updated : updated;
}

// 调用方在新增媒体的写事务内调用。旧 PC 客户沿用原入档路径，直到迁移到 crmV2。
export function recordMediaTouch(storage, id, { at, source, sourceId, employeeId, actor = employeeId }) {
  const row = storage.getCustomer(id);
  if (!row?.body.crmV2) return;
  const event = { id: randomUUID(), type: 'touch', at, occurredAt: at, recordedAt: at,
    source, sourceId, actor, employeeId, text: source === 'recording' ? '电话录音已入档' : '聊天截图已入档' };
  return storage.updateCustomer(id, lead => touchedCustomer(lead, source, event),
    { expectedVersion: row.version, crmV2Written: true });
}
