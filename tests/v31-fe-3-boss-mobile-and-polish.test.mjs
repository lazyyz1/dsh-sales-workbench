import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';
import { buildClient } from '../scripts/build-client.mjs';
import { createApi } from '../mobile-client/src/api.js';
import { bossPage } from '../mobile-client/src/pages/boss.js';

const settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

// 只实现页面用到的节点能力。
function fakeDom(t) {
  class Node extends EventTarget {
    constructor(tag) {
      super();
      Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, style: {}, text: '', className: '' });
      const names = () => this.className.split(' ').filter(Boolean);
      this.classList = { add: name => { this.className = [...new Set([...names(), name])].join(' '); }, contains: name => names().includes(name) };
    }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
    replaceChildren(...nodes) { this.text = ''; this.children = []; this.append(...nodes); }
    after() {}
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
    set textContent(text) { this.text = String(text); this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.dispatchEvent(new Event('close')); } }
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
    all() { return [this, ...this.children.flatMap(node => node.all())]; }
    querySelector(tag) { return this.all().find(node => node.tag === tag); }
    byClass(name) { return this.all().filter(node => node.classList.contains(name)); }
    button(label) { return this.all().find(node => node.tag === 'button' && node.textContent === label); }
  }
  const body = new Node('body');
  const globals = { document: { body, createElement: tag => new Node(tag) }, location: { search: '', pathname: '/sales/m/boss' } };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  return { body, Node };
}

const board = {
  status: 'ok', watermark: '2026-12-22T02:00:00Z', metrics: [],
  alerts: [
    { id: 'radar:customer:cold:C1:w', label: '张校长三天没回', severity: 'danger', personId: 'p1', drilldown: { target: 'sales.customer', ref: 'C1' } },
    { id: 'radar:late:p1', label: '甲有 2 位逾期', severity: 'warning', personId: 'p1', drilldown: { target: 'sales.team' } },
    { label: '没有编号的质检提醒', severity: 'warning' },
  ],
  members: [
    { personId: 'p1', name: '销售甲', businessActivity: { followed: 2, phoneCalls: 1, newCustomers: 1 }, daily: '已上传' },
    { personId: 'p1', name: '销售甲', businessActivity: { followed: 2, phoneCalls: 1, newCustomers: 1 }, daily: '已上传' },
    { personId: 'p2', name: '销售乙' },
  ],
  bySales: [{ personId: 'p1', personName: '销售甲', customers: 30, accounts: [{ displayName: '甲-主号' }, { displayName: '甲-副号' }] }],
  focus: [{ id: 'C1', name: '张校长', personId: 'p1', grade: 'S' }, { id: 'C2', name: '李校长', personId: 'p2', grade: 'A' }],
};

async function openPage(t, respond, more = {}) {
  const dom = fakeDom(t);
  const page = new AbortController();
  t.after(() => page.abort());
  const calls = [], visits = [];
  let view;
  bossPage({
    bossRequest: async () => structuredClone(board),
    request: async (path, options = {}) => {
      if (path === '/wecom-accounts') return { accounts: [] };
      calls.push({ path, method: options.method || 'GET', json: options.json });
      return respond(path, options, calls);
    },
    person: { name: '林总' }, signal: page.signal, show: node => { view = node; }, navigate: path => visits.push(path),
    logout: new dom.Node('button'), canMarkRadar: true, ...more,
  });
  await settle();
  const heading = () => view.all().find(node => node.tag === 'h2' && node.textContent.startsWith('待关注')).textContent;
  const row = label => view.byClass('boss-alert').find(node => node.textContent.includes(label));
  return { ...dom, page, calls, visits, heading, row, get view() { return view; } };
}

test('雷达：标记和取消标记按契约提交，防连点，成功后更新状态和待处理数', async t => {
  let release;
  const id = 'radar:late:p1';
  const f = await openPage(t, async (path, { json }) => {
    await new Promise(resolve => { release = resolve; });
    return { ok: true, count: 1, handled: json.action === 'mark' ? { [id]: { at: '2026-12-22T02:00:00Z' } } : {} };
  });
  assert.equal(f.heading(), '待关注 3');
  assert.equal(f.row('没有编号').byClass('boss-alert-mark').length, 0, '没有编号的提醒不能处理');
  const view = f.view;
  const first = f.row('逾期').button('标已处理');
  first.click(); first.click();
  assert.equal(f.row('逾期').button('提交中…').disabled, true);
  assert.equal(f.row('张校长').button('标已处理').disabled, false, '不影响其他提醒');
  assert.equal(f.calls.length, 1);
  release(); await settle();
  assert.deepEqual(f.calls[0], { path: '/boss/radar', method: 'POST', json: { action: 'mark', id } });
  assert.equal(f.heading(), '待关注 2');
  assert.equal(f.row('逾期').classList.contains('handled'), true);
  assert.equal(f.view, view, '只更新提醒卡，不重画整页');
  f.row('逾期').button('取消标记').click();
  release(); await settle();
  assert.deepEqual(f.calls[1].json, { action: 'unmark', id });
  assert.equal(f.heading(), '待关注 3');
  assert.ok(f.row('逾期').button('标已处理'));
});

