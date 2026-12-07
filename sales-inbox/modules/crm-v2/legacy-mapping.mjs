// 旧状态 → crmV2 的纯函数映射（只算，不读库、不写库）。
// 旧系统里同时存在：两套队列状态（customer-lifecycle / follow-status）、三代评级（sales / purchase / chat）、
// 热度、AI outcome。这里把它们收敛成 crmV2 的 3 个维度，并给出反向写回旧字段的规则，供迁移和双向兼容写入共用。
import { customerLifecycle } from '../../customer-lifecycle.mjs';
import { contactStopPattern } from '../../purchase-grading.mjs';
import { applyChatDecay } from '../../chat-grading.mjs';

export const crmV2Schema = 1;
export const activeStages = Object.freeze(['new', 'contacting', 'proposal', 'appointed']);
export const terminalTypes = Object.freeze(['won', 'sleeping', 'lost']);
export const crmStages = Object.freeze([...activeStages, ...terminalTypes]);
export const sabcGrades = Object.freeze(['S', 'A', 'B', 'C', 'pending']);
export const lostReasons = Object.freeze({
  customer_deleted: '客户删好友',
  refused: '明确拒绝',
  budget: '预算不符',
  irrelevant: '同行或广告',
  legacy_closed: '旧系统已结束（原因未记录）',
  pc_closed: '在旧版工作台手动结束（未选原因）',
});

const day = /^\d{4}-\d{2}-\d{2}$/;
const validDay = value => typeof value === 'string' && day.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
const ms = value => { const at = Date.parse(value); return Number.isFinite(at) ? at : null; };
const text = (value, max) => String(value ?? '').trim().slice(0, max);
const gradeSources = { 人工: 'manual', 规则: 'rule' };

function dealReason(deal) {
  const amount = Number(deal.amount);
  return '已成交' + (Number.isFinite(amount) && amount > 0 ? ' ¥' + amount : '') + (deal.product ? '（' + text(deal.product, 30) + '）' : '');
}

// 客户在 outcome 那句话之后又开口了，旧逻辑就不再采信；这里沿用同一判断
function stillCurrent(outcome, lastIncomingAt) {
  const said = ms(outcome?.at);
  const lastIn = ms(lastIncomingAt);
  return !(said !== null && lastIn !== null && lastIn > said + 1000);
}

function aiSuggestion(outcome, outcomeStatus, lastIncomingAt) {
  if (!outcome || !stillCurrent(outcome, lastIncomingAt)) return null;
  const source = { quote: text(outcome.quote, 200), evidenceId: outcome.evidenceId || null, at: outcome.at || null };
  if (outcome.state === 'closed') return { type: 'lost', reason: 'refused', ...source };
  if (outcome.state === 'later') return { type: 'sleeping', wakeAt: validDay(outcome.until), ...source };
  if (outcome.state === 'won' && !['confirmed', 'dismissed', 'revoked'].includes(outcomeStatus)) {
    const amount = Number(outcome.amount);
    return { type: 'won', product: text(outcome.product, 30) || null, amount: Number.isFinite(amount) && amount > 0 ? amount : null, ...source };
  }
  return null;
}

function gradeOf(lead, chatGrade, notes) {
  if (lead.grade === 'D') {
    notes.push('legacy_d_grade');
    return { sabcGrade: 'C', gradeSource: 'manual', gradeLastCustomerAt: null };
  }
  if (chatGrade && ['S', 'A', 'B', 'C'].includes(chatGrade.grade)) {
    const gradeSource = gradeSources[chatGrade.source] || 'ai';
    // AI 等级存降级前的原始值，读的时候由 sabcGradeView() 按同一规则降级
    if (gradeSource === 'ai' && ['S', 'A', 'B', 'C'].includes(chatGrade.aiGrade)) {
      return { sabcGrade: chatGrade.aiGrade, gradeSource, gradeLastCustomerAt: chatGrade.lastCustomerAt || null };
    }
    return { sabcGrade: chatGrade.grade, gradeSource, gradeLastCustomerAt: null };
  }
  // 聊天评级未开启（如画像验收模式）时才退回旧人工等级
  if (!chatGrade && ['S', 'A', 'B', 'C'].includes(lead.grade)) return { sabcGrade: lead.grade, gradeSource: 'manual', gradeLastCustomerAt: null };
  return { sabcGrade: 'pending', gradeSource: null, gradeLastCustomerAt: null };
}

