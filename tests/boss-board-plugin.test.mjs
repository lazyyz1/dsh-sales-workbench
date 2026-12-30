import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createBossBoardPluginService } from '../boss-board/index.js';
import { loadConfiguredHttpDepartments } from '../boss-board/service.mjs';
import { createBossBoardRegistry } from '../boss-board/registry.mjs';
import { createHttpDepartmentProvider } from '../boss-board/http-provider.mjs';
import { resolveDrilldown } from '../boss-board/drilldowns.mjs';
import { resolveSalesDrilldown } from '../sales-inbox/modules/shared/drilldowns.mjs';
import { validateDepartmentSnapshot, verifyDepartmentSnapshotRequest } from '../boss-board/contract.mjs';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';
import fs, { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';

const at = Date.parse('2026-11-27T08:00:00.000Z');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');

const bossActor = {
  realActorId: 'P-boss',
  tenantId: 'tenant-1',
  roles: ['boss'],
  permissions: ['boss:board', 'sales:board:read', 'hr:board:read', 'am:board:read', 'production:board:read', 'customers:read', 'quality:review'],
  dataScope: 'ALL',
};

const hrOnlyActor = {
  realActorId: 'P-hr',
  tenantId: 'tenant-1',
  roles: ['hr_admin'],
  permissions: ['boss:board', 'hr:board:read', 'hr:people:read'],
  dataScope: 'ALL',
};

const salesRepActor = {
  realActorId: 'P-rep',
  tenantId: 'tenant-1',
  roles: ['sales_rep'],
  permissions: ['customers:read'],
  dataScope: 'SELF',
};

const people = [
  { personId: 'P-00000000-0000-0000-0000-000000000001', name: '周佳玥', department: 'sales' },
  { personId: 'P-00000000-0000-0000-0000-000000000002', name: '李俊恒', department: 'sales' },
];

test('部门配置损坏时只记录异常类型，单项失败只记录合法编号，不影响后续部门', () => {
  const logs = [];
  const load = raw => loadConfiguredHttpDepartments({ DSH_BOSS_BOARD_DEPARTMENTS_JSON: raw },
    { warn: (...args) => logs.push(args) });
  const sentinel = 'SECRET_MARK';
  assert.deepEqual(load('[{"privateKey":' + sentinel + '}]'), []);
  assert.deepEqual(logs[0], ['[boss-board] 无法解析部门配置', 'SyntaxError']);
  const providers = load(JSON.stringify([
    { id: sentinel, privateKey: sentinel },
    { id: 'am', privateKey: sentinel },
    { id: 'hr', url: 'https://example.test/internal/boss-board/v1/departments/hr/snapshot',
      issuer: 'office', audience: 'hr', kid: 'test', privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) },
  ]));
  assert.deepEqual(providers.map(p => p.id), ['hr']);
  assert.deepEqual(logs.slice(1).map(args => args.slice(1)), [[''], ['am']]);
  assert.doesNotMatch(JSON.stringify(logs), /SECRET_MARK|privateKey|PRIVATE KEY/);
});

test('部门超时后迟到的成功或失败都不能改写健康记录', async t => {
  let clock = at;
  const controllers = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 1500);
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });
  for (const outcome of ['resolve', 'reject']) {
    const late = Promise.withResolvers();
    const registry = createBossBoardRegistry({ now: () => clock,
      providers: [{ id: 'sales', read: () => late.promise }] });
    const health = () => registry.departmentsStatus(bossActor).find(d => d.id === 'sales');
    const reading = registry.readDepartment('sales', {}, bossActor);
    await Promise.resolve();
    clock += 1500;
    controllers.pop().abort();
    assert.deepEqual(await reading, { status: 'delayed' });
    const timeout = health();
    assert.equal(timeout.status, 'delayed');
    assert.equal(timeout.latencyMs, 1500);
    clock += 750;
    late[outcome](outcome === 'resolve' ? { status: 'ok', watermark: 'late' } : new Error('late'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(health(), { ...timeout, cacheAgeMs: 750 });
  }
});

