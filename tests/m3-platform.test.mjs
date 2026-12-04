import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { backup, DatabaseSync } from 'node:sqlite';
import { createPlatformRegistry, platformVersion } from '../sales-inbox/platform/registry.mjs';
import { salesManifest } from '../sales-inbox/platform/sales.mjs';
import { actorContext, canAccessOwner, canReadOwner, canWriteOwner } from '../sales-inbox/platform/authorization.mjs';
import { ensurePeopleSchema, createPeople } from '../sales-inbox/people.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { acquireSchedulerLease, createScheduler } from '../sales-inbox/core/scheduler.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { createWorkbenchConfig, exportWorkbenchKey, resealWorkbenchKey, masterKeyFile } from '../sales-inbox/workbench-config.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const appId = 'cli_m3fixture1';
const tenant = { tenantKey: 'tenant-m3' };
const corpId = 'wwm3fixture';
const identity = name => ({ appId, tenantKey: tenant.tenantKey, openId: 'ou_' + name, name });
const quiet = { log() {}, error() {}, warn() {} };
const hour = 3600000;

function temporary(t, stop = () => {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-m3-'));
  t.after(async () => {
    await stop();
    rmSync(folder, { force: true, recursive: true });
  });
  return folder;
}

test('static plugin registration isolates routes and storage while retrying the same durable event after restart', async t => {
  const folder = temporary(t);
  const storage = initializeWorkbench(folder);
  const calls = [];
  let fail = true;
  const sales = salesManifest(new Map(), []);
  const hr = {
    id: 'hr', name: 'Fixture HR', version: '1.0.0', compatPlatformVersion: platformVersion, storageScope: 'hr',
    permissions: ['hr:fixture'], defaultRoleBindings: { hr_admin: ['hr:fixture'] },
    lifecycle: { init: () => calls.push('init'), start: () => calls.push('start'), stop: () => calls.push('stop'),
      healthCheck: () => ({ status: 'ok' }) },
    migrations: [{ id: 'fixture-1', up: ({ storage }) => {
      calls.push('migration');
      storage.doc('people').set('one', { name: 'internal' });
    } }],
    navItems: [{ id: 'hr', permission: 'hr:fixture' }],
    routes: [{ path: '/api/hr/people', methods: ['GET'], permission: 'hr:fixture',
      fetch: (_req, { storage }) => Response.json(storage.doc('people').get('one')) }],
    events: { subscribes: { 'sales.customer-transferred': async (event, { storage }) => {
      calls.push(event.id);
      if (fail) throw new Error('delivery interrupted');
      storage.doc('events').set(event.id, event.payload);
    } } },
    bossBoardProvider: null,
  };
  let platform = createPlatformRegistry({ storage, manifests: [sales, hr], now: () => 1 });
  assert.throws(() => createPlatformRegistry({ storage, manifests: [sales, { ...hr,
    routes: [{ ...hr.routes[0], path: '/api/sales/secrets' }],
  }] }), /Invalid plugin route/);
  await platform.start();
  await platform.start();
  assert.deepEqual(calls, ['migration', 'init', 'start']);
  assert.deepEqual(platform.health().hr, { status: 'ok', started: true });
  assert.equal(platform.context('sales').storage.doc('people').get('one'), undefined);
  assert.throws(() => platform.context('hr').publish('sales.customer-transferred', 'bad', {}), /cannot publish/);
  const hrActor = actorContext('P-hr', 'hr_admin');
  const operations = actorContext('P-ops', 'platform_admin');
  const request = new Request('https://fixture.test/api/hr/people');
  assert.equal(platform.dispatch('/api/hr/people', request, operations).status, 403);
  assert.deepEqual(await platform.dispatch('/api/hr/people', request, hrActor).json(), { name: 'internal' });
  assert.deepEqual(platform.navItems(operations), []);
  assert.deepEqual(platform.navItems(hrActor).map(item => item.id), ['hr']);
  const publish = payload => platform.context('sales').publish('sales.customer-transferred', 'handoff-1', payload);
  const id = publish({ customerId: 'C-1' });
  assert.equal(publish({ customerId: 'C-1' }), id);
  assert.throws(() => publish({ customerId: 'C-2' }), /different payload/);
  await platform.drain();
  await platform.stop();
  assert.deepEqual(calls, ['migration', 'init', 'start', id, 'stop']);
  platform = createPlatformRegistry({ storage: initializeWorkbench(folder, { requirePeople: true }), manifests: [sales, hr], now: () => 10 });
  fail = false;
  await platform.start();
  await platform.drain();
  assert.equal(platform.context('hr').storage.doc('events').get(id), undefined);
  assert.equal(platform.outbox.replay(id, 'hr'), 1);
  await platform.drain();
  await platform.drain();
  assert.deepEqual(platform.context('hr').storage.doc('events').get(id), { customerId: 'C-1' });
  assert.equal(platform.outbox.replay(id, 'hr'), 0);
  assert.equal(calls.filter(item => item === 'migration').length, 1);
  assert.equal(calls.filter(item => item === id).length, 2);
  await platform.stop();
});

test('browser permissions separate operations and HR from customer data while multi-team supervisors carry their own accounts', async t => {
  let core;
  const folder = temporary(t, () => core?.stop());
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(tenant));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId, secret: 'fixture-secret-m3-wecom' }));
  core = createWorkbenchCore({ dataDir: folder, config: { prepareHost: false, syncDaemon: false,
    createFeishuLogin: () => ({ teamAppId: () => appId }), env: { DSH_SALES_CONFIG_KEY: 'a'.repeat(64) },
  }, logger: quiet });
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage });
  const { directory } = accounts;
  // Older databases can already have multi-role grants even though the UI only assigns sales or manager.
  const seedAccess = (id, roles, teamIds) => storage.transaction(() => storage.read(db =>
    db.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)').run(id, JSON.stringify(roles), JSON.stringify(teamIds))));
  const open = name => accounts.loginCompanyFeishu(identity(name), tenant, true);
  const seed = async (name, roles, teamIds, bind = true) => {
    const { person } = await open(name).json();
    if (bind) directory.bind(person.id, { corpId, userId: name });
    seedAccess(person.id, roles, teamIds);
    const cookie = open(name).headers.get('set-cookie').split(';')[0];
    const customerId = weComCustomerId(corpId, 'external-' + name);
    if (bind) storage.insertCustomer({ id: customerId, name, owner: person, stage: '待首联', events: [],
      wecom: { corpId, externalId: 'external-' + name } });
    return { ...person, cookie, customerId };
  };
  const supervisor = await seed('supervisor', ['sales_manager', 'sales_rep', 'platform_admin'], ['north', 'east']);
  const north = await seed('north', ['sales_rep'], ['north']);
  const east = await seed('east', ['sales_rep'], ['east', 'south']);
  const west = await seed('west', ['sales_rep'], ['west']);
  const operations = await seed('ops', ['platform_admin'], ['west'], false);
  const hr = await seed('hr', ['hr_admin'], [], false);
  await core.start();
  const team = (name, user, body) => core.routes.get('/sales/team-api')(new Request('https://fixture.test/sales/team-api/' + name, {
    headers: { cookie: user.cookie, ...(body && { 'content-type': 'application/json', origin: 'https://fixture.test' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  }));
  const actor = actorContext(supervisor.id, ['sales_manager', 'sales_rep', 'platform_admin'], null,
    { teamIds: ['north', 'east'], teamsFor: id => directory.access(id).teamIds });
  assert.equal(actor.dataScope, 'TEAM');
  assert.equal(canReadOwner(actor, east.id), true);
  assert.equal(canReadOwner(actor, west.id), false);
  assert.equal(canWriteOwner(actor, supervisor.id), true);
  assert.equal(canWriteOwner(actor, east.id), true);
  assert.equal(canWriteOwner(actor, west.id), false);
  assert.equal(canAccessOwner(actor, north.id, 'facts:confirm-for-owner'), true);
  assert.equal(canAccessOwner(actor, west.id, 'facts:confirm-for-owner'), false);
  const customers = await (await team('customers', supervisor)).json();
  assert.deepEqual(new Set(customers.leads.map(row => row.id)), new Set([supervisor.customerId, north.customerId, east.customerId]));
  assert.equal(customers.leads.find(row => row.id === supervisor.customerId).capabilities.edit, true);
  const changeQueue = id => ({ action: 'queue-status', id, queue: 'auto' });
  assert.equal((await team('daily', supervisor, changeQueue(supervisor.customerId))).status, 200);
  assert.equal((await team('daily', supervisor, changeQueue(north.customerId))).status, 200);
  assert.equal((await team('daily', supervisor, changeQueue(west.customerId))).status, 403);
  assert.equal((await team('chat?lead=' + west.customerId, supervisor)).status, 403);
  assert.equal((await team('setup', operations)).status, 200);
  assert.equal((await team('daily', operations)).status, 403);
  assert.equal((await team('people', operations)).status, 403);
  assert.equal((await team('followup-settings', operations, { action: 'candidates', id: west.customerId })).status, 403);
  assert.equal((await team('setup', hr)).status, 403);
  const list = await (await team('people', hr)).json();
  assert.equal(list.rolesEditable, false);
  assert.equal(list.people.some(person => Object.hasOwn(person, 'customerCount')), false);
  assert.equal((await team('people', hr, { id: operations.id, action: 'disable' })).status, 403);
  assert.equal((await team('people', hr, { id: west.id, action: 'access', roles: ['boss'], teamIds: [] })).status, 403);
  const boss = await seed('boss', ['boss'], [], false);
  assert.equal((await team('people', boss, { id: boss.id, action: 'disable' })).status, 409);
  assert.equal((await team('people', boss, { id: boss.id, action: 'role', role: 'sales' })).status, 409);
  assert.equal((await team('people', boss, { id: west.id, action: 'access', roles: ['boss'], teamIds: [] })).status, 400);
  const { person: oldAdmin } = await open('old-admin').json();
  directory.bind(oldAdmin.id, { corpId, userId: 'old-admin' });
  storage.transaction(() => storage.read(db => db.prepare("UPDATE people SET role = 'admin' WHERE id = ?").run(oldAdmin.id)));
  assert.ok(accounts.collectionMembers(tenant.tenantKey, corpId).some(row => row.employeeId === oldAdmin.id));
  seedAccess(oldAdmin.id, ['platform_admin'], []);
  assert.equal(accounts.collectionMembers(tenant.tenantKey, corpId).some(row => row.employeeId === oldAdmin.id), false);
});

test('legacy Feishu rows migrate to application, provider and tenant keys without merging conflicting identities', t => {
  const folder = temporary(t);
  const storage = initializeWorkbench(folder);
  storage.transaction(() => storage.read(db => {
    db.exec(`
      DROP TABLE people_access;
      DROP TABLE people_feishu_union;
      DROP TABLE people_feishu_user;
      DROP TABLE people_feishu;
      DROP TABLE people_aliases;
      DROP TABLE people;
      CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL,
        feishu_tenant TEXT, feishu_app_id TEXT, feishu_open_id TEXT UNIQUE, feishu_union_id TEXT, feishu_user_id TEXT,
        wecom_corp_id TEXT, wecom_user_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE people_feishu (open_id TEXT PRIMARY KEY, tenant TEXT NOT NULL, app_id TEXT NOT NULL,
        person_id TEXT NOT NULL REFERENCES people(id), UNIQUE (person_id, app_id));
      INSERT INTO people VALUES ('P-old', 'Old', 'sales', 'active', 't1', 'a1', 'ou_open', 'on_union', 'user', NULL, NULL, 'at', 'at');
      INSERT INTO people_feishu VALUES ('ou_open', 't1', 'a1', 'P-old'), ('ou_old_app', 't1', 'old-app', 'P-old');
    `);
  }));
  const db = new DatabaseSync(storage.filename);
  try { ensurePeopleSchema(db); ensurePeopleSchema(db); } finally { db.close(); }
  const directory = createPeople(storage);
  const login = values => directory.login({ tenantKey: 't1', appId: 'a1', name: 'Fixture', ...values });
  assert.equal(login({ openId: 'ou_open' }).id, 'P-old');
  assert.equal(login({ openId: 'ou_old_app', appId: 'old-app' }).id, 'P-old');
  assert.equal(login({ openId: 'ou_union', appId: 'a2', unionId: 'on_union' }).id, 'P-old');
  assert.equal(login({ openId: 'ou_user', appId: 'a3', userId: 'user' }).id, 'P-old');
  const other = login({ openId: 'ou_open', appId: 'a4', providerId: 'different-provider', unionId: 'on_union' });
  assert.notEqual(other.id, 'P-old');
  assert.equal(directory.resolvePerson({ feishuOpenId: 'ou_open' }), undefined);
  assert.equal(directory.resolvePerson({ providerId: 'different-provider', feishuUnionId: 'on_union' }).id, other.id);
  assert.equal(login({ openId: 'ou_open', userId: 'user', unionId: 'on_union', providerId: 'different-provider' }), null);
  assert.notEqual(login({ tenantKey: 't2', openId: 'ou_open', userId: 'user' }).id, 'P-old');
});

test('sessions slide until the absolute deadline and revocation takes effect before the next call', async t => {
  const folder = temporary(t);
  const storage = initializeWorkbench(folder);
  const start = Date.parse('2026-11-25T01:00:00Z');
  let time = start;
  const accounts = createSalesAccounts({ storage, now: () => time });
  const login = name => accounts.loginCompanyFeishu(identity(name), tenant, true);
  const read = header => accounts.teamSession(header, appId, tenant.tenantKey);
  const login1 = login('long-lived');
  const cookie = login1.headers.get('set-cookie');
  assert.match(cookie, /Max-Age=604800/);
  for (let elapsed = 7 * hour; elapsed < 168 * hour; elapsed += 7 * hour) {
    time = start + elapsed;
    assert.ok(read(cookie));
  }
  time = start + 168 * hour - 1;
  assert.ok(read(cookie));
  time++;
  assert.equal(read(cookie), null);
  const idle = login('idle').headers.get('set-cookie');
  time += 8 * hour;
  assert.equal(read(idle), null);
  const active = login('active').headers.get('set-cookie');
  const session = read(active);
  accounts.directory.offboard(session.person.id, null, 'offboarding-revoke', { source: 'feishu-event' });
  assert.throws(() => accounts.currentSession(session), { status: 401 });
  assert.equal(read(active), null);
  accounts.directory.restoreEmployment(session.person.id, 'feishu-event');
  assert.equal(read(active), null);
  assert.ok(read(login('active').headers.get('set-cookie')));
});

function wire(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const request = get(url, { headers, method }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) });
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}

