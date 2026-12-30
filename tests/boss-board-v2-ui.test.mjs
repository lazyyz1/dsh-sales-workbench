import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { bossFixture } from './fixtures/boss-directive-ui.mjs';

const read = path => readFileSync(new URL('../boss-board/' + path, import.meta.url), 'utf8');
const nodes = tree => tree?.tag && tree.tag !== 'style' ? [tree, ...tree.children.flatMap(nodes)] : [];
const text = node => node?.children ? node.children.map(text).join('') :
  ['number','string'].includes(typeof node) ? String(node) : '';
const byClass = (tree, name) => nodes(tree).find(n => n.props.className?.split(' ').includes(name));
const component = (tree, name) => nodes(tree).find(n => n.tag.name === name);
const button = (tree, label) => nodes(tree).find(n => n.tag === 'button' &&
  (n.props['aria-label'] === label || text(n) === label));
const tones = node => node.children.map(n => n.props['data-tone']);
const cohort = {
  schemaVersion:1, status:'ok', date:'2026-12-23', asOf:'2026-12-24T02:00:00.000Z',
  window:{ start:'2026-12-22T14:00:00.000Z', end:'2026-12-23T14:00:00.000Z' },
  total:10, followed:4, timePending:1, attemptOnly:2, noEvidence:3, actionable:2,
  first:3, unknownFirst:0, transferred:0, restricted:1, closed:0, outOfPool:0, unassigned:0,
  actionableRuleVersion:'disposition-v1', waived:1,
};

async function mount(summary = false) {
  const calls = [];
  const draw = bossFixture(async path => {
    calls.push(path);
    if (path.endsWith('/brain/meta')) return Response.json({ enabled:true, directivesEnabled:true, contextId:'boss' });
    if (path.endsWith('/departments')) return Response.json({ departments:[] });
    return Response.json({ boardSummaryOnly:summary, range:'today', period:{ from:'2026-12-24', to:'2026-12-24' },
      departments:[
        { department:'sales', label:'私域销售部', status:'ok', cohort,
          acquisitions:{ actual:5, daily:5, first:3, held:4 },
          byWecomAccount:[
            { corpId:'ww1', userId:'u1', displayName:'销售甲主号', personId:'p', personName:'销售甲', totalCustomers:4, customers:4, uploadedCustomers:2, effectiveComm:5 },
            { corpId:'ww1', userId:'unused', displayName:'空未认领号', personId:null, personName:null, totalCustomers:0, customers:0, uploadedCustomers:0, effectiveComm:0 },
          ],
          bySales:[{ personId:'p', personName:'销售甲', effectiveComm:5, p1Overdue:1 }],
          focus:[{ id:'customer', name:'客户甲', grade:'S' }],
          alerts:['甲','乙'].map(id => ({ id, label:'提醒' + id, category:'customer' })) },
        { department:'hr', label:'人事', status:'unconfigured' },
        { department:'am', label:'客户经理', status:'disabled' },
        { department:'production', label:'拍剪', status:'unconfigured' },
        { department:'hidden', label:'不可见部门', status:'forbidden' },
      ] });
  })('BossBoardApp');
  const render = () => draw({});
  render();
  await setImmediate();
  return {
    calls, render,
    click(label) {
      const target = button(render(), label);
      assert.ok(target, label);
      target.props.onClick();
    },
    sales(section) {
      const node = component(render(), 'SalesExecutiveView');
      assert.equal(node.props.section, section);
      return node.tag({ ...node.props, asOf:cohort.asOf });
    },
  };
}

test('目录按接入状态展开，部门箭头、整栏收放和选择互不干扰', async () => {
  const { render, click } = await mount();
  const groups = () => nodes(render()).filter(n => n.props.className === 'bb-dept-group').map(n => n.props['data-open']);
  assert.deepEqual(groups(), ['true','false','false','false']);
  assert.equal(button(render(), '不可见部门'), undefined);
  assert.equal(text(button(render(), 'AI 公司大脑')), 'AI 公司大脑');
  click('展开人事子菜单');
  click('收起私域销售部子菜单');
  assert.deepEqual(groups(), ['false','true','false','false']);
  assert.equal(button(render(), '私域销售部').props['aria-selected'], true);
  click('待接入 · 查看接入说明');
  assert.equal(component(render(), 'DepartmentFallbackView').props.dept.department, 'hr');
  click('收起左侧目录');
  assert.equal(byClass(render(), 'bb-nav-rail').props['data-collapsed'], 'true');
  assert.equal(button(render(), '展开左侧目录').props['aria-expanded'], false);
  click('展开左侧目录');
  assert.equal(byClass(render(), 'bb-nav-rail').props['data-collapsed'], 'false');
  assert.deepEqual(groups(), ['false','true','false','false']);
  click('全公司总览');
  assert.ok(component(render(), 'CompanyOverviewView'));
});

