import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { apply, createBossBoardPluginService } from '../boss-board/index.js';
import { desktopOriginHeader } from '../boss-board/service.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { cohortSummary } from '../sales-inbox/platform/board-summary.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const api = '/api/boss-board/v1';
const board = api + '/board', sales = api + '/departments/sales', summary = api + '/summary';
const asOf = '2026-12-24T13:59:00.000Z', startAt = Date.parse(asOf);
const batch = {
  schemaVersion: 1, status: 'ok', date: '2026-12-23', asOf,
  window: { start: '2026-12-22T14:00:00.000Z', end: '2026-12-23T14:00:00.000Z' },
  total: 8, followed: 3, attemptOnly: 2, noEvidence: 2, timePending: 1, actionable: 3,
  first: 4, unknownFirst: 1, transferred: 2, restricted: 1, closed: 1, outOfPool: 0, unassigned: 1,
};
const legacyFlag = 'DSH_SALES_LEGACY_BOARD_COHORT';
const selectSales = data => data.department === 'sales' ? data : data.departments.find(d => d.department === 'sales');
const spoof = { [desktopOriginHeader]: '1', 'x-desktop-origin-verified': 'true' };

// Exercise the actual plugin HTTP handler, service-token hop and Core behind the loopback office gateway.
async function harness({ coreUrl, coreProxyToken }) {
  const env = { DSH_SALES_CORE_URL: coreUrl, DSH_SALES_CORE_PROXY_TOKEN: coreProxyToken,
    DSH_BOSS_BOARD_DEPARTMENTS_JSON: '[]' };
  const saved = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const routes = new Map();
  let dispose;
  apply({
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path); } },
    inject(_, fn) { fn({ connection: { requestRejection: () => null, fetch: { register() {} } }, effect: run => run() }); },
    effect(fn) { dispose = fn(); },
  });
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    const handler = routes.get(path.startsWith('/boss-board-static/') ? '/boss-board-static' : path);
    if (handler) return handler(req, res);
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    ensure: () => ({ port: server.address().port, authCookie: 'harness=fixture' }),
    async shutdown() {
      dispose();
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise(resolve => server.close(resolve));
    },
  };
}

async function desktop(t) {
  const f = await createSalesFixture(t, { startAt, intakeMaster: feed(), salesBoss: true,
    cohortEnabled: true, standaloneBossBoard: true, createPool: harness });
  await f.poll();
  for (const key of ['mine', 'mine2', 'peer', 'restricted']) {
    f.storage.updateCustomer(f.ids[key], lead => ({ ...lead, enteredAt: '2026-12-23T06:00:00Z',
      wecom: { ...lead.wecom, addWay: 1 } }));
  }
  const read = async (path, headers, role = 'admin') => {
    const result = await f.send(path, f.cookies[role], undefined, { headers });
    assert.equal(result.status, 200, path);
    const data = await result.json();
    const dept = selectSales(data);
    if (!path.startsWith(summary)) assert.equal('operations' in dept, false);
    if (dept.cohort) assert.equal(dept.cohort.asOf, data.asOf);
    return dept;
  };
  return { ...f, read };
}

test('A01 双开关、名单、独立汇总和两个旧桌面入口使用同一批次，读操作不改客户', async t => {
  const f = await desktop(t);
  const original = f.storage.listCustomers();
  const independent = await f.read(summary);
  assert.equal(independent.cohort.total, 4);
  assert.deepEqual(Object.keys(independent.operations).sort(), ['firstContacted', 'saOverdue']);
  for (const flag of [undefined, '0', 'true', ' 1', 1, '1']) {
    f.sourceEnv[legacyFlag] = flag;
    for (const path of [board, sales]) {
      const dept = await f.read(path);
      assert.deepEqual(dept.cohort, flag === '1' ? independent.cohort : undefined);
    }
  }
  assert.deepEqual(await f.read(summary), independent);
  for (const list of ['', f.people.seller, f.people.admin + ',']) {
    f.sourceEnv.DSH_SALES_COHORT_EMPLOYEES = list;
    assert.equal((await f.read(board)).cohort, undefined);
  }
  f.sourceEnv.DSH_SALES_COHORT_EMPLOYEES = f.people.admin;
  assert.deepEqual((await f.read(sales)).cohort, independent.cohort);
  f.sourceEnv.DSH_SALES_COHORT = '0';
  for (const path of [board, sales, summary]) assert.equal((await f.read(path)).cohort, undefined);
  assert.deepEqual(f.storage.listCustomers(), original);
  assert.equal(f.stats.model + f.stats.external, 0);
});

