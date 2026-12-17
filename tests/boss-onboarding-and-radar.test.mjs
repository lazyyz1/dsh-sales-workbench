import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { salesBoardProjection } from '../sales-inbox/platform/boss-board.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';

const tenantKey = 'boss_radar_tenant';
const corpId = 'wwBossRadar';
const origin = 'https://workbench.example.test';
const appId = 'cli_boss_radar';
const fixedNow = Date.parse('2026-12-03T10:00:00+08:00');
const write = (folder, name, data) => writeFileSync(join(folder, name), JSON.stringify(data));

function makeFixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'boss-onboarding-radar-'));
  const cores = [];
  t.after(async () => {
    for (const core of cores.reverse()) await core.stop();
    rmSync(folder, { force: true, recursive: true });
  });
  write(folder, 'sales-feishu-company.json', { tenantKey });
  write(folder, 'sales-team-access.json', { origin, port: 3443 });
  write(folder, 'wecom-sync.config.json', { corpId, secret: 'fixture-secret' });
  write(folder, 'wecom-sync.state.json', {
    members: ['rep1'],
    memberNames: { rep1: '销售一' },
    memberWarnings: { blocked: { userId: 'denied1', code: 84061 } },
  });
  let accounts;
  const office = { employeeRoles: {} };
  const logger = { error: assert.fail, warn() {}, log() {} };
  const core = createWorkbenchCore({
    dataDir: folder,
    fetch: () => assert.fail('Unexpected network fetch'),
    clock: { now: () => fixedNow },
    config: {
      office, workerHome: folder,
      prepareHost: false,
      syncDaemon: false,
      env: { DSH_SALES_CONFIG_KEY: '23'.repeat(32) },
      createFeishuLogin(args) {
        accounts = args.accounts;
        return { teamAppId: () => appId };
      },
    },
    logger,
  });
  cores.push(core);
  const login = (id, { linked = false, role = 'sales', roles = null, name = id } = {}) => {
    const identity = { appId, tenantKey, userId: id, openId: 'ou_' + id, name };
    const res = accounts.loginCompanyFeishu(identity, { tenantKey }, true);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, appId, tenantKey);
    if (role === 'admin' || roles?.includes('boss')) office.employeeRoles[session.person.id] = { boss: 'boss', ...(role === 'admin' && { sales: 'admin' }) };
    if (linked) accounts.linkWeCom(session, { corpId, userId: id, name });
    const storage = workbenchFor(folder);
    if (role && role !== 'sales') {
      storage.transaction(() => storage.read(db => db.prepare('UPDATE people SET role = ? WHERE id = ?').run(role, session.person.id)));
    }
    if (roles) {
      storage.transaction(() => storage.read(db =>
        db.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)').run(session.person.id, JSON.stringify(roles), '[]')));
    }
    return { id: session.person.id, cookie };
  };
  const team = (path, user, body) => core.routes.get('/sales/team-api')(new Request(origin + '/sales/team-api/' + path, {
    headers: { 'content-type': 'application/json', ...(user && { cookie: user.cookie }) },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  }));
  const jsonOf = async (promise, expectedStatus = 200) => {
    const res = await promise;
    const data = await res.json();
    assert.equal(res.status, expectedStatus, JSON.stringify(data));
    return data;
  };
  return { core, folder, login, team, jsonOf, accounts };
}

test('未认领企微账号始终不进入老板看板的人员和未登录提醒', async t => {
  const app = makeFixture(t);
  const admin = app.login('admin_roster', { role: 'admin' });
  const directory = app.accounts.directory;
  const account = directory.leadOwner(corpId, 'api_seller', '仅企微销售');
  const visible = async () => {
    const board = await app.jsonOf(app.team('boss-board-sales?range=today', admin));
    return [board.members.some(row => row.personId === account.id), board.alerts.some(row => row.label.includes(account.name))];
  };
  assert.deepEqual(await visible(), [false,false]);
  directory.ignoreUnclaimed(corpId,'api_seller', admin.id);
  assert.equal(directory.unclaimed(corpId).length, 0);
  directory.restoreUnclaimed(corpId,'api_seller', admin.id);
  assert.equal(directory.unclaimed(corpId).length, 1);
  assert.deepEqual(await visible(), [false,false]);
});

