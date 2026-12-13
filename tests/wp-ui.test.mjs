import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { buildWorkPulseClient } from '../scripts/build-work-pulse-client.mjs';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';
import { fixtureOverviewResponse, fixtureUsers, FIXTURE_DATE } from '../plugins/dsh-work-pulse/contracts/fixtures.mjs';
import { REPORT_TEMPLATES, WORK_PULSE_API_PREFIX } from '../plugins/dsh-work-pulse/contracts/protocol.mjs';
import { apply, createWorkPulseHandler } from '../plugins/dsh-work-pulse/index.js';

const root = new URL('../', import.meta.url);
const bundle = buildWorkPulseClient();
const bossClient = buildBossBoardClient();
const base = 'http://localhost/work-pulse';
const doc = 'https://example.feishu.cn/docx/demo';
const entries = [
  { id: 't1', occurredAt: '2026-12-03T01:15:31Z', category: 'editing', summary: '精剪成片', source: 'vision_l2' },
  { id: 't2', occurredAt: '2026-12-03T03:30:00Z', category: 'writing', summary: '整理脚本', source: 'manual' },
];
const editor = fixtureUsers.editor;
const manager = { ...fixtureUsers.boss, role: 'manager', managedDepartments: ['production'],
  permissions: ['work-pulse:self', 'work-pulse:team:read'] };

function backend(viewer = editor) {
  const calls = [];
  let tasks = [{ taskId: 'task1', title: '回访学校', status: 'todo', version: 3, priority: 'high', category: 'customer',
    source: 'sales_plan', dueAt: FIXTURE_DATE, subtasks: ['核对交期'] }];
  let report = { id: 'r1', title: '剪辑日报', headline: '首版已交付', markdown: '## 核心产出', revision: 2,
    from: FIXTURE_DATE, to: FIXTURE_DATE, docStatus: 'draft', rowStatus: 'pending' };
  let target = { wikiParentNode: 'node1', wikiSpaceId: 'space1', bitableAppToken: 'base1', bitableTableId: 'table1' };
  let timeline = [...entries];
  let policy = { apps: ['password-manager'], titlePatterns: ['密码'], l2Enabled: false };
  const overrides = new Map();
  async function fetch(url, opts = {}) {
    const path = new URL(url, base);
    assert.ok(path.pathname.startsWith(WORK_PULSE_API_PREFIX));
    const name = path.pathname.slice(WORK_PULSE_API_PREFIX.length);
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    const call = { name, method, params: Object.fromEntries(path.searchParams), headers: opts.headers, body };
    calls.push(call);
    const key = method + ' ' + name;
    if (overrides.has(key)) return overrides.get(key)(call);
    const person = call.params.personId === editor.personId ? editor : viewer;
    switch (key) {
      case 'GET /overview': return Response.json({ ...fixtureOverviewResponse, person });
      case 'GET /team/people': return Response.json({ people: [editor, viewer].filter((v, i, a) => a.findIndex(x => x.personId === v.personId) === i) });
      case 'GET /timeline': return Response.json({ entries: timeline });
      case 'POST /timeline': timeline = [...timeline, { ...body, source: 'manual', id: 'new' }]; return Response.json(timeline.at(-1));
      case 'PATCH /timeline/t2': timeline = timeline.map(e => e.id === 't2' ? { ...e, ...body } : e); return Response.json({});
      case 'DELETE /timeline/t2': timeline = timeline.filter(e => e.id !== 't2'); return Response.json({});
      case 'POST /timeline/review': return Response.json({ answer: '上午集中剪辑' });
      case 'GET /tasks': return Response.json({ tasks });
      case 'POST /tasks/extract': return Response.json({ candidates: [{ title: '提交审片' }, { title: '发出合同' }] });
      case 'POST /tasks': tasks = [...tasks, { ...body, taskId: 'task' + (tasks.length + 1), version: 1, status: 'todo' }]; return Response.json(tasks.at(-1));
      case 'PATCH /tasks/task1': tasks = tasks.map(t => t.taskId === 'task1' ? { ...t, ...body, version: t.version + 1 } : t); return Response.json(tasks[0]);
      case 'GET /reports': return Response.json({ reports: [report] });
      case 'GET /reports/r1': return Response.json(report);
      case 'POST /reports/generate': return Response.json({ jobId: 'job1' }, { status: 202 });
      case 'GET /jobs/job1': return Response.json({ status: 'completed', result: report });
      case 'PATCH /reports/r1': report = { ...report, markdown: body.markdown, revision: report.revision + 1 }; return Response.json(report);
      case 'POST /reports/r1/publish': report = { ...report, docStatus: 'doc_verified', rowStatus: 'synced', docUrl: doc }; return Response.json(report);
      case 'GET /heatmap': return Response.json({ days: fixtureOverviewResponse.days, leaderboard: [{ ...editor, activeSeconds: 24480 }],
        kpis: { activeSeconds: 71280, activeDays: 3 } });
      case 'GET /app-activity': return Response.json({ kpis: { totalApps: 2, activeSeconds: 24480, idleSeconds: 3000, dailyAvgSeconds: 24480,
        longestFocusSeconds: 3600, appSwitchCount: 12 }, table: [{ appId: 'JianyingPro', category: 'editing', activeSeconds: 20000, idleSeconds: 3000 },
        { appId: 'Feishu', category: 'communication', activeSeconds: 4480, idleSeconds: 0 }] });
      case 'GET /privacy': return Response.json(policy);
      case 'PUT /privacy': policy = body; return Response.json(policy);
      case 'GET /departments/general/target': return Response.json(target);
      case 'PUT /departments/general/target': target = body; return Response.json(target);
      case 'POST /departments/general/provision':
      case 'POST /team/backfills':
      case 'POST /pairings/test-id/approve':
      case 'PATCH /devices/dev-001/policy': return Response.json({ ok: true });
      default: return Response.json({ error: 'Missing mock: ' + key }, { status: 404 });
    }
  }
  return { calls, fetch, overrides };
}