test('gateway and Harness proxy preserve content validators, gzip and API no-store', async t => {
  const token = 't'.repeat(32);
  let server;
  server = await startWorkbenchServer({ dataDir: temporary(t, () => server?.stop()), config: { port: 0, syncDaemon: false, proxyToken: token,
    env: { DSH_SALES_CONFIG_KEY: 'b'.repeat(64) } }, logger: quiet });
  const domain = 'https://m3.test';
  const gateway = createSalesGateway({ readConfig: () => ({ origin: new URL(domain) }), upstream: server.origin });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => gateway.close(resolve)));
  const root = 'http://127.0.0.1:' + gateway.address().port;
  const host = { host: 'm3.test' };
  for (const asset of ['workbench.js', 'sales-team-renderer.js', 'workspace.js', 'workspace.css']) {
    const path = '/sales/team-static/' + asset;
    const plain = await wire(root + path, { ...host, 'accept-encoding': 'gzip;q=0, *;q=1' });
    const zipped = await wire(root + path, { ...host, 'accept-encoding': 'gzip' });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(zipped.body), plain.body);
    assert.equal(plain.headers.etag, zipped.headers.etag);
    assert.equal(zipped.headers.vary, 'Accept-Encoding');
    const cached = await wire(root + path, { ...host, 'if-none-match': '"nonmatching", ' + zipped.headers.etag });
    assert.equal(cached.status, 304);
    assert.equal(cached.body.length, 0);
    assert.equal(cached.headers.etag, plain.headers.etag);
    const head = await wire(root + path, { ...host, 'accept-encoding': 'gzip' }, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
  }
  assert.equal((await wire(root + '/sales/team-api/session-info', host)).headers['cache-control'], 'no-store');
  const proxy = createWorkbenchProxy(server.origin, token);
  const spec = { path: '/api/sales/workspace.js', methods: ['GET'] };
  const req = headers => new Request('https://harness.test' + spec.path, { headers });
  const asset = await proxy(spec, req({ 'accept-encoding': 'gzip' }), true);
  assert.equal(asset.headers.get('content-encoding'), 'gzip');
  assert.ok(gunzipSync(Buffer.from(await asset.arrayBuffer())).length);
  assert.equal((await proxy(spec, req({ 'if-none-match': asset.headers.get('etag') }), true)).status, 304);
});

