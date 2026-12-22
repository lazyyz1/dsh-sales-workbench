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
import { MOBILE_ERROR_CODES } from '../sales-inbox/modules/shared/contracts.mjs';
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

  // 2. 开关关闭时直接回退原生侧栏（含带独立注释行与尾随空格的历史受管区块变体）且不修改上游目录（P2-02）
  writeFileSync(
    join(profile, 'cordis.patch.yml'),
    shipped + '- id: ui-sidebar # legacy  \n  disabled: true   \n  # standalone comment line\n- insert:\n    - id: office-sidebar\n      name: ./office-sidebar/index.mjs # edited  \n'
  );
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

  // 窄栏 56px 折叠态：不渲染二级目录且绝不宣告宿主接管（P0-06）；重新展开后立即恢复接管
  const railTree = render(sidebarComponent({ ...baseProps, collapsed: true }));
  void railTree;
  documentMock.documentElement.hasAttribute = attr => attr === 'data-windows-titlebar';
  const collapsedTree = render(sidebarComponent({ ...baseProps, collapsed: true }));
  assert.equal(flat(collapsedTree).filter(n => n.props?.className === 'dsh-sales-submenu').length, 0);
  assert.equal(windowMock[Symbol.for('dsh-sales-inbox.sidebar-host-active')], false, '56px 折叠态必须撤销宿主接管标记');
  const reExpanded = render(sidebarComponent({ ...baseProps, collapsed: false }));
  assert.equal(flat(reExpanded).filter(n => n.props?.className === 'dsh-sales-submenu').length, 1);
  assert.equal(windowMock[Symbol.for('dsh-sales-inbox.sidebar-host-active')], true, '恢复宽栏后重新宣告宿主接管');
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

