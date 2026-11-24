import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

// 用最小的假 React 渲染组件树，只检查结构和文案，不依赖浏览器。
function loadTeamFactory(exportsList) {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(client, { URL, window: { [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState(value) { return [typeof value === 'function' ? value() : value, () => {}]; },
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