test('销售父级恢复全量，三个子页复用原视图，重点墙和雷达可并看，弹层跨分区保留', async () => {
  const { sales, click } = await mount();
  click('经营总览与同批核对');
  const overview = sales('overview');
  assert.ok(byClass(overview, 'bb-kpi-band') && byClass(overview, 'bb-row-analytics'));
  assert.equal(byClass(overview, 'bb-row-exec'), undefined);
  assert.equal(byClass(overview, 'bb-cohort-stack'), undefined);
  assert.equal(byClass(overview, 'bb-prop-bar'), undefined);
  assert.deepEqual(tones(nodes(overview).find(n => n.tag === 'dl')), ['green','blue','orange','red','red']);
  click('团队执行与企微号');
  const team = sales('team');
  for (const name of ['bb-acq','bb-diverge','bb-table']) assert.ok(byClass(team, name));
  assert.match(text(team), /按企微号 \(1\)/);
  assert.doesNotMatch(text(team), /空未认领号/);
  assert.doesNotMatch(text(team), /重点客户|待决雷达|同批新客|本期业务量/);
  click('S/A 重点客与待决雷达');
  const focus = sales('focus');
  assert.match(text(focus), /S\/A 重点客户.*客户甲.*待决雷达.*提醒甲/);
  assert.ok(!byClass(focus, 'bb-rail-tabs') && !byClass(focus, 'bb-kpi-band'));
  byClass(focus, 'bb-focus-btn').props.onClick();
  click('私域销售部');
  const all = sales('all');
  for (const name of ['bb-kpi-band','bb-cohort','bb-row-analytics','bb-row-exec','bb-rail-tabs']) assert.ok(byClass(all, name));
  component(all, 'ReadOnlyCustomerDrawer').props.onClose();
  button(sales('all'), '标记本组已处理').props.onClick();
  click('经营总览与同批核对');
  assert.ok(component(sales('overview'), 'BoardConfirm'));
});

test('仅汇总时即使响应夹带 4A 也移除，不探测大脑、交办或接入状态', async () => {
  const { render, calls, sales } = await mount(true);
  assert.deepEqual(calls, ['/api/boss-board/v1/board?range=today']);
  assert.ok(!('cohort' in component(render(), 'SalesExecutiveView').props.dept));
  assert.equal(byClass(sales('all'), 'bb-cohort'), undefined);
  assert.doesNotMatch(text(byClass(render(), 'bb-shell')), /AI 公司大脑|交办|同批核对/);
});

const emptyChat = { list:[], turns:[], draft:'' };
test('交办默认收起但保留表单，双向开合，筛选不改变计数，刷新按当前列表重算', async () => {
  const fixture = bossFixture();
  const view = fixture('BrainView');
  let items = ['draft','accepted','dispatched','completed','cancelled'].map((status,i) => ({
    id:'DIR-' + String(i).repeat(24), status, version:1, overdue:true,
  }));
  const brain = { chat:emptyChat, meta:{ directivesEnabled:true }, requestDirective:async () => ({ items }) };
  const render = () => view({ brain, board:{} });
  const toggle = () => byClass(render(), 'bb-directives-btn');
  function check(open) {
    const tree = render();
    assert.equal(tree.props['data-directives-open'], open);
    assert.equal(byClass(tree, 'bb-directives').props['data-expanded'], open);
    assert.equal(toggle().props['aria-expanded'], open);
    assert.ok(button(tree, '＋ 起草交办') && button(tree, '刷新'));
  }
  render();
  await setImmediate();
  check(false);
  assert.match(text(toggle()), /我下发的交办待确认 1逾期 2/);
  assert.match(text(byClass(render(), 'bb-directive-toggle')), /待确认 1逾期 2展开/);
  toggle().props.onClick();
  check(true);
  assert.match(text(toggle()), /收起交办栏/);
  const card = fixture('DirectiveCard')(component(render(), 'DirectiveCard').props);
  assert.equal(card.props['data-status'], 'draft');
  assert.equal(card.props['data-overdue'], 'true');
  nodes(render()).find(n => n.props['aria-label'] === '交办状态').props.onChange({ target:{ value:'已完成' } });
  assert.match(text(toggle()), /待确认 1逾期 2/);
  button(render(), '收起').props.onClick();
  check(false);
  byClass(render(), 'bb-directive-toggle').props.onClick();
  check(true);
  items = items.slice(3);
  button(render(), '刷新').props.onClick();
  await setImmediate();
  assert.doesNotMatch(text(toggle()), /待确认|逾期/);
  toggle().props.onClick();
  check(false);
});

