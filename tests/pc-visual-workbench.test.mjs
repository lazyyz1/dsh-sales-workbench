import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

function workbench() {
  let factory;
  const names = ['visiblePlanSlots', 'VisualTimeline', 'VisualProfile', 'VisualStages', 'VisualMatrix', 'VisualTasks', 'VisualList', 'CrmRow', 'crmReadFirst',
    'planDuplicate','planReminderPreview','planQuickDays','planInitial','checkedDailyPreview', 'visualTaskPair', 'crmTaskTime', 'crmListQuery', 'planEndpoint', 'PlanEntry'];
  const code = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + names.join(', ') + ' };');
  runInNewContext(code, { URL, URLSearchParams, Intl, window: { location: new URL('http://localhost/'),
    [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } } });
  return factory(() => ({ useState: v => [v, () => {}], useEffect() {}, useRef: v => ({ current: v }),
    createElement: (type, props, ...children) => ({ type, props, children: children.flat() }) }), { team: true });
}

const ui = workbench();
test('PC · 日报数据缺失时显示可恢复的错误，不能用初始化数据渲染报表', () => {
  assert.throws(() => ui.checkedDailyPreview({ person: {}, bootstrap: true }), /日报数据不完整/);
  const valid = { today: '2026-12-12', window: { label: '今天' }, metrics: [], rows: [] };
  assert.equal(ui.checkedDailyPreview(valid), valid);
  for (const key of ['today','metrics','window','rows']) {
    assert.throws(() => ui.checkedDailyPreview({ ...valid, [key]: null }), /日报数据不完整/);
  }
});

test('PC · 全部客户在 A、B 和合流接口保留范围，403 不再降级', async () => {
  for (const mode of ['a','b','both']) {
    const result = await ui.crmReadFirst({scope:'all',planBucket:'all',q:'校区'},async path=>{
      const p = new URL(path,'http://localhost').searchParams;
      assert.equal(p.get('q'),'校区');
      if (mode==='a' && p.has('scope') || mode==='b' && p.has('planBucket'))
        throw Object.assign(Error(), {status:400,code:'INVALID_ARGUMENT'});
      if (mode!=='a') assert.equal(p.get('scope'),'all');
      return {items:[], ...(mode!=='b' && {planCounts:{all:0}})};
    },new AbortController().signal);
    assert.equal(result.legacy,mode==='b');
  }
  let calls=0;
  await assert.rejects(ui.crmReadFirst({scope:'all',planBucket:'all'},async()=>{
    calls++;
    throw Object.assign(Error(),{status:403,code:'INVALID_ARGUMENT'});
  },new AbortController().signal), {status:403});
  assert.equal(calls,1);
});
const day = '2026-12-12', serverNow = day + 'T07:00:00Z';
const call = { id: 'tel', customerId: 'c', customerName: '赵老师', title: '确认老师时间', kind: 'call', day,
  start: '15:30', bucket: 'soon', state: 'open', version: 1 };
const paper = { ...call, id: 'sheet', kind: 'paper', title: '发排期表', start: null, bucket: 'free' };
const flat = node => !node || typeof node !== 'object' ? [] : [node, ...node.children.flatMap(flat)];
const words = node => typeof node === 'string' ? node : (node?.children ?? []).map(words).join('');
const buttons = node => flat(node).filter(it => it.type === 'button');
const find = (node, label) => buttons(node).find(it => words(it) === label);

test('PC · 排序切换只改顺序，加载更多沿用筛选；旧服务保留原分组和可见范围', async () => {
  const filters = {scope:'all', planBucket:'all', sort:'newest', q:'校区', wecomAccount:'ww:alpha'};
  let change;
  const view = ui.VisualList({page:{planCounts:{all:0},uploadCounts:{all:0,uploaded:0,unuploaded:0}},items:[],filters,drafts:new Set(),onChange:value=>{change=value;}});
  const menu = flat(view).find(n=>n.props?.['aria-label']==='客户排序');
  assert.equal(menu.props.value,'newest');
  assert.deepEqual(menu.children.map(n=>n.props.value),['newest','unuploaded','grade','oldest']);
  menu.props.onChange({target:{value:'oldest'}});
  assert.deepEqual({...change},{sort:'oldest'});
  const query = ui.crmListQuery({...filters,...change},{asOf:serverNow,nextCursor:'more'});
  assert.deepEqual(Object.fromEntries(query),{...filters,sort:'oldest',asOf:serverNow,cursor:'more'});
  const result = await ui.crmReadFirst(filters,async path=>{
    const params = new URL(path,'http://localhost').searchParams;
    if (params.has('sort')) throw Object.assign(Error(),{status:400,code:'INVALID_ARGUMENT'});
    assert.equal(params.get('scope'),'all');
    assert.equal(params.get('planBucket'),'all');
    return {items:[],planCounts:{all:0}};
  },new AbortController().signal);
  assert.equal(result.legacy,false);
  assert.equal(result.query.sort,undefined);
});