test('部门未超时按原规则记录成功和普通失败，401、403 原样抛出', async () => {
  let failure;
  const registry = createBossBoardRegistry({ providers: [{ id: 'sales', read() {
    if (failure) throw failure;
    return { status: 'ok' };
  } }] });
  const read = () => registry.readDepartment('sales', {}, bossActor);
  const health = () => registry.departmentsStatus(bossActor).find(d => d.id === 'sales');
  assert.deepEqual(await read(), { status: 'ok' });
  assert.equal(health().status, 'ok');
  assert.notEqual(health().latencyMs, null);
  failure = new Error('offline');
  assert.deepEqual(await read(), { status: 'delayed' });
  assert.equal(health().status, 'delayed');
  for (const status of [401, 403]) {
    failure = new RequestError(status, '拒绝');
    await assert.rejects(read(), error => error === failure);
  }
});

test('旧 manager 字符串或只有角色的对象均无看板和部门读取权限', async () => {
  let reads = 0;
  const service = createBossBoardPluginService({ getHost: () => ({ readSalesBoard() { reads++; } }) });
  const request = new Request('http://fixture.test/api/boss-board/v1/departments/sales');
  for (const actor of ['manager', { ...bossActor, roles: ['manager'], permissions: [] }]) {
    const response = await service.handleApi(request, actor);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'BOSS_BOARD_FORBIDDEN');
    assert.deepEqual(await service.registry.readDepartment('sales', {}, actor), { status: 'forbidden' });
  }
  assert.equal(reads, 0);
});

test('sales access requires an explicit scoped permission and rejects legacy grants', async () => {
  const seen = [];
  const service = createBossBoardPluginService({ now: () => at, getHost: () => ({ people: () => people,
    readSalesBoard(query) { seen.push(query); return { status: 'ok' }; } }) });
  const request = new Request('http://fixture.test/api/boss-board/v1/departments/sales');
  for (const actor of [actorContext('hr', ['hr_admin', 'sales_rep']),
    { ...bossActor, permissions: ['boss:board', 'customers:read'], scopeOf: () => 'ALL' },
    { ...hrOnlyActor, roles: ['hr_admin', 'sales_rep'], permissions: ['boss:board', 'customers:read'] }]) {
    const board = await (await service.handleApi(request, actor)).json();
    assert.equal(board.status, 'forbidden');
    assert.equal(seen.length, 0);
  }
  for (const role of ['boss', 'admin', 'owner', 'manager']) {
    const legacy = { ...bossActor, roles: [role], permissions: ['boss:board'] };
    assert.equal((await (await service.handleApi(request, legacy)).json()).status, 'forbidden');
    const response = await service.handleApi(request, actorContext(role, role));
    assert.equal(response.status, role === 'boss' ? 200 : 403);
    if (role === 'boss') {
      assert.equal((await response.json()).status, 'ok');
      assert.equal(seen.at(-1).companyRollup, true);
    }
  }
  const scoped = { ...bossActor, realActorId: people[0].personId,
    scopeOf: permission => permission === 'sales:board:read' ? 'SELF' : 'ALL' };
  assert.equal((await (await service.handleApi(request, scoped)).json()).status, 'ok');
  assert.equal(seen.at(-1).scope, 'SELF');
  assert.equal(seen.at(-1).companyRollup, undefined);
  assert.deepEqual(seen.at(-1).personIds, [people[0].personId]);
  const teamScoped = { ...bossActor, realActorId: people[0].personId,
    scopeOf: () => 'TEAM', teamIds: ['t1'], teamsFor: id => id === people[0].personId ? ['t1'] : [] };
  assert.equal((await (await service.handleApi(request, teamScoped)).json()).status, 'ok');
  assert.equal(seen.at(-1).scope, 'TEAM');
  assert.equal(seen.at(-1).companyRollup, undefined);
});

test('a revoked session during provider work returns 401 JSON and permission errors preserve 403', async () => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let revoked = false;
  const actor = { ...bossActor, assertCurrent() { if (revoked) throw new RequestError(401, '会话已撤销'); } };
  const host = { profile: () => ({ timezone: 'Asia/Shanghai' }), people: () => people,
    resolveTeamActor: () => actor, async readSalesBoard() { started.resolve(); return finish.promise; } };
  const service = createBossBoardPluginService({ now: () => at, getHost: () => host });
  const request = new Request('http://fixture.test/api/boss-board/v1');
  const pending = service.handleWeb(request);
  await started.promise;
  revoked = true;
  finish.resolve(makeSalesPayload());
  const response = await pending;
  assert.equal(response.status, 401);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), { error: '会话已撤销' });
  host.readSalesBoard = () => { throw new RequestError(403, '权限已变更'); };
  const blocked = await service.handleApi(request, bossActor);
  assert.equal(blocked.status, 403);
  assert.deepEqual(await blocked.json(), { error: '权限已变更' });
});

