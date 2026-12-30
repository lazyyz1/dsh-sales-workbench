import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { desktopOriginHeader } from '../boss-board/service.mjs';
import { createHarnessPool, createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { readFullBossRollout } from '../deploy/linux/standalone-full-boss.mjs';
import { salesRoute } from '../sales-inbox/web-sales/standalone.js';
import { buildBossBoardClient, buildBossWebEntry } from '../scripts/build-boss-board-client.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const api = '/api/boss-board/v1';
const boardPath = api + '/board';
const salesBoardPath = api + '/departments/sales';
const departmentsPath = api + '/departments';
const summaryPath = api + '/summary';
const radarPath = '/sales/team-api/boss-radar';
const tenantId = 'synthetic-sales';
const asOf = '2026-12-24T13:59:00.000Z';
const startAt = Date.parse(asOf);
const spoof = { [desktopOriginHeader]: '1', 'x-desktop-origin-verified': 'true' };

const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const stop = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

async function setupDirect(t, options = {}) {
  const calls = [];
  let fullRollout = options.fullBossRollout;
  const f = await createSalesFixture(t, {
    startAt,
    intakeMaster: feed(),
    salesBoss: true,
    cohortEnabled: true,
    standaloneSales: true,
    standaloneBossBoard: options.standaloneBossBoard ?? false,
    standaloneRollout: options.standaloneRollout,
    fullBossDirect: options.fullBossDirect ?? true,
    fullBossRollout: fullRollout === undefined ? undefined : () => fullRollout,
    async createPool() {
      const legacy = http.createServer((_req, res) => res.end('legacy-harness'));
      const port = await listen(legacy);
      return {
        ensure(identity) {
          calls.push(identity.personId);
          return { port, authCookie: 'harness=local' };
        },
        stats: () => ({ active: calls.length }),
        shutdown: () => stop(legacy),
      };
    },
  });
  await f.poll();
  for (const key of ['mine', 'mine2', 'peer', 'restricted']) {
    f.storage.updateCustomer(f.ids[key], lead => ({
      ...lead,
      enteredAt: '2026-12-23T06:00:00Z',
      wecom: { ...lead.wecom, addWay: 1 },
    }));
  }
  return {
    ...f,
    calls,
    setFullRollout: value => { fullRollout = value; },
  };
}

test('P0 完整版直连 Core 零 Harness 冷启动，覆盖 HTML 并行预加载、指纹强缓存、4A 桌面来源、Server-Timing 与工作区 Cookie', async t => {
  const f = await setupDirect(t);
  f.sourceEnv.DSH_SALES_LEGACY_BOARD_COHORT = '1';

  // 1. HTML page served directly from Core with parallel hashed scripts + preload + workspace cookie + Server-Timing
  const htmlRes = await f.send('/boss-board', f.cookies.admin);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('cache-control') || '', /private,\s*no-store/i);
  assert.match(htmlRes.headers.get('server-timing') || '', /auth;dur=[\d.]+,\s*core;dur=[\d.]+/);
  const setCookies = htmlRes.headers.getSetCookie();
  assert.ok(setCookies.some(c => /^office_workspace=boss;/.test(c) && /HttpOnly/.test(c) && /Secure/.test(c)));
  const html = await htmlRes.text();
  const preloadMatch = html.match(/<link rel="preload" href="(\/boss-board-static\/boss-board-[0-9a-f]{16}\.js)" as="script">/);
  const entryMatch = html.match(/<script defer src="(\/boss-board-static\/web-entry-[0-9a-f]{16}\.js)"><\/script>/);
  const clientMatch = html.match(/<script defer src="(\/boss-board-static\/boss-board-[0-9a-f]{16}\.js)" data-boss-board-client="1"><\/script>/);
  assert.ok(preloadMatch, 'HTML should preload hashed boss-board client');
  assert.ok(entryMatch, 'HTML should defer hashed web-entry');
  assert.ok(clientMatch, 'HTML should defer hashed boss-board client');
  assert.equal(preloadMatch[1], clientMatch[1]);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, 'CSP forbids inline scripts');

  // 2. Hashed static assets serve immutable cache + 304; mismatched hash returns 404; legacy paths keep no-cache
  for (const path of [entryMatch[1], clientMatch[1]]) {
    const assetRes = await f.send(path, f.cookies.admin);
    assert.equal(assetRes.status, 200, path);
    assert.equal(assetRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    const etag = assetRes.headers.get('etag');
    assert.ok(etag);
    const cached = await f.send(path, f.cookies.admin, undefined, { headers: { 'if-none-match': etag } });
    assert.equal(cached.status, 304);
  }
  assert.equal((await f.send('/boss-board-static/boss-board-0000000000000000.js', f.cookies.admin)).status, 404);
  const legacyAsset = await f.send('/boss-board-static/web-entry.js', f.cookies.admin);
  assert.equal(legacyAsset.status, 200);
  assert.equal(legacyAsset.headers.get('cache-control'), 'private, no-cache');
  assert.equal((await f.send(entryMatch[1], '')).status, 401);
  assert.equal((await f.send(entryMatch[1], f.cookies.seller)).status, 403);

  // 3. Full board, sales-only, and departments APIs + exact 4A desktop origin parity
  const boardRes = await f.send(boardPath + '?range=today', f.cookies.admin);
  assert.equal(boardRes.status, 200);
  assert.match(boardRes.headers.get('server-timing') || '', /auth;dur=[\d.]+,\s*core;dur=[\d.]+/);
  const boardData = await boardRes.json();
  const salesDept = boardData.departments.find(d => d.department === 'sales');
  assert.equal(salesDept.status, 'ok');
  assert.equal(salesDept.cohort?.total, 4);
  assert.equal('operations' in salesDept, false);

  const salesRes = await f.send(salesBoardPath + '?range=today', f.cookies.admin);
  assert.equal(salesRes.status, 200);
  assert.deepEqual((await salesRes.json()).cohort, salesDept.cohort);

  const deptRes = await f.send(departmentsPath, f.cookies.admin);
  assert.equal(deptRes.status, 200);
  assert.ok(Array.isArray((await deptRes.json()).departments));

  // 4. Spoofed desktop-origin header or any Authorization header must NOT grant 4A cohort
  const bearer = 'Bearer ' + (await f.issue(f.cookies.admin)).token;
  for (const authValue of [bearer, 'Basic fake', '']) {
    const res = await f.send(boardPath, f.cookies.admin, undefined, {
      headers: { ...spoof, authorization: authValue },
    });
    assert.equal(res.status, 200);
    const s = (await res.json()).departments.find(d => d.department === 'sales');
    assert.equal(s.cohort, undefined);
  }

  // 5. Internal Core /internal/boss-board/office* rejects unauthenticated and browser-origin calls
  for (const internalPath of ['/internal/boss-board/office', '/internal/boss-board/office/v1/board', '/internal/boss-board/office-static/web-entry.js']) {
    assert.equal((await fetch(f.coreOrigin + internalPath, { headers: { cookie: f.cookies.admin } })).status, 401);
    assert.equal((await fetch(f.coreOrigin + internalPath, {
      headers: { cookie: f.cookies.admin, origin: 'https://evil.invalid' },
    })).status, 403);
  }

  assert.equal(f.calls.length, 0, 'Full boss direct route must never spawn personal Harness');
});