test('PC · 极简客户行按北京时间单行展示添加时间，勿扰与只读状态清晰不重复噪点', () => {
  const card = {name:'李老师',stage:'new',enteredAt:'2026-12-09T16:05:00Z',uploadState:'unuploaded',
    actionBucket:{bucket:'P0_URGENT',reason:'never_contacted'}};
  const label = words(ui.CrmRow({card,now:serverNow}));
  assert.match(label,/12-10 00:05/);
  assert.match(label,/未上传/);
  assert.doesNotMatch(label,/未联系|等我回|尚未首联|跟进中|新客户/);
  const stopped = words(ui.CrmRow({card:{...card,enteredAt:null,planBucket:'stop'},now:serverNow}));
  assert.match(stopped,/添加时间未记录/);
  assert.match(stopped,/勿扰/);
  assert.doesNotMatch(stopped,/未联系/);
  const readOnly = words(ui.CrmRow({card:{...card,readOnly:true,ownerName:'王同事'},now:serverNow}));
  assert.match(readOnly,/只读/);
  assert.match(readOnly,/王同事/);
});

test('PC · 只对明确的不支持参数重试旧查询，保留工作号、评级和检索条件', async () => {
  const signal = new AbortController().signal;
  const filters = {scope:'mine',planBucket:'today',grade:'A',q:'校长',wecomAccount:'ww:alpha'};
  const calls = [];
  const old = await ui.crmReadFirst(filters, async (path,options)=>{
    assert.equal(options.signal,signal);
    calls.push(path);
    if (calls.length===1) throw Object.assign(new Error(),{status:400,code:'INVALID_ARGUMENT'});
    return {items:[],counts:{},nextCursor:'more'};
  },signal);
  assert.equal(calls.length,2);
  assert.deepEqual(Object.fromEntries(new URL(calls[1],'http://localhost').searchParams),
    {grade:'A',q:'校长',wecomAccount:'ww:alpha'});
  assert.equal(filters.scope,'mine');
  assert.equal(old.legacy,true);
  const view=ui.VisualList({page:old.data,items:[],filters:old.query,legacy:true,drafts:new Set()});
  assert.match(words(view),/计划分组暂不可用/);
  assert.ok(find(view,'重试分组'));
  assert.doesNotMatch(words(view),/全部客户|全部 0|逾期 0/);
  const ignored=await ui.crmReadFirst(filters,async()=>({items:[],counts:{}}),signal);
  assert.equal(ignored.legacy,true);
  assert.equal(ignored.query.scope,'mine');
  const restored=await ui.crmReadFirst(filters,async()=>({items:[],planCounts:{today:0}}),signal);
  assert.equal(restored.legacy,false);
});

test('PC · 登录、权限、网络、普通参数错误与已中止查询不触发降级',async()=>{
  for (const [status,code,abort] of [[401,'INVALID_ARGUMENT'],[403,'FORBIDDEN'],[503,'OFFLINE'],[400,'BAD_ACCOUNT'],[400,undefined],[400,'INVALID_ARGUMENT',true]]) {
    let calls=0;
    const guard=new AbortController();
    const err=Object.assign(new Error('test'),{status,code});
    await assert.rejects(ui.crmReadFirst({planBucket:'today',scope:'mine'},async()=>{
      calls++; if (abort) guard.abort(); throw err;
    },guard.signal),e=>e===err);
    assert.equal(calls,1);
  }
});

test('PC · 日程再多也只展示四个时刻和现在，保留最近逾期、临近安排及当前客户', () => {
  const many = Array.from({ length: 720 }, (_, i) => ({ time: new Date((i + 600) * 60000).toISOString().slice(11, 16),
    first: { ...call, customerId: 'u' + i } }));
  const slots = ui.visiblePlanSlots(many, '15:00', 'u719');
  assert.equal(slots.length, 5);
  assert.equal(slots.filter(s => s.now).length, 1);
  assert.deepEqual(Array.from(slots, s => s.time), ['14:59','15:00','15:00','15:01','21:59']);
  assert.equal(many.length, 720);
});