test('FE-1A · postMessage V1 参数白名单、严格能力位、v2Fetch 防跨会话重发与客户端核价/错误码全覆盖', async () => {
  let factory;
  const fetchHandlers = [];
  const fetchCalls = [];
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, sanitizeSalesNavParams, validateSalesNavParams, validateSalesNavEnvelope, normalizeSalesCapabilities, canAccessSalesModule, v2Session, v2Fetch, v2ResetSession, coachDraftNeedsPriceCheck, v2Messages };'
  );
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, setTimeout, clearTimeout,
    fetch: (url, init) => {
      fetchCalls.push({ url: String(url), method: init?.method || 'GET', init });
      const next = fetchHandlers.shift();
      return next ? next(url, init) : Promise.reject(new Error('unexpected fetch: ' + url));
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

  // 1. 参数白名单严格拒绝未知键、令牌、URL 与非 ID qualityId（P0-05）
  assert.equal(exports.validateSalesNavParams('customers', { customerId: 'WECOM-0123456789abcdef01234567', token: 'dsh_m_secret' }).ok, false);
  assert.equal(exports.validateSalesNavParams('redline', { qualityId: 'https://evil.example/x' }).ok, false);
  assert.equal(exports.validateSalesNavParams('reports', { date: '2026-02-30' }).ok, false);
  assert.deepEqual(plain(exports.validateSalesNavParams('customers', {
    customerId: 'WECOM-0123456789abcdef01234567',
    planBucket: 'today',
    scope: 'all',
  })), {
    ok: true,
    params: { customerId: 'WECOM-0123456789abcdef01234567', planBucket: 'today', scope: 'all' },
  });
  assert.deepEqual(plain(exports.validateSalesNavParams('reports', { date: '2026-12-21' })), { ok: true, params: { date: '2026-12-21' } });

  // 信封校验拒绝缺代次 SALES_STATE_SYNC、缺 requestId 的 SALES_NAVIGATE、未知字段及原型属性 constructor（P0-05）
  assert.equal(exports.validateSalesNavEnvelope({ version: 1, type: 'SALES_STATE_SYNC', module: 'customers', capabilities: {} }), false);
  assert.equal(exports.validateSalesNavEnvelope({ version: 1, type: 'SALES_NAVIGATE', generation: 2, module: 'coach' }), false);
  assert.equal(exports.validateSalesNavEnvelope({ version: 1, type: 'SALES_HOST_ACK', generation: 2, submenuAvailable: true, evil: 1 }), false);
  assert.equal(exports.validateSalesNavEnvelope({ version: 1, type: 'constructor', generation: 2 }), false);
  assert.equal(exports.validateSalesNavParams('constructor', { a: 1 }).ok, false);
  assert.equal(exports.validateSalesNavEnvelope({ version: 1, type: 'SALES_LOGOUT', generation: 2, requestId: 'out-1' }), true);

  // 2. 严格布尔能力位：字符串 "false" 绝不为真，显式 capabilities 不被 manager 覆盖（P1-03）
  const strictCaps = exports.normalizeSalesCapabilities(
    { capabilities: { viewTeamDaily: 'false', viewTeamDealDetails: false, backfillAllDaily: 'true', qualityReview: 0 } },
    { salesAccess: true, manager: true }
  );
  assert.deepEqual(plain(strictCaps), {
    viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false,
  });
  assert.equal(exports.canAccessSalesModule('reports', { salesAccess: true, capabilities: strictCaps }), false);
  assert.equal(exports.canAccessSalesModule('redline', { salesAccess: true, capabilities: strictCaps }), false);
  assert.equal(exports.canAccessSalesModule('coach', { salesAccess: true, capabilities: strictCaps }), true);
  assert.equal(exports.canAccessSalesModule('settings', { salesAccess: false, capabilities: strictCaps }), true);

  // 3. v2TokenRead 登出代次防回填
  let resolveTok1;
  fetchHandlers.push(() => new Promise(r => { resolveTok1 = r; }));
  const inFlight = exports.v2Session();
  assert.equal(fetchCalls.length, 1);
  exports.v2ResetSession();
  resolveTok1(Response.json({ token: 'dsh_m_' + 'a'.repeat(43), expiresAt: Date.now() + 600000 }));
  await assert.rejects(inFlight, { code: 'MOBILE_LOGOUT' });

  // 4. P0-04: v2Fetch 绑定发起代次，登出或 MOBILE_SESSION_VIEW_CHANGED 后绝不跨会话重发业务 POST
  let resolvePost;
  fetchHandlers.push(async () => Response.json({ token: 'dsh_m_' + 'b'.repeat(43), expiresAt: Date.now() + 600000 }));
  fetchHandlers.push(() => new Promise(r => { resolvePost = r; }));
  const postPromise = exports.v2Fetch('/customers/A/deals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  await new Promise(r => setTimeout(r, 10));
  exports.v2ResetSession();
  resolvePost(new Response(JSON.stringify({ code: 'MOBILE_SESSION_VIEW_CHANGED', error: '视角已切换' }), { status: 401 }));
  await assert.rejects(postPromise, { code: 'MOBILE_LOGOUT' });
  assert.equal(fetchCalls.filter(c => c.url.includes('/customers/A/deals')).length, 1, '绝不跨会话二次重发 POST');

  // R-02: 跨标签页切换视角服务端返回 MOBILE_SESSION_INVALID 时，业务 POST 绝不透明换票重发；且旧令牌被清理
  fetchHandlers.push(async () => Response.json({ token: 'dsh_m_' + 'c'.repeat(43), expiresAt: Date.now() + 600000 }));
  fetchHandlers.push(async () => new Response(JSON.stringify({ code: 'MOBILE_SESSION_INVALID', error: '会话已失效' }), { status: 401 }));
  await assert.rejects(
    exports.v2Fetch('/customers/B/deals', { method: 'POST', headers: {}, body: '{}' }),
    { code: 'MOBILE_SESSION_INVALID' }
  );
  assert.equal(fetchCalls.filter(c => c.url.includes('/customers/B/deals')).length, 1, 'MOBILE_SESSION_INVALID 绝不重发 POST');

  // 收到 MOBILE_SESSION_VIEW_CHANGED 后同样清除旧缓存令牌，下次独立请求必须重新换票
  fetchHandlers.push(async () => Response.json({ token: 'dsh_m_' + 'd'.repeat(43), expiresAt: Date.now() + 600000 }));
  fetchHandlers.push(async () => new Response(JSON.stringify({ code: 'MOBILE_SESSION_VIEW_CHANGED', error: '视角已切换' }), { status: 401 }));
  await assert.rejects(
    exports.v2Fetch('/customers/C/deals', { method: 'POST', headers: {}, body: '{}' }),
    { code: 'MOBILE_SESSION_VIEW_CHANGED' }
  );
  const tokenCallsBefore = fetchCalls.filter(c => c.url.includes('pc-mobile-session')).length;
  fetchHandlers.push(async () => Response.json({ token: 'dsh_m_' + 'e'.repeat(43), expiresAt: Date.now() + 600000 }));
  fetchHandlers.push(async () => Response.json({ ok: true }));
  await exports.v2Fetch('/customers/C', { method: 'GET', headers: {} });
  assert.equal(fetchCalls.filter(c => c.url.includes('pc-mobile-session')).length, tokenCallsBefore + 1, 'VIEW_CHANGED 后必须重换令牌而非复用死令牌');

  // 5. 客户端核价守卫补齐中阿混排与 R-05 全部 8 组正反例，且放行非报价统计数量
  for (const blockedText of [
    '本期［待核价］',
    '报名3980元',
    '这期只要1万五，您考虑一下',
    '报名费是1万五',
    '本期两千一位，包食宿',
    '本期只要3980，今天报名',
    '本期只要3980一位',
    '本期只收3百五，含食宿',
    '本期3980一位，包食宿',
    '原价3980，现价2980',
    '本期每人3980，含食宿',
    '只需3980，含食宿',
    '今天报名99一位',
    '本期3980/人，含食宿',
  ]) {
    assert.equal(exports.coachDraftNeedsPriceCheck({ text: blockedText }), true, '应拦截未核价草稿: ' + blockedText);
  }
  for (const allowedText of [
    '累计1万粉丝，3千人校区',
    '每天只要10分钟就能落地',
    '只要3天就能学会',
    '3百人大会',
    '两千人校区',
    '只要3百人参加',
    '报名截止还有一百二十天',
    '本期只要3千人就能开班',
    '每月15号开课',
    '每天10点上课',
  ]) {
    assert.equal(exports.coachDraftNeedsPriceCheck({ text: allowedText }), false, '不得误拦非报价数量: ' + allowedText);
  }

  // 6. PC v2Messages 100% 覆盖 MOBILE_ERROR_CODES 全部 68 项
  const missingCodes = Object.values(MOBILE_ERROR_CODES).filter(code => !Object.hasOwn(exports.v2Messages, code));
  assert.deepEqual(missingCodes, []);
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
    URL, URLSearchParams, AbortController, AbortSignal, CustomEvent, crypto, setTimeout, clearTimeout,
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

  // 2. P1-01: iframe 未 READY 前点击导航只入队，不提前发送；READY 到达后先发 ACK 再发送最后一次有效导航
  assert.equal(bridge.navigate('coach', { customerId: 'WECOM-0123456789abcdef01234567', evil: 'drop' }), false, '未知参数键被拒');
  assert.equal(bridge.navigate('coach', { customerId: 'WECOM-0123456789abcdef01234567' }), true);
  assert.equal(sentToChild.length, 0, 'READY 前不提前投递 SALES_NAVIGATE');

  // 合法 SALES_READY 触发 SALES_HOST_ACK(submenuAvailable: true) 并重发排队导航
  emitToParent({
    origin: 'https://office.example',
    source: iframeWindow,
    data: { version: 1, type: 'SALES_READY', module: 'customers', salesAccess: true, capabilities: { viewTeamDaily: true, qualityReview: false } },
  });
  assert.equal(sentToChild.length, 2);
  assert.equal(sentToChild[0].origin, 'https://office.example');
  assert.equal(sentToChild[0].msg.type, 'SALES_HOST_ACK');
  assert.equal(sentToChild[0].msg.submenuAvailable, true);
  assert.equal(bridge.getState().capabilities.viewTeamDaily, true);

  const plain = value => JSON.parse(JSON.stringify(value));
  const navMsg = sentToChild[1].msg;
  assert.equal(navMsg.type, 'SALES_NAVIGATE');
  assert.equal(navMsg.module, 'coach');
  assert.deepEqual(plain(navMsg.params), { customerId: 'WECOM-0123456789abcdef01234567' });

  // 错 generation 与错 module 回执均被丢弃（P0-05）
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_NAVIGATED', requestId: navMsg.requestId, generation: navMsg.generation - 1, ok: true, module: 'coach' } });
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_NAVIGATED', requestId: navMsg.requestId, generation: navMsg.generation, ok: true, module: 'reports' } });
  assert.equal(bridge.getState().activeModule, 'customers');

  // 缺代次 SALES_STATE_SYNC 被丢弃
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_STATE_SYNC', module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: false } } });
  assert.equal(bridge.getState().capabilities.viewTeamDaily, true);

  // 正确回执生效
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_NAVIGATED', requestId: navMsg.requestId, generation: navMsg.generation, ok: true, module: 'coach' } });
  assert.equal(bridge.getState().activeModule, 'coach');

  // 旧代次 SALES_LOGOUT 不触发宿主登出；正确代次立即清空能力位并递增宿主代次，阻断后续迟到旧代次消息恢复权限（P0-05）
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_LOGOUT', requestId: 'out-old', generation: navMsg.generation + 9 } });
  assert.equal(bridge.getState().salesAccess, true);
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_LOGOUT', requestId: 'out-ok', generation: navMsg.generation } });
  assert.equal(bridge.getState().salesAccess, false);
  assert.equal(bridge.getState().capabilities.viewTeamDaily, false);
  // P0-02: 登出后迟到的旧正整数代次、零代次、缺失代次 READY 与 SYNC 全部被拒绝，ACK 总数不增，绝不恢复权限
  const ackCountBeforeLate = sentToChild.filter(e => e.msg.type === 'SALES_HOST_ACK').length;
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_STATE_SYNC', generation: navMsg.generation, module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', generation: navMsg.generation, module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', generation: 0, module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', module: 'reports', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  assert.equal(bridge.getState().salesAccess, false, '登出后迟到任意代次消息均不得恢复 salesAccess');
  assert.equal(bridge.getState().capabilities.viewTeamDaily, false, '登出后迟到任意代次消息均不得恢复 viewTeamDaily');
  assert.equal(sentToChild.filter(e => e.msg.type === 'SALES_HOST_ACK').length, ackCountBeforeLate, '登出后迟到 READY 绝不得触发新 ACK');
  // iframe 真实重新加载（onLoad）后，重新登录的新文档首次 READY 才允许建立新代次握手
  frameEl.props.onLoad();
  emitToParent({ origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', generation: 0, module: 'customers', salesAccess: true, capabilities: { viewTeamDaily: false } } });
  assert.equal(bridge.getState().salesAccess, true, '重新加载文档后新登录 READY 应正常握手');
  assert.equal(bridge.getState().capabilities.viewTeamDaily, false);
  assert.equal(sentToChild.filter(e => e.msg.type === 'SALES_HOST_ACK').length, ackCountBeforeLate + 1);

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
  // 旧代次 SALES_HOST_ACK（gen 1 < 2）与缺 requestId 的 SALES_NAVIGATE 被 iframe 拒绝
  const beforeLen = sentToParent.length;
  for (const fn of childListeners.get('message') || []) {
    fn({ origin: 'https://office.example', source: parentWindow, data: { version: 1, type: 'SALES_NAVIGATE', generation: 2, module: 'coach' } });
    fn({ origin: 'https://office.example', source: parentWindow, data: { version: 1, type: 'SALES_HOST_ACK', generation: 1, submenuAvailable: true } });
  }
  assert.equal(sentToParent.length, beforeLen);
  for (const fn of childCleanups) fn();
});

test('FE-1A · 独立军师快切客按客户 key 销毁计划草稿、校验 actions.coach === true 且上传截图按钮点击不抛错（R-01 / P0-03 / P1-06）', () => {
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, CoachModuleHost, CoachCustomerSession };'
  );
  let factory;
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => Response.json({ items: [] }),
    window: {
      location: new URL('https://office.example/sales/team'),
      addEventListener() {}, removeEventListener() {},
      history: { replaceState() {} },
      [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; },
    },
  });
  const makeReact = initialStates => {
    let idx = 0;
    return {
      Fragment: 'fragment',
      useState: init => {
        const value = idx < initialStates.length ? initialStates[idx++] : (typeof init === 'function' ? init() : init);
        return [value, () => {}];
      },
      useEffect() {},
      useRef: v => ({ current: v }),
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
  };
  const findNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const n of node) findNodes(n, pred, out); return out; }
    if (pred(node)) out.push(node);
    for (const c of node.children || []) findNodes(c, pred, out);
    return out;
  };
  const collectText = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join('');
    if (typeof node.tag === 'function') {
      if (node.tag.name === 'CoachCustomerSession' || node.tag.name === 'CoachChatPanel') return '[[SESSION:' + (node.props?.key || '') + ']]';
      return collectText(node.tag(node.props));
    }
    return (node.children || []).map(collectText).join('');
  };

  // 1. P0-03: currentId=B 但 detailState.id=A（刚切客 B 详情尚未返回）→ 严禁挂载会话
  const { CoachModuleHost: Host1 } = factory(() => makeReact([
    'WECOM-b',
    { id: 'WECOM-a', data: { canEdit: true, readOnly: false, access: { actions: { coach: true } }, customer: { id: 'WECOM-a', name: '客户A', canEdit: true } }, loading: true, error: '' },
  ]), { team: true });
  const text1 = collectText(Host1({ selectedId: 'WECOM-b' }));
  assert.doesNotMatch(text1, /\[\[SESSION:/, '切客到 B 且 B 详情未就绪时严禁挂载旧客 A 的会话');
  assert.match(text1, /正在核验客户资料与军师权限/);

  // 2. P0-03: 详情缺少 access.actions.coach === true 时禁止挂载军师
  const { CoachModuleHost: Host2 } = factory(() => makeReact([
    'WECOM-a',
    { id: 'WECOM-a', data: { canEdit: true, readOnly: false, access: { actions: {} }, customer: { id: 'WECOM-a', name: '客户A', canEdit: true } }, loading: false, error: '' },
  ]), { team: true });
  const text2 = collectText(Host2({ selectedId: 'WECOM-a' }));
  assert.doesNotMatch(text2, /\[\[SESSION:/, '缺失 actions.coach === true 时不得挂载军师');
  assert.match(text2, /当前客户暂不可使用 AI 军师/);

  // 3. R-01 + P1-06: 权限满足时，按 key="coach-session:<id>" 挂载独立子组件（切客即卸载销毁计划草稿），且上传截图回调点击触发 picker.click() 不抛错
  const { CoachModuleHost: Host3, CoachCustomerSession } = factory(() => makeReact([
    'WECOM-0123456789abcdef01234567',
    { id: 'WECOM-0123456789abcdef01234567', data: { canEdit: true, readOnly: false, access: { actions: { coach: true, uploadScreenshot: true, confirmScreenshot: true } }, customer: { id: 'WECOM-0123456789abcdef01234567', name: '客户A', canEdit: true } }, loading: false, error: '' },
  ]), { team: true });
  const hostTree = Host3({ selectedId: 'WECOM-0123456789abcdef01234567' });
  const sessions = findNodes(hostTree, n => n.tag === CoachCustomerSession);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].props.key, 'coach-session:WECOM-0123456789abcdef01234567', '必须按客户 ID 设 key 隔离计划与草稿生命周期');
  // 渲染 CoachCustomerSession 验证 ScreenshotImport 收到 quickShotPicker 且 onAttachScreenshot 调用不抛错
  const sessionTree = CoachCustomerSession(sessions[0].props);
  const coachNode = findNodes(sessionTree, n => typeof n.tag === 'function' && n.tag.name === 'CoachChatPanel')[0];
  const shotNode = coachNode?.props?.screenshotSlot;
  assert.ok(shotNode?.props?.quickShotPicker, 'ScreenshotImport 必须绑定 quickShotPicker ref');
  let clicked = 0;
  shotNode.props.quickShotPicker.current = { click() { clicked += 1; } };
  coachNode.props.onAttachScreenshot();
  assert.equal(clicked, 1, '点击军师上传截图按钮必须安全触发文件选择器而非抛 TypeError');
});

