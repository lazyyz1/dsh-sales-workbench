import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { latestPortraitCustomerMessage, portraitEvidence, workspaceTabs } from '../sales-inbox/workspace.js';

// 用最小的假 React 渲染组件树，只检查结构和文案，不依赖浏览器。
function loadTeamFactory(exportsList, { href = 'http://localhost/', onboarding, fetch, document, embedded = false, onState = () => {}, stateValues = [] } = {}) {
  let factory;
  let stateIndex = 0;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(client, { URL, URLSearchParams, AbortSignal, fetch, document, window: { ...(embedded && { top: {} }), location: new URL(href), setTimeout: callback => queueMicrotask(callback),
    [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState(value) {
      if (stateIndex < stateValues.length) return [stateValues[stateIndex++], onState];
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

test('销售入口把客户、配对、通知动作和页签传给工作台 iframe', () => {
  const { TeamSalesPanel } = loadTeamFactory(['TeamSalesPanel'], {
    href: 'https://office.example/?sales-entry=setup&customer=a&quality=q&collectorPair=p&collector=1&connect=1' +
      '&bind=1&device=d&firstResponse=followup&followupRound=r#sales-reports?customer=b',
  });
  const frame = TeamSalesPanel();
  assert.equal(frame.tag, 'iframe');
  const target = new URL(frame.props.src, 'https://office.example');
  assert.equal(target.pathname, '/sales/team');
  assert.equal(target.hash, '#sales-reports');
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    desktop: '1', setup: '1', customer: 'b', quality: 'q', collectorPair: 'p', collector: '1',
    connect: '1', bind: '1', device: 'd', firstResponse: 'followup', followupRound: 'r',
  });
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
  // 首响已下线：详情不再显示「第一次回复」和「我已回复」
  assert.doesNotMatch(text(component(CustomerDetail, props)), /第一次回复|我已回复/);
  for (const label of ['概览', '聊天记录', '回复草稿', '跟进记录', '补记一条跟进', '下一步',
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

test('人员管理按状态折叠人员，仅管理员可移出、恢复并选择在职销售批量接手', () => {
  const people = [
    { id: 'member', name: '待开通成员', status: 'pending-login', role: 'sales', wecomBound: true },
    { id: 'seller', name: '在职销售', status: 'active', roles: ['sales_rep'], feishuBound: true, wecomBound: true },
    { id: 'boss', name: '管理员', status: 'active', role: 'admin', feishuBound: true, wecomBound: true },
    { id: 'old', name: '离职员工', status: 'disabled', feishuBound: true, customerCount: 2 },
    { id: 'out', name: '移出成员', status: 'dismissed', customerCount: 1 },
  ];
  for (const editable of [true, false]) {
    const { PeoplePanel } = loadTeamFactory(['PeoplePanel'], { stateValues: [people, editable, false, false] });
    const page = component(PeoplePanel, { currentPersonId: 'boss' });
    const groups = findAll(page, node => node.tag === 'details');
    const removed = groups.find(node => text(node.children[0]) === '已移出（1 人）');
    const departed = groups.find(node => text(node.children[0]) === '已离职（1 人）');
    assert.ok(removed && !removed.props.open && text(removed).includes('移出成员'));
    assert.ok(departed && !departed.props.open && text(departed).includes('离职员工'));
    assert.deepEqual(page.children.filter(node => node?.tag === 'article').map(node => text(node.children[0])),
      ['待开通成员', '在职销售', '管理员']);
    const action = (tree, label) => findAll(tree, node => node.tag === 'button' && text(node) === label).length;
    assert.equal(action(page, '移出销售名单'), Number(editable));
    assert.equal(action(removed, '恢复'), Number(editable));
    for (const group of [removed, departed]) {
      assert.equal(action(group, '批量转移客户'), Number(editable));
      assert.deepEqual(findAll(group, node => node.tag === 'option' && node.props.value).map(node => node.props.value),
        editable ? ['seller'] : []);
    }
  }
});

test('日报显示计入的 AI 项并允许直接上传，未处理的候选不会锁住上传与锁定按钮', async () => {
  const requests = [];
  const date = '2026-12-03';
  const report = { today: date, rows: [], availableDates: [], metrics: [], pending: [],
    totals: { wechatAdded: 0, communicationConfirmed: 2, communicationAiRecognized: 1 },
    reviews: [{ id: 'one', name: '客户甲', aiRecognized: true, canConfirm: true,
      suggestion: { status: 'effective', reason: '客户询问方案' } }],
    pendingReviews: [{ kind: 'appointment', id: 'two', decision: null }],
  };
  const { DailyDashboard } = loadTeamFactory(['DailyDashboard'], { stateValues: [report, '', 0, date],
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return Response.json({ receipt: { created: true } });
    } });
  const page = component(DailyDashboard, { role: 'sales', timezone: 'Asia/Shanghai', canUploadDaily: true });
  assert.match(text(page), /有效沟通2AI 识别 1 项，可修改/);
  assert.doesNotMatch(text(page), /待你确认|确认完|项待确认/);
  const button = label => findAll(page, node => node.tag === 'button' && text(node) === label)[0];
  assert.equal(button('上传日报到飞书').props.disabled, false);
  assert.equal(button('锁定日报').props.disabled, false);
  button('上传日报到飞书').props.onClick();
  assert.deepEqual(requests, [{ action: 'daily-upload', date }]);
});

test('采集设备仅在用电脑提供操作，撤销设备折叠为只读历史', () => {
  const devices = [{ id: 'new', name: '在用电脑', state: 'ok', pairedAt: 1000 },
    ...Array.from({ length: 4 }, (_, index) => ({ id: 'old' + index, name: '旧设备' + index, state: 'revoked',
      circuitBreaker: { tripped: true } }))];
  const { CollectorPanel } = loadTeamFactory(['CollectorPanel'], { stateValues: [devices] });
  const page = component(CollectorPanel, { personId: 'sales' });
  const history = findAll(page, node => node.tag === 'details' && text(node.children[0]) === '历史设备 4 台')[0];
  assert.ok(history && !history.props.open);
  assert.equal(findAll(history, node => node.tag === 'li').length, 4);
  assert.equal(findAll(history, node => node.tag === 'button').length, 0);
  const active = findAll(page, node => node.tag === 'article');
  assert.equal(active.length, 1);
  assert.match(text(active[0]), /在用电脑/);
});

test('销售可从已修改筛选重新登记没有当前 AI 建议的已撤销记录', () => {
  const date = '2026-12-03';
  const revised = { id: 'one', name: '客户甲', source: 'manual', canConfirm: true, revokedByOwner: true,
    factHistory: [{ eventId: 'history', revision: 2, confirmed: false, reason: '原说明' }] };
  const report = { today: date, rows: [], availableDates: [], metrics: [], pending: [], totals: {},
    reviews: [revised, { id: 'two', name: '客户乙', source: 'pending' }] };
  const changes = [];
  const { DailyDashboard } = loadTeamFactory(['DailyDashboard'], { onState: next => changes.push(next),
    stateValues: [report, '', 0, date, false, null, null, false, '', 'manual'] });
  const page = component(DailyDashboard, { role: 'sales', timezone: 'Asia/Shanghai' });
  assert.equal(findAll(page, node => node.tag === 'button' && text(node) === '已修改')[0].props['aria-pressed'], true);
  assert.match(text(page), /客户甲.*人工已撤销，未计入日报/);
  assert.doesNotMatch(text(page), /客户乙/);
  findAll(page, node => node.tag === 'button' && text(node) === '重新登记')[0].props.onClick();
  const editor = changes.at(-1);
  assert.equal(editor.item.id, revised.id);
  assert.equal(editor.item.factHistory.at(-1).revision, 2);
  assert.equal(editor.existing, true);
});

test('主管看板按在册人员展示首响和采集提醒，保留历史客户移交和新发现账号的权限提醒', () => {
  const report = { today: '2026-12-03', rows: [{ id: 'current', name: '在册员工' }], totals: {},
    activity: [{ id: 'current', receipt: { mode: 'manual' }, syncState: 'updated', dailyStatus: '已手动锁定' }],
    firstResponse: [{ id: 'former', overdue: 3 }], overdueDaily: [{ id: 'former', name: '已移出', dailyStatus: '待上传' }] };
  const ledger = { noContactPermission: [{ memberId: '新发现账号' }],
    collectionEmployees: [{ ownerId: 'former', employeeId: 'former', name: '旧采集人员', freshness: 'stale' }] };
  const { TeamDashboard } = loadTeamFactory(['TeamDashboard'], { stateValues: [report, ledger, []] });
  const page = component(TeamDashboard, { data: { leads: [
    { id: 'one', owner: { id: 'former', name: '已移出' }, name: '旧客户', firstResponse: { overdue: true } },
    { id: 'two', owner: { id: 'current', name: '在册员工' }, name: '已交接客户',
      transfers: [{ at: '2026-12-03T00:00:00Z', from: { name: '已移出' }, to: { name: '在册员工' }, via: '工作台' }] },
  ] } });
  assert.match(text(page), /新发现账号.*客户联系/);
  assert.doesNotMatch(text(page), /旧采集人员|旧客户|已移出 的昨日日报|超时没回 3/);
  const names = findAll(page, node => node.tag === 'table' && node.props['aria-label'] === '今天每个人')[0];
  assert.match(text(names), /在册员工.*已手动锁定/);
  assert.doesNotMatch(text(names), /已移出|有更新待上传/);
  const transfers = findAll(page, node => node.tag === 'table' && node.props['aria-label'] === '客户移交')[0];
  assert.match(text(transfers), /已交接客户已移出在册员工/);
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
  // 本地采集已下线：首次整理进度卡不再出现在工作台
  assert.doesNotMatch(text(page), /首次整理进度|认领会话|请保持企微登录/);
});

test('the admin workbench stays open and everyday settings expose the company wizard', () => {
  const { SalesPanel } = loadTeamFactory([]);
  const initialData = { role: 'admin', setupComplete: false,
    person: { id: 'actor', name: '管理员', role: 'owner' }, leads: [], setup: { steps: [{ id: 'feishu', title: '公司飞书', status: 'todo' }] } };
  const workbench = component(SalesPanel, { initialData });
  assert.equal(findAll(workbench, node => node.props.className === 'sales-page').length, 1);
  assert.doesNotMatch(text(workbench), /连接本机企微/); // 本地采集已下线
  assert.doesNotMatch(text(workbench), /部分公司接入项待检查/);
  const normal = loadTeamFactory([], { href: 'http://localhost/sales/team?collector=1' });
  const settings = component(normal.SalesPanel, { initialData });
  assert.doesNotMatch(text(settings), /电脑与同步/); // 本地采集已下线，旧链接只打开设置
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
