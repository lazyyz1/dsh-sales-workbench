import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { matchConversation } from '../sales-inbox/conversation-matcher.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { collectorStatuses, normalInterval, urgentFreshness, urgentInterval } from '../sales-inbox/collector/protocol.mjs';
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

function unzip(zip, destination) {
  const path = join(destination, 'download.zip');
  writeFileSync(path, zip);
  const extraction = spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', path, '-C', destination], { windowsHide: true, encoding: 'utf8' });
  assert.equal(extraction.status, 0, extraction.stderr);
}

function fixture(t, { ready = true, network = impossible } = {}) {
  const folder = temporary(t);
  let at = start;
  const config = { corpId, secret: 'synthetic-secret-with-enough-characters', notify: { enabled: false, enabledAt: iso(-2) } };
  const statePath = join(folder, 'wecom-sync.state.json');
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  writeFileSync(join(folder, 'sales-team-access.json'), JSON.stringify({ origin, port: 3443 }));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify(config));
  if (ready) writeFileSync(statePath, JSON.stringify({ baselineDone: true, backfillDone: iso(-1), seen: {} }));
  const releaseDir = join(folder, 'collector-release');
  mkdirSync(releaseDir);
  const zip = packageFixture();
  writeFileSync(join(releaseDir, 'collector-1.0.0.zip'), zip);
  writeFileSync(join(releaseDir, 'release.json'), JSON.stringify({ version: '1.0.0', sha256: sha(zip) }));
  let accounts;
  const core = createWorkbenchCore({ dataDir: folder, fetch: network, clock: { now: () => at },
    config: { workerHome: folder, archiveHome: folder, prepareHost: false, syncDaemon: false, env: {},
      createFeishuLogin(args) {
        accounts = args.accounts;
        return { teamAppId: () => 'cli_fixture' };
      } },
  });
  t.after(() => core.stop());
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
  function login(key, name, wecomName = name, admin = false) {
    const ident = { appId: 'cli_fixture', openId: key, name, tenantKey };
    const response = accounts.loginCompanyFeishu(ident, { tenantKey }, false);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, ident.appId, tenantKey);
    accounts.linkWeCom(session, { corpId, userId: key, name: wecomName });
    if (admin) assert.equal(accounts.setTeamOwner(session.person.id, ident.appId, tenantKey), true);
    return { cookie, person: session.person, userId: key };
  }
  const device = (action, body, token) => request('collector-device', { token, body: { action, ...body } });
  const browser = (user, action, body) => request('collector', { user, body: action && { action, ...body } });
  async function download(user, destination) {
    const response = await browser(user, 'download');
    assert.equal(response.status, 200);
    if (destination) {
      unzip(Buffer.from(await response.arrayBuffer()), destination);
      return JSON.parse(readFileSync(join(destination, 'collector.json'), 'utf8'));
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
  return { core, folder, config, statePath, storage, records, login, lead, request, device, browser, download, pair,
    advance(value) { at += value; }, now: () => at };
}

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

test('an actual assistant pairs against the workbench route, checks the archive account and stops on revocation', async t => {
  const app = fixture(t);
  const employee = app.login('owner', '飞书名字', '测试销售');
  const first = app.lead(employee, 'one', '测试客户', -1);
  app.lead(employee, 'two', '陌生会话', -5);
  const archive = syntheticArchive(t);
  archive.message('a');
  archive.message('b', { direction: 'outgoing', from: fixtureOwn, at: iso(1) });
  archive.message('c', { conversation: 'unknown', from: '12345678901234567' });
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
  assert.equal((await (await app.browser(employee)).json()).devices[0].state, 'offline');
  assert.equal((await (await app.browser(employee)).json()).devices[0].guide, collectorStatuses.offline[1]);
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
  const gateway = createSalesGateway({ readConfig: () => ({ origin: local }), upstream: origin,
    fetchImpl(url, init) {
      assert.equal(new URL(url).origin, origin);
      return app.core.routes.get('/sales/team-api')(new Request(url, init));
    } });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => gateway.close(resolve)));
  local = new URL('http://127.0.0.1:' + gateway.address().port);
  const post = (endpoint, headers, action) => fetch(new URL('/sales/team-api/' + endpoint, local), { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action }) });
  const bearer = { authorization: 'Bearer ' + token };
  assert.equal((await post('collector-device', bearer, 'policy')).status, 403);
  assert.equal((await post('collector-device', { ...bearer, origin: local.origin }, 'policy')).status, 200);
  assert.equal((await post('collector', { ...bearer, origin: local.origin }, 'download')).status, 401);
  const download = await post('collector', { origin: local.origin, cookie: user.cookie }, 'download');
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
  let result = matchConversation({ addedAt: iso(-5) }, [lead, backup]);
  assert.deepEqual([result.decision, result.method, result.leadId], ['bind', 'added-time', lead.id]);
  assert.match(result.suggestions[0].reasons[0], /5 分钟/);
  assert.equal(matchConversation({ addedAt: iso(-5.01) }, [lead]).decision, 'none');
  assert.equal(matchConversation({ addedAt: iso(4), name: lead.name }, [lead, backup]).decision, 'suggest');
  assert.equal(matchConversation({ addedAt: iso(8), name: lead.name }, [lead, backup]).decision, 'suggest');
  result = matchConversation({ name: lead.name, firstOutgoingAt: iso(30) }, [lead]);
  assert.equal(result.method, 'name+greeting');
  assert.equal(matchConversation({ firstOutgoingAt: iso(0) }, [lead]).decision, 'suggest');
  assert.equal(matchConversation({ firstOutgoingAt: iso(30.01) }, [lead]).decision, 'none');
  assert.equal(matchConversation({ firstOutgoingAt: iso(-0.01) }, [lead]).decision, 'none');
  assert.equal(matchConversation({ firstOutgoingAt: iso(10), name: lead.name }, [lead, backup]).decision, 'suggest');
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

  const app = fixture(t);
  const user = app.login('seller', '销售');
  const id = app.lead(user, 'new', '客户');
  const { token } = await app.pair(user);
  const policy = async () => (await (await app.device('policy', {}, token)).json()).interval;
  assert.equal(await policy(), urgentInterval);
  const source = digest('source');
  assert.equal((await app.device('verify', { source, observed: { userId: user.userId } }, token)).status, 200);
  const send = payload => app.device('onboard', { payload: { source, ...payload } }, token);
  await send({ action: 'confirm' });
  await send({ action: 'observe', conversation: digest('conversation'), addedAt: iso(0) });
  assert.equal((await app.device('report', { state: 'ok', uploaded: 0, pendingClaim: 0 }, token)).status, 200);
  const state = async () => (await (await app.request('customers', { user })).json()).leads[0].firstResponse.state;
  app.advance(urgentFreshness);
  assert.equal(await state(), 'waiting');
  app.advance(1);
  assert.equal(await state(), 'unknown');
  assert.equal(await policy(), urgentInterval);
  assert.equal((await app.request('first-response', { user, body: { customerId: id } })).status, 200);
  assert.equal(await policy(), normalInterval);
});