test('static assets reuse bytes and validators until their mtime or size changes', async t => {
  const read = fs.readFileSync;
  const stat = fs.statSync;
  const isAsset = file => typeof file === 'string' && /[\\/]boss-board[\\/]web-entry\.js$/.test(file);
  let reads = 0;
  let body = Buffer.from('abc');
  let mtimeMs = 1;
  t.mock.method(fs, 'readFileSync', (file, ...args) => isAsset(file) ? (reads++, body) : read(file, ...args));
  t.mock.method(fs, 'statSync', (file, ...args) => isAsset(file) ? { mtimeMs, size: body.length } : stat(file, ...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const service = createBossBoardPluginService();
  const handle = init => service.handleWeb(new Request('http://fixture.test/boss-board-static/web-entry.js', init));
  const first = await handle();
  assert.equal(await first.text(), 'abc');
  const validator = first.headers.get('etag');
  const conditional = () => handle({ headers: { 'if-none-match': validator } });
  assert.equal((await conditional()).status, 304);
  assert.equal(await (await handle({ method: 'HEAD' })).text(), '');
  assert.equal(reads, 1);
  mtimeMs++;
  body = Buffer.from('def');
  const changed = await conditional();
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), validator);
  assert.equal(await changed.text(), 'def');
  body = Buffer.from('extended');
  assert.equal(await (await handle()).text(), 'extended');
  assert.equal(reads, 3);
});