test('未绑定员工按岗位进入工作台，销售保留个人范围', async t => {
  const app = makeFixture(t);
  const admin = app.login('boss_admin', { linked: false, role: 'admin', name: '老板甲' });
  const boss = app.login('boss_rbac', { linked: false, roles: ['boss'], name: '老板乙' });
  const salesRep = app.login('rep_unbound', { linked: false, roles: ['sales_rep'], name: '未绑定销售' });

  for (const manager of [admin, boss]) {
    const boot = await app.jsonOf(app.team('customers?view=bootstrap', manager));
    assert.equal(boot.boardOnly, false);
    assert.equal(boot.salesAccess, true);
    assert.equal(boot.wecomOptional, true);
    assert.equal(boot.person.capabilities.viewTeam, true);

    const status = await app.jsonOf(app.team('wecom-status', manager));
    assert.equal(status.wecomOptional, true);

    const customers = await app.jsonOf(app.team('customers', manager));
    assert.equal(customers.person.capabilities.viewTeam, true);
    assert.ok(Array.isArray(customers.leads));

    const onboarding = await app.jsonOf(app.team('onboarding', manager));
    assert.equal(onboarding.canEnterWorkbench, true);

    const people = await app.jsonOf(app.team('people', manager));
    assert.ok(Array.isArray(people.people));
  }

  const repBoot = await app.jsonOf(app.team('customers?view=bootstrap', salesRep));
  assert.equal(repBoot.wecomOptional, true);
  assert.equal(repBoot.salesAccess, true);
  const repCustomers = await app.jsonOf(app.team('customers', salesRep));
  assert.equal(repCustomers.person.capabilities.viewTeam, false);
  assert.equal((await app.jsonOf(app.team('onboarding', salesRep))).canEnterWorkbench, true);
});

test('salesBoardProjection ignores legacy collector inputs, skips brokenSync alerts, and marks handled radar items', () => {
  const people = [
    { id: 'P-boss', name: '老板', status: 'active' },
    { id: 'P-rep', name: '销售一', status: 'active' },
  ];
  const needsCollector = id => id === 'P-rep';
  const baseArgs = {
    daily: {
      aggregate: () => ({
        reports: [{
          date: '2026-12-03',
          coverage: { expected: 2, observed: 0 },
          firstResponseSamples: [],
          slaOverdue: {},
          dailyState: {},
          missingYesterday: [],
          counts: {},
          newLeads: 0,
          metrics: {},
          activity: [],
          preview: { totals: { newLeads: 0, wechatAdded: 0, communicationConfirmed: 0, appointmentConfirmed: 0, diagnosisConfirmed: 0, sales: 0, payments: 0 }, coverage: {} },
          members: [],
        }],
        people,
        focus: [],
      }),
    },
    collection: () => [],
    radar: () => ({
      customers: [{ kind: 'unanswered', customerId: 'C-1', personId: 'P-rep', label: 'A 级客户 张三 发来的消息 3 天没人回（销售一）', watermark: '2026-12-01T08:00:00Z' }],
      pendingLogin: [],
      denied: ['销售一'],
    }),
    circuitAlerts: () => [{ id: 'c1', scope: 'global', detail: 'ignored' }],
    quality: () => [],
    profile: { timezone: 'Asia/Shanghai' },
    reviewAllowed: true,
    customerDetails: () => [],
    at: fixedNow,
    dates: ['2026-12-03'],
    scoped: () => true,
    needsCollector,
  };

  const first = salesBoardProjection(baseArgs);
  assert.equal(first.status, 'ok');
  assert.equal(first.watermark, null);
  assert.equal(first.members[0].deviceOnline, null);
  assert.equal(first.members[0].lastSyncAt, null);
  assert.equal(first.members[0].circuitOpen, false);
  assert.equal(first.members[0].freshness, null);
  assert.equal(first.alerts.some(a => a.label.includes('同步助手') || a.label.includes('熔断')), false);
  const deniedAlert = first.alerts.find(a => a.id.startsWith('radar:system:denied:'));
  assert.equal(deniedAlert.drilldown.target, 'sales.team');
  assert.ok(first.alerts.every(a => typeof a.id === 'string' && a.id.startsWith('radar:')));

  const target = first.alerts.find(a => a.category === 'customer');
  assert.ok(target);
  assert.equal(target.handled, undefined);

  const second = salesBoardProjection({
    ...baseArgs,
    handledRadar: { [target.id]: { at: '2026-12-03T02:00:00Z', by: 'P-boss' } },
  });
  const marked = second.alerts.find(a => a.id === target.id);
  assert.equal(marked.handled, true);
  assert.equal(marked.handledAt, '2026-12-03T02:00:00Z');
});