test('雷达：失败或回执不完整时保持原状态并提示，可以重试', async t => {
  const replies = [
    () => { throw Object.assign(new Error('当前账号无权处理此记录。'), { status: 403, code: 'FORBIDDEN_SCOPE' }); },
    () => { throw Object.assign(new Error('请求超时'), { code: 'REQUEST_TIMEOUT' }); },
    () => ({ ok: true, handled: {} }),
  ];
  const f = await openPage(t, () => replies.shift()());
  for (const text of [/无权处理/, /处理结果未确认/, /没有取得处理回执/]) {
    f.row('逾期').button('标已处理').click();
    await settle();
    assert.match(f.row('逾期').textContent, text);
    assert.equal(f.heading(), '待关注 3');
  }
  assert.equal(f.row('逾期').byClass('form-error')[0].attributes.role, 'alert');
});

test('雷达：真实请求器命中契约地址，请求体是 JSON；非老板会话没有处理按钮', async t => {
  const token = 'dsh_m_' + 'a'.repeat(43);
  const sent = [];
  const request = createApi({ session: { read: () => ({ token }), clear() {} }, onInvalidSession() {},
    fetchImpl: async (path, init) => {
      sent.push({ path, method: init.method, body: init.body, auth: init.headers.get('authorization') });
      return Response.json(path.endsWith('/wecom-accounts') ? { accounts: [] } : { ok: true, count: 0, handled: {} });
    } });
  const f = await openPage(t, null, { request });
  f.row('逾期').button('标已处理').click();
  await settle();
  assert.deepEqual(sent.find(row => row.method === 'POST'), { path: '/sales/m-api/boss/radar', method: 'POST',
    body: JSON.stringify({ action: 'mark', id: 'radar:late:p1' }), auth: 'Bearer ' + token });

  const weekCalls = [];
  const weekDom = fakeDom(t);
  globalThis.location.search = '?range=week';
  const weekPage = new AbortController();
  t.after(() => weekPage.abort());
  let weekView;
  bossPage({
    bossRequest: async () => structuredClone(board),
    request: async (path, options = {}) => {
      if (path === '/wecom-accounts') return { accounts: [] };
      weekCalls.push({ path, method: options.method || 'GET', json: options.json });
      return { ok: true, count: 1, handled: { 'radar:late:p1': { at: '2026-12-22T02:00:00Z' } } };
    },
    person: { name: '林总' }, signal: weekPage.signal, show: node => { weekView = node; }, navigate() {},
    logout: new weekDom.Node('button'), canMarkRadar: true,
  });
  await settle();
  weekView.byClass('boss-alert').find(node => node.textContent.includes('逾期')).button('标已处理').click();
  await settle();
  assert.deepEqual(weekCalls[0], { path: '/boss/radar?range=week', method: 'POST', json: { action: 'mark', id: 'radar:late:p1' } });

  const other = await openPage(t, () => assert.fail('不应请求'), { canMarkRadar: false });
  assert.equal(other.view.byClass('boss-alert-mark').length, 0);
  const main = readFileSync(new URL('../mobile-client/src/main.js', import.meta.url), 'utf8');
  const branch = main.slice(main.indexOf("if (active.sessionKind === 'boss_feishu') {"), main.indexOf("if (route === 'boss') {"));
  assert.match(branch, /canMarkRadar: true/);
  assert.equal(main.split('canMarkRadar').length, 2, '只有老板飞书会话开启处理按钮');
});

const buttonLabels = node => node.all().filter(item => item.tag === 'button').map(item => item.attributes['aria-label'] || item.textContent);

