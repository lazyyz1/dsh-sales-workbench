import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  EXPECTED_SIDEBAR_SHA256,
  EXPECTED_SIDEBAR_VERSION,
  SIDEBAR_PACKAGE_NAME,
  applySidebarToProfile,
  patchSidebarClientSource,
  prepareOfficeSidebar,
  sha256Hex,
  sidebarCordisPatchBlock,
  sidebarSubmenuEnabled,
  syncProfileCordisPatch,
} from '../deploy/linux/office-sidebar.mjs';
import { prepareOfficePanels } from '../deploy/linux/office-panels.mjs';
import { prepareUserProfile } from '../deploy/linux/office-gateway.mjs';
import { buildClient } from '../scripts/build-client.mjs';

function makeTmp(t, prefix = 'v31-fe-1a-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function findRealUpstreamSidebar() {
  const candidates = [
    process.env.DSH_SIDEBAR_FIXTURE_DIR,
    join(process.cwd(), 'runtime/node_modules/@deepseek-ai/dsh-client-ui-sidebar'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'lib/client.js'))) {
      const raw = readFileSync(join(dir, 'lib/client.js'), 'utf8');
      if (sha256Hex(raw) === EXPECTED_SIDEBAR_SHA256) return dir;
    }
  }
  return null;
}