function makeSalesPayload() {
  return {
    label: '销售部',
    status: 'ok',
    watermark: '2026-11-27T07:55:00.000Z',
    coverage: { observed: 2, expected: 2 },
    metrics: [
      { metricId: 'sales.newLeads', label: '新增线索', value: 8, unit: '条', sampleSize: 8, definition: '线索', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.wechatAdded', label: '新加的好友', value: 10, unit: '项', sampleSize: 10, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.communicationConfirmed', label: '有效沟通', value: 6, unit: '项', sampleSize: 6, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.sales', label: '成交', value: 2, unit: '项', sampleSize: 2, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.payments', label: '付款', value: 2, unit: '项', sampleSize: 2, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.focus', label: 'S/A 重点客户', value: 1, unit: '位', sampleSize: 1, definition: '', note: '', tone: 'neutral' },
      { metricId: 'v2_upload_suggested', label: '建议上传截图', value: 3, unit: '位', sampleSize: 3, definition: '建议上传', note: '', tone: 'neutral' },
      { metricId: 'v2_upload_week_done', label: '本周已上传', value: 2, unit: '位', sampleSize: 2, definition: '本周已上传', note: '', tone: 'neutral' },
    ],
    alerts: [
      { id: 'Q-99', category: 'quality', riskCategory: 'over_promise', personId: people[0].personId, label: '承诺说过头', at: '2026-11-27T07:20:00.000Z' },
    ],
    members: [
      { personId: people[0].personId, name: '周佳玥', attendance: 'unknown', deviceOnline: true, lastSyncAt: '2026-11-27T07:55:00.000Z', screenshotUpload: { suggested: 2, weekDone: 1 }, businessActivity: { followed: 6, phoneCalls: 2, newCustomers: 3 }, daily: '已上传' },
      { personId: people[1].personId, name: '李俊恒', attendance: 'unknown', deviceOnline: false, lastSyncAt: '2026-11-27T07:10:00.000Z', screenshotUpload: { suggested: 1, weekDone: 1 }, businessActivity: { followed: 2, phoneCalls: 0, newCustomers: 1 }, daily: '待确认 1 项' },
    ],
    focus: [
      { id: 'WECOM-lead-1', name: '张老师机构', personId: people[0].personId, grade: 'S', nextAt: '2026-11-27' },
    ],
  };
}

test('standalone boss-board serves sales + HTTP HR, isolates sales failures, and attaches safe drilldowns', async () => {
  let salesThrows = false;
  let hrCalls = 0;
  let salesCalls = 0;

  const hrProvider = createHttpDepartmentProvider({
    id: 'hr',
    name: '人事',
    url: 'https://hr.office.test/internal/boss-board/v1/departments/hr/snapshot',
    issuer: 'boss-board-test',
    audience: 'hr-test',
    kid: 'k1',
    privateKey,
  }, {
    now: () => at,
    fetchImpl: (_url, init) => {
      hrCalls++;
      const { query } = verifyDepartmentSnapshotRequest({
        authorization: init.headers.Authorization,
        body: init.body,
        issuer: 'boss-board-test',
        audience: 'hr-test',
        tenantId: 'tenant-1',
        department: 'hr',
        keyFor: kid => kid === 'k1' ? publicKey : null,
        now: () => at,
      });
      return Response.json({
        schemaVersion: 1,
        department: 'hr',
        status: 'ok',
        watermark: query.asOf,
        coverage: { sampleSize: 2 },
        metrics: [{ metricId: 'hr.attendance.present', label: '正常出勤', value: 2, unit: '人', sampleSize: 2, definition: '今日出勤', note: '', tone: 'good' }],
        members: [
          { personId: people[0].personId, attendance: 'present' },
          { personId: people[1].personId, attendance: 'late' },
        ],
      });
    },
  });

  const service = createBossBoardPluginService({
    now: () => at,
    httpProviders: [hrProvider],
    getHost: () => ({
      profile: () => ({ timezone: 'Asia/Shanghai' }),
      people: () => people,
      resolveTeamActor: () => bossActor,
      readSalesBoard: () => {
        salesCalls++;
        if (salesThrows) throw new Error('sales exploded');
        return makeSalesPayload();
      },
    }),
  });

  // 0. Unauthenticated request returns structured 401 login guidance
  const anonRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), null);
  assert.equal(anonRes.status, 401);
  const anonBody = await anonRes.json();
  assert.equal(anonBody.code, 'LOGIN_REQUIRED');
  assert.equal(anonBody.loginHref, '/office-login?next=%2Fboss-board');

  // 1. Unauthorized sales_rep is rejected with structured 403 + sales fallback and triggers 0 provider calls
  const repRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), salesRepActor);
  assert.equal(repRes.status, 403);
  const repBody = await repRes.json();
  assert.equal(repBody.code, 'BOSS_BOARD_FORBIDDEN');
  assert.equal(repBody.fallbackHref, '/sales/team');
  assert.equal(repBody.fallbackHash, '#sales-mine');
  assert.equal(salesCalls, 0);
  assert.equal(hrCalls, 0);

  // 1b. Non-sales unauthorized actor gets 403 without a dead sales fallback link
  const amOnlyActor = { realActorId: 'P-am', roles: ['am_rep'], permissions: ['am:access'], dataScope: 'SELF', tenantId: 'tenant-1' };
  const amRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), amOnlyActor);
  assert.equal(amRes.status, 403);
  const amBody = await amRes.json();
  assert.equal(amBody.code, 'BOSS_BOARD_FORBIDDEN');
  assert.equal(amBody.fallbackHref, undefined);

  // 2. HR-only admin gets HR data; sales is forbidden with 0 calls to sales!
  const hrRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), hrOnlyActor);
  assert.equal(hrRes.status, 200);
  const hrBody = await hrRes.json();
  assert.equal(salesCalls, 0);
  assert.equal(hrCalls, 1);
  assert.equal(hrBody.departments.find(d => d.department === 'sales').status, 'forbidden');
  assert.equal(hrBody.departments.find(d => d.department === 'hr').status, 'ok');

  // 3. Boss gets combined sales + HR attendance fusion + safe drilldowns
  const bossRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), bossActor);
  assert.equal(bossRes.status, 200);
  const bossBody = await bossRes.json();
  const salesDept = bossBody.departments.find(d => d.department === 'sales');
  assert.equal(salesDept.status, 'ok');
  assert.equal(salesDept.members[0].attendance, 'present');
  assert.equal(salesDept.members[1].attendance, 'late');
  assert.deepEqual(salesDept.members[0].screenshotUpload, { suggested: 2, weekDone: 1 });
  assert.deepEqual(salesDept.members[1].screenshotUpload, { suggested: 1, weekDone: 1 });
  assert.equal(salesDept.focus[0].drilldown.harnessHash, '#sales-mine?customer=WECOM-lead-1');
  assert.equal(salesDept.focus[0].drilldown.webHref, '/sales/team?customer=WECOM-lead-1');
  assert.equal(salesDept.alerts.find(a => a.category === 'quality').drilldown.harnessHash, '#sales-mine?quality=Q-99');

  const hrBeforeRoot = hrCalls;
  const root = new Request('http://fixture.test/api/boss-board/v1?range=week');
  assert.equal((await service.handleWeb(root, { isHarnessManager: true })).status, 200);
  assert.equal(hrCalls, hrBeforeRoot + 1);
  const salesOnly = new Request('http://fixture.test/api/boss-board/v1/departments/sales?range=week');
  const sales = await (await service.handleWeb(salesOnly, { isHarnessManager: true })).json();
  assert.equal(sales.members[1].attendance, 'late');
  assert.deepEqual(sales.members[1].screenshotUpload, { suggested: 1, weekDone: 1 });
  assert.equal(sales.metrics.find(m => m.metricId === 'v2_upload_suggested').value, 3);
  assert.equal(sales.metrics.find(m => m.metricId === 'v2_upload_week_done').value, 2);
  assert.equal(hrCalls, hrBeforeRoot + 1);

  // 4. Lightweight /departments health endpoint returns status without fanning out
  const callsBeforeHealth = salesCalls + hrCalls;
  const healthRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/departments'), bossActor);
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(salesCalls + hrCalls, callsBeforeHealth);
  assert.equal(healthBody.departments.find(d => d.id === 'sales').status, 'ok');
  assert.equal(healthBody.departments.find(d => d.id === 'hr').status, 'ok');
  assert.equal(healthBody.departments.find(d => d.id === 'am').status, 'unconfigured');

  // 5. Sales crash degrades ONLY sales to delayed; HR remains ok!
  salesThrows = true;
  const degradedRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=week'), bossActor);
  assert.equal(degradedRes.status, 200);
  const degradedBody = await degradedRes.json();
  assert.equal(degradedBody.departments.find(d => d.department === 'sales').status, 'delayed');
  assert.equal(degradedBody.departments.find(d => d.department === 'hr').status, 'ok');
});

