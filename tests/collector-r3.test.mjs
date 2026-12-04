import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { run as firstImport } from '../scripts/first-import-orchestrator.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { matchConversation } from '../sales-inbox/conversation-matcher.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { collectorDeviceProtocolVersion, collectorProtocolVersion, collectorStatuses, normalFreshness, normalInterval, urgentFreshness, urgentInterval } from '../sales-inbox/collector/protocol.mjs';
import { archiveSource, digest, discoverArchiveAccounts } from '../sales-inbox/collector/archive-onboarding.mjs';
import { createCollectorAssistant, loadDevice } from '../sales-inbox/collector/assistant.mjs';
import { checkArchiveAccount } from '../sales-inbox/collector/account-check.mjs';
import { createCollectionSchedule } from '../sales-inbox/collector/schedule.mjs';
import { createDeviceStorage } from '../sales-inbox/collector/device-storage.mjs';
import { stageUpdate } from '../sales-inbox/collector/update.mjs';
import { addCollectorConfig } from '../sales-inbox/collector/zip.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';
import { fixtureAt, fixtureOwn, fixturePeer, fixtureSource, syntheticArchive } from './archive-fixture.mjs';

const start = Date.parse(fixtureAt);
const iso = minutes => new Date(start + minutes * 60000).toISOString();
const origin = 'https://collector.example.test';
const corpId = 'wwCollectorTest';
const tenantKey = 'tenant-collector';
const nonce = () => randomBytes(32).toString('base64url');
const sha = value => createHash('sha256').update(value).digest('hex');
const impossible = () => assert.fail('unexpected network or fixture call');
const windows = { skip: process.platform !== 'win32' };

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'collector-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function packageFixture(version = '1.0.0', node = Buffer.from('synthetic node executable')) {
  const archive = Buffer.from('synthetic archive component');
  return makeCollectorPackage({ version, archive, archiveHash: sha(archive), node,
    nodeLicense: Buffer.from('test license') });
}

function unzip(zip, destination, path = join(destination, 'download.zip')) {
  writeFileSync(path, zip);
  const extraction = spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', path, '-C', destination], { windowsHide: true, encoding: 'utf8' });
  assert.equal(extraction.status, 0, extraction.stderr);
}

function fixture(t, { ready = true, network = impossible, schedulerClock, inlineInstaller = false, collector, notifyEnabledAt = iso(-2) } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'collector-test-'));
  let core;
  t.after(async () => {
    try { await core?.stop(); } finally { rmSync(folder, { recursive: true, force: true }); }
  });
  let at = start;
  const config = { corpId, secret: 'synthetic-secret-with-enough-characters', ...(collector && { collector }), notify: { enabled: false, enabledAt: notifyEnabledAt } };
  const statePath = join(folder, 'wecom-sync.state.json');
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  writeFileSync(join(folder, 'sales-team-access.json'), JSON.stringify({ origin, port: 3443 }));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify(config));
  if (ready) writeFileSync(statePath, JSON.stringify({ baselineDone: true, backfillDone: iso(-1), seen: {} }));
  const releaseDir = join(folder, 'collector-release');
  mkdirSync(releaseDir);
  const zip = packageFixture();
  writeFileSync(join(releaseDir, 'collector-1.0.0.zip'), zip);
  writeFileSync(join(releaseDir, 'release.json'), JSON.stringify({ version: '1.0.0', sha256: sha(zip),
    ...(inlineInstaller && { inlineInstaller: 1 }) }));
  let accounts;
  core = createWorkbenchCore({ dataDir: folder, fetch: network, clock: { ...schedulerClock, now: () => at },
    config: { workerHome: folder, archiveHome: folder, prepareHost: false, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: randomBytes(32).toString('hex') },
      createFeishuLogin(args) {
        accounts = args.accounts;
        return { teamAppId: () => 'cli_fixture' };
      } },
  });
  const storage = workbenchFor(folder);
  const records = storage.doc('collector-devices');
  const route = core.routes.get('/sales/team-api');
  function request(endpoint, { user, token, body } = {}) {
    return route(new Request(origin + '/sales/team-api/' + endpoint, {
      headers: { ...(user ? { cookie: user.cookie } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}),
        'content-type': 'application/json', origin },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    }));
  }
  function login(key, name, wecomName = name, admin = false, binding = 'verified') {
    const ident = { appId: 'cli_fixture', openId: key, name, tenantKey };
    const response = accounts.loginCompanyFeishu(ident, { tenantKey }, false);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, ident.appId, tenantKey);
    accounts.linkWeCom(session, { corpId, userId: key, name: wecomName }, binding);
    if (admin) assert.equal(accounts.setTeamOwner(session.person.id, ident.appId, tenantKey), true);
    return { cookie, person: session.person, userId: key };
  }
  const grants = new Map();
  const device = async (action, body, token) => {
    const response = await request('collector-device', { token, body: {
      action, collectorProtocolVersion: collectorDeviceProtocolVersion, ...body,
      ...(body.payload && { payload: { collectorProtocolVersion, ...body.payload } }),
    } });
    if (action === 'verify' && response.ok) {
      const grant = (await response.clone().json()).firstBackfill;
      if (grant) grants.set(token, grant);
    }
    return response;
  };
  const final = (token, fields = {}) => device('report', { state: 'ok', uploaded: 0, pendingClaim: 0,
    firstBackfill: { ...grants.get(token), receiptId: randomUUID() }, ...fields }, token);
  const browser = (user, action, body) => request('collector', { user, body: action && { action, ...body } });
  async function download(user, destination) {
    const response = await browser(user, 'download');
    assert.equal(response.status, 200);
    if (destination) {
      unzip(Buffer.from(await response.arrayBuffer()), destination);
      return JSON.parse(readFileSync(join(destination, 'InstallData', 'collector.json'), 'utf8'));
    }
    // The paired zip is inspected separately. The fixture can read the unused secret from
    // its actual binary response to exercise the browser API on every platform.
    const bytes = Buffer.from(await response.arrayBuffer()).toString('utf8');
    return JSON.parse(/\{"origin":"[^"]+","pairingCode":"[^"]+"\}/.exec(bytes)[0]);
  }
  async function pair(user, name = 'TEST-PC') {
    const { pairingCode } = await download(user);
    const secret = nonce();
    const { id } = await (await device('begin', { code: pairingCode, nonce: secret, name })).json();
    assert.equal((await browser(user, 'pair', { id })).status, 200);
    const { token } = await (await device('claim', { id, nonce: secret })).json();
    assert.ok(token);
    return { id, token };
  }
  function lead(user, externalId, name, minutes = 0, fields = {}) {
    const id = weComCustomerId(corpId, externalId);
    storage.insertCustomer({ id, owner: user.person, name, stage: '待首联', enteredAt: iso(minutes),
      wecom: { corpId, externalId, name, ...fields } });
    return id;
  }
  return { core, folder, config, statePath, storage, records, login, lead, request, device, final, browser, download, pair,
    advance(value) { at += value; }, now: () => at };
}

async function acceptBatch(app, admin, user) {
  const { batch } = await (await app.request('first-backfill', { user })).json();
  const response = await app.request('first-backfill-team', { user: admin, body: { action: 'accept', person: user.person.id, id: batch.id } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).state, 'accepted-with-exceptions');
}

test('missing, empty, corrupted or mis-versioned releases never become download actions', async t => {
  const app = fixture(t);
  const employee = app.login('employee', '员工');
  const directory = join(app.folder, 'collector-release');
  const zipPath = join(directory, 'collector-1.0.0.zip');
  const manifestPath = join(directory, 'release.json');
  const get = (path, user = employee) => app.request(path, { user });
  const state = async () => (await (await get('onboarding')).json()).steps.find(row => row.id === 'installer');
  const status = async (expectedState) => {
    const step = await state();
    assert.equal(step.availability, expectedState);
    assert.equal(step.action, null);
    const response = await get('collector?download=1');
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('content-disposition'), null);
    assert.equal((await response.json()).error, step.message);
  };
  assert.equal((await state()).action.state, 'ready');
  assert.equal(app.records.entries().length, 0);
  assert.equal((await app.request('collector?download=1')).status, 401);
  rmSync(zipPath);
  await status('invalid-package');
  writeFileSync(zipPath, '');
  await status('invalid-package');
  const otherVersion = packageFixture('1.0.1');
  writeFileSync(zipPath, otherVersion);
  await status('invalid-package');
  writeFileSync(manifestPath, JSON.stringify({ version: '1.0.0', sha256: sha(otherVersion) }));
  await status('invalid-package');
  rmSync(manifestPath);
  await status('not-published');
  assert.equal(app.records.entries().length, 0);
});

