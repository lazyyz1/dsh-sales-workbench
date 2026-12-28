// 统一业务命令：手机端（和以后改造过的旧入口）改阶段、结案、计划、评级都走这里。
// 一次 updateCustomer(..., { expectedVersion }) 内同时写 crmV2、旧兼容字段、旧时间线事件和审计；
// 版本冲突 409。网络调用（VLM、飞书发布、SSE 通知）一律放在命令之外。
import { manualGradeFields, settleGradeReview } from './grade-review.mjs';
import { dateInTimezone } from '../../business-clock.mjs';
import { customerLifecycle, queueLabels } from '../../customer-lifecycle.mjs';
import { activeStages, crmStages, legacyFieldsFor, legacyGradeEvent, lostReasons } from './legacy-mapping.mjs';
import { appendAudit, latestDealState } from './sync.mjs';
import { applyAutoStage, deriveAutoStage, stageDefaults, stageEvidenceSignature, stageNames } from './auto-stage.mjs';

export class CrmCommandError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const patchKeys = new Set(['stage', 'stageMode', 'gradeMode', 'terminalReason', 'wakeAt', 'nextFollowAt', 'nextStep', 'sabcGrade', 'gradeReason', 'tags', 'dealId']);
const manualLostReasons = Object.keys(lostReasons).filter(key => !['legacy_closed', 'pc_closed'].includes(key));
const fail = (status, message, code) => { throw new CrmCommandError(status, message, code); };

function changed(before, after) {
  const changes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'audit') continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[key] = [before[key] ?? null, after[key] ?? null];
  }
  return changes;
}

function cleanTag(tag) {
  const kind = String(tag?.kind || '').trim(), value = String(tag?.value || '').trim();
  if (!/^[a-z_]{1,20}$/.test(kind) || !value || value.length > 60) fail(400, '标签格式有误');
  return { kind, value };
}

export function cleanTags(tags) {
  if (!Array.isArray(tags) || tags.length > 30) fail(400, '标签格式有误');
  return tags.map(cleanTag);
}

/**
 * 按补丁计算新的 crmV2（纯函数）。补丁里缺省的字段不改；可清空的字段传 null 清空。
 * stage 决定 terminalType：won / sleeping / lost 为终态，其余为活跃阶段。
 */
