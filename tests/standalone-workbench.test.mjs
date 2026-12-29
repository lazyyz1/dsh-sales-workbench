import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../scripts/build-client.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createWeComDaemon } from '../sales-inbox/core/wecom-daemon.mjs';
import { apply as applyBossBoard } from '../boss-board/index.js';
import { normalizeClientIp, readSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { apply } from '../sales-inbox/index.js';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createServiceLogger } from '../sales-inbox/service-log.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createSalesFeishuLogin } from '../sales-inbox/sales-feishu-login.mjs';
import { initializeWorkbench, workbenchFor } from '../sales-inbox/store/index.mjs';
import { defaultBusinessProfile } from '../sales-inbox/business-profile.mjs';
import { createBehaviorQuality } from '../sales-inbox/behavior-quality.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { platformVersion } from '../sales-inbox/platform/registry.mjs';
import { bossBoardPath, bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const isolatedFetch = async url => { throw new Error('Unexpected external request: ' + new URL(url).origin); };
const proxyToken = 'isolated_workbench_test_token_123456789';
const fixtureConfigKey = 'a'.repeat(64);
const due = Date.parse('2026-11-20T13:00:00.000Z');
const owner = { id: 'employee-fixture', name: '销售样本' };
const logger = { log: console.log, warn: console.warn, error: console.error };
const tlsFile = fileURLToPath(new URL('./fixtures/standalone-loopback-tls.json', import.meta.url));
const { ca } = JSON.parse(readFileSync(tlsFile, 'utf8'));

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'dsh-c2-test-'));
}

function clockFixture() {
  const timers = new Map();
  let at = due;
  return {
    timers,
    now: () => at,
    advance(ms) { at += ms; },
    setInterval(task, interval) { const key = Symbol(); timers.set(key, { task, interval }); return key; },
    clearInterval(key) { assert.ok(timers.delete(key)); },
  };
}

test('M5 gateway serves versioned BossBoard with static HR provider, internal identity and isolated sales evidence', async t => {
  const folder = tempRoot();
  const clock = clockFixture();
  const tenant = { tenantKey: 'm5-fixture-tenant' };
  const appId = 'cli_m5_fixture';
  const corpId = 'wwM5Fixture';
  let service;
  let hrMode = 'ok';
  let hrCalls = 0;
  let salesperson;
  t.after(async () => { await service?.stop(); rmSync(folder, { recursive: true, force: true }); });
  const gateway = await configureGateway(folder);
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(tenant));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId }));
  const makeManifest = (id, bossBoardProvider, permissions = []) => ({ id, name: id, version: '1.0.0',
    compatPlatformVersion: platformVersion, storageScope: id, permissions, bossBoardProvider });
  const departments = [
    makeManifest('hr', { schemaVersion: 1, read(args, context) {
      hrCalls++;
      assert.equal(args.schemaVersion, 1);
      assert.equal(args.timezone, 'Asia/Shanghai');
      assert.equal(args.personIds.includes(salesperson.id), true);
      assert.equal(typeof context.storage.doc, 'function');
      assert.deepEqual(Object.keys(context), ['storage', 'publish']);
      assert.equal(args.actor, undefined);
      assert.equal(args.leads, undefined);
      if (hrMode === 'failed') throw new Error('HR fixture unavailable');
      return { status: 'ok', members: [
        { personId: salesperson.id, attendance: 'present', attendanceNote: '不可外泄的人事说明', lastSyncAt: atFixture },
        { personId: 'external-open-id', attendance: 'late' },
      ], metrics: [{ metricId: 'hr.present', value: 1, unit: '人', sampleSize: 2, label: '已出勤', rawSalary: 10000 }],
      alerts: [{ category: 'quality', text: '不可外泄的插件数据' }] };
    } }),
    makeManifest('am', { schemaVersion: 1, permission: 'am:access', read: () => assert.fail('无部门权限') }, ['am:access']),
  ];
  const atFixture = new Date(clock.now()).toISOString();
  const office = { employeeRoles: {} };
  service = await startWorkbenchServer({ dataDir: folder, clock, fetch: isolatedFetch,
    config: { port: 0, proxyToken, syncDaemon: false, office, departmentManifests: departments,
      env: { DSH_SALES_CONFIG_KEY: 'a'.repeat(64) }, createFeishuLogin: () => ({ teamAppId: () => appId }) } });
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now: clock.now });
  const fixtureRole = (id, role, team) => storage.transaction(() => storage.read(db =>
    db.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)').run(id, JSON.stringify([role].flat()), JSON.stringify([team]))));
  const add = async (name, role) => {
    const identity = { appId, tenantKey: tenant.tenantKey, openId: 'ou_m5_' + name, name };
    const authorize = () => accounts.loginCompanyFeishu(identity, tenant, true);
    const { person } = await authorize().json();
    fixtureRole(person.id, role, 'sales');
    if (role === 'boss') office.employeeRoles[person.id] = { boss: 'boss' };
    if ([role].flat().includes('hr_admin')) office.employeeRoles[person.id] = { boss: 'hr' };
    if (role === 'platform_admin') office.employeeRoles[person.id] = { sales: 'sales' };
    const response = authorize();
    assert.match(response.headers.get('set-cookie'), /Path=\/;/);
    return { ...person, cookie: sessionCookie(response.headers.get('set-cookie')) };
  };
  const boss = await add('boss', 'boss');
  const hr = await add('hr', 'hr_admin');
  const hrAndSales = await add('hr-and-sales', ['hr_admin', 'sales_rep']);
  const salesAdmin = await add('legacy-admin', 'admin');
  const admin = await add('platform-admin', 'platform_admin');
  const second = await add('new-owner', 'sales_rep');
  salesperson = await add('seller', 'sales_rep');
  const id = weComCustomerId(corpId, 'm5-fixture-customer');
  const transferred = { id, name: '涉密客资名', owner: { id: salesperson.id, name: salesperson.name },
    grade: 'S', enteredAt: new Date(clock.now() - 120000).toISOString(),
    events: [{ type: 'grade', decision: 'manual', toGrade: 'S', at: new Date(clock.now() - 60000).toISOString() }],
    wecom: { corpId, externalId: 'm5-fixture-customer' } };
  storage.insertCustomer(transferred);
  const get = (path, person) => request(gateway.origin, path, { headers: person ? { cookie: person.cookie } : {} });
  assert.equal((await get(bossBoardPath)).status, 401);
  assert.equal((await get(bossBoardPath, salesperson)).status, 403);
  assert.equal((await get('/sales/team-api/business-profile', hr)).status, 403);
  const settings = await get('/sales/team-api/business-profile', admin);
  assert.equal(settings.status, 200);
  const business = JSON.parse(settings.text);
  assert.equal(business.timezone, 'Asia/Shanghai');
  const renamed = await request(gateway.origin, '/sales/team-api/business-profile', {
    headers: { ...jsonHeaders(gateway.origin), cookie: admin.cookie },
    body: { action: 'save', revision: business.revision, profile: { departmentName: '增长与销售' } },
  });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal((await get(bossBoardPath + '?range=year', boss)).status, 400);
  const boardResponse = await get(bossBoardPath + '?range=week', boss);
  assert.equal(boardResponse.status, 200, boardResponse.text);
  const result = JSON.parse(boardResponse.text);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.range, 'week');
  assert.equal(result.departments.find(row => row.department === 'am').status, 'forbidden');
  assert.equal(result.departments.find(row => row.department === 'production').status, 'unconfigured');
  const hrBoard = result.departments.find(row => row.department === 'hr');
  assert.equal(hrBoard.status, 'ok');
  assert.equal(hrBoard.coverage.unmappedPeople, 1);
  assert.equal(hrBoard.members[0].lastSyncAt, null);
  assert.doesNotMatch(boardResponse.text, /attendanceNote|external-open-id|rawSalary|不可外泄/);
  const sales = JSON.parse((await get(bossSalesPath, boss)).text);
  assert.equal(sales.department, 'sales');
  assert.equal(sales.label, '增长与销售');
  const staff = sales.members.find(row => row.personId === salesperson.id);
  assert.equal(staff.attendance, 'present');
  assert.equal(hrCalls, 1, 'sales-only v1 reuses attendance from the v1 root');
  assert.equal(staff.deviceOnline, null);
  assert.ok(sales.focus.some(row => row.id === id));
  const fullPaths = [bossBoardPath, bossBoardPath + '/board', '/sales/team-api/boss-board'];
  const salesPaths = [bossSalesPath, '/sales/team-api/boss-board-sales'];
  for (const path of [...fullPaths, ...salesPaths]) assert.equal((await get(path, salesAdmin)).status, 403);
  office.employeeRoles[salesAdmin.id] = { boss: 'boss' };
  for (const person of [hr, hrAndSales, boss, salesAdmin]) {
    for (const path of [...fullPaths, ...salesPaths]) {
      const response = await get(path, person);
      if (salesPaths.includes(path) && (person === hr || person === hrAndSales)) {
        assert.equal(response.status, 403);
        assert.doesNotMatch(response.text, /涉密客资名|sales\.funnel|riskCategory|proof|\bquote\b/);
        continue;
      }
      assert.equal(response.status, 200, response.text);
      const body = JSON.parse(response.text);
      const department = fullPaths.includes(path) ? body.departments.find(row => row.department === 'sales') : body;
      if (person === hr || person === hrAndSales) {
        assert.equal(department.status, 'forbidden', path);
        for (const key of ['metrics', 'focus', 'members', 'alerts', 'sections']) assert.deepEqual(department[key] ?? [], [], path);
        assert.doesNotMatch(response.text, /涉密客资名|sales\.funnel|riskCategory|proof|\bquote\b/);
      } else {
        assert.ok(department.metrics.length, path);
        assert.ok(department.focus.some(row => row.id === id), path);
      }
    }
  }
  assert.equal((await get('/sales/team-api/chat?lead=' + id, hr)).status, 403);
  assert.equal((await get('/sales/team-api/behavior-quality', hr)).status, 403);
  const evidence = await request(gateway.origin, '/sales/team-api/behavior-quality', {
    headers: { ...jsonHeaders(gateway.origin), cookie: hr.cookie }, body: { action: 'evidence', id: 'opaque' },
  });
  assert.equal(evidence.status, 403);
  storage.updateCustomer(id, customer => ({ ...customer, owner: { id: second.id, name: second.name },
    events: [{ type: 'handoff', fromOwner: transferred.owner, at: atFixture }, ...customer.events] }));
  fixtureRole(salesperson.id, 'am_rep', 'am');
  const moved = JSON.parse((await get(bossSalesPath, boss)).text);
  assert.ok(moved.focus.some(row => row.personId === second.id));
  assert.equal(moved.members.find(row => row.personId === salesperson.id).businessActivity.newCustomers, 1);
  hrMode = 'failed';
  const delayed = JSON.parse((await get(bossBoardPath, boss)).text);
  assert.equal(delayed.departments.find(row => row.department === 'hr').status, 'delayed');
  assert.ok(delayed.departments.find(row => row.department === 'sales').metrics.length);
});