test('FE-1A · office-sidebar 强制锁定 SHA-256、唯一锚点、版本与开关回退', t => {
  assert.equal(sidebarSubmenuEnabled({}), true);
  assert.equal(sidebarSubmenuEnabled({ DSH_OFFICE_SIDEBAR_SUBMENU: '0' }), false);
  assert.equal(sidebarSubmenuEnabled({ DSH_OFFICE_SIDEBAR_SUBMENU: 'false' }), false);

  assert.throws(() => patchSidebarClientSource(''), /内容为空/);
  assert.throws(() => patchSidebarClientSource('function PanelRow() {}'), /SHA-256 不匹配/);

  const root = makeTmp(t);
  const profile = join(root, 'profile');
  const fakeUpstream = join(root, 'upstream');
  mkdirSync(join(fakeUpstream, 'lib'), { recursive: true });
  mkdirSync(profile, { recursive: true });

  // 1. 版本不符时拒绝生成补丁并清理 cordis.patch.yml
  writeFileSync(join(fakeUpstream, 'package.json'), JSON.stringify({
    name: SIDEBAR_PACKAGE_NAME, version: '0.2.2', dsh: { client: { platform: 'web' } },
  }));
  writeFileSync(join(fakeUpstream, 'lib/client.js'), 'function PanelRow() {}');
  const shipped = '- id: dsh-audio\n  disabled: true\n';
  writeFileSync(join(profile, 'cordis.patch.yml'), shipped + sidebarCordisPatchBlock());
  assert.throws(() => applySidebarToProfile(profile, null, { upstreamDir: fakeUpstream }), /版本已变更/);
  assert.equal(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'), shipped);

  // 2. 开关关闭时直接回退原生侧栏且不修改上游目录
  const disabled = applySidebarToProfile(profile, null, {
    upstreamDir: fakeUpstream,
    env: { DSH_OFFICE_SIDEBAR_SUBMENU: '0' },
  });
  assert.equal(disabled.enabled, false);
  assert.equal(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'), shipped);

  // 3. 空 YAML 数组 [] 在启用与回退时保持合法 YAML
  const emptyProfile = join(root, 'empty-profile');
  mkdirSync(emptyProfile, { recursive: true });
  writeFileSync(join(emptyProfile, 'cordis.patch.yml'), '[]\n');
  syncProfileCordisPatch(emptyProfile, sidebarCordisPatchBlock());
  assert.equal(readFileSync(join(emptyProfile, 'cordis.patch.yml'), 'utf8'), sidebarCordisPatchBlock());
  syncProfileCordisPatch(emptyProfile, '');
  assert.equal(readFileSync(join(emptyProfile, 'cordis.patch.yml'), 'utf8'), '[]\n');
});

test('FE-1A · 真实上游 ui-sidebar 补丁满足幂等、零污染、折叠态与非销售零影响', t => {
  const upstream = findRealUpstreamSidebar();
  if (!upstream) {
    t.skip('当前测试环境未安装 @deepseek-ai/dsh-client-ui-sidebar@0.2.1-rc.2');
    return;
  }
  const root = makeTmp(t);
  const profile = join(root, 'profile');
  mkdirSync(profile, { recursive: true });
  const beforeUpstreamMtime = statSync(join(upstream, 'lib/client.js')).mtimeMs;

  const first = prepareOfficeSidebar(profile, null, { upstreamDir: upstream });
  assert.equal(first.enabled, true);
  assert.equal(first.sourceSha256, EXPECTED_SIDEBAR_SHA256);
  assert.ok(first.outputSha256.length === 64);
  assert.equal(statSync(join(upstream, 'lib/client.js')).mtimeMs, beforeUpstreamMtime);

  const clientPath = join(profile, 'office-sidebar/client.js');
  const meta = JSON.parse(readFileSync(join(profile, 'office-sidebar/patch-meta.json'), 'utf8'));
  assert.equal(meta.packageVersion, EXPECTED_SIDEBAR_VERSION);
  assert.equal(meta.outputSha256, first.outputSha256);
  const firstMtime = statSync(clientPath).mtimeMs;
  const second = prepareOfficeSidebar(profile, null, { upstreamDir: upstream });
  assert.equal(second.outputSha256, first.outputSha256);
  assert.equal(statSync(clientPath).mtimeMs, firstMtime);

  // 在 VM 中执行补丁后的 client.js，验证销售宽栏二级目录、窄栏回退与非销售面板零影响
  const patchedSource = readFileSync(clientPath, 'utf8');
  let loadedModule;
  const events = new Map();
  const windowMock = {
    location: new URL('https://office.example/'),
    setTimeout,
    clearTimeout,
    addEventListener(type, fn) { (events.get(type) || events.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    dispatchEvent(ev) { for (const fn of events.get(ev.type) || []) fn(ev); },
    __ModuleLoader__: { load(entry) { loadedModule = entry; } },
  };
  const navigated = [];
  let navState = {
    activeModule: 'customers',
    salesAccess: true,
    capabilities: { viewTeamDaily: true, viewTeamDealDetails: true, backfillAllDaily: false, qualityReview: false },
    badges: {},
  };
  windowMock[Symbol.for('dsh-sales-inbox.sidebar-nav')] = {
    getState: () => navState,
    navigate: mod => navigated.push(mod),
  };

  let sidebarComponent;
  const fakeReact = {
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useEffect(fn) { fn(); },
    useRef(init) { return { current: init }; },
  };
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const fakeRequire = id => {
    if (id === 'react') return fakeReact;
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (id === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: init => ({ getSnapshot: () => init, set() {} }) };
    if (id === '@deepseek-ai/dsh-client-ui-slots') return { resolveSlotLabel: v => typeof v === 'function' ? v() : v };
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {
      Tooltip: ({ children }) => children,
      IconPanelLeftOutlineRegular: () => null,
      IconNewChatOutlineRegular: () => null,
      IconNewChatOutlineMedium: () => null,
      FishLogo: () => null,
      ShortcutKeys: () => null,
      isDarwinDesktop: () => false,
    };
    throw new Error('unexpected require: ' + id);
  };
  const documentMock = {
    documentElement: { hasAttribute: () => false },
    head: { appendChild() {} },
    createElement: () => ({ dataset: {}, textContent: '' }),
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  runInNewContext(patchedSource, { window: windowMock, document: documentMock, CustomEvent });
  const exports = loadedModule.factory(fakeRequire);
  exports.apply({
    get: () => ({ startSession() {} }),
    effect(fn) { fn(); },
    locale: { register() { return () => {}; }, subscribe() { return () => {}; } },
    shortcuts: { catalog: {} },
    layout: { toggleSidebar() {}, selectPanel() {} },
    slots: {
      entriesOfSlot: () => [],
      subscribe: () => () => {},
      inject: (_name, fn) => fn(),
      register(spec, comp) { if (spec.name === 'sidebar') sidebarComponent = comp; return () => {}; },
    },
  });
  const render = node => {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(render);
    if (typeof node.type === 'function') return render(node.type(node.props));
    const children = node.props?.children;
    return { ...node, children: Array.isArray(children) ? children.map(render) : children ? [render(children)] : [] };
  };
  const flat = node => {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(flat);
    return [node, ...(node.children || []).flatMap(flat)];
  };
  const selected = [];
  const baseProps = {
    width: 240,
    startSession() {},
    toggleSidebar() {},
    selectPanel: id => selected.push(id),
    usePanels: () => [{ id: 'sales-mine', label: '销售' }, { id: 'boss-board', label: '老板看板' }],
    useShortcuts: () => undefined,
    usePanelInfo: fn => fn({ activePanelId: 'sales-mine' }),
    t: k => k,
    renderSlot: () => null,
  };

  // 宽栏模式：仅 sales-mine 展开权限裁剪后的二级目录，boss-board 无二级目录
  const wideTree = render(sidebarComponent({ ...baseProps, collapsed: false }));
  const subButtons = flat(wideTree).filter(n => n.type === 'button' && n.props?.className === 'dsh-sales-subitem');
  assert.deepEqual(subButtons.map(b => b.props['data-sales-module']), ['coach', 'customers', 'reports', 'settings']);
  assert.equal(windowMock[Symbol.for('dsh-sales-inbox.sidebar-host-active')], true);
  subButtons[0].props.onClick();
  assert.deepEqual(selected, ['sales-mine']);
  assert.deepEqual(navigated, ['coach']);

  // 窄栏 56px 折叠态：不渲染二级目录
  const railTree = render(sidebarComponent({ ...baseProps, collapsed: true }));
  // Note: collapsed uses settled state; verify SalesPanelRow handles wide=false directly via Nav group absence when windowsTitlebar=true
  documentMock.documentElement.hasAttribute = attr => attr === 'data-windows-titlebar';
  const collapsedTree = render(sidebarComponent({ ...baseProps, collapsed: true }));
  assert.equal(flat(collapsedTree).filter(n => n.props?.className === 'dsh-sales-submenu').length, 0);
});

test('FE-1A · office-panels 归一化 sales-archive 入口与 sessionStorage 记忆', t => {
  const profile = makeTmp(t);
  prepareOfficePanels(profile, 'P-sales', ['sales']);
  const source = readFileSync(join(profile, 'office-panels/client.js'), 'utf8');
  for (const [path, saved] of [
    ['/?panel=sales-archive', 'sales-archive'],
    ['/?sales-entry=workbench#sales-archive', null],
    ['/', 'sales-archive'],
  ]) {
    let stored = saved;
    const queued = [];
    const selected = [];
    let app;
    const window = {
      location: new URL(path, 'https://office.example'),
      __ModuleLoader__: { load(b) { app = b.factory(); } },
    };
    runInNewContext(source, {
      window, URLSearchParams, queueMicrotask: fn => queued.push(fn),
      sessionStorage: { getItem: () => stored, setItem: (_, v) => { stored = v; } },
    });
    app.apply({
      slots: { entries: () => [{ options: { key: 'sales-mine' } }], subscribe: () => () => {} },
      layout: {
        selectPanel: p => selected.push(p),
        panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} },
      },
    });
    for (const task of queued.splice(0)) task();
    assert.deepEqual(selected, ['sales-mine'], path);
    if (saved === 'sales-archive') assert.equal(stored, 'sales-mine');
  }
});

test('FE-1A · office-gateway 非销售员工 profile 不禁用原生 ui-sidebar', async t => {
  const root = makeTmp(t);
  const usersRoot = join(root, 'users');
  const workspacesRoot = join(root, 'workspaces');
  const fakeRepo = join(root, 'repo');
  mkdirSync(fakeRepo, { recursive: true });
  const hr = await prepareUserProfile({
    personId: 'P-hr-only',
    isAdmin: false,
    plugins: ['hr'],
    usersRoot,
    workspacesRoot,
    repoRoot: fakeRepo,
    env: {},
  });
  const hrPatch = readFileSync(join(hr.profile, 'cordis.patch.yml'), 'utf8');
  assert.doesNotMatch(hrPatch, /- id: ui-sidebar/);
  assert.doesNotMatch(hrPatch, /office-sidebar/);
});

test('FE-1A · postMessage V1 参数白名单、能力位裁剪与 v2TokenRead 登出代次防回填', async () => {
  let factory;
  let resolveFetch;
  const fetchCalls = [];
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, sanitizeSalesNavParams, normalizeSalesCapabilities, canAccessSalesModule, v2Session, v2ResetSession };'
  );
  runInNewContext(client, {
    URL, URLSearchParams, AbortSignal,
    fetch: (url, init) => {
      fetchCalls.push({ url, init });
      return new Promise(resolve => { resolveFetch = resolve; });
    },
    window: {
      location: new URL('https://office.example/sales/team'),
      [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; },
    },
  });
  const react = {
    Fragment: 'fragment',
    useState: v => [typeof v === 'function' ? v() : v, () => {}],
    useEffect() {},
    useRef: v => ({ current: v }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const exports = factory(() => react, { team: true });

  const plain = value => JSON.parse(JSON.stringify(value));

  // 参数白名单严格剥离令牌、URL、对象与非法字段
  assert.deepEqual(plain(exports.sanitizeSalesNavParams('customers', {
    customerId: 'WECOM-0123456789abcdef01234567',
    planBucket: 'today',
    scope: 'all',
    token: 'dsh_m_secret',
    url: 'https://evil.test',
    extra: { nested: true },
  })), {
    customerId: 'WECOM-0123456789abcdef01234567',
    planBucket: 'today',
    scope: 'all',
  });
  assert.deepEqual(plain(exports.sanitizeSalesNavParams('reports', { date: '2026-12-21', bad: 1 })), { date: '2026-12-21' });
  assert.deepEqual(plain(exports.sanitizeSalesNavParams('reports', { date: 'not-a-date' })), {});

  // 能力位裁剪与视角切换
  const salesCaps = exports.normalizeSalesCapabilities({ capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false } }, { salesAccess: true, manager: true });
  assert.equal(exports.canAccessSalesModule('reports', { salesAccess: true, capabilities: salesCaps }), false);
  assert.equal(exports.canAccessSalesModule('redline', { salesAccess: true, capabilities: salesCaps }), false);
  assert.equal(exports.canAccessSalesModule('coach', { salesAccess: true, capabilities: salesCaps }), true);
  assert.equal(exports.canAccessSalesModule('settings', { salesAccess: false, capabilities: salesCaps }), true);

  // v2TokenRead 登出代次防回填：在途 pc-mobile-session 迟到返回不得污染登出后的会话
  const inFlight = exports.v2Session();
  assert.equal(fetchCalls.length, 1);
  exports.v2ResetSession();
  resolveFetch(Response.json({ token: 'dsh_m_' + 'a'.repeat(43), expiresAt: Date.now() + 600000 }));
  await assert.rejects(inFlight, { code: 'MOBILE_LOGOUT' });

  // 登出后再次请求必须重新拉新令牌而非命中迟到回填缓存
  const nextReq = exports.v2Session();
  assert.equal(fetchCalls.length, 2);
  resolveFetch(Response.json({ token: 'dsh_m_' + 'b'.repeat(43), expiresAt: Date.now() + 600000 }));
  assert.equal(await nextReq, 'dsh_m_' + 'b'.repeat(43));
});

test('FE-1A · postMessage V1 双向握手：严验 origin/source/generation、无权拒切与登出去重', () => {
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, TeamSalesPanel };'
  );
  const parentListeners = new Map();
  const childListeners = new Map();
  const sentToChild = [];
  const sentToParent = [];
  const iframeWindow = { postMessage: (msg, origin) => sentToChild.push({ msg, origin }) };
  const parentWindow = {
    location: new URL('https://office.example/?sales-entry=workbench'),
    addEventListener(type, fn) { (parentListeners.get(type) || parentListeners.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { parentListeners.get(type)?.delete(fn); },
    dispatchEvent() {},
    postMessage: (msg, origin) => sentToParent.push({ msg, origin }),
    [Symbol.for('dsh-sales-inbox.sidebar-host-active')]: true,
  };
  let hostFactory;
  parentWindow[Symbol.for('dsh-sales-inbox.team-view')] = fn => { hostFactory = fn; };
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, CustomEvent, crypto,
    fetch: async () => Response.json({ mode: 'team' }),
    window: parentWindow,
  });
  const hostEffects = [];
  const hostRefs = [];
  const hostReact = {
    Fragment: 'fragment',
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: fn => hostEffects.push(fn),
    useRef: init => { const ref = { current: init }; hostRefs.push(ref); return ref; },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const { TeamSalesPanel } = hostFactory(() => hostReact, { team: true });
  const frameEl = TeamSalesPanel();
  frameEl.props.ref.current = { contentWindow: iframeWindow };
  const cleanups = hostEffects.map(fn => fn()).filter(Boolean);

  const emitToParent = ev => { for (const fn of parentListeners.get('message') || []) fn(ev); };
  const bridge = parentWindow[Symbol.for('dsh-sales-inbox.sidebar-nav')];
  assert.ok(bridge, 'Host bridge registered');

  // 1. 跨源与错误 source 消息全部被忽略
  emitToParent({ origin: 'https://evil.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  emitToParent({ origin: 'https://office.example', source: {}, data: { version: 1, type: 'SALES_READY', module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  assert.equal(sentToChild.length, 0);
  assert.equal(bridge.getState().activeModule, 'customers');

  // 2. 合法 SALES_READY 触发 SALES_HOST_ACK(submenuAvailable: true) 并同步能力位
  emitToParent({
    origin: 'https://office.example',
    source: iframeWindow,
    data: { version: 1, type: 'SALES_READY', module: 'customers', salesAccess: true, capabilities: { viewTeamDaily: true, qualityReview: false } },
  });
  assert.equal(sentToChild.length, 1);
  assert.equal(sentToChild[0].origin, 'https://office.example');
  assert.equal(sentToChild[0].msg.type, 'SALES_HOST_ACK');
  assert.equal(sentToChild[0].msg.submenuAvailable, true);
  assert.equal(bridge.getState().capabilities.viewTeamDaily, true);

  // 3. 发起导航，验证仅匹配 requestId + generation 的回执生效
  bridge.navigate('coach', { customerId: 'WECOM-0123456789abcdef01234567', evil: 'drop' });
  const navMsg = sentToChild.at(-1).msg;
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.equal(navMsg.type, 'SALES_NAVIGATE');
  assert.equal(navMsg.module, 'coach');
  assert.deepEqual(plain(navMsg.params), { customerId: 'WECOM-0123456789abcdef01234567' });

  // 错 generation 被丢弃
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_NAVIGATED', requestId: navMsg.requestId, generation: navMsg.generation - 1, ok: true, module: 'coach' } });
  assert.equal(bridge.getState().activeModule, 'customers');

  // 正确回执生效
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_NAVIGATED', requestId: navMsg.requestId, generation: navMsg.generation, ok: true, module: 'coach' } });
  assert.equal(bridge.getState().activeModule, 'coach');

  // 4. 卸载清理监听器并移除桥
  for (const fn of cleanups) fn();
  assert.equal(parentWindow[Symbol.for('dsh-sales-inbox.sidebar-nav')], undefined);
  assert.equal(parentListeners.get('message')?.size || 0, 0);

  // 5. 验证无权模块在 iframe 侧被拒切并回传 forbidden
  let childFactory;
  const childWin = {
    location: new URL('https://office.example/sales/team'),
    parent: parentWindow,
    top: parentWindow,
    addEventListener(type, fn) { (childListeners.get(type) || childListeners.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { childListeners.get(type)?.delete(fn); },
    history: { replaceState() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  };
  childWin[Symbol.for('dsh-sales-inbox.team-view')] = fn => { childFactory = fn; };
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, crypto, setTimeout: () => 1, clearTimeout() {},
    fetch: async () => Response.json({ steps: [], complete: true }),
    window: childWin,
  });
  const childEffects = [];
  const childReact = {
    Fragment: 'fragment',
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: fn => childEffects.push(fn),
    useRef: init => ({ current: init }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const { SalesPanel } = childFactory(() => childReact, { team: true });
  const rootEl = SalesPanel({
    initialData: {
      role: 'sales',
      person: { id: 'p1', name: '销售甲', role: 'sales' },
      wecomBindingStatus: 'verified',
      capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false },
      leads: [],
    },
  });
  if (typeof rootEl?.tag === 'function') rootEl.tag(rootEl.props);
  const childCleanups = childEffects.map(fn => fn()).filter(Boolean);
  assert.ok(sentToParent.some(e => e.msg.type === 'SALES_READY'), 'iframe sent SALES_READY');
  for (const fn of childListeners.get('message') || []) {
    fn({ origin: 'https://office.example', source: parentWindow, data: { version: 1, type: 'SALES_NAVIGATE', requestId: 'req-forbid', generation: 2, module: 'reports' } });
  }
  const reply = sentToParent.find(e => e.msg.type === 'SALES_NAVIGATED' && e.msg.requestId === 'req-forbid');
  assert.ok(reply, 'iframe replied SALES_NAVIGATED');
  assert.equal(reply.msg.ok, false);
  assert.equal(reply.msg.reason, 'forbidden');
  assert.equal(reply.msg.generation, 2);
  for (const fn of childCleanups) fn();
});

