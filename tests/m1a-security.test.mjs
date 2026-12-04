import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createSalesGateway, readSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { createTeamRoutes } from '../sales-inbox/core/team.mjs';
import { createWeComLogin } from '../sales-inbox/sales-wecom-login.mjs';
import { rateLimit } from '../sales-inbox/core/trusted-web.mjs';
import { verifyDpapi } from '../sales-inbox/core/wecom-environment.mjs';
import { createSalesAccounts, createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { createCollectorDevices } from '../sales-inbox/collector-devices.mjs';
import { createCollectorRoutes } from '../sales-inbox/core/collector-routes.mjs';
import { collectorDeviceProtocolVersion, collectorProtocolVersion } from '../sales-inbox/collector/protocol.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const publicOrigin = 'https://office.fixture.test';
const tenantKey = 'fixture-tenant';
const appId = 'cli_fixture';
const corpId = 'wwFixture';
const nonce = () => randomBytes(32).toString('base64url');
const source = 'a'.repeat(64);
const repoFile = (path) => new URL('../sales-inbox/' + path, import.meta.url);
const readSource = path => readFileSync(repoFile(path), 'utf8');
const openTeam = (endpoint, cookie, body) => new Request(publicOrigin + '/sales/team-api/' + endpoint, {
  headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json', origin: publicOrigin }) },
  ...(body && { method: 'POST', body: JSON.stringify(body) }),
});
const safetyHeaders = headers => {
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('referrer-policy'), 'no-referrer');
  assert.match(headers.get('content-security-policy'), /frame-ancestors/);
};

