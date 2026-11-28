import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createCollectionSchedule, scheduledTimestamp } from '../sales-inbox/collector/schedule.mjs';
import { createCollectorAssistant } from '../sales-inbox/collector/assistant.mjs';
import { collectorProtocolVersion, normalInterval, normalizeCollectorSettings } from '../sales-inbox/collector/protocol.mjs';
import { collectionFreshness } from '../sales-inbox/employee-collection-status.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';
import { fixtureOwn, fixturePeer, fixtureSource, syntheticArchive } from './archive-fixture.mjs';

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
      workerHome: folder, archiveHome: folder, prepareHost: false, syncDaemon: false, env: {},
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
  function login(key, name, admin = false) {
    const ident = { appId: 'cli_fixture', openId: key, name, tenantKey };
    const res = accounts.loginCompanyFeishu(ident, { tenantKey }, false);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, ident.appId, tenantKey);
    accounts.linkWeCom(session, { corpId, userId: key, name }, 'verified');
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

test('local circuit breaker stops archive immediately, trips on WeCom version update or HTTP reject, and recovers after admin reset', async t => {
  const app = appFixture(t, Date.parse('2026-11-28T18:30:00+08:00'));
  const seller = app.login('seller-cb', '测试销售');
  const { id: deviceId, token } = await app.pair(seller, 'SALES-PC');
  const archive = syntheticArchive(t);
  archive.message('m1');
  archive.message('m2', { direction: 'outgoing', from: fixtureOwn, at: '2026-11-28T18:01:00+08:00' });

  let wecomVersion = '4.1.30.6000';
  let shouldReject = false;
  let stopCalls = 0;
  let collectCalls = 0;
  const device = { origin, token, installation: 'inst-cb', lastWeComVersion: '4.1.30.6000', scheduleState: { initialSyncDone: true, lastCompletedDay: '2026-11-27' } };
  const agent = createCollectorAssistant({
    root: archive.folder, archiveHome: archive.archiveHome, device, version: '1.0.0',
    storage: { write: async () => {} }, now: app.now, jitterMs: 0, log: () => {},
    checkClient: async () => ({ running: true, loggedIn: true }),
    checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    readWeComVersion: async () => wecomVersion,
    stopArchive: async () => { stopCalls++; },
    async collect() {
      collectCalls++;
      if (shouldReject) throw Object.assign(new Error('WeComArchive 返回 500：decrypt failed'), { code: 'ARCHIVE_REJECTED' });
      archive.collected('batch-' + collectCalls, new Date(app.now()).toISOString());
    },
    fetchImpl: (url, init) => app.core.routes.get('/sales/team-api')(new Request(url, init)),
  });

  // Simulate WeCom upgrading to new version and failing -> must trip circuit breaker immediately and stopArchive
  wecomVersion = '4.1.32.6005';
  shouldReject = true;
  await agent.tick(true);
  assert.equal(agent.status, 'circuit-open');
  assert.equal(device.circuitBreaker?.tripped, true);
  assert.equal(device.circuitBreaker?.reason, 'wecom-version-changed');
  assert.equal(device.circuitBreaker?.wecomVersion, '4.1.32.6005');
  assert.ok(stopCalls >= 1, 'archive must be terminated on circuit trip');

  // Subsequent ticks must NEVER call collect again while circuit is open
  const before = collectCalls;
  await agent.tick();
  await agent.tick(true);
  assert.equal(collectCalls, before);

  // Server refuses manual request-sync while tripped
  const syncRes = await app.request('collector', { user: seller, body: { action: 'request-sync', id: deviceId } });
  assert.equal(syncRes.status, 409);

  // Admin/user resets circuit breaker -> next policy poll clears local circuit breaker
  app.advance(5000);
  const resetRes = await app.request('collector', { user: seller, body: { action: 'reset-circuit', id: deviceId } });
  assert.equal(resetRes.status, 200);
  shouldReject = false;
  await agent.heartbeat();
  assert.equal(device.circuitBreaker, undefined);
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
        circuitBreaker: { tripped: true, reason: 'wecom-version-changed', detail: '企微更新至 4.1.33.0001 导致采集失败', wecomVersion: '4.1.33.0001', trippedAt: app.now() },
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
  assert.ok(boardRes.alerts.some(a => a.category === 'system' && a.severity === 'danger' && /安全熔断/.test(a.label)));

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
  app.advance(5000);
  const resetGlobal = await app.request('collector', { user: boss, body: { action: 'reset-circuit', global: true } });
  assert.equal(resetGlobal.status, 200);
  const pol3After = await (await app.request('collector-device', { token: d3.token, body: { action: 'policy', collectorProtocolVersion } })).json();
  assert.equal(pol3After.circuitOpen, false);
});