test('drilldown resolver rejects open redirects, path traversal, retired targets, and cross-department targets', () => {
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: '../etc/passwd' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: '//evil.com' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: 'C-1' }, 'hr'), null);
  assert.equal(resolveDrilldown({ target: 'sales.device' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'unknown.target', ref: '1' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: 'WECOM-123' }, 'sales').webHref, '/sales/team?customer=WECOM-123');
});

test('销售下钻仅接受本部门目标，看板仍兼容人事与工作详报的部门别名', () => {
  for (const name of ['workbench','customer','quality','daily','team']) {
    const input = { target:'sales.' + name, ref:'客户 & 1' };
    const link = resolveSalesDrilldown(input, 'sales');
    assert.ok(link.webHref.startsWith('/sales/team'));
    assert.deepEqual(link, resolveDrilldown(input));
    assert.equal(resolveSalesDrilldown(input, 'hr'), null);
  }
  assert.equal(resolveSalesDrilldown({ target:'sales.quality' }).harnessHash, '#sales-settings');
  for (const ref of ['../file', '\\host', '//host', 'id\nx', 'id\0x', 'id\x7fx']) {
    assert.equal(resolveSalesDrilldown({ target:'sales.customer', ref }), null);
  }
  for (const [target, department] of [['hr.attendance','hr'], ['work-pulse.report','am'], ['work-pulse.report','production']]) {
    const input = { target, ref:'R-1' };
    assert.ok(resolveDrilldown(input, department));
    assert.equal(resolveSalesDrilldown(input), null);
    assert.equal(resolveSalesDrilldown(input, department), null);
  }
});

