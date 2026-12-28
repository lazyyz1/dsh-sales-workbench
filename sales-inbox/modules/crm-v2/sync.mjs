// 旧入口写客户卡时，把旧字段的变化同步到 crmV2（纯函数）。
// 存储层 updateCustomer / insertCustomer 统一调用，覆盖旧 PC 日报、企微删除/恢复与换负责人、
// 历史聊天与跟进记录、Work Pulse 计划等所有旧写入点；新命令自己写 crmV2 时这里不再改动。
import { dateInTimezone } from '../../business-clock.mjs';
import { contactStopPattern } from '../../purchase-grading.mjs';
import { legacyToCrmV2 } from './legacy-mapping.mjs';
import { manualGradeFields, settleGradeReview } from './grade-review.mjs';
import { appendAudit } from './audit.mjs';
import { stageDefaults, removedBasis } from './auto-stage.mjs';

export { appendAudit, auditLimit } from './audit.mjs';

const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
const gradeLetters = ['S', 'A', 'B', 'C'];

function diff(before, after) {
  const changes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'audit') continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[key] = [before[key] ?? null, after[key] ?? null];
  }
  return changes;
}

function contactedAfter(lead) {
  return ['已首联', '已跟进'].includes(lead.stage) || Boolean(lead.firstFollowAt) || Number(lead.followStat?.outgoingCount) > 0 ||
    Boolean(lead.events?.some(event => event?.type === 'follow' && !event.revokedAt));
}

function closeAs(crm, reason, at) {
  return { ...crm, stage: 'lost', terminalType: 'lost', terminalReason: reason, terminalAt: at,
    stageSource: reason === 'customer_deleted' ? 'system' : 'manual', stageManualSignature:null,
    stageBasis: reason === 'customer_deleted' ? removedBasis : stageDefaults.lost, stageAutoUpdatedAt:at,
    wakeAt: null, nextFollowAt: null, nextStep: '', aiPendingSuggestion: null, gradeSuggestion: null };
}

function reopen(crm, lead, at) {
  const stage = contactedAfter(lead) ? 'contacting' : 'new';
  return { ...crm, gradeReviewAt: at, gradeReturnReason: '', stage, terminalType: null, terminalReason: '', terminalAt: null,
    stageSource:'auto', stageBasis:stageDefaults[stage], stageAutoUpdatedAt:at, stageManualSignature:null,
    wakeAt: null, nextFollowAt: validDay(lead.nextAt), nextStep: String(lead.nextStep || '').slice(0, 200), aiPendingSuggestion: null, gradeSuggestion: null };
}

// 新追加的事件：旧代码都是往 events 头部插入
function addedEvents(before, after) {
  const old = Array.isArray(before.events) ? before.events.length : 0;
  const now = Array.isArray(after.events) ? after.events : [];
  return now.length > old ? now.slice(0, now.length - old) : [];
}