// Render the actual loaded component tree. Preserve hooks by component, key and position,
// run effects after each render, and dispose removed components before the next event.
function renderer() {
  const states = new Map();
  let current, used, effects;
  const h = (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) });
  function slot(init) {
    const i = current.index++;
    if (!(i in current.hooks)) current.hooks[i] = init();
    return current.hooks[i];
  }
  const react = { createElement: h, Fragment: 'fragment', Component: class {},
    useState(initial) {
      const cell = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [cell.value, next => { cell.value = typeof next === 'function' ? next(cell.value) : next; }];
    },
    useRef: value => slot(() => ({ current: value })),
    useEffect(effect, deps) {
      const cell = slot(() => ({}));
      if (!cell.deps || deps.some((v, i) => !Object.is(v, cell.deps[i]))) {
        cell.deps = deps; effects.push(() => { cell.cleanup?.(); cell.cleanup = effect(); });
      }
    },
  };
  function visit(node, path) {
    if (node == null || node === false || node === true) return '';
    if (typeof node !== 'object') return String(node);
    if (typeof node.tag === 'function') {
      const key = path + ':' + node.tag.name + ':' + (node.props.key || '');
      const frame = states.get(key) || { hooks: [] };
      used.add(key); states.set(key, frame); current = frame; frame.index = 0;
      const out = node.tag({ ...node.props, children: node.children });
      return visit(out, key);
    }
    return { ...node, children: node.children.map((c, i) => visit(c, path + '/' + (c?.props?.key ?? i))) };
  }
  function draw(element) {
    effects = []; used = new Set();
    const result = visit(element, 'root');
    for (const [key, frame] of states) if (!used.has(key)) {
      frame.hooks.forEach(cell => cell.cleanup?.()); states.delete(key);
    }
    for (const fn of effects) fn();
    return result;
  }
  return { react, h, draw };
}
function words(n) { return typeof n === 'string' ? n : n.tag === 'style' ? '' : n.children.map(words).join(''); }
function nodes(n, fn) { return typeof n === 'string' ? [] : [...(fn(n) ? [n] : []), ...n.children.flatMap(c => nodes(c, fn))]; }
async function screen(viewer, href = base) {
  const api = backend(viewer);
  const { react, h, draw } = renderer();
  let factory;
  const window = { location: new URL(href), history: { pushState(_, __, next) { window.location = new URL(next, window.location); } },
    addEventListener() {}, removeEventListener() {}, [Symbol.for('dsh-work-pulse.standalone-view')]: value => { factory = value; } };
  runInNewContext(bundle, { window, URL, URLSearchParams, AbortController, fetch: api.fetch, setTimeout, Intl, queueMicrotask });
  const { WorkPulseApp } = factory(() => react, { standalone: true });
  const app = h(WorkPulseApp);
  const ui = { ...api, async draw() {
    for (let i = 0; i < 5; i++) { this.tree = draw(app); await new Promise(resolve => setImmediate(resolve)); }
  }, all(fn) { return nodes(this.tree, fn); },
  find(fn) { const found = this.all(fn); assert.ok(found.length, 'Missing node: ' + fn + '\n' + words(this.tree)); return found[0]; },
  button(label) { return this.find(n => n.tag === 'button' && words(n) === label); },
  async click(label) { const b = this.button(label); assert.ok(!b.props.disabled, label + ' disabled'); await b.props.onClick(); await this.draw(); },
  async change(node, value) { node.props.onChange({ target: typeof value === 'boolean' ? { checked: value } : { value } }); await this.draw(); },
  text() { return words(this.tree); } };
  await ui.draw();
  return ui;
}