export function nextCrmState(crm, patch, { today, at }) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail(400, '提交内容有误');
  for (const key of Object.keys(patch)) if (!patchKeys.has(key)) fail(400, '不支持修改的字段：' + key);
  const next = { ...crm };
  const has = key => Object.hasOwn(patch, key);
  if (has('stageMode') && (patch.stageMode !== 'auto' || has('stage'))) fail(400, '自动阶段和手动阶段不能同时提交');
  if (has('gradeMode') && (patch.gradeMode !== 'auto' || has('sabcGrade') || has('gradeReason'))) fail(400, '自动评级和手动评级不能同时提交');
  if ((has('stageMode') || has('gradeMode')) && (crm.terminalType || !activeStages.includes(crm.stage) ||
      has('stage') && !activeStages.includes(patch.stage))) fail(409, '请先重新激活客户');
  if (has('gradeMode') && crm.gradeSource === 'manual') Object.assign(next, { gradeSource:null, sabcGrade:'pending', gradeReviewAt:null,
    gradeSuggestion:null, gradeReturnReason:'', gradeDowngradeReason:'', autoDowngraded:false, gradeAutoResetAt:at });

  if (has('stage')) {
    if (!crmStages.includes(patch.stage)) fail(400, '阶段无效');
    const terminal = activeStages.includes(patch.stage) ? null : patch.stage;
    if (patch.stage !== crm.stage) {
      Object.assign(next, { stage: patch.stage, terminalType: terminal, terminalReason: '', terminalAt: null, aiPendingSuggestion: null });
      if (!terminal) {
        next.wakeAt = null;
        if (crm.terminalType) next.gradeReviewAt = at;
      }
      if (terminal === 'won' || terminal === 'lost') next.gradeSuggestion = null;
    }
  }
  if (has('terminalReason')) next.terminalReason = patch.terminalReason === null ? '' : String(patch.terminalReason).trim().slice(0, 120);
  if (has('wakeAt')) next.wakeAt = patch.wakeAt;
  if (has('nextFollowAt')) next.nextFollowAt = patch.nextFollowAt;
  if (has('nextStep')) next.nextStep = patch.nextStep === null ? '' : String(patch.nextStep).trim().slice(0, 200);
  if (has('tags')) next.tags = cleanTags(patch.tags);
  if (has('sabcGrade')) {
    if (!['S', 'A', 'B', 'C'].includes(patch.sabcGrade)) fail(400, '请选择 S、A、B 或 C');
    if (crm.stage === 'won' || next.stage === 'won') fail(409, '已成交客户等级已冻结');
    Object.assign(next, manualGradeFields(patch.sabcGrade, at));
  }

  // 组合约束
  if (next.terminalType === 'lost') {
    if (!next.terminalReason || (next.stage !== crm.stage && !manualLostReasons.includes(next.terminalReason))) {
      fail(400, '请选择结束原因：' + manualLostReasons.map(key => lostReasons[key]).join(' / '));
    }
  }
  if (next.terminalType === 'won' && next.stage !== crm.stage && typeof patch.dealId !== 'string') {
    fail(409, '成交请先登记成交记录', 'DEAL_REQUIRED');
  }
  if (next.terminalType === 'sleeping') {
    if (!validDay(next.wakeAt) || next.wakeAt <= today) fail(400, '休眠必须设置今天以后的唤醒日期');
  } else if (next.wakeAt !== null && next.wakeAt !== undefined) {
    fail(400, '只有休眠客户可以设置唤醒日期');
  }
  if (next.terminalType) {
    if (has('nextFollowAt') && patch.nextFollowAt || has('nextStep') && patch.nextStep) fail(409, '客户已结案，重新激活后才能安排跟进');
    Object.assign(next, { nextFollowAt: null, nextStep: next.terminalType === 'sleeping' ? next.nextStep : '' });
  } else if (next.nextFollowAt !== null && next.nextFollowAt !== undefined && !validDay(next.nextFollowAt)) {
    fail(400, '下次跟进日期有误');
  }
  if (next.contactRestricted && (next.nextFollowAt || (!next.terminalType && next.nextStep && next.nextStep !== crm.nextStep))) {
    fail(409, '客户限制联系，请先核对联系许可', 'CONTACT_RESTRICTED');
  }
  if (next.terminalType && next.stage !== crm.stage) next.terminalAt = undefined; // 由命令填入当前时间
  next.nextFollowAt ??= null;
  next.wakeAt ??= null;
  return next;
}

function applyLegacyFields(lead, next, changes, patch, actor, at) {
  const legacy = legacyFieldsFor(next, lead);
  const updated = { ...lead, ...legacy, events: [...(lead.events || [])] };
  for (const [key, value] of Object.entries(legacy)) if (value === undefined) delete updated[key];
  // 旧 PC 时间线继续显示队列变化，和日报 queue-status 的事件格式一致
  const before = customerLifecycle(lead), after = customerLifecycle(updated);
  if (before.queueStatus !== after.queueStatus) {
    updated.events.unshift({ type: 'queue-status', actor: actor.name || '', actorId: actor.id, at, fromQueue: before.queueStatus,
      toQueue: after.queueStatus, text: queueLabels[before.queueStatus] + ' → ' + queueLabels[after.queueStatus], source: 'crm-v2' });
  }
  if (patch.sabcGrade && (changes.sabcGrade || changes.gradeSource)) {
    updated.events.unshift(legacyGradeEvent({ fromGrade: lead.crmV2.sabcGrade === 'pending' ? '' : lead.crmV2.sabcGrade, toGrade: next.sabcGrade,
      reason: patch.gradeReason, actor: actor.name, actorId: actor.id, at }));
  }
  return updated;
}

/**
 * @param {object} deps
 * @param {object} deps.storage 工作台存储（getCustomer / updateCustomer）
 * @param {object} deps.deals 同一工作台的成交服务（get / latestConfirmed）
 * @param {() => number} [deps.now]
 */