test('background updates are offered only to versions with a compatible startup supervisor', async t => {
  const app = fixture(t);
  const employee = app.login('employee', '销售');
  const { token } = await app.pair(employee);
  const folder = join(app.folder, 'collector-release');
  const bytes = packageFixture('1.1.7');
  writeFileSync(join(folder, 'collector-1.1.7.zip'), bytes);
  writeFileSync(join(folder, 'release.json'), JSON.stringify({
    version: '1.1.7', sha256: sha(bytes), autoUpdateFrom: '1.1.6',
  }));
  const update = async version => (await app.request('collector-device?version=' + version, { token })).json();
  assert.equal((await update('1.1.4')).release, null);
  assert.equal((await update('1.1.5')).release, null);
  assert.equal((await update('1.1.6')).release.version, '1.1.7');
  assert.equal((await update('1.1.7')).release, null);
  assert.equal((await app.browser(employee, 'download')).status, 200);
});

test('manual collection targets an owned device and waits for a new verified receipt', async t => {
  const app = fixture(t);
  const worker = app.login('sales', '销售');
  const other = app.login('other', '其他销售');
  const { id, token } = await app.pair(worker);
  const queue = (user = worker) => app.browser(user, 'request-sync', { id });
  const poll = async () => (await (await app.browser(worker)).json()).devices[0].manualCollection;
  assert.equal((await queue(other)).status, 404);
  const accepted = await queue();
  assert.equal(accepted.status, 202);
  const { manualCollection: initial } = await accepted.json();
  assert.equal(initial.status, 'queued');
  assert.equal((await (await queue()).json()).manualCollection.id, initial.id);
  const policy = async () => (await app.device('policy', {}, token)).json();
  assert.equal((await policy()).syncNow, true);
  const report = (state, uploaded = 0) => app.device('report', { state, uploaded, pendingClaim: 0 }, token);
  await report('offline');
  assert.equal((await poll()).status, 'queued');
  await report('busy');
  assert.equal((await poll()).status, 'running');
  assert.equal((await policy()).syncNow, undefined);
  assert.equal((await report('ok')).status, 403);
  const source = digest('manual-collection-source');
  assert.equal((await app.device('verify', { source, observed: { userId: worker.userId } }, token)).status, 200);
  assert.equal((await app.device('onboard', { payload: { action: 'confirm', source } }, token)).status, 200);
  assert.equal((await app.final(token)).status, 200);
  const receipt = await poll();
  assert.equal(receipt.id, initial.id);
  assert.equal(receipt.status, 'done');
  assert.equal(receipt.uploaded, 0);
  const second = await (await queue()).json();
  assert.notEqual(second.manualCollection.id, initial.id);
  await report('busy');
  await report('wecom-closed');
  assert.equal((await poll()).status, 'failed');
  assert.match((await poll()).message, /打开/);
  app.advance(11 * 60000);
  assert.equal((await queue()).status, 409);
});

test('workbench pairing binds the intended Feishu person, consumes one code and expires after 15 minutes', async t => {
  const app = fixture(t);
  const employee = app.login('owner', '飞书账号', '企微成员');
  const other = app.login('other', '另一员工');
  const config = await app.download(employee);
  assert.deepEqual(Object.keys(config).sort(), ['origin', 'pairingCode']);
  assert.equal(config.origin, origin);
  const secret = nonce();
  const begin = { code: config.pairingCode, nonce: secret, name: 'my machine' };
  const { id } = await (await app.device('begin', begin)).json();
  assert.deepEqual(await (await app.device('begin', begin)).json(), { id });
  assert.equal((await app.device('begin', { ...begin, nonce: nonce() })).status, 410);
  assert.deepEqual(await (await app.device('claim', { id, nonce: secret })).json(), { waiting: true });
  assert.equal((await app.browser(other, 'pair', { id })).status, 404);
  assert.equal((await app.request('collector?pair=' + id)).status, 401);
  assert.deepEqual(await (await app.request('collector?pair=' + id, { user: employee })).json(),
    { name: 'my machine', confirmed: false });
  assert.equal((await app.browser(employee, 'pair', { id })).status, 200);
  assert.equal((await app.device('begin', begin)).status, 410);
  assert.equal((await app.device('claim', { id, nonce: nonce() })).status, 410);
  const { token } = await (await app.device('claim', { id, nonce: secret })).json();
  assert.equal(app.records.get(id).personId, employee.person.id);
  assert.ok(!JSON.stringify(app.records.get(id)).includes(token));
  const expired = await app.download(employee);
  app.advance(15 * 60000);
  assert.equal((await app.device('begin', { ...begin, code: expired.pairingCode })).status, 410);
  assert.equal((await app.device('claim', { id, nonce: secret })).status, 410);
  assert.equal((await app.device('policy', {}, token)).status, 200);
  assert.equal((await app.browser(other, 'revoke', { id })).status, 404);
  await app.pair(employee, 'second machine');
  assert.equal((await (await app.browser(employee)).json()).devices.length, 2);
  assert.equal((await (await app.browser(other)).json()).devices.length, 0);
  assert.equal((await app.browser(employee, 'revoke', { id })).status, 200);
  assert.equal((await app.device('policy', {}, token)).status, 401);
});

test('the single-file installer joins the original sales session and stays in the workbench through verified sync', async t => {
  const app = fixture(t, { inlineInstaller: true });
  const employee = app.login('same-page', '销售', '测试销售');
  const otherSession = app.login('same-page', '销售', '测试销售');
  const other = app.login('another-person', '其他销售');
  app.lead(employee, 'first', '测试客户', -1);
  app.lead(employee, 'second', '陌生会话', -5);
  const onboarding = async (user, id = '') => (await app.request('onboarding' + (id ? '?install=' + id : ''), { user })).json();
  assert.equal((await onboarding(employee)).steps[2].action.type, 'prepare-install');
  const prepared = await app.browser(employee, 'prepare-install');
  assert.equal(prepared.status, 201);
  const { id, url } = await prepared.json();
  assert.equal((await onboarding(employee, id)).installPhase, 'waiting');
  assert.equal((await onboarding(otherSession, id)).installPhase, 'expired');
  assert.equal((await onboarding(other, id)).installPhase, 'expired');
  const download = user => app.request(url.split('/').at(-1), { user });
  assert.equal((await download()).status, 401);
  assert.equal((await download(other)).status, 410);
  assert.equal((await download(otherSession)).status, 410);
  const file = await download(employee);
  assert.equal(file.status, 200);
  assert.match(decodeURIComponent(file.headers.get('content-disposition')), /安装采集助手\.cmd/);
  const payload = (await file.text()).split('\r\n::SALES-WORKBENCH-ZIP::\r\n')[1];
  const bytes = Buffer.from(payload, 'base64');
  const config = JSON.parse(/\{"origin":"[^"]+","pairingCode":"[^"]+","waitInWorkbench":true\}/.exec(bytes.toString('utf8'))[0]);
  const archive = syntheticArchive(t);
  archive.message('new-message');
  archive.message('self-message', { direction: 'outgoing', from: fixtureOwn, at: iso(1) });
  archive.message('unknown-peer', { conversation: 'unknown', from: '12345678901234567' });
  writeFileSync(join(archive.folder, 'collector.json'), JSON.stringify(config));
  let saved;
  const storage = { read: async () => saved, async write(row) { saved = structuredClone(row); } };
  const device = await loadDevice(archive.folder, storage);
  device.name = 'SAME-PAGE-PC';
  const agent = createCollectorAssistant({ root: archive.folder, archiveHome: archive.archiveHome, device, storage,
    version: '1.0.0', checkClient: async () => ({ running: true, loggedIn: null }), checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    collect: async () => archive.collected('inline-batch', new Date(app.now()).toISOString()),
    openBrowser: () => assert.fail('the installer should leave the original browser tab in charge'),
    now: app.now, fetchImpl: (url, init) => app.core.routes.get('/sales/team-api')(new Request(url, init)) });
  await agent.tick();
  const connected = await onboarding(employee, id);
  assert.equal(connected.installPhase, 'confirm');
  assert.match(connected.steps[3].message, /SAME-PAGE-PC/);
  assert.equal(connected.steps[3].action.method, 'POST');
  assert.equal((await app.browser(otherSession, 'pair', { id })).status, 404);
  assert.equal((await app.browser(employee, 'pair', { id })).status, 200);
  assert.equal((await onboarding(employee, id)).installPhase, 'paired');
  assert.equal((await onboarding(employee, id)).steps.at(-1).status, 'todo');
  app.advance(3000);
  await agent.tick();
  assert.ok(saved.token);
  app.advance(60000);
  await agent.tick();
  const summary = await onboarding(employee, id);
  assert.equal(agent.status, 'ok');
  assert.equal(summary.steps.at(-1).status, 'todo');
  assert.equal(summary.batch.total, 2);
  assert.equal(saved.scheduleState.initialSyncDone, false);
  assert.equal((await onboarding(otherSession, id)).installPhase, 'expired');
  assert.match(summary.steps[3].message, /同步完成|同步正常/);
  const next = await (await app.browser(employee, 'prepare-install')).json();
  app.advance(15 * 60000);
  assert.equal((await onboarding(employee, next.id)).installPhase, 'expired');
});