function contactRestrictionOf(lead, purchase) {
  if (lead.grade === 'D') return { contactRestricted: true, contactRestrictionReason: text(lead.cReason || lead.contactRestriction, 240) || '旧 D 级拒联' };
  if (contactStopPattern.test(lead.contactRestriction || '')) {
    return { contactRestricted: true, contactRestrictionReason: text(lead.contactRestriction, 240) };
  }
  const restriction = purchase?.active?.restriction;
  if (restriction?.status === 'stopped' && !restriction.allowance) {
    return { contactRestricted: true, contactRestrictionReason: '客户要求不再联系（购买事项证据）' };
  }
  return { contactRestricted: false, contactRestrictionReason: '' };
}

function tagsOf(lead, purchase) {
  const tags = [];
  const source = text(lead.source, 60);
  if (source) tags.push({ kind: 'channel', value: source });
  for (const item of purchase?.items || []) {
    const name = text(item?.name, 60);
    if (name && !tags.some(tag => tag.kind === 'product' && tag.value === name)) tags.push({ kind: 'product', value: name });
  }
  return tags;
}

/**
 * 旧客户卡 → crmV2。
 * @param {object} input
 * @param {object} input.lead            customers.body
 * @param {object} [input.chatGrade]     chatGrading.view(lead)；未开启聊天评级时不传
 * @param {object} [input.confirmedDeal] deals.latestConfirmed(lead.id)
 * @param {object} [input.outcome]       最新画像的 portrait.card.outcome
 * @param {string} [input.outcomeStatus] outcome 为 won 时 deals.evidenceMatch(...).status
 * @param {object} [input.purchase]      gradeSuggestions.rating(lead)
 * @param {string} [input.firstOutgoingAt]
 * @param {string} [input.lastIncomingAt] 最新一条客户消息时间
 * @param {string} input.today           业务时区的 YYYY-MM-DD
 * @returns {{ crmV2: object, notes: string[] }} notes 记录有损或需要人工复核的点，写进迁移报告
 */
export function legacyToCrmV2({ lead, chatGrade, confirmedDeal, outcome, outcomeStatus, purchase, firstOutgoingAt, lastIncomingAt, today }) {
  if (!lead || typeof lead !== 'object') throw new TypeError('lead is required');
  if (!validDay(today)) throw new TypeError('today must be YYYY-MM-DD');
  const notes = [];
  const lifecycle = customerLifecycle(lead, firstOutgoingAt);
  // 不受人工覆盖和「已结束」影响，单看有没有联系过
  const contacted = customerLifecycle({ ...lead, queueOverride: undefined, stage: lead.stage === '已结束' ? '' : lead.stage },
    firstOutgoingAt).queueStatus === 'following';
  const plan = lifecycle.rawPlan;

  let stage, terminalType = null, terminalReason = '', terminalAt = null;
  const latestEvent = match => (lead.events || []).filter(event => event && match(event) && ms(event.at) !== null)
    .sort((a, b) => ms(b.at) - ms(a.at))[0]?.at || null;
  if (confirmedDeal) {
    stage = terminalType = 'won';
    terminalReason = dealReason(confirmedDeal);
    const lastIn = ms(lastIncomingAt), dealAt = ms(confirmedDeal.confirmedAt) ?? ms(confirmedDeal.date + 'T23:59:59.999+08:00');
    terminalAt = dealAt === null ? null : new Date(dealAt).toISOString();
    // 旧逻辑：成交后客户又来问会自动回到跟进中；新规则终态不自动回流，只提示销售
    if (lastIn !== null && dealAt !== null && lastIn > dealAt) notes.push('won_customer_spoke_after_deal');
  } else if (lead.wecom?.removed) {
    stage = terminalType = 'lost';
    terminalReason = 'customer_deleted';
    terminalAt = latestEvent(event => event.type === 'wecom-removed');
  } else if (lifecycle.isClosed) {
    stage = terminalType = 'lost';
    terminalReason = 'legacy_closed';
    terminalAt = latestEvent(event => event.type === 'queue-status' && event.toQueue === 'closed');
    notes.push('legacy_closed_without_reason');
  } else {
    stage = contacted ? 'contacting' : 'new';
  }
  if (terminalType && (plan.nextAt || plan.nextStep)) notes.push('terminal_plan_archived');

  const restriction = contactRestrictionOf(lead, purchase);
  let nextFollowAt = null, nextStep = '';
  if (!terminalType) {
    nextStep = text(plan.nextStep, 200);
    nextFollowAt = validDay(plan.nextAt);
    if (plan.nextAt && !nextFollowAt) notes.push('invalid_next_at_dropped');
    if (!nextFollowAt && lead.queueOverride === 'reactivate') {
      // 旧「待二次激活」= 今天就该主动联系
      nextFollowAt = today;
      notes.push('reactivate_due_today');
    }
    if (restriction.contactRestricted && (nextFollowAt || nextStep)) {
      nextFollowAt = null;
      nextStep = '';
      notes.push('restricted_plan_cleared');
    }
  }

  const suggestion = terminalType ? null : aiSuggestion(outcome, outcomeStatus, lastIncomingAt);
  // 旧逻辑里 AI 说「不要了」会直接判结束；新规则只留待确认建议
  if (suggestion?.type === 'lost' && !terminalType) notes.push('ai_close_downgraded_to_suggestion');

  return {
    crmV2: {
      schema: crmV2Schema,
      stage, terminalType, terminalReason, terminalAt,
      wakeAt: null,
      nextFollowAt, nextStep,
      ...gradeOf(lead, chatGrade, notes),
      tags: tagsOf(lead, purchase),
      ...restriction,
      aiPendingSuggestion: suggestion,
    },
    notes,
  };
}