test('A02 原始 Authorization（包括空头和混合凭据）、伪造来源、移动票均不能签发桌面 4A', async t => {
  const f = await desktop(t);
  f.sourceEnv[legacyFlag] = '1';
  const authorization = 'Bearer ' + (await f.issue(f.cookies.admin)).token;
  for (const value of [authorization, 'Basic fixture', '']) {
    assert.equal((await f.read(board, { ...spoof, authorization: value })).cohort, undefined);
  }
  assert.equal((await f.read(sales, { ...spoof, authorization })).cohort, undefined);
  const headers = { ...spoof, cookie: f.cookies.admin };
  const mobile = await fetch(f.coreOrigin + sales, { headers: { ...spoof, authorization } });
  assert.equal(mobile.status, 200);
  assert.equal((await mobile.json()).cohort, undefined);
  const direct = await fetch(f.coreOrigin + sales, { headers });
  assert.equal(direct.status, 200);
  assert.equal((await direct.json()).cohort, undefined);
  const internal = f.coreOrigin + '/internal/boss-board/harness/v1/board';
  assert.equal((await fetch(internal, { headers })).status, 401);
  assert.equal((await fetch(internal, { headers: { ...headers, authorization } })).status, 401);
  // Seed the gateway grace cache, then revoke the real login before its next live Core check.
  assert.equal((await f.read(board)).cohort.total, 4);
  const session = f.accounts.teamSession(f.cookies.admin, 'cli_synthetic', 'synthetic-sales');
  assert.ok(session);
  f.accounts.logout(session);
  f.offline(true);
  const stale = await f.send(board, f.cookies.admin);
  assert.equal(stale.status, 401);
  assert.doesNotMatch(await stale.text(), /"cohort"|"metrics"/);
});

test('A03 其他路径、非今日、参数夹带、非显式老板和无销售资格不扩权', async t => {
  const f = await desktop(t);
  f.sourceEnv[legacyFlag] = '1';
  for (const path of [api, board + '?range=week', sales + '?range=month', board + '?asOf=0',
    sales + '?range=today&range=today']) assert.equal((await f.read(path)).cohort, undefined);
  assert.equal((await f.read(board, undefined, 'boss')).cohort, undefined);
  assert.equal((await f.send(board, f.cookies.seller)).status, 403);
  const health = await f.send(api + '/departments', f.cookies.admin);
  assert.equal(health.status, 200);
  assert.doesNotMatch(await health.text(), /"cohort"|"operations"/);
  for (const path of ['/sales/team-api/boss-board', '/sales/team-api/boss-board-sales']) {
    const result = await fetch(f.coreOrigin + path, { headers: { cookie: f.cookies.admin, ...spoof } });
    assert.equal(result.status, 200);
    assert.doesNotMatch(await result.text(), /"cohort"|"operations"/);
  }
});

