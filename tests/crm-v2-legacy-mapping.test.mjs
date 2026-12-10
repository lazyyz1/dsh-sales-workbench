import assert from 'node:assert/strict';
import test from 'node:test';
import { customerLifecycle } from '../sales-inbox/customer-lifecycle.mjs';
import { manualChatGrade } from '../sales-inbox/chat-grading.mjs';
import { legacyFieldsFor, legacyGradeEvent, legacyToCrmV2, newMessageAfterTerminal, sabcGradeView } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';

const today = '2026-12-10';
const owner = { id: 'P-1', name: '王硕' };
const lead = extra => ({ id: 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa', owner, stage: '待首联', events: [], ...extra });
const map = (extra, input = {}) => legacyToCrmV2({ lead: lead(extra), today, ...input });
const ai = grade => ({ grade, source: 'AI' });

test('没联系过的新客：new + 待评估', () => {
  const { crmV2, notes } = map({}, { chatGrade: { grade: '待评估', source: '' } });
  assert.equal(crmV2.stage, 'new');
  assert.equal(crmV2.terminalType, null);
  assert.equal(crmV2.sabcGrade, 'pending');
  assert.equal(crmV2.gradeSource, null);
  assert.deepEqual(notes, []);
});

test('联系过且有计划：contacting，计划原样带过来', () => {
  const { crmV2 } = map({ stage: '已跟进', nextAt: '2026-12-12', nextStep: '发报价' }, { chatGrade: ai('A') });
  assert.equal(crmV2.stage, 'contacting');
  assert.equal(crmV2.nextFollowAt, '2026-12-12');
  assert.equal(crmV2.nextStep, '发报价');
  assert.equal(crmV2.sabcGrade, 'A');
  assert.equal(crmV2.gradeSource, 'ai');
});

test('有过销售外发也算联系过', () => {
  assert.equal(legacyToCrmV2({ lead: lead({}), today, firstOutgoingAt: '2026-12-01T10:00:00Z' }).crmV2.stage, 'contacting');
});

test('客户删好友：lost / customer_deleted，计划归档', () => {
  const { crmV2, notes } = map({ wecom: { removed: true }, queueOverride: 'closed', nextAt: '2026-12-12', nextStep: '回访' });
  assert.equal(crmV2.terminalType, 'lost');
  assert.equal(crmV2.terminalReason, 'customer_deleted');
  assert.equal(crmV2.nextFollowAt, null);
  assert.ok(notes.includes('terminal_plan_archived'));
});

test('人工结束或 stage 已结束：lost / legacy_closed', () => {
  for (const extra of [{ queueOverride: 'closed' }, { stage: '已结束' }]) {
    const { crmV2, notes } = map(extra);
    assert.equal(crmV2.stage, 'lost');
    assert.equal(crmV2.terminalReason, 'legacy_closed');
    assert.ok(notes.includes('legacy_closed_without_reason'));
  }
});

test('确认过的成交优先于删好友：won，并提示成交后客户又开口', () => {
  const { crmV2, notes } = map({ wecom: { removed: true } }, {
    confirmedDeal: { amount: 3980, product: '三天两夜营', date: '2026-12-01', confirmedAt: '2026-12-01T08:00:00Z' },
    lastIncomingAt: '2026-12-05T08:00:00Z',
  });
  assert.equal(crmV2.terminalType, 'won');
  assert.equal(crmV2.terminalReason, '已成交 ¥3980（三天两夜营）');
  assert.ok(notes.includes('won_customer_spoke_after_deal'));
});

test('AI 判「不要了」不再直接结案，只留待确认建议', () => {
  const outcome = { state: 'closed', quote: '不需要了', at: '2026-12-05T08:00:00Z', evidenceId: 'e1' };
  const { crmV2, notes } = map({ stage: '已跟进' }, { outcome, lastIncomingAt: '2026-12-05T08:00:00Z' });
  assert.equal(crmV2.terminalType, null);
  assert.equal(crmV2.stage, 'contacting');
  assert.deepEqual(crmV2.aiPendingSuggestion, { type: 'lost', reason: 'refused', quote: '不需要了', evidenceId: 'e1', at: outcome.at });
  assert.ok(notes.includes('ai_close_downgraded_to_suggestion'));
});

test('AI「以后再说」变成休眠建议，带唤醒日', () => {
  const outcome = { state: 'later', quote: '下个月再看', until: '2027-01-05', at: '2026-12-05T08:00:00Z' };
  assert.deepEqual(map({ stage: '已跟进' }, { outcome }).crmV2.aiPendingSuggestion,
    { type: 'sleeping', wakeAt: '2027-01-05', quote: '下个月再看', evidenceId: null, at: outcome.at });
});

test('AI「可能成交」已确认或已驳回的不再建议', () => {
  const outcome = { state: 'won', quote: '钱转了', at: '2026-12-05T08:00:00Z', amount: 100 };
  assert.equal(map({}, { outcome }).crmV2.aiPendingSuggestion.type, 'won');
  assert.equal(map({}, { outcome, outcomeStatus: 'dismissed' }).crmV2.aiPendingSuggestion, null);
});

test('客户在 AI 判断之后又说话，建议作废', () => {
  const outcome = { state: 'closed', quote: '不要了', at: '2026-12-05T08:00:00Z' };
  assert.equal(map({}, { outcome, lastIncomingAt: '2026-12-06T08:00:00Z' }).crmV2.aiPendingSuggestion, null);
});

test('旧 D 级：评级记为人工 C，限制联系并清掉计划', () => {
  const { crmV2, notes } = map({ stage: '已跟进', grade: 'D', cReason: '客户投诉', nextAt: '2026-12-12', nextStep: '再问问' },
    { chatGrade: ai('B') });
  assert.equal(crmV2.sabcGrade, 'C');
  assert.equal(crmV2.gradeSource, 'manual');
  assert.equal(crmV2.contactRestricted, true);
  assert.equal(crmV2.contactRestrictionReason, '客户投诉');
  assert.equal(crmV2.nextFollowAt, null);
  assert.ok(notes.includes('legacy_d_grade') && notes.includes('restricted_plan_cleared'));
});

test('联系限制里写了「不要再联系」也算限制', () => {
  assert.equal(map({ contactRestriction: '客户说以后不要再联系我' }).crmV2.contactRestricted, true);
  assert.equal(map({ contactRestriction: '只接受微信' }).crmV2.contactRestricted, false);
});

test('购买事项被叫停且没有放行：限制联系', () => {
  const purchase = { active: { restriction: { status: 'stopped', allowance: null } }, items: [{ name: '三坊' }, { name: '三坊' }] };
  const { crmV2 } = map({ source: '活码-抖音' }, { purchase });
  assert.equal(crmV2.contactRestricted, true);
  assert.deepEqual(crmV2.tags, [{ kind: 'channel', value: '活码-抖音' }, { kind: 'product', value: '三坊' }]);
});

test('待二次激活且没计划：今天到期', () => {
  const { crmV2, notes } = map({ stage: '已跟进', queueOverride: 'reactivate' });
  assert.equal(crmV2.nextFollowAt, today);
  assert.ok(notes.includes('reactivate_due_today'));
});

test('坏日期丢弃并记录', () => {
  const { crmV2, notes } = map({ stage: '已跟进', nextAt: '下周' });
  assert.equal(crmV2.nextFollowAt, null);
  assert.ok(notes.includes('invalid_next_at_dropped'));
});

test('评级来源：人工、规则、聊天评级关闭时退回旧等级', () => {
  assert.equal(map({}, { chatGrade: { grade: 'S', source: '人工' } }).crmV2.gradeSource, 'manual');
  assert.equal(map({}, { chatGrade: { grade: 'C', source: '规则' } }).crmV2.gradeSource, 'rule');
  const fallback = map({ grade: 'B' }).crmV2;
  assert.deepEqual([fallback.sabcGrade, fallback.gradeSource], ['B', 'manual']);
  assert.equal(map({ grade: 'B' }, { chatGrade: { grade: '待评估', source: '' } }).crmV2.sabcGrade, 'pending');
});

test('入参校验', () => {
  assert.throws(() => legacyToCrmV2({ lead: null, today }), TypeError);
  assert.throws(() => legacyToCrmV2({ lead: lead({}), today: '12/10' }), TypeError);
});

test('反向写回：旧 customerLifecycle 读出的队列和 crmV2 一致', () => {
  const apply = (base, patch) => {
    const next = { ...base, ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next[key];
    return next;
  };
  const contacted = lead({ stage: '已跟进', queueOverride: 'closed' });
  const lost = apply(contacted, legacyFieldsFor({ stage: 'lost', terminalType: 'lost' }, contacted));
  assert.equal(customerLifecycle(lost).queueStatus, 'closed');
  assert.equal(lost.nextAt, '');

  const reopened = apply(lead({ stage: '已结束' }), legacyFieldsFor({ stage: 'contacting', terminalType: null, nextFollowAt: '2026-12-11', nextStep: '回访' }, { stage: '已结束' }));
  assert.equal(customerLifecycle(reopened).queueStatus, 'following');
  assert.equal(reopened.stage, '待首联');
  assert.equal(reopened.nextAt, '2026-12-11');

  const sleeping = apply(contacted, legacyFieldsFor({ stage: 'sleeping', terminalType: 'sleeping', wakeAt: '2027-01-05' }, contacted));
  assert.equal(customerLifecycle(sleeping).queueStatus, 'following');
  assert.equal(sleeping.nextAt, '2027-01-05');

  const fresh = apply(lead({ queueOverride: 'following' }), legacyFieldsFor({ stage: 'new', terminalType: null }));
  assert.equal(Object.hasOwn(fresh, 'queueOverride'), false);
  assert.equal(customerLifecycle(fresh).queueStatus, 'first');

  assert.throws(() => legacyFieldsFor({ stage: 'unknown' }), TypeError);
});

test('人工改评级写的旧事件能被聊天评级认出来', () => {
  const event = legacyGradeEvent({ fromGrade: 'B', toGrade: 'A', reason: '主动问价', actor: '王硕', actorId: 'P-1', at: '2026-12-10T02:00:00Z' });
  const graded = manualChatGrade({ events: [event] }, '2026-12-09T02:00:00Z');
  assert.equal(graded.grade, 'A');
  assert.equal(graded.reason, '主动问价');
  assert.throws(() => legacyGradeEvent({ toGrade: 'D' }), TypeError);
});

test('AI 等级存原始值，读的时候按同一规则降级，不会重复降', () => {
  const lastCustomerAt = '2026-12-01T02:00:00Z';
  const { crmV2 } = map({ stage: '已跟进' }, { chatGrade: { grade: 'A', aiGrade: 'S', source: 'AI', lastCustomerAt } });
  assert.deepEqual([crmV2.sabcGrade, crmV2.gradeLastCustomerAt], ['S', lastCustomerAt]);
  assert.equal(sabcGradeView(crmV2, Date.parse('2026-12-02T02:00:00Z')).grade, 'S');
  assert.equal(sabcGradeView(crmV2, Date.parse('2026-12-03T02:00:00Z')).grade, 'A');
  assert.equal(sabcGradeView(crmV2, Date.parse('2026-12-10T02:00:00Z')).grade, 'A');
  const manual = map({}, { chatGrade: { grade: 'B', source: '人工', lastCustomerAt } }).crmV2;
  assert.equal(sabcGradeView(manual, Date.parse('2027-01-10T02:00:00Z')).grade, 'B');
  assert.equal(sabcGradeView(map({}).crmV2, Date.now()).grade, 'pending');
});

test('结案时间和结案后新消息提示', () => {
  const won = map({}, { confirmedDeal: { amount: 1, date: '2026-12-01', confirmedAt: '2026-12-01T08:00:00Z' } }).crmV2;
  assert.equal(won.terminalAt, '2026-12-01T08:00:00.000Z');
  assert.equal(newMessageAfterTerminal(won, '2026-12-02T00:00:00Z'), true);
  assert.equal(newMessageAfterTerminal(won, '2026-11-30T00:00:00Z'), false);
  const removed = map({ wecom: { removed: true }, events: [{ type: 'wecom-removed', at: '2026-12-03T00:00:00Z' }] }).crmV2;
  assert.equal(removed.terminalAt, '2026-12-03T00:00:00Z');
  const closed = map({ queueOverride: 'closed', events: [
    { type: 'queue-status', toQueue: 'closed', at: '2026-11-01T00:00:00Z' },
    { type: 'queue-status', toQueue: 'closed', at: '2026-11-20T00:00:00Z' },
    { type: 'queue-status', toQueue: 'following', at: '2026-11-25T00:00:00Z' }] }).crmV2;
  assert.equal(closed.terminalAt, '2026-11-20T00:00:00Z');
  assert.equal(newMessageAfterTerminal(map({ stage: '已跟进' }).crmV2, '2026-12-02T00:00:00Z'), false);
  assert.equal(newMessageAfterTerminal(map({ queueOverride: 'closed' }).crmV2, '2026-12-02T00:00:00Z'), false);
});