test('问答使用页内确认，取消不删，确认仅删除选中的问答', () => {
  const view = bossFixture()('BrainView');
  const row = { id:'one', title:'昨日情况', updatedAt:0, turnCount:2 };
  const deleted = [];
  const brain = { meta:{}, chat:{ ...emptyChat, list:[row] }, remove:item => deleted.push(item.id) };
  const render = () => view({ brain });
  for (const action of ['onCancel','onConfirm']) {
    button(render(), '删除问答 昨日情况').props.onClick();
    const dialog = component(render(), 'BoardConfirm');
    assert.match(dialog.props.text, /昨日情况.*无法恢复/);
    assert.deepEqual(deleted, []);
    dialog.props[action]();
    assert.equal(component(render(), 'BoardConfirm'), undefined);
  }
  assert.deepEqual(deleted, ['one']);
});

test('工具卡按真实字段配色，四态按比例堆叠，客户和回执只渲染文本', () => {
  const unsafe = '<img src=x onerror=bad><script>bad()</script>';
  const card = (toolId, data) => ({ toolId, title:toolId, data });
  const cards = [
    card('sales.summary.v1', { flow:{ newCustomers:0, effectiveComm:2, phoneCalls:null, dealsConfirmed:1 } }),
    card('sales.cohort.v1', { companyCohort:cohort }),
    card('sales.focusCustomers.v1', { overduePipelineCount:0 }),
    card('sales.workItems.v1', { scheduledPlans:{ overduePlans:1, dueTodayPlans:0 }, cohortReview:{ actionableCount:2 },
      complianceAndRisk:{ redlineOpen:0 } }),
    card('sales.roster.v1', { total:2 }),
    card('directives.status.v1', { counts:{ overdue:2 }, items:[{ id:'d', status:'completed', receiptText:unsafe }] }),
    card('sales.customers.search.v1', { items:['uploaded','unuploaded','waived','timePending'].map((uploadStatus,i) => ({
      customerId:String(i), displayName:unsafe, grade:'SABC'[i], stage:'proposal', uploadStatus, overdue:true, fullDnd:true,
    })) }),
  ];
  const payload = { cards, toolTraces:[{ department:'sales', title:unsafe }] };
  const brain = { meta:{}, chat:{ ...emptyChat, turns:[{ id:'a', role:'assistant', content:unsafe, payload }] } };
  const tree = bossFixture()('BrainView')({ brain });
  const all = nodes(tree);
  assert.deepEqual(all.filter(n => n.tag === 'dl').map(tones), [
    ['blue','green','teal','indigo'], ['blue','green','teal','orange','red','red'],
    ['blue','orange','indigo','green','teal'], ['blue','red','teal','orange','blue','blue','green'],
    ['blue'], ['blue','green','red','indigo'],
  ]);
  assert.match(text(tree), /新客0有效沟通2电话—确认成交1.*本次无需上传 1 位/);
  const stack = byClass(tree, 'bb-cohort-stack');
  assert.deepEqual(tones(stack), ['green','blue','orange','red']);
  assert.deepEqual(stack.children.map(n => n.props.style.width), ['40%','10%','20%','30%']);
  assert.equal(all.filter(n => n.tag === 'table').length, 2);
  assert.deepEqual(all.map(n => n.props['data-grade']).filter(Boolean), [...'SABC']);
  for (const [label, tone] of Object.entries({ 已上传:'green', 未上传:'orange', 已豁免:'teal', 时间待核:'blue', 逾期:'red', 勿扰:'red' }))
    assert.ok(all.some(n => n.tag === 'span' && text(n) === label && n.props['data-tone'] === tone), label);
  assert.ok(all.some(n => n.props['data-status'] === 'completed'));
  assert.equal(text(byClass(tree, 'bb-directive-receipt')), unsafe);
  assert.ok(!all.some(n => ['img','a','script'].includes(n.tag) || 'dangerouslySetInnerHTML' in n.props));
});

test('白色滚动条、暗色变量、桌面交办隐藏与移动展开规则保持一致', () => {
  const styles = read('client-src/styles.js');
  for (const source of [styles, read('web.html')]) assert.match(source, /color-scheme:\s*light/);
  assert.doesNotMatch(styles.slice(0, styles.indexOf('.bb-cohort {')), /#[\da-f]{3,8}\b|url\(/i);
  assert.match(styles, /--bb-scroll-track:\s*#ffffff/);
  assert.match(styles, /--bb-scroll-thumb:\s*#e2e8f0/);
  assert.match(styles, /--bb-scroll-thumb-hover:\s*#cbd5e1/);
  assert.match(styles, /\.bb-root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark/);
  assert.doesNotMatch(styles, /box-shadow:\s*inset 0 3px|border-top:\s*3px solid var\(--bb-accent\)/);
  assert.match(styles, /@media \(min-width:1101px\)[\s\S]*?\.bb-directives\[data-expanded="false"\]\s*\{\s*display:\s*none/);
  assert.match(styles, /@media \(max-width:760px\)[\s\S]*?\.bb-brain-side\[data-expanded="true"\]/);
});