/**
 * crmV2 → 旧兼容字段（旧 PC、日报、Work Pulse 继续读这些）。
 * 返回要覆盖的字段；值为 undefined 的键表示删除该字段。
 * 成交（won）在旧系统里靠成交记录判定，调用方须同时走成交登记；这里只负责队列和计划字段。
 */
export function legacyFieldsFor(crmV2, lead = {}) {
  if (!crmStages.includes(crmV2?.stage)) throw new TypeError('invalid crmV2.stage');
  if (crmV2.terminalType === 'won' || crmV2.terminalType === 'lost') {
    return { queueOverride: 'closed', nextAt: '', nextStep: '' };
  }
  // 从「已结束」重开：和日报 queue-status 一样把旧 stage 放回待首联，否则旧逻辑仍判结束
  const reopen = lead.stage === '已结束' ? { stage: '待首联' } : {};
  if (crmV2.terminalType === 'sleeping') {
    // 旧系统没有休眠：用「跟进中 + 下次跟进日 = 唤醒日」表达，到期自然回到旧的待办里
    return { ...reopen, queueOverride: 'following', nextAt: crmV2.wakeAt || '', nextStep: crmV2.nextStep || '休眠到期，重新联系' };
  }
  return {
    ...reopen,
    queueOverride: crmV2.stage === 'new' ? undefined : 'following',
    nextAt: crmV2.nextFollowAt || '',
    nextStep: crmV2.nextStep || '',
  };
}

/** 读侧展示的 SABC：AI 等级按聊天评级同一规则（chat-sabc-v1）随客户沉默降级，人工和规则等级原样 */
export function sabcGradeView(crmV2, now) {
  const grade = crmV2?.sabcGrade || 'pending';
  if (crmV2?.gradeSource !== 'ai') return { grade, decayed: '' };
  return applyChatDecay(grade, crmV2.gradeLastCustomerAt, now);
}

/** 已成交 / 已流失的客户在结案之后又发了消息：只提示销售，不自动重开 */
export function newMessageAfterTerminal(crmV2, lastIncomingAt) {
  if (!['won', 'lost'].includes(crmV2?.terminalType)) return false;
  const closedAt = ms(crmV2.terminalAt), lastIn = ms(lastIncomingAt);
  return closedAt !== null && lastIn !== null && lastIn > closedAt;
}

/** 人工改 SABC 时写入的旧评级事件：chat-grading 的 manualChatGrade() 认这个格式 */
export function legacyGradeEvent({ fromGrade, toGrade, reason, actor, actorId, at }) {
  if (!['S', 'A', 'B', 'C'].includes(toGrade)) throw new TypeError('toGrade must be S/A/B/C');
  return { type: 'grade', decision: 'manual', fromGrade: fromGrade || '', toGrade, gradeReason: text(reason, 160),
    actor: actor || '', actorId: actorId || '', at };
}