test('an actual assistant pairs against the workbench route, checks the archive account and stops on revocation', async t => {
  const app = fixture(t, { notifyEnabledAt: iso(-1442) });
  const employee = app.login('owner', '飞书名字', '测试销售');
  const first = app.lead(employee, 'one', '测试客户', -1441);
  const historicalPeer = '12345678901234567';
  const historyLead = app.lead(employee, historicalPeer, '陌生会话', -20 * 24 * 60 - 1);
  const archive = syntheticArchive(t);
  const historical = iso(-20 * 24 * 60);
  archive.message('old-history', { conversation: 'unknown', from: historicalPeer, at: historical });
  archive.message('a', { at: iso(-1440) });
  archive.message('b', { direction: 'outgoing', from: fixtureOwn, at: iso(-1439) });
  archive.message('c', { conversation: 'unknown', from: '12345678901234567', at: iso(-1440) });
  const config = await app.download(employee);
  writeFileSync(join(archive.folder, 'collector.json'), JSON.stringify(config));
  let saved;
  const storage = { read: async () => saved, async write(value) { saved = structuredClone(value); } };
  const device = await loadDevice(archive.folder, storage);
  assert.equal(existsSync(join(archive.folder, 'collector.json')), false);
  device.name = 'DESKTOP-FIXTURE';
  let browser;
  let grabs = 0;
  let uploads = 0;
  let running = true;
  let loggedIn = true;
  let collector = 'idle';
  let disconnected = false;
  const agent = createCollectorAssistant({ root: archive.folder, archiveHome: archive.archiveHome, device, storage,
    version: '1.0.0', checkClient: async () => ({ running, loggedIn }), checkCollector: async () => collector,
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    collect: async () => { archive.collected(String(++grabs), new Date(app.now()).toISOString()); },
    openBrowser: url => { browser = new URL(url); }, now: app.now, log: () => undefined,
    fetchImpl(url, init) {
      if (disconnected) throw new Error('synthetic outage');
      assert.equal(new URL(url).origin, origin);
      const message = init.body && JSON.parse(init.body);
      if (message?.payload?.action === 'batch') uploads++;
      return app.core.routes.get('/sales/team-api')(new Request(url, init));
    } });
  await agent.tick();
  assert.equal(agent.status, 'pairing');
  const id = browser.searchParams.get('collectorPair');
  assert.ok(id);
  await app.browser(employee, 'pair', { id });
  app.advance(3000);
  await agent.tick();
  assert.ok(saved.token);
  app.advance(60000);
  await agent.tick();
  assert.equal(agent.status, 'ok');
  assert.ok(uploads > 0);
  const customers = await (await app.request('customers', { user: employee })).json();
  assert.equal(customers.leads.find(lead => lead.id === first).firstResponse.state, 'replied');
  const countTarget = () => app.storage.read(db => db.prepare('SELECT COUNT(*) n FROM local_chat_messages WHERE lead = ?').get(historyLead).n);
  assert.equal(countTarget(), 2);
  // The remaining exercise covers everyday recovery after an explicitly audited switch.
  const admin = app.login('recovery-admin', '管理员', '管理员', true);
  const batch = (await (await app.request('first-backfill', { user: employee })).json()).batch;
  assert.equal((await app.request('first-backfill-team', { user: admin, body: { action: 'rescan', person: employee.person.id, id: batch.id } })).status, 200);
  assert.equal((await app.device('report', { state: 'upload-failed', uploaded: 0, pendingClaim: 0 }, saved.token)).status, 200);
  await acceptBatch(app, admin, employee);
  // Model a prior checkpoint that indexed the archive but skipped this older message.
  const checkpointFile = join(archive.folder, 'checkpoint.json');
  const checkpoint = JSON.parse(readFileSync(checkpointFile, 'utf8'));
  for (const row of Object.values(checkpoint.sources)) delete row.historyComplete;
  writeFileSync(checkpointFile, JSON.stringify(checkpoint));
  app.storage.transaction(() => app.storage.read(db => db.prepare('DELETE FROM local_chat_messages WHERE lead = ? AND sent_at = ?')
    .run(historyLead, historical)));
  assert.equal(countTarget(), 1);
  app.advance(1000);
  await agent.tick(true);
  assert.equal(agent.status, 'ok');
  assert.equal(countTarget(), 2);
  const afterBackfill = uploads;
  app.advance(1000);
  await agent.tick(true);
  assert.equal(uploads, afterBackfill);
  assert.equal(countTarget(), 2);

  for (const [condition, state] of [
    [() => { running = false; }, 'wecom-closed'],
    [() => { running = true; loggedIn = false; }, 'wecom-login'],
    [() => { loggedIn = true; collector = 'unavailable'; }, 'incompatible'],
    [() => {
      collector = 'idle';
      archive.write(db => db.prepare("UPDATE participants SET display_name = '另一个销售' WHERE participant_id = ?").run(fixtureOwn));
    }, 'wrong-account'],
  ]) {
    condition();
    app.advance(60000);
    const previous = uploads;
    await agent.tick(true);
    assert.equal(agent.status, state);
    assert.equal(uploads, previous);
    const [view] = (await (await app.browser(employee)).json()).devices;
    assert.equal(view.state, state);
    assert.equal(view.guide, collectorStatuses[state][1]);
  }
  disconnected = true;
  app.advance(60000);
  await agent.tick(true);
  assert.equal(agent.status, 'offline');
  disconnected = false;
  await agent.tick();
  assert.equal(agent.status, 'wrong-account');
  assert.equal((await (await app.browser(employee)).json()).devices[0].state, 'wrong-account');
  const previous = { grabs, uploads };
  await app.browser(employee, 'revoke', { id });
  await agent.tick(true);
  assert.equal(agent.status, 'revoked');
  assert.equal(saved.revoked, true);
  assert.equal(saved.token, undefined);
  await agent.tick(true);
  assert.deepEqual({ grabs, uploads }, previous);
});

test('team gateway carries verified device auth and ZIP download headers through an isolated port', async t => {
  const app = fixture(t);
  const user = app.login('gateway', '企微成员');
  const { token } = await app.pair(user);
  let local;
  const gateway = createSalesGateway({ readConfig: () => ({ origin: new URL(origin) }), upstream: origin,
    fetchImpl(url, init) {
      assert.equal(new URL(url).origin, origin);
      return app.core.routes.get('/sales/team-api')(new Request(url, init));
    } });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => gateway.close(resolve)));
  local = new URL('http://127.0.0.1:' + gateway.address().port);
  const post = (endpoint, headers, action) => new Promise((resolve, reject) => {
    const req = httpRequest(new URL('/sales/team-api/' + endpoint, local), { method: 'POST',
      headers: { host: new URL(origin).host, 'content-type': 'application/json', ...headers },
      agent: false, signal: AbortSignal.timeout(5000),
    }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers }));
      } catch (error) { reject(error); }
    });
    req.once('error', reject);
    req.end(JSON.stringify({ action }));
  });
  const bearer = { authorization: 'Bearer ' + token };
  assert.equal((await post('collector-device', bearer, 'policy')).status, 403);
  assert.equal((await post('collector-device', { ...bearer, origin }, 'policy')).status, 200);
  assert.equal((await post('collector', { ...bearer, origin }, 'download')).status, 401);
  const download = await post('collector', { origin, cookie: user.cookie }, 'download');
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /SalesCollector\.zip/);
  assert.equal(Buffer.from(await download.arrayBuffer()).readUInt32LE(0), 0x04034b50);
});