export function createCrmCommand({ storage, deals, now = Date.now, currentEvidenceSignature = stageEvidenceSignature,
  recomputeAutoStage = lead => deriveAutoStage({ lead, hasUploadedEvidence:Boolean(currentEvidenceSignature(lead)) }) }) {
  function write({ id, expectedVersion, actor, authorize, gradeEvidence }, prepare) {
    if (typeof id !== 'string' || !id) fail(400, '缺少客户');
    if (!Number.isSafeInteger(expectedVersion)) fail(400, '缺少客户版本，请刷新后重试');
    if (!actor?.id) fail(401, '请先登录');
    const time = now();
    const at = new Date(time).toISOString();
    const today = dateInTimezone(time);
    const row = storage.updateCustomer(id, lead => {
      authorize?.(lead);
      if (!lead.crmV2) fail(409, '客户数据还没升级，请稍后再试', 'CRM_NOT_MIGRATED');
      const crm = lead.crmV2;
      const { next, patch, decision, signature, events = [], previous = crm } = prepare(crm, { today, at });
      if (patch?.stage === 'won') {
        const deal = typeof patch.dealId === 'string' && patch.dealId.trim() && deals.get(patch.dealId);
        if (!deal || deal.customerId !== id || deal.status !== 'confirmed') fail(409, '请提供该客户已确认的成交记录', 'DEAL_REQUIRED');
        Object.assign(next, { stageSource:'deal', stageBasis:stageDefaults.won, stageManualSignature:null, stageAutoUpdatedAt:at });
      } else if (patch?.stage) {
        if (crm.stage === 'won' || crm.terminalType === 'won' || deals?.latestConfirmed?.(id)) fail(409, '请先在成交管理撤销成交');
        if (lead.wecom?.removed && patch.stage !== 'lost') fail(409, '客户已删除企微好友');
        Object.assign(next, { stageSource:'manual', stageBasis:'人工调整为' + stageNames[next.stage],
          stageManualSignature:currentEvidenceSignature(lead) || '' });
      } else if (patch?.stageMode === 'auto') {
        if (lead.wecom?.removed || deals?.latestConfirmed?.(id)) fail(409, '客户已结案');
        const derived = recomputeAutoStage({ ...lead, crmV2:next }, undefined, gradeEvidence);
        if (!activeStages.includes(derived.stage)) fail(409, '客户已结案');
        Object.assign(next, { stage:derived.stage, stageSource:derived.source, stageBasis:derived.basis,
          stageManualSignature:null, stageAutoUpdatedAt:at });
      }
      if (patch && next.terminalAt === undefined) next.terminalAt = at;
      if (next.terminalType && !crm.terminalType && !patch?.sabcGrade) {
        const settled = settleGradeReview(crm, at);
        if (settled.event) {
          Object.assign(next, { sabcGrade: settled.crm.sabcGrade, gradeReviewAt: at, gradeSinceAt: at,
            gradeDowngradeReason: settled.event.text, autoDowngraded: true, gradeSuggestion: null });
          events.push(settled.event);
        }
      }
      // 定级依据与阶段写在同一版本，人工操作保留在审计最前面。
      if (patch?.sabcGrade && gradeEvidence && !patch.stage && !patch.stageMode && !next.terminalType) {
        const candidate = { ...lead, crmV2:next };
        const derived = recomputeAutoStage(candidate, undefined, gradeEvidence);
        const staged = applyAutoStage(candidate, derived, { now:at });
        if (staged) Object.assign(next, staged.crmV2);
      }
      const changes = changed(previous, next);
      if (!Object.keys(changes).length && !events.length && !gradeEvidence) return lead;

      // 忽略只处理建议；保留旧队列的人工覆盖和原计划。
      const updated = patch ? applyLegacyFields(lead, next, changes, patch, actor, at) : { ...lead };
      if (events.length) updated.events = [...events, ...(updated.events || [])];
      updated.crmV2 = { ...next, audit: appendAudit(next, { at, source: 'command', actorId: actor.id,
        ...(gradeEvidence && { gradeEvidence }),
        ...(typeof patch?.dealId === 'string' && { dealId: patch.dealId }), ...(decision && { decision, signature }), changes }) };
      return updated;
    }, { expectedVersion, crmV2Written: true });
    return { id: row.id, version: row.version, crmV2: row.body.crmV2 };
  }

  function apply(input) {
    const { patch, tagGroups } = input;
    return write(input, (crm, context) => {
      const tagsOnly = tagGroups && !Object.keys(patch).length;
      const next = tagsOnly ? { ...crm } : nextCrmState(crm, patch, context);
      if (tagGroups) {
        next.tags = [...(crm.tags ?? []).filter(tag => !Object.hasOwn(tagGroups, tag.kind)),
          ...Object.values(tagGroups).flat().map(cleanTag)];
      }
      const custom = tags => (tags ?? []).filter(tag => tag.kind === 'custom');
      if (tagGroups?.custom || (patch.tags && JSON.stringify(custom(crm.tags)) !== JSON.stringify(custom(next.tags)))) {
        next.customTagsSetAt = context.at;
      }
      return { next, patch: tagsOnly ? undefined : patch };
    });
  }

  function confirmGrade(input) {
    return write(input, (crm, { at }) => {
      if (crm.terminalType || !['S','A','B','C'].includes(crm.sabcGrade)) fail(409, '当前客户没有可复核的在跟进等级');
      const settled = settleGradeReview(crm, at);
      const event = { type: 'grade-confirmed', at, actor: input.actor.name, actorId: input.actor.id,
        text: '确认等级不变（' + settled.crm.sabcGrade + ' 级）' };
      return { next: { ...settled.crm, gradeReviewAt: at }, events: [event, settled.event].filter(Boolean) };
    });
  }
  function resolveSuggestion(input) {
    const { decision, signature, wakeAt, actor } = input;
    return write(input, (crm, context) => {
      if (!['accept', 'dismiss'].includes(decision)) fail(400, '请选择采纳或忽略');
      const grade = crm.gradeSuggestion && crm.gradeSuggestion.signature === signature;
      const slot = grade ? 'gradeSuggestion' : 'aiPendingSuggestion';
      const suggestion = crm[slot];
      if (!suggestion) fail(409, '没有待确认的建议', 'NO_SUGGESTION');
      if (!signature || suggestion.signature !== signature) fail(409, '建议已变化，请刷新后重试', 'SUGGESTION_CHANGED');
      const { type } = suggestion;
      if (type === 'won') fail(409, '疑似成交建议已下线，请直接登记成交', 'NO_SUGGESTION');
      if (decision === 'dismiss') {
        const suggestionDismissed = { type, signature, at: context.at, actorId: actor.id };
        return { next: { ...crm, [slot]: null, [grade ? 'gradeSuggestionDismissed' : 'suggestionDismissed']: suggestionDismissed }, decision, signature };
      }
      let patch;
      if (type === 'grade') {
        if (crm.terminalType === 'won' || crm.terminalType === 'lost') fail(409, '客户已结案');
        patch = { sabcGrade: suggestion.grade, gradeReason: suggestion.reason };
        // 采纳回流等级保留休眠计划，唤醒由独立的阶段命令决定。
        const next = { ...crm, ...manualGradeFields(suggestion.grade, context.at) };
        return { next, patch, decision, signature };
      }
      if (type === 'lost') patch = { stage: type, terminalReason: suggestion.reason };
      else if (type === 'sleeping') patch = { stage: type, wakeAt: wakeAt ?? suggestion.wakeAt };
      else fail(400, '无法采纳此类建议');
      if (crm.terminalType === 'sleeping' && type !== 'sleeping') patch.wakeAt = null;
      const next = nextCrmState(crm, patch, context);
      next.aiPendingSuggestion = null;
      return { next, patch, decision, signature, previous: crm };
    });
  }
  function syncRegisteredDeal({ id, expectedVersion, authorize, actorId, legacyDealId }) {
    if (!Number.isSafeInteger(expectedVersion)) fail(400, '缺少客户版本，请刷新后重试');
    return storage.updateCustomer(id, lead => {
      authorize(lead);
      if (!lead.crmV2) fail(409, '客户数据还没升级，请稍后再试', 'CRM_NOT_MIGRATED');
      const updated = latestDealState(lead, deals, now);
      if (updated && actorId) updated.crmV2.audit[0].actorId = actorId;
      if (updated && legacyDealId) updated.crmV2.audit[0].dealId = legacyDealId;
      return updated ?? lead;
    }, { expectedVersion, crmV2Written: true });
  }
  return { apply, confirmGrade, resolveSuggestion, syncRegisteredDeal };
}