test('FE-1A · TeamSalesPanel 仅 hash 变更不丢 iframeReady，query 文档变更才重设握手代次（P1-01）', () => {
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, TeamSalesPanel };'
  );
  const listeners = new Map();
  const sent = [];
  const iframeWindow = { postMessage: (msg, origin) => sent.push({ msg, origin }) };
  const parentWindow = {
    location: new URL('https://office.example/?sales-entry=workbench'),
    addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent() {},
    [Symbol.for('dsh-sales-inbox.sidebar-host-active')]: true,
  };
  let hostFactory;
  parentWindow[Symbol.for('dsh-sales-inbox.team-view')] = fn => { hostFactory = fn; };
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, CustomEvent, crypto, setTimeout, clearTimeout,
    fetch: async () => Response.json({ mode: 'team' }),
    window: parentWindow,
  });
  const states = [], refs = [], effectSlots = [];
  let pendingEffects = [], sIdx = 0, rIdx = 0, eIdx = 0;
  const react = {
    Fragment: 'fragment',
    useState: init => {
      const i = sIdx++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useRef: init => {
      const i = rIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useEffect: (fn, deps) => {
      const i = eIdx++;
      const prev = effectSlots[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (changed) pendingEffects.push({ i, fn, deps });
    },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const { TeamSalesPanel } = hostFactory(() => react, { team: true });
  const mount = () => {
    sIdx = 0; rIdx = 0; eIdx = 0; pendingEffects = [];
    const el = TeamSalesPanel();
    if (el?.props?.ref) el.props.ref.current = { contentWindow: iframeWindow };
    for (const eff of pendingEffects) {
      if (typeof effectSlots[eff.i]?.cleanup === 'function') effectSlots[eff.i].cleanup();
      effectSlots[eff.i] = { deps: eff.deps, cleanup: eff.fn() };
    }
    return el;
  };
  const emit = (type, ev) => { for (const fn of listeners.get(type) || []) fn(ev); };

  mount();
  // 首次 READY
  emit('message', { origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', module: 'customers', salesAccess: true, capabilities: { viewTeamDaily: true } } });
  const ack1 = sent.find(e => e.msg.type === 'SALES_HOST_ACK');
  assert.ok(ack1);

  // 1. 仅 hash 变化（#sales-daily）不重载 iframe，保留 iframeReady，后续导航立刻下发 SALES_NAVIGATE
  parentWindow.location = new URL('https://office.example/?sales-entry=workbench#sales-daily');
  emit('hashchange', {});
  mount();
  const beforeNav = sent.length;
  const bridge = parentWindow[Symbol.for('dsh-sales-inbox.sidebar-nav')];
  assert.equal(bridge.navigate('reports'), true);
  assert.equal(sent.length, beforeNav + 1, '仅 hash 变化后桥仍就绪，导航应立即下发');
  assert.equal(sent[sent.length - 1].msg.type, 'SALES_NAVIGATE');
  assert.equal(sent[sent.length - 1].msg.generation, ack1.msg.generation);

  // 2. query 参数变化（#sales-mine?customer=WECOM-1）导致 iframe 文档重载，重置 ready 与代次，并能接住重载后的新 SALES_READY
  parentWindow.location = new URL('https://office.example/?sales-entry=workbench#sales-mine?customer=WECOM-1');
  emit('hashchange', {});
  mount();
  const bridgeAfterReload = parentWindow[Symbol.for('dsh-sales-inbox.sidebar-nav')];
  const beforeQueue = sent.length;
  assert.equal(bridgeAfterReload.navigate('coach'), true);
  assert.equal(sent.length, beforeQueue, '文档重载后 READY 前导航应排队不提前下发');
  emit('message', { origin: 'https://office.example', source: iframeWindow, data: { version: 1, type: 'SALES_READY', module: 'customers', salesAccess: true, capabilities: {} } });
  assert.equal(sent[beforeQueue].msg.type, 'SALES_HOST_ACK');
  assert.ok(sent[beforeQueue].msg.generation > ack1.msg.generation, '文档重载必须递增宿主代次');
  assert.equal(sent[beforeQueue + 1].msg.type, 'SALES_NAVIGATE');
  assert.equal(sent[beforeQueue + 1].msg.module, 'coach');

  // 3. P1-06: 同址 window.location.reload()（管理视角切回销售视角，未登出）发新零代次 READY → 递增代次、发出新 ACK 且立即撤销 viewTeamDaily
  const acksBeforeSwitch = sent.filter(e => e.msg.type === 'SALES_HOST_ACK').length;
  const genBeforeSwitch = sent[beforeQueue].msg.generation;
  emit('message', {
    origin: 'https://office.example',
    source: iframeWindow,
    data: { version: 1, type: 'SALES_READY', generation: 0, module: 'customers', salesAccess: true, capabilities: { viewTeamDaily: false, qualityReview: false } },
  });
  const acksAfterSwitch = sent.filter(e => e.msg.type === 'SALES_HOST_ACK');
  assert.equal(acksAfterSwitch.length, acksBeforeSwitch + 1, '同址 reload 切视角必须重发 ACK');
  assert.ok(acksAfterSwitch.at(-1).msg.generation > genBeforeSwitch, '同址 reload 必须递增宿主代次');
  assert.equal(bridgeAfterReload.getState().capabilities.viewTeamDaily, false, '切回销售视角后宿主必须同步撤掉 viewTeamDaily');
});

test('FE-1A · 有状态军师会话：切客销毁计划草稿、MOBILE_SESSION_INVALID/撤权plan锁写、SSE不覆盖mediaRevision、bootstrap切角色清能力位（R-01 / P1-01 / P1-06 / P1-07）', async () => {
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, SalesWorkbench, CoachCustomerSession, CoachChatPanel };'
  );
  const makeStateful = (fetchImpl, initialUrl = 'https://office.example/sales/team') => {
    let factory;
    const ut = (fn, ms, ...a) => { const h = setTimeout(fn, ms, ...a); h?.unref?.(); return h; };
    runInNewContext(client, {
      URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, TextDecoder, TextEncoder, crypto,
      setTimeout: ut, clearTimeout, setInterval: () => 1, clearInterval() {},
      navigator: { onLine: true, userAgent: 'node' },
      document: { hidden: false, addEventListener() {}, removeEventListener() {}, documentElement: { style: {} }, querySelector: () => null },
      fetch: fetchImpl,
      window: {
        location: new URL(initialUrl),
        addEventListener() {}, removeEventListener() {},
        history: { replaceState() {} },
        [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; },
      },
    });
    const states = [], refs = [], effectSlots = [];
    let pe = [], sIdx = 0, rIdx = 0, eIdx = 0;
    const react = {
      Fragment: 'fragment',
      useState: init => {
        const i = sIdx++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef: init => {
        const i = rIdx++;
        if (!(i in refs)) refs[i] = { current: init };
        return refs[i];
      },
      useEffect: (fn, deps) => {
        const i = eIdx++;
        const prev = effectSlots[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
        if (changed) pe.push({ i, fn, deps });
      },
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
    const api = factory(() => react, { team: true });
    const mount = (Comp, props) => {
      sIdx = 0; rIdx = 0; eIdx = 0; pe = [];
      const tree = Comp(props);
      for (const eff of pe) {
        if (typeof effectSlots[eff.i]?.cleanup === 'function') effectSlots[eff.i].cleanup();
        effectSlots[eff.i] = { deps: eff.deps, cleanup: eff.fn() };
      }
      return tree;
    };
    const dispose = () => { for (const slot of effectSlots) slot?.cleanup?.(); };
    return { api, mount, states, refs, dispose };
  };
  const findAllNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const n of node) findAllNodes(n, pred, out); return out; }
    if (pred(node)) out.push(node);
    for (const c of node.children || []) findAllNodes(c, pred, out);
    return out;
  };
  const collect = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collect).join('');
    return (node.children || []).map(collect).join('');
  };

  // 1. R-01 + P1-01: 有状态 CoachCustomerSession 创建计划草稿、切客卸载销毁，且收到 MOBILE_SESSION_INVALID 时锁定并卸载 ScreenshotImport
  let sessionMode = 'ok';
  const sessionA = makeStateful(async url => {
    const u = String(url);
    if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 's'.repeat(43), expiresAt: Date.now() + 600000 });
    if (u.includes('/followups')) {
      if (sessionMode === 'revoked_plan') return new Response(JSON.stringify({ code: 'MOBILE_SALES_REVOKED', error: '权限已撤回' }), { status: 403 });
      return Response.json({ serverNow: '2026-12-21T10:00:00Z', items: [], canEdit: true, mediaRevision: 7 });
    }
    return Response.json({ ok: true });
  });
  const propsA = { currentId: 'WECOM-0123456789abcdef01234567', card: { id: 'WECOM-0123456789abcdef01234567', name: '客户A' }, canShot: true };
  sessionA.mount(sessionA.api.CoachCustomerSession, propsA);
  await new Promise(r => setTimeout(r, 25));
  const treeA = sessionA.mount(sessionA.api.CoachCustomerSession, propsA);
  const coachElA = findAllNodes(treeA, n => typeof n.tag === 'function' && n.tag.name === 'CoachChatPanel')[0];
  assert.ok(coachElA?.props?.onCreatePlan, '客户 A 应支持创建计划建议');
  // 打开计划编辑草稿
  coachElA.props.onCreatePlan('明天回电确认试听时间');
  const treeADraft = sessionA.mount(sessionA.api.CoachCustomerSession, propsA);
  assert.ok(findAllNodes(treeADraft, n => typeof n.tag === 'function' && /PlanEditor|Modal/.test(n.tag.name)).length > 0, '客户 A 已打开计划草稿弹窗');
  // 触发 onRevoked（模拟 CoachChatPanel 收到 MOBILE_SESSION_INVALID）→ 立即卸载 ScreenshotImport
  coachElA.props.onRevoked('MOBILE_SESSION_INVALID');
  const treeARevoked = sessionA.mount(sessionA.api.CoachCustomerSession, propsA);
  const coachElARevoked = findAllNodes(treeARevoked, n => typeof n.tag === 'function' && n.tag.name === 'CoachChatPanel')[0];
  assert.equal(coachElARevoked?.props?.screenshotSlot, null, '撤权后必须卸载 ScreenshotImport');
  // 切客卸载 A（销毁旧会话控制器与草稿），新会话 B 干净挂载无任何 A 草稿
  sessionA.dispose();
  const sessionB = makeStateful(async url => {
    const u = String(url);
    if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 't'.repeat(43), expiresAt: Date.now() + 600000 });
    return Response.json({ serverNow: '2026-12-21T10:00:00Z', items: [], canEdit: true, mediaRevision: 2 });
  });
  const treeB = sessionB.mount(sessionB.api.CoachCustomerSession, { currentId: 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb', card: { id: 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb', name: '客户B' }, canShot: true });
  assert.equal(findAllNodes(treeB, n => typeof n.tag === 'function' && /PlanEditor|Modal/.test(n.tag.name)).length, 0, '切客到 B 后绝不继承 A 的计划草稿');
  sessionB.dispose();

  // 2. P1-01: CoachChatPanel 收到 401 MOBILE_SESSION_INVALID 清空内容并锁死、无重试按钮并回调 onRevoked；plan 返回 403 MOBILE_SALES_REVOKED 时 seedTrigger 绝不发起 POST
  let invalidRevoked = '';
  let markInvSettled;
  const invSettled = new Promise(r => { markInvSettled = r; });
  const coachInv = makeStateful(async url => {
    if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'u'.repeat(43), expiresAt: Date.now() + 600000 });
    if (String(url).includes('/coach/suggestions')) return Response.json({ items: [] });
    return new Response(JSON.stringify({ code: 'MOBILE_SESSION_INVALID', error: '会话已失效' }), { status: 401 });
  });
  const invProps = { customerId: 'WECOM-1', card: { id: 'WECOM-1', name: '客户A' }, plan: { data: { mediaRevision: 1 } }, onRevoked: c => { invalidRevoked = c; markInvSettled(); } };
  const invTree0 = coachInv.mount(coachInv.api.CoachChatPanel, invProps);
  findAllNodes(invTree0, n => n.tag === 'textarea')[0].props.onChange({ target: { value: '怎么推进' } });
  const invTree = coachInv.mount(coachInv.api.CoachChatPanel, invProps);
  findAllNodes(invTree, n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await invSettled;
  const invAfter = coachInv.mount(coachInv.api.CoachChatPanel, invProps);
  assert.equal(invalidRevoked, 'MOBILE_SESSION_INVALID', 'MOBILE_SESSION_INVALID 必须回调 onRevoked');
  assert.equal(coachInv.states[0].length, 0, '失权后必须立即清空对话内容');
  assert.equal(findAllNodes(invAfter, n => n.tag === 'button' && /重试|重新生成/.test(collect(n))).length, 0, 'MOBILE_SESSION_INVALID 后不得保留重试按钮');
  assert.equal(findAllNodes(invAfter, n => n.tag === 'form').length, 0);
  coachInv.dispose();

  let seedPosts = 0;
  let seedRevoked = '';
  const coachSeedH = makeStateful(async url => {
    if (String(url).includes('/coach/chat')) seedPosts += 1;
    return Response.json({ token: 'dsh_m_' + 'v'.repeat(43), expiresAt: Date.now() + 600000 });
  });
  const revokedPlan = { error: Object.assign(new Error('销售权限已撤回'), { status: 403, code: 'MOBILE_SALES_REVOKED' }) };
  coachSeedH.mount(coachSeedH.api.CoachChatPanel, {
    customerId: 'WECOM-1', card: { id: 'WECOM-1', name: '客户A' },
    plan: revokedPlan, seedTrigger: { id: 'seed-1', question: '自动提问' },
    onRevoked: c => { seedRevoked = c; },
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(seedPosts, 0, 'plan 返回 403 撤权错误时 seedTrigger 绝不得发起军师 POST');
  assert.equal(seedRevoked, 'MOBILE_SALES_REVOKED');
  coachSeedH.dispose();

  // 3. P1-07: 流式生成发起时 plan 尚未返回，流途中 plan 到达 mediaRevision=42，SSE 完成后消息的 mediaRevision 必须保留 42 而非被覆写为 43
  let releaseStream, markStreamStarted;
  const streamStarted = new Promise(r => { markStreamStarted = r; });
  const streamReady = new Promise(r => { releaseStream = r; });
  const enc = new TextEncoder();
  const coachStreamH = makeStateful(async url => {
    if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'w'.repeat(43), expiresAt: Date.now() + 600000 });
    if (String(url).includes('/coach/suggestions')) return Response.json({ items: [] });
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(enc.encode('event: meta\ndata: {"conversationId":"c1","customerId":"WECOM-1","knowledge":[]}\n\n'));
        controller.enqueue(enc.encode('event: status\ndata: {"stage":"answering"}\n\n'));
        controller.enqueue(enc.encode('event: delta\ndata: {"text":"先了解客户痛点"}\n\n'));
        markStreamStarted();
        await streamReady;
        controller.enqueue(enc.encode('event: answer\ndata: {"messageId":"m1","text":"先了解客户痛点","refs":[],"drafts":[]}\n\n'));
        controller.enqueue(enc.encode('event: done\ndata: {}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  const baseStreamProps = { customerId: 'WECOM-1', card: { id: 'WECOM-1', name: '客户A' }, plan: { data: null } };
  const sTreeInit = coachStreamH.mount(coachStreamH.api.CoachChatPanel, baseStreamProps);
  findAllNodes(sTreeInit, n => n.tag === 'textarea')[0].props.onChange({ target: { value: '怎么聊' } });
  const sTree0 = coachStreamH.mount(coachStreamH.api.CoachChatPanel, baseStreamProps);
  findAllNodes(sTree0, n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await streamStarted;
  // 流进行中 plan 到达，携带 mediaRevision = 42，随后材料再次更新为 43 → 仍须锁存首版 42
  coachStreamH.mount(coachStreamH.api.CoachChatPanel, { ...baseStreamProps, plan: { data: { mediaRevision: 42 } } });
  coachStreamH.mount(coachStreamH.api.CoachChatPanel, { ...baseStreamProps, plan: { data: { mediaRevision: 43 } } });
  releaseStream();
  const findDoneMsg = () => (Array.isArray(coachStreamH.states[0]) ? coachStreamH.states[0] : []).find(m => m?.role === 'assistant' && m.status === 'done');
  for (let i = 0; i < 40 && !findDoneMsg(); i += 1) {
    await new Promise(r => setTimeout(r, 10));
  }
  const finalAnswer = findDoneMsg();
  assert.equal(finalAnswer?.mediaRevision, 42, 'SSE 完成时必须锁存首个到达的 mediaRevision=42，不得被 43 覆写');
  coachStreamH.dispose();

  // 4. P1-06: SalesWorkbench bootstrap 补充读取若角色降为 sales 且缺 capabilities，必须清除旧管理能力位
  let markBootFetched;
  const bootFetched = new Promise(r => { markBootFetched = r; });
  const wbH = makeStateful(async () => {
    markBootFetched();
    return Response.json({ role: 'sales', viewMode: 'sales', leads: [] });
  }, 'https://office.example/sales/team#sales-daily');
  wbH.mount(wbH.api.SalesWorkbench, {
    initialData: {
      bootstrap: true,
      role: 'admin',
      viewMode: 'admin',
      salesAccess: true,
      wecomBindingStatus: 'verified',
      person: { id: 'p1', name: '甲', role: 'admin' },
      capabilities: { viewTeamDaily: true, viewTeamDealDetails: true, backfillAllDaily: true, qualityReview: true },
      leads: [],
    },
  });
  await bootFetched;
  await new Promise(r => setTimeout(r, 20));
  const mergedData = wbH.states[0];
  assert.equal(mergedData.role, 'sales');
  assert.equal(mergedData.capabilities, undefined, 'bootstrap 角色切换且响应缺 capabilities 时必须清空旧管理能力位');
  wbH.dispose();
});
