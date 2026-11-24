import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { portraitEvidence, workspaceTabs } from '../sales-inbox/workspace.js';

// 用最小的假 React 渲染组件树，只检查结构和文案，不依赖浏览器。
function loadTeamFactory(exportsList, { href = 'http://localhost/', onboarding, fetch } = {}) {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(client, { URL, URLSearchParams, fetch, window: { location: new URL(href),
    [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState(value) {
      const initial = typeof value === 'function' ? value() : value;
      return [initial && Object.hasOwn(initial, 'steps') && initial.steps === null && onboarding ? onboarding : initial, () => {}];
    },
    useEffect() {},
    useRef() { return { current: null }; },
    createElement(tag, props, ...children) { return { tag, props: props || {}, children: children.flat() }; },
  };
  return factory(() => react, { team: true });
}

function render(node) {
  if (node == null || node === false) return node;
  if (typeof node !== 'object') return node;
  if (typeof node.tag === 'function') return render(node.tag({ ...node.props, children: node.children }));
  return { ...node, children: node.children.map(render) };
}

function text(node) {
  if (node == null || node === false || node === true) return '';
  if (typeof node !== 'object') return String(node);
  return node.children.map(text).join('');
}

function findAll(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (predicate(node)) found.push(node);
  node.children.forEach(child => findAll(child, predicate, found));
  return found;
}

test('the sidebar registers a single department entry named 销售', () => {
  const client = buildClient();
  assert.match(client, /label: \(\) => '销售'/);
  assert.doesNotMatch(client, /label: \(\) => '企微归档'/);
  assert.doesNotMatch(client, /label: \(\) => '我的客户'/);
});

test('customer state puts first response before due dates and stages', () => {
  const { customerState: inSandbox } = loadTeamFactory(['customerState']);
  const customerState = item => JSON.parse(JSON.stringify(inSandbox(item)));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const entered = new Date(Date.now() - 6 * 60000).toISOString();
  assert.deepEqual(customerState({ firstResponse: { state: 'waiting' }, enteredAt: entered, nextAt: today }), { text: '待首响 6 分钟', tone: 'orange', hot: true });
  assert.equal(customerState({ firstResponse: { state: 'unknown', reason: 'possible-reply' } }).text, '可能已回复');
  assert.deepEqual(customerState({ firstResponse: { state: 'replied' }, nextAt: today, queueStatus: 'following' }), { text: '今天到期', tone: 'red' });
  assert.equal(customerState({ nextAt: '2000-01-01', queueStatus: 'following' }).text, '已逾期');
  assert.equal(customerState({ nextAt: '2000-01-01', queueStatus: 'closed' }).text, '已结束');
});

test('the setup wizard renders steps, masks secrets and shows fixes for failed checks', () => {
  const { SetupWizard } = loadTeamFactory(['SetupWizard']);
  const tree = render({ tag: SetupWizard, props: { initial: { overall: 'warn', sandbox: false, steps: [
    { id: 'feishu', title: '公司飞书', status: 'ok', fields: [], checks: [] },
    { id: 'wecom', title: '企业微信', status: 'warn', summary: '有 1 位成员没有客户联系权限',
      fields: [{ key: 'secret', label: '客户联系 Secret', type: 'secret', value: { set: true } }],
      copy: [{ label: '本机出口 IP', value: '203.0.113.5' }],
      checks: [{ id: 'perm', label: '有 1 位成员没有客户联系权限', status: 'warn', fix: '把成员加进可使用成员' }] },
  ] } }, children: [] });
  const output = text(tree);
  assert.match(output, /已完成 1 \/ 2 步/);
  assert.match(output, /企业微信/);
  assert.match(output, /203\.0\.113\.5/);
  assert.match(output, /怎么处理：把成员加进可使用成员/);
  const secret = findAll(tree, node => node.tag === 'input' && node.props.type === 'password')[0];
  assert.equal(secret.props.value, '');
  assert.equal(secret.props.placeholder, '已填写，留空表示不修改');
  const current = findAll(tree, node => node.tag === 'button' && node.props['aria-current'] === 'step');
  assert.equal(text(current[0]), '企业微信');
});

test('onboarding shows the next step with its action and hides when everything is done', () => {
  const { OnboardingSteps } = loadTeamFactory(['OnboardingSteps']);
  const pending = render({ tag: OnboardingSteps, props: { initial: [
    { id: 'feishu', status: 'done' }, { id: 'wecom', status: 'done' },
    { id: 'collector', status: 'todo', download: '/download' }, { id: 'ready', status: 'todo' },
  ] }, children: [] });
  assert.match(text(pending), /安装采集助手/);
  const link = findAll(pending, node => node.tag === 'a' && node.props.href === '/download');
  assert.equal(text(link[0]), '下载采集助手');
  const done = render({ tag: OnboardingSteps, props: { initial: [{ id: 'feishu', status: 'done' }, { id: 'ready', status: 'done' }] }, children: [] });
  assert.equal(done, null);
});

test('the sandbox banner only appears on a sandbox instance', () => {
  const { SandboxBanner } = loadTeamFactory(['SandboxBanner']);
  assert.equal(render({ tag: SandboxBanner, props: { sandbox: false }, children: [] }), null);
  assert.match(text(render({ tag: SandboxBanner, props: { sandbox: true }, children: [] })), /测试实例/);
});

const component = (tag, props) => render({ tag, props, children: [] });

test('customer rows prioritize the plan, identify the latest speaker and fall back to source without the default note', () => {
  const { CustomerRow, customerDescription } = loadTeamFactory(['CustomerRow', 'customerDescription']);
  const base = { name: '李老师', owner: { name: '周佳玥' }, source: '企微扫码',
    note: '企微新增客户，等待接待人记录首联。', queueStatus: 'first' };
  const chatFacts = { recent: [
    { at: '2026-11-24T02:00:00Z', text: '已发课表', direction: 'outgoing' },
    { at: '2026-11-23T02:00:00Z', text: '什么时候开课', direction: 'incoming' },
  ] };
  assert.equal(customerDescription({ ...base, chatFacts, nextStep: '电话跟进' }), '电话跟进');
  assert.equal(customerDescription({ ...base, chatFacts }, true), '销售：已发课表 · 周佳玥');
  assert.equal(customerDescription({ ...base, profile: { chats: [{ from: '客户', text: '想了解' }] } }), '客户：想了解');
  assert.doesNotMatch(text(component(CustomerRow, { item: base })), /等待接待人/);
  assert.match(text(component(CustomerRow, { item: base })), /企微扫码/);
});

test('conversation tabs expose review to supervisors and link only attributable portrait evidence', () => {
  assert.deepEqual(workspaceTabs(false).map(([, label]) => label), ['画像', '回复', '资料']);
  assert.deepEqual(workspaceTabs(true).map(([, label]) => label), ['画像', '回复', '资料', '复盘']);
  const quoted = [{ id: 'a', text: '我们想要培训课程，只用文字沟通' }, { id: 'b', text: '团队的预算是三万元' }];
  assert.equal(portraitEvidence('客户只接受文字沟通', quoted)?.id, 'a');
  assert.equal(portraitEvidence('次日发送报价', quoted), undefined);
  assert.equal(portraitEvidence('任意文本', quoted, 'b')?.id, 'b');
  assert.equal(portraitEvidence('文字沟通', [...quoted, { id: 'c', text: '文字沟通即可' }]), undefined);
});

test('customer details put first response, plan, grade, dossier and upload in overview and withdrawal in follow-up history', () => {
  const { CustomerDetail, FirstResponsePanel } = loadTeamFactory(['CustomerDetail', 'FirstResponsePanel']);
  const props = {
    lead: { id: 'teacher', name: '李老师', grade: 'A', owner: { id: 'sales', name: '周佳玥' }, source: '企微客户联系',
      nextStep: '发课表', nextAt: '2026-11-24', queueStatus: 'following', capabilities: { edit: true },
      events: [{ id: 'backfill', type: 'follow', actor: '周佳玥', at: '2026-11-23T02:00:00Z', recordedBy: 'sales', text: '电话跟进' }] },
    role: 'sales', agents: [], dailyAgents: [], gradingReady: true, onMasterUpload() {}, masterReceipt: { url: '/receipt' },
    firstResponsePanel: component(FirstResponsePanel, { response: { state: 'waiting' }, owner: true }),
  };
  const overview = component(CustomerDetail, props);
  for (const label of ['概览', '聊天记录', '回复草稿', '跟进记录', '记录跟进', '补录一条跟进', '我已回复', '改判', '下一步',
    '编辑分级和跟进计划', '联系限制', '客户备注', '完整档案与修正', '核心需求', '预算', '联系方式', '调整客资状态', '手动上传飞书', '上次飞书上传记录']) {
    assert.ok(text(overview).includes(label), label);
  }
  assert.match(text(component(CustomerDetail, { ...props, initialPanel: 'follow' })), /电话跟进.*撤销补录/);
  const chat = component(CustomerDetail, { ...props, initialPanel: 'chat', onOpenChat() {} });
  assert.match(text(chat), /打开会话工作区/);
  assert.match(text(component(CustomerDetail, { ...props, initialPanel: 'phone' })), /导入电话录音.*电话沟通记录/);
});

test('daily review shows confidence and evidence and submits adopted and overridden verdicts without changing decision', async () => {
  const requests = [];
  const { DailyReviewCard } = loadTeamFactory(['DailyReviewCard'], { fetch: async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  } });
  const onUpdate = () => Promise.resolve();
  const item = { id: 'zhao', name: '赵总', canConfirm: true, needsConfirmation: true, version: 'v1',
    suggestion: { status: 'effective', confidence: 'medium', reason: '谈到方案细节',
      evidence: [{ from: '客户', text: '我和合伙人商量', at: '2026-11-24T06:12:00Z' }] } };
  const tree = component(DailyReviewCard, { kind: 'communication', item, role: 'sales', date: '2026-11-24', onUpdate });
  assert.match(text(tree), /把握一般.*谈到方案细节.*“我和合伙人商量”/);
  const buttons = findAll(tree, node => node.tag === 'button');
  buttons.find(node => text(node) === '确认有效').props.onClick();
  buttons.find(node => text(node) === '算无效').props.onClick();
  assert.deepEqual(requests.map(({ action, decision, aiVerdict }) => ({ action, decision, aiVerdict })), [
    { action: 'communication-confirm', decision: 'effective', aiVerdict: 'adopt' },
    { action: 'communication-confirm', decision: 'none', aiVerdict: 'override' },
  ]);
  let edited;
  const booking = component(DailyReviewCard, { kind: 'appointment', item: { ...item,
    suggestion: { ...item.suggestion, status: 'ready', scheduledAt: '2026-11-25T14:00' } }, onEdit: row => { edited = row; } });
  findAll(booking, node => node.tag === 'button' && text(node) === '改时间 / 不算')[0].props.onClick();
  assert.equal(edited.id, item.id);
});

test('team issues cover permission, late first response, claims, stale collection and missing report with working destinations', () => {
  const { teamAlerts } = loadTeamFactory(['teamAlerts']);
  const opened = [];
  const alerts = teamAlerts({ report: { today: '2026-11-24', activity: [{ id: 'zhou', name: '周佳玥', hasBusiness: true }] },
    ledger: { noContactPermission: [{ memberId: 'wecom-yang' }],
      collectionEmployees: [{ employeeId: 'yang', memberId: 'wecom-yang', name: '杨杨', freshness: 'stale' }],
      notifications: { recent: [{ lead: 'wu', type: 'first-response-15', updated: '2026-11-24T01:00:00Z' }] } },
    leads: [{ id: 'wu', name: '吴先生', firstResponse: { state: 'replied', minutes: 18 } }], pendingClaims: 3,
    onCustomer: id => opened.push(id), onClaims: () => opened.push('claims'), onSettings: section => opened.push(section),
    onReports: view => opened.push(view) });
  for (const alert of alerts) alert.run();
  assert.deepEqual(opened, ['wecom', 'wu', 'claims', 'connection', 'daily']);
  for (const fragment of ['客户联系', '首响用了 18 分钟', '3 个本机会话', '采集已超过', '日报尚未上传']) {
    assert.ok(alerts.some(row => row.text.includes(fragment)), fragment);
  }
});

test('settings render a single flat navigation for each role', () => {
  const { SetupWizard } = loadTeamFactory(['SetupWizard']);
  const initial = { steps: [
    ['feishu','公司飞书'], ['wecom','企业微信'], ['tables','飞书表格'], ['notify','飞书群与提醒'], ['model','AI 模型'], ['staff','员工开通'],
  ].map(([id, title]) => ({ id, title, status: 'ok' })) };
  const common = { initial, onLogout() {}, renderSection: () => '内容' };
  const admin = component(SetupWizard, { ...common, sections: [['people', '人员'], ['knowledge', '飞书知识库'], ['ai', 'AI 判定'], ['sandbox', '测试实例记录']] });
  const sales = component(SetupWizard, { ...common, admin: false, section: 'collector', sections: [['collector', '我的采集'], ['connection', '接入检查']] });
  const navigation = tree => findAll(tree, node => node.tag === 'nav');
  assert.equal(navigation(admin).length, 1);
  assert.match(text(navigation(admin)[0]), /公司飞书企业微信飞书表格提醒AI 模型员工开通人员飞书知识库AI 判定测试实例记录退出登录/);
  assert.equal(text(navigation(sales)[0]), '销售设置我的采集接入检查退出登录');
});

test('onboarding supports action labels and verified status, gates customers until complete and has a read-only preview', () => {
  const steps = [{ id: 'feishu', status: 'done' }, { id: 'wecom', status: 'verified' },
    { id: 'installer', status: 'todo', action: { label: '安装 Windows 助手', href: '/installer', type: 'download' } },
    { id: 'ready', status: 'todo' }];
  const initialData = { role: 'sales', person: { id: 'sun', name: '孙晓', role: 'sales' }, leads: [] };
  const pending = loadTeamFactory(['OnboardingSteps'], { onboarding: { steps } });
  const pendingPage = component(pending.SalesPanel, { initialData });
  assert.match(text(pendingPage), /欢迎，孙晓.*安装 Windows 助手/);
  assert.equal(findAll(pendingPage, node => node.props.className === 'sales-page').length, 0);
  assert.equal(findAll(pendingPage, node => node.tag === 'a' && node.props.href === '/installer').length, 1);
  const preview = component(pending.OnboardingSteps, { steps, preview: true });
  assert.equal(findAll(preview, node => node.tag === 'a').length, 0);
  assert.match(text(preview), /返回设置/);
  const complete = loadTeamFactory(['OnboardingSteps'], { onboarding: { steps: steps.map(step => ({ ...step, status: 'done' })) } });
  assert.equal(findAll(component(complete.SalesPanel, { initialData }), node => node.props.className === 'sales-page').length, 1);
});

test('admin with incomplete setup enters the wizard before customers', () => {
  const { SalesPanel } = loadTeamFactory(['needsAdminSetup']);
  const initialData = { role: 'admin', setupComplete: false,
    person: { id: 'actor', name: '管理员', role: 'owner' }, leads: [], setup: { steps: [{ id: 'feishu', title: '公司飞书', status: 'todo' }] } };
  const wizard = component(SalesPanel, { initialData });
  assert.match(text(wizard), /先完成这几步，员工才能自己开通/);
  assert.equal(findAll(wizard, node => node.props.className === 'sales-page').length, 0);
  const workbench = component(SalesPanel, { initialData: { ...initialData, setupComplete: true } });
  assert.equal(findAll(workbench, node => node.props.className === 'sales-page').length, 1);
});
