import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

function plans() {
  let factory;
  const api = ['planEndpoint','planFields','planInitial','planTime','planDisabled','PlanEntry','planAcceptGroup','coachDraftNeedsPriceCheck'];
  const code = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + api.join(', ') + ' };');
  runInNewContext(code, { URL, URLSearchParams, Intl, window: { location: new URL('http://localhost/'),
    [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } } });
  const react = { useEffect() {}, useState: v => [v, () => {}], useRef: () => ({ current: null }),
    createElement: (type, props, ...children) => ({ type, props, children: children.flat() }) };
  return factory(() => react, { team: true });
}

const today = '2026-12-12';
const item = { id: 'task-a', customerId: 'c1', title: '回电核对教师时间', kind: 'call', origin: 'evidence',
  day: today, start: '15:30', end: '16:00', leadMinutes: 10, version: 4, state: 'open', bucket: 'soon' };

test('PC · 明确且独立的两项才可一起采纳，重复类型、冲突和改约需要单独确认', () => {
  const { planAcceptGroup } = plans();
  const answer = { ...item, state: 'review', quote: '打电话' };
  const sheet = { ...answer, id: 'b', kind: 'paper', quote: '发资料', start: null, end: null };
  const now = '2026-12-12T07:00:00Z';
  assert.equal(planAcceptGroup([answer, sheet], now), true);
  for (const patch of [{ kind: 'paper' }, { origin: 'rule' }, { conflictCount: 2 }, { day: '2026-12-11' },
    { holdCode: 'source' }, { overlapCount: 1 }, { readOnly: true }, { quote: '' }, { change: 'reschedule' }]) {
    assert.equal(planAcceptGroup([{ ...answer, ...patch }, sheet], now), false);
  }
});

test('PC · 待核价和无依据金额不可快捷复制，普通非报价文本不受影响', () => {
  const { coachDraftNeedsPriceCheck: blocked } = plans();
  assert.ok(blocked({ text: '具体费用［待核价］' }));
  assert.ok(blocked({ text: '这次总价 3980 元' }));
  assert.equal(blocked({ text: '总价 3980 元', priceVerification: { priceUnverified: false, citations: ['已核价资料'] } }), false);
  assert.equal(blocked({ text: '今天 15:30 回电确认老师时间。' }), false);
});

test('PC · 个人计划使用服务端筛选与游标，输入只构造一个查询参数', () => {
  const { planEndpoint } = plans();
  const url = new URL(planEndpoint({ bucket: 'review', kind: 'paper', q: '张&cursor=1', cursor: 'x+2' }), 'https://fixture.test');
  assert.equal(url.pathname, '/customers/followups');
  assert.deepEqual([...url.searchParams], [['bucket','review'],['limit','20'],['q','张&cursor=1'],['kind','paper'],['cursor','x+2']]);
});

test('PC · 改提前量保留原时间，改约需依据，重排未接通只建议内部复核', () => {
  const { planFields, planInitial, planTime } = plans();
  const draft = planInitial(item, false, today);
  const edit = planFields({ ...draft, lead: '20' }, today, item, false);
  assert.equal(edit.leadMinutes, 20);
  assert.equal(planTime(edit, today + 'T07:00:00Z'), '今天 15:30–16:00');
  assert.throws(() => planFields({ ...draft, day: '2026-12-13' }, today, item, false), /依据/);
  assert.throws(() => planFields({ ...draft, end: '15:10' }, today, item, false), /晚于/);
  const retry = planFields(planInitial(item, true, today), today, item, true);
  assert.equal(retry.day, '2026-12-14');
  assert.equal(retry.kind, 'check');
  assert.equal(retry.start, null);
  assert.equal(retry.leadMinutes, null);
});

function buttons(view) {
  if (!view?.children) return [];
  return view.type === 'button' ? [view.children.join('')] : view.children.flatMap(buttons);
}
test('PC · 根据具体任务和服务端权限显示动作，同事、旧计划及勿扰不开放外联结果', () => {
  const { PlanEntry } = plans();
  const render = (props = {}, data = {}) => buttons(PlanEntry({ item: { ...item, ...props }, data: { canEdit: true, ...data } }));
  assert.ok(render().includes('记录通话结果'));
  assert.ok(!render().includes('确认已发'));
  assert.ok(render({ kind: 'paper' }).includes('确认已发'));
  assert.ok(!render({ kind: 'paper' }).includes('记录通话结果'));
  assert.deepEqual(render({}, { canEdit: false }), []);
  assert.deepEqual(render({ origin: 'legacy', readOnly: true }), []);
  assert.deepEqual(render({ state: 'done' }), []);
  assert.deepEqual(render({ state: 'review' }, { restriction: 'stop' }), ['忽略']);
  assert.deepEqual(render({ state: 'hold', holdCode: 'wait' }), ['取消此项']);
  assert.deepEqual(render({}, { restriction: 'text' }), ['取消此项']);
  assert.ok(render({ kind: 'paper' }, { restriction: 'text' }).includes('确认已发'));
  assert.ok(render({ state: 'retry', result: 'miss' }).includes('安排下一次'));
});