function localCore(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'sales-a1-'));
  const env = { DSH_SALES_CONFIG_KEY: 'ae'.repeat(32), DSH_SALES_COHORT: '1', [legacyFlag]: '1' };
  const office = { employeeRoles: {} };
  const tenantKey = 'a1-test', appId = 'cli_a1';
  let accounts, time = startAt, afterRead = () => {}, beforeRecheck;
  const now = () => time;
  const core = createWorkbenchCore({ dataDir, clock: { now }, fetch: () => assert.fail('unexpected network'),
    config: { env, office, company: { tenantKey }, workerHome: dataDir, prepareHost: false, syncDaemon: false,
      createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; } } });
  t.after(async () => { await core.stop(); rmSync(dataDir, { recursive: true, force: true }); });
  const identity = { tenantKey, appId, userId: 'boss', openId: 'ou_a1boss', name: '合成老板' };
  const login = () => accounts.loginCompanyFeishu(identity, { tenantKey }).headers.get('set-cookie').split(';')[0];
  let cookie = login();
  const id = accounts.teamSession(cookie, appId, tenantKey).person.id;
  office.employeeRoles[id] = { boss: 'boss', sales: 'sales' };
  const touches = [];
  const teamSession = accounts.teamSession;
  accounts.teamSession = (...args) => {
    touches.push(args[3]?.touch ?? true);
    if (args[3]?.touch === false && beforeRecheck) {
      const change = beforeRecheck();
      const session = teamSession(...args);
      return typeof change === 'function' ? change(session) : session;
    }
    return teamSession(...args);
  };
  const host = core.bossBoardHost;
  const original = host.readSalesBoard;
  host.readSalesBoard = async (query, actor) => {
    const result = await original(query, actor);
    afterRead(query, actor, result);
    return result;
  };
  const service = createBossBoardPluginService({ getHost: () => host, now });
  const request = path => new Request('https://office.invalid' + path, { headers: { cookie, ...spoof } });
  const run = (path, change, verified = true) => {
    time = startAt;
    touches.length = 0;
    afterRead = change ?? (() => {});
    return service.handleWeb(request(path), { desktopOriginVerified: verified });
  };
  return { env, office, id, run, touches, host, request, accounts,
    atRecheck(fn) { beforeRecheck = fn; },
    relogin() { cookie = login(); }, advance(ms = 60000) { time += ms; },
    logout() { accounts.logout(teamSession(cookie, appId, tenantKey)); } };
}

test('A04 服务默认不采信自声明，冻结投影、唯一 asOf、白名单和缺源降级', async t => {
  const f = localCore(t);
  const resolve = f.host.resolveTeamActor;
  f.host.resolveTeamActor = (request, options) => {
    assert.equal(request.headers.has(desktopOriginHeader), false);
    assert.equal(request.headers.has('x-desktop-origin-verified'), false);
    return resolve(request, options);
  };
  const service = createBossBoardPluginService({ getHost: () => f.host, now: () => startAt });
  for (const options of [{}, { isHarnessManager: true }, { desktopOriginVerified: 'true' }]) {
    const result = await service.handleWeb(f.request(board), options);
    assert.equal(selectSales(await result.json()).cohort, undefined);
  }
  for (const path of [board, sales, summary]) {
    let observed;
    const response = await f.run(path, (query, actor, result) => {
      observed = { query, actor, result: { ...result } };
      result.operations = { firstContacted: 1, saOverdue: 2, secret: 'private' };
      result.asOf = 'spoofed';
      result.secret = 'private';
      result.cohort = { ...batch, secret: 'private', window: { ...batch.window, secret: 'private' } };
    });
    const data = await response.json();
    const { query, actor, result } = observed;
    assert.equal(Object.isFrozen(actor), true);
    assert.equal(actor.transport, 'desktop_cookie');
    assert.equal(actor.includeSalesCohort, true);
    assert.equal(actor.includeSalesOperations, path === summary);
    assert.equal('operations' in result, path === summary);
    assert.deepEqual(result.cohort, { schemaVersion: 1, status: 'unavailable' });
    assert.equal(query.asOf, asOf);
    assert.equal(data.asOf, asOf);
    const dept = selectSales(data);
    assert.deepEqual(dept.cohort, batch);
    assert.equal('operations' in dept, path === summary);
    assert.doesNotMatch(JSON.stringify(dept), /private|spoofed/);
    assert.deepEqual(f.touches, [true, false]);
  }
});