test('boss-radar API persists handled alerts in SQLite and blocks non-boss roles', async t => {
  const app = makeFixture(t);
  const boss = app.login('boss_radar', { linked: false, roles: ['boss'], name: '老板丙' });
  const rep = app.login('rep1', { linked: false, roles: ['sales_rep'], name: '销售一' });
  const rep2 = app.login('rep2', { linked: false, roles: ['sales_rep'], name: '销售二' });
  assert.ok(rep2.id);

  // Non-boss is denied
  await app.jsonOf(app.team('boss-radar', rep), 403);
  await app.jsonOf(app.team('boss-radar', rep, { action: 'mark', id: 'radar:test' }), 403);

  app.accounts.directory.bind(rep.id, { corpId, userId: 'denied1', name: '销售一' });
  const warning = { warningDay: '2026-12-03', memberWarnings: { denied1: { userId: 'denied1', code: 84061 } } };
  write(app.folder, 'wecom-sync.state.json', warning);
  workbenchFor(app.folder).doc('wecom-api-sync').set(corpId, warning);
  const before = await app.jsonOf(app.team('boss-board-sales?range=today', boss));
  assert.ok(before.alerts.every(row => !row.label.includes('同步助手')));
  assert.equal(before.alerts.find(row => row.label.includes('客户联系')).drilldown.target, 'sales.team');
  assert.ok(before.alerts.length > 0, JSON.stringify(before));
  const firstAlert = before.alerts[0];
  assert.ok(firstAlert.id);
  assert.ok(!firstAlert.handled);

  // Mark one handled
  const markedRes = await app.jsonOf(app.team('boss-radar', boss, { action: 'mark', id: firstAlert.id, label: firstAlert.label }));
  assert.equal(markedRes.ok, true);
  assert.equal(markedRes.count, 1);

  const afterMark = await app.jsonOf(app.team('boss-board-sales?range=today', boss));
  assert.equal(afterMark.alerts.find(a => a.id === firstAlert.id)?.handled, true);

  // Batch mark-many
  const remainingIds = afterMark.alerts.filter(a => !a.handled).map(a => ({ id: a.id, label: a.label }));
  if (remainingIds.length) {
    await app.jsonOf(app.team('boss-radar', boss, { action: 'mark-many', items: remainingIds }));
    const afterBatch = await app.jsonOf(app.team('boss-board-sales?range=today', boss));
    assert.ok(afterBatch.alerts.every(a => a.handled === true));
  }

  // Unmark restores it
  await app.jsonOf(app.team('boss-radar', boss, { action: 'unmark', id: firstAlert.id }));
  const afterUnmark = await app.jsonOf(app.team('boss-board-sales?range=today', boss));
  assert.ok(!afterUnmark.alerts.find(a => a.id === firstAlert.id)?.handled);
});