test('团队成员去重，成员抽屉只读并保留客户列表入口', async t => {
  const f = await openPage(t, () => assert.fail('成员抽屉不应请求'));
  const members = f.view.byClass('boss-member');
  assert.equal(members.length, 2);
  assert.match(f.view.textContent, /团队 2 人/);
  members[0].byClass('boss-member-open')[0].click();
  const sheet = f.body.querySelector('dialog');
  assert.equal(sheet.open, true);
  assert.match(sheet.textContent, /老板只读视角/);
  assert.match(sheet.textContent, /甲-主号、甲-副号/);
  assert.match(sheet.textContent, /张校长/);
  assert.doesNotMatch(sheet.textContent, /李校长/);
  assert.deepEqual(buttonLabels(sheet), ['关闭销售甲', 'S 级张校长']);
  assert.equal(sheet.all().find(node => node.textContent === '前往客户列表' && node.tag === 'a').href, '/sales/m/?from=boss&scope=all&ownerId=p1');
  f.page.abort();
  assert.equal(f.body.children.length, 0, '离开页面时关闭抽屉');

  members[0].byClass('boss-member-drill')[0].click();
  assert.deepEqual(f.visits, ['/sales/m/?from=boss&scope=all&ownerId=p1']);
});

test('客户抽屉只发 GET，显示只读摘要，失败可重试，关闭后丢弃迟到结果', async t => {
  let mode = 'fail', release;
  const detail = { portraitSummary: '广州 · 数学', customer: { id: 'C1', name: '张校长', ownerId: 'p1', ownerName: '销售甲', stage: 'proposal',
    grade: { grade: 'S' }, wecomAccountName: '甲-主号', nextStep: '确认方案', canEdit: true, events: [{ at: '2026-12-21T02:00:00Z', text: '发了方案' }] } };
  const f = await openPage(t, async () => {
    if (mode === 'fail') throw new Error('网络连接失败');
    if (mode === 'slow') await new Promise(resolve => { release = resolve; });
    return detail;
  });
  f.row('张校长').byClass('boss-alert-open')[0].click();
  await settle();
  const sheet = f.body.querySelector('dialog');
  assert.match(sheet.textContent, /老板只读视角.*网络连接失败/);
  mode = 'ok';
  sheet.button('重试').click();
  await settle();
  assert.match(sheet.textContent, /S 级.*方案沟通.*销售甲.*甲-主号.*确认方案.*广州 · 数学.*发了方案/);
  assert.deepEqual(buttonLabels(sheet), ['关闭客户摘要'], '没有任何写按钮');
  const links = sheet.all().filter(node => node.tag === 'a').map(node => [node.textContent, node.href]);
  assert.deepEqual(links, [['查看客户档案', '/sales/m/c/C1?from=boss'], ['前往客户列表', '/sales/m/?from=boss&scope=all&ownerId=p1']]);
  sheet.close();

  mode = 'slow';
  f.row('张校长').byClass('boss-alert-open')[0].click();
  const late = f.body.querySelector('dialog');
  late.close();
  release(); await settle();
  assert.doesNotMatch(late.textContent, /确认方案/);
  assert.equal(f.body.children.length, 0);
  assert.ok(f.calls.length === 3 && f.calls.every(call => call.method === 'GET' && call.path === '/customers/C1'));
});

// 用最小的 React 替身跑真实组件，状态跨重绘保留。
function hooks() {
  const states = [], refs = [], effects = [];
  let cursor, queue;
  const react = {
    Fragment: 'fragment',
    useState(init) {
      const i = cursor.state++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useRef(init) { const i = cursor.ref++; return refs[i] ??= { current: init }; },
    useMemo: fn => fn(),
    useEffect(fn, deps) {
      const i = cursor.effect++, old = effects[i];
      if (!old || !deps || deps.some((dep, k) => !Object.is(dep, old.deps?.[k]))) queue.push({ i, fn, deps });
    },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const draw = (component, props) => {
    cursor = { state: 0, ref: 0, effect: 0 }; queue = [];
    const tree = component(props);
    for (const { i, fn, deps } of queue) { effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; }
    return tree;
  };
  return { react, draw, dispose() { for (const effect of effects) effect?.cleanup?.(); } };
}
const textOf = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node)
  : Array.isArray(node) ? node.map(textOf).join('') : (node.children || []).map(textOf).join('');
const findAll = (node, match, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (match(node)) out.push(node);
  for (const child of node.children || []) findAll(child, match, out);
  return out;
};
const buttonOf = (tree, label) => findAll(tree, node => node.tag === 'button' && textOf(node) === label)[0];

test('电脑看板批量处理先弹页内确认：取消不提交，确认只提交这一批', async t => {
  const h = hooks();
  t.after(h.dispose);
  const posts = [];
  const source = readFileSync(new URL('../boss-board/client-src/sales-view.js', import.meta.url), 'utf8');
  const factory = runInNewContext('(({ useState, useRef, useMemo, useEffect, Fragment, createElement: h }, standaloneMode, Icon, formatTime) => {\n' +
    source + '\nreturn { SalesExecutiveView, BoardConfirm };\n})', {
    AbortController, AbortSignal, Intl, URL, window: {},
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      return Response.json({ ok: true, handled: Object.fromEntries(body.items.map(item => [item.id, { at: '2026-12-22T00:00:00Z' }])) });
    },
  });
  const { SalesExecutiveView, BoardConfirm } = factory(h.react, true, () => null, String);
  const dept = { alerts: board.alerts.filter(row => row.id).map(row => ({ ...row, category: 'people' })), members: [], focus: [], metrics: [] };
  const draw = () => h.draw(SalesExecutiveView, { dept, onNavigate() {} });
  const dialog = () => findAll(draw(), node => node.tag === BoardConfirm)[0];
  draw();
  buttonOf(draw(), '标记本组已处理').props.onClick();
  assert.match(dialog().props.text, /2 条提醒/);
  buttonOf(BoardConfirm(dialog().props), '取消').props.onClick();
  assert.equal(dialog(), undefined);
  assert.equal(posts.length, 0);
  buttonOf(draw(), '标记本组已处理').props.onClick();
  BoardConfirm(dialog().props).props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  assert.equal(dialog(), undefined);
  buttonOf(draw(), '标记本组已处理').props.onClick();
  buttonOf(BoardConfirm(dialog().props), '确认').props.onClick();
  await settle();
  assert.equal(dialog(), undefined);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.action, 'mark-many');
  assert.deepEqual(posts[0].body.items.map(item => item.id), dept.alerts.map(row => row.id));
  assert.match(textOf(draw()), /已处理 2 条提醒/);
});