function listener(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

const close = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

function request(origin, path, { body, headers = {}, method = body === undefined ? 'GET' : 'POST', localAddress } = {}) {
  const url = new URL(path, origin);
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, { method, headers, ca, localAddress, signal: AbortSignal.timeout(5000), agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.once('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function configureGateway(folder) {
  const reservation = createServer();
  const port = await listener(reservation);
  await close(reservation);
  const origin = 'https://127.0.0.1:' + port;
  writeFileSync(join(folder, 'sales-team-access.json'), JSON.stringify({ origin, port, lan: {
    host: '127.0.0.1', subnet: '127.0.0.1', prefix: 32, certificate: tlsFile,
  } }));
  return { origin, port };
}

const routeRequest = (path, options) => new Request('http://localhost:4777' + path, options);
const sessionCookie = header => header.split(';')[0];
const jsonHeaders = origin => ({ origin, 'content-type': 'application/json' });

async function assertHarnessTeamLink(origin) {
  const query = new URLSearchParams({ setup: '1', customer: '客户 A&/?', quality: 'Q+1#detail', ignored: 'value' });
  const path = '/sales/team?' + query;
  const redirect = await request(origin, path, { headers: { 'sec-fetch-dest': 'document' } });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers['cache-control'], 'no-store');
  assert.equal(redirect.headers.location, '/?' + new URLSearchParams({ 'sales-entry': 'setup',
    customer: query.get('customer'), quality: query.get('quality') }));
  assert.equal((await request(origin, path, { headers: { 'sec-fetch-dest': 'iframe' } })).status, 200);
}

test('core dependency graph uses only built-ins and local workbench files and the plugin stays under 300 lines', () => {
  const directory = new URL('../sales-inbox/core/', import.meta.url);
  const files = new Set();
  function scan(file) {
    if (files.has(file.href)) return;
    files.add(file.href);
    const source = readFileSync(file, 'utf8');
    const imports = source.matchAll(/(?:^(?:import|export)\s+(?:[^;'"]*?\sfrom\s*)?|\bimport\s*\(\s*)['"]([^'"]+)['"]/gm);
    for (const [, name] of imports) {
      if (name.startsWith('node:')) continue;
      assert.ok(name.startsWith('.'), file.href + ' imports ' + name);
      const target = new URL(name, file);
      assert.ok(target.href.startsWith(new URL('../sales-inbox/', import.meta.url).href), file.href + ' imports ' + name);
      scan(target);
    }
    assert.doesNotMatch(source, /\brequire\s*\(\s*['"](?:@deepseek-ai\/|dsh[-/]|cordis)/);
  }
  for (const file of readdirSync(directory).filter(file => file.endsWith('.mjs'))) scan(new URL(file, directory));
  const plugin = readFileSync(new URL('../sales-inbox/index.js', import.meta.url), 'utf8');
  assert.ok(plugin.trimEnd().split(/\r?\n/).length < 300);
});

test('approved resident intake survives portrait acceptance while unrelated jobs stay paused', async () => {
  const folder = tempRoot();
  const clock = clockFixture();
  const base = 'baseIntake', table = 'tblIntake', corpId = 'wwFixture', chatId = 'oc_test_intake';
  const since = '2026-11-20T09:00:00+08:00';
  const approval = { enabled: true, base, table, corpId, chatId, since };
  let service;
  try {
    writeFileSync(join(folder, 'portrait-acceptance.local'), 'acceptance');
    const settings = createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey } });
    settings.setMany({
      'legacy-config-v1': true,
      worker: { corpId, secret: 'fixture-only-secret-test', newFriendFeishu: { enabled: true, chatId, enabledAt: since } },
      feishu: { base, wecomTable: table, baseUrl: 'https://fixture.feishu.cn/base/' + base },
      dossier: { table, rows: {} },
      residentWeComIntake: approval,
    });
    service = await startWorkbenchServer({ dataDir: folder, clock, fetch: isolatedFetch, config: { port: 0, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey } } });
    assert.deepEqual(service.health().scheduler.timers, ['wecom-new-friend', 'intake']);
    assert.equal(clock.timers.size, 2);
    assert.equal(service.health().feishu.readOnly, true);
    await service.stop();

    settings.setMany({ residentWeComIntake: { ...approval, enabled: false } });
    service = await startWorkbenchServer({ dataDir: folder, clock, fetch: isolatedFetch, config: { port: 0, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey } } });
    assert.deepEqual(service.health().scheduler.timers, []);
    assert.equal(clock.timers.size, 0);
  } finally {
    await service?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('画像验收和存储只读时，即使配置老板飞书、简报和提醒也不启动后台写任务', async () => {
  for (const marker of ['portrait-acceptance.local', '.upgrade-3083.lock']) {
    const folder = tempRoot();
    const clock = clockFixture();
    let core;
    try {
      initializeWorkbench(folder).close();
      writeFileSync(join(folder, marker), '');
      const env = { DSH_SALES_CONFIG_KEY:fixtureConfigKey, DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER:'1',
        DSH_FEISHU_BOSS_DIRECTIVES:'1' };
      for (const key of ['DSH_BOSS_DIRECTIVES','DSH_BOSS_DAILY_BRIEF_PUSH','DSH_FEISHU_BOSS_BRAIN']) {
        env[key] = '1';
        env[key + '_EMPLOYEES'] = 'P-boss';
      }
      core = createWorkbenchCore({ dataDir:folder, clock, fetch:isolatedFetch, config:{
        syncDaemon:false, env, workerHome:folder, prepareHost:false,
        alertDeliveryServices:[{ retryPendingAlerts:assert.fail }],
        intakeMaster:{ fetchEvents:assert.fail },
        createWorkJournal:() => ({ tasks:[['journal-test', 1000, assert.fail]], health:() => ({}) }),
      } });
      await core.start();
      assert.equal(core.health().storage.status, marker === '.upgrade-3083.lock' ? 'read-only' : 'ready');
      assert.deepEqual(core.health().scheduler.timers, []);
      assert.equal(clock.timers.size, 0);
      assert.equal(core.tickFeishuBossDraftCards, null);
      assert.equal(core.tickFeishuBossDm, null);
      assert.equal(core.tickBossDailyBrief, null);
    } finally {
      await core?.stop();
      rmSync(folder, { recursive:true, force:true });
    }
  }
});

test('standalone health reports each subsystem, tracks all timers and releases the listener on stop', async () => {
  const folder = tempRoot();
  const clock = clockFixture();
  let service;
  try {
    const profile = defaultBusinessProfile();
    profile.revision = 2;
    profile.automation.autoQualityAlert = true;
    profile.quality.rules.over_promise.pauseFalsePositives = 1;
    createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey } })
      .setMany({ business_profile: profile });
    service = await startWorkbenchServer({ dataDir: folder, clock, fetch: isolatedFetch,
      config: { port: 0, publicOrigin: 'https://fixture.test', env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey, DEEPSEEK_API_KEY: 'fixture-model-key', DSH_SALES_FEISHU_APP_ID: 'cli_fixture',
        DSH_SALES_FEISHU_APP_SECRET: 'fixture-secret' } } });
    const response = await fetch(service.origin + '/healthz');
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.deepEqual(state, {
      storage: { status: 'ready' },
      scheduler: { running: true, timers: ['boss-brain-cleanup', 'office-offboarding', 'manual-customer-notices', 'manual-table-deletions', 'ai-table-fill', 'ai-table-basics', 'ai-table-sync',
        'audio-transcription', 'chat-grading', 'notifications', 'behavior-quality', 'intake', 'recording-cleanup', 'daily-upload', 'customer-analysis', 'wecom-sync', 'redline-scan', 'screenshot-cleanup'], inFlight: 0 },
      wecomSync: { status: 'unconfigured' }, feishu: { mode: 'app', login: 'unconfigured' },
      feishuBot: { mode: 'off', aiMode: 'rules', state: 'off', lastAckAt: null, failures: 0, nextReconnectAt: null, pendingReplies: 0 },
      model: { configured: true },
    });
    assert.doesNotMatch(JSON.stringify(state), /fixture-model-key|fixture-secret/);
    // The private review worker owns a separate 4s interval outside scheduler.health().
    assert.deepEqual([...clock.timers.values()].map(row => row.interval), [3600000, 60000, 15000, 15000, 60000, 120000, 120000, 2000, 60000, 15000, 15000, 5000, 60000, 60000, 10000, 15000, 300000, 3600000, 4000]);
    const storage = workbenchFor(folder);
    const customer = { id: weComCustomerId('wwFixture', 'quality-smoke'), owner, name: '冒烟客户', enteredAt: new Date(due).toISOString(), events: [] };
    storage.insertCustomer(customer);
    createBehaviorQuality({ storage, now: clock.now, profile: () => profile }).record(customer, [{
      id: 'reviewed', category: 'over_promise', severity: 'high', source: 'call',
      verdict: 'false_positive', proof: { excerpts: [] },
    }]);
    const pauses = storage.doc('behavior-quality-pauses');
    assert.equal(pauses.entries().length, 0);
    const recording = { id: 'expired-smoke', tenant: 'fixture', sha256: 'a'.repeat(64), revokedAt: '2020-01-01' };
    storage.read(db => db.prepare('INSERT INTO phone_recordings VALUES (?, ?, ?, ?, ?, ?)').run(
      recording.id, 'fixture-customer', recording.tenant, recording.sha256, recording.revokedAt, JSON.stringify(recording)));
    for (const name of ['behavior-quality', 'recording-cleanup']) {
      const timer = [...clock.timers.values()][state.scheduler.timers.indexOf(name)];
      timer.task();
      assert.equal(service.health().scheduler.inFlight, 1);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(service.health().scheduler.inFlight, 0);
      assert.equal(pauses.entries().length, 1);
      const row = storage.read(db => db.prepare('SELECT body FROM phone_recordings WHERE recording_id = ?').get(recording.id));
      assert.equal(Boolean(JSON.parse(row.body).mediaPurgedAt), name === 'recording-cleanup');
    }
    for (const timer of clock.timers.values()) timer.task();
    await service.stop();
    await service.stop();
    assert.equal(clock.timers.size, 0);
    assert.deepEqual(service.health().scheduler, { running: false, timers: [], inFlight: 0 });
    const replacement = createServer();
    try { assert.equal(await listener(replacement, Number(new URL(service.origin).port)), Number(new URL(service.origin).port)); }
    finally { await close(replacement); }
  } finally {
    await service?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('standalone command line starts from the requested JSON and logs the allocated loopback port', async () => {
  const folder = tempRoot();
  let child;
  let exited;
  try {
    const config = join(folder, 'config with spaces.json');
    writeFileSync(config, JSON.stringify({ port: 0, syncDaemon: false,
      env: { DEEPSEEK_API_KEY: '', DSH_SALES_CONFIG_KEY: fixtureConfigKey } }));
    const entry = fileURLToPath(new URL('../sales-inbox/server.mjs', import.meta.url));
    child = spawn(process.execPath, [entry, '--data-dir', folder, '--config', config], {
      stdio: 'ignore', windowsHide: true,
    });
    exited = once(child, 'exit');
    const logs = join(folder, 'logs');
    let origin;
    for (let attempt = 0; attempt < 100 && !origin && child.exitCode === null; attempt++) {
      const files = existsSync(logs) ? readdirSync(logs) : [];
      if (files.length) origin = readFileSync(join(logs, files[0]), 'utf8').match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (!origin) await delay(20);
    }
    assert.ok(origin, 'standalone CLI did not report its loopback listener');
    assert.notEqual(new URL(origin).port, '3083');
    const result = await request(origin, '/healthz');
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.text).wecomSync, { status: 'disabled' });
    child.kill();
    await exited;
    const replacement = createServer();
    try { assert.equal(await listener(replacement, Number(new URL(origin).port)), Number(new URL(origin).port)); }
    finally { await close(replacement); }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (exited) await exited;
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the Harness workbench and setup probe reuse a model key added after config migration', async () => {
  const folder = tempRoot();
  const env = { DSH_HOME: folder, DSH_SALES_CONFIG_KEY: '71'.repeat(32) };
  let app;
  let standalone;
  try {
    createWorkbenchConfig(folder, { env }).setMany({ model: {}, 'legacy-config-v1': true });
    writeFileSync(join(folder, '.credentials.yaml'), 'DEEPSEEK_API_KEY: fixture-harness-key\n');
    app = createWorkbenchCore({ dataDir: folder, config: { harnessEntry: true, env, syncDaemon: false, prepareHost: false },
      fetch: async (url, options) => {
        assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
        assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fixture-harness-key');
        assert.equal(JSON.parse(options.body).thinking.type, 'disabled');
        return Response.json({ choices: [{ message: { content: 'OK' } }] });
      } });
    assert.equal(app.health().model.configured, true);
    const result = await app.routes.get('/api/sales/setup')(routeRequest('/api/sales/setup', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'check', step: 'model' }),
    }));
    assert.equal(result.status, 200);
    const check = await result.json();
    assert.equal(check.checks[0].status, 'ok');
    assert.doesNotMatch(JSON.stringify(check), /fixture-harness-key/);
    standalone = createWorkbenchCore({ dataDir: folder, config: { env, syncDaemon: false, prepareHost: false }, fetch: isolatedFetch });
    assert.equal(standalone.health().model.configured, false);
  } finally {
    await app?.stop();
    await standalone?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('standalone gateway preserves TLS, allowed employee routes, origin policy, subnet enforcement and CSP', async () => {
  const folder = tempRoot();
  let service;
  try {
    const gateway = await configureGateway(folder);
    service = await startWorkbenchServer({ dataDir: folder, config: { port: 0, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey } },
      clock: clockFixture(), fetch: isolatedFetch });
    const page = await request(gateway.origin, '/sales/team', { headers: { 'sec-fetch-dest': 'document' } });
    assert.equal(page.status, 200);
    assert.match(page.text, /sales-login-template/);
    assert.match(page.headers['content-security-policy'], /default-src 'self'.*frame-ancestors 'none'/);
    const assets = ['/sales/team-static/sales-team.js', '/sales/team-static/workbench.js',
      '/sales/team-static/sales-team-renderer.js', '/sales/team-static/workspace.js', '/sales/team-static/workspace.css',
      '/sales/team-static/recording-worker.js', '/sales/team-static/mediabunny-1.66.8.js'];
    const worker = await request(gateway.origin, '/sales/team-static/recording-worker.js');
    assert.match(worker.headers['content-security-policy'], /script-src 'self'/);
    assert.match(worker.text, /\.\/mediabunny-1\.66\.8\.js/);
    for (const path of assets) assert.equal((await request(gateway.origin, path, { method: 'HEAD' })).status, 200);
    for (const path of ['customers', 'daily', 'chat', 'notification-status', 'wecom-status', 'wecom-connection']) {
      assert.equal((await request(gateway.origin, '/sales/team-api/' + path)).status, 401);
    }
    for (const path of ['local-wecom', 'local-wecom-onboarding', 'collection-status']) {
      assert.equal((await request(gateway.origin, '/sales/team-api/' + path, { body: {}, headers: jsonHeaders(gateway.origin) })).status, 409);
    }
    for (const path of ['wecom-start', 'wecom-confirm']) {
      assert.equal((await request(gateway.origin, '/sales/team-api/' + path, { body: {}, headers: jsonHeaders(gateway.origin) })).status, 401);
    }
    assert.equal((await request(gateway.origin, '/sales/team-api/logout', { body: {}, headers: jsonHeaders(gateway.origin) })).status, 200);
    for (const path of ['/sales/api/lead', '/api/sales/daily', '/sales/team-static/private.js', '/sales/feishu-return', '/healthz']) {
      assert.equal((await request(gateway.origin, path)).status, 404);
    }
    assert.equal((await request(gateway.origin, '/sales/team-api/feishu-start',
      { body: {}, headers: jsonHeaders('https://foreign.invalid') })).status, 403);
    assert.equal((await request(gateway.origin, '/sales/team', { localAddress: '127.0.0.2' })).status, 403);
    await service.stop();
    const released = createServer();
    try { assert.equal(await listener(released, gateway.port), gateway.port); }
    finally { await close(released); }
  } finally {
    await service?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('standalone allows only authenticated loopback sync callbacks and retires free-form transcription', async () => {
  const folder = tempRoot();
  let service;
  try {
    const secret = 'wecom-fixture-that-does-not-call-network';
    const signed = createHash('sha256').update('sales-wecom-import:' + secret).digest('hex');
    writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId: 'wwFixture', secret }));
    service = await startWorkbenchServer({ dataDir: folder, config: { port: 0, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey }, proxyToken }, fetch: isolatedFetch });
    assert.equal((await request(service.origin, '/sales/api/lead')).status, 401);
    assert.equal((await request(service.origin, '/sales/api/lead', { localAddress: '127.0.0.2', headers: { 'x-sales-pilot': signed } })).status, 403);
    assert.equal((await request(service.origin, '/sales/api/lead', { headers: { 'x-sales-pilot': signed, origin: service.origin } })).status, 401);
    assert.deepEqual(JSON.parse((await request(service.origin, '/sales/api/lead', { headers: { 'x-sales-pilot': signed } })).text), { leads: [] });
    const nonWorker = await request(service.origin, '/sales/api/lead', {
      body: { action: 'test-config' }, headers: { 'x-sales-pilot': signed, 'content-type': 'application/json' },
    });
    assert.equal(nonWorker.status, 403);
    const anonymous = await request(service.origin, '/api/sales/transcribe', { body: {} });
    assert.equal(anonymous.status, 401);
    const retired = await request(service.origin, '/api/sales/transcribe', { body: {},
      headers: { authorization: 'Bearer ' + proxyToken } });
    assert.equal(retired.status, 410);
    assert.match(JSON.parse(retired.text).error, /导入录音/);
  } finally {
    await service?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

async function harness(t, env, tools, { bossBoard = false } = {}) {
  const names = ['DSH_SALES_LAB_DATA', 'DSH_SALES_CORE_URL', 'DSH_SALES_CORE_PROXY_TOKEN',
    'DSH_SALES_PREPARE_HOST', 'DSH_SALES_WORKER_HOME', 'DSH_SALES_ARCHIVE_HOME',
    'DSH_SALES_CORE_CONFIG', 'DSH_SALES_CONFIG_KEY', 'DSH_BOSS_BOARD_CONFIG', 'DSH_BOSS_BOARD_DEPARTMENTS_JSON'];
  for (const name of names) {
    const previous = process.env[name];
    const value = name === 'DSH_SALES_CONFIG_KEY' ? fixtureConfigKey : env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const disposers = [];
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose(); });
  const registered = new Map();
  const web = new Map();
  const context = {
    effect(activate) {
      const dispose = activate();
      if (typeof dispose === 'function') disposers.push(dispose);
    },
    get: name => name === 'tools' ? tools : undefined,
    inject(_names, work) { work(this); },
    connection: {
      requestRejection: req => req.headers.cookie === 'harness_session=fixture' ? undefined : 401,
      fetch: { register: route => { registered.set(route.path, route.fetch); } },
    },
    webServer: { protocol: 'http:', register: route => {
      assert.equal(web.has(route.path), false, 'duplicate web handler for ' + route.path);
      web.set(route.path, route.handler);
      return () => web.delete(route.path);
    } },
  };
  apply(context);
  if (bossBoard) applyBossBoard(context);
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const handle = web.get(pathname) || web.get(routeFor(pathname)?.path);
    if (handle) return handle(req, res);
    res.writeHead(404);
    res.end();
  });
  const port = await listener(server);
  t.after(() => close(server));
  return { registered, origin: 'http://127.0.0.1:' + port };
}

test('plugin defaults to an in-process core and rejects caller-selected audio tool arguments', async t => {
  const folder = tempRoot();
  const executed = [];
  try {
    const { registered, origin } = await harness(t, { DSH_SALES_LAB_DATA: folder, DSH_SALES_PREPARE_HOST: '0',
      DSH_SALES_ARCHIVE_HOME: folder, DSH_SALES_WORKER_HOME: folder }, {
      get(name) { return name === 'audio_transcribe' ? {} : undefined; },
      async execute(call) { executed.push(call); return { isError: false, value: 'mock transcription' }; },
    }, { bossBoard: true });
    for (const path of [bossBoardPath, bossBoardPath + '/board', bossBoardPath + '/departments', bossSalesPath]) {
      const result = await registered.get(path)(routeRequest(path));
      assert.equal(result.status, 401);
      assert.equal((await request(origin, path, { headers: { cookie: 'harness_session=fixture' } })).status, 401);
      assert.doesNotMatch(JSON.stringify(await result.json()), /"(?:department|id)":"sales"[^}]*"status":"forbidden"/);
    }
    await assertHarnessTeamLink(origin);
    const leads = await registered.get('/api/sales/lead')(routeRequest('/api/sales/lead'));
    assert.equal((await leads.json()).transcriptionAvailable, true);
    assert.ok(readdirSync(folder).includes('workbench.sqlite'));
    const transcription = await registered.get('/api/sales/transcribe')(routeRequest('/api/sales/transcribe', {
      method: 'POST', body: JSON.stringify({ arguments: { fixture: true } }),
    }));
    assert.equal(transcription.status, 410);
    assert.match((await transcription.json()).error, /导入录音/);
    assert.equal(executed.length, 0);
  } finally {
    t.after(() => rmSync(folder, { recursive: true, force: true }));
  }
});

test('Harness proxy maps only admitted manager requests, preserves worker and session headers and handles unreachable core', async t => {
  const folder = tempRoot();
  let service;
  try {
    writeFileSync(join(folder,'sales-feishu-company.json'), JSON.stringify({tenantKey:'fixture-tenant'}));
    const storage = initializeWorkbench(folder);
    for (const id of ['employeeA', 'employeeB']) storage.insertCustomer({
      id: 'WECOM-' + createHash('sha256').update(id).digest('hex').slice(0, 24), name: id, owner: { id, name: id },
      enteredAt: '2026-11-20T10:00:00.000Z', stage: '待首联', wecom: { corpId:'wwFixture',memberId:id,externalId: 'ext-' + id }, events: [],
    });
    const secret = 'fixture-worker-secret-no-network';
    writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ secret, corpId: 'wwFixture' }));
    service = await startWorkbenchServer({ dataDir: folder, clock: clockFixture(), config: { port: 0, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey }, proxyToken, syncDaemon: false } });
    const harnessPlugin = await harness(t, { DSH_SALES_CORE_URL: service.origin, DSH_SALES_CORE_PROXY_TOKEN: proxyToken });
    await assertHarnessTeamLink(harnessPlugin.origin);
    const dailyPath = '/api/sales/daily';
    const daily = await harnessPlugin.registered.get(dailyPath)(routeRequest(dailyPath + '?actor=employeeA',
      { headers: { 'x-sales-actor': 'employeeA', authorization: 'Bearer not-the-proxy-token' } }));
    assert.equal(daily.status, 200);
    assert.deepEqual((await daily.json()).rows.map(row => row.id).sort(), ['WA-wwFixture-employeeA','WA-wwFixture-employeeB']);
    assert.equal((await request(harnessPlugin.origin, '/sales/api/config', { headers: { authorization: 'Bearer ' + proxyToken } })).status, 401);
    assert.equal((await request(harnessPlugin.origin, '/sales/api/config', { headers: { cookie: 'harness_session=fixture' } })).status, 200);
    const signature = createHash('sha256').update('sales-wecom-import:' + secret).digest('hex');
    const worker = await request(harnessPlugin.origin, '/sales/api/lead', { headers: { 'x-sales-pilot': signature } });
    assert.equal(worker.status, 200);
    assert.equal(JSON.parse(worker.text).leads.length, 2);
    const spoofed = await request(harnessPlugin.origin, '/sales/api/lead', { headers: { 'x-sales-pilot': 'invalid' } });
    assert.equal(spoofed.status, 401);
    await service.stop();
    const unavailable = await harnessPlugin.registered.get(dailyPath)(routeRequest(dailyPath));
    assert.equal(unavailable.status, 503);
    assert.match((await unavailable.json()).error, /无法连接独立销售工作台服务/);
  } finally {
    await service?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('service logger rolls by day and size, retains 14 days and truncates oversized records', () => {
  const folder = tempRoot();
  try {
    let time = due;
    const log = createServiceLogger(folder, { now: () => time, maxBytes: 100 });
    writeFileSync(join(folder, 'workbench-2026-11-06.log'), 'expired');
    writeFileSync(join(folder, 'workbench-2026-11-07.log'), 'retain');
    writeFileSync(join(folder, 'other-2026-11-06.log'), 'unrelated');
    log.log('a'.repeat(55));
    log.warn('b'.repeat(55));
    log.error('c'.repeat(200));
    assert.equal(readFileSync(join(folder, 'workbench-2026-11-20.2.log')).byteLength, 100);
    assert.deepEqual(readdirSync(folder).sort(), ['other-2026-11-06.log', 'workbench-2026-11-07.log',
      'workbench-2026-11-20.1.log', 'workbench-2026-11-20.2.log', 'workbench-2026-11-20.log'].sort());
    time += 86400000;
    log.log('next day');
    assert.ok(readdirSync(folder).includes('workbench-2026-11-21.log'));
    assert.ok(!readdirSync(folder).includes('workbench-2026-11-07.log'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('client build reproduces the committed script and works as both a Harness bundle and a team script', async () => {
  const client = buildClient();
  assert.equal(client, readFileSync(new URL('../sales-inbox/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  const { runInNewContext } = await import('node:vm');
  let harnessBundle;
  runInNewContext(client, { window: { __ModuleLoader__: { load(bundle) { harnessBundle = bundle; } } } });
  assert.equal(harnessBundle.id, 'dsh-sales-inbox');
  let teamFactory;
  runInNewContext(client, { window: { [Symbol.for('dsh-sales-inbox.team-view')]: factory => { teamFactory = factory; } } });
  assert.equal(typeof teamFactory, 'function');
});

test('the standalone customer detail opens the recording panel for the owner', async () => {
  const { runInNewContext } = await import('node:vm');
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, CrmAudioUploader };');
  runInNewContext(client, { window: { [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = { useState(value) { return [value, () => {}]; }, useEffect() {}, useRef(value) { return { current: value }; },
    Fragment: 'fragment', createElement(tag, props, ...children) { return { tag, props: props || {}, children: children.flat() }; } };
  const { CrmAudioUploader } = factory(() => react, { team: true });
  const view = CrmAudioUploader({ customerId: 'WECOM-0123456789abcdef01234567' });
  function find(node) {
    if (node?.tag === 'button' && node.children.some(c => typeof c === 'string' && c.includes('上传通话录音'))) return node;
    return node?.children?.map(find).find(Boolean);
  }
  const button = find(view);
  assert.equal(typeof button?.props.onClick, 'function');
  assert.equal(button.props.disabled, false);
});

test('Windows deployment scripts parse and accept their parameters with WhatIf', { skip: process.platform !== 'win32' }, () => {
  const folder = tempRoot();
  try {
    const config = join(folder, 'service config.json');
    writeFileSync(config, '{}');
    const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
    for (const [file, args] of [['install-service.ps1', ['-DataDir', folder, '-Config', config, '-User', 'fixture-user', '-NodePath', process.execPath]],
      ['uninstall-service.ps1', []]]) {
      const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        join(scripts, file), '-TaskName', 'DSH C2 test only', ...args, '-WhatIf'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      assert.equal(run.status, 0, run.error?.message || run.stderr);
      assert.match(run.stdout, /DSH C2 test only/);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('Feishu OAuth rejects wrong and expired state and issues the same account session as QR login', async t => {
  const folder = tempRoot();
  const clock = clockFixture();
  const app = { id: 'cli_exampletest', secret: 'fixture-application-secret' };
  const company = { tenantKey: 'tenant-fixture' };
  const profile = { open_id: 'ou_unbound_fixture', tenant_key: company.tenantKey, union_id: 'on_fixture', name: '未绑定同事' };
  const fakeCalls = [];
  let service;
  try {
    const gateway = await configureGateway(folder);
    const redirect = gateway.origin + '/sales/feishu-return';
    writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(company));
    const fetchImpl = async (url, options) => {
      const endpoint = new URL(url).pathname;
      fakeCalls.push(endpoint);
      assert.equal(new URL(url).origin, 'https://open.feishu.cn');
      if (endpoint.endsWith('/oauth/token')) {
        const { code_verifier: verifier, ...body } = JSON.parse(options.body);
        assert.deepEqual(body, { grant_type: 'authorization_code', client_id: app.id, client_secret: app.secret,
          code: 'good-code', redirect_uri: redirect });
        assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge);
        return Response.json({ code: 0, access_token: 'fake-user-token', token_type: 'Bearer' });
      }
      assert.match(endpoint, /\/user_info$/);
      assert.equal(options.headers.authorization, 'Bearer fake-user-token');
      return Response.json({ code: 0, data: profile });
    };
    let challenge;
    service = await startWorkbenchServer({ dataDir: folder, clock, fetch: fetchImpl,
      config: { port: 0, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey }, proxyToken,
        feishuOAuth: { appId: app.id, appSecret: app.secret, redirectUrl: redirect } } });
    const plugin = await harness(t, { DSH_SALES_CORE_URL: service.origin, DSH_SALES_CORE_PROXY_TOKEN: proxyToken });
    const post = (route, cookie) => request(plugin.origin, '/sales/team-api/' + route, { body: {},
      headers: { ...jsonHeaders(plugin.origin), ...(cookie ? { cookie } : {}) } });
    const begin = async () => {
      const result = await post('feishu-start');
      assert.equal(result.status, 200);
      const info = JSON.parse(result.text);
      assert.equal(info.phase, 'oauth');
      const url = new URL(info.url);
      assert.equal(url.origin, 'https://accounts.feishu.cn');
      assert.equal(url.searchParams.get('redirect_uri'), redirect);
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      challenge = url.searchParams.get('code_challenge');
      return { state: url.searchParams.get('state'), cookie: sessionCookie(result.headers['set-cookie'][0]) };
    };
    const cb = (state, code = 'good-code') => request(gateway.origin, '/sales/feishu-return?' + new URLSearchParams({ state, code }));
    const expired = await begin();
    assert.equal((await cb('forged')).status, 400);
    clock.advance(300001);
    assert.equal((await cb(expired.state)).status, 400);
    assert.equal((await post('feishu-poll', expired.cookie)).status, 410);
    assert.deepEqual(fakeCalls, []);

    const flow = await begin();
    assert.equal((await post('feishu-poll')).status, 410);
    assert.equal(JSON.parse((await post('feishu-poll', flow.cookie)).text).phase, 'oauth');
    assert.equal((await cb(flow.state)).status, 200);
    assert.equal((await cb(flow.state)).status, 400);
    const login = await post('feishu-poll', flow.cookie);
    assert.equal(login.status, 200);
    assert.equal(login.headers['set-cookie'].length, 2);
    const person = JSON.parse(login.text).person;
    assert.match(person.id, /^P-/);
    assert.equal((await post('feishu-poll', flow.cookie)).status, 410);
    const cookie = sessionCookie(login.headers['set-cookie'].find(item => item.startsWith('sales_workbench=')));
    const customers = await request(plugin.origin, '/sales/team-api/customers', { headers: { cookie } });
    assert.equal(customers.status, 200);
    assert.equal(JSON.parse(customers.text).person.id, person.id);
    const wecom = await request(gateway.origin, '/sales/team-api/wecom-status', { headers: { cookie } });
    assert.equal(wecom.status, 200);
    assert.equal(JSON.parse(wecom.text).linked, false);
    assert.equal(fakeCalls.length, 2);

    const accounts = createSalesAccounts({ file: join(folder, 'sales-accounts.json'), now: clock.now });
    const qr = createSalesFeishuLogin({ accounts, companyIdentity: () => company, getApp: async () => app,
      renderQr: async () => 'fixture', now: clock.now, async fetchImpl(url) {
        if (url.endsWith('/device_authorization')) return Response.json({ device_code: 'fixture',
          verification_uri_complete: 'https://accounts.feishu.cn/fixture' });
        if (url.endsWith('/oauth/token')) return Response.json({ code: 0, access_token: 'qr-fake-token' });
        return Response.json({ code: 0, data: profile });
      },
    });
    const initial = await qr.web(new Request(gateway.origin), 'feishu-start', true);
    clock.advance(5001);
    const cookies = sessionCookie(initial.headers.getSetCookie()[0]);
    const scan = await qr.web(new Request(gateway.origin, { headers: { cookie: cookies } }), 'feishu-poll', true);
    assert.equal(scan.status, 200);
    assert.deepEqual((await scan.json()).person, person);
    const workbench = initializeWorkbench(folder).readFile('sales-accounts.json', {});
    const sessions = workbench[person.id].sessions;
    assert.equal(sessions.length, 2);
    assert.deepEqual(sessions.map(({ method, identity }) => ({ method, identity })), Array(2).fill({
      method: 'feishu', identity: { appId: app.id, tenantKey: company.tenantKey, openId: profile.open_id },
    }));
    assert.deepEqual(sessions.map(item => Object.keys(item).sort()), Array(2).fill(['identity', 'key', 'method', 'until']));
    accounts.linkWeCom(accounts.teamSession(cookie, app.id, company.tenantKey), {
      corpId: 'wwFixture', userId: 'fixture-user', name: profile.name,
    });
    const bound = await request(plugin.origin, '/sales/team-api/customers', { headers: { cookie } });
    assert.equal(bound.status, 200);
    assert.deepEqual(JSON.parse(bound.text).person, {
      ...person, role: 'sales', feishuBound: true, capabilities: { viewTeam: false, uploadDaily: true },
    });
    assert.equal(JSON.parse(bound.text).transcriptionAvailable, true);

    profile.tenant_key = 'another-company';
    const wrong = await begin();
    assert.equal((await cb(wrong.state)).status, 403);
    assert.equal((await post('feishu-poll', wrong.cookie)).status, 403);
    assert.equal(initializeWorkbench(folder).readFile('sales-accounts.json', {})[person.id].sessions.length, 2);

    profile.tenant_key = company.tenantKey;
    const preDeparture = await begin();
    assert.equal((await cb(preDeparture.state)).status, 200);
    accounts.directory.offboard(person.id, null, 'offboarding-revoke', { source: 'feishu-event' });
    assert.equal((await request(gateway.origin, '/sales/team-api/session-info', { headers: { cookie } })).status, 401);
    const departed = await begin();
    assert.equal((await cb(departed.state)).status, 200);
    const refused = await post('feishu-poll', departed.cookie);
    assert.equal(refused.status, 403);
    assert.ok(refused.headers['set-cookie'].every(value => !value.startsWith('sales_workbench=')));
    assert.equal(initializeWorkbench(folder).readFile('sales-accounts.json', {})[person.id], undefined);
    accounts.directory.restoreEmployment(person.id, 'feishu-event');
    assert.equal((await post('feishu-poll', preDeparture.cookie)).status, 403);
    const fresh = await begin();
    assert.equal((await cb(fresh.state)).status, 200);
    assert.equal((await post('feishu-poll', fresh.cookie)).status, 200);
  } finally {
    await service?.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the daemon reuses its PID, restarts once and stops its owned worker', async () => {
  const folder = tempRoot();
  const script = join(folder, 'fake-worker.mjs');
  writeFileSync(script, `
    import { writeFileSync } from 'node:fs';
    process.on('disconnect', () => process.exit(0));
    writeFileSync('worker-ready-' + process.pid, JSON.stringify(process.argv.slice(2)));
  `);
  const readConfig = () => ({ corpId: 'wwFixture', secret: 'fake-sync-secret-long-enough' });
  const daemon = createWeComDaemon({ home: folder, script, readConfig, logger, port: () => 49151 });
  async function ready(pid) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (readdirSync(folder).includes('worker-ready-' + pid)) return;
      await delay(20);
    }
    assert.fail('fixture sync worker did not start');
  }
  try {
    const first = daemon.start();
    await ready(first.pid);
    assert.deepEqual(JSON.parse(readFileSync(join(folder, 'worker-ready-' + first.pid), 'utf8')).slice(-2), ['--workbench-port', '49151']);
    assert.deepEqual(daemon.ensure(), { running: true, pid: first.pid, started: false });
    assert.deepEqual(daemon.health(), { status: 'running' });
    const [second, concurrent] = await Promise.all([daemon.restart(), daemon.restart()]);
    assert.equal(second.pid, concurrent.pid);
    assert.notEqual(second.pid, first.pid);
    await ready(second.pid);
    await daemon.stop();
    assert.deepEqual(daemon.health(), { status: 'stopped' });
    assert.ok(!readdirSync(folder).includes('wecom-sync.pid'));
  } finally {
    await daemon.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('standalone gateway serves Boss Board with scoped team cookies while Harness proxy uses protected loopback endpoints', async t => {
  const folder = tempRoot();
  let service;
  t.after(async () => { await service?.stop(); rmSync(folder, { recursive: true, force: true }); });
  const gateway = await configureGateway(folder);
  const tenant = { tenantKey: 'boss-gateway-fixture' };
  const appId = 'cli_boss_gateway';
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(tenant));
  const office = { employeeRoles: {} };
  service = await startWorkbenchServer({ dataDir: folder, fetch: isolatedFetch, clock: clockFixture(), config: {
    port: 0, cloud: true, proxyToken, office, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey },
    createFeishuLogin: () => ({ teamAppId: () => appId }),
  } });
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now: () => due });
  async function cookie(role) {
    const login = () => accounts.loginCompanyFeishu({ appId, tenantKey: tenant.tenantKey, openId: 'ou_' + role, name: role }, tenant, true);
    const { person } = await login().json();
    if (role === 'boss' || role === 'hr_admin') office.employeeRoles[person.id] = { boss: role === 'boss' ? 'boss' : 'hr' };
    storage.transaction(() => storage.read(db => db.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)')
      .run(person.id, JSON.stringify([role]), '["sales"]')));
    return sessionCookie(login().headers.get('set-cookie'));
  }
  const paths = [bossBoardPath, bossBoardPath + '/board', bossBoardPath + '/departments', bossSalesPath];
  assert.equal((await request(gateway.origin, '/boss-board')).status, 401);
  assert.equal((await request(gateway.origin, '/boss-board-static/web-entry.js')).status, 200);
  const bossCookie = await cookie('boss');
  const sellerCookie = await cookie('sales_rep');
  const hrCookie = await cookie('hr_admin');
  assert.equal((await request(gateway.origin, '/boss-board', { headers: { cookie: sellerCookie } })).status, 403);
  assert.equal((await request(gateway.origin, '/boss-board', { headers: { cookie: bossCookie } })).status, 200);
  for (const path of paths) {
    assert.equal((await request(gateway.origin, path)).status, 401);
    assert.equal((await request(gateway.origin, path, { headers: { cookie: sellerCookie } })).status, 403);
    assert.equal((await request(gateway.origin, path, { headers: { cookie: bossCookie } })).status, 200);
    assert.equal((await request(service.origin, path, { headers: { cookie: bossCookie } })).status,
      [bossBoardPath, bossSalesPath].includes(path) ? 200 : 404);
  }
  for (const name of ['', '/board', '/departments', '/departments/sales']) {
    const path = '/internal/boss-board/harness/v1' + name;
    assert.equal((await request(service.origin, path)).status, 401);
    assert.equal((await request(service.origin, path, { headers: { authorization: 'Bearer ' + proxyToken } })).status, 401);
    assert.equal((await request(service.origin, path, { headers: { authorization: 'Bearer ' + proxyToken, cookie: bossCookie } })).status, 200);
    assert.equal((await request(gateway.origin, path, { headers: { authorization: 'Bearer ' + proxyToken } })).status, 404);
  }
  const proxy = await harness(t, { DSH_SALES_CORE_URL: service.origin, DSH_SALES_CORE_PROXY_TOKEN: proxyToken },
    undefined, { bossBoard: true });
  assert.equal((await request(proxy.origin, paths[0], { headers: { authorization: 'Bearer ' + proxyToken } })).status, 401);
  assert.equal((await request(proxy.origin, paths[0], { headers: { cookie: 'harness_session=fixture' } })).status, 401);
  assert.equal((await request(proxy.origin, paths[0], { headers: { cookie: 'harness_session=fixture; ' + bossCookie } })).status, 200);
  const addressed = await request(proxy.origin, bossSalesPath, { headers: { cookie: hrCookie } });
  assert.equal(addressed.status, 403);
  assert.equal(JSON.parse(addressed.text).code, 'PLUGIN_DENIED');
  for (const path of paths) {
    assert.equal((await proxy.registered.get(path)(routeRequest(path + '?range=week'))).status, 401);
    assert.equal((await proxy.registered.get(path)(routeRequest(path + '?range=week', { headers: { cookie: bossCookie } }))).status, 200);
  }
  await service.stop();
  assert.equal((await proxy.registered.get(paths[0])(routeRequest(paths[0]))).status, 503);
});

test('reverseProxy authenticates CIDR and canonical client IP before login and collector pairing rate limits', async t => {
  const folder = tempRoot();
  let service;
  t.after(async () => { await service?.stop(); rmSync(folder, { recursive: true, force: true }); });
  const reserved = createServer();
  const port = await listener(reserved);
  await close(reserved);
  const upstream = 'http://127.0.0.1:' + port;
  const origin = 'https://office.example';
  const secret = 'reverse_proxy_fixture_secret_123456789';
  const reverseProxy = { trustedCidrs: ['127.0.0.1/32'], clientIpHeader: 'X-Sales-Client-IP',
    authHeader: 'X-Sales-Proxy-Auth', authSecret: secret };
  const gateway = { origin, port, reverseProxy };
  assert.equal(readSalesGateway({ ...gateway, reverseProxy: { ...reverseProxy, trustedCidrs: ['0.0.0.0/0'] } }), null);
  assert.equal(readSalesGateway({ ...gateway, reverseProxy: { ...reverseProxy, trustedCidrs: ['not-ip/32'] } }), null);
  assert.equal(normalizeClientIp('::ffff:192.0.2.9'), '192.0.2.9');
  assert.equal(normalizeClientIp('::ffff:c000:209'), '192.0.2.9');
  assert.equal(normalizeClientIp('192.0.2.9, 192.0.2.10'), null);
  service = await startWorkbenchServer({ dataDir: folder, clock: clockFixture(), fetch: isolatedFetch,
    config: { port: 0, cloud: true, gateway, env: { DSH_SALES_CONFIG_KEY: fixtureConfigKey },
      createFeishuLogin: () => ({ teamAppId: () => 'cli_fixture', web: () => new Response('{}', { headers: {
        'content-type': 'application/json', 'set-cookie': 'sales_workbench=' + 'a'.repeat(32) + '; Path=/; HttpOnly; SameSite=Strict',
      } }) }),
    } });
  const head = (ip, extra = {}) => ({ host: 'office.example', ...jsonHeaders(origin),
    'x-sales-client-ip': ip, 'x-sales-proxy-auth': secret, ...extra });
  const login = (ip, extra, localAddress) => request(upstream, '/sales/team-api/feishu-start', { body: {}, headers: head(ip, extra), localAddress });
  assert.equal((await login('192.0.2.9', { 'x-sales-proxy-auth': 'wrong' })).status, 403);
  assert.equal((await login('192.0.2.9, 192.0.2.8')).status, 403);
  assert.equal((await login(['192.0.2.9', '192.0.2.8'])).status, 403);
  assert.equal((await login('192.0.2.9', {}, '127.0.0.2')).status, 403);
  const response = await login('192.0.2.9');
  assert.equal(response.status, 200);
  assert.match(response.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Secure/);
  for (let i = 0; i < 11; i++) assert.notEqual((await login('::ffff:192.0.2.9')).status, 429);
  assert.equal((await login('192.0.2.9', { 'x-forwarded-for': '192.0.2.8', 'cf-connecting-ip': '192.0.2.8' })).status, 429);
  assert.notEqual((await login('192.0.2.8')).status, 429);
  const pair = (ip, i) => request(upstream, '/sales/team-api/collector-device', {
    body: { action: 'begin', nonce: String(i).padStart(43, 'a'), name: 'Fixture computer' }, headers: head(ip),
  });
  const retired = await pair('192.0.2.9', 1);
  assert.equal(retired.status, 409);
  assert.equal(JSON.parse(retired.text).code, 'COLLECTOR_DISABLED');
  assert.equal((await request(upstream, '/api/hr/test', { headers: head('192.0.2.8') })).status, 404);
});