test('P0 老板雷达写接口在独立销售开启时仍可直连 Core 办理，拒绝跨站与非老板请求', async t => {
  let salesRollout = { tenantId, sales: [], boss: [] };
  const f = await setupDirect(t, {
    standaloneRollout: () => salesRollout,
  });
  salesRollout = { tenantId, sales: [f.people.admin, f.people.seller], boss: [] };

  // Unauthenticated and non-boss rejected
  assert.equal((await f.send(radarPath, '', { action: 'mark', id: 'radar:test:1', label: '测试' })).status, 401);
  assert.equal((await f.send(radarPath, f.cookies.seller, { action: 'mark', id: 'radar:test:1', label: '测试' })).status, 403);

  // Cross-site / wrong origin / bad content-type rejected
  const crossSite = await fetch(f.root + radarPath, {
    method: 'POST',
    headers: { cookie: f.cookies.admin, origin: 'https://evil.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'mark', id: 'radar:test:1', label: '测试' }),
  });
  assert.equal(crossSite.status, 403);
  const badType = await fetch(f.root + radarPath, {
    method: 'POST',
    headers: { cookie: f.cookies.admin, origin: 'https://office.invalid', 'content-type': 'text/plain' },
    body: '{}',
  });
  assert.equal(badType.status, 415);

  // Explicit boss with sales qualification marks and unmarks cleanly via direct Core
  const markRes = await f.send(radarPath, f.cookies.admin, { action: 'mark', id: 'radar:test:1', label: '重点提醒' });
  assert.equal(markRes.status, 200);
  const marked = await markRes.json();
  assert.equal(marked.ok, true);
  assert.ok(marked.handled['radar:test:1']?.at);

  const getRes = await f.send(radarPath, f.cookies.admin);
  assert.equal(getRes.status, 200);
  assert.ok((await getRes.json()).handled['radar:test:1']?.at);

  const unmarkRes = await f.send(radarPath, f.cookies.admin, { action: 'unmark', id: 'radar:test:1' });
  assert.equal(unmarkRes.status, 200);
  assert.equal(Object.hasOwn((await unmarkRes.json()).handled, 'radar:test:1'), false);

  assert.equal(f.calls.length, 0);
});

test('P0 禁止 10 分钟宽限缓存，离线 fail-closed 503，登出与撤权立即生效，HR/汇总/灰度互不干扰', async t => {
  let summaryRollout = { tenantId, sales: [], boss: [] };
  const f = await setupDirect(t, {
    standaloneBossBoard: true,
    standaloneRollout: () => summaryRollout,
    fullBossRollout: { tenantId, boss: [] },
  });
  summaryRollout = { tenantId, sales: [f.people.admin, f.people.seller], boss: [f.people.boss] };
  f.setFullRollout({ tenantId, boss: [f.people.admin] });

  // Prime legacy grace cache via /office-healthz, then simulate Core offline
  await f.send('/office-healthz', f.cookies.admin);
  f.offline(true);
  for (const path of ['/boss-board', boardPath, '/boss-board-static/web-entry.js', radarPath]) {
    assert.equal((await f.send(path, f.cookies.admin)).status, 503, path);
  }
  f.offline(false);

  // Summary-pilot boss still receives summary page; full-boss-direct admin receives full board
  const sumHtml = await (await f.send('/boss-board', f.cookies.boss)).text();
  assert.match(sumHtml, /summary\.js/);
  assert.equal(JSON.parse(await (await f.send(summaryPath, f.cookies.boss)).text()).boardSummaryOnly, true);
  const fullHtml = await (await f.send('/boss-board', f.cookies.admin)).text();
  assert.match(fullHtml, /web-entry-[0-9a-f]{16}\.js/);
  assert.equal(f.calls.length, 0);

  // Rollout removal falls back cleanly to legacy Harness; broken rollout fails closed 503
  f.setFullRollout({ tenantId, boss: [] });
  assert.equal(await (await f.send('/boss-board', f.cookies.admin)).text(), 'legacy-harness');
  assert.deepEqual(f.calls, [f.people.admin]);
  f.setFullRollout({ tenantId, badKey: true });
  assert.equal((await f.send('/boss-board', f.cookies.admin)).status, 503);
  f.setFullRollout({ tenantId, boss: [f.people.admin] });

  // Unauthenticated /boss-board redirects to /office-login; API returns 401
  const anon = await f.send('/boss-board', '');
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.get('location'), '/office-login?next=%2Fboss-board');
  assert.equal((await f.send(boardPath, '')).status, 401);

  // Logout invalidates immediately
  await f.send('/office-api/logout', f.cookies.admin, {});
  assert.equal((await f.send('/boss-board', f.cookies.admin)).status, 302);
  assert.equal((await f.send(boardPath, f.cookies.admin)).status, 401);
});