test('独立军师：档案带过来的客户不依赖前 50 列表即可显示标签，选择器读取失败和无客户时不叠加空提示', async t => {
  const runHost = async (selectedId, respond) => {
    const h = hooks();
    t.after(h.dispose);
    let factory;
    runInNewContext(buildClient().replace('    if (teamMode) return { SalesPanel };', '    if (teamMode) return { SalesPanel, CoachModuleHost, CoachCustomerSession, CoachCustomerPicker };'), {
      URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, clearTimeout,
      setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
      fetch: async url => String(url).includes('pc-mobile-session')
        ? Response.json({ token: 'dsh_m_' + 'a'.repeat(43), expiresAt: Date.now() + 600000 }) : respond(String(url)),
      window: { location: new URL('https://office.example/sales/team'), addEventListener() {}, removeEventListener() {},
        [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } },
    });
    const { CoachModuleHost, CoachCustomerSession, CoachCustomerPicker } = factory(() => h.react, { team: true });
    return {
      CoachCustomerSession,
      host: async () => {
        const draw = () => h.draw(CoachModuleHost, { selectedId });
        draw(); draw();
        await settle(25);
        return draw();
      },
      picker: async () => {
        const draw = () => h.draw(CoachCustomerPicker, { open: true, currentId: selectedId });
        draw();
        await settle(25);
        return draw();
      },
    };
  };
  const envC9 = await runHost('C9', url => Response.json(url.includes('/customers/C9')
    ? { version: 1, canEdit: true, readOnly: false, access: { actions: { coach: true } }, customer: { id: 'C9', name: '王校长', canEdit: true } }
    : { items: [] }));
  const picked = await envC9.host();
  const session = findAll(picked, node => node.tag === envC9.CoachCustomerSession)[0];
  assert.equal(session?.props?.card?.name, '王校长', '从档案带过来的客户直接通过详情显示，不受列表长度限制');

  const emptyPicker = await (await runHost('', () => Response.json({ items: [] }))).picker();
  assert.match(textOf(emptyPicker), /还没有已生成档案的客户/);

  const errorPicker = await (await runHost('', () => Response.json({ error: '读取失败' }, { status: 500 }))).picker();
  assert.match(textOf(errorPicker), /读取失败/);
  assert.doesNotMatch(textOf(errorPicker), /名下还没有客户|没有找到匹配/);
});

test('三端前端源码和看板产物没有浏览器自带弹窗', () => {
  let checked = 0;
  for (const dir of ['../sales-inbox/client-src/', '../mobile-client/src/', '../boss-board/client-src/', '../boss-board/web-src/']) {
    const root = new URL(dir, import.meta.url);
    for (const name of readdirSync(root, { recursive: true })) {
      if (!name.endsWith('.js')) continue;
      const code = readFileSync(new URL(name.replaceAll('\\', '/'), root), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /\b(?:window|globalThis|self)\.(?:confirm|alert|prompt)\b|(?<![.\w])(?:confirm|alert|prompt)\(/, dir + name);
      checked += 1;
    }
  }
  assert.ok(checked > 40, '应扫描到三端全部源码');
  assert.doesNotMatch(buildBossBoardClient(), /window\.(?:confirm|alert|prompt)\b/);
});