test('PC · 同刻任务只打开带时间的完整队列，单个任务直接定位，工作号始终透传', () => {
  let filter, target;
  const today = { slots: [{ time: '15:30', count: 12, first: call }, { time: '15:45', count: 1, first: paper }] };
  const view = ui.VisualTimeline({ data: { today, serverNow }, queue: f => { filter = f; }, onPick: t => { target = t; } });
  buttons(view).find(b => words(b).includes('同刻 12 件')).props.onClick();
  assert.equal(target, undefined);
  const params = new URL(ui.planEndpoint({ ...filter, wecomAccount: 'c:m' }), 'http://localhost').searchParams;
  assert.equal(params.get('bucket'), 'active');
  assert.equal(params.get('time'), '15:30');
  assert.equal(params.get('wecomAccount'), 'c:m');
  buttons(view).find(b => words(b).includes('15:45')).props.onClick();
  assert.equal(target, paper);
  const list = ui.crmListQuery({ scope: 'mine', planBucket: 'today', q: '王&赵', wecomAccount: 'c:m' });
  assert.deepEqual(Object.fromEntries(list), { q: '王&赵', scope: 'mine', planBucket: 'today', wecomAccount: 'c:m' });
});

test('PC · 时段按结束时间算逾期、未来日期用服务端日历', () => {
  assert.equal(ui.crmTaskTime({ ...call, start: '14:00', end: '14:40' }, 'late', serverNow), '逾期 20 分');
  assert.equal(ui.crmTaskTime({ ...call, day: '2026-12-13' }, 'future', serverNow), '明天');
  assert.equal(ui.crmTaskTime(call, 'soon', serverNow), '15:30');
});

test('PC · 已发资料保留勾选且回电独立，跨日、跨客和已取消的记录不能冒充今天进度', () => {
  const done = { ...paper, state: 'done', completedAt: serverNow };
  const pair = other => Array.from(ui.visualTaskPair([call, other], null, serverNow), o => o.id);
  assert.deepEqual(pair(paper), ['sheet','tel']);
  assert.deepEqual(pair(done), ['sheet','tel']);
  assert.deepEqual(pair({ ...paper, day: null }), ['sheet','tel']);
  const retry = { ...call, state: 'retry', bucket: 'retry', result: 'miss' };
  const afterMiss = ui.visualTaskPair([retry, { ...done, day: null }], null, serverNow);
  assert.deepEqual(Array.from(afterMiss, task => task.state), ['done','retry']);
  const nextDay = ui.visualTaskPair([{ ...call, day: '2026-12-13' }, { ...done, day: null }], null, serverNow);
  assert.equal(nextDay.length, 1);
  for (const delta of [{ day: '2026-12-11' }, { completedAt: '2026-12-11T12:00:00Z' }, { customerId: 'b' }, { state: 'cancel' }]) {
    assert.deepEqual(pair({ ...done, ...delta }), ['tel']);
  }
  assert.equal(ui.visualTaskPair([{ ...call, bucket: 'late' }, paper], null, serverNow)[0].id, call.id);
  assert.equal(ui.visualTaskPair([call, { ...paper, kind: 'check' }], paper, serverNow)[0].id, paper.id);
});

test('PC · 计划卡只有当前任务能标发，受限或只读客户没有结果按钮，通话结果一步可选', () => {
  let result;
  const data = { serverNow, items: [paper,call], canEdit: true };
  const render = (canEdit, restriction) => ui.VisualTasks({ plan: { data: { ...data, restriction }, items: data.items,
    canEdit, perform: (...args) => { result = args; } } });
  find(render(true), '已发资料').props.onClick();
  assert.deepEqual(result, ['result',paper,'sent']);
  for (const restricted of [render(false), render(true,'stop')]) {
    assert.equal(find(restricted, '已发资料'), undefined);
    for(const label of ['已接通','未接通','改到明天']) assert.equal(find(restricted,label),undefined);
  }
  for(const [label,name,value] of [['已接通','result','talked'],['未接通','result','miss'],['改到明天','tomorrow']]) {
    buttons(render(true)).filter(b=>words(b)===label).at(-1).props.onClick();
    assert.deepEqual(result,value ? [name,call,value] : [name,call]);
  }
  const modal = ui.PlanEntry({ item: call, data, locked: false, initialRecording: true });
  for (const label of ['未接通','接通未谈完','已接通并谈完']) assert.ok(find(modal, label));
});

test('PC · 只展示实际到过的阶段，限制客户不出现推进条', () => {
  const view = ui.VisualStages({ card: { stage: 'proposal' }, reached: ['new'] });
  assert.deepEqual(buttons(view).map(n => n.props.className), ['past','','here','']);
  assert.equal(buttons(ui.VisualStages({ card: { stage: 'proposal', contactRestricted: true } })).length, 0);
});