test('P0 HR 限定看板保持走原路径，灰度名单环境变量不会泄漏给 Harness 子进程，支持原子文件读取', async t => {
  // 1. HR-role boss user falls through to legacy Harness
  const calls = [];
  const legacy = http.createServer((_req, res) => res.end('hr-legacy'));
  const legacyPort = await listen(legacy);
  const gw = createOfficeGateway({
    coreUrl: 'http://127.0.0.1:3093',
    coreProxyToken: 'a'.repeat(48),
    fullBossDirect: true,
    fetchImpl: async () => Response.json({
      personId: 'P-hr-boss',
      tenantId,
      pluginRoles: { boss: 'hr' },
      explicitBoard: false,
    }),
    pool: {
      ensure(id) { calls.push(id.personId); return { port: legacyPort, authCookie: 'h=1' }; },
      stats: () => ({}),
    },
  });
  const gwPort = await listen(gw);
  t.after(async () => { await Promise.all([stop(gw), stop(legacy)]); });
  const hrRes = await fetch(`http://127.0.0.1:${gwPort}/boss-board`, {
    headers: { cookie: 'sales_workbench=hr-tok' },
  });
  assert.equal(hrRes.status, 200);
  assert.equal(await hrRes.text(), 'hr-legacy');
  assert.deepEqual(calls, ['P-hr-boss']);

  // 2. Rollout file reader validates atomically and fails closed on corrupt content
  const dir = mkdtempSync(join(tmpdir(), 'full-boss-rollout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'rollout.json');
  writeFileSync(file, JSON.stringify({ tenantId, boss: ['P-1'] }));
  const reader = readFullBossRollout({ DSH_OFFICE_FULL_BOSS_ROLLOUT_FILE: file });
  assert.deepEqual(reader().boss, ['P-1']);
  writeFileSync(file, '{broken');
  assert.throws(() => reader());
  assert.equal(readFullBossRollout({}), undefined);

  // 3. Harness child processes must never inherit DSH_OFFICE_FULL_BOSS_* variables
  const samples = [];
  const env = {
    DSH_OFFICE_FULL_BOSS_DIRECT: '1',
    DSH_OFFICE_FULL_BOSS_ROLLOUT: '{"tenantId":"t","boss":["P-1"]}',
    DSH_OFFICE_FULL_BOSS_ROLLOUT_FILE: file,
  };
  const pool = createHarnessPool({
    coreUrl: 'http://localhost',
    env,
    logger: { log() {} },
    prepareProfileImpl(opts) { samples.push(opts.env); return { dshHome: 'f', workspace: 'f' }; },
    spawnImpl(_n, _a, opts) {
      samples.push(opts.env);
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0));
      return child;
    },
  });
  try {
    await assert.rejects(pool.ensure({ personId: 'P-a', plugins: ['boss'] }), /exited before ready/);
    assert.equal(samples.length, 2);
    for (const snap of samples) {
      for (const k of Object.keys(env)) assert.equal(Object.hasOwn(snap, k), false, k);
    }
  } finally { pool.shutdown(); }
});