test('account discovery orders active data by message database mtime and never treats a local numeric identifier as userid', t => {
  const archive = syntheticArchive(t);
  const roots = [join(archive.folder, 'first'), join(archive.folder, 'second')];
  roots.forEach((folder, index) => {
    mkdirSync(folder);
    for (const filename of ['message.db', 'session.db', 'user.db']) writeFileSync(join(folder, filename), '');
    utimesSync(join(folder, 'message.db'), index * 10 + 1000, index * 10 + 1000);
  });
  assert.deepEqual(discoverArchiveAccounts(archive.archiveHome, roots).map(row => row.directory),
    roots.toReversed().map(root => realpathSync.native(root)));
  archive.message('greeting', { direction: 'outgoing', from: fixtureOwn });
  const source = archive.write(db => archiveSource(db, fixtureSource, 'installation', new Set()));
  assert.equal(source.userId, '');
  const expected = { userId: fixtureOwn, name: 'Alice' };
  const leads = [{ id: 'a', name: 'Client A', wecom: { externalId: 'one' } }, { id: 'b', name: 'Client B', wecom: { externalId: 'two' } }];
  assert.equal(checkArchiveAccount({ name: 'alice', customers: ['Client A', 'Client B', 'Unmatched'] }, expected, leads), true);
  assert.equal(checkArchiveAccount({ name: 'Alice', customers: ['Client A', 'Client A'] }, expected, leads), false);
  assert.equal(checkArchiveAccount({ name: 'Alice', customers: ['Client A', 'Client B', 'c', 'd', 'e', 'f', 'g'] }, expected, leads), false);
  assert.equal(checkArchiveAccount({ name: 'Other', customers: ['Client A', 'Client B'] }, expected, leads), false);
  assert.equal(checkArchiveAccount({ userId: fixtureOwn }, expected, leads), true);
  assert.equal(checkArchiveAccount({ userId: 'another', name: 'Alice', customers: ['Client A', 'Client B'] }, expected, leads), false);
});

test('system contact-add signals and first genuine outgoing timestamps stay separate from the chat body', t => {
  const archive = syntheticArchive(t);
  archive.message('regular');
  archive.message('unrelated', { type: 'system', body: '修改了联系人备注', at: iso(-4) });
  archive.message('done', { type: 'system', body: null, payload: '{"text":"已添加你为联系人"}', at: iso(-3) });
  archive.message('placeholder', { from: fixtureOwn, type: 'unsupported', direction: 'outgoing', raw: 1002, at: iso(-1) });
  archive.message('real', { from: fixtureOwn, type: 'text', direction: 'outgoing', at: iso(1) });
  const { conversations: [chat] } = archive.write(db => archiveSource(db, fixtureSource, 'install', new Set()));
  assert.equal(chat.addedAt, iso(-3));
  assert.equal(chat.firstOutgoingAt, iso(1));
  assert.equal(chat.messages.length, 3);
  assert.ok(chat.messages.every(message => !message.text.includes('已添加')));
  archive.write(db => db.exec("INSERT INTO conversations VALUES ('addition-only', '新客户', 'direct', NULL)"));
  archive.message('without-body', { conversation: 'addition-only', type: 'system', body: '已添加联系人', at: iso(2) });
  const only = archive.write(db => archiveSource(db, fixtureSource, 'install', new Set())).conversations
    .find(row => row.name === '新客户');
  assert.equal(only.addedAt, iso(2));
  assert.deepEqual(only.messages, []);
});

test('matching uses inclusive five-minute addition and thirty-minute greeting windows with ambiguity and conflicts guarded', () => {
  const backup = { id: 'second', name: 'Other', enteredAt: iso(8), wecom: {} };
  const lead = { id: 'first', name: 'Fixture', enteredAt: iso(0), wecom: {} };
  let result = matchConversation({ addedAt: iso(5), name: lead.name }, [lead, { ...backup, enteredAt: iso(12) }]);
  assert.deepEqual([result.decision, result.method, result.leadId], ['bind', 'added-time', lead.id]);
  assert.match(result.suggestions[0].reasons[1], /5 ??/);
  assert.equal(matchConversation({ addedAt: iso(0) }, [lead]).decision, 'suggest');
  assert.equal(matchConversation({ addedAt: iso(-1), name: lead.name }, [lead]).method, 'added-time');
  assert.equal(matchConversation({ addedAt: iso(-1.01) }, [lead]).decision, 'none');
  assert.equal(matchConversation({ addedAt: iso(4), name: lead.name }, [lead, { ...backup, enteredAt: iso(4) }]).decision, 'suggest');
  assert.equal(matchConversation({ addedAt: iso(8), name: lead.name }, [lead, backup]).decision, 'suggest');
  result = matchConversation({ name: lead.name, firstOutgoingAt: iso(30) }, [lead]);
  assert.equal(result.method, 'name+greeting');
  assert.equal(matchConversation({ firstOutgoingAt: iso(0) }, [lead]).decision, 'suggest');
  assert.equal(matchConversation({ firstOutgoingAt: iso(30.01) }, [lead]).decision, 'none');
  assert.equal(matchConversation({ firstOutgoingAt: iso(-1), name: lead.name }, [lead]).method, 'name+greeting');
  assert.equal(matchConversation({ firstOutgoingAt: iso(-1.01) }, [lead]).decision, 'none');
  assert.equal(matchConversation({ firstOutgoingAt: iso(10), name: lead.name }, [lead, backup]).decision, 'suggest');
});