test('PC · 六格画像逐格显示缺项，七天双向互动只标已核实记录', () => {
  const data = { profile: { city: '杭州' }, interactionDays: Array.from({ length: 7 }, (_, i) => ({
    day: '2026-12-' + String(6+i).padStart(2,'0'), customer: i === 6 ? { type: 'call', count: 2 } : null,
  })) };
  const profile = ui.VisualProfile({ data, card: { name: '王老师 · 教育中心' } });
  assert.equal(buttons(profile).length, 6);
  assert.ok(words(profile).includes('2/6'));
  assert.equal(buttons(profile).filter(n => /待确认/.test(words(n))).length, 4);
  const matrix = buttons(ui.VisualMatrix({ data })).filter(n => n.props.className?.includes('evt '));
  assert.equal(matrix.length, 14);
  assert.equal(matrix.filter(n => n.props.className.includes('gapEvent')).length, 13);
  assert.ok(matrix.some(b => b.props.title === day + ' 客户 · 通话 2 条'));
});
test('PC · 有在办任务时仍能一键进入新建，只读或受限客户不出现入口',()=>{
  let action;
  function render(canCreate) {
    return ui.VisualTasks({plan:{canCreate,canEdit:canCreate,locked:false,data:{items:[call],serverNow},
      items:[call],edit:next=>{action=next.action;}}});
  }
  const key='新建跟进计划';
  const create=buttons(render(true)).find(button=>button.props?.['aria-label']===key);
  assert.ok(create);
  create.props.onClick();
  assert.equal(action,'create');
  assert.ok(!buttons(render(false)).some(button=>button.props?.['aria-label']===key));
});

test('PC · 预估站内提醒跨日、过期与关闭，以及重复项改时后可另建',()=>{
  const form={day:'2026-12-13',start:'00:05',lead:'15',kind:'call'};
  assert.match(ui.planReminderPreview(form,serverNow),/2026-12-12 23:50/);
  assert.match(ui.planReminderPreview({...form,lead:'-1'},serverNow),/未开启/);
  assert.match(ui.planReminderPreview({...form,day},serverNow),/已过.*明天/);
  assert.match(ui.planReminderPreview({...form,start:''},serverNow),/未定时/);
  const choice={...form,existingId:'record'};
  assert.equal(ui.planDuplicate(choice,form,day),true);
  assert.equal(ui.planDuplicate(choice,{...form,start:'00:30'},day),false);
  assert.equal(ui.planInitial(null,false,day,'text').kind,'message');
  assert.deepEqual(Array.from(ui.planQuickDays(day), c=>c[0]),['2026-12-13','2026-12-14','2026-12-15',day]);
});

test('PC · 右栏空态快捷录入与多事项分流，文字客户禁回电，隐藏 AI 建议',()=>{
  let draft;
  const data={items:[],restriction:'text',serverNow,guidance:{title:'AI 建议'}};
  const render=inline=>ui.VisualTasks({plan:{canCreate:true,canEdit:true,items:[],data,inline,edit:value=>{draft=value;}}});
  assert.doesNotMatch(words(render()),/AI 建议|共 0|0 项待办/);
  for(const [label,day] of [['+ 明天跟进','2026-12-13'],['+ 3天后','2026-12-15'],['+ 下周一','2026-12-14']]){
    find(render(),label).props.onClick();
    assert.equal(draft.inline,true);
    assert.equal(draft.form.kind,'message');
    assert.equal(draft.form.day,day);
    assert.equal(find(render(draft.form),'回电').props.disabled,true);
  }
  data.purchases=[{id:'a'},{id:'b'}];
  find(render(),'+ 明天跟进').props.onClick();
  assert.equal(draft.inline,false);
});

test('PC · 建议仅展示最新原话与来源日，加入和不用直接提交，变更合入原计划',()=>{
  let action;
  const review={...call,id:'new',state:'review',bucket:'review',sourceAt:serverNow,quote:'今天15:30给我打电话',sourceType:'screenshot_vlm'};
  const view=items=>ui.VisualTasks({plan:{items:ui.visualTaskPair(items,null,serverNow),data:{items,serverNow},
    canEdit:true, perform:(...args)=>{action=args;}}});
  const card=view([{...review,id:'old',quote:'旧建议',sourceAt:'2026-12-11T01:00:00Z'},review]);
  assert.match(words(card),/今天15:30给我打电话.*12月12日 截图/);
  assert.doesNotMatch(words(card),/旧建议|2 项待办/);
  assert.ok(find(card,'全部忽略'));
  find(card,'一键加入计划').props.onClick();
  assert.deepEqual(action,['accept',review]);
  find(card,'不用').props.onClick();
  assert.deepEqual(action,['ignore',review]);
  const changed=view([{...call,state:'hold',holdCode:'change'},{...review,change:'reschedule'}]);
  const task=flat(changed).find(it=>it.props?.className==='v-plan-task');
  assert.ok(find(task,'按新时间更新'));
  assert.ok(find(task,'保持原计划'));
  assert.equal(find(changed,'全部忽略'),undefined);
});
