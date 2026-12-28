import { appendAudit } from './audit.mjs';
import { createHash } from 'node:crypto';
import { submittedNote } from '../../followup-submissions.mjs';

// 阶段按入档材料识别变化。评级另用核实后的对话签名，速记本身不触发模型调用。
export function stageEvidenceSignature(lead, messages = [], recordings = []) {
  const keys = [];
  for (const m of messages) {
    if (['截图','screenshot_vlm'].includes(m.source) && !m.revokedAt) keys.push(['shot',m.id,m.version,m.direction,m.text]);
  }
  for (const r of recordings) {
    if (!r.revokedAt && r.state !== 'revoked') keys.push(['file',r.id,r.transcriptVersion ?? 0]);
  }
  for (const event of lead.events ?? []) {
    if (event.type !== 'follow' || event.revoked || event.action === 'attempt' || event.quickTags?.includes('未接通') ||
        event.source === 'screenshot' || event.channel === '截图' || !submittedNote(event)) continue;
    keys.push(['note',event.id,event.recordedAt ?? event.at,event.text,event.quickTags]);
  }
  return keys.length ? createHash('sha256').update(JSON.stringify(keys.map(key => JSON.stringify(key)).sort())).digest('hex') : '';
}

export const stageNames = Object.freeze({
  new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约',
  sleeping: '休眠', lost: '已结束', won: '已成交',
});

export const stageDefaults = Object.freeze({
  new: '新进线，暂未上传沟通材料', contacting: '已有沟通材料入档，自动进入跟进中',
  proposal: '当前处于方案沟通', appointed: '当前处于预约体验',
  won: '已登记确认成交', lost: '已人工确认结束', sleeping: '当前处于休眠暂缓',
});
export const removedBasis = '客户已删除企微好友';

// grade 必须由调用方复验当前证据后提供，不直接信任客户卡的历史等级。
export function deriveAutoStage({ lead, grade, hasUploadedEvidence, hasConfirmedAppointment = false,
  hasClearProposalSignal = false, confirmedDeal = false }) {
  const crm = lead?.crmV2 ?? {};
  const is = stage => crm.terminalType === stage || crm.stage === stage;
  if (confirmedDeal || is('won')) return { stage:'won', source:'deal', basis:stageDefaults.won };
  if (lead?.wecom?.removed) return { stage:'lost', source:'system', basis:removedBasis };
  for (const stage of ['lost', 'sleeping']) {
    if (is(stage)) return { stage, source:crm.stageSource || 'manual', basis:crm.stageBasis || stageDefaults[stage] };
  }
  const level = !grade?.nonTarget && grade?.grade;
  if (level === 'S' || hasConfirmedAppointment) return { stage:'appointed', source:'auto',
    basis:hasConfirmedAppointment && grade?.grade !== 'S' ? '已核实预约或到访安排，自动进入预约体验' : '客户原话达到 S 级高意向，自动进入预约体验' };
  if (level === 'A' || hasClearProposalSignal) return { stage:'proposal', source:'auto',
    basis:grade?.grade === 'A' ? '客户原话询问价格或课程细节，自动进入方案沟通' : '已识别客户明确需求与咨询关注点，自动进入方案沟通' };
  const stage = hasUploadedEvidence ? 'contacting' : 'new';
  return { stage, source:'auto', basis:stageDefaults[stage] };
}

export function applyAutoStage(lead, derived, { now = Date.now(), evidenceSignature = '', evidenceChanged = false } = {}) {
  const crm = lead?.crmV2;
  if (!crm) return null;
  const { stage, source, basis } = derived;
  const oldManual = !crm.stageSource && crm.audit?.find(entry => entry.changes?.stage)?.source === 'command';
  if ((crm.stageSource === 'manual' || oldManual) && source !== 'deal' && source !== 'system') {
    if (!evidenceSignature || crm.stageManualSignature === evidenceSignature ||
        (crm.stageManualSignature == null && !evidenceChanged) || source === 'manual') return null;
  }
  if (stage === crm.stage && source === crm.stageSource && basis === crm.stageBasis) return null;
  const at = new Date(typeof now === 'function' ? now() : now).toISOString();
  const fields = { stage, stageSource:source, stageBasis:basis, stageAutoUpdatedAt:at, stageManualSignature:null };
  const changes = {};
  for (const key of ['stage','stageSource','stageBasis']) {
    if (crm[key] !== fields[key]) changes[key] = [crm[key] ?? null, fields[key]];
  }
  return { ...lead, crmV2:{ ...crm, ...fields, audit:appendAudit(crm, { at, source:'auto-stage', changes }) } };
}