test('first backfill keeps name-only claims pending, replays a lost final and defers connection-day chats to 19:05', async t => {
  const app = fixture(t, { collector: { mode: 'daily_once', dailyAt: '19:05' } });
  const connectAt = Date.parse('2026-12-02T10:00:00+08:00');
  app.advance(connectAt - app.now());
  const cutoff = Date.parse('2026-12-01T23:59:59.999+08:00');
  const admin = app.login('batch-admin', '主管理员', '主管理员', true);
  const seller = app.login('batch-seller', '销售甲');
  const other = app.login('batch-other', '销售乙');
  const target = app.lead(seller, 'external-unrelated', '测试客户', -20000);
  const { id, token } = await app.pair(seller);
  const archive = syntheticArchive(t);
  archive.message('historical', { at: new Date(cutoff - 1000).toISOString() });
  archive.message('reply', { direction: 'outgoing', from: fixtureOwn, at: new Date(cutoff).toISOString() });
  archive.message('midnight', { at: new Date(cutoff + 1).toISOString() });
  archive.message('morning', { direction: 'outgoing', from: fixtureOwn, at: '2026-12-02T09:00:00+08:00' });
  const peer = '12345678901234567';
  const todayOnly = app.lead(seller, peer, '陌生会话');
  archive.message('new-thread', { conversation: 'unknown', from: peer, at: '2026-12-02T09:30:00+08:00' });
  archive.write(db => db.prepare('UPDATE participants SET metadata_json = ? WHERE participant_id = ?')
    .run(JSON.stringify({ wecom_userid: seller.userId, corp_id: corpId }), fixtureOwn));
  let nativeReads = 0, loseFinal = false, clientOpen = true;
  const finals = [];
  const device = { origin, token, installation: 'first-backfill-pc' };
  const agent = createCollectorAssistant({ root: archive.folder, archiveHome: archive.archiveHome, device, version: '1.0.0',
    jitterMs: 0, storage: { write: async () => {} }, now: app.now, log() {}, checkClient: () => ({ running: clientOpen, loggedIn: clientOpen }),
    checkCollector: () => 'idle', discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    collect: () => archive.collected('scan-' + ++nativeReads, new Date(app.now()).toISOString()),
    async fetchImpl(url, init) {
      const message = JSON.parse(init.body);
      const response = await app.core.routes.get('/sales/team-api')(new Request(url, init));
      if (message.firstBackfill) {
        finals.push(message.firstBackfill);
        if (loseFinal) { loseFinal = false; throw new Error('连接中断'); }
      }
      return response;
    } });
  const progress = async (user = seller, query = '') => (await (await app.request('first-backfill' + query, { user })).json()).batch;
  await agent.tick();
  const pending = await progress();
  assert.equal(pending.state, 'collecting');
  assert.equal(pending.total, 2);
  assert.equal(pending.cutoffDate, '2026-12-01');
  assert.equal(pending.rows.find(row => row.id === todayOnly).label, '本机无会话');
  assert.equal(pending.rows[0].label, '待认领');
  assert.equal(pending.pending, 1);
  assert.equal(app.records.get(id).firstSuccessAt, null);
  assert.equal(device.scheduleState.initialSyncDone, false);
  const scoped = await (await app.request('customers?view=bootstrap', { user: seller })).json();
  assert.equal(scoped.collection.reviewRequired, true);
  assert.equal(await progress(other, '?person=' + seller.person.id), null);
  const action = { action: 'accept', person: seller.person.id, id: pending.id };
  assert.equal((await app.request('first-backfill-team', { user: seller, body: action })).status, 403);
  const local = createLocalWeComChats(app.folder, { storage: app.storage, corpId: () => corpId });
  assert.equal(local.autoResolveClaims(() => [app.storage.getCustomer(target).body]).attached, 0);
  assert.equal(local.summary({ id: target, owner: seller.person }).count, 0);
  app.lead(seller, 'late-customer', '新进客户');
  const claim = pending.claims[0];
  const claimed = await app.request('customer-claims', { user: seller, body: { action: 'attach', id: claim.id, customerId: target } });
  assert.equal(claimed.status, 200, await claimed.clone().text());
  assert.equal((await (await app.device('policy', {}, token)).json()).syncNow, true);
  loseFinal = true;
  clientOpen = false;
  await agent.tick();
  const organising = await progress();
  assert.equal(organising.state, 'organising');
  assert.equal(organising.total, 2);
  assert.equal(organising.collected, 1);
  assert.equal(local.summary({ id: target, owner: seller.person }).count, 2);
  assert.equal(nativeReads, 1);
  assert.equal(device.scheduleState.initialSyncDone, false);
  const before = app.records.get(id).lastCompletedAt;
  app.advance(1000);
  await agent.tick();
  assert.deepEqual(finals.at(-1), finals.at(-2));
  assert.equal(app.records.get(id).lastCompletedAt, before);
  assert.equal(app.storage.doc('first-backfill-receipts').entries().length, 2);
  await acceptBatch(app, admin, seller);
  assert.equal(app.storage.doc('first-backfill-audit').entries().at(-1)[1].by, admin.person.id);
  await agent.tick();
  assert.equal(device.scheduleState.initialSyncDone, true);
  assert.equal(app.records.get(id).evidenceCutoffAt, cutoff);
  clientOpen = true;
  const daily = async user => {
    const response = await app.request('daily?view=personnel-preview&date=2026-12-02', { user });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).activity.find(row => row.id === seller.person.id);
  };
  assert.equal((await daily(seller)).chatFollowed, 0);
  app.advance(Date.parse('2026-12-02T19:04:59.999+08:00') - app.now());
  await agent.tick();
  assert.equal(nativeReads, 1);
  app.advance(1);
  await agent.tick();
  assert.equal(nativeReads, 2);
  assert.equal(app.records.get(id).lastUploaded, 3);
  assert.equal(local.summary({ id: target, owner: seller.person }).count, 4);
  assert.equal(local.summary({ id: todayOnly, owner: seller.person }).count, 1);
  const eveningSession = app.login('batch-seller', '销售甲');
  assert.equal((await daily(eveningSession)).chatFollowed, 1);
  assert.equal((await progress(eveningSession)).collected, 1);
  await agent.tick();
  assert.equal(nativeReads, 2);

  // Exercise the normal table timer against the chats acknowledged by the real collector route.
  const writes = [];
  const feishu = { async authorized(path, options) {
    if (path.includes('/records/search?')) return { data: { items: [], has_more: false } };
    if (path.includes('/fields?')) return { data: { items: ['客户编号', '聊天条数'].map(field_name => ({ field_name })), has_more: false } };
    assert.match(path, /batch_create$/);
    writes.push(...options.payload.records);
    return { data: { records: options.payload.records.map((_, i) => ({ record_id: 'rec' + i })) } };
  } };
  const table = createAiTableFill({ folder: app.folder, load: () => [target, todayOnly].map(id => app.storage.getCustomer(id).body),
    readMessages: lead => local.summary(lead, true, -1).messages, analysis: { latest: () => null }, hasModel: () => false,
    settings: () => ({ base: 'base', table: 'table', at: '19:15' }), feishu: () => feishu, now: app.now, logger: {},
    timezoneClock: at => new Date(at + 8 * 3600000).toISOString().slice(11, 16), dateFor: () => '2026-12-02' });
  await table.tick();
  assert.equal(writes.length, 0);
  app.advance(10 * 60000);
  await table.tick();
  await table.tick();
  assert.deepEqual(writes.map(row => row.fields.聊天条数), [4, 1]);
});

test('urgent polling switches within sixty seconds, prevents overlap and shares its exact freshness boundary with first response', async t => {
  let at = 0;
  let interval = normalInterval;
  let running;
  const starts = [];
  const schedule = createCollectionSchedule({ policy: async () => ({ interval }), now: () => at, unavailable: impossible,
    collect: async () => { starts.push(at); await running; } });
  await schedule.run();
  at = 15000;
  await schedule.run();
  interval = urgentInterval;
  for (at = 30000; at < 60000; at += 15000) await schedule.run();
  let finish;
  running = new Promise(resolve => { finish = resolve; });
  const second = schedule.run();
  await schedule.run(true);
  assert.deepEqual(starts, [0, urgentInterval]);
  finish();
  await second;
  interval = normalInterval;
  at = urgentInterval + normalInterval - 1;
  await schedule.run();
  assert.equal(starts.length, 2);
  at++;
  await schedule.run();
  assert.equal(starts.length, 3);

  const app = fixture(t, { collector: { mode: 'realtime' } });
  const user = app.login('seller', '销售');
  const id = app.lead(user, 'new', '客户');
  const { token } = await app.pair(user);
  const policy = async () => (await (await app.device('policy', {}, token)).json()).interval;
  assert.equal(await policy(), urgentInterval);
  const source = digest('source');
  const proof = await (await app.device('verify', { source, observed: { userId: user.userId }, archiveCutoffAt: app.now() }, token)).json();
  assert.equal(proof.state, 'ok');
  const send = payload => app.device('onboard', { payload: { source, ...payload } }, token);
  await send({ action: 'confirm' });
  await send({ action: 'identify', conversation: digest('conversation'), externalId: 'new', addedAt: iso(0) });
  assert.equal((await app.final(token, { evidenceCutoffAt: proof.firstBackfill.cutoff })).status, 200);
  const state = async () => (await (await app.request('customers', { user })).json()).leads[0].firstResponse.state;
  assert.equal(await state(), 'unknown'); // Yesterday’s evidence cannot establish today's waiting state.
  const admin = app.login('poll-admin', '管理员', '管理员', true);
  await acceptBatch(app, admin, user);
  assert.equal((await app.device('report', { state: 'ok', uploaded: 0, pendingClaim: 0, evidenceCutoffAt: app.now() }, token)).status, 200);
  app.advance(urgentFreshness);
  assert.equal(await state(), 'waiting');
  app.advance(1);
  assert.equal(await state(), 'unknown');
  assert.equal(await policy(), urgentInterval);
  assert.equal((await app.request('first-response', { user, body: { customerId: id } })).status, 200);
  assert.equal(await policy(), normalInterval);
});

test('a second verified device corroborates a bound customer; stale batches cannot upload after revocation', async t => {
  const app = fixture(t, { collector: { mode: 'realtime' } });
  const user = app.login('seller', '销售');
  const target = app.lead(user, 'lead', '测试客户');
  const first = await app.pair(user);
  const second = await app.pair(user, 'laptop');
  async function connect({ token }, machine) {
    const source = digest(machine);
    await app.device('verify', { source, observed: { userId: user.userId } }, token);
    assert.equal((await app.device('onboard', { payload: { action: 'confirm', source } }, token)).status, 200);
    return async (key, participant) => {
      const send = payload => app.device('onboard', { payload: { source, ...payload } }, token);
      const clues = { conversation: digest(key), participantId: participant, name: '测试客户', firstOutgoingAt: iso(1) };
      const result = await send({ action: 'identify', ...clues });
      const grant = await result.clone().json();
      if (!grant.admission) return result;
      return send({ action: 'batch', kind: 'unclassified', batch: digest([key, participant]), ...clues, admission: grant.admission,
        messages: [{ id: digest(key + 'msg'), at: iso(1), direction: 'outgoing', text: 'hello' }] });
    };
  }
  const one = await connect(first, 'one');
  const admin = app.login('device-admin', '管理员', '管理员', true);
  await app.device('report', { state: 'upload-failed', uploaded: 0, pendingClaim: 0 }, first.token);
  await acceptBatch(app, admin, user);
  const two = await connect(second, 'two');
  assert.equal((await (await one('a', '12345')).json()).customerId, target);
  assert.equal((await (await two('b', '98765')).json()).customerId, target);
  assert.equal((await (await two('c', '77777')).json()).code, 'REVIEW_REQUIRED');
  await app.browser(user, 'revoke', { id: second.id });
  assert.equal((await two('b', '98765')).status, 401);
  assert.equal((await (await one('a', '12345')).json()).customerId, target);
  assert.equal(app.storage.read(db => db.prepare('SELECT count(*) n FROM employee_chat_participants').get().n), 2);
});

