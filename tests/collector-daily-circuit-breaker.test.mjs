import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createCollectionSchedule, scheduledTimestamp } from '../sales-inbox/collector/schedule.mjs';
import { createCollectorAssistant } from '../sales-inbox/collector/assistant.mjs';
import { collectorDeviceProtocolVersion as collectorProtocolVersion, collectorProtocolVersion as payloadVersion, normalInterval, normalizeCollectorSettings } from '../sales-inbox/collector/protocol.mjs';
import { archiveFailureCode, createArchiveRuntime } from '../sales-inbox/collector/archive-runtime.mjs';
import { createAutomaticCollection, createCollectionLock } from '../sales-inbox/collector/automatic-collection.mjs';
import { collectionFreshness } from '../sales-inbox/employee-collection-status.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { createFeishuNotify } from '../sales-inbox/feishu-notify.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';
import { fixtureOwn, fixtureSource, syntheticArchive } from './archive-fixture.mjs';

const origin = 'https://collector.example.test';
const corpId = 'wwCircuitTest';
const tenantKey = 'tenant-circuit';
const sha = value => createHash('sha256').update(value).digest('hex');

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'daily-circuit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function appFixture(t, initialAt = Date.parse('2026-11-28T10:00:00+08:00')) {
  const folder = tempDir(t);
  let at = initialAt;
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  writeFileSync(join(folder, 'sales-team-access.json'), JSON.stringify({ origin, port: 3443 }));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({
    corpId,
    secret: 'synthetic-secret-with-enough-characters',
    notify: { enabled: true, channel: 'feishu', feishu: { chatId: 'oc_notice' }, enabledAt: '2026-11-27T09:00:00+08:00' },
  }));
  writeFileSync(join(folder, 'wecom-sync.state.json'), JSON.stringify({ baselineDone: true, backfillDone: '2026-11-27T09:00:00+08:00', seen: {} }));
  const releaseDir = join(folder, 'collector-release');
  mkdirSync(releaseDir);
  const archive = Buffer.from('synthetic archive component');
  const zip = makeCollectorPackage({ version: '1.0.0', archive, archiveHash: sha(archive), node: Buffer.from('node'), nodeLicense: Buffer.from('lic') });
  writeFileSync(join(releaseDir, 'collector-1.0.0.zip'), zip);
  writeFileSync(join(releaseDir, 'release.json'), JSON.stringify({ version: '1.0.0', sha256: sha(zip) }));
  let accounts;
  const core = createWorkbenchCore({
    dataDir: folder,
    clock: { now: () => at },
    fetch: () => assert.fail('unexpected external fetch'),
    config: {
      workerHome: folder, archiveHome: folder, prepareHost: false, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: randomBytes(32).toString('hex') },
      createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => 'cli_fixture' }; },
    },
  });
  t.after(() => core.stop());
  const storage = workbenchFor(folder);
  const route = core.routes.get('/sales/team-api');
  const request = (endpoint, { user, token, body } = {}) => route(new Request(origin + '/sales/team-api/' + endpoint, {
    headers: { ...(user ? { cookie: user.cookie } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json', origin },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }));
  function login(key, name, admin = false, linked = true) {
    const ident = { appId: 'cli_fixture', openId: key, name, tenantKey };
    const res = accounts.loginCompanyFeishu(ident, { tenantKey }, false);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, ident.appId, tenantKey);
    if (linked) accounts.linkWeCom(session, { corpId, userId: key, name }, 'verified');
    if (admin) accounts.setTeamOwner(session.person.id, ident.appId, tenantKey);
    return { cookie, person: session.person, userId: key };
  }
  async function pair(user, name) {
    const res = await request('collector', { user, body: { action: 'download' } });
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    const { pairingCode } = JSON.parse(/\{"origin":"[^"]+","pairingCode":"[^"]+"\}/.exec(text)[0]);
    const secret = randomBytes(32).toString('base64url');
    const { id } = await (await request('collector-device', { body: { action: 'begin', collectorProtocolVersion, code: pairingCode, nonce: secret, name } })).json();
    assert.equal((await request('collector', { user, body: { action: 'pair', id } })).status, 200);
    const { token } = await (await request('collector-device', { body: { action: 'claim', collectorProtocolVersion, id, nonce: secret } })).json();
    return { id, token };
  }
  return { core, folder, storage, request, login, pair, now: () => at, setNow(v) { at = v; }, advance(ms) { at += ms; } };
}

test('default collector policy is daily_once at 18:30 with first-response broadcasts disabled', async t => {
  const cfg = normalizeCollectorSettings({});
  assert.equal(cfg.mode, 'daily_once');
  assert.equal(cfg.dailyAt, '18:30');
  assert.equal(cfg.firstResponseAlerts, false);
  assert.equal(cfg.followupResponseAlerts, false);

  const app = appFixture(t);
  const seller = app.login('seller1', '销售一');
  const id = weComCustomerId(corpId, 'ext-1');
  app.storage.insertCustomer({ id, owner: seller.person, name: '新客', stage: '待首联', enteredAt: new Date(app.now()).toISOString(), wecom: { corpId, externalId: 'ext-1', name: '新客' } });
  const { token } = await app.pair(seller, 'PC-1');
  const pol = await (await app.request('collector-device', { token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal(pol.mode, 'daily_once');
  assert.equal(pol.dailyAt, '18:30');
  assert.equal(pol.interval, normalInterval);
  assert.equal(pol.circuitOpen, false);
  const old = await (await app.request('collector-device', { token, body: { action: 'policy', collectorProtocolVersion: 2 } })).json();
  assert.equal(old.backfill, false);
  assert.equal(old.code, 'COLLECTOR_UPGRADE_REQUIRED');
  assert.equal((await app.request('local-wecom-onboarding', { user: seller })).status, 426);
  assert.equal((await app.request('local-wecom-onboarding?collectorPolicyVersion=' + collectorProtocolVersion, { user: seller })).status, 200);

  // Daytime freshness in daily_once mode is NOT falsely stale before 20:00
  const freshDaytime = collectionFreshness({ lastSuccessAt: Date.parse('2026-11-27T18:31:00+08:00') }, Date.parse('2026-11-28T15:00:00+08:00'), undefined, cfg);
  assert.equal(freshDaytime.freshness, 'fresh');
  const staleAfterGrace = collectionFreshness({ lastSuccessAt: Date.parse('2026-11-27T18:31:00+08:00') }, Date.parse('2026-11-28T20:05:00+08:00'), undefined, cfg);
  assert.equal(staleAfterGrace.freshness, 'stale');
});

test('daily_once schedule collects once at 18:30, skips daytime, retries failed upload, and catches up missed day', async () => {
  let at = Date.parse('2026-11-28T14:00:00+08:00');
  let state = { initialSyncDone: true, lastCompletedDay: '2026-11-27', pendingUploadRetry: false, uploadRetries: 0 };
  const runs = [];
  let nextOutcome = { outcome: 'success', reason: '' };
  const schedule = createCollectionSchedule({
    policy: async () => ({ mode: 'daily_once', dailyAt: '18:30', catchupMissedDay: true, circuitOpen: false }),
    now: () => at,
    jitterMs: 0,
    getState: () => state,
    setState: next => { state = next; },
    unavailable: () => assert.fail('unexpected unavailable'),
    collect: async () => { runs.push(at); return nextOutcome; },
  });

  // Before 18:30 -> must not collect
  await schedule.run();
  assert.equal(runs.length, 0);
  assert.equal(schedule.nextDue, scheduledTimestamp('2026-11-28', '18:30', 0));

  // At 18:30 -> first attempt hits upload-failed -> schedules 2 min upload retry
  at = Date.parse('2026-11-28T18:30:00+08:00');
  nextOutcome = { outcome: 'failed', reason: 'upload-failed' };
  await schedule.run();
  assert.equal(runs.length, 1);
  assert.equal(state.pendingUploadRetry, true);

  // 2 min later -> retries and succeeds -> marks 2026-11-28 done
  at += 2 * 60000;
  nextOutcome = { outcome: 'success', reason: '' };
  await schedule.run();
  assert.equal(runs.length, 2);
  assert.equal(state.lastCompletedDay, '2026-11-28');
  assert.equal(state.pendingUploadRetry, false);

  // 19:00 same day -> already completed today -> must NOT run again
  at = Date.parse('2026-11-28T19:00:00+08:00');
  await schedule.run();
  assert.equal(runs.length, 2);

  // Skip 2026-11-29 (PC off) -> 2026-11-30 09:00 -> catches up missed 2026-11-29 once
  at = Date.parse('2026-11-30T09:00:00+08:00');
  await schedule.run();
  assert.equal(runs.length, 3);
  assert.equal(state.lastCompletedDay, '2026-11-29');

  // Same morning 10:00 -> already caught up -> waits for 2026-11-30 18:30
  at = Date.parse('2026-11-30T10:00:00+08:00');
  await schedule.run();
  assert.equal(runs.length, 3);
});

test('first install records its business day and a restarted assistant can catch up the missed evening', async () => {
  let at = Date.parse('2026-11-28T10:00:00+08:00');
  let state;
  let runs = 0;
  const start = () => createCollectionSchedule({
    now: () => at,
    policy: async () => ({ mode: 'daily_once', dailyAt: '18:30' }),
    getState: () => state, setState: next => { state = next; },
    collect: async () => { runs++; return { outcome: 'success' }; },
  });
  await start().run();
  assert.equal(state.lastKnownDay, '2026-11-28');
  assert.equal(state.lastCompletedDay, '');
  at = Date.parse('2026-11-29T09:00:00+08:00');
  await start().run();
  assert.equal(runs, 2);
  assert.equal(state.lastCompletedDay, '2026-11-28');
});

test('initial failures back off across restarts, including exceptions, and manual or cloud retries restart the sequence', async () => {
  let at = Date.parse('2026-11-28T10:00:00+08:00');
  let state = { initialSyncDone: false, retryAfter: at + 1_800_000 }; // old version
  let cloud = false;
  let runs = 0;
  let result = { outcome: 'skipped', reason: 'wecom-closed' };
  const start = () => createCollectionSchedule({
    now: () => at, getState: () => state, setState: next => { state = next; },
    policy: async () => ({ firstState: 'new', mode: 'daily_once', syncNow: cloud }),
    collect: async () => { runs++; if (result instanceof Error) throw result; return result; },
  });
  for (const delay of [20, 45, 90, 180, 300, 600, 600]) {
    const before = runs;
    const helper = start();
    await helper.run();
    assert.equal(runs, before + 1);
    assert.equal(helper.nextDue, at + delay * 1000);
    at = helper.nextDue - 1;
    await start().run();
    assert.equal(runs, before + 1);
    at++;
    result = { outcome: 'failed', reason: 'archive-start-failed' };
  }
  at -= 1000;
  result = new Error('checkpoint unavailable');
  await assert.rejects(start().run(true), /checkpoint/);
  assert.equal(state.retryAfter, at + 20_000);
  assert.equal(state.initialRetryCount, 1);
  cloud = true;
  result = { outcome: 'failed', reason: 'upload-failed' };
  await start().run();
  assert.equal(state.initialRetryCount, 1);
  result = { outcome: 'success', dailyReady: true };
  await start().run();
  assert.equal(state.initialSyncDone, true);
  assert.equal(state.initialRetryCount, 0);
  assert.equal(state.retryAfter, 0);
});

test('23:30 runs inside its cross-midnight window and a persisted cooldown survives a restart', async () => {
  let at = Date.parse('2026-11-28T23:30:00+08:00');
  let state = { initialSyncDone: true, lastCompletedDay: '2026-11-27' };
  let runs = 0;
  let result = { outcome: 'failed', reason: 'upload-failed' };
  const start = () => createCollectionSchedule({
    now: () => at,
    policy: async () => ({ mode: 'daily_once', dailyAt: '23:30', catchupMissedDay: false }),
    getState: () => state, setState: next => { state = next; },
    collect: async () => { runs++; return result; },
  });
  await start().run();
  assert.equal(runs, 1);
  at += 15000;
  const uploadRetry = start();
  await uploadRetry.run();
  assert.equal(runs, 1);
  assert.equal(uploadRetry.nextDue, state.retryAfter);
  at = state.retryAfter;
  result = { outcome: 'failed', reason: 'collect-failed' };
  await uploadRetry.run();
  assert.equal(runs, 2);
  assert.equal(state.retryAfter, Date.parse('2026-11-29T23:30:00+08:00'));
  at = Date.parse('2026-11-29T00:15:00+08:00');
  await start().run();
  assert.equal(runs, 2);
  state.retryAfter = 0;
  result = { outcome: 'success' };
  await start().run();
  assert.equal(runs, 3);
  assert.equal(state.lastCompletedDay, '2026-11-28');
});

test('local circuit breaker stops archive immediately, trips on WeCom version update or HTTP reject, and recovers after admin reset', async t => {
  const app = appFixture(t, Date.parse('2026-11-28T18:30:00+08:00'));
  const seller = app.login('seller-cb', '测试销售');
  const admin = app.login('admin-cb', '管理员', true);
  const { id: deviceId, token } = await app.pair(seller, 'SALES-PC');
  const archive = syntheticArchive(t);
  archive.message('m1');
  archive.message('m2', { direction: 'outgoing', from: fixtureOwn, at: '2026-11-28T18:01:00+08:00' });

  let wecomVersion = '4.1.30.6000';
  let rejectReport = true;
  let stopCalls = 0;
  let collectCalls = 0;
  const device = { origin, token, installation: 'inst-cb', lastWeComVersion: '4.1.30.6000', scheduleState: { initialSyncDone: true, lastCompletedDay: '2026-11-27' } };
  const agent = createCollectorAssistant({
    root: archive.folder, archiveHome: archive.archiveHome, device, version: '1.0.0',
    storage: { write: async () => {} }, now: () => app.now() + 60 * 60000, jitterMs: 0, log: () => {},
    checkClient: async () => ({ running: true, loggedIn: true }),
    checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    readWeComVersion: async () => wecomVersion,
    stopArchive: async () => { stopCalls++; },
    async collect() {
      collectCalls++;
      archive.collected('batch-' + collectCalls, new Date(app.now()).toISOString());
    },
    fetchImpl: (url, init) => {
      if (init.body && JSON.parse(init.body).state === 'circuit-open' && rejectReport) throw new Error('fixture network unavailable');
      return app.core.routes.get('/sales/team-api')(new Request(url, init));
    },
  });

  // A version change trips before reading and the failed report survives until a policy poll.
  wecomVersion = '4.1.32.6005';
  await agent.tick(true);
  assert.equal(agent.status, 'circuit-open');
  assert.equal(device.circuitBreaker?.tripped, true);
  assert.equal(device.circuitBreaker?.reason, 'wecom-version-changed');
  assert.equal(device.circuitBreaker?.wecomVersion, '4.1.32.6005');
  assert.ok(stopCalls >= 1, 'archive must be terminated on circuit trip');
  assert.equal(collectCalls, 0);
  assert.equal(device.circuitBreaker.reported, false);
  assert.equal((await (await app.request('collector', { user: admin })).json()).trippedDevices.length, 0);
  rejectReport = false;
  await agent.heartbeat();
  assert.equal(device.circuitBreaker.reported, true);
  const listing = await (await app.request('collector', { user: admin })).json();
  assert.equal(listing.canManageCircuit, true);
  assert.equal(listing.trippedDevices[0].circuitBreaker.trippedAt, app.now());
  assert.ok(device.circuitBreaker.trippedAt > app.now());

  // Subsequent ticks must NEVER call collect again while circuit is open
  const before = collectCalls;
  await agent.tick();
  await agent.tick(true);
  assert.equal(collectCalls, before);

  // Server refuses manual request-sync while tripped
  const syncRes = await app.request('collector', { user: seller, body: { action: 'request-sync', id: deviceId } });
  assert.equal(syncRes.status, 409);

  const ownReset = await app.request('collector', { user: seller, body: { action: 'reset-circuit', id: deviceId } });
  assert.equal(ownReset.status, 403);
  app.advance(5000);
  const resetRes = await app.request('collector', { user: admin, body: { action: 'reset-circuit', id: deviceId } });
  assert.equal(resetRes.status, 200);
  await agent.heartbeat();
  assert.equal(device.circuitBreaker, undefined);
  assert.equal(device.lastWeComVersion, wecomVersion);
});

test('startup failures reach disk, server and admin without counting toward the circuit; incompatible still trips immediately', async t => {
  const app = appFixture(t);
  const seller = app.login('seller-start', '销售');
  const admin = app.login('admin-start', '管理员', true);
  const { id, token } = await app.pair(seller, 'NEW-PC');
  const archive = syntheticArchive(t);
  const records = app.storage.doc('collector-devices');
  const device = { origin, token, installation: 'fixture-start', consecutiveCollectFailures: 0 };
  let code;
  const diagnostic = '采集组件启动后立即退出（退出码 17）。启动日志：server_prepare_started';
  const reports = [];
  const agent = createCollectorAssistant({
    root: archive.folder, archiveHome: archive.archiveHome, device, version: '1.3.3',
    storage: { write: async () => {} }, now: app.now, jitterMs: 0, log: () => {},
    checkClient: async () => ({ running: true, loggedIn: true }),
    checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    async collect() { throw Object.assign(new Error(diagnostic), { code }); },
    fetchImpl(url, init) {
      const body = JSON.parse(init.body);
      if (body.action === 'report') reports.push(body);
      return app.core.routes.get('/sales/team-api')(new Request(url, init));
    },
  });
  for (code of ['ARCHIVE_START_FAILED', 'ARCHIVE_START_FAILED', 'ARCHIVE_PORT_IN_USE']) {
    await agent.tick(true);
    assert.equal(device.consecutiveCollectFailures, 0);
    assert.equal(device.circuitBreaker, undefined);
    assert.equal(agent.status, 'archive-start-failed');
    const status = JSON.parse(readFileSync(join(archive.folder, 'status.json'), 'utf8'));
    assert.equal(status.label, '采集组件未启动');
    assert.equal(status.detail, diagnostic);
    assert.ok(status.guide.includes(diagnostic));
    assert.equal(reports.at(-1).state, 'archive-start-failed');
    assert.equal(reports.at(-1).detail, diagnostic);
    assert.deepEqual(records.get(id).lastFailure, { state: 'archive-start-failed', detail: diagnostic, at: app.now() });
  }
  const view = async user => (await app.request('collector', { user })).json();
  const employee = await view(seller);
  assert.equal(employee.devices[0].state, 'archive-start-failed');
  assert.ok(employee.devices[0].guide.includes(diagnostic));
  assert.equal(employee.startupFailedDevices, undefined);
  const manager = await view(admin);
  assert.equal(manager.startupFailedDevices[0].id, id);
  assert.ok(manager.startupFailedDevices[0].guide.includes(diagnostic));
  assert.deepEqual(manager.trippedDevices, []);

  code = 'INCOMPATIBLE';
  await agent.tick(true);
  assert.equal(agent.status, 'circuit-open');
  assert.equal(device.circuitBreaker.reason, 'incompatible');
  assert.equal(records.get(id).circuitBreaker.reason, 'incompatible');
});

test('startup detail is optional, bounded on intake and cleared by a verified ok report', async t => {
  const app = appFixture(t);
  const seller = app.login('seller-diagnostic', '销售');
  const { id, token } = await app.pair(seller, 'PC');
  const post = (action, body) => app.request('collector-device', { token, body: { action, collectorProtocolVersion, ...body } });
  const report = fields => post('report', { state: 'archive-start-failed', uploaded: 0, pendingClaim: 0, ...fields });
  const row = () => app.storage.doc('collector-devices').get(id);
  assert.equal((await report({})).status, 200);
  assert.equal(row().lastFailure.detail, '');
  assert.equal((await report({ detail: 5 })).status, 400);
  assert.equal((await report({ detail: '测'.repeat(300) })).status, 200);
  assert.equal(row().lastFailure.detail, '测'.repeat(240));
  assert.equal((await report({ state: 'ok' })).status, 403);
  assert.ok(row().lastFailure);
  const source = sha('pc');
  const verified = await post('verify', { source, observed: { userId: seller.userId }, archiveCutoffAt: app.now() });
  assert.equal(verified.status, 200);
  const { firstBackfill } = await verified.json();
  assert.equal((await post('onboard', { payload: { action: 'confirm', collectorProtocolVersion: payloadVersion, source } })).status, 200);
  assert.equal((await report({ state: 'ok', firstBackfill: { ...firstBackfill, receiptId: randomUUID() }, evidenceCutoffAt: firstBackfill.cutoff })).status, 200);
  assert.equal(row().state, 'ok');
  assert.equal(row().lastFailure, undefined);
});

test('two tripped devices trigger global company circuit breaker, Feishu alert, and Boss Board danger alert', async t => {
  const app = appFixture(t, Date.parse('2026-11-28T18:35:00+08:00'));
  const boss = app.login('boss-cb', '老板', true);
  const s1 = app.login('sales-a', '销售A');
  const s2 = app.login('sales-b', '销售B');
  const s3 = app.login('sales-c', '销售C');
  const d1 = await app.pair(s1, 'PC-A');
  const d2 = await app.pair(s2, 'PC-B');
  const d3 = await app.pair(s3, 'PC-C');

  // Device 1 & Device 2 report circuit-open
  for (const d of [d1, d2]) {
    const res = await app.request('collector-device', {
      token: d.token,
      body: {
        action: 'report', collectorProtocolVersion, state: 'circuit-open', uploaded: 0, pendingClaim: 0,
        wecomVersion: '4.1.33.0001',
        circuitBreaker: { tripped: true, reason: 'incompatible', detail: '企微更新至 4.1.33.0001 导致采集失败', wecomVersion: '4.1.33.0001', trippedAt: app.now() },
      },
    });
    assert.equal(res.status, 200);
  }

  // Device 3 (healthy) immediately gets global circuitOpen=true from policy!
  const pol3 = await (await app.request('collector-device', { token: d3.token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal(pol3.circuitOpen, true);
  assert.match(pol3.circuitReason, /全局熔断/);

  // Boss Board system radar shows danger circuit-breaker alert
  const boardRes = await app.core.bossBoardHost.readSalesBoard({
    range: 'today', timezone: 'Asia/Shanghai', asOf: new Date(app.now()).toISOString(),
  }, app.core.bossBoardHost.harnessBossActor());
  const alert = boardRes.alerts.find(a => a.alertKind === 'circuit-open' && !a.personId);
  assert.equal(alert.severity, 'danger');
  assert.equal(alert.at, new Date(app.now()).toISOString());
  assert.ok(alert.id);
  assert.equal(boardRes.status, 'delayed');
  assert.equal(boardRes.members.find(row => row.personId === s3.person.id).circuitOpen, true);
  assert.ok(Object.hasOwn(boardRes.members[0], 'freshness'));

  // Notifications: daily_once skips first-response broadcasts AND enqueues collector-circuit-open alert!
  const sent = [];
  const folder = tempDir(t);
  const notifier = createNotifications({
    folder,
    now: app.now,
    readConfig: () => ({ corpId, notify: { enabled: true, channel: 'feishu', feishu: { chatId: 'oc_notice' }, enabledAt: '2026-11-27T09:00:00+08:00' } }),
    loadLeads: () => [{ id: 'L1', name: '客户1', enteredAt: '2026-11-28T10:00:00+08:00', owner: { id: s1.person.id, name: '销售A' }, wecom: { corpId, externalId: 'e1' }, events: [] }],
    peopleFor: () => [s1.person],
    firstResponse: { snapshot: () => new Map([['L1', { state: 'waiting', enteredAt: '2026-11-28T10:00:00+08:00', batch: 'b1' }]]) },
    followupResponse: { snapshot: () => new Map([['L1', { state: 'waiting', roundId: 'r1', since: '2026-11-28T10:05:00+08:00' }]]) },
    collectorCircuitAlerts: () => [{ id: 'global:1', scope: 'global', detail: '全公司熔断测试', wecomVersion: '4.1.33.0001', trippedAt: app.now() }],
    recipients: { admins: () => [boss.person.id], forLead: () => s1.person.id, toWeCom: () => '', canReceiveCustomer: () => true },
    feishu: { configured: () => true, appId: () => 'cli_x', async resolveGroupMentions() { return new Map(); }, async send(row) { sent.push(row); return 'om_' + sent.length; }, update: async () => {} },
  });
  await notifier.tick();
  assert.ok(!sent.some(row => row.type.startsWith('first-response') || row.type.startsWith('followup-response')), 'must NOT send first/followup response alerts in daily_once mode');
  assert.ok(sent.some(row => row.type === 'collector-circuit-open'), 'must send collector-circuit-open Feishu alert');

  // Boss resets global circuit breaker -> Device 3 policy unlocks!
  const sellerView = await (await app.request('collector', { user: s1 })).json();
  assert.equal(sellerView.canManageCircuit, false);
  assert.equal(sellerView.trippedDevices, undefined);
  assert.equal((await app.request('collector', { user: s1, body: { action: 'reset-circuit', global: true } })).status, 403);
  app.advance(5000);
  const resetGlobal = await app.request('collector', { user: boss, body: { action: 'reset-circuit', global: true } });
  assert.equal(resetGlobal.status, 200);
  const { trippedDevices } = await resetGlobal.json();
  assert.deepEqual(new Set(trippedDevices.map(row => row.id)), new Set([d1.id, d2.id]));
  assert.equal(trippedDevices.find(row => row.id === d2.id).personName, '销售B');
  const globalBreaker = app.storage.doc('collector-circuit-breaker').get(tenantKey);
  assert.equal(globalBreaker.resetBy, boss.person.id);
  assert.equal(globalBreaker.resetAt, app.now());
  const pol3After = await (await app.request('collector-device', { token: d3.token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal(pol3After.circuitOpen, false);
  assert.ok(pol3After.circuitResetSeq > pol3.circuitResetSeq);
  const polAfter = async token => (await app.request('collector-device', { token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal((await polAfter(d1.token)).circuitOpen, true);
  assert.equal((await polAfter(d2.token)).circuitOpen, true);
  assert.equal((await app.request('collector', { user: boss, body: { action: 'reset-circuit', id: d1.id } })).status, 200);
  const resetDevice = await polAfter(d1.token);
  assert.equal(resetDevice.circuitOpen, false);
  assert.ok(resetDevice.circuitResetSeq > pol3After.circuitResetSeq);
  assert.equal((await polAfter(d2.token)).circuitOpen, true);
  assert.equal((await app.request('collector', { user: boss, body: { action: 'reset-circuit', global: true, clearDevices: true } })).status, 200);
  assert.equal((await polAfter(d2.token)).circuitOpen, false);
});

test('ordinary failures and duplicate reports cannot escalate a circuit or clear it with a successful receipt', async t => {
  const app = appFixture(t);
  const admin = app.login('admin-filter', '管理员', true);
  const seller = app.login('seller-filter', '销售');
  const unbound = app.login('unbound-filter', '未绑定销售', false, false);
  assert.equal((await app.request('collector', { user: unbound, body: { action: 'reset-circuit', global: true } })).status, 403);
  const ordinary = await app.pair(seller, '网络故障');
  const rejected = await app.pair(seller, '接口拒绝');
  const devices = app.storage.doc('collector-devices');
  const report = (device, state, breaker) => app.request('collector-device', { token: device.token,
    body: { action: 'report', collectorProtocolVersion, state, uploaded: 0, pendingClaim: 0, circuitBreaker: breaker } });
  await report(ordinary, 'circuit-open', { reason: 'repeated-collect-failure', detail: 'WeComArchive 启动后 30 秒仍未监听 127.0.0.1:62481', trippedAt: app.now() + 86400000 });
  await report(rejected, 'circuit-open', { reason: 'archive-rejected', trippedAt: 1, resetSeq: 0 });
  const first = devices.get(rejected.id).circuitBreaker.trippedAt;
  assert.equal(first, app.now());
  app.advance(1000);
  await report(rejected, 'circuit-open', { reason: 'incompatible' });
  assert.equal(devices.get(rejected.id).circuitBreaker.trippedAt, first);
  assert.equal(app.storage.doc('collector-circuit-breaker').get(tenantKey)?.tripped, undefined);
  devices.update(rejected.id, row => ({ ...row, verifiedState: true, verifiedAt: app.now(),
    verifiedUntil: app.now() + 60000, sourceConfirmed: true }));
  assert.equal((await report(rejected, 'ok')).status, 200);
  assert.equal(devices.get(rejected.id).state, 'circuit-open');
  assert.equal(devices.get(rejected.id).circuitBreaker.tripped, true);

  const crossTenant = await app.pair(seller, '其他租户');
  devices.update(crossTenant.id, row => ({ ...row, tenant: 'other-tenant' }));
  assert.equal((await app.request('collector', { user: admin, body: { action: 'reset-circuit', id: crossTenant.id } })).status, 404);
  await app.request('collector', { user: admin, body: { action: 'reset-circuit', id: rejected.id } });
  assert.equal((await report(rejected, 'circuit-open', { reason: 'archive-rejected', resetSeq: 0 })).status, 200);
  assert.equal(devices.get(rejected.id).circuitBreaker, undefined);
  assert.equal(devices.get(ordinary.id).circuitBreaker.tripped, true);
  assert.equal((await app.request('collector', { user: admin, body: { action: 'reset-circuit', id: ordinary.id } })).status, 200);
  assert.equal(devices.get(ordinary.id).circuitBreaker, undefined);
});

test('disabled local breaker lets an updated WeCom read proceed, while a server circuit stops an in-flight read', async t => {
  const archive = syntheticArchive(t);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let circuitOpen = false;
  let stopped = 0;
  const states = [];
  const device = { origin, token: 'fixture.token', installation: 'disabled-breaker', lastWeComVersion: '1.0.0' };
  const agent = createCollectorAssistant({
    root: archive.folder, archiveHome: archive.archiveHome, device, version: '1.0.0', jitterMs: 0,
    storage: { write: async () => {} }, log: () => {},
    now: () => Date.parse('2026-11-28T18:30:00+08:00'),
    checkClient: async () => ({ running: true, loggedIn: true }),
    checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    readWeComVersion: async () => '2.0.0',
    async stopArchive() { stopped++; finish.resolve(); },
    async collect() { entered.resolve(); await finish.promise; },
    async fetchImpl(url, init) {
      const body = JSON.parse(init.body);
      if (body.action === 'policy') {
        return Response.json({ mode: 'daily_once', backfill: !circuitOpen, circuitBreakerEnabled: false, circuitOpen });
      }
      states.push(body.state);
      return Response.json({ ok: true });
    },
  });
  const active = agent.tick(true);
  await Promise.race([entered.promise, active.then(() => assert.fail('the disabled local breaker blocked collection'))]);
  circuitOpen = true;
  await agent.heartbeat();
  assert.ok(stopped >= 1);
  await active;
  assert.equal(agent.status, 'circuit-open');
  assert.equal(device.circuitBreaker, undefined);
  assert.deepEqual(states, ['busy']);
  assert.equal(archiveFailureCode(403), 'ARCHIVE_REJECTED');
  assert.equal(archiveFailureCode(500), 'ARCHIVE_REQUEST_FAILED');
  assert.equal(archiveFailureCode(500, 'unsupported version'), 'INCOMPATIBLE');
});

test('the real Feishu adapter sends security notices to admins and groups with normal delivery disabled', async t => {
  const folder = tempDir(t);
  const config = { notify: { enabled: false, channel: 'wecom', feishu: { chatId: 'oc_security', appId: 'cli_security', appSecret: 'fixture' } } };
  const sent = [];
  const readConfig = () => config;
  const directory = {
    get: () => ({ id: 'admin', status: 'active', feishu_tenant: tenantKey, feishu_app_id: 'cli_security',
      feishu_open_id: 'ou_security', wecom_binding_status: 'mismatch' }),
    circuitAdmins: () => ['admin'],
    canReceiveCustomer: () => false,
  };
  let sandboxEnabled = false;
  const sandbox = { settings: () => ({ enabled: sandboxEnabled }), check() {
    if (sandboxEnabled) assert.fail('sandboxed delivery reached the adapter');
  } };
  const feishu = createFeishuNotify({ readConfig, env: {}, directory, companyIdentity: () => ({ tenantKey }), sandbox,
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname.includes('tenant_access_token')) {
        return Response.json({ code: 0, tenant_access_token: 'fixture-token', expire: 7200 });
      }
      const body = JSON.parse(init.body);
      sent.push([parsed.searchParams.get('receive_id_type'), body.receive_id]);
      return Response.json({ code: 0, data: { message_id: 'om_' + sent.length } });
    } });
  let eventId = 'event-1';
  const notifier = createNotifications({ folder, readConfig, sandbox, feishu, recipients: directory,
    loadLeads: () => [], peopleFor: () => [], collectorCircuitAlerts: () => [{ id: eventId, scope: 'global' }] });
  await notifier.tick();
  assert.deepEqual(sent, [['open_id', 'ou_security'], ['chat_id', 'oc_security']]);
  assert.equal(notifier.status().recent.filter(row => row.status === 'sent' && row.channel === 'feishu').length, 2);
  sandboxEnabled = true;
  eventId = 'event-2';
  await notifier.tick();
  assert.equal(sent.length, 2);
});

test('switching off followup cancels queued tasks even before they are due', async t => {
  const folder = tempDir(t);
  const config = { notify: { enabled: true, firstResponseAlerts: true, followupResponseAlerts: true } };
  const at = Date.parse('2026-11-28T10:00:00+08:00');
  const notifier = createNotifications({ folder, readConfig: () => config, now: () => at,
    loadLeads: () => [], peopleFor: () => [], fetchImpl: () => assert.fail('unexpected delivery') });
  await notifier.tick();
  const db = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'));
  try {
    db.prepare(`INSERT INTO wecom_notifications (type, lead, batch, recipient, body, status, reason, next_at, updated)
      VALUES ('followup-response-30', 'lead', 'round', 'oc_group', 'old pending notice', 'pending', '', ?, ?)`).run(at + 60000, at);
    config.notify.followupResponseAlerts = false;
    await notifier.tick();
    const row = db.prepare("SELECT status, next_at, reason FROM wecom_notifications WHERE batch = 'round'").get();
    assert.deepEqual({ ...row }, { status: 'skipped', next_at: null, reason: '跟进超时提醒已关闭' });
  } finally { db.close(); }
});

test('desktop resumes archived uploads while WeCom is closed and retries rejected rows without a version change', async t => {
  const archive = syntheticArchive(t);
  archive.message('a');
  let nativeReads = 0;
  let running = true;
  let loseUpload = true;
  let rejectRow = true;
  const batches = [];
  const now = () => Date.parse('2026-11-28T18:30:00+08:00');
  const session = {
    isCurrent: () => true,
    async report() { return { ok: true }; },
    async onboard(body) {
      if (body.action === 'identify') return { eligible: true, admission: 'fixture-admission', startAt: 0 };
      if (body.action !== 'batch') return { ok: true };
      batches.push(body);
      if (loseUpload) throw new Error('fixture outage');
      return { rejectedMessages: rejectRow ? [{ index: 0 }] : [] };
    },
  };
  const start = () => createAutomaticCollection({
    archiveHome: archive.archiveHome, stateFile: join(archive.folder, 'checkpoint.json'),
    desktop: { installation: 'offline-resume', verify: async () => ({ state: 'ok' }) },
    lock: createCollectionLock(), sessionFor: () => session, now, log: () => {},
    checkOffice: () => true, checkClient: () => ({ running, loggedIn: running }), checkCollector: () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    async collect() { archive.collected('batch-' + ++nativeReads, new Date(now()).toISOString()); },
  });
  assert.equal((await start().tick()).reason, 'upload-failed');
  running = false;
  loseUpload = false;
  const archived = readFileSync(archive.file);
  rmSync(archive.file);
  const partial = await start().tick();
  assert.equal(partial.reason, 'pending-repair');
  assert.equal(partial.pendingRepair, 1);
  assert.equal(nativeReads, 1);
  assert.equal(batches[1].batch, batches[0].batch);
  running = true;
  rejectRow = false;
  writeFileSync(archive.file, archived);
  const repaired = await start().tick();
  assert.equal(repaired.outcome, 'success');
  assert.equal(repaired.pendingRepair, 0);
  assert.equal(repaired.uploaded, 1);
  assert.equal(batches[2].messages[0].id, batches[0].messages[0].id);
});

async function startupFixture(t, spawnArchive, startupTimeoutMs = 5000) {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const archiveAddress = '127.0.0.1:' + listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const runtime = createArchiveRuntime({ archiveAddress, archiveExecutable: process.execPath, isolated: true, spawnArchive, startupTimeoutMs });
  // Windows keeps the child's working directory open until the process exits.
  t.after(() => runtime.stop());
  return { runtime, archiveHome: tempDir(t) };
}

test('early archive exit retries only once and reports the final exit code and only three event names', async t => {
  let launches = 0;
  const { runtime, archiveHome } = await startupFixture(t, (exe, args, options) =>
    spawn(exe, ['-e', 'process.exit(' + (++launches + 15) + ')'], options));
  const logs = join(archiveHome, 'serverData', 'logs', 'server');
  mkdirSync(logs, { recursive: true });
  const day = new Date();
  const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  writeFileSync(join(logs, date + '.log'), ['old_event', 'server_prepare_started', 'server_config_ready', 'server_ready']
    .map(event => '12:34\t' + event + '\tpath=private').join('\r\n') + '\r\n');
  await assert.rejects(runtime.ensureServer(archiveHome), { code: 'ARCHIVE_START_FAILED',
    detail: '采集组件启动后立即退出（退出码 17）。启动日志：server_prepare_started、server_config_ready、server_ready' });
  assert.equal(launches, 2);
});

test('archive spawn denial reports the system code without retrying or exposing the raw message', async t => {
  let launches = 0;
  const { runtime, archiveHome } = await startupFixture(t, () => {
    launches++;
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('error', Object.assign(new Error('private path'), { code: 'EACCES' })));
    return child;
  });
  await assert.rejects(runtime.ensureServer(archiveHome), { code: 'ARCHIVE_START_FAILED',
    detail: 'Windows 或安全软件阻止了采集组件启动（EACCES）。无启动日志' });
  assert.equal(launches, 1);
});

test('the retry can recover when its own process becomes healthy', async t => {
  let launches = 0;
  const { runtime, archiveHome } = await startupFixture(t, (exe, args, options) => {
    const port = Number(options.env.WECOM_ARCHIVE_SERVER_LISTEN.split(':')[1]);
    const script = ++launches === 1 ? 'process.exit(17)'
      : `require('node:http').createServer((req, res) => res.end('{}')).listen(${port}, '127.0.0.1')`;
    return spawn(exe, ['-e', script], options);
  }, 10000);
  assert.deepEqual(await runtime.ensureServer(archiveHome), { started: true });
  assert.equal(launches, 2);
  assert.deepEqual(await runtime.ensureServer(archiveHome), { started: false });
});

test('a live archive that misses the readiness deadline reports a timeout without relaunching', async t => {
  let launches = 0;
  const { runtime, archiveHome } = await startupFixture(t, (exe, args, options) => {
    launches++;
    return spawn(exe, ['-e', 'setInterval(() => {}, 1000)'], options);
  }, 100);
  await assert.rejects(runtime.collectNow({ archiveHome }), error => {
    assert.equal(error.code, 'ARCHIVE_START_FAILED');
    assert.match(error.detail, /^采集组件已启动但 0\.1 秒内未就绪（.+），可能被安全软件扫描或拦截。无启动日志$/);
    return true;
  });
  assert.equal(launches, 1);
});

test('a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed', { skip: process.platform !== 'win32' }, async t => {
  const archiveHome = tempDir(t);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const runtime = createArchiveRuntime({
    archiveAddress: '127.0.0.1:' + port,
    archiveExecutable: process.execPath,
    isolated: true,
    startupTimeoutMs: 600,
    spawnArchive: (exe, _args, options) => spawn(exe, ['-e', `require('node:net').createServer().listen(${port}, '127.0.0.1')`], options),
    fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }) }); },
  });
  t.after(() => runtime.stop().catch(() => {}));
  await assert.rejects(runtime.collectNow({ archiveHome }), error => {
    assert.equal(error.code, 'ARCHIVE_LOOPBACK_BLOCKED');
    assert.match(error.detail, /已监听 127\.0\.0\.1:\d+.*ETIMEDOUT.*McAfee.*防火墙/);
    return true;
  });
});

test('admin can one-click reset-and-retry a tripped device and remotely retry a colleague startup-failed device', async t => {
  const app = appFixture(t);
  const boss = app.login('boss-retry', '管理员', true);
  const seller = app.login('seller-retry', '销售甲');
  const other = app.login('other-retry', '销售乙');
  const { id: deviceId, token } = await app.pair(seller, 'SALES-RETRY-PC');

  const tripped = await app.request('collector-device', {
    token,
    body: {
      action: 'report', collectorProtocolVersion, state: 'circuit-open', uploaded: 0, pendingClaim: 0,
      wecomVersion: '5.0.13.8035',
      circuitBreaker: { tripped: true, reason: 'wecom-version-changed', detail: '企微版本变动', wecomVersion: '5.0.13.8035', trippedAt: app.now() },
    },
  });
  assert.equal(tripped.status, 200);

  const resetRetry = await app.request('collector', { user: boss, body: { action: 'reset-circuit', id: deviceId, retry: true } });
  assert.equal(resetRetry.status, 200);
  const resetBody = await resetRetry.json();
  assert.equal(resetBody.retryQueued, true);
  assert.equal(resetBody.manualCollection?.status, 'queued');
  assert.equal(resetBody.trippedDevices.length, 0);

  const pol = await (await app.request('collector-device', { token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal(pol.circuitOpen, false);
  assert.equal(pol.syncNow, true);

  assert.equal((await app.request('collector-device', {
    token,
    body: { action: 'report', collectorProtocolVersion, state: 'busy', uploaded: 0, pendingClaim: 0 },
  })).status, 200);
  assert.equal((await app.request('collector-device', {
    token,
    body: {
      action: 'report', collectorProtocolVersion, state: 'archive-start-failed', uploaded: 0, pendingClaim: 0,
      detail: '采集组件已监听 127.0.0.1:58888，但本机连接超时（ETIMEDOUT）',
    },
  })).status, 200);

  assert.equal((await app.request('collector', { user: other, body: { action: 'request-sync', id: deviceId } })).status, 404);
  const adminRetry = await app.request('collector', { user: boss, body: { action: 'request-sync', id: deviceId } });
  assert.equal(adminRetry.status, 202);
  const adminRetryBody = await adminRetry.json();
  assert.equal(adminRetryBody.manualCollection?.status, 'queued');
  assert.equal(adminRetryBody.canManageCircuit, true);
  assert.equal(adminRetryBody.startupFailedDevices.length, 1);
  assert.equal(adminRetryBody.startupFailedDevices[0].manualCollection?.status, 'queued');
});

test('desktop refuses an unowned archive listener even if it answers health checks', async t => {
  const paths = [];
  const listener = createServer((req, res) => { paths.push(req.url); res.end('{}'); }).listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const runtime = createArchiveRuntime({
    archiveAddress: '127.0.0.1:' + listener.address().port, archiveExecutable: 'fixture-archive.exe', isolated: true,
  });
  await assert.rejects(runtime.collectNow({ archiveHome: tempDir(t) }), { code: 'ARCHIVE_PORT_IN_USE' });
  await assert.rejects(runtime.collectorAvailability(tempDir(t)), { code: 'ARCHIVE_PORT_IN_USE' });
  assert.deepEqual(paths, ['/api/v1/health', '/api/v1/health']);
  assert.equal(listener.listening, true);
});

test('three consecutive blocked probes on the owned Windows listener fail before the long startup deadline', { skip: process.platform !== 'win32' }, async t => {
  const home = tempDir(t);
  const child = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null, unref() {} });
  let checks = 0;
  let probes = 0;
  const port = createServer().listen(0, '127.0.0.1');
  await once(port, 'listening');
  const archiveAddress = '127.0.0.1:' + port.address().port;
  await new Promise(resolve => port.close(resolve));
  const runtime = createArchiveRuntime({
    archiveAddress, archiveExecutable: 'WeComArchive.exe', isolated: true, startupTimeoutMs: 90_000,
    spawnArchive() { queueMicrotask(() => child.emit('spawn')); return child; },
    async fetchImpl() {
      probes++;
      if (probes === 4) throw new DOMException('timed out', 'TimeoutError');
      const code = probes === 3 ? 'ETIMEDOUT' : probes % 2 ? 'EPERM' : 'UND_ERR_CONNECT_TIMEOUT';
      throw Object.assign(new Error('unavailable'), { cause: { code } });
    },
    async execFileImpl(file) {
      assert.equal(file, join(process.env.SystemRoot, 'System32', 'netstat.exe'));
      // First failed probe belongs to a different PID. It must not count.
      return { stdout: 'TCP ' + archiveAddress + ' 0.0.0.0:0 LISTENING ' + (++checks === 1 ? 888 : child.pid) };
    },
  });
  await assert.rejects(runtime.ensureServer(home, AbortSignal.timeout(11_000)), { code: 'ARCHIVE_LOOPBACK_BLOCKED' });
  assert.equal(checks, 4);
  assert.equal(probes, 5);
});

test('a responding unowned HTTP error never triggers orphan cleanup', async t => {
  const listener = createServer((_request, response) => { response.writeHead(403); response.end(); }).listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const runtime = createArchiveRuntime({ archiveAddress: '127.0.0.1:' + listener.address().port,
    isolated: true, archiveExecutable: join(tempDir(t), 'WeComArchive.exe'), cleanupScript: 'release-orphan.ps1',
    execFileImpl: () => assert.fail('responding listener must be left alone'), spawnArchive: () => assert.fail('port is occupied') });
  await assert.rejects(runtime.ensureServer(tempDir(t)), { code: 'ARCHIVE_PORT_IN_USE' });
  assert.equal(listener.listening, true);
});

test('a port conflict invokes scoped orphan cleanup once and launches only after the port is released', { skip: process.platform !== 'win32' }, async t => {
  const home = tempDir(t);
  const exe = join(home, 'WeComArchive.exe');
  const script = join(home, 'release-orphan.ps1');
  for (const released of [true, false]) {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const archiveAddress = '127.0.0.1:' + port;
    const close = () => new Promise(resolve => server.close(resolve));
    t.after(() => server.listening && close());
    let cleanups = 0;
    let launched = false;
    const runtime = createArchiveRuntime({
      archiveAddress, archiveExecutable: exe, isolated: true, cleanupScript: script,
      async fetchImpl() {
        if (launched) return Response.json({});
        throw new DOMException('health timeout', 'TimeoutError');
      },
      async execFileImpl(file, args) {
        if (file === join(process.env.SystemRoot, 'System32', 'netstat.exe')) return { stdout: 'TCP ' + archiveAddress + ' 0.0.0.0:0 LISTENING 12345' };
        assert.equal(file, join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
        assert.deepEqual(args.slice(-6), ['-File', script, '-ArchivePath', exe, '-Port', String(port)]);
        cleanups++;
        if (released) await close();
        return { stdout: 'released' }; // Independently verify port availability even after a positive helper response.
      },
      spawnArchive() {
        launched = true;
        const child = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null, unref() {} });
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    });
    if (released) assert.deepEqual(await runtime.ensureServer(home), { started: true });
    else await assert.rejects(runtime.ensureServer(home), { code: 'ARCHIVE_PORT_IN_USE' });
    assert.equal(cleanups, 1);
    assert.equal(launched, released);
  }
});

test('Windows orphan helper requires the exact image, current SID, dead parent and a silent listener before termination', { skip: process.platform !== 'win32' }, async t => {
  const requests = [];
  const listener = createServer((req, res) => {
    requests.push(req.url);
    if (requests.length === 1) { res.writeHead(503); res.end(); }
    else if (requests.length === 2) req.socket.end();
  }).listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => listener.close(resolve)));
  // The helper runs normally against a real HTTP socket. Its process handle and OS inventory
  // are fixtures, so exercising Kill cannot terminate any Windows process.
  const script = `
    $ErrorActionPreference = 'Stop'
    $expected = [IO.Path]::GetFullPath((Join-Path $env:TEMP 'fixture-archive\\WeComArchive.exe'))
    $portNumber = [int]$env:ORPHAN_TEST_PORT
    function Get-NetTCPConnection { [pscustomobject]@{ OwningProcess=321; LocalAddress='127.0.0.1'; LocalPort=$portNumber } }
    function Get-Process { $handle }
    function Get-CimInstance {
      param($ClassName, $Filter)
      if ($Filter -eq 'ProcessId = 321') { return [pscustomobject]@{ ParentProcessId=123; CreationDate=[datetime]'2026-01-05' } }
      if ($case -eq 'liveParent') { return [pscustomobject]@{ CreationDate=[datetime]'2026-01-01' } }
    }
    function Invoke-CimMethod {
      $sid = if ($case -eq 'foreignOwner') { 'foreign' } else { [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
      [pscustomobject]@{ ReturnValue=0; Sid=$sid }
    }
    foreach ($case in @('wrongPath','foreignOwner','liveParent','responding','closed','hung')) {
      $path = if ($case -eq 'wrongPath') { Join-Path $env:TEMP 'another\\WeComArchive.exe' } else { $expected }
      $handle = [pscustomobject]@{ Path=$path; Handle=1; HasExited=$false; Killed=$false }
      $handle | Add-Member ScriptMethod Kill { $this.Killed=$true }
      $handle | Add-Member ScriptMethod WaitForExit { return $true }
      $handle | Add-Member ScriptMethod Dispose {}
      $target = if ($case -eq 'hung') { @{ OrphanProcessId=321 } } else { @{ Port=$portNumber } }
      $released = & $env:ORPHAN_TEST_SCRIPT -ArchivePath $expected @target
      if ($handle.Killed -ne ($case -in @('closed','hung')) -or ($released -eq 'released') -ne $handle.Killed) { throw "Unexpected cleanup: $case (terminated=$($handle.Killed), output=$released)" }
    }`;
  const child = spawn(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', script],
    { stdio: 'inherit', windowsHide: true, env: { ...process.env, ORPHAN_TEST_PORT: String(listener.address().port),
      ORPHAN_TEST_SCRIPT: fileURLToPath(new URL('../sales-inbox/collector/windows/release-orphan.ps1', import.meta.url)) } });
  assert.equal((await once(child, 'exit'))[0], 0, 'Health requests: ' + JSON.stringify(requests));
  assert.deepEqual(requests, ['/api/v1/health', '/api/v1/health', '/api/v1/health']);
});

test('busy retries are idempotent while fresh, replaceable after two minutes or by owner force, and fenced from old reports', async t => {
  const app = appFixture(t);
  const user = app.login('busy-seller', '销售');
  const other = app.login('busy-other', '同事');
  const { id, token } = await app.pair(user, 'r');
  const device = (action, fields = {}) => app.request('collector-device', { token, body: { action, collectorProtocolVersion, ...fields } });
  const report = (state, manualRunId) => device('report', { state, manualRunId, uploaded: 0, pendingClaim: 0 });
  const queue = (force = false, actor = user) => app.request('collector', { user: actor, body: { action: 'request-sync', id, force } });
  const row = () => app.storage.doc('collector-devices').get(id);
  const first = (await (await queue()).json()).manualCollection.id;
  await report('busy', first);
  app.advance(119_999);
  assert.equal((await (await queue()).json()).manualCollection.id, first);
  assert.equal((await queue(true, other)).status, 404);
  app.advance(1);
  const stale = (await (await queue()).json()).manualCollection.id;
  assert.notEqual(stale, first);
  assert.equal(row().state, 'waiting-import');
  assert.equal((await (await device('policy')).json()).manualRunId, stale);
  await report('busy', stale);
  const forced = (await (await queue(true)).json()).manualCollection.id;
  assert.notEqual(forced, stale);
  await report('busy', stale);
  assert.equal(row().state, 'waiting-import');
  await report('wecom-closed', stale);
  assert.equal(row().manualCollection.startedAt, undefined);
  const policy = await (await device('policy')).json();
  assert.equal(policy.manualRunId, forced);
  assert.equal(policy.syncNow, true);
  await report('busy', forced);
  await report('wecom-closed', forced);
  assert.equal(row().manualCollection.outcome, 'wecom-closed');
});

test('confirmed re-pair revokes only failed credentials of the same person, tenant and computer', async t => {
  const app = appFixture(t);
  const seller = app.login('again', '销售');
  const other = app.login('again-other', '同事');
  const failed = await app.pair(seller, 'r');
  const differentComputer = await app.pair(seller, 'laptop');
  const differentPerson = await app.pair(other, 'r');
  const records = app.storage.doc('collector-devices');
  const original = records.get(failed.id);
  const succeeded = randomUUID(), partial = randomUUID(), differentTenant = randomUUID();
  records.set(succeeded, { ...original, firstSuccessAt: app.now() });
  records.set(partial, { ...original, lastSuccessAt: app.now() });
  records.set(differentTenant, { ...original, tenant: 'another-company' });
  const replacement = await app.pair(seller, 'r');
  const policy = token => app.request('collector-device', { token, body: { action: 'policy', collectorProtocolVersion } });
  assert.equal((await policy(failed.token)).status, 401);
  for (const item of [replacement, differentComputer, differentPerson]) assert.equal((await policy(item.token)).status, 200);
  for (const id of [succeeded, partial, differentTenant]) assert.ok(records.get(id).signingKey);
  assert.equal(records.get(failed.id).revokedAt, app.now());
});

test('idle startup recovers a crashed running request and an unexpected checkpoint error closes the new busy report', async t => {
  const app = appFixture(t);
  const user = app.login('restart', '销售');
  const { id, token } = await app.pair(user, 'r');
  const queue = await app.request('collector', { user, body: { action: 'request-sync', id } });
  const run = (await queue.json()).manualCollection;
  await app.request('collector-device', { token, body: { action: 'report', collectorProtocolVersion,
    state: 'busy', uploaded: 0, pendingClaim: 0 } });
  const root = tempDir(t);
  const row = () => app.storage.doc('collector-devices').get(id);
  const device = { origin, token, installation: 'restart' };
  const helper = createCollectorAssistant({
    root, archiveHome: root, device, storage: { write: async () => {} }, version: '1.0.0', now: app.now, jitterMs: 0,
    checkClient: async () => ({ running: false }), discoverAccounts: () => [], log: () => {},
    fetchImpl: (url, init) => app.core.routes.get('/sales/team-api')(new Request(url, init)),
  });
  await helper.heartbeat();
  assert.equal(row().state, 'waiting-import');
  assert.equal(row().manualCollection.id, run.id);
  assert.equal(row().manualCollection.startedAt, undefined);
  mkdirSync(join(root, 'checkpoint.json.tmp')); // Interrupted checkpoint write outside the normal result handler.
  await assert.rejects(helper.tick());
  assert.equal(row().state, 'archive-start-failed');
  assert.match(row().lastFailure.detail, /本轮采集意外中断/);
  assert.ok(!row().lastFailure.detail.includes(root));
  assert.equal(row().manualCollection.outcome, 'archive-start-failed');
  assert.equal(device.scheduleState.retryAfter, app.now() + 20_000);
});

test('onboarding exposes the exact issue, eligible retry and workbench access while preserving local and company circuit gates', async t => {
  const app = appFixture(t);
  const seller = app.login('onboarding-seller', '销售');
  const admin = app.login('onboarding-admin', '管理员', true);
  const { id, token } = await app.pair(seller, 'r');
  const device = (action, fields = {}) => app.request('collector-device', { token, body: { action, collectorProtocolVersion, ...fields } });
  const report = (state, fields = {}) => device('report', { state, uploaded: 0, pendingClaim: 0, ...fields });
  const load = async (user = seller) => {
    const data = await (await app.request('onboarding', { user })).json();
    assert.equal(data.canEnterWorkbench, true);
    return data.steps.find(step => step.id === 'collector');
  };
  const detail = '本机回环连接超时（ETIMEDOUT）';
  await report('archive-start-failed', { detail });
  const stage = await load();
  assert.deepEqual(stage.action, { type: 'retry-sync', method: 'POST', url: '/sales/team-api/collector',
    body: { action: 'request-sync', id, force: true }, label: '立即重新采集' });
  assert.ok(stage.message.includes(detail));
  assert.equal(stage.device.lastFailure.detail, detail);
  for (const state of ['wecom-closed', 'wecom-login', 'waiting-import', 'incompatible']) {
    await report(state);
    assert.equal((await load()).action.type, 'retry-sync');
  }
  await report('busy');
  assert.equal((await load()).action, null);
  app.advance(120_000);
  assert.equal((await load()).action.type, 'retry-sync');
  assert.equal((await load()).device.canForceRetry, true);
  const adminView = await (await app.request('collector', { user: admin })).json();
  assert.deepEqual(adminView.staleBusyDevices.map(row => row.id), [id]);
  assert.equal((await (await app.request('collector', { user: seller })).json()).staleBusyDevices, undefined);
  await report('circuit-open', { circuitBreaker: { reason: 'archive-rejected', detail: '接口拒绝访问' } });
  assert.equal((await load()).action, null);
  const nonce = randomBytes(32).toString('base64url');
  const pairing = await app.request('collector-device', { body: { action: 'begin', nonce, name: 'r' } });
  const pending = await pairing.json();
  assert.equal((await app.request('collector', { user: seller, body: { action: 'pair', id: pending.id } })).status, 409);
  assert.equal((await (await device('policy')).json()).circuitOpen, true);
  assert.equal((await app.request('collector', { user: seller, body: stage.action.body })).status, 409);
  const bossPC = await app.pair(admin, 'boss-pc');
  await app.request('collector-device', { token: bossPC.token, body: { action: 'report', collectorProtocolVersion,
    state: 'circuit-open', uploaded: 0, pendingClaim: 0, circuitBreaker: { reason: 'repeated-collect-failure' } } });
  assert.deepEqual((await load(admin)).action.body, { action: 'reset-circuit', id: bossPC.id, retry: true });
  app.storage.doc('collector-circuit-breaker').set(tenantKey, { tripped: true, detail: '全公司暂停采集' });
  const paused = await load(admin);
  assert.equal(paused.message, '全公司暂停采集');
  const reset = await (await app.request('collector', { user: admin, body: paused.action.body })).json();
  assert.equal(reset.retryQueued, false);
  assert.ok(reset.globalCircuitBreaker.tripped);
  assert.equal((await load(admin)).action, null);
});

test('pure WeCom version updates do not trigger global breaker; verified version auto-approves and auto-heals legacy 1.3.6 collectors', async t => {
  const app = appFixture(t, Date.parse('2026-12-07T18:30:00+08:00'));
  const admin = app.login('admin-ver', '管理员', true);
  const s1 = app.login('sales-v1', '王硕');
  const s2 = app.login('sales-v2', '销售二');
  const s3 = app.login('sales-v3', '销售三');
  const d1 = await app.pair(s1, 'PC-WANG');
  const d2 = await app.pair(s2, 'PC-TWO');
  const d3 = await app.pair(s3, 'PC-THREE');
  const devices = app.storage.doc('collector-devices');
  const postDevice = (token, body) => app.request('collector-device', { token, body: { collectorProtocolVersion, ...body } });

  // 1) Two devices report pure wecom-version-changed (5.0.13.8035 -> 5.0.16.6016):
  //    both trip locally for canary review, but global company breaker MUST NOT trip!
  for (const d of [d1, d2]) {
    const res = await postDevice(d.token, {
      action: 'report', state: 'circuit-open', uploaded: 0, pendingClaim: 0,
      wecomVersion: '5.0.16.6016',
      circuitBreaker: {
        tripped: true, reason: 'wecom-version-changed', resetSeq: 0,
        detail: '检测到企微版本由 5.0.13.8035 变更为 5.0.16.6016',
        wecomVersion: '5.0.16.6016', previousVersion: '5.0.13.8035', trippedAt: app.now(),
      },
    });
    assert.equal(res.status, 200);
  }
  const pol3Before = await (await postDevice(d3.token, { action: 'policy' })).json();
  assert.equal(pol3Before.circuitOpen, false, 'pure version change must not globally freeze healthy colleagues');
  assert.equal(app.storage.doc('collector-circuit-breaker').get(tenantKey)?.tripped, undefined);

  // 2) Admin resets d1 (canary) and d1 completes a verified ok report on 5.0.16.6016:
  //    server automatically approves 5.0.16.6016 AND clears d2's same-version trip!
  assert.equal((await app.request('collector', { user: admin, body: { action: 'reset-circuit', id: d1.id, retry: true } })).status, 200);
  const src1 = sha('pc-wang');
  const verified1 = await postDevice(d1.token, { action: 'verify', source: src1, observed: { userId: s1.userId }, archiveCutoffAt: app.now() });
  assert.equal(verified1.status, 200);
  const { firstBackfill } = await verified1.json();
  assert.equal((await postDevice(d1.token, { action: 'onboard', payload: { action: 'confirm', collectorProtocolVersion: payloadVersion, source: src1 } })).status, 200);
  const okRes = await postDevice(d1.token, {
    action: 'report', state: 'ok', uploaded: 3, pendingClaim: 0,
    wecomVersion: '5.0.16.6016', firstBackfill: { ...firstBackfill, receiptId: randomUUID() }, evidenceCutoffAt: firstBackfill.cutoff,
  });
  assert.equal(okRes.status, 200);

  const adminView = await (await app.request('collector', { user: admin })).json();
  assert.ok(adminView.approvedWeComVersions.includes('5.0.16.6016'));
  assert.deepEqual(adminView.trippedDevices, [], 'd2 tripped for the same version must be auto-cleared');
  assert.equal(devices.get(d2.id).circuitBreaker, undefined);
  assert.ok(devices.get(d2.id).circuitResetSeq > 0);

  // 3) Legacy 1.3.6 collector (d3) without local allowlist awareness reports wecom-version-changed for 5.0.16.6016:
  //    server silently auto-heals it (no circuit stored, resetSeq bumped, manual run preserved if active)!
  const autoHealRes = await (await postDevice(d3.token, {
    action: 'report', state: 'circuit-open', uploaded: 0, pendingClaim: 0,
    wecomVersion: '5.0.16.6016',
    circuitBreaker: {
      tripped: true, reason: 'wecom-version-changed', resetSeq: 0,
      detail: '检测到企微版本由 5.0.13.8035 变更为 5.0.16.6016',
      wecomVersion: '5.0.16.6016', previousVersion: '5.0.13.8035', trippedAt: app.now(),
    },
  })).json();
  assert.equal(autoHealRes.ok, true);
  assert.equal(autoHealRes.circuitOpen, false);
  assert.equal(autoHealRes.autoHealedVersion, '5.0.16.6016');
  assert.ok(autoHealRes.deviceCircuitResetSeq > 0);
  assert.equal(devices.get(d3.id).circuitBreaker, undefined);
  assert.equal(devices.get(d3.id).state, 'waiting-import');
  assert.equal(devices.get(d3.id).wecomVersion, '5.0.16.6016');

  // 4) Modern assistant receiving approvedWeComVersions in policy updates locally without tripping at all!
  const archive = syntheticArchive(t);
  archive.message('m1');
  archive.message('m2', { direction: 'outgoing', from: fixtureOwn, at: '2026-12-07T18:01:00+08:00' });
  let collectCalls = 0;
  const deviceState = { origin, token: d3.token, installation: 'inst-v3', lastWeComVersion: '5.0.13.8035', scheduleState: { initialSyncDone: true, lastCompletedDay: '2026-12-06' } };
  const agent = createCollectorAssistant({
    root: archive.folder, archiveHome: archive.archiveHome, device: deviceState, version: '1.3.7',
    storage: { write: async () => {} }, now: app.now, jitterMs: 0, log: () => {},
    checkClient: async () => ({ running: true, loggedIn: true }),
    checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    readWeComVersion: async () => '5.0.16.6016',
    async collect() {
      collectCalls++;
      archive.collected('batch-' + collectCalls, new Date(app.now()).toISOString());
    },
    fetchImpl: (url, init) => app.core.routes.get('/sales/team-api')(new Request(url, init)),
  });
  await agent.tick(true);
  assert.equal(collectCalls, 1);
  assert.equal(deviceState.lastWeComVersion, '5.0.16.6016');
  assert.equal(deviceState.circuitBreaker, undefined);

  // 5) Real incompatibility on an approved version still trips AND revokes that version from allowlist!
  const incompatibleRes = await postDevice(d3.token, {
    action: 'report', state: 'circuit-open', uploaded: 0, pendingClaim: 0,
    wecomVersion: '5.0.16.6016',
    circuitBreaker: { tripped: true, reason: 'incompatible', resetSeq: devices.get(d3.id).circuitResetSeq, detail: '数据库解密失败', wecomVersion: '5.0.16.6016', trippedAt: app.now() },
  });
  assert.equal(incompatibleRes.status, 200);
  assert.equal(devices.get(d3.id).circuitBreaker?.tripped, true);
  assert.equal(devices.get(d3.id).circuitBreaker?.reason, 'incompatible');
  const afterRevoke = await (await app.request('collector', { user: admin })).json();
  assert.ok(!afterRevoke.approvedWeComVersions.includes('5.0.16.6016'));
});

test('admin can explicitly approve a WeCom version to clear tripped devices and queue retries', async t => {
  const app = appFixture(t, Date.parse('2026-12-07T18:30:00+08:00'));
  const admin = app.login('admin-app', '管理员', true);
  const seller = app.login('seller-app', '销售');
  const d1 = await app.pair(seller, 'PC-APP');

  await app.request('collector-device', {
    token: d1.token,
    body: {
      action: 'report', collectorProtocolVersion, state: 'circuit-open', uploaded: 0, pendingClaim: 0,
      wecomVersion: '5.0.16.6016',
      circuitBreaker: { tripped: true, reason: 'wecom-version-changed', detail: '版本更新', wecomVersion: '5.0.16.6016', trippedAt: app.now() },
    },
  });

  // Non-admin rejected; invalid version format rejected
  assert.equal((await app.request('collector', { user: seller, body: { action: 'approve-wecom-version', version: '5.0.16.6016' } })).status, 403);
  assert.equal((await app.request('collector', { user: admin, body: { action: 'approve-wecom-version', version: 'not-a-version' } })).status, 400);

  // Admin approves 5.0.16.6016 -> clears d1 and queues retry
  const approveRes = await app.request('collector', { user: admin, body: { action: 'approve-wecom-version', version: '5.0.16.6016', retry: true } });
  assert.equal(approveRes.status, 200);
  const body = await approveRes.json();
  assert.equal(body.approvedVersion, '5.0.16.6016');
  assert.equal(body.clearedCount, 1);
  assert.equal(body.retryQueuedCount, 1);
  assert.ok(body.approvedWeComVersions.includes('5.0.16.6016'));
  assert.deepEqual(body.trippedDevices, []);

  const pol = await (await app.request('collector-device', { token: d1.token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal(pol.circuitOpen, false);
  assert.equal(pol.syncNow, true);
  assert.ok(pol.approvedWeComVersions.includes('5.0.16.6016'));
});

test('admin can trust a device account to clear mismatch/nickname conflicts and diagnostics separate verify vs local failures', async t => {
  const app = appFixture(t, Date.parse('2026-12-07T18:30:00+08:00'));
  const admin = app.login('admin-trust', '管理员', true);
  const wang = app.login('wang-trust', '王硕');
  const other = app.login('other-trust', '李四');
  const dWang = await app.pair(wang, 'r');
  const dOther = await app.pair(other, 'PC-OTHER');
  const postDevice = (token, body) => app.request('collector-device', { token, body: { collectorProtocolVersion, ...body } });
  const sourceWang = sha('wang-source');
  const fpWang = sha('wang-fp');
  const fpOther = sha('other-fp');

  // 1) Local WeCom display name differs from Feishu name -> verify rejects AND records exact diagnostic!
  const rej = await (await postDevice(dWang.token, {
    action: 'verify', source: sourceWang,
    observed: { name: '王硕-鑫世界', organization: '鑫世界', fingerprint: fpWang, corpId, deviceSource: sourceWang, customers: [] },
    archiveCutoffAt: app.now(),
  })).json();
  assert.equal(rej.state, 'wrong-account');
  const adminList = await (await app.request('collector', { user: admin })).json();
  assert.equal(adminList.accountIssueDevices.length, 1);
  assert.match(adminList.accountIssueDevices[0].lastFailureDetail, /本机企微显示名「王硕-鑫世界」与工作台绑定名「王硕」不一致/);

  // 2) Non-admin cannot trust device; admin trusts -> queues retry & next verify succeeds and persists approvedAccount!
  assert.equal((await app.request('collector', { user: wang, body: { action: 'trust-device-account', id: dWang.id } })).status, 403);
  const trustRes = await app.request('collector', { user: admin, body: { action: 'trust-device-account', id: dWang.id, retry: true } });
  assert.equal(trustRes.status, 200);
  const trustBody = await trustRes.json();
  assert.equal(trustBody.retryQueued, true);

  const okVerify = await (await postDevice(dWang.token, {
    action: 'verify', source: sourceWang,
    observed: { name: '王硕-鑫世界', organization: '鑫世界', fingerprint: fpWang, corpId, deviceSource: sourceWang, customers: [] },
    archiveCutoffAt: app.now(),
  })).json();
  assert.equal(okVerify.state, 'ok');

  // Subsequent verify (even after adminAccountTrust is consumed) keeps passing automatically via persisted adminApproved!
  const okVerifyAgain = await (await postDevice(dWang.token, {
    action: 'verify', source: sourceWang,
    observed: { name: '王硕-鑫世界', organization: '鑫世界', fingerprint: fpWang, corpId, deviceSource: sourceWang, customers: [] },
    archiveCutoffAt: app.now(),
  })).json();
  assert.equal(okVerifyAgain.state, 'ok');

  // 3) Cross-employee fingerprint conflict is STILL rejected even with admin trust!
  assert.equal((await app.request('collector', { user: admin, body: { action: 'trust-device-account', id: dOther.id, retry: false } })).status, 200);
  const conflictVerify = await (await postDevice(dOther.token, {
    action: 'verify', source: sha('other-source'),
    observed: { name: '李四', organization: '鑫世界', fingerprint: fpWang, corpId, deviceSource: sha('other-source'), customers: [] },
    archiveCutoffAt: app.now(),
  })).json();
  assert.equal(conflictVerify.state, 'wrong-account');
  assert.match(app.storage.doc('collector-devices').get(dOther.id).lastFailure.detail, /已关联其他在职员工（王硕）/);

  // 4) Local wrong-account report without prior verify rejection records local source-unconfirmed diagnostic!
  app.advance(120_000);
  assert.equal((await postDevice(dOther.token, {
    action: 'report', state: 'wrong-account', uploaded: 0, pendingClaim: 0,
  })).status, 200);
  assert.equal(app.storage.doc('collector-devices').get(dOther.id).lastFailure.source, 'local');
  assert.match(app.storage.doc('collector-devices').get(dOther.id).lastFailure.detail, /未产出匹配的企微批次/);
});