test('P1 mount.js 检测到并行 defer 脚本后不重复插 script，降级回旧 HTML 时仍自动动态加载', () => {
  const mountSource = readFileSync(new URL('../boss-board/web-src/mount.js', import.meta.url), 'utf8');
  assert.equal(readFileSync(new URL('../boss-board/web-entry.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n'), buildBossWebEntry());

  // Case A: parallel <script defer data-boss-board-client="1"> already declared in HTML
  let appended = 0;
  const declaredEl = new EventTarget();
  const root = { replaceChildren() {} };
  const docA = {
    getElementById: () => root,
    querySelector: sel => sel === 'script[data-boss-board-client]' ? declaredEl : null,
    createElement: () => ({}),
    head: { append: () => { appended++; } },
  };
  const winA = {};
  runInNewContext(mountSource, { window: winA, document: docA });
  assert.equal(appended, 0, 'Must not inject duplicate script when HTML declared parallel defer script');
  assert.equal(typeof winA[Symbol.for('dsh-boss-board.standalone-view')], 'function');

  // Case B: legacy HTML without data-boss-board-client falls back to injecting boss-board.js
  const injected = [];
  const docB = {
    getElementById: () => root,
    querySelector: () => null,
    createElement: tag => ({ tag }),
    head: { append: el => { injected.push(el); } },
  };
  const winB = {};
  runInNewContext(mountSource, { window: winB, document: docB });
  assert.equal(injected.length, 1);
  assert.equal(injected[0].src, '/boss-board-static/boss-board.js');
});

test('P1 首屏渲染不再被 /departments 阻塞，与 brain.probe() 并行启动，且 /departments 401 仍触发登出清理', async t => {
  const code = buildBossBoardClient();
  const h = (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) });
  const textOf = node => node && typeof node === 'object' ? node.children.map(textOf).join('')
    : typeof node === 'number' || typeof node === 'string' ? String(node) : '';
  const allNodes = node => (!node || typeof node !== 'object' || node.tag === 'style') ? [] : [node, ...node.children.flatMap(allNodes)];

  const deptDeferred = Promise.withResolvers();
  const calls = [];
  const slots = [], effects = [];
  let index = 0, tree, factory, sessionExpired = 0;
  const window = new EventTarget(), document = new EventTarget();
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  const react = {
    Component: class {}, Fragment: 'fragment', useMemo: fn => fn(), createElement: h,
    useState(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(value) { return slots[index++] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = index++;
      if (slots[i] && deps.every((v, n) => slots[i].deps[n] === v)) return;
      effects.push(() => { slots[i]?.dispose?.(); slots[i] = { deps, dispose: fn() }; });
    },
  };
  async function mockFetch(path) {
    calls.push(path);
    if (path === boardPath + '?range=today') {
      return Response.json({
        range: 'today',
        period: { from: '2026-12-30', to: '2026-12-30' },
        departments: [{ department: 'sales', label: '私域销售部', status: 'ok', metrics: [], alerts: [], members: [] }],
      });
    }
    if (path === departmentsPath) return deptDeferred.promise;
    if (path === api + '/brain/meta') return Response.json({ enabled: true, contextId: 'c'.repeat(64), tools: [], departments: ['sales'] });
    if (path === api + '/brain/conversations') return Response.json({ conversations: [] });
    throw new Error('Unexpected fetch: ' + path);
  }
  runInNewContext(code, { document, window, fetch: mockFetch, AbortController, AbortSignal, Intl, URL, setTimeout, clearTimeout, setInterval, clearInterval });
  const { BossBoardApp } = factory(() => react, { standalone: true });
  const draw = () => { index = 0; tree = BossBoardApp({ onSessionExpired: () => { sessionExpired++; } }); effects.splice(0).forEach(fn => fn()); };
  const flush = async () => { for (let i = 0; i < 6; i++) { draw(); await setImmediate(); } };
  t.after(() => { slots.splice(0).forEach(s => s?.dispose?.()); });

  await flush();
  // Board MUST already be rendered (not stuck on "正在汇总各部门数据…") even while /departments is unresolved!
  const visibleWhileDeptPending = allNodes(tree).map(textOf).join(' ');
  assert.doesNotMatch(visibleWhileDeptPending, /正在汇总各部门数据/);
  assert.ok(calls.includes(boardPath + '?range=today'));
  assert.ok(calls.includes(departmentsPath), '/departments should be kicked off in background');
  assert.ok(calls.includes(api + '/brain/meta'), 'brain.probe() must start immediately without waiting for /departments');

  // If /departments later returns 401 (revoked mid-flight), snapshot must clear and trigger onSessionExpired
  deptDeferred.resolve(Response.json({ code: 'LOGIN_REQUIRED', error: '会话已失效' }, { status: 401 }));
  await flush();
  assert.equal(sessionExpired, 1);
  assert.match(allNodes(tree).map(textOf).join(' '), /会话已失效|重新登录/);
});