test('an employee can verify the work account and sync from an empty workbench without company backfill', async t => {
  const app = fixture(t, { ready: false });
  const admin = app.login('boss', '老板', '老板', true);
  const user = app.login('seller', '销售', '销售', false, 'pending-verify');
  const { id, token } = await app.pair(user);
  const source = digest('desktop');
  const observed = { name: '销售', organization: '公司', fingerprint: digest('local-account'), customers: [] };
  const verify = async (profile, forToken = token) => (await app.device('verify', { source, observed: profile, archiveCutoffAt: app.now() }, forToken)).json();
  const policy = async () => (await app.device('policy', {}, token)).json();
  assert.equal((await policy()).backfill, true);
  assert.equal((await verify({ name: '销售' })).state, 'account-identify');
  assert.equal((await verify(observed)).state, 'account-confirmation');
  const onboarding = async () => (await app.request('onboarding?device=' + id, { user })).json();
  const stage = (await onboarding()).steps.find(step => step.id === 'collector');
  assert.match(stage.message, /销售.*公司/);
  const { action, ...details } = stage.action.body;
  assert.equal((await app.browser(admin, action, details)).status, 404);
  assert.equal((await app.browser(user, action, { ...details, challenge: 'expired' })).status, 409);
  assert.equal((await app.device('onboard', { payload: { action: 'confirm', source } }, token)).status, 403);
  assert.equal((await app.browser(user, action, details)).status, 200);
  assert.equal((await policy()).syncNow, true);
  const proof = await verify(observed);
  assert.equal(proof.state, 'ok');
  assert.equal((await app.device('onboard', { payload: { action: 'confirm', source } }, token)).status, 200);
  assert.equal((await app.final(token, { evidenceCutoffAt: proof.firstBackfill.cutoff })).status, 200);
  assert.match((await onboarding()).steps.at(-1).message, /待管理员验收/);
  const approved = await app.request('first-backfill-team', { user: admin, body: { action: 'approve', person: user.person.id, id: proof.firstBackfill.id } });
  assert.equal(approved.status, 200);
  assert.equal((await onboarding()).steps.at(-1).status, 'done');
  const another = app.login('other-seller', '销售');
  const otherDevice = await app.pair(another);
  assert.equal((await verify(observed, otherDevice.token)).state, 'wrong-account');
  assert.equal((await verify({ userId: another.userId, customers: [] }, otherDevice.token)).state, 'ok');
  assert.equal((await app.browser(admin, 'backfill')).status, 404);
  assert.equal(existsSync(app.statePath), false);
});

test('offboarding revokes a sales login and device while preserving the customer file', async t => {
  const app = fixture(t);
  const admin = app.login('boss', '老板', '老板', true);
  const user = app.login('seller', '销售');
  const customer = app.lead(user, 'customer', '客户');
  const { token } = await app.pair(user);
  assert.equal((await app.device('policy', {}, token)).status, 200);
  const body = { action: 'disable', id: user.person.id };
  assert.equal((await app.request('people', { user, body })).status, 403);
  const managed = await app.request('people', { user: admin, body });
  assert.equal(managed.status, 200);
  const person = (await managed.json()).people.find(row => row.id === user.person.id);
  assert.equal(person.status, 'disabled');
  assert.equal(person.customerCount, 0);
  assert.equal((await app.request('customers', { user })).status, 403);
  assert.equal((await app.device('policy', {}, token)).status, 401);
  const handed = app.storage.getCustomer(customer);
  assert.equal(handed.owner_id, admin.person.id);
  assert.equal(handed.body.events[0].fromOwner.id, user.person.id);
  assert.equal(handed.body.events[0].reason, '销售岗位移除交接');
});

test('legacy policy keeps update access but denies collection, while exact user ID can verify without outgoing history', async t => {
  const app = fixture(t);
  const user = app.login('new-seller', '新人', '企微姓名', false, 'pending-verify');
  const { id, token } = await app.pair(user);
  const source = digest('new-device-source');
  const old = await (await app.device('policy', { collectorProtocolVersion: undefined }, token)).json();
  assert.equal(old.backfill, false);
  assert.equal(old.code, 'COLLECTOR_UPGRADE_REQUIRED');
  assert.equal((await app.request('collector-device?version=0.9.0', { token })).status, 200);
  assert.equal((await (await app.device('verify', { source, observed: {} }, token)).json()).state, 'account-identify');
  const register = version => app.device('onboard', { payload: { action: 'confirm', source, collectorProtocolVersion: version } }, token);
  const unverified = await register(collectorProtocolVersion);
  assert.equal(unverified.status, 403);
  assert.equal((await unverified.json()).code, 'VERIFICATION_EXPIRED');
  const observed = { userId: user.userId, name: '不同的本地昵称', tenant: tenantKey, corpId, deviceSource: source, customers: [] };
  for (const mismatch of [{ tenant: 'other' }, { corpId: 'wwOther' }, { deviceSource: digest('another') }]) {
    assert.equal((await (await app.device('verify', { source, observed: { ...observed, ...mismatch } }, token)).json()).state, 'wrong-account');
  }
  assert.equal((await (await app.device('verify', { source, observed }, token)).json()).state, 'ok');
  const legacy = await register(undefined);
  assert.equal(legacy.status, 426);
  assert.equal((await legacy.json()).code, 'COLLECTOR_UPGRADE_REQUIRED');
  assert.equal((await register(collectorProtocolVersion)).status, 200);
  assert.equal((await app.final(token)).status, 200);
  const [view] = (await (await app.browser(user)).json()).devices;
  assert.equal(view.id, id);
  assert.equal(view.state, 'ok');
  assert.equal(view.evidenceCutoffAt, null);
  assert.equal((await (await app.request('wecom-status', { user })).json()).bindingStatus, 'verified');
});

test('auto-renews verification during backfill and keeps heartbeat, completion and evidence times independent', async t => {
  const app = fixture(t);
  const user = app.login('seller', '测试销售', '测试销售', false, 'pending-verify');
  const customer = app.lead(user, fixturePeer, '测试客户');
  const { id, token } = await app.pair(user);
  const archive = syntheticArchive(t);
  archive.message('message-one', { at: iso(-1440) });
  archive.message('seller-reply', { direction: 'outgoing', from: fixtureOwn, at: iso(-1439) });
  archive.write(db => db.prepare('UPDATE participants SET metadata_json = ? WHERE participant_id = ?')
    .run(JSON.stringify({ wecom_userid: user.userId, corp_id: corpId }), fixtureOwn));
  const device = { origin, token, installation: 'recovery-installation' };
  const batches = [];
  const errors = [];
  let verifies = 0;
  let collected = false;
  let forceRenew = true;
  const agent = createCollectorAssistant({ root: archive.folder, archiveHome: archive.archiveHome, device, version: '1.0.0',
    storage: { write: async () => {} }, now: app.now, log: () => {}, checkClient: () => ({ running: true, loggedIn: true }),
    checkCollector: () => 'idle', discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    collect() { assert.equal(collected, false); collected = true; archive.collected('large', iso(0)); },
    async fetchImpl(url, init) {
      const message = init.body && JSON.parse(init.body);
      if (message?.action === 'verify') verifies++;
      if (message?.payload?.action === 'batch') {
        batches.push(message.payload);
        if (forceRenew) { forceRenew = false; app.advance(normalFreshness + 1); }
      }
      const response = await app.core.routes.get('/sales/team-api')(new Request(url, init));
      if (!response.ok) errors.push([response.status, (await response.clone().json()).code]);
      return response;
    },
  });
  await agent.tick(true);
  assert.equal(agent.status, 'ok');
  assert.equal(device.revoked, undefined);
  assert.equal(verifies, 2);
  assert.deepEqual(errors, [[403, 'VERIFICATION_EXPIRED']]);
  assert.deepEqual(batches[0], batches[1]);
  assert.equal(app.storage.read(db => db.prepare('SELECT count(*) n FROM local_chat_messages WHERE lead = ?').get(customer).n), 2);
  const view = async () => (await (await app.browser(user)).json()).devices[0];
  const completed = await view();
  assert.equal(completed.lastSuccessAt, app.now());
  const priorDayEnd = Date.parse('2026-11-23T23:59:59.999+08:00');
  assert.equal(completed.evidenceCutoffAt, priorDayEnd);
  app.advance(4 * 60000);
  await agent.heartbeat();
  const alive = await view();
  assert.equal(alive.lastHeartbeatAt, app.now());
  assert.equal(alive.lastReportAt, completed.lastReportAt);
  assert.equal(alive.state, 'ok');
  await app.device('report', { state: 'wecom-closed', uploaded: 0, pendingClaim: 0 }, token);
  assert.equal((await view()).lastSuccessAt, completed.lastSuccessAt);
  assert.equal((await view()).evidenceCutoffAt, priorDayEnd);
  await app.browser(user, 'revoke', { id });
  await agent.heartbeat();
  assert.equal(agent.status, 'revoked');
  assert.deepEqual(errors.at(-1), [401, 'DEVICE_REVOKED']);
});