test('v1.1 snapshot schema validates sections and rejects extra properties', () => {
  const query = {
    schemaVersion: 1, tenantId: 't1', range: 'today', timezone: 'Asia/Shanghai',
    from: '2026-11-27', to: '2026-11-27', asOf: '2026-11-27T08:00:00.000Z', scope: 'ALL',
    personIds: [people[0].personId],
  };
  const valid = validateDepartmentSnapshot({
    schemaVersion: 1,
    schemaRevision: '1.1',
    department: 'hr',
    status: 'ok',
    watermark: '2026-11-27T07:59:00.000Z',
    coverage: { sampleSize: 1 },
    metrics: [{ metricId: 'hr.present', value: 1 }],
    sections: [{ sectionId: 'hr.summary', type: 'metricGroup', title: '考勤汇总', metricIds: ['hr.present'] }],
    members: [{ personId: people[0].personId, attendance: 'present', attributes: { 'hr.late_minutes': 0 } }],
  }, 'hr', query, { allowV11: true });
  assert.equal(valid.sections.length, 1);

  assert.throws(() => validateDepartmentSnapshot({
    schemaVersion: 1, department: 'hr', status: 'ok', watermark: null,
    coverage: { sampleSize: 0 }, metrics: [], members: [], rogueField: true,
  }, 'hr', query, { allowV11: true }));
});

test('boss-board client build script matches committed client.js', () => {
  const built = buildBossBoardClient();
  const committed = readFileSync(new URL('../boss-board/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(built, committed);
});

test('missing Boss Board bridge returns unconfigured even for authenticated Harness without consulting providers', async () => {
  const service = createBossBoardPluginService({
    getHost: () => undefined,
    httpProviders: [{ id: 'hr', name: 'HR', read: () => assert.fail('provider must not be called') }],
  });
  const request = new Request('http://fixture.invalid/api/boss-board/v1/board');
  const empty = await service.handleWeb(request, { isHarnessManager: true });
  assert.equal(empty.status, 503);
  assert.equal((await empty.json()).status, 'unconfigured');
  const noActor = createBossBoardPluginService({ getHost: () => ({ readSalesBoard: () => assert.fail('no actor') }) });
  assert.equal((await noActor.handleWeb(request, { isHarnessManager: true })).status, 503);
  assert.equal((await noActor.handleWeb(request)).status, 401);
});

test('DSH_BOSS_BOARD_DEV_OPEN never grants board access, including local loopback', async () => {
  const host = {
    profile: () => ({ timezone: 'Asia/Shanghai' }),
    people: () => people,
    harnessBossActor: () => bossActor,
    resolveTeamActor: () => null,
    readSalesBoard: () => makeSalesPayload(),
  };
  const localDev = createBossBoardPluginService({ now: () => at, getHost: () => host, env: { DSH_BOSS_BOARD_DEV_OPEN: '1' } });
  const request = (headers) => new Request('http://127.0.0.1:3083/api/boss-board/v1/board', { headers });
  const socket = { remoteAddress: '127.0.0.1' };
  const ok = await localDev.handleWeb(request(), socket);
  assert.equal(ok.status, 401);
  assert.equal((await localDev.handleWeb(request())).status, 401);
  assert.equal((await localDev.handleWeb(request(), { remoteAddress: '192.0.2.1' })).status, 401);
  assert.equal((await localDev.handleWeb(request({ 'x-forwarded-for': '127.0.0.1' }), socket)).status, 401);
  assert.equal((await localDev.handleWeb(request({ 'x-sales-proxy-auth': '' }), socket)).status, 401);
  assert.equal((await localDev.handleWeb(request(), { remoteAddress: '::1' })).status, 401);

  const cloudConfig = createBossBoardPluginService({
    now: () => at,
    getHost: () => host,
    env: { DSH_BOSS_BOARD_DEV_OPEN: '1', DSH_SALES_CORE_CONFIG: '/etc/dsh/service.json' },
  });
  assert.equal((await cloudConfig.handleWeb(request(), socket)).status, 401);

  const cloudFlag = createBossBoardPluginService({
    now: () => at,
    getHost: () => host,
    env: { DSH_BOSS_BOARD_DEV_OPEN: '1', DSH_SALES_CLOUD: '1' },
  });
  assert.equal((await cloudFlag.handleWeb(request(), socket)).status, 401);
});