async function gatewayFixture(t, settings) {
  const gateway = createSalesGateway(settings);
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => {
    gateway.close(resolve);
    gateway.closeAllConnections();
  }));
  return (path, { body, headers, localAddress } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: gateway.address().port, path, localAddress,
      method: body ? 'POST' : 'GET', agent: false, headers: {
        host: new URL(publicOrigin).host, ...(body && { 'content-type': 'application/json', origin: publicOrigin }), ...headers,
      } }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: new Headers(res.headers) }));
    });
    req.once('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

test('gateway admits only the new team projections and pairs trusted WeCom callback CSP with the parent page', async t => {
  let callback = publicOrigin + '/sales/wecom-return';
  let upstreamCalls = 0;
  let verifiedCodeCalls = 0;
  const login = createWeComLogin({ accounts: {}, getConfig: () => ({
    enabled: true, corpId, secret: 'fixture-secret', agentId: '1000003', redirectUrl: callback,
  }), fetchImpl: async url => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture', expires_in: 7200 });
    if (url.pathname.endsWith('/getuserinfo')) {
      verifiedCodeCalls++;
      return Response.json({ errcode: 0, userid: 'fixture' });
    }
    return Response.json({ errcode: 0, userid: 'fixture', status: 1 });
  } });
  const team = createTeamRoutes({ home: fileURLToPath(repoFile('')),
    salesTeam: () => Response.json({ ok: true }), workbenchOrigin: () => publicOrigin, callbackUrl: () => callback, wecomLogin: login });
  const config = readSalesGateway({ origin: publicOrigin, port: 3443 });
  const send = await gatewayFixture(t, { readConfig: () => config, upstream: publicOrigin,
    wecomCallbackOrigin: () => new URL(callback).origin,
    fetchImpl(_url, init, { publicUrl }) {
      upstreamCalls++;
      for (const name of ['x-forwarded-host', 'x-forwarded-for', 'forwarded', 'cf-connecting-ip']) {
        assert.equal(init.headers.has(name), false);
      }
      const request = new Request(publicUrl, init);
      if (publicUrl.pathname === '/sales/wecom-return') return team.receiveWecomLogin(request);
      if (publicUrl.pathname === '/sales/team') return team.handleSalesTeam(request);
      return Response.json({}, { status: 401 });
    },
  });
  for (const path of ['/sales/team-api/session-info', '/sales/team-api/knowledge']) {
    const result = await send(path);
    assert.equal(result.status, 401);
    safetyHeaders(result.headers);
  }
  assert.equal((await send('/api/sales/knowledge')).status, 404);
  assert.equal((await send('/sales/team-api/knowledge', { body: {} })).status, 404);
  assert.equal((await send('/sales/team', { headers: { host: 'forged.test', 'x-forwarded-host': new URL(publicOrigin).host } })).status, 404);
  assert.equal((await send('/sales/team-api/feishu-start', { body: {}, headers: { origin: 'https://forged.test' } })).status, 403);
  const check = await send('/sales/wecom-return', { headers: { 'x-forwarded-host': 'forged.test', 'x-forwarded-for': '192.0.2.1',
    forwarded: 'host=forged.test', 'cf-connecting-ip': '192.0.2.1' } });
  assert.equal(check.status, 200);
  assert.match(check.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match((await send('/sales/team')).headers.get('content-security-policy'), /frame-src 'self'/);
  assert.equal((await send('/sales/wecom-return?state=forged&code=fixture')).status, 400);

  callback = 'https://callback.fixture.test/sales/wecom-return';
  const headers = { host: new URL(callback).host, origin: publicOrigin };
  const parentCsp = (await send('/sales/team')).headers.get('content-security-policy');
  assert.match(parentCsp, /frame-src [^;]+https:\/\/callback\.fixture\.test/);
  assert.match((await team.handleSalesTeam(new Request(publicOrigin + '/sales/team'))).headers.get('content-security-policy'),
    /frame-src [^;]+https:\/\/callback\.fixture\.test/);
  const returned = await send('/sales/wecom-return', { headers });
  assert.equal(returned.status, 200);
  assert.match(returned.headers.get('content-security-policy'), /frame-ancestors https:\/\/office\.fixture\.test$/);
  assert.equal((await send('/sales/team', { headers })).status, 404);
  const scan = await (await login.begin({ method: 'feishu', key: 'fixture', account: {} })).json();
  const state = new URL(scan.url).searchParams.get('state');
  const path = '/sales/wecom-return?' + new URLSearchParams({ code: 'fixture', state });
  assert.equal((await send(path)).status, 404);
  assert.equal((await send(path, { headers: { ...headers, origin: 'https://forged.test' } })).status, 403);
  assert.equal((await team.receiveWecomLogin(new Request(callback, { headers: { host: 'forged.test' } }))).status, 403);
  assert.equal((await team.receiveWecomLogin(new Request('https://forged.test' + path))).status, 403);
  assert.equal(verifiedCodeCalls, 0);
  assert.equal((await send(path, { headers })).status, 200);
  assert.equal((await send(path, { headers })).status, 400);
  assert.equal(verifiedCodeCalls, 1);
  assert.ok(upstreamCalls > 0);
  assert.equal(readSalesGateway({ origin: publicOrigin + '/extra', port: 3443 }), null);
  assert.equal(readSalesGateway({ origin: 'http://office.fixture.test', port: 3443 }), null);
});

test('Cloudflare visitor IP needs explicit trust and a verified peer, and the limiter evicts expired and LRU entries', async t => {
  let time = 100;
  let config;
  const readConfig = () => config;
  const send = await gatewayFixture(t, { readConfig, now: () => time,
    fetchImpl: (_url, init) => {
      assert.equal(init.headers.get('cf-connecting-ip'), null);
      assert.equal(init.headers.get('x-forwarded-for'), null);
      return Response.json({ ok: true });
    },
  });
  const attempt = n => send('/sales/team-api/feishu-start', { body: {},
    headers: { 'cf-connecting-ip': '203.0.113.' + n, 'x-forwarded-for': '198.51.100.' + n } });
  for (const [trustCloudflare, cloudflareCidrs] of [[false, ['127.0.0.1/32']], [true, ['192.0.2.0/24']], [true, []]]) {
    config = readSalesGateway({ origin: publicOrigin, port: 3443, trustCloudflare, cloudflareCidrs });
    for (let i = 1; i <= 12; i++) assert.equal((await attempt(i)).status, 200);
    assert.equal((await attempt(99)).status, 429);
    time += 60001;
  }
  config = readSalesGateway({ origin: publicOrigin, port: 3443, trustCloudflare: true, cloudflareCidrs: ['127.0.0.1/32'] });
  for (let i = 1; i <= 13; i++) assert.equal((await attempt(i)).status, 200);

  const limit = rateLimit(() => time, { limit: 2, capacity: 2, duration: 100 });
  assert.equal(limit('old'), true);
  assert.equal(limit('hot'), true);
  assert.equal(limit('hot'), true);
  assert.equal(limit('new'), true);
  assert.equal(limit('hot'), false);
  assert.equal(limit('old'), true);
  time += 101;
  assert.equal(limit('newest'), true);
  assert.equal(limit('hot'), true);
});

test('DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures', t => {
  const path = "C:\\fixture's profile\\access-token.dpapi";
  assert.equal(verifyDpapi(path, (file, args, options) => {
    assert.equal(file, 'powershell.exe');
    assert.equal(options.env.DSH_SALES_DPAPI_FILE, path);
    assert.ok(args.at(-1).includes('$env:DSH_SALES_DPAPI_FILE'));
    assert.ok(!args.at(-1).includes(path));
    return Buffer.from('unreadable');
  }), 'unreadable');
  assert.throws(() => verifyDpapi(path, () => { throw Object.assign(new Error(), { code: 'ETIMEDOUT' }); }), /超时/);
  assert.throws(() => verifyDpapi(path, () => { throw new Error('Access denied'); }), /执行失败/);
  if (process.platform !== 'win32') return;
  const folder = mkdtempSync(join(tmpdir(), "dsh-dpapi's-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'valid.dpapi');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -AssemblyName System.Security; [IO.File]::WriteAllBytes($env:M1A_TEST_BLOB, " +
    "[System.Security.Cryptography.ProtectedData]::Protect([byte[]]@(1,2,3),$null,'CurrentUser'))"],
  { env: { ...process.env, M1A_TEST_BLOB: file }, windowsHide: true, timeout: 8000 });
  assert.equal(verifyDpapi(file), 'verified');
  const invalid = join(folder, 'invalid.dpapi');
  writeFileSync(invalid, 'not a DPAPI blob');
  assert.equal(verifyDpapi(invalid), 'unreadable');
  assert.throws(() => verifyDpapi(join(folder, 'missing.dpapi')), /执行失败/);
});

test('dialog markup escapes product titles and external references must use HTTPS', () => {
  const workspace = readSource('workspace.js');
  const escape = workspace.slice(0, workspace.indexOf('const time ='));
  const fn = (name, next) => workspace.slice(workspace.indexOf('  function ' + name + '('), workspace.indexOf(next));
  const content = {};
  const payload = '<img src=x onerror=alert(1)>';
  const markup = runInNewContext(escape + fn('showDialog', '  function showBinding(') +
    fn('feishuReferences', '  const block =') +
    'showDialog(title, "<p>body</p>"); feishuReferences(references)', {
    URL, byId: () => content, scopedId: value => value, scopedMarkup: value => value,
    dialog: { setAttribute() {}, showModal() {} }, title: payload, fold: () => '',
    references: { feishuDocumentsRead: 2, feishuReferences: [
      { title: 'unsafe', url: 'javascript:alert(1)' }, { title: 'http', url: 'http://example.test/' },
      { title: 'safe', url: 'https://example.test/' },
    ] },
  });
  assert.match(content.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!content.innerHTML.includes(payload));
  assert.match(markup, /href="https:\/\/example\.test\/"/);
  assert.doesNotMatch(markup, /javascript:|href="http:/);

  const shared = readSource('client-src/shared.js');
  const helper = shared.slice(shared.indexOf('const httpsLink'), shared.indexOf('const timeFormat'));
  const httpsLink = runInNewContext(helper + 'httpsLink', { URL });
  for (const value of ['javascript:alert(1)', 'data:text/html,bad', '//example.test', 'http://example.test']) {
    assert.equal(httpsLink(value), null);
  }
  assert.equal(httpsLink('https://example.test/'), 'https://example.test/');
  assert.match(readSource('client-src/knowledge-and-accounts.js'), /teamMode \? teamApi \+ 'knowledge'/);
  assert.match(readSource('client-src/reports.js'), /httpsLink\(receipt\?\.url\)/);
});

function accountFixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-m1a-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const now = () => Date.parse('2026-11-26T08:00:00Z');
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now });
  const directory = accounts.directory;
  const signin = openId => accounts.loginCompanyFeishu({ appId, tenantKey, openId, name: openId }, { tenantKey }, true);
  const session = cookie => accounts.teamSession(cookie, appId, tenantKey);
  const login = (openId, userId, role) => {
    const cookie = signin(openId).headers.get('set-cookie').split(';')[0];
    const id = session(cookie).person.id;
    if (userId) accounts.linkWeCom(session(cookie), { corpId, userId });
    if (role) directory.manage(id, id, 'role', role);
    return { cookie, id };
  };
  const devices = createCollectorDevices({ storage, directory, tenant: () => tenantKey, corpId: () => corpId,
    publicOrigin: () => publicOrigin, releaseDir: folder, now });
  const pair = person => {
    const proof = nonce();
    const code = devices.issue(directory.get(person.id), session(person.cookie).key);
    const { id } = devices.begin({ code, nonce: proof, name: 'Fixture PC' });
    devices.pairing(id, person.id, true, session(person.cookie).key);
    return { id, proof, header: 'Bearer ' + devices.claim({ id, nonce: proof }).token };
  };
  const deps = {
    accounts, companyIdentity: () => ({ tenantKey }), feishuLogin: { teamAppId: () => appId },
    wecomLogin: { status: session => ({ linked: !!session.account.wecom, bindingStatus: session.account.wecom?.bindingStatus ?? 'todo' }) },
    leadsFor: () => [],
  };
  return { folder, storage, directory, accounts, devices, login, pair, signin, session, deps, now };
}