test('scheduler holds its writer lease across separate processes and waits for in-flight work', async t => {
  const folder = temporary(t);
  const leaseModule = new URL('../sales-inbox/core/scheduler.mjs', import.meta.url).href;
  const source = `import { acquireSchedulerLease } from ${JSON.stringify(leaseModule)};
    acquireSchedulerLease(process.argv[1]); console.log('locked'); setInterval(() => {}, 60000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, folder], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  assert.equal((await once(child.stdout, 'data'))[0].toString().trim(), 'locked');
  assert.throws(() => acquireSchedulerLease(folder), { code: 'WORKBENCH_ALREADY_RUNNING' });
  await assert.rejects(startWorkbenchServer({ dataDir: folder, config: { port: 0 }, logger: quiet }), { code: 'WORKBENCH_ALREADY_RUNNING' });
  const exited = once(child, 'exit');
  child.kill();
  await exited;
  const server = await startWorkbenchServer({ dataDir: folder, config: { port: 0, cloud: true, prepareHost: true, syncDaemon: true,
    env: { DSH_SALES_CONFIG_KEY: 'd'.repeat(64) } }, logger: quiet });
  assert.equal(server.health().wecomSync.mode, 'core');
  assert.equal(server.health().wecomSync.status, 'unconfigured');
  assert.equal(server.health().scheduler.timers.includes('wecom-api-sync'), true);
  assert.equal(server.health().scheduler.timers.includes('wecom-sync'), false);
  await server.stop();
  acquireSchedulerLease(folder)();

  let fire;
  let ticks = 0;
  const work = Promise.withResolvers();
  const scheduler = createScheduler([['one', 1, () => { ticks++; return work.promise; }]], {
    clock: { setInterval(callback) { fire = callback; }, clearInterval() {} },
  });
  scheduler.start();
  fire(); fire();
  await Promise.resolve();
  assert.equal(ticks, 1);
  const stop = scheduler.stop();
  assert.equal(scheduler.health().inFlight, 1);
  work.resolve();
  await stop;
  assert.equal(scheduler.health().inFlight, 0);
});

test('WAL backup restores encrypted config with exported key, re-seal and environment recovery', async t => {
  const source = temporary(t);
  const target = temporary(t);
  const storage = initializeWorkbench(source);
  const config = createWorkbenchConfig(source, { env: {}, storage });
  storage.open();
  try {
    config.setMany({ model: { apiKey: 'fixture-secret' }, worker: { corpId } });
    const read = config.get('model');
    read.apiKey = 'mutated-copy';
    assert.equal(config.get('model').apiKey, 'fixture-secret');
    createWorkbenchConfig(source, { env: {} }).setMany({ model: { apiKey: 'changed-in-wal' } });
    assert.equal(config.get('model').apiKey, 'changed-in-wal');
    assert.equal(config.get('worker').corpId, corpId);
    const db = new DatabaseSync(storage.filename);
    try { await backup(db, join(target, 'workbench.sqlite')); } finally { db.close(); }
  } finally { storage.close(); }
  const exported = join(source, 'recovery.key');
  exportWorkbenchKey(source, exported, { env: {} });
  if (process.platform !== 'win32') {
    assert.equal(statSync(exported).mode & 0o777, 0o600);
    chmodSync(exported, 0o644);
    assert.throws(() => resealWorkbenchKey(target, { input: exported }), /私有/);
    chmodSync(exported, 0o600);
  }
  assert.equal(createWorkbenchConfig(target, { env: { DSH_SALES_CONFIG_KEY: readFileSync(exported).toString('hex') } })
    .get('model').apiKey, 'changed-in-wal');
  const wrong = join(target, 'wrong.key');
  writeFileSync(wrong, Buffer.alloc(32), { mode: 0o600 });
  assert.throws(() => resealWorkbenchKey(target, { input: wrong }));
  const cli = spawnSync(process.execPath, ['scripts/workbench-key.mjs', 're-seal', '--data-dir', target, '--file', exported],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(createWorkbenchConfig(target, { env: {} }).get('model').apiKey, 'changed-in-wal');
  if (process.platform !== 'win32') assert.equal(statSync(join(target, masterKeyFile)).mode & 0o777, 0o600);
  assert.throws(() => resealWorkbenchKey(target, { input: exported }), { code: 'EEXIST' });
});

test('workbench proxy deadline covers response headers only, so slow large downloads are not cut mid-body', async () => {
  const token = 't'.repeat(40);
  let signal;
  const chunks = [Buffer.alloc(1024, 1), Buffer.alloc(1024, 2)];
  const fetchImpl = async (_target, init) => {
    signal = init.signal;
    let sent = 0;
    return new Response(new ReadableStream({
      async pull(controller) {
        await new Promise(resolve => setTimeout(resolve, 40));
        if (sent < chunks.length) controller.enqueue(chunks[sent++]); else controller.close();
      },
    }), { headers: { 'content-type': 'application/octet-stream' } });
  };
  const proxy = createWorkbenchProxy('http://127.0.0.1:3093/', token, fetchImpl, { responseTimeout: 20 });
  const spec = { path: '/sales/team-api/collector', methods: ['GET'] };
  const result = await proxy(spec, new Request('https://harness.test/sales/team-api/collector?installer=x'));
  const body = Buffer.from(await result.arrayBuffer());
  assert.equal(body.length, 2048);
  assert.equal(signal.aborted, false);

  const slowHeaders = createWorkbenchProxy('http://127.0.0.1:3093/', token, (_target, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  }), { responseTimeout: 20 });
  assert.equal((await slowHeaders(spec, new Request('https://harness.test/sales/team-api/collector'))).status, 503);
});