function syncChanges(before, after, crm0, at, today) {
  let crm = { ...crm0 };
  const terminal = () => crm.terminalType === 'won' || crm.terminalType === 'lost';
  const removedChanged = Boolean(before.wecom?.removed) !== Boolean(after.wecom?.removed);

  if (removedChanged) {
    if (after.wecom?.removed && crm.terminalType !== 'won') crm = closeAs(crm, 'customer_deleted', at);
    else if (!after.wecom?.removed && crm.terminalReason === 'customer_deleted') crm = reopen(crm, after, at);
  } else {
    const wasClosed = before.queueOverride === 'closed' || before.stage === '已结束';
    const nowClosed = after.queueOverride === 'closed' || (after.stage === '已结束' && !['following', 'reactivate'].includes(after.queueOverride));
    if (!wasClosed && nowClosed && !terminal()) crm = closeAs(crm, 'pc_closed', at);
    else if (wasClosed && !nowClosed && terminal()) crm = reopen(crm, after, at);
    else if (after.queueOverride === 'reactivate' && before.queueOverride !== 'reactivate' && !crm.terminalType) {
      crm.nextFollowAt = validDay(after.nextAt) || today;
    }
  }

  if (before.stage !== after.stage && after.stage === '已跟进' && crm.stage === 'new' && crm.stageSource !== 'manual') {
    Object.assign(crm, { stage:'contacting', stageSource:'auto', stageBasis:stageDefaults.contacting, stageAutoUpdatedAt:at });
  }

  if (before.grade !== after.grade) {
    if (after.grade === 'D') {
      if (crm.stage !== 'won') Object.assign(crm, manualGradeFields('C', at));
      Object.assign(crm, { contactRestricted: true, contactRestrictionReason:
        String(after.cReason || after.contactRestriction || '旧 D 级拒联').slice(0, 240), nextFollowAt: null, nextStep: '' });
    } else if (crm.stage !== 'won' && gradeLetters.includes(after.grade)) {
      Object.assign(crm, manualGradeFields(after.grade, at));
    }
  }
  const graded = addedEvents(before, after).find(event => event?.type === 'grade' &&
    ['manual', 'adopted'].includes(event.decision) && gradeLetters.includes(String(event.toGrade || '').toUpperCase()));
  if (crm.stage !== 'won' && graded && after.grade !== 'D') {
    Object.assign(crm, manualGradeFields(String(graded.toGrade).toUpperCase(), at));
  }

  if ((before.contactRestriction || '') !== (after.contactRestriction || '') && after.grade !== 'D') {
    const text = String(after.contactRestriction || '').slice(0, 240);
    if (contactStopPattern.test(text)) Object.assign(crm, { contactRestricted: true, contactRestrictionReason: text });
    else if (crm.contactRestricted && crm.contactRestrictionReason === String(before.contactRestriction || '').slice(0, 240)) {
      Object.assign(crm, { contactRestricted: false, contactRestrictionReason: '' });
    }
  }
  // 转交会生成旧版问候计划，停联与结案约束以本次同步后的状态为准。
  if (crm.contactRestricted || terminal()) return { ...crm, nextFollowAt: null, nextStep: '' };
  const planChanged = (before.nextAt || '') !== (after.nextAt || '') || (before.nextStep || '') !== (after.nextStep || '');
  if (planChanged) {
    const nextAt = validDay(after.nextAt);
    const nextStep = String(after.nextStep || '').slice(0, 200);
    if (crm.terminalType === 'sleeping') {
      // 旧 PC 看到的休眠是「跟进中 + 下次跟进日 = 唤醒日」：改日期即改唤醒日，清空日期则唤醒
      if (nextAt) Object.assign(crm, { wakeAt: nextAt, nextStep });
      else crm = { ...reopen(crm, after, at), nextStep };
    } else if (!crm.terminalType) {
      // 待二次激活且没写日期：仍算今天到期
      Object.assign(crm, { nextFollowAt: nextAt || (after.queueOverride === 'reactivate' ? today : null), nextStep });
    }
  }
  return crm;
}

/**
 * 存储层写入钩子。
 * @param {object|null} before 写入前的客户卡（新建时为 null）
 * @param {object} after 旧代码准备写入的客户卡
 * @param {{ now: number, migrated: boolean }} context migrated：crmV2 迁移是否已完成，未完成时新客不初始化
 */
export function syncCrmV2OnWrite(before, after, { now, migrated, crmV2Written = false }) {
  if (crmV2Written || !after || typeof after !== 'object') return after;
  const at = new Date(now).toISOString();
  const today = dateInTimezone(now);
  if (!before) {
    if (after.crmV2 || !migrated) return after;
    const { crmV2 } = legacyToCrmV2({ lead: after, today });
    return { ...after, crmV2: { ...crmV2, audit: [{ at, source: 'create', changes: {} }] } };
  }
  if (!before.crmV2) return after;
  // 部分旧入口重建整张卡，只带认识的旧字段。
  if (!after.crmV2) after = { ...after, crmV2: before.crmV2 };
  const next = syncChanges(before, after, after.crmV2, at, today);
  const changes = diff(after.crmV2, next);
  if (!Object.keys(changes).length) return after;
  return { ...after, crmV2: { ...next, audit: appendAudit(next, { at, source: 'legacy', changes }) } };
}