test('both zero-bundler clients match their generated bytes and pass --check', async () => {
  for (const [script, path, source] of [['build-work-pulse-client', 'plugins/dsh-work-pulse/client.js', bundle],
    ['build-boss-board-client', 'boss-board/client.js', bossClient]]) {
    const cli = new URL('scripts/' + script + '.mjs', root);
    // Run the CLI guard in-process, including on hosts that disallow spawning children.
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      process.argv = [process.execPath, workerData.path, '--check'];
      import(workerData.href).catch(error => { console.error(error); process.exitCode = 1; });
    `, { eval: true, execArgv: [], workerData: { path: fileURLToPath(cli), href: cli.href } });
    assert.deepEqual(await once(worker, 'exit'), [0]);
    assert.equal(readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n'), source);
  }
});

test('老板看板 · 同人双号精确联动，不混用逾期人数，缺进度数据不造比例', () => {
  let factory;
  const window = { [Symbol.for('dsh-boss-board.standalone-view')]: value => { factory = value; }, addEventListener() {} };
  runInNewContext(bossClient.replace('return { BossBoardApp, viewRegistry }', 'return { SalesExecutiveView }'), { window, AbortController });
  const { react, h, draw } = renderer();
  const { SalesExecutiveView } = factory(() => ({...react, useMemo: f => f()}), { standalone: true });
  const seller = {personId:'one',personName:'同一销售'};
  const dept = { members:[], bySales:[seller], byWecomAccount:['甲号','乙号'].map(userId =>
    ({...seller,corpId:'corp',userId,displayName:userId})),
    alerts:['甲号','乙号',''].map((userId,i)=>({ ...seller,corpId:'corp',userId,category:'customer',id:String(i),label:'提醒'+i })),
    v2Summary:{saPipeline:8,saOverdue:2,p1Overdue:6,uploadWeekDone:0} };
  const view = () => draw(h(SalesExecutiveView,{dept,timezone:'Asia/Shanghai'}));
  let tree=view();
  assert.match(words(tree),/未逾期 75%/);
  assert.doesNotMatch(words(tree),/今日跟进进度|沟通率|最大卡点/);
  nodes(tree,n=>n.tag==='tr' && words(n).includes('甲号'))[0].props.onClick();
  tree=view();
  assert.match(words(tree),/提醒0/);
  assert.doesNotMatch(words(tree),/提醒1|提醒2/);
  assert.match(words(tree),/缺少工作号归属/);
  nodes(tree,n=>n.tag==='button' && words(n).includes('按销售'))[0].props.onClick();
  tree=view();
  nodes(tree,n=>n.tag==='tr' && words(n).includes('同一销售'))[0].props.onClick();
  dept.v2Summary.todayFollowup={dueCustomers:4,completedCustomers:2};
  tree=view();
  assert.match(words(tree),/今日跟进进度/);
  assert.match(words(tree),/提醒0.*提醒1.*提醒2/s);
});

test('overview renders the frozen device matrix and scopes pairing and employee selection', async () => {
  const ui = await screen(editor);
  assert.match(ui.text(), /截图分析后即刻销毁.*42.*6\.8h.*创作剪辑/s);
  assert.match(ui.text(), /EDITOR-WIN11.*主显示器.*扩展屏 2/s);
  assert.equal(ui.all(n => n.tag === 'td').length, 72);
  assert.equal(ui.all(n => n.props['aria-label'] === '选择员工').length, 0);
  await ui.change(ui.find(n => n.tag === 'input' && n.props.type === 'checkbox'), false);
  assert.equal(ui.all(n => n.tag === 'td').length, 24);
  await ui.click('暂停记录'); assert.equal(ui.calls.find(c => c.method === 'PATCH').body.paused, true);
  assert.match(ui.text(), /等待电脑应用/);
  await ui.click('恢复记录');
  assert.deepEqual(ui.calls.filter(c => c.method === 'PATCH').map(c => c.body.paused), [true, false]);
  const display = ui.find(n => n.tag === 'label' && words(n) === '扩展屏 2');
  await ui.change(nodes(display, n => n.tag === 'input')[0], false);
  assert.deepEqual(ui.calls.filter(c => c.method === 'PATCH').at(-1).body, { enabledDisplays: ['display-1'] });
  await ui.click('配对新电脑');
  const fields = ui.all(n => n.tag === 'input' && n.props.type !== 'checkbox');
  await ui.change(fields[0], 'test-id');
  await ui.change(ui.find(n => n.props.autoComplete === 'one-time-code'), '002915');
  await ui.click('批准配对');
  assert.deepEqual(ui.calls.find(c => c.name.includes('/approve')).body, { shortCode: '002915' });
  assert.ok(!ui.calls.some(c => c.name.startsWith('/team')));
  const boss = await screen(manager);
  await boss.change(boss.find(n => n.props['aria-label'] === '选择员工'), editor.personId);
  assert.ok(boss.calls.some(c => c.name === '/overview' && c.params.personId === editor.personId));
  assert.ok(!boss.text().includes('配对新电脑'));
});

test('timeline supports search, objective annotations, AI review and manual edit/delete', async () => {
  const ui = await screen(editor, base + '?page=timeline');
  assert.match(ui.text(), /09:15:31.*画面理解.*精剪成片/s);
  await ui.change(ui.find(n => n.props.type === 'search'), '脚本');
  assert.ok(!ui.text().includes('精剪成片'));
  await ui.click('编辑'); await ui.change(ui.find(n => n.tag === 'textarea'), '整理交付脚本'); await ui.click('保存记录');
  assert.equal(ui.calls.find(c => c.method === 'PATCH').body.summary, '整理交付脚本');
  await ui.click('删除'); await ui.click('确认删除');
  await ui.change(ui.find(n => n.props.type === 'search'), '');
  await ui.click('添加备注'); await ui.change(ui.find(n => n.tag === 'textarea'), '已发送成片'); await ui.click('保存记录');
  assert.match(ui.text(), /备注 · 已发送成片/);
  await ui.click('与 AI 对话复盘'); await ui.change(ui.find(n => n.tag === 'textarea'), '上午做了什么'); await ui.click('发送问题');
  assert.match(ui.text(), /上午集中剪辑/);
});

test('AI candidates require individual confirmation and task transitions carry the displayed version', async () => {
  const ui = await screen(editor, base + '?page=tasks');
  assert.match(ui.text(), /高优先.*销售回访.*回访学校.*核对交期/s);
  await ui.click('看板'); assert.match(ui.text(), /待开始.*进行中.*已完成/s);
  await ui.click('时间线待办提取 AI');
  assert.ok(ui.button('创建所选待办').props.disabled);
  assert.equal(ui.calls.filter(c => c.name === '/tasks' && c.method === 'POST').length, 0);
  await ui.change(ui.find(n => n.tag === 'input' && n.props.type === 'checkbox'), true);
  await ui.click('创建所选待办');
  assert.deepEqual(ui.calls.filter(c => c.name === '/tasks' && c.method === 'POST').map(c => c.body.title), ['提交审片']);
  await ui.click('完成');
  const update = ui.calls.find(c => c.method === 'PATCH');
  assert.equal(update.headers['If-Match'], '3'); assert.deepEqual(update.body, { status: 'done', version: 3 });
  assert.match(ui.text(), /已写入工作时间线/);
});

test('template and range update the preview, generation polls, and publish reflects Core receipts', async () => {
  const ui = await screen(editor, base + '?page=report');
  const templates = () => ui.find(n => n.props.className === 'wp-templates');
  assert.equal(templates().children.length, REPORT_TEMPLATES.length);
  for (const t of REPORT_TEMPLATES) {
    const b = nodes(templates(), n => n.tag === 'button' && words(n).includes(t.name))[0];
    await b.props.onClick(); await ui.draw();
    assert.deepEqual(nodes(ui.tree, n => n.tag === 'li').map(words), [...t.sections]);
  }
  await ui.click('周报'); assert.match(ui.text(), /2026-11-30 至 2026-12-03/);
  await ui.click('自定义提示词'); await ui.change(ui.find(n => n.tag === 'textarea'), '按项目汇总'); await ui.click('应用指令');
  await ui.click('开始生成报告');
  assert.equal(ui.calls.find(c => c.name === '/reports/generate').body.customPrompt, '按项目汇总');
  assert.ok(ui.calls.some(c => c.name === '/jobs/job1'));
  await ui.change(ui.find(n => n.tag === 'textarea'), '## 已审阅');
  assert.ok(ui.button('写入飞书详报并挂载日报表').props.disabled);
  await ui.click('保存修改'); assert.equal(ui.calls.find(c => c.method === 'PATCH').headers['If-Match'], '2');
  await ui.click('写入飞书详报并挂载日报表'); assert.match(ui.text(), /doc_verified.*synced/s);
  assert.equal(ui.find(n => n.tag === 'a').props.href, doc);
});

test('personal analytics render Core measures, annual cells and alternate chart geometry', async () => {
  const ui = await screen(editor, base + '?page=heatmap');
  assert.match(ui.text(), /记录条数.*专注时长.*活跃天数.*日均记录/s);
  assert.ok(!ui.text().includes('排行榜'));
  await ui.click('年度');
  assert.equal(ui.all(n => n.props['data-date']).length, 365);
  await ui.click('应用记录');
  assert.match(ui.text(), /总应用数2.*活跃时长6\.8h.*应用切换次数12.*最长连续专注1\.0h/s);
  await ui.click('环形图');
  assert.equal(ui.all(n => n.tag === 'circle' && n.props.r === 55).length, 1);
  await ui.click('饼图');
  assert.equal(ui.all(n => n.tag === 'circle' && n.props.r === 55).length, 0);
  assert.match(ui.text(), /全部应用明细.*JianyingPro/s);
  const boss = await screen(manager, base + '?page=heatmap');
  await boss.click('排行榜'); assert.match(boss.text(), /陈剪辑.*6\.8h/s);
  assert.ok(boss.calls.some(c => c.params.mode === 'team'));
});

test('a report version conflict retains the draft and blocks publishing until the new revision is reconciled', async () => {
  const ui = await screen(editor, base + '?page=report');
  await ui.click('开始生成报告');
  ui.overrides.set('PATCH /reports/r1', () => Response.json({ error: 'VERSION_CONFLICT' }, { status: 409 }));
  ui.overrides.set('GET /reports/r1', () => Response.json({ id: 'r1', revision: 8, markdown: '另一个修订版' }));
  await ui.change(ui.find(n => n.tag === 'textarea'), '我的草稿');
  await ui.click('保存修改');
  assert.match(ui.text(), /服务器最新修订 8.*另一个修订版/s);
  assert.equal(ui.find(n => n.tag === 'textarea').props.value, '我的草稿');
  assert.ok(ui.button('保存修改').props.disabled);
  assert.ok(ui.button('写入飞书详报并挂载日报表').props.disabled);
  await ui.click('已核对最新版本，继续编辑草稿');
  ui.overrides.delete('PATCH /reports/r1');
  await ui.click('保存修改');
  assert.equal(ui.calls.filter(c => c.method === 'PATCH').at(-1).headers['If-Match'], '8');
});

test('a failed publish still shows a verified document and its pending table receipt', async () => {
  const ui = await screen(editor, base + '?page=report');
  await ui.click('开始生成报告');
  ui.overrides.set('POST /reports/r1/publish', () => Response.json({ error: 'ROW_PENDING' }, { status: 503 }));
  ui.overrides.set('GET /reports/r1', () => Response.json({ id: 'r1', doc_status: 'doc_verified', row_status: 'row_pending', docUrl: doc }));
  await ui.click('写入飞书详报并挂载日报表');
  assert.match(ui.text(), /doc_verified.*row_pending/s);
  assert.ok(!ui.text().includes('日报表已挂载'));
});

test('history, scoped team drilldown, and settings use viewer permissions', async () => {
  const ui = await screen(editor, base + '?page=team&personId=' + manager.personId);
  assert.ok(!ui.text().includes('团队巡检'));
  assert.ok(!ui.calls.some(c => c.params.personId === manager.personId));
  await ui.click('历史报告'); await ui.click('查看正文'); assert.match(ui.text(), /## 核心产出/);
  await ui.click('重新发布'); assert.equal(ui.find(n => n.tag === 'a').props.href, doc);
  await ui.click('设备与隐私设置'); assert.ok(!ui.text().includes('Wiki'));
  await ui.change(ui.find(n => n.tag === 'textarea'), 'new-app'); await ui.click('保存隐私设置');
  assert.deepEqual(ui.calls.find(c => c.name === '/privacy' && c.method === 'PUT').body.apps, ['new-app']);
  const team = await screen(manager, base + '?page=team');
  await team.click('拍剪'); await team.click('按天批量补传团队详报');
  assert.deepEqual(team.calls.find(c => c.name === '/team/backfills').body, { date: FIXTURE_DATE, departmentId: 'production' });
  await team.click('时间线'); assert.ok(team.calls.some(c => c.name === '/timeline' && c.params.personId === editor.personId));
  assert.ok(!team.text().includes('+ 添加记录'));
  const admin = await screen(fixtureUsers.boss, base + '?page=settings');
  await admin.change(admin.find(n => n.tag === 'input' && n.props.value === 'node1'), 'node2');
  await admin.click('保存部门目标'); await admin.click('配置飞书表');
  assert.ok(admin.calls.some(c => c.method === 'PUT' && c.body.wikiParentNode === 'node2'));
  assert.ok(admin.calls.some(c => c.name === '/departments/general/provision'));
});

test('Boss Board renders active and zero hours, text and safe report refs in both member tables', () => {
  const members = [
    { personId: 'P1', name: '编辑', attributes: { 'wp.active_seconds': 24480, 'wp.headline': '<图文>', 'wp.report_ref': 'r1' } },
    { personId: 'P2', name: '运营', attributes: { 'wp.active_seconds': 0, 'wp.report_ref': 'javascript:alert(1)' } },
    { personId: 'P3', name: '人事' },
  ];
  let factory;
  const window = { [Symbol.for('dsh-boss-board.standalone-view')]: value => { factory = value; }, addEventListener() {} };
  runInNewContext(bossClient.replace('return { BossBoardApp, viewRegistry }', 'return { CompanyOverviewView }'), { window });
  const { react, h, draw } = renderer();
  const { CompanyOverviewView } = factory(() => react, { standalone: true });
  const tree = draw(h(CompanyOverviewView, { board: { members }, healthList: [] }));
  assert.match(words(tree), /6\.8h.*<图文>.*详报 ↗.*0\.0h/s);
  assert.deepEqual(nodes(tree, n => n.tag === 'a').map(n => n.props.href), ['/work-pulse?report=r1&personId=P1']);
  assert.equal(nodes(tree, n => n.props?.dangerouslySetInnerHTML).length, 0);
  assert.doesNotMatch(words(tree), /javascript:/);
  const simple = draw(h(CompanyOverviewView, { board: { members: [members[2]] }, healthList: [] }));
  assert.doesNotMatch(words(simple), /专注时长|工作摘要|详报/);

  const mount = readFileSync(new URL('boss-board/web-src/mount.js', root), 'utf8');
  const web = readFileSync(new URL('boss-board/web-entry.js', root), 'utf8').replaceAll('\r\n','\n');
  assert.ok(web.endsWith(mount.replaceAll('\r\n','\n')));
  let app, script;
  const host = { React: react, ReactDOM: { createRoot: () => ({ render(value) { app = value; } }) }, addEventListener() {} };
  runInNewContext(mount, { window: host, document: { getElementById: () => ({}), createElement: () => ({}),
    head: { append(value) { script = value; } } } });
  assert.equal(script.src, '/boss-board-static/boss-board.js');
  runInNewContext(bossClient, { window: host });
  assert.ok(app);
  assert.equal(host[Symbol.for('dsh-boss-board.standalone-view')], undefined);
});

test('Cordis plugin registers the panel and Boss Board views in either load order and disposes them', () => {
  for (const queued of [false, true]) {
    let client;
    const views = new Map(), disposers = [], slots = [];
    const registry = { registerDepartmentView(id, desc) { views.set(id, desc); return () => views.delete(id); } };
    const window = { __ModuleLoader__: { load: b => { client = b.factory(() => renderer().react); } }, location: new URL(base),
      addEventListener() {}, removeEventListener() {}, ...(!queued && { __DSH_BOSS_BOARD__: registry }) };
    runInNewContext(bundle, { window, queueMicrotask, URL, URLSearchParams });
    client.apply({ slots: { inject(_, fn) { disposers.push(fn()); }, register(spec) { slots.push(spec); return () => {}; } },
      effect(fn) { disposers.push(fn()); }, inject() {} });
    assert.deepEqual(slots.map(s => s.name), ['main', 'sidebar.panellist']);
    const ids = () => queued ? Array.from(window.__DSH_BOSS_BOARD__._queued, v => v[0]) : [...views.keys()];
    assert.deepEqual(ids(), ['work-pulse', 'am', 'production']);
    const departmentViews = queued ? new Map(window.__DSH_BOSS_BOARD__._queued) : views;
    for (const [id, descriptor] of departmentViews) {
      const { h, draw } = renderer();
      const data = { department: id, status: 'ok', metrics: [{ metricId: 'wp.active_seconds', value: 24480 }],
        members: [{ personId: 'p1', name: '成员甲', attributes: { 'wp.headline': '交付视频', 'wp.report_ref': 'r1' } }],
        sections: [{ sectionId: 'delivery', title: '交付清单', rows: [{ title: '春季招生片', status: '待审片' }] }] };
      const tree = draw(h(descriptor.render, { data }));
      assert.match(words(tree), /6\.8h.*交付清单.*春季招生片.*待审片.*成员甲.*交付视频/s);
      assert.equal(nodes(tree, n => n.tag === 'a' && words(n) === '详报 ↗')[0].props.href, '/work-pulse?report=r1&personId=p1');
      assert.equal(descriptor.requiresSnapshot, true);
    }
    for (const fn of disposers) fn();
    assert.deepEqual(ids(), []);
  }
});

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}
test('standalone shell serves local assets and the proxy preserves browser versions and session boundaries', async t => {
  let received;
  const coreUrl = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = { headers: req.headers, path: req.url, body: Buffer.concat(chunks).toString() };
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['wp_session=demo', 'other=unrelated'] });
    res.end('{}');
  });
  const url = await listen(t, createWorkPulseHandler({ coreUrl }));
  const html = await (await fetch(url + '/work-pulse')).text();
  const scripts = [...html.matchAll(/src="([^"]+)"/g)].map(m => m[1]);
  assert.equal(scripts.length, 4);
  for (const path of scripts) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /javascript/);
    if (path.endsWith('/client.js')) assert.equal((await response.text()).replaceAll('\r\n', '\n'), bundle);
  }
  const result = await fetch(url + WORK_PULSE_API_PREFIX + '/reports/r1', { method: 'PATCH', body: '{"markdown":"edited"}',
    headers: { cookie: 'sales=secret; wp_session=user', 'if-match': '4', 'content-type': 'application/json', 'x-work-pulse-person-id': 'fake' } });
  assert.equal(result.status, 200); assert.equal(received.headers.cookie, 'wp_session=user'); assert.equal(received.headers['if-match'], '4');
  assert.equal(received.headers['x-work-pulse-person-id'], undefined); assert.equal(received.body, '{"markdown":"edited"}');
  assert.deepEqual(result.headers.getSetCookie(), ['wp_session=demo']);
  assert.equal((await fetch(url + WORK_PULSE_API_PREFIX + '/tasks', { method: 'POST', headers: { origin: 'https://outside.test' } })).status, 403);
  assert.equal((await fetch(url + '/work-pulse/internal/foo')).status, 404);
  const registered = [], removed = [];
  let dispose;
  apply({ effect: fn => { dispose = fn(); }, webServer: { register(spec) { registered.push(spec); return () => removed.push(spec.path); } } });
  assert.ok(registered.some(r => r.path === '/work-pulse')); dispose(); assert.equal(removed.length, registered.length);
});
