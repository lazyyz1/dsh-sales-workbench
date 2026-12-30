import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

function plans() {
  let factory;
  const api = ['planTomorrow','planEndpoint','planFields','planInitial','planTime','planDisabled','PlanEntry','planAcceptGroup','coachDraftNeedsPriceCheck'];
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

test('PC · 新建默认明天，快捷改期保留时段、提醒及改约依据',()=>{
  const {planInitial,planTomorrow,planFields}=plans();
  assert.equal(planInitial(null,false,today).day,'2026-12-13');
  for (const state of ['open','retry']) {
    const task={...item,state};
    const fields=planFields(planTomorrow(task,today),today,task,state==='retry');
    assert.deepEqual({...fields},{day:'2026-12-13',kind:'call',title:item.title,start:'15:30',end:'16:00',
      leadMinutes:10,reason:'销售一键顺延至明日跟进'});
  }
});

test('PC · 直接登记与忽略不弹窗，改期冲突保留表单，取消与恢复仍需确认',async()=>{
  const writes=[],dialogs=[],updates=[];
  let factory, overlap=0, conflict=false;
  const data={items:[item],serverNow:today+'T08:00:00Z',canEdit:true,availability:true};
  const code=buildClient()
    .replace('    if (teamMode) return { SalesPanel };',
      '    if (teamMode) { usePlanRead=()=>({data:fixture}); v2Request=request; return {useCustomerPlan}; }')
    .replace('const askConfirm = (message, okLabel) => askDialog(message, { okLabel });','const askConfirm = confirmFixture;');
  runInNewContext(code,{URL,URLSearchParams,Intl,crypto,AbortController,fixture:data,
    confirmFixture:message=>{ dialogs.push(message); return false; },
    request:async(path,{json})=>{
      if(path.includes('/availability?')) return {count:overlap};
      writes.push(json);
      if(conflict) throw Object.assign(Error('请选择购买事项'),{status:409,code:'PURCHASE_SELECTION_REQUIRED'});
      return {...data,changedId:item.id};
    },
    window:{location:new URL('http://localhost/'),[Symbol.for('dsh-sales-inbox.team-view')]:fn=>{factory=fn;}}});
  const react={useState:v=>[v,value=>updates.push(value)],useEffect:fn=>fn(),useRef:v=>({current:v}),
    createElement:(type,props,...children)=>({type,props,children})};
  const {useCustomerPlan}=factory(()=>react,{team:true});
  const plan=useCustomerPlan({id:item.customerId,editable:true,ready:true,onChanged(){}});
  await plan.perform('ignore',{...item,state:'review'});
  await plan.perform('result',item,'talked');
  await plan.perform('tomorrow',{...item,purchaseId:'p1',channel:'phone',actionType:'outreach'});
  assert.equal(dialogs.length,0);
  assert.deepEqual(writes.map(w=>w.action),['ignore','result','edit']);
  assert.equal(writes[2].purchaseId,'p1');
  assert.equal(writes[2].channel,'phone');
  assert.equal(writes[2].reason,'销售一键顺延至明日跟进');
  assert.equal(writes[2].day,'2026-12-13');
  await plan.perform('cancel',item);
  await plan.perform('resume',{...item,state:'hold'});
  assert.equal(dialogs.length,2);
  assert.equal(writes.length,3);
  overlap=1;
  await plan.perform('tomorrow',item);
  assert.equal(writes.length,3);
  assert.ok(updates.some(v=>v?.action==='edit' && v.form?.day==='2026-12-13'));
  overlap=0; conflict=true;
  await plan.perform('tomorrow',{...item,state:'retry'});
  assert.equal(writes.at(-1).action,'retry');
  assert.ok(updates.some(v=>v?.action==='retry' && v.form?.start==='15:30'));
  assert.ok(updates.some(v=>v?.bad && v.text==='请选择购买事项'));
});
