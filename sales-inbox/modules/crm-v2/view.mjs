import { isManualCustomer } from '../../customer-keys.mjs';
import { crmBusinessDate, dateInTimezone } from '../../business-clock.mjs';
import { isTopProspect } from './grade-review.mjs';
import { stageDefaults, removedBasis } from './auto-stage.mjs';
import { sabcGradeView, terminalTypes } from './legacy-mapping.mjs';

export const bucketOrder = Object.freeze(['P0_URGENT', 'P1_OVERDUE', 'P1_DUE', 'P2_WAITING', 'P3_CLOSED']);

export function isPipelineProspect(lead, grade) {
  const crm = lead.crmV2;
  return !terminalTypes.includes(crm?.terminalType) && !terminalTypes.includes(crm?.stage) &&
    !lead.wecom?.removed && isTopProspect(grade);
}

export function actionBucket(crmV2, facts, { now, grade, today = dateInTimezone(now) } = {}) {
  if (!crmV2) return null;
  if (!today) throw new TypeError('now must be a valid instant');
  const chat = facts && facts.count !== 0 ? facts : null;
  const touchedToday = dateInTimezone(crmV2.lastTouchAt) === today;
  const result = (bucket, reason, dueDate = null) => ({
    bucket, reason, dueDate, touchedToday, evidenceCoverage: chat ? 'chat' : 'none',
    ...(crmV2.contactRestricted ? { contactRestricted: true } : {}),
  });

  if (crmV2.terminalType === 'won' || crmV2.terminalType === 'lost') return result('P3_CLOSED', 'terminal_closed');
  if (crmV2.contactRestricted) return result('P2_WAITING', 'contact_restricted');
  if (crmV2.terminalType === 'sleeping') {
    const wake = crmBusinessDate(crmV2.wakeAt);
    if (wake && wake > today) return result('P3_CLOSED', 'sleeping_waiting', wake);
    if (wake && wake < today) return result('P1_OVERDUE', 'sleeping_overdue', wake);
    return result('P1_DUE', 'sleeping_due', wake);
  }

  if (crmV2.stage === 'new' && !crmV2.firstContactAt && !chat?.firstOutgoingAt) return result('P0_URGENT', 'never_contacted');
  if ((grade ?? sabcGradeView(crmV2, now)).returning) return result('P0_URGENT', 'returning');
  if (touchedToday) return result('P2_WAITING', 'touched_today');
  const follow = crmBusinessDate(crmV2.nextFollowAt);
  if (follow && follow < today) return result('P1_OVERDUE', 'follow_overdue', follow);
  if (follow === today) return result('P1_DUE', 'follow_due', follow);
  return result('P2_WAITING', 'waiting', follow);
}

export function bucketCounts(items) {
  const counts = Object.fromEntries(bucketOrder.map(bucket => [bucket, 0]));
  for (const item of items) {
    const bucket = item?.actionBucket?.bucket ?? item?.bucket;
    if (Object.hasOwn(counts, bucket)) counts[bucket]++;
  }
  return counts;
}

export function screenshotUploadStatus(lead, committedAt, now) {
  const crm = lead?.crmV2;
  const owner = lead?.owner?.id;
  const assigned = typeof owner === 'string' && owner.trim() && !owner.startsWith('unclaimed-');
  const eligible = ['contacting', 'proposal', 'appointed'].includes(crm?.stage) ||
    isTopProspect(sabcGradeView(crm, now));
  return { lastUploadedAt: committedAt == null ? null : new Date(committedAt).toISOString(),
    suggested: Boolean(assigned && crm && !terminalTypes.includes(crm.terminalType) && !terminalTypes.includes(crm.stage) &&
      eligible && (committedAt == null || committedAt <= now - 7 * 86400000)) };
}

// 第一层「系统状态标」：只读，由状态派生，前端不可编辑。旧版无 custom/product 之分的标签（需求、渠道等）原样附在后面，
// 因为前端收到 systemTags 数组后不再从 tags 里自己派生。
export function systemTags(lead, crm, grade, bucket) {
  const labels = [crm.identity==='teacher' && '老师', crm.identity==='teacher' && isTopProspect(grade) && !crm.contactRestricted && '核实谁拍板、谁付款', !grade.nonTarget && ['chain_owner', 'single_owner'].includes(crm.identity) && '目标客户', grade.nonTarget && '非目标',
    bucket?.reason === 'never_contacted' && '未首联', grade.reviewDue && '待复核', grade.returning && '回流',
    crm.terminalType === 'sleeping' && '休眠', lead.wecom?.removed && '已删', crm.contactRestricted && '勿扰',
    bucket?.touchedToday && '今日已跟进'];
  for (const tag of crm.tags ?? []) if (!['custom', 'product'].includes(tag?.kind) && tag?.value) labels.push(String(tag.value));
  return [...new Set(labels.filter(Boolean))];
}

export function manualFields(lead) {
  if (!isManualCustomer(lead)) return { manualEntry: false };
  const { organization, contact, sourceNote } = lead.manualEntry;
  return { manualEntry: true, ...(organization && { organization }), ...(contact && { contact }), ...(sourceNote && { sourceNote }) };
}

export function crmCardView(lead, facts, { now, lastScreenshotAt } = {}) {
  const crm = lead?.crmV2;
  if (!crm) return null;
  const grade = sabcGradeView(crm, now);
  const bucket = actionBucket(crm, facts, { now, grade });
  return {
    id: lead.id, name: lead.name, ...manualFields(lead), ownerId: lead.owner?.id ?? null, stage: crm.stage,
    stageSource: crm.stageSource || (crm.stage === 'won' ? 'deal' : crm.stage === 'lost' && lead.wecom?.removed ? 'system' :
      ['sleeping','lost'].includes(crm.stage) ? 'manual' : 'auto'),
    stageBasis: crm.stageBasis || (crm.stage === 'lost' && lead.wecom?.removed ? removedBasis : stageDefaults[crm.stage] || ''),
    stageAutoUpdatedAt: crm.stageAutoUpdatedAt ?? null,
    terminalType: crm.terminalType ?? null, terminalReason: crm.terminalReason ?? '',
    wakeAt: crmBusinessDate(crm.wakeAt), nextFollowAt: crmBusinessDate(crm.nextFollowAt), nextStep: crm.nextStep ?? '',
    grade, ...(crm.gradeSuggestion && { gradeSuggestion: crm.gradeSuggestion }), tags: crm.tags ?? [],
    contactRestricted: Boolean(crm.contactRestricted), aiPendingSuggestion: crm.aiPendingSuggestion?.type === 'won' ? null : crm.aiPendingSuggestion ?? null,
    ...(lastScreenshotAt !== undefined && { screenshotUpload: screenshotUploadStatus(lead, lastScreenshotAt, now) }),
    actionBucket: bucket, systemTags: systemTags(lead, crm, grade, bucket),
  };
}