test('a second verified device corroborates a bound customer; stale batches cannot upload after revocation', async t => {
  const app = fixture(t);
  const user = app.login('seller', '销售');
  const target = app.lead(user, 'lead', '测试客户');
  const first = await app.pair(user);
  const second = await app.pair(user, 'laptop');
  async function connect({ token }, machine) {
    const source = digest(machine);
    await app.device('verify', { source, observed: { userId: user.userId } }, token);
    assert.equal((await app.device('onboard', { payload: { action: 'confirm', source } }, token)).status, 200);
    return (key, participant, extra = {}) => app.device('onboard', { payload: { action: 'batch', kind: 'unclassified', source,
      conversation: digest(key), batch: digest([key, participant]), participantId: participant, name: '测试客户', firstOutgoingAt: iso(1),
      messages: [{ id: digest(key + 'msg'), at: iso(1), direction: 'outgoing', text: 'hello' }], ...extra } }, token);
  }
  const one = await connect(first, 'one');
  const two = await connect(second, 'two');
  assert.equal((await (await one('a', '12345')).json()).customerId, target);
  assert.equal((await (await two('b', '98765')).json()).customerId, target);
  assert.equal((await (await two('c', '77777')).json()).reviewRequired, true);
  await app.browser(user, 'revoke', { id: second.id });
  assert.equal((await two('b', '98765')).status, 401);
  assert.equal((await (await one('a', '12345')).json()).customerId, target);
  assert.equal(app.storage.read(db => db.prepare('SELECT count(*) n FROM employee_chat_participants').get().n), 2);
});