test('A05 三条路径返回前关闭、缩名单、切日仅移除批次，旧开关不影响独立汇总', async t => {
  const f = localCore(t);
  for (const path of [sales, summary, board]) {
    for (const action of ['legacy', 'off', 'list', 'cutoff']) {
      f.env[legacyFlag] = f.env.DSH_SALES_COHORT = '1';
      delete f.env.DSH_SALES_COHORT_EMPLOYEES;
      let hadCohort;
      const response = await f.run(path, (_query, _actor, result) => {
        hadCohort = Boolean(result.cohort);
        if (action === 'legacy') f.env[legacyFlag] = '0';
        if (action === 'off') f.env.DSH_SALES_COHORT = '0';
        if (action === 'list') f.env.DSH_SALES_COHORT_EMPLOYEES = 'P-other';
        if (action === 'cutoff') f.advance();
      });
      assert.equal(hadCohort, true);
      assert.equal(response.status, 200);
      const data = selectSales(await response.json());
      assert.equal(data.status, 'ok');
      assert.equal('cohort' in data, path === summary && action === 'legacy');
      assert.deepEqual(f.touches, [true, false]);
    }
  }
});

test('A06 三条路径在途登出、到期、换人、跨租户、失去看板、移出销售均拒绝整份响应，重登汇总不扩权', async t => {
  for (const path of [sales, summary, board]) {
    const f = localCore(t);
    const roles = f.office.employeeRoles[f.id];
    for (const revoke of [f.logout, () => f.advance(8 * 3600000),
      () => session => ({ ...session, person: { ...session.person, id: 'P-other' } }),
      () => session => ({ ...session, identity: { ...session.identity, tenantKey: 'other' } }),
      () => { delete roles.boss; },
      () => f.accounts.directory.manage(f.id, f.id, 'disable')]) {
      roles.boss = 'boss';
      f.relogin();
      f.atRecheck(revoke);
      const response = await f.run(path);
      f.atRecheck(null);
      assert.ok([401, 403].includes(response.status), path + ' ' + response.status);
      assert.doesNotMatch(await response.text(), /cohort|metrics|departments/);
      assert.deepEqual(f.touches, [true, false]);
    }
    f.relogin();
    const result = await f.run(path);
    assert.equal(result.status, 200);
    const data = await result.json();
    assert.equal(data.boardSummaryOnly, true);
    assert.doesNotMatch(JSON.stringify(data), /"cohort"|"operations"|"focus"|"bySales"/);
  }
});

const h = (tag, props, ...children) => ({ tag, props: props ?? {}, children: children.flat() });
const text = node => node == null || typeof node === 'boolean' ? '' :
  typeof node === 'object' ? node.children.map(text).join('') : String(node);
const viewSource = readFileSync(new URL('../boss-board/client-src/sales-view.js', import.meta.url), 'utf8');
const { cohortCard, validCohort } = runInNewContext(viewSource + '\n;({cohortCard, validCohort})', { h });
const counts = Object.keys(batch).filter(key => typeof batch[key] === 'number' && key !== 'schemaVersion');