test('a new employee with no outgoing archive stays online, sends no conversation clues, and collects again once evidence exists', async t => {
  const app = fixture(t);
  const user = app.login('new-worker', '测试销售', '测试销售', false, 'pending-verify');
  app.lead(user, fixturePeer, '测试客户');
  const { token } = await app.pair(user);
  const archive = syntheticArchive(t);
  archive.message('first-incoming', { at: iso(-1440) });
  const messages = [];
  let runs = 0;
  const agent = createCollectorAssistant({ root: archive.folder, archiveHome: archive.archiveHome,
    device: { origin, token, installation: 'new-worker-installation' }, version: '1.0.0',
    storage: { write: async () => {} }, now: app.now, log: () => {}, checkClient: () => ({ running: true, loggedIn: true }),
    checkCollector: () => 'idle', discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    collect() { archive.collected('new-account-' + ++runs, new Date(app.now()).toISOString()); },
    fetchImpl(url, init) {
      messages.push(JSON.parse(init.body));
      return app.core.routes.get('/sales/team-api')(new Request(url, init));
    },
  });
  await agent.tick();
  assert.equal(agent.status, 'account-identify');
  assert.ok(!messages.some(row => row.action === 'onboard'));
  assert.deepEqual(messages.find(row => row.action === 'verify').observed.customers, []);
  assert.equal((await (await app.browser(user)).json()).devices[0].lastHeartbeatAt, start);
  assert.equal((await (await app.request('wecom-status', { user })).json()).bindingStatus, 'pending-verify');

  archive.message('first-outgoing', { from: fixtureOwn, direction: 'outgoing' });
  archive.write(db => db.prepare('UPDATE participants SET metadata_json = ? WHERE participant_id = ?')
    .run(JSON.stringify({ wecom_userid: user.userId }), fixtureOwn));
  app.advance(urgentInterval);
  await agent.tick(true);
  assert.equal(runs, 2);
  assert.ok(messages.some(row => row.payload?.action === 'batch'));
  assert.equal(agent.status, 'ok');
});

test('coverage and bulk recognition use each claim’s top eligible candidate and roll back atomically', async t => {
  const app = fixture(t);
  const admin = app.login('boss', '老板', '老板', true);
  const user = app.login('seller', '销售');
  const ids = [app.lead(user, 'first', '客户A', -8000), app.lead(user, 'second', '客户B', -8000)];
  const { token } = await app.pair(user);
  const source = digest('scope');
  await app.device('verify', { source, observed: { userId: user.userId } }, token);
  const send = payload => app.device('onboard', { payload: { source, ...payload } }, token);
  await send({ action: 'confirm' });
  for (const [i, name] of ['客户A', '客户B', '未匹配'].entries()) {
    await send({ action: 'observe', conversation: digest(i), participantId: String(12345 + i), name });
  }
  assert.equal((await (await send({ action: 'identify', conversation: digest(2), participantId: '12347', name: '未匹配' })).json()).eligible, false);
  const get = async user => (await (await app.request('customer-claims', { user })).json());
  const before = await get(admin);
  assert.equal((await get(user)).coverage, undefined);
  assert.deepEqual(before.coverage.find(row => row.ownerId === user.person.id),
    { ownerId: user.person.id, name: user.person.name, total: 3, bound: 0, suggested: 2, none: 1 });
  assert.ok(before.coverage.some(row => row.ownerId === admin.person.id && row.total === 0));
  const picks = ids.map(customerId => ({ id: before.claims.find(row => row.suggestions[0]?.leadId === customerId).id, customerId }));
  const bulk = (user, selections) => app.request('customer-claims', { user, body: { action: 'attach-bulk', selections } });
  assert.equal((await bulk(user, picks)).status, 403);
  const stale = { id: 'claim-' + digest('missing'), customerId: picks[1].customerId };
  assert.equal((await bulk(admin, [picks[0], stale])).status, 404);
  assert.equal((await get(admin)).claims.length, 3);
  assert.equal((await bulk(admin, [{ id: picks[0].id, customerId: picks[1].customerId }])).status, 409);
  assert.equal((await bulk(admin, [picks[0], { ...picks[1], customerId: picks[0].customerId }])).status, 409);
  assert.deepEqual(await (await bulk(admin, picks)).json(), { ok: true, attached: 2 });
  assert.equal((await bulk(admin, picks)).status, 200);
  const after = await get(admin);
  assert.equal(after.claims.length, 1);
  assert.deepEqual(after.coverage.find(row => row.ownerId === user.person.id),
    { ownerId: user.person.id, name: user.person.name, total: 3, bound: 2, suggested: 0, none: 1 });
});

test('broken updates keep the running version, and only verified newer bytes stage atomically', async t => {
  const root = temporary(t);
  const old = join(root, 'current.txt');
  writeFileSync(old, '1.0.0');
  const zip = packageFixture('1.0.1');
  const download = async () => new Response(zip);
  assert.equal(await stageUpdate({ root, version: '1.0.0', release: { version: '1.0.0', sha256: sha(zip) }, download: impossible }), false);
  await assert.rejects(stageUpdate({ root, version: '1.0.0', release: { version: '1.0.1', sha256: sha('corrupt') }, download }), /校验失败/);
  assert.equal(existsSync(join(root, 'update.json')), false);
  assert.equal(existsSync(join(root, 'update.zip.partial')), false);
  assert.equal(readFileSync(old, 'utf8'), '1.0.0');
  assert.equal(await stageUpdate({ root, version: '1.0.0', release: { version: '1.0.1', sha256: sha(zip) }, download }), true);
  assert.equal(sha(readFileSync(join(root, 'update.zip'))), sha(zip));
  assert.equal(readFileSync(old, 'utf8'), '1.0.0');
});

test('Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI', windows, async t => {
  const dir = temporary(t);
  const extracted = join(dir, 'extracted');
  mkdirSync(extracted);
  const zip = addCollectorConfig(packageFixture(), { origin, pairingCode: 'x'.repeat(80) });
  unzip(zip, extracted, join(dir, 'download.zip'));
  assert.deepEqual(readdirSync(extracted).sort(), ['InstallData', '安装采集助手.cmd']);
  const payload = join(extracted, 'InstallData');
  assert.ok(existsSync(join(payload, 'tools', '卸载采集助手.cmd')));
  assert.ok(existsSync(join(payload, 'node-LICENSE.txt')));
  assert.ok(existsSync(join(payload, 'archive', 'LICENSE.txt')));
  assert.equal(existsSync(join(payload, '安装销售工作台.cmd')), false);
  const check = spawnSync(process.execPath, [join(payload, 'app', 'main.mjs'), '--verify-package'], { windowsHide: true, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const power = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const install = spawnSync(power, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from('& $env:COLLECTOR_TEST_INSTALLER -WhatIf; exit $LASTEXITCODE', 'utf16le').toString('base64')],
    { windowsHide: true, env: { ...process.env, LOCALAPPDATA: dir, COLLECTOR_TEST_INSTALLER: join(extracted, '安装采集助手.cmd') },
      encoding: 'utf8', timeout: 12000 });
  assert.equal(install.status, 0, install.stderr || install.error?.message);
  assert.match(install.stdout, /What if|WhatIf/i);
  const uninstall = spawnSync(power, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(payload, 'tools', 'uninstall.ps1'), '-WhatIf'],
    { windowsHide: true, env: { ...process.env, LOCALAPPDATA: dir }, encoding: 'utf8' });
  assert.equal(uninstall.status, 0, uninstall.stderr);
  assert.match(uninstall.stdout, /SalesCollector/);
  assert.equal(existsSync(join(dir, 'SalesCollector')), false);
  const parse = `$ErrorActionPreference = 'Stop'; Get-ChildItem -LiteralPath '${resolve(payload, 'tools').replaceAll("'", "''")}' -Filter *.ps1 | ForEach-Object {
    $tokens = $null; $issues = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$tokens, [ref]$issues)
    if ($issues) { throw ($issues | Out-String) }
  }`;
  const checked = spawnSync(power, ['-NoProfile', '-EncodedCommand', Buffer.from(parse, 'utf16le').toString('base64')],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);
  const switchVersion = `
    $ErrorActionPreference = 'Stop'
    . (Join-Path $env:COLLECTOR_TEST_PAYLOAD 'tools\\package.ps1')
    Set-CollectorVersion $env:COLLECTOR_TEST_ROOT '1.0.0'
    Set-CollectorVersion $env:COLLECTOR_TEST_ROOT '1.0.1'
  `;
  const switched = spawnSync(power, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(switchVersion, 'utf16le').toString('base64')],
  { windowsHide: true, env: { ...process.env, COLLECTOR_TEST_ROOT: dir, COLLECTOR_TEST_PAYLOAD: payload }, encoding: 'utf8' });
  assert.equal(switched.status, 0, switched.stderr);
  assert.equal(readFileSync(join(dir, 'current.txt'), 'utf8'), '1.0.1');
  const device = { origin, token: 'demo-token-' + nonce() };
  const storage = createDeviceStorage(dir, power);
  await storage.write(device);
  assert.ok(!readFileSync(join(dir, 'device.dpapi')).includes(Buffer.from(device.token)));
  assert.deepEqual(await storage.read(), device);
});