test('backfill readiness gates matching and only the administrator can run the existing import from workbench', async t => {
  let fetched = 0;
  const app = fixture(t, { ready: false, network(url) {
    fetched++;
    assert.equal(new URL(url).hostname, 'qyapi.weixin.qq.com');
    assert.ok(fetched <= 2);
    const body = fetched === 1 ? { errcode: 0, access_token: 'fake', expires_in: 7200 } : { errcode: 0, follow_user: [] };
    return Promise.resolve(Response.json(body));
  } });
  const admin = app.login('boss', '老板', '老板', true);
  const user = app.login('seller', '销售');
  const { token } = await app.pair(user);
  const verify = () => app.device('verify', { source: digest('desktop'), observed: { userId: user.userId } }, token);
  assert.equal((await (await app.request('customer-claims', { user })).json()).backfill.ready, false);
  assert.equal((await (await verify()).json()).state, 'waiting-import');
  assert.equal((await app.browser(user, 'backfill')).status, 404);
  assert.equal(fetched, 0);
  assert.equal((await app.browser(admin, 'backfill')).status, 202);
  let state;
  for (let i = 0; i < 50; i++) {
    state = (await (await app.browser(admin)).json()).backfill;
    if (!state.importing) break;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(state.ready, true);
  assert.equal(fetched, 2);
  assert.ok(JSON.parse(readFileSync(app.statePath, 'utf8')).backfillDone);
  assert.equal((await (await verify()).json()).state, 'ok');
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
  const zip = addCollectorConfig(packageFixture(), { origin, pairingCode: 'x'.repeat(80) });
  unzip(zip, dir);
  assert.ok(existsSync(join(dir, '安装采集助手.cmd')));
  assert.ok(existsSync(join(dir, '卸载采集助手.cmd')));
  const check = spawnSync(process.execPath, [join(dir, 'app', 'main.mjs'), '--verify-package'], { windowsHide: true, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const power = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const name of ['install.ps1', 'uninstall.ps1']) {
    const result = spawnSync(power, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(dir, 'tools', name), '-WhatIf'],
      { windowsHide: true, env: { ...process.env, LOCALAPPDATA: dir }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /SalesCollector/);
    assert.equal(existsSync(join(dir, 'SalesCollector')), false);
  }
  const parse = `$ErrorActionPreference = 'Stop'; Get-ChildItem -LiteralPath '${resolve(dir, 'tools').replaceAll("'", "''")}' -Filter *.ps1 | ForEach-Object {
    $tokens = $null; $issues = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$tokens, [ref]$issues)
    if ($issues) { throw ($issues | Out-String) }
  }`;
  const checked = spawnSync(power, ['-NoProfile', '-EncodedCommand', Buffer.from(parse, 'utf16le').toString('base64')],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);
  const switchVersion = `
    $ErrorActionPreference = 'Stop'
    . (Join-Path $env:COLLECTOR_TEST_ROOT 'tools\\package.ps1')
    Set-CollectorVersion $env:COLLECTOR_TEST_ROOT '1.0.0'
    Set-CollectorVersion $env:COLLECTOR_TEST_ROOT '1.0.1'
  `;
  const switched = spawnSync(power, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(switchVersion, 'utf16le').toString('base64')],
  { windowsHide: true, env: { ...process.env, COLLECTOR_TEST_ROOT: dir }, encoding: 'utf8' });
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