test('P1 聚合红线提醒 v2:redline:* 下钻到独立销售壳红线模块，单条红线 Q-99 保留原精确记录参数', async t => {
  const f = await setupDirect(t);
  // Seed a P0 open redline alert so v2:redline:* is emitted
  const boardRes = await f.send(boardPath + '?range=today', f.cookies.admin);
  assert.equal(boardRes.status, 200);
  // Verify standalone salesRoute parses both targets accurately
  const aggRoute = salesRoute(new URL('https://office.invalid/sales/team#sales-redline'), ['customers', 'redline', 'reports', 'coach', 'settings']);
  assert.equal(aggRoute.module, 'redline');
  assert.equal(aggRoute.params.qualityId, undefined);
  const singleRoute = salesRoute(new URL('https://office.invalid/sales/team?quality=Q-99'), ['customers', 'redline', 'reports', 'coach', 'settings']);
  assert.equal(singleRoute.module, 'redline');
  assert.equal(singleRoute.params.qualityId, 'Q-99');

  // Directly verify boss-board/board.mjs maps v2:redline:* -> sales.redline and Q-99 -> sales.quality
  const { createStandaloneBossBoard } = await import('../boss-board/board.mjs');
  const { createBossBoardRegistry } = await import('../boss-board/registry.mjs');
  const actor = {
    realActorId: 'P-boss',
    tenantId,
    roles: ['boss'],
    permissions: ['boss:board', 'sales:board:read', 'customers:read', 'quality:review'],
    scopeOf: () => 'ALL',
  };
  const boardHandler = createStandaloneBossBoard({
    registry: createBossBoardRegistry({
      providers: [{
        id: 'sales',
        read: () => ({
          status: 'ok',
          metrics: [],
          members: [],
          alerts: [
            { id: 'v2:redline:2026-12-30', category: 'quality', severity: 'danger', count: 2, label: 'P0 红线待处置' },
            { id: 'Q-99', category: 'quality', severity: 'warning', label: '承诺过头' },
          ],
        }),
      }],
    }),
    now: () => startAt,
    people: () => [],
  });
  const resp = await boardHandler(new Request('https://office.invalid/api/boss-board/v1/departments/sales'), actor);
  assert.equal(resp.status, 200);
  const payload = await resp.json();
  const agg = payload.alerts.find(a => a.id === 'v2:redline:2026-12-30');
  const single = payload.alerts.find(a => a.id === 'Q-99');
  assert.equal(agg.drilldown.target, 'sales.redline');
  assert.equal(agg.drilldown.webHref, '/sales/team#sales-redline');
  assert.equal(single.drilldown.target, 'sales.quality');
  assert.equal(single.drilldown.webHref, '/sales/team?quality=Q-99');
});