/** 成交确认、登记或撤销后，按最新已确认成交更新 crmV2（成交记录在独立文档里，不经过客户卡写入） */
export function applyDealState(lead, confirmedDeal, { now }) {
  if (!lead?.crmV2) return undefined;
  const at = new Date(now).toISOString();
  const crm = lead.crmV2;
  if (!confirmedDeal && crm.terminalType !== 'won') return undefined;
  // 重开也从清空后的卡片取值，避免把存量成交前的排期重新带回 crmV2。
  const updated = { ...lead, nextAt: '', nextStep: '' };
  const planKeys = ['nextPurchaseId', 'nextOutreachChannel', 'workPulsePlan', 'workPulsePlanId', 'workPulseRevision'];
  if (lead.queueOverride === 'reactivate') planKeys.push('queueOverride');
  for (const key of planKeys) delete updated[key];
  let next, event;
  if (confirmedDeal) {
    const amount = Number(confirmedDeal.amount);
    const terminalAt = confirmedDeal.confirmedAt || confirmedDeal.createdAt || (crm.terminalType === 'won' && crm.terminalAt) || at;
    const frozen = crm.terminalType === 'won' ? { crm } : settleGradeReview(crm, terminalAt);
    event = frozen.event;
    next = { ...frozen.crm, gradeReturnReason: '', stage: 'won', terminalType: 'won', terminalAt,
      stageSource:'deal', stageBasis:stageDefaults.won, stageAutoUpdatedAt:terminalAt, stageManualSignature:null,
      terminalReason: '已成交' + (Number.isFinite(amount) && amount > 0 ? ' ¥' + amount : '') +
        (confirmedDeal.product ? '（' + String(confirmedDeal.product).slice(0, 30) + '）' : ''),
      wakeAt: null, nextFollowAt: null, nextStep: '', aiPendingSuggestion: null, gradeSuggestion: null };
  } else {
    if (updated.queueOverride === 'closed') delete updated.queueOverride;
    if (updated.stage === '已结束') updated.stage = '待首联';
    next = reopen(crm, updated, at);
  }
  const changes = diff(crm, next);
  if (!Object.keys(changes).length && !lead.nextAt && !lead.nextStep && !planKeys.some(key => lead[key])) return undefined;
  if (event) updated.events = [event, ...(lead.events || [])];
  updated.crmV2 = { ...next, audit: appendAudit(next, { at, source: 'deal', changes }) };
  return updated;
}

export const crmV2MigrationName = 'crm-v2-v1';

// PC 和手机都以最新的已确认成交计算客户状态。
export function latestDealState(lead, deals, now) {
  if (lead?.crmV2) return applyDealState(lead, deals.latestConfirmed(lead.id), { now: now() });
}

/**
 * 装配用：生成注册到 storage.setCustomerWriteHook() 的钩子。
 * 同步出错时不阻断旧写入（旧 PC、日报照常保存），只给 crmV2 打上 needsResync 由迁移/巡检补算。
 */
export function createCrmV2WriteHook({ storage, now = Date.now, log = console.error }) {
  let migrated = false;
  const isMigrated = () => migrated ||= Boolean(storage.read(db =>
    db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?').get(crmV2MigrationName)));
  return (before, after, { crmV2Written = false } = {}) => {
    if (crmV2Written) return after;
    try {
      return syncCrmV2OnWrite(before, after, { now: now(), migrated: isMigrated() });
    } catch (error) {
      log('[sales-inbox] crmV2 同步失败，已标记待补算', after?.id, error?.message);
      return after?.crmV2 ? { ...after, crmV2: { ...after.crmV2, needsResync: true } } : after;
    }
  };
}
