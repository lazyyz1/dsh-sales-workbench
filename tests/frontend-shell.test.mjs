import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { latestPortraitCustomerMessage, portraitEvidence, workspaceTabs } from '../sales-inbox/workspace.js';

// 用最小的假 React 渲染组件树，只检查结构和文案，不依赖浏览器。
function loadTeamFactory(exportsList, { href = 'http://localhost/', onboarding, fetch } = {}) {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(client, { URL, URLSearchParams, AbortSignal, fetch, window: { location: new URL(href), setTimeout: callback => queueMicrotask(callback),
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
  assert.match(text(settings), /人员离职.*设备管理/);
  for (const label of ['公司飞书', 'AI 判定', '测试实例记录', '飞书知识库']) assert.ok(text(settings).includes(label), label);
  const maintenance = loadTeamFactory([], { href: 'http://localhost/sales/team?setup=1' });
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