test('Windows verifies and expands the next release without selecting it before the startup check', windows, t => {
  const root = temporary(t);
  mkdirSync(join(root, 'versions'));
  const zip = packageFixture('1.0.1', readFileSync(process.execPath));
  writeFileSync(join(root, 'update.zip'), zip);
  writeFileSync(join(root, 'current.txt'), '1.0.0');
  const power = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    . $env:COLLECTOR_PACKAGE_PS
    [void](Expand-CollectorUpdate $env:COLLECTOR_UPDATE_TEST '1.0.1' $env:COLLECTOR_UPDATE_SHA)
  `;
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  const stage = hash => spawnSync(power, args, { windowsHide: true, encoding: 'utf8', env: { ...process.env,
    COLLECTOR_PACKAGE_PS: resolve('sales-inbox', 'collector', 'windows', 'package.ps1'),
    COLLECTOR_UPDATE_TEST: root, COLLECTOR_UPDATE_SHA: hash } });
  const bad = stage('0'.repeat(64));
  assert.notEqual(bad.status, 0);
  assert.equal(existsSync(join(root, 'versions', '1.0.1')), false);
  const verified = stage(sha(zip));
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(existsSync(join(root, 'versions', '1.0.1', 'app', 'main.mjs')), true);
  assert.equal(readFileSync(join(root, 'current.txt'), 'utf8'), '1.0.0');
});

test('operator CLI and team API use the paired PC, enforce admin scope, and require review before daily mode', async t => {
  const app = fixture(t);
  const admin = app.login('operator', '管理员', '管理员', true);
  const user = app.login('cloud-seller', '已安装销售');
  const other = app.login('unpaired', '其他员工');
  const { id, token } = await app.pair(user);
  const team = (actor, body) => app.request('first-backfill-team', { user: actor, body });
  const cli = async (...args) => {
    const output = [];
    await firstImport([...args, '--origin', origin], { env: { DSH_SALES_ADMIN_COOKIE: admin.cookie }, print: line => output.push(line),
      fetchImpl: (url, options) => app.core.routes.get('/sales/team-api')(new Request(url, options)) });
    return output.join('\n');
  };
  const before = await (await team(admin)).json();
  assert.equal(before.waiting.find(r => r.person === user.person.id).installed, true);
  assert.equal(before.installedDevices[0].id, id);
  assert.doesNotMatch(JSON.stringify(before), /signingKey|verifiedSource|nonce/);
  assert.match(await cli('status'), /已安装销售/);
  for (const action of ['start', 'restart', 'approve', 'rescan', 'accept']) {
    assert.equal((await team(user, { action, person: user.person.id })).status, 403);
  }
  assert.equal((await team(admin, { action: 'start', person: other.person.id, device: id })).status, 404);
  assert.match(await cli('start', '--person', '已安装销售', '--device', id), /collecting/);
  assert.equal((await (await app.device('policy', {}, token)).json()).syncNow, true);
  await assert.rejects(cli('approve', '--person', user.person.id), /409/);
  const source = digest('cloud-start');
  const verify = async () => (await (await app.device('verify', { source, observed: { userId: user.userId }, archiveCutoffAt: app.now() }, token)).json()).firstBackfill;
  async function collect() {
    const proof = await verify();
    assert.equal((await app.device('onboard', { payload: { action: 'confirm', source } }, token)).status, 200);
    const result = await (await app.final(token, { evidenceCutoffAt: proof.cutoff })).json();
    assert.equal(result.collectionConfirmed, true);
    assert.equal(result.dailyReady, false);
  }
  await collect();
  assert.equal((await (await app.device('policy', {}, token)).json()).firstState, 'organising');
  assert.equal((await (await app.device('policy', { supportsFirstImportReview: true }, token)).json()).firstState, 'ready-for-review');
  const report = JSON.parse(await cli('report', '--person', user.person.id, '--json'));
  assert.equal(report.deviceId, id);
  assert.equal(report.totals.total, 0);
  assert.match(await cli('report', '--person', user.person.id), /首次导入完成报告/);
  assert.match(await cli('rescan', '--person', user.person.id), /collecting/);
  await collect();
  assert.match(await cli('approve', '--person', user.person.id), /done/);
  assert.equal((await (await app.device('policy', {}, token)).json()).firstState, 'done');
  const customer = app.lead(user, 'unified-grade', '有历史评级的客户');
  app.storage.updateCustomer(customer, current => ({ ...current, grade: 'C', events: [
    { type: 'grade', decision: 'manual', toGrade: 'A', at: iso(0) },
    { type: 'purchase-grade', mode: 'manual', grade: 'B', at: iso(1) }] }));
  const projected = (await (await app.request('customers', { user })).json()).leads.find(lead => lead.id === customer);
  assert.equal(projected.effectiveGrade, 'A');
  assert.equal(projected.chatGrade.grade, 'A');
  app.advance(normalFreshness + 1);
  assert.equal((await (await team(admin)).json()).installedDevices[0].online, false);
  assert.match(await cli('start', '--all-installed', '--cutoff', report.cutoffDate), /collecting/);
  assert.equal((await (await app.device('policy', {}, token)).json()).syncNow, true);
  assert.ok(app.storage.doc('first-backfill-audit').entries().some(([, row]) => row.snapshot?.approvedBy === admin.person.id));
  for (const args of [['start', '--person', 'x', '--all-installed'], ['status', '--device', id], ['start', '--person', 'x', '--cutoff', '2026-02-30']]) {
    await assert.rejects(cli(...args));
  }
});

test('the core resumes persisted stage receipts and puts the exact missing Feishu location in the review report', async t => {
  const intervals = new Set();
  const app = fixture(t, { schedulerClock: {
    setInterval(work, ms) { const job = { work, ms }; intervals.add(job); return job; },
    clearInterval(job) { intervals.delete(job); }, setTimeout, clearTimeout,
  } });
  const admin = app.login('review-admin', '管理员', '管理员', true);
  const seller = app.login('review-seller', '销售');
  const customer = app.lead(seller, 'historical', '历史客户');
  app.storage.updateCustomer(customer, lead => ({ ...lead, events: [
    { type: 'grade', decision: 'manual', toGrade: 'A', gradeReason: '主管确认需求', at: iso(0) }] }));
  const pc = await app.pair(seller, '已安装电脑');
  const response = await app.request('first-backfill-team', { user: admin, body: { action: 'start', person: seller.person.id } });
  assert.equal(response.status, 200);
  const batches = app.storage.doc('first-backfill');
  const [[key, batch]] = batches.entries();
  // Resume the shape written by a previous worker after the table receipt, before follow-up publication.
  const done = { status: 'done', at: app.now() };
  batches.set(key, { ...batch, state: 'organising', reason: '', scanRequested: false, lastScanAt: app.now(),
    rows: [{ ...batch.rows[0], classification: 'collected', steps: { grade: done, portrait: done, table: done } }] });
  await app.core.start();
  for (const job of intervals) if (job.ms === 5000) job.work();
  await new Promise(setImmediate);
  const result = batches.get(key);
  assert.equal(result.state, 'ready-for-review');
  const reason = '飞书档案位置待配置';
  assert.equal(result.rows[0].steps.followup.status, 'skipped');
  assert.equal(result.report.exceptions[0].reason, reason);
  assert.deepEqual(result.report.pipeline, { graded: 1, portraitDone: 1, tableWritten: 1, followupSynced: 0, followupSkipped: 1, exceptionsCount: 1 });
  assert.deepEqual(result.report.keyCustomers.map(c => [c.id, c.grade, c.source]), [[customer, 'A', '人工']]);
  assert.equal(result.report.deviceId, pc.id);
  assert.equal(result.report.deviceName, '已安装电脑');
  assert.equal(result.switchedAt, undefined);
});