test('anonymous pairing has a per-peer limit and separate capacity from signed-in installer tickets', t => {
  const { devices, directory, login, session, storage } = accountFixture(t);
  const user = login('sales', 'member');
  const install = () => devices.issue(directory.get(user.id), session(user.cookie).key);
  const existing = install();
  for (let i = 0; i < 16; i++) devices.begin({ nonce: nonce(), name: 'Legacy' }, '192.0.2.1');
  assert.throws(() => devices.begin({ nonce: nonce(), name: 'Legacy' }, '192.0.2.1'), { status: 429 });
  for (let i = 16; i < 256; i++) devices.begin({ nonce: nonce(), name: 'Legacy' }, 'peer-' + i);
  assert.throws(() => devices.begin({ nonce: nonce(), name: 'Legacy' }, '192.0.2.2'), { status: 429 });
  assert.equal(storage.doc('collector-anonymous-pairing').entries().length, 256);
  assert.equal(storage.doc('collector-devices').entries().length, 1);
  const proof = nonce();
  const { id } = devices.begin({ code: existing, nonce: proof, name: 'Authenticated' }, '192.0.2.1');
  assert.deepEqual(devices.claim({ id, nonce: proof }), { waiting: true });
  devices.pairing(id, user.id, true, session(user.cookie).key);
  assert.equal(devices.authenticate('Bearer ' + devices.claim({ id, nonce: proof }).token).person.id, user.id);
  assert.doesNotThrow(install);
});

