import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { latestPortraitCustomerMessage, portraitEvidence, workspaceTabs } from '../sales-inbox/workspace.js';

// 用最小的假 React 渲染组件树，只检查结构和文案，不依赖浏览器。
function loadTeamFactory(exportsList, { href = 'http://localhost/', onboarding, fetch, document, embedded = false, onState = () => {} } = {}) {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(client, { URL, URLSearchParams, AbortSignal, fetch, document, window: { ...(embedded && { top: {} }), location: new URL(href), setTimeout: callback => queueMicrotask(callback),
    [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState(value) {
      const initial = typeof value === 'function' ? value() : value;
      return [initial && Object.hasOwn(initial, 'steps') && initial.steps === null && onboarding ? onboarding : initial, onState];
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

test('the sales plugin registers only its workbench panels and no native settings sections', () => {
  let plugin;
  const location = new URL('http://localhost/#sales-team-accounts');
  const window = { location, addEventListener() {}, __ModuleLoader__: { load(bundle) { plugin = bundle.factory(() => ({})); } } };
  const queued = [];
  runInNewContext(buildClient(), { window, URLSearchParams, queueMicrotask: fn => queued.push(fn) });
  const slots = [], registrations = [], panels = [];
  plugin.apply({ slots: {
    inject(name, callback) { slots.push(name); callback(); },
    register(spec) { registrations.push(spec); return () => {}; },
  }, inject(_, callback) { callback({ layout: { selectPanel: panel => panels.push(panel) } }); } });
  queued.forEach(fn => fn());
  assert.ok(!slots.includes('settings.section'));
  assert.ok(!registrations.some(spec => spec.name === 'settings.section'));
  assert.deepEqual(registrations.filter(spec => spec.name === 'sidebar.panellist').map(spec => spec.label()), ['销售']);
  assert.equal(location.hash, '#sales-settings?section=accounts');
  assert.equal(panels.at(-1), 'sales-mine');
});

test('customer state distinguishes first response, paused working time, collection and follow-up reply', () => {
  const { customerState: inSandbox, firstResponseStatus, eventLabel, resolveAgentName } = loadTeamFactory([
    'customerState', 'firstResponseStatus', 'eventLabel', 'resolveAgentName']);
  const customerState = item => JSON.parse(JSON.stringify(inSandbox(item)));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const entered = new Date(Date.now() - 6 * 60000).toISOString();
  assert.deepEqual(customerState({ firstResponse: { state: 'waiting' }, enteredAt: entered, nextAt: today }), { text: '等待首响 · 6 分钟', tone: 'orange', hot: true });
  assert.equal(customerState({ firstResponse: { state: 'unknown', reason: 'possible-reply' } }).text, '可能已回复');
  assert.deepEqual(customerState({ firstResponse: { state: 'replied' }, nextAt: today, queueStatus: 'following' }), { text: '今天该跟了', tone: 'red' });
  assert.equal(customerState({ nextAt: '2000-01-01', queueStatus: 'following' }).text, '过了该跟的日子');
  assert.equal(customerState({ nextAt: '2000-01-01', queueStatus: 'closed' }).text, '已结束');
  assert.equal(firstResponseStatus({ state: 'not-tracked' }), '未纳入统计');
  assert.equal(firstResponseStatus({ state: 'waiting', working: false }), '非工作时段暂停');
  assert.equal(customerState({ firstResponse: { state: 'unknown', reason: 'unmatched' } }).text, '采集待核');
  assert.equal(customerState({ followupResponse: { state: 'waiting', elapsedWorkingMinutes: 35 } }).text, '等我们回 · 已等 35 工作分钟');
  assert.equal(customerState({ followupResponse: { state: 'replied' } }).text, '已回复跟进');
  assert.deepEqual(['purchase-grade', 'purchase-fact', 'purchase-decision', 'first-response-confirmed', 'first-response-matched',
    'queue-status', 'grade'].map(type => eventLabel[type]), ['事项评级', '修改事项资料', '确认购买事项', '确认已首响', '核对会话归属', '更新状态', '调整等级']);
  assert.equal(resolveAgentName('P-missing'), '未知操作人');
  assert.equal(resolveAgentName('P-fixture', [{ id: 'P-fixture', name: '验收销售' }]), '验收销售');
});

test('notification settings show both group fields, follow-up tiers and a separate rehearsal action', () => {
  const { SetupStep } = loadTeamFactory(['SetupStep']);
  const setup = render({ tag: SetupStep, children: [], props: { step: { id: 'notify', fields: [
    { key: 'chatId', label: '超时提醒播报群', type: 'select', value: 'oc_fixture' },
    { key: 'dailyChatId', label: '日报上传播报群', type: 'select', value: '' },
    { key: 'followupMinutes1', label: '跟进未回复第 1 档（分钟）', type: 'number', value: 30 },
    { key: 'followupMinutes2', label: '跟进未回复第 2 档（分钟）', type: 'number', value: 60 },
  ], actions: [{ id: 'test-notify', label: '发送群通知验证卡' }] } } });
  for (const label of ['超时提醒播报群', '日报上传播报群', '跟进未回复第 1 档（分钟）',
    '跟进未回复第 2 档（分钟）', '两个播报共用一群', '保存并检测', '发送群通知验证卡']) assert.ok(text(setup).includes(label), label);
});

test('the setup wizard renders steps, masks secrets and shows fixes for failed checks', () => {
  const { SetupWizard } = loadTeamFactory(['SetupWizard']);
  const tree = render({ tag: SetupWizard, props: { section: 'wecom', sections: [['connect', '连接', '公司']], initial: { overall: 'warn', sandbox: false, steps: [
    { id: 'feishu', title: '公司飞书', status: 'ok', fields: [], checks: [] },
    { id: 'wecom', title: '企业微信', status: 'warn', summary: '有 1 位成员没有客户联系权限',
      fields: [{ key: 'secret', label: '客户联系 Secret', type: 'secret', value: { set: true } }],
      copy: [{ label: '本机出口 IP', value: '203.0.113.5' }],
      checks: [{ id: 'perm', label: '有 1 位成员没有客户联系权限', status: 'warn', fix: '把成员加进可使用成员' }] },
  ] } }, children: [] });
  const output = text(tree);
  assert.match(output, /检测结果/);
  assert.match(output, /企业微信/);
  assert.match(output, /203\.0\.113\.5/);
  assert.match(output, /怎么处理：把成员加进可使用成员/);
  const secret = findAll(tree, node => node.tag === 'input' && node.props.type === 'password')[0];
  assert.equal(secret.props.value, '');
  assert.equal(secret.props.placeholder, '已填写，留空表示不修改');
  const current = findAll(tree, node => node.tag === 'button' && node.props['aria-current'] === 'page');
  assert.match(text(current[0]), /连接/);
});

test('onboarding shows the next step with its action and hides when everything is done', () => {
  const { OnboardingSteps } = loadTeamFactory(['OnboardingSteps']);
  const pending = render({ tag: OnboardingSteps, props: { initial: [
    { id: 'feishu', status: 'done' }, { id: 'wecom', status: 'done' },
    { id: 'installer', status: 'todo', action: { type: 'navigate', format: 'cmd', filename: '安装销售工作台.cmd',
      label: '打开安装说明', url: 'http://192.0.2.1/install' } }, { id: 'ready', status: 'todo' },
  ] }, children: [] });
  assert.match(text(pending), /安装采集助手/);
  const [link] = findAll(pending, node => node.tag === 'a' && node.props.href === 'http://192.0.2.1/install');
  assert.equal(text(link), '打开安装说明');
  assert.equal(link.props.download, undefined);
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
  assert.deepEqual(workspaceTabs(false).map(([, label]) => label), ['画像', '跟进', '回复', '资料']);
  assert.deepEqual(workspaceTabs(true).map(([, label]) => label), ['画像', '跟进', '回复', '资料', '复盘']);
  const quoted = [{ id: 'a', text: '我们想要培训课程，只用文字沟通' }, { id: 'b', text: '团队的预算是三万元' }];
  assert.equal(portraitEvidence('客户只接受文字沟通', quoted)?.id, 'a');
  assert.equal(portraitEvidence('次日发送报价', quoted), undefined);
  assert.equal(portraitEvidence('任意文本', quoted, 'b')?.id, 'b');
  assert.equal(portraitEvidence('文字沟通', [...quoted, { id: 'c', text: '文字沟通即可' }]), undefined);
});

test('portrait customer remarks quote the last substantive customer text rather than sales or placeholders', () => {
  const messages = [
    { id: 'system', direction: 'incoming', text: '我已经添加了你，现在可以开始聊天。' },
    { id: 'client', direction: 'incoming', text: '等后面有时间再咨询。' },
    { id: 'ack', direction: 'incoming', text: '谢谢！' },
    { id: 'picture', direction: 'incoming', kind: 'placeholder', text: '[非文本消息]' },
    { id: 'sales', direction: 'outgoing', text: '客户已购买' },
  ];
  assert.equal(latestPortraitCustomerMessage(messages)?.id, 'client');
  assert.equal(latestPortraitCustomerMessage(messages.filter(item => item.id !== 'client')), undefined);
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
  for (const label of ['概览', '聊天记录', '回复草稿', '跟进记录', '补记一条跟进', '我已回复', '下一步',
    '改等级和下一步', '全部资料（可以改）', '客户想要什么', '预算', '联系方式',
    '现在同步到飞书客户表', '看上次同步的飞书记录', '登记成交']) {
    assert.ok(text(overview).includes(label), label);
  }
  assert.match(text(component(CustomerDetail, { ...props, initialPanel: 'follow' })), /电话跟进.*撤销补录/);
  const chat = component(CustomerDetail, { ...props, initialPanel: 'chat', onOpenChat() {} });
  assert.match(text(chat), /打开会话工作区/);
  assert.match(text(component(CustomerDetail, { ...props, initialPanel: 'phone' })), /电话录音.*电话里聊了什么/);
  assert.doesNotMatch(text(component(CustomerDetail, { ...props,
    lead: { ...props.lead, capabilities: { edit: false } } })), /登记成交/);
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
  assert.match(text(tree), /不太确定.*谈到方案细节.*“我和合伙人商量”/);
  const buttons = findAll(tree, node => node.tag === 'button');
  buttons.find(node => text(node) === '算有效').props.onClick();
  buttons.find(node => text(node) === '不算').props.onClick();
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

test('notification settings keep the first response, daily and business-line groups independent', () => {
  const { SetupStep } = loadTeamFactory(['SetupStep']);
  const fields = [['chatId', '超时提醒播报群'], ['dailyChatId', '日报上传播报群'], ['bChatId', 'B 端群'], ['cChatId', 'C 端群']]
    .map(([key, label]) => ({ key, label, type: 'select', value: key, options: [{ value: key, label }] }));
  const page = component(SetupStep, { step: { id: 'notify', fields } });
  assert.deepEqual(findAll(page, item => item.tag === 'select').map(item => item.props.value), fields.map(field => field.key));
  assert.match(text(page), /B 端 \/ C 端分群/);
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

test('sales settings group connections and notifications under company, team accounts under team and personal accounts under mine', () => {
  function draw(hash, role, flags = {}) {
    const { SalesPanel } = loadTeamFactory([], { href: 'http://localhost/sales/team' + hash,
      onboarding: { steps: [], complete: true } });
    return component(SalesPanel, { initialData: { role, person: { id: 'person', name: '陈晨', role, feishuBound: true },
      wecomBindingStatus: 'verified', leads: [], ...flags } });
  }
  function navGroups(tree) {
    const [nav] = findAll(tree, node => node.tag === 'nav');
    const groups = {};
    let current;
    for (const child of nav.children) {
      if (child?.props?.className === 'sales-set-group') current = groups[text(child)] = [];
      if (child?.props?.className === 'sales-set-item') current.push(text(child));
    }
    return groups;
  }
  const status = draw('#sales-wecom', 'admin');
  const groups = navGroups(status);
  assert.ok(groups['公司'].includes('连接状态') && groups['公司'].includes('通知设置'));
  assert.deepEqual(groups['团队'], ['销售账号']);
  for (const label of ['企业微信', '归档器', '同步器', '飞书', '一键连接', '刷新状态']) assert.ok(text(status).includes(label), label);
  assert.match(text(draw('#sales-team-accounts', 'admin')), /团队飞书扫码.*打开销售登录页.*人员管理/);
  const own = draw('#sales-settings?section=accounts', 'sales');
  assert.ok(navGroups(own)['我的'].includes('我的账号'));
  assert.equal(navGroups(own)['团队'], undefined);
  assert.match(text(own), /陈晨.*公司飞书已登录.*企业微信已确认/);
  for (const route of ['#sales-wecom', '#sales-team-accounts', '#sales-settings?section=notify', '#sales-settings?section=wecom']) {
    const page = draw(route, 'sales');
    assert.doesNotMatch(text(page), /一键连接|团队飞书扫码|通知设置|人员管理|应用密钥/);
  }
});

test('the employee only sees personal onboarding when company checks are incomplete', () => {
  const steps = [{ id: 'feishu', status: 'done' }, { id: 'wecom', status: 'pending-verify', message: '已绑定，等待本机核验' },
    { id: 'installer', status: 'todo', action: { format: 'zip', filename: 'SalesCollector.zip',
      version: '1.1.1', size: 41943040, href: '/sales/team-api/collector?download=1', type: 'download' } },
    { id: 'ready', status: 'todo' }];
  const initialData = { role: 'sales', setupComplete: false, person: { id: 'sun', name: '孙晓', role: 'sales' }, leads: [] };
  const pending = loadTeamFactory(['OnboardingSteps'], { onboarding: { steps } });
  const pendingPage = component(pending.SalesPanel, { initialData });
  assert.match(text(pendingPage), /欢迎，孙晓.*等待本机核验.*下载 Windows 安装包（ZIP）/);
  assert.equal(findAll(pendingPage, node => node.props.className === 'sales-page').length, 0);
  const [download] = findAll(pendingPage, node => node.tag === 'a' && text(node) === '下载 Windows 安装包（ZIP）');
  assert.equal(download.props.href, '/sales/team-api/collector?download=1');
  assert.equal(download.props.download, undefined);
  assert.match(text(pendingPage), /40\.0 MB.*解压整个 ZIP.*InstallData.*安装采集助手\.cmd/);
  assert.doesNotMatch(text(pendingPage), /App Secret|查看公司接入/);
  const complete = loadTeamFactory(['OnboardingSteps'], { onboarding: { steps: steps.map(step => ({ ...step, status: 'done' })) } });
  assert.equal(findAll(component(complete.SalesPanel, { initialData }), node => node.props.className === 'sales-page').length, 1);
});

test('a verified seller on another browser sees their customer list and the first-backfill card', () => {
  const initialData = { role: 'sales', wecomBindingStatus: 'verified', person: { id: 'seller', name: '销售', role: 'sales' }, leads: [] };
  const batch = { state: 'collecting', cutoffDate: '2026-12-01', total: 199, collected: 16, pending: 3, graded: 0, published: 0 };
  const steps = [{ id: 'wecom', status: 'verified' }, { id: 'installer', status: 'todo' }, { id: 'ready', status: 'todo' }];
  const { SalesPanel } = loadTeamFactory([], { onboarding: { steps, batch } });
  const page = component(SalesPanel, { initialData });
  assert.equal(findAll(page, node => node.props.className === 'sales-page').length, 1);
  assert.match(text(page), /首次整理进度：已采 16\/199 · 待认领 3 · 已评级 0 · 已建档 0/);
  assert.match(text(page), /认领会话/);
  assert.match(text(page), /请保持企微登录/);
  assert.match(text(page), /历史截至 12月1日/);
});

test('the admin workbench stays open and everyday settings expose the company wizard', () => {
  const { SalesPanel } = loadTeamFactory([]);
  const initialData = { role: 'admin', setupComplete: false,
    person: { id: 'actor', name: '管理员', role: 'owner' }, leads: [], setup: { steps: [{ id: 'feishu', title: '公司飞书', status: 'todo' }] } };
  const workbench = component(SalesPanel, { initialData });
  assert.equal(findAll(workbench, node => node.props.className === 'sales-page').length, 1);
  assert.match(text(workbench), /连接本机企微/);
  assert.doesNotMatch(text(workbench), /部分公司接入项待检查/);
  const normal = loadTeamFactory([], { href: 'http://localhost/sales/team?collector=1' });
  const settings = component(normal.SalesPanel, { initialData });
  assert.match(text(settings), /电脑与同步/);
  for (const label of ['连接状态', '通知设置', '销售资料库', '销售账号']) assert.ok(text(settings).includes(label), label);
  const maintenance = loadTeamFactory([], { href: 'http://localhost/sales/team#sales-settings?section=connect' });
  assert.match(text(component(maintenance.SalesPanel, { initialData })), /公司飞书/);
});

test('NativeChatWorkspace refreshes on chat facts version changes without disposing its mounted instance', async () => {
  const source = buildClient();
  const start = source.indexOf('    function NativeChatWorkspace(');
  const end = source.indexOf('\n    function ', start + 1);
  const refs = [];
  const effects = [];
  let refIndex;
  let effectIndex;
  let mounted = 0;
  let refreshed = 0;
  let disposed = 0;
  const root = {};
  const componentSource = source.slice(start, end).replace("import(workspaceAssets + 'workspace.js')", 'loadWorkspace()');
  const workspace = runInNewContext(componentSource + '\nNativeChatWorkspace', {
    workspaceAssets: '/fixture/',
    teamApi: '/fixture/', teamMode: true, checkSession() {},
    useRef() {
      const index = refIndex++;
      return refs[index] ??= { current: index === 0 ? root : null };
    },
    useState: initial => [initial, () => {}],
    useEffect(effect, dependencies) {
      const index = effectIndex++;
      const previous = effects[index];
      if (previous && dependencies.every((value, i) => value === previous.dependencies[i])) return;
      previous?.cleanup?.();
      effects[index] = { dependencies, cleanup: effect() };
    },
    h: (tag, props) => ({ tag, props }),
    async loadWorkspace() {
      return { mountChatWorkspace(node) {
        assert.equal(node, root);
        mounted++;
        return Object.assign(() => { disposed++; }, { refresh() { refreshed++; } });
      } };
    },
  });
  async function draw(leadId, cachedAt) {
    refIndex = effectIndex = 0;
    const outer = workspace({ leadId, role: 'person', cachedAt, customer: { id: leadId } });
    assert.equal(outer.props.id, undefined);
    await new Promise(resolve => setImmediate(resolve));
  }
  await draw('one', 'version-1');
  await draw('one', 'version-2');
  await draw('one', 'version-2');
  assert.deepEqual([mounted, refreshed, disposed], [1, 1, 0]);
  await draw('two', 'version-2');
  assert.deepEqual([mounted, refreshed, disposed], [2, 1, 1]);
  effects[0].cleanup();
});

test('the administrator computer link resumes live onboarding with the signed-in account', () => {
  const steps = [{ id: 'feishu', status: 'done' }, { id: 'collector', status: 'todo', message: '等待这台电脑启动采集助手。' }];
  const { SalesPanel } = loadTeamFactory([], { href: 'http://localhost/sales/team?connect=1', onboarding: { steps } });
  const page = component(SalesPanel, { initialData: { role: 'admin', setupComplete: false,
    person: { id: 'actor', name: '当前账号', role: 'admin' }, leads: [] } });
  assert.match(text(page), /欢迎，当前账号.*等待这台电脑启动采集助手.*返回工作台/);
  assert.doesNotMatch(text(page), /示例|公司接入|App Secret/);
});

test('collector links only navigate to the owned download endpoint and let response headers control attachments', () => {
  const { CollectorDownloadLink } = loadTeamFactory(['CollectorDownloadLink'], { href: 'http://localhost/sales/team' });
  const link = component(CollectorDownloadLink, { href: 'http://localhost/sales/team-api/collector?download=1' });
  assert.equal(link.tag, 'a');
  assert.equal(link.props.href, '/sales/team-api/collector?download=1');
  assert.equal(link.props.download, undefined);
  const installer = component(CollectorDownloadLink, { href: '/sales/team-api/collector?installer=11111111-1111-4111-8111-111111111111' });
  assert.equal(installer.tag, 'a');
  assert.equal(installer.props.download, undefined);
  for (const href of ['https://outside.invalid/sales/team-api/collector?download=1', '/sales/team-api/collector?download=0', '/install']) {
    const invalid = component(CollectorDownloadLink, { href });
    assert.equal(invalid.props.role, 'alert');
    assert.match(text(invalid), /安装包地址有误/);
  }
});

test('the opening guide offers one Windows installer and a same-page confirmation', () => {
  const { OnboardingSteps } = loadTeamFactory(['OnboardingSteps']);
  const open = { id: 'installer', status: 'todo', action: { type: 'prepare-install', format: 'cmd',
    filename: '安装采集助手.cmd', version: '1.1.3', label: '下载并安装采集助手',
    alternate: { url: '/sales/team-api/collector?download=1' } } };
  const install = component(OnboardingSteps, { steps: [open] });
  assert.equal(findAll(install, node => node.tag === 'button' && text(node) === '下载并安装采集助手').length, 1);
  assert.match(text(install), /打开浏览器下载的安装文件.*回到这里确认电脑/);
  const confirm = component(OnboardingSteps, { steps: [{ ...open, status: 'done' },
    { id: 'collector', status: 'todo', message: '已检测到「SALES-PC」，请确认这台电脑。', action: {
      type: 'pair', method: 'POST', url: '/sales/team-api/collector', body: { action: 'pair', id: 'device' }, label: '确认这台电脑' } }] });
  assert.equal(findAll(confirm, node => node.tag === 'button' && text(node) === '确认这台电脑').length, 1);
  assert.equal(findAll(confirm, node => node.tag === 'a').length, 0);
});

test('onboarding and the customer banner queue the selected retry without blocking entry', async () => {
  const requests = [], updates = [];
  const action = { type: 'retry-sync', method: 'POST', url: '/sales/team-api/collector', label: '立即重新采集',
    body: { action: 'request-sync', id: 'this-pc', force: true } };
  const steps = [{ id: 'wecom', status: 'pending-verify' }, { id: 'installer', status: 'done' },
    { id: 'collector', status: 'error', action, message: '回环连接超时（ETIMEDOUT）' }, { id: 'ready', status: 'todo' }];
  const { OnboardingSteps, SalesPanel } = loadTeamFactory(['OnboardingSteps'], {
    onboarding: { steps, canEnterWorkbench: true }, onState: value => updates.push(value),
    fetch: async (url, opts) => { requests.push([url, JSON.parse(opts.body)]); return Response.json({}); },
  });
  let entered = false;
  const card = component(OnboardingSteps, { steps, canEnterWorkbench: true, onEnter: () => { entered = true; } });
  const controls = (node, label) => findAll(node, item => item.tag === 'button' && text(item) === label);
  controls(card, '先进入工作台（后台继续自动采集）')[0].props.onClick();
  assert.equal(entered, true);
  const page = component(SalesPanel, { initialData: { role: 'sales', wecomBindingStatus: 'verified',
    person: { id: 'seller', role: 'sales' }, leads: [] } });
  assert.equal(controls(page, '查看开通进度').length, 1);
  for (const node of [card, page]) {
    assert.match(text(node), /ETIMEDOUT/);
    await controls(node, '立即重新采集')[0].props.onClick();
  }
  assert.deepEqual(requests, [[action.url, action.body], [action.url, action.body]]);
  assert.equal(updates.filter(value => typeof value === 'string' && value.includes('约 15 秒')).length, 2);
});

test('prepareInstall clicks a download link with an isolated target only inside the harness frame', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const url = '/sales/team-api/collector?installer=' + id;
  for (const embedded of [true, false]) {
    let clicked, removed = false;
    const { useOnboarding } = loadTeamFactory(['useOnboarding'], { embedded,
      fetch: async () => Response.json({ id, url }), document: {
        createElement() { return { click() { clicked = { ...this }; }, remove() { removed = true; } }; },
        body: { appendChild() {} },
      },
    });
    await useOnboarding(true, 'seller').prepareInstall();
    assert.equal(clicked.href, url);
    assert.equal(clicked.download, '');
    assert.equal(clicked.target, embedded ? '_blank' : undefined);
    assert.equal(clicked.rel, embedded ? 'noopener' : undefined);
    assert.ok(removed);
  }
});

test('collector requests turn an empty endpoint error into readable feedback', async () => {
  const { collectorRequest } = loadTeamFactory(['collectorRequest'], {
    fetch: async () => new Response(null, { status: 405 }),
  });
  await assert.rejects(collectorRequest({ action: 'request-sync' }), /无法读取采集助手回执/);
});

test('chat and settings can wait for the same identified device receipt', async () => {
  const messages = [];
  const calls = [];
  const receipts = [
    { manualCollection: { id: 'run', status: 'queued' } },
    { devices: [{ id: 'computer', state: 'ok', manualCollection: { id: 'run', status: 'running' } }] },
    { devices: [{ id: 'computer', state: 'ok', manualCollection: { id: 'run', status: 'done', uploaded: 4, pendingClaim: 0 } }] },
  ];
  const { syncCollectorDevice, collectorChoices } = loadTeamFactory(['syncCollectorDevice', 'collectorChoices'], {
    fetch: async (url, options) => {
      calls.push(options.method ? JSON.parse(options.body) : null);
      return Response.json(receipts.shift());
    },
  });
  assert.equal(collectorChoices([{ id: 'old', state: 'offline' }, { id: 'computer', state: 'ok' }]).chosen.id, 'computer');
  assert.equal(collectorChoices([{ id: 'a', state: 'ok' }, { id: 'b', state: 'ok' }]).chosen, null);
  assert.equal(await syncCollectorDevice('computer', new AbortController().signal, text => messages.push(text)), '已采集并同步 4 条新增消息。');
  assert.deepEqual(calls, [{ action: 'request-sync', id: 'computer' }, null, null]);
  assert.match(messages.join(' '), /等待.*正在读取和同步/);
});