test('A10 客户端与 Core 逐项对照 13 个计数、四态守恒、窗口及新鲜度', () => {
  assert.equal(counts.length, 13);
  const bad = [{ schemaVersion: '1' }, { status: 'unknown' }, { timePending: 0 }, { actionable: 5 },
    { unknownFirst: 5 }, { window: null }, { date: '2026-12-22' }, { asOf: '2026-12-24T13:58:59Z' },
    { window: { ...batch.window, start: '2026-12-22T14:00:01Z' } },
    { window: { start: '2026-12-22T13:00:00Z', end: '2026-12-23T13:00:00Z' } }];
  for (const key of counts) {
    for (const value of [undefined, null, -1, NaN, Infinity, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      bad.push({ [key]: value });
    }
    if (key !== 'total') bad.push({ [key]: 9 });
  }
  for (const change of bad) {
    const c = { ...batch, ...change };
    assert.equal(cohortSummary(c, asOf).status, 'unavailable');
    assert.equal(validCohort(c, asOf), false, Object.keys(change).join(','));
    assert.equal(text(cohortCard(c, 'today', asOf)), '上个业务日进线跟踪暂不可用，请稍后刷新。');
  }
  for (const [at, ok] of [['2026-12-23T13:59:59.999Z', false], [batch.window.end, true],
    ['2026-12-24T13:59:59.999Z', true], ['2026-12-24T14:00:00.000Z', false]]) {
    const c = { ...batch, asOf: at };
    assert.equal(validCohort(c, at), ok);
    assert.equal(cohortSummary(c, at).status === 'ok', ok);
  }
});

test('A11 可选字段缺省、影子与生效版本、非法组合和越界与 DTO 一致', () => {
  for (const version of [{}, ...[undefined, null, 'other', 'legacy-v1', 'disposition-v1'].map(actionableRuleVersion =>
    ({ actionableRuleVersion }))]) {
    for (const waived of [{}, ...[0, 8, 9, -1, null, '1', 1.5].map(waived => ({ waived }))]) {
      for (const shadow of [{}, ...[0, 3, 4, -1, null, '1', 1.5].map(shadowActionable => ({ shadowActionable }))]) {
        const c = { ...batch, ...version, ...waived, ...shadow };
        assert.equal(validCohort(c, asOf), cohortSummary(c, asOf).status === 'ok', JSON.stringify(c));
      }
    }
  }
  const card = cohortCard({ ...batch, actionableRuleVersion: 'legacy-v1', waived: 1, shadowActionable: 2 }, 'today', asOf);
  assert.match(text(card), /本次无需上传 1 位.*影子口径可复核 2 位/);
});

test('A12 缺字段及周月隐藏，降级、部分、真零分开，固定文案无 HTML 或下钻', () => {
  assert.equal(cohortCard(undefined, 'today', asOf), null);
  for (const range of ['week', 'month']) assert.equal(cohortCard(batch, range, asOf), null);
  for (const c of [null, false, {}, { status: 'unavailable', reason: '<script>' }]) {
    assert.equal(text(cohortCard(c, 'today', asOf)), '上个业务日进线跟踪暂不可用，请稍后刷新。');
  }
  const card = cohortCard({ ...batch, status: 'partial', reason: '<script>', link: 'private', label: 'private' }, 'today', asOf);
  assert.match(text(card), /上个业务日进线 · 8 位.*数据不全.*22:00.*22:00.*21:59.*有跟进依据3 位.*时间待核1 位.*可复核3 位/);
  assert.doesNotMatch(JSON.stringify(card), /private|script|innerHTML|onClick|href|button/i);
  const zero = { ...batch, ...Object.fromEntries(counts.map(key => [key, 0])) };
  const rendered = text(cohortCard(zero, 'today', asOf));
  assert.match(rendered, /上个业务日进线 · 0 位.*可复核0 位/);
  assert.doesNotMatch(rendered, /NaN|Infinity|%|暂不可用/);
});

function find(node, matches) {
  if (!node?.tag) return;
  if (matches(node)) return node;
  for (const child of node.children) {
    const found = find(child, matches);
    if (found) return found;
  }
}

// Run the built plugin with deterministic hooks, pending fetches and a controllable Beijing cutoff.
function shell(t) {
  const slots = [], effects = [], calls = [], timers = new Map();
  let index, time = startAt, factory;
  const react = {
    Component: class {}, createElement: h, useMemo: fn => fn(),
    useState(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef(value) { return slots[index++] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = index++;
      if (slots[i] && deps.every((value, n) => slots[i].deps[n] === value)) return;
      effects.push(() => { slots[i]?.dispose?.(); slots[i] = { deps, dispose: fn() }; });
    },
  };
  const document = new EventTarget(), window = new EventTarget();
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  runInNewContext(readFileSync(new URL('../boss-board/client.js', import.meta.url), 'utf8'), {
    document, window, AbortController, AbortSignal, Intl, URL,
    Date: class extends Date { static now() { return time; } },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    fetch(path, options) {
      const { promise, resolve } = Promise.withResolvers();
      calls.push({ path, signal: options.signal, answer: (body, status = 200) => resolve(Response.json(body, { status })) });
      return promise;
    },
  });
  const { BossBoardApp } = factory(() => react, { standalone: true });
  function draw() {
    index = 0;
    const tree = BossBoardApp({});
    effects.splice(0).forEach(run => run());
    return tree;
  }
  t.after(() => slots.forEach(s => s?.dispose?.()));
  draw();
  return { draw, calls, document, timers, advance() { time += 60000; },
    salesView: () => find(draw(), n => n.tag?.name === 'SalesExecutiveView'),
    health: () => find(draw(), n => n.props.title === '查看各部门数据接入状态'),
    refresh() { find(draw(), n => n.props.title === '刷新数据').props.onClick(); draw(); } };
}

function snapshot(summaryOnly = false, range = 'today') {
  return { asOf, range, boardSummaryOnly: summaryOnly, period: { from: '2026-12-24', to: '2026-12-24' },
    departments: [{ department: 'sales', label: '销售', status: 'ok', boardSummaryOnly: summaryOnly,
      ...(!summaryOnly && range === 'today' && { cohort: batch }) }] };
}

test('A13 只读汇总不读健康，不复用换人前的状态、旧请求或弹窗回调，失败即清空', async t => {
  const app = shell(t);
  assert.equal(app.health(), undefined);
  const restricted = snapshot(true);
  restricted.departments[0].cohort = batch;
  app.calls[0].answer(restricted);
  await setImmediate();
  assert.equal(app.calls.length, 1);
  assert.equal(app.health(), undefined);
  assert.equal(app.salesView().props.dept.boardSummaryOnly, true);
  assert.equal(app.salesView().props.dept.cohort, undefined);
  app.refresh();
  app.calls[1].answer(snapshot());
  await setImmediate();
  assert.equal(app.calls[2].path, api + '/departments');
  app.calls[2].answer({ departments: [] });
  await setImmediate();
  const stale = app.health();
  const probe = app.calls[3];
  assert.equal(probe.path, api + '/brain/meta');
  stale.props.onClick();
  const late = app.calls[4];
  assert.equal(late.path, api + '/departments');
  app.refresh();
  assert.equal(probe.signal.aborted, true);
  assert.equal(late.signal.aborted, true);
  assert.equal(app.salesView(), undefined);
  app.calls[5].answer(snapshot(true));
  probe.answer({ enabled:true });
  late.answer({}, 403);
  await setImmediate();
  stale.props.onClick();
  assert.equal(app.calls.length, 6);
  assert.equal(find(app.draw(), n => n.props.role === 'tab' && text(n).includes('AI 公司大脑')), undefined);
  assert.equal(app.health(), undefined);
  assert.equal(app.salesView().props.dept.boardSummaryOnly, true);
  for (const code of [500, 403, 401]) {
    app.refresh();
    app.calls.at(-1).answer({}, code);
    await setImmediate();
    assert.equal(app.salesView(), undefined);
    assert.equal(app.health(), undefined);
    assert.match(text(app.draw()), /暂时无法读取|权限|登录/);
    if (code === 403) {
      find(app.draw(), n => n.tag === 'button' && text(n).includes('重新检测权限')).props.onClick();
      app.draw();
      app.calls.at(-1).answer(snapshot(true));
      await setImmediate();
    }
  }
});

test('A14 迟到回包不能覆盖新账号，传递 range/asOf，跨 22 点清卡提示刷新，切周清除旧态', async t => {
  const app = shell(t);
  app.document.hidden = true;
  app.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(app.calls[0].signal.aborted, true);
  app.document.hidden = false;
  app.document.dispatchEvent(new Event('visibilitychange'));
  app.draw();
  app.calls[1].answer(snapshot());
  await setImmediate();
  app.calls[2].answer({ departments: [] });
  app.calls[0].answer(snapshot(true));
  await setImmediate();
  const props = app.salesView().props;
  assert.equal(props.range, 'today');
  assert.equal(props.asOf, asOf);
  assert.deepEqual(props.dept.cohort, batch);
  assert.deepEqual([...app.timers.values()], [60000]);
  app.advance();
  for (const expire of app.timers.keys()) expire();
  assert.equal(app.salesView().props.dept.cohort, undefined);
  assert.match(text(app.draw()), /22 点.*刷新/);
  app.refresh();
  app.calls.at(-1).answer(snapshot());
  await setImmediate();
  app.calls.at(-1).answer({ departments: [] });
  await setImmediate();
  assert.equal(app.salesView().props.dept.cohort, undefined);
  find(app.draw(), n => n.tag === 'button' && text(n) === '本周').props.onClick();
  const tree = app.draw();
  assert.doesNotMatch(text(tree), /22 点/);
  assert.equal(app.salesView(), undefined);
  assert.equal(app.calls.at(-1).path, board + '?range=week');
});