test('team passes real actors and blocks cross-owner reads and management for sales', async t => {
  const { deps, login, directory } = accountFixture(t);
  const seller = login('seller', 'seller');
  const admin = login('admin', 'admin', 'admin');
  const manager = login('manager', 'manager', 'manager');
  const customers = [seller, admin].map(({ id }) => ({ id: 'customer-' + id, owner: { id }, events: [] }));
  const daily = createSalesDaily({ loadLeads: () => customers, peopleFor: () => [seller, admin],
    customerMaster: { status: () => ({}) } });
  let captured;
  const team = createSalesTeam({ ...deps, knowledge: () => Response.json({ nodes: [] }),
    leadsFor: actor => { captured = actor; return []; }, daily });
  for (const [person, role, dataScope] of [[seller, 'sales', 'SELF'], [admin, 'admin', 'ALL'], [manager, 'manager', 'ALL']]) {
    assert.equal((await team(openTeam('customers', person.cookie))).status, 200);
    const { assertCurrent, ...actor } = captured;
    assert.deepEqual({ ...actor, permissions: undefined }, { realActorId: person.id, roles: [role],
      dataScope, permissions: undefined, teamIds: [], onBehalfOf: null });
    assert.equal(actor.permissions.includes('people:manage'), role === 'admin');
    assert.equal(assertCurrent(), person.id);
  }
  assert.equal((await team(openTeam('people', seller.cookie))).status, 403);
  assert.equal((await team(openTeam('people', manager.cookie))).status, 403);
  assert.equal((await team(openTeam('daily?view=customer-master&id=' + customers[1].id, seller.cookie))).status, 403);
  assert.equal((await team(openTeam('knowledge'))).status, 401);
  assert.equal((await team(openTeam('knowledge', seller.cookie))).status, 200);
  assert.equal((await team(openTeam('knowledge', seller.cookie, {}))).status, 405);
  directory.manage(seller.id, admin.id, 'unbind');
  assert.equal((await team(openTeam('knowledge', seller.cookie))).status, 401);
});

test('revocation rolls back on audit failure, rejects in-flight device and browser writes, and rehire cannot revive credentials', async t => {
  const { folder, storage, accounts, deps, devices, directory, login, pair, signin, session, now } = accountFixture(t);
  const admin = login('admin', 'admin', 'admin');
  const seller = login('sales', 'member');
  const secondCookie = signin('sales').headers.get('set-cookie').split(';')[0];
  const device = pair(seller);
  const code = devices.issue(directory.get(seller.id));
  const pending = devices.begin({ code, nonce: nonce(), name: 'Pending install' });
  devices.authorizeSource(devices.authenticate(device.header), source);
  const local = createLocalWeComChats(folder, { storage, now });
  const actualWrite = storage.doc('m1a-in-flight');
  const bodyGate = Promise.withResolvers();
  const browserStarted = Promise.withResolvers();
  const deviceReached = Promise.withResolvers();
  const leads = [];
  const deviceRoute = createCollectorRoutes({ devices, localWeCom: {
    async onboard(request, actor, leadsFor) {
      deviceReached.resolve();
      await bodyGate.promise;
      return local.onboard(request, actor, leadsFor);
    },
  }, ownedLeadsFor: () => leads, readSyncConfig: () => ({}), now });
  const team = createSalesTeam({ ...deps, collectorRoutes: deviceRoute,
    async daily() {
      browserStarted.resolve();
      await bodyGate.promise;
      actualWrite.set('should-not-exist', true);
      return Response.json({ ok: true });
    },
  });
  const browserWrite = team(openTeam('daily', seller.cookie, {}));
  const deviceWrite = team(new Request(publicOrigin + '/sales/team-api/collector-device', { method: 'POST',
    headers: { authorization: device.header, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'onboard', collectorProtocolVersion: collectorDeviceProtocolVersion,
      payload: { action: 'confirm', source, collectorProtocolVersion } }),
  }));
  await Promise.all([browserStarted.promise, deviceReached.promise]);
  storage.transaction(() => storage.read(db => db.exec(
    "CREATE TRIGGER m1a_audit_failure BEFORE INSERT ON people_events WHEN NEW.type = 'sales-disable' BEGIN SELECT RAISE(ABORT, 'audit failure'); END")));
  assert.throws(() => accounts.manage(session(admin.cookie), seller.id, 'disable'), /audit failure/);
  assert.equal(directory.get(seller.id).status, 'active');
  assert.equal(session(secondCookie).person.id, seller.id);
  assert.equal(devices.authenticate(device.header).id, device.id);
  storage.transaction(() => storage.read(db => db.exec('DROP TRIGGER m1a_audit_failure')));
  accounts.manage(session(admin.cookie), seller.id, 'disable');
  assert.equal(directory.get(seller.id).status, 'active');
  assert.equal(directory.get(seller.id).salesStatus, 'removed');
  assert.equal(session(seller.cookie).salesRevoked, true);
  assert.equal(session(secondCookie).salesRevoked, true);
  assert.equal(signin('sales').status, 200);
  assert.equal(storage.doc('collector-devices').get(device.id).signingKey, undefined);
  assert.ok(storage.doc('collector-devices').get(pending.id).revokedAt != null);
  assert.throws(() => accounts.manage(session(admin.cookie), admin.id, 'disable'), { status: 409 });
  accounts.manage(session(admin.cookie), seller.id, 'enable');
  bodyGate.resolve();
  await assert.rejects(browserWrite, { status: 403 });
  await assert.rejects(deviceWrite, { status: 401 });
  assert.equal(actualWrite.get('should-not-exist'), undefined);
  assert.equal(session(seller.cookie).salesRevoked, true);
  assert.throws(() => devices.begin({ code, nonce: nonce(), name: 'Retry' }), { status: 410 });
  assert.throws(() => devices.claim({ id: device.id, nonce: device.proof }), { status: 410 });
  assert.throws(() => devices.authenticate(device.header), { status: 401 });
  assert.equal(devices.authenticate(pair(login('sales', 'member')).header).person.id, seller.id);
  const audit = storage.read(db => db.prepare("SELECT actor_id, type, detail FROM people_events WHERE type IN ('sales-disable','sales-enable')").all());
  assert.deepEqual(audit.map(row => [row.actor_id, row.type]), [[admin.id, 'sales-disable'], [admin.id, 'sales-enable']]);
  assert.equal(JSON.parse(audit[0].detail).salesCredentialsRevoked, true);
});
