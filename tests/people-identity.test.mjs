import { scanFixture } from './fixtures/claim-m1.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { migrateJsonToSqlite } from '../sales-inbox/store/migrate.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { ensurePeopleSchema, insertPerson } from '../sales-inbox/people.mjs';
import { openLocalWeComDatabase } from '../scripts/legacy-chat-db.mjs';
import { weComOwnerId } from '../sales-inbox/sales-wecom-login.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { migratePeople } from '../scripts/migrate-people.mjs';
import { migrateCustomerIdentity } from '../scripts/migrate-customer-identity.mjs';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';

const appId = 'fixture-app';
const company = { tenantKey: 'fixture-tenant' };
const corpId = 'wwFixture';
const secret = 'fixture-credential-0123456789';
const oldFeishu = 'feishu-' + 'a'.repeat(32);
const oldWeCom = weComOwnerId(corpId, 'fixture-user');
const oldBoss = weComOwnerId(corpId, 'fixture-boss');
const oldPending = weComOwnerId(corpId, 'fixture-pending');
const external = weComCustomerId(corpId, 'external');
const local = 'local-wecom-' + 'b'.repeat(24);
const day = '2026-11-24';
const at = day + 'T12:00:00.000+08:00';
const digest = 'a'.repeat(64);
const link = 'Fixture Seller=Fixture WeCom';
const save = (folder, name, data) => writeFileSync(join(folder, name), JSON.stringify(data));
const bytesAt = folder => Object.fromEntries(readdirSync(folder, { withFileTypes: true }).filter(item => item.isFile())
  .map(item => [item.name, readFileSync(join(folder, item.name))]));

function temp(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-people-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function request(path, cookie, body, headers = {}) {
  return new Request('https://test.example' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function identity(openId, name = openId, tenantKey = company.tenantKey) {
  return { appId, openId, name, tenantKey };
}

function fixtureCore(folder, { fetch = async () => assert.fail('Unexpected network'), clock, syncDaemon = false, env = {} } = {}) {
  let accounts;
  const core = createWorkbenchCore({ dataDir: folder, fetch, clock,
    config: { env, prepareHost: false, syncDaemon, workerHome: folder, archiveHome: folder,
      createFeishuLogin(args) {
        accounts = args.accounts;
        return { teamAppId: () => appId };
      },
    },
  });
  return { core, accounts, route: (path, req) => core.routes.get(path)(req),
    team: (endpoint, cookie, body) => core.routes.get('/sales/team-api')(request('/sales/team-api/' + endpoint, cookie, body)) };
}

function configure(folder) {
  save(folder, 'sales-feishu-company.json', company);
  save(folder, 'wecom-sync.config.json', { corpId, secret });
  save(folder, 'sales-wecom-login.json', { agentId: '1000003', redirectUrl: 'https://test.example/sales/wecom-return' });
}

async function login(accounts, openId) {
  const response = accounts.loginCompanyFeishu(identity(openId), company, true);
  assert.equal(response.status, 200);
  const { person } = await response.json();
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return { person, cookie, session: () => accounts.teamSession(cookie, appId, company.tenantKey) };
}

test('company signup, business gate, QR validation, pending merge, collision, administration and disabled sessions', async t => {
  const folder = temp(t);
  configure(folder);
  const calls = [];
  const fetch = async (url, options) => {
    const endpoint = url.pathname.split('/').slice(-2).join('/');
    calls.push(endpoint);
    assert.equal(url.origin, 'https://qyapi.weixin.qq.com');
    if (endpoint.endsWith('gettoken')) return Response.json({ errcode: 0, access_token: 'test-token', expires_in: 7200 });
    if (endpoint.endsWith('getuserinfo')) return Response.json({ errcode: 0, userid: url.searchParams.get('code') });
    assert.equal(endpoint, 'user/get');
    return Response.json({ errcode: 0, userid: url.searchParams.get('userid'), status: 1, name: '测试企微' });
  };
  const { accounts, team, route } = fixtureCore(folder, { fetch, env: { DSH_SALES_CONFIG_KEY: '21'.repeat(32) } });
  const worker = { 'x-sales-pilot': createHash('sha256').update('sales-wecom-import:' + secret).digest('hex') };
  const imported = await route('/sales/api/lead', request('/sales/api/lead', null,
    { action: 'wecom-import', corpId, externalId: 'external', name: '客户', memberId: 'fixture-user', ownerName: '企微销售', enteredAt: at }, worker));
  assert.equal(imported.status, 200);
  assert.equal(accounts.directory.resolvePerson({ wecomUserId: 'fixture-user', wecomCorpId: corpId }), undefined);
  assert.match((await imported.json()).lead.owner.id, /^unclaimed-/);
  assert.equal(accounts.directory.unclaimed(corpId)[0].customerCount, 1);
  assert.equal(accounts.loginCompanyFeishu(identity('outside', '测试', 'other-tenant'), company), null);
  const sales = await login(accounts, 'seller');
  assert.match(sales.person.id, /^P-/);
  assert.equal(sales.session().role, 'sales');
  assert.equal(accounts.directory.resolvePerson({ feishuOpenId: 'seller' }).status, 'active');
  for (const endpoint of ['customers', 'daily', 'chat']) {
    assert.equal((await team(endpoint, sales.cookie)).status, 200, endpoint);
  }
  for (const endpoint of ['notification-status', 'people']) {
    assert.equal((await team(endpoint, sales.cookie)).status, 403, endpoint);
  }
  for (const endpoint of ['wecom-connection']) {
    const response = await team(endpoint, sales.cookie);
    assert.equal(response.status, 409, endpoint);
    assert.equal((await response.json()).error, '请先绑定企业微信');
  }
  assert.equal((await team('collection-status', sales.cookie, {})).status, 409);
  assert.equal((await team('customer-claims', sales.cookie)).status, 404);
  async function scan(user, userId) {
    const start = await team('wecom-start', user.cookie, {});
    assert.equal(start.status, 200);
    const url = new URL((await start.json()).url);
    assert.match(url.pathname, /qrConnect$/);
    const query = new URLSearchParams({ state: url.searchParams.get('state'), code: userId });
    assert.equal((await route('/sales/wecom-return', request('/sales/wecom-return?' + query))).status, 200);
    return team('wecom-confirm', user.cookie, {});
  }
  assert.equal((await scan(sales, 'fixture-user')).status, 200);
  assert.equal(sales.session().person.id, sales.person.id);
  assert.equal(accounts.directory.resolvePerson({ legacyOwnerId: sales.person.id }).id, sales.person.id);
  assert.equal(accounts.directory.get(sales.person.id).id, sales.person.id);
  assert.equal(accounts.directory.unclaimed(corpId)[0].customerCount, 1);
  scanFixture(folder, corpId, { 'fixture-user':['external'] });
  const claim = accounts.directory.previewClaim(corpId, 'fixture-user', sales.person.id, sales.person.id);
  accounts.directory.assignUnclaimed(corpId, 'fixture-user', sales.person.id, sales.person.id, claim.preview);
  assert.deepEqual((await (await team('customers', sales.cookie)).json()).leads.map(lead => lead.owner.id), [sales.person.id]);
  const collision = await login(accounts, 'other');
  const rejected = await scan(collision, 'fixture-user');
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /seller/);
  assert.equal(accounts.directory.resolvePerson({ wecomUserId: 'fixture-user' }).id, sales.person.id);
  assert.equal((await team('logout', collision.cookie, {})).status, 200);
  assert.equal(collision.session(), null);

  const boss = await login(accounts, 'boss');
  assert.equal((await scan(boss, 'fixture-boss')).status, 200);
  assert.equal(accounts.setTeamOwner(boss.person.id, appId, company.tenantKey), true);
  assert.equal(accounts.setTeamOwner(sales.person.id, appId, company.tenantKey), false);
  assert.equal((await team('people', sales.cookie, { id: sales.person.id, action: 'role', role: 'admin' })).status, 403);
  assert.equal((await team('people', boss.cookie, { id: sales.person.id, action: 'role', role: 'manager' })).status, 200);
  assert.equal(sales.session().role, 'manager');
  assert.equal((await team('people', boss.cookie, { id: sales.person.id, action: 'rebind', userId: 'fixture-new' })).status, 200);
  assert.equal(sales.session(), null);
  assert.equal(accounts.directory.resolvePerson({ wecomUserId: 'fixture-new' }).id, sales.person.id);
  const renewed = await login(accounts, 'seller');
  assert.equal((await team('people', boss.cookie, { id: sales.person.id, action: 'disable' })).status, 200);
  assert.equal((await team('customers', renewed.cookie)).status, 403);
  assert.equal(accounts.loginCompanyFeishu(identity('seller'), company).status, 200);
  const disabled = (await (await team('people', boss.cookie)).json()).people.find(row => row.id === sales.person.id);
  assert.equal(disabled.customerCount, 0);
  assert.equal(disabled.status, 'disabled');
  const successor = await login(accounts, 'successor');
  assert.equal((await scan(successor, 'fixture-successor')).status, 200);
  assert.equal((await team('people', boss.cookie, { id: successor.person.id, action: 'transfer', customerId: external })).status, 200);
  const [card] = (await (await team('customers', successor.cookie)).json()).leads;
  assert.equal(card.owner.id, successor.person.id);
  assert.equal(card.events[0].fromOwner.id, boss.person.id);
  assert.ok(card.events.some(e => e.fromOwner?.id === sales.person.id && e.reason === '销售岗位移除交接'));
  assert.equal(card.events[0].employeeId, boss.person.id);

  const store = initializeWorkbench(folder);
  const audit = store.read(db => db.prepare('SELECT type, actor_id FROM people_events WHERE person_id = ? ORDER BY id')
    .all(sales.person.id));
  assert.deepEqual(audit.map(row => row.type), ['open', 'bind', 'wecom-claim', 'role', 'bind', 'rebind', 'sales-disable', 'sales-role-handoff']);
  assert.ok(audit.slice(-3).every(row => row.actor_id === boss.person.id));
  assert.equal((await team('people', boss.cookie, { id: successor.person.id, action: 'unbind' })).status, 200);
  assert.equal((await team('customers', successor.cookie)).status, 401);
  assert.equal((await team('customers', (await login(accounts, 'successor')).cookie)).status, 200);

  // 超级管理员可以有多位：现任超管能指定第二位，但最后一位超管不能被降级
  const deputy = await login(accounts, 'deputy');
  assert.equal((await scan(deputy, 'fixture-deputy')).status, 200);
  assert.equal((await team('people', deputy.cookie, { id: deputy.person.id, action: 'role', role: 'admin' })).status, 403);
  assert.equal((await team('people', boss.cookie, { id: deputy.person.id, action: 'role', role: 'admin' })).status, 200);
  assert.equal(accounts.directory.get(deputy.person.id).role, 'admin');
  const deputyAdmin = await login(accounts, 'deputy');
  assert.equal((await team('people', deputyAdmin.cookie, { id: boss.person.id, action: 'role', role: 'manager' })).status, 200);
  assert.equal(accounts.directory.get(boss.person.id).role, 'manager');
  const lastAdmin = await team('people', deputyAdmin.cookie, { id: deputy.person.id, action: 'role', role: 'manager' });
  assert.equal(lastAdmin.status, 409);
  assert.equal(accounts.directory.get(deputy.person.id).role, 'admin');
  assert.ok(calls.includes('user/get'));
});

test('旧人员表启动后保留原主键、任职状态和企微绑定，并可重复初始化', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  ensurePeopleSchema(db);
  db.exec('ALTER TABLE people DROP COLUMN roster_dismissed');
  const id = insertPerson(db, { name: '待登录销售', role: 'sales', status: 'pending-login', corpId, userId: 'before' }, at);
  ensurePeopleSchema(db);
  assert.deepEqual({ ...db.prepare('SELECT id, status, placeholder, roster_dismissed FROM people').get() },
    { id, status: 'pending-login', placeholder: 1, roster_dismissed: 0 });
  db.prepare('UPDATE people SET roster_dismissed = 1 WHERE id = ?').run(id);
  ensurePeopleSchema(db);
  assert.equal(db.prepare('SELECT roster_dismissed FROM people WHERE id = ?').get(id).roster_dismissed, 1);
});

test('管理员可移出、恢复未登录人员，并将已移出或离职人员的全部客户原子转交', async t => {
  const folder = temp(t);
  configure(folder);
  const { accounts, team, route } = fixtureCore(folder, { env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) } });
  const store = initializeWorkbench(folder);
  const boss = await login(accounts, '老板');
  accounts.linkWeCom(boss.session(), { corpId, userId: 'boss' });
  assert.equal(accounts.setTeamOwner(boss.person.id, appId, company.tenantKey), true);
  const seller = await login(accounts, '销售');
  accounts.linkWeCom(seller.session(), { corpId, userId: 'seller' });
  // 旧管理接口仍兼容保存过的待登录名单行。
  const sourceId = store.transaction(() => store.read(db => insertPerson(db, {name:'原负责人', status:'pending-login'}, at)));
  const source = accounts.directory.get(sourceId);
  const act = body => team('people', boss.cookie, body);
  assert.equal((await team('people', seller.cookie, { id: source.id, action: 'dismiss' })).status, 403);
  assert.equal((await act({ id: seller.person.id, action: 'dismiss' })).status, 409);
  const customers = [external, local, 'historical-archived'];
  for (const id of customers) {
    store.insertCustomer({ id, name: '移交客户', owner: { id: source.id, name: source.name },
      ...(id === external && { wecom: { externalId: 'external' } }), events: [] });
  }
  const transfer = { action: 'transfer-all', fromId: source.id, id: seller.person.id };
  assert.equal((await act(transfer)).status, 409);
  const removed = await act({ id: source.id, action: 'dismiss' });
  assert.equal(removed.status, 200);
  const row = (await removed.json()).people.find(person => person.id === source.id);
  assert.deepEqual([row.status, row.customerCount], ['dismissed', customers.length]);
  const host = await route('/api/sales/lead', request('/api/sales/lead'));
  assert.equal(host.status, 200);
  assert.ok(!(await host.json()).agents.some(person => person.id === source.id));
  assert.equal((await route('/api/sales/wecom-follow', request('/api/sales/wecom-follow', null,
    { action: 'sync', id: external, actor: source.id }))).status, 403);
  assert.equal((await team('people', seller.cookie, { id: source.id, action: 'restore' })).status, 403);
  assert.equal((await act({ id: source.id, action: 'restore' })).status, 200);
  assert.equal(accounts.directory.get(source.id).status, 'pending-login');
  assert.equal((await act({ id: source.id, action: 'dismiss' })).status, 200);
  assert.equal((await act({ ...transfer, id: boss.person.id })).status, 409);
  assert.equal((await team('people', seller.cookie, transfer)).status, 403);
  const published = () => store.read(db => db.prepare("SELECT payload FROM platform_outbox WHERE topic = 'sales.customer-transferred'")
    .all().map(row => JSON.parse(row.payload)));
  store.transaction(() => store.read(db => db.exec(`CREATE TRIGGER interrupt_handoff BEFORE UPDATE ON customers
    WHEN OLD.id = '${local}' BEGIN SELECT RAISE(ABORT, '中断移交'); END`)));
  assert.equal((await act(transfer)).ok, false);
  assert.deepEqual(store.listCustomers().map(row => row.owner_id), customers.map(() => source.id));
  assert.deepEqual(published(), []);
  store.transaction(() => store.read(db => db.exec('DROP TRIGGER interrupt_handoff')));
  assert.equal((await act(transfer)).status, 200);
  assert.equal((await act(transfer)).status, 200);
  for (const { body } of store.listCustomers()) {
    assert.equal(body.owner.id, seller.person.id);
    assert.equal(body.initialOwnerId, source.id);
    assert.deepEqual(body.events.map(e => [e.type, e.fromOwner.id, e.toOwner.id, e.employeeId]),
      [['handoff', source.id, seller.person.id, boss.person.id]]);
  }
  assert.equal(store.getCustomer(external).body.wecomOwnerId, source.id);
  assert.deepEqual(published().map(e => [e.customerId, e.fromOwner, e.toOwner, e.realActorId]).sort(),
    customers.map(id => [id, source.id, seller.person.id, boss.person.id]).sort());
  assert.equal((await act({ id: seller.person.id, action: 'disable' })).status, 200);
  const successor = await login(accounts, '接手销售');
  accounts.linkWeCom(successor.session(), { corpId, userId: 'successor' });
  assert.equal((await act({ action: 'transfer-all', fromId: seller.person.id, id: successor.person.id })).status, 200);
  for (const { body } of store.listCustomers()) {
    assert.equal(body.owner.id, successor.person.id);
    assert.deepEqual(body.events.map(e => e.fromOwner.id), [boss.person.id, seller.person.id, source.id]);
  }
});

function legacyFixture(folder) {
  configure(folder);
  const seller = { id: oldFeishu, name: 'Fixture Seller' };
  const wecom = { id: oldWeCom, name: 'Fixture WeCom' };
  const lead = { id: external, name: '客户', owner: wecom, enteredAt: at,
    wecom: { corpId, externalId: 'external', memberId: 'fixture-user' },
    events: [{ type: 'handoff', fromOwner: seller, toOwner: wecom, employeeId: oldFeishu, recordedBy: oldFeishu,
      confirmedBy: oldWeCom, revokedBy: oldFeishu, initialOwnerId: oldFeishu, text: oldFeishu }] };
  const imported = { id: local, name: '本机客户', owner: seller, events: [] };
  const boss = { id: weComCustomerId(corpId, 'boss-customer'), name: '老板客户',
    owner: { id: oldBoss, name: 'Fixture Boss' }, wecom: { corpId, externalId: 'boss-customer', memberId: 'fixture-boss' } };
  const pending = { id: weComCustomerId(corpId, 'pending-customer'), name: '待登录客户',
    owner: { id: oldPending, name: 'Fixture Pending' }, wecom: { corpId, externalId: 'pending-customer' } };
  save(folder, 'leads.json', [lead, boss, pending]);
  save(folder, 'sales-accounts.json', {
    [oldFeishu]: { member: { name: seller.name }, feishu: identity('seller', seller.name), sessions: [] },
    [oldBoss]: { feishu: identity('boss', boss.owner.name), sessions: [] },
  });
  save(folder, 'sales-team-owner.json', identity('boss'));
  save(folder, 'wecom-sync.state.json', { members: ['fixture-pending'], seen: { 'pending-customer': { owner: 'fixture-pending', baseline: true } } });
  save(folder, 'sales-grade-suggestions.json', { [external]: { owner: oldWeCom, automaticHistory: [{ owner: oldFeishu }] } });
  save(folder, 'communication-reviews.json', { [day + '|' + external]: {
    by: oldWeCom, businessOwner: oldFeishu, businessEvents: [{ by: oldWeCom, businessOwner: oldFeishu }],
  } });
  save(folder, 'chat-workspace.json', { bindings: [
    { leadId: external, chatKey: JSON.stringify(['source', 'conversation']), owner: oldFeishu },
  ], analyses: [{ leadId: external, owner: oldWeCom }] });
  save(folder, 'customer-dossiers.json', { [external]: { corrections: [{ actor: oldFeishu }], overrides: { plan: { actor: oldWeCom } } } });
  save(folder, 'personnel-feishu-sync.json', { [digest + ':' + day + '|' + oldWeCom]: {
    operation: { businessKey: day + '|' + oldFeishu }, receipt: { ownerId: oldFeishu },
  } });
  save(folder, 'wecom-test-notices.json', { test: { recipient: oldWeCom } });
  const chat = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  try {
    chat.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)').run(local, oldFeishu, JSON.stringify(imported));
    chat.prepare('INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, ?, ?)')
      .run(oldFeishu, local, digest, at, 'outgoing', oldFeishu);
    chat.prepare('INSERT INTO local_chat_revisions VALUES (?, ?, ?, ?)').run(oldFeishu, local, digest, digest);
    chat.prepare('INSERT INTO local_chats VALUES (?, ?, ?)').run(oldFeishu, local, 'legacy');
    chat.prepare('INSERT INTO employee_chat_legacy_links VALUES (?, ?, ?)').run(oldFeishu, 'legacy', local);
    chat.prepare('INSERT INTO employee_chat_sources VALUES (?, ?, ?, ?)').run(company.tenantKey, 'source', oldFeishu, '测试');
    chat.prepare('INSERT INTO employee_chat_active VALUES (?, ?, ?)').run(company.tenantKey, oldFeishu, 'source');
    chat.prepare('INSERT INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)').run(company.tenantKey, 'source', 'conv', oldFeishu, local, '本机客户');
    chat.prepare('INSERT INTO employee_chat_participants VALUES (?, ?, ?, ?, ?, ?)').run(company.tenantKey, 'source', 'participant', local, 'migration', at);
    chat.prepare('INSERT INTO employee_chat_batches (tenant, source, batch, payload, receipt) VALUES (?, ?, ?, ?, ?)').run(company.tenantKey, 'source', 'batch', 'digest',
      JSON.stringify({ ownerId: oldFeishu, employeeId: oldWeCom, customerId: local }));
    chat.prepare('INSERT INTO employee_chat_claims (id, tenant, source, conversation, name, owner, owner_name, acted_by, legacy) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('claim', company.tenantKey, 'source', 'pending', '待认领', oldFeishu, seller.name, oldBoss, JSON.stringify(imported));
    chat.prepare('INSERT INTO employee_chat_claim_events VALUES (?, ?, ?)').run('claim', local, JSON.stringify({ employeeId: oldBoss, fromOwner: seller }));
  } finally { chat.close(); }
  const status = new DatabaseSync(join(folder, 'employee-collection.sqlite'));
  try {
    status.exec('CREATE TABLE employee_collection (tenant TEXT, employee TEXT, owner TEXT, PRIMARY KEY (tenant, employee))');
    status.prepare('INSERT INTO employee_collection VALUES (?, ?, ?)').run(company.tenantKey, oldFeishu, oldWeCom);
  } finally { status.close(); }
  const notice = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'));
  try {
    notice.exec('CREATE TABLE wecom_notifications (type TEXT, lead TEXT, batch TEXT, recipient TEXT)');
    notice.prepare('INSERT INTO wecom_notifications VALUES (?, ?, ?, ?)').run('collection-stale', JSON.stringify([company.tenantKey, oldFeishu]), day, 'fixture-user');
  } finally { notice.close(); }
}

test('people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs', async t => {
  const folder = temp(t);
  legacyFixture(folder);
  const before = bytesAt(folder);
  const preview = migratePeople(folder, { links: [link] });
  assert.deepEqual(preview, { mode: 'dry-run', before: 4, after: 3, pending: 1, unverifiedWeCom: 0, linked: 1 });
  assert.deepEqual(bytesAt(folder), before);
  assert.throws(() => migratePeople(folder, { apply: true, links: [link], beforePublish(index) {
    if (index === 3) throw new Error('injected publish failure');
  } }), /injected publish failure/);
  assert.deepEqual(bytesAt(folder), before);
  const migrated = migratePeople(folder, { apply: true, links: [link] });
  assert.ok(existsSync(join(migrated.backup, 'employee-wecom-chats.sqlite')));
  assert.deepEqual(readFileSync(join(migrated.backup, 'originals', 'leads.json')), before['leads.json']);
  const after = bytesAt(folder);
  assert.equal(migratePeople(folder, { apply: true, links: [link] }).alreadyApplied, true);
  assert.deepEqual(bytesAt(folder), after);

  const { accounts, route, team } = fixtureCore(folder, { env: { DSH_SALES_CONFIG_KEY: '21'.repeat(32) } });
  const p = accounts.directory.resolvePerson({ legacyOwnerId: oldWeCom });
  assert.equal(accounts.directory.resolvePerson({ legacyOwnerId: oldFeishu }).id, p.id);
  assert.equal(accounts.directory.resolvePerson({ feishuOpenId: 'boss' }).role, 'admin');
  assert.equal(accounts.directory.resolvePerson({ wecomUserId: 'fixture-pending' }), undefined);
  assert.equal(accounts.directory.resolvePerson({ legacyOwnerId: oldPending }).status, 'placeholder');
  const storage = initializeWorkbench(folder);
  const lead = storage.getCustomer(external).body;
  assert.equal(lead.owner.id, p.id);
  assert.equal(lead.events[0].text, oldFeishu);
  assert.equal(lead.events[0].fromOwner.id, p.id);
  assert.equal(lead.events[0].employeeId, p.id);
  assert.equal(storage.readFile('communication-reviews.json')[day + '|' + external].businessEvents[0].businessOwner, p.id);
  const receipts = storage.readFile('personnel-feishu-sync.json');
  assert.equal(receipts[digest + ':' + day + '|' + p.id].operation.businessKey, day + '|' + p.id);
  const sqlite = new DatabaseSync(storage.filename, { readOnly: true });
  try {
    for (const { name } of sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) {
      if (name === 'people_aliases') continue;
      const rows = sqlite.prepare('SELECT * FROM ' + name).all().map(row => ({ ...row }));
      for (const row of rows) {
        if (name === 'local_chat_messages') delete row.body;
        if (name === 'customers' && row.id === external) row.body = JSON.stringify({ ...lead, events: lead.events.map(event => ({ ...event, text: undefined })) });
      }
      assert.doesNotMatch(JSON.stringify(rows), /(?:feishu-[a-f0-9]{32}|(?<!local-)wecom-[a-f0-9]{24})/, name);
    }
    assert.equal(sqlite.prepare('SELECT body FROM local_chat_messages').get().body, oldFeishu);
  } finally { sqlite.close(); }
  for (const [name, table] of [['employee-collection.sqlite', 'employee_collection'], ['wecom-notifications.sqlite', 'wecom_notifications']]) {
    const db = new DatabaseSync(join(folder, name), { readOnly: true });
    try {
      const row = db.prepare('SELECT * FROM ' + table).get();
      assert.doesNotMatch(JSON.stringify(row), /(?:feishu-[a-f0-9]{32}|wecom-[a-f0-9]{24})/);
      assert.equal(row.employee ?? row.recipient, p.id);
    } finally { db.close(); }
  }
  assert.deepEqual(readFileSync(join(folder, 'wecom-sync.state.json')), before['wecom-sync.state.json']);
  const readCards = async () => (await route('/api/sales/lead', request('/api/sales/lead'))).json();
  const cards = await readCards();
  assert.equal(cards.leads.length, 4);
  assert.equal(cards.localIdentityPending, 1);
  assert.equal(cards.leads.find(row => row.id === local).chatFacts.count, 0);
  // 本机旧客户没有企微企业归属。用同批已归属客户验证证据读取及两户隔离。
  assert.equal(cards.leads.find(row => row.id === external).chatFacts.count, 0);
  const evidence = storage.transaction(() => storage.read(db => createEvidenceStore(db).insertMessage({
    tenantKey: company.tenantKey, corpId, customerId: external, direction: 'incoming',
    content: '已确认的截图消息', source: 'screenshot_vlm', occurredAt: at, observedAt: at,
  })));
  assert.equal(evidence.inserted, true);
  const withEvidence = await readCards();
  assert.equal(withEvidence.leads.find(row => row.id === external).chatFacts.count, 1);
  assert.equal(withEvidence.leads.find(row => row.id === local).chatFacts.count, 0);
  const daily = await (await route('/api/sales/daily', request('/api/sales/daily?view=personnel-preview&date=' + day))).json();
  assert.deepEqual(daily.rows.map(row => [row.id,row.wechatAdded]), [['WA-wwFixture-fixture%2Duser',1]]);
  const sales = await login(accounts, 'seller');
  // 缺企业归属的历史卡不可办理。补上企业来源后仍待核身份，明确勿扰禁止主动计划、允许内部备注。
  const denied = await team('daily', sales.cookie, { action: 'plan', id: local, note: '继续核对资料' });
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).code, 'CUSTOMER_NOT_FOUND');
  storage.updateCustomer(local, row => ({ ...row, wecom: { local: true, corpId }, contactRestriction: '请勿扰' }));
  assert.equal((await readCards()).leads.find(row => row.id === local).chatFacts.count, 0);
  const legacyPlanGrade = await team('daily', sales.cookie, { action: 'plan', id: local, grade: 'B', nextStep: '继续跟进', nextAt: '2026-12-31' });
  assert.equal(legacyPlanGrade.status, 409);
  assert.match((await legacyPlanGrade.json()).error, /购买事项的等级/);
  const unapproved = await team('daily', sales.cookie, { action: 'plan', id: local, nextStep: '继续跟进', nextAt: '2026-12-31' });
  assert.equal(unapproved.status, 409);
  assert.equal((await unapproved.json()).code, 'CONTACT_RESTRICTED');
  const result = await team('daily', sales.cookie, { action: 'plan', id: local, note: '继续核对资料' });
  assert.equal(result.status, 200);
  const { lead: updated } = await result.json();
  assert.equal(updated.identityPending, true);
  assert.equal(updated.note, '继续核对资料');
  const chat = await team('chat?lead=' + local, sales.cookie);
  assert.equal(chat.status, 200);
  const follow = await route('/api/sales/wecom-follow', request('/api/sales/wecom-follow', null,
    { action: 'follow', actor: p.id, id: local, note: '继续跟进' }));
  assert.equal(follow.status, 200);
});

test('startup interlock keeps manager pages readable and stops all tasks with legacy JSON or consolidated SQLite', async t => {
  for (const sqliteFirst of [false, true]) {
    const folder = temp(t);
    legacyFixture(folder);
    if (sqliteFirst) migrateJsonToSqlite(folder, { apply: true });
    const clock = { now: Date.now, setInterval() { assert.fail('write task started'); } };
    const { core, route } = fixtureCore(folder, { clock, syncDaemon: true });
    core.start();
    assert.equal(core.health().storage.status, 'read-only');
    const view = await (await route('/api/sales/lead', request('/api/sales/lead'))).json();
    assert.match(view.upgradeMessage, /migrate-people\.mjs/);
    // 未合库的只读模式只呈现 leads.json。合库后导入客户已在 customers 中。
    assert.equal(view.leads.length, sqliteFirst ? 4 : 3);
    assert.equal(view.leads.some(item => item.id === local), sqliteFirst);
    const write = await route('/sales/api/lead', request('/sales/api/lead', undefined, { action: 'wecom-import' }));
    assert.equal(write.status, 503);
    assert.match((await write.json()).error, /migrate-people\.mjs/);
    assert.equal(existsSync(join(folder, 'workbench.sqlite')), sqliteFirst);
    assert.equal(migratePeople(folder, { apply: true, links: [link] }).after, 3);
  }
});

test('verified binding uses the migrated alias when the historical record had no WeCom userid', async t => {
  const folder = temp(t);
  configure(folder);
  save(folder, 'leads.json', [
    { id: external, name: '测试客户', owner: { id: oldWeCom, name: 'Fixture WeCom' }, wecom: { corpId, externalId: 'external' } },
    { id: weComCustomerId(corpId, 'second'), name: '测试客户二',
      owner: { id: oldPending, name: '未登录成员' }, wecom: { corpId, externalId: 'second' } },
  ]);
  save(folder, 'sales-accounts.json', { [oldFeishu]: { member: { name: 'Fixture Seller' }, feishu: identity('seller') } });
  assert.equal(migratePeople(folder, { apply: true, links: [link] }).unverifiedWeCom, 2);
  const { accounts } = fixtureCore(folder);
  const seller = await login(accounts, 'seller');
  accounts.linkWeCom(seller.session(), { corpId, userId: 'fixture-user', name: '企微销售' });
  assert.equal(accounts.directory.resolvePerson({ wecomUserId: 'fixture-user' }).id, seller.person.id);
  const pending = accounts.directory.resolvePerson({ legacyOwnerId: oldPending });
  const firstLogin = await login(accounts, 'first-login');
  accounts.linkWeCom(firstLogin.session(), { corpId, userId: 'fixture-pending', name: '企微人员' });
  accounts.directory.forWeCom(corpId, 'fixture-pending', '企微人员');
  scanFixture(folder, corpId, { 'fixture-pending':['pending-customer'] });
  const preview = accounts.directory.previewClaim(corpId, 'fixture-pending', firstLogin.person.id, seller.person.id);
  assert.equal(preview.excluded, 1);
  assert.throws(() => accounts.directory.assignUnclaimed(corpId, 'fixture-pending', firstLogin.person.id, seller.person.id, preview.preview), /冲突/);
  assert.equal(firstLogin.session().person.id, firstLogin.person.id);
  assert.equal(accounts.directory.get(pending.id).status, 'placeholder');
  assert.equal(initializeWorkbench(folder).getCustomer(weComCustomerId(corpId,'second')).owner_id, pending.id);
  assert.throws(() => accounts.directory.bind(firstLogin.person.id, {corpId,userId:'fixture-user'}), {status:409});
});

test('customer identity migration runs after people and JSON consolidation, with a backup and repeatable apply', t => {
  const folder = temp(t);
  configure(folder);
  save(folder, 'leads.json', [
    { id: external, name: '客户', owner: { id: oldWeCom, name: 'Fixture WeCom' },
      enteredAt: at, wecom: { corpId, externalId: 'external', memberId: 'fixture-user' } },
  ]);
  save(folder, 'sales-accounts.json', { [oldFeishu]: { member: { name: 'Fixture Seller' }, feishu: identity('seller') } });
  const chat = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  chat.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)').run(local, oldFeishu,
    JSON.stringify({ id: local, name: '客户', owner: { id: oldFeishu, name: 'Fixture Seller' } }));
  chat.close();
  save(folder, 'customer-dossier-target.json', { verifiedDialogue: { [external]: { local, owner: oldFeishu } } });
  migratePeople(folder, { apply: true, links: [link] });
  const before = bytesAt(folder);
  assert.equal(migrateCustomerIdentity(folder).counts.verified, 1);
  assert.deepEqual(bytesAt(folder), before);
  const result = migrateCustomerIdentity(folder, { apply: true });
  assert.equal(result.counts.verified, 1);
  assert.ok(existsSync(join(result.backup, 'workbench.sqlite')));
  const current = bytesAt(folder);
  assert.equal(migrateCustomerIdentity(folder, { apply: true }).backup, null);
  assert.deepEqual(bytesAt(folder), current);
  assert.deepEqual(initializeWorkbench(folder).listCustomers().map(row => row.id), [external]);
});

test('daily upload reuses the original Feishu row after the personnel key changes', async t => {
  const folder = temp(t);
  const id = 'P-fixture';
  const newKey = day + '|' + id;
  let fields = { 同步键: day + '|' + oldFeishu };
  let writes = 0;
  const upload = createDailyUpload({ file: join(folder, 'personnel-feishu-sync.json'), table: 'fixture',
    url: 'https://test.example/base', dateFor: businessDate, aliasesFor: () => [oldFeishu],
    async callFeishu(action, args) {
      const names = Object.keys(dailyUploadFields);
      if (action === '+field-list') return { fields: names.map(name => ({ name, type: dailyUploadFields[name] })) };
      if (action === '+record-upsert') {
        assert.equal(args[args.indexOf('--record-id') + 1], 'recFixture');
        fields = JSON.parse(args[args.indexOf('--json') + 1]);
        writes++;
        return {};
      }
      const key = JSON.parse(args[args.indexOf('--filter-json') + 1]).conditions[0][2];
      const found = key === fields.同步键;
      return { fields: names, record_id_list: found ? ['recFixture'] : [], data: found ? [names.map(name => fields[name])] : [] };
    },
  });
  const report = () => ({ metrics: { wechatAdded: 0, communicationConfirmed: 0, appointmentConfirmed: 0, diagnosisConfirmed: 0 },
    activity: { followEvents: 0, phoneCustomers: 0 } });
  await upload.upload({ id, name: '测试销售' }, day, report);
  assert.equal(fields.同步键, newKey);
  assert.equal(writes, 1);
});

test('notification outbox stores person IDs and resolves WeCom userid only when delivering', async t => {
  const folder = temp(t);
  const id = 'P-fixture';
  const delivered = [];
  const lead = { id: external, name: '测试客户', owner: { id, name: '测试销售' }, enteredAt: at,
    wecom: { corpId, externalId: 'external' }, events: [{ id: 'assigned', type: 'import', wecomNotice: { type: 'assigned', recipient: id } }] };
  const notices = createNotifications({ folder, loadLeads: () => [lead], now: () => Date.parse(at),
    readConfig: () => ({ corpId, secret, notify: { enabled: true, enabledAt: at, channel: 'wecom', agentId: 1000003 } }),
    peopleFor: () => [lead.owner], firstResponse: { snapshot: () => new Map([[lead.id, { state: 'unknown' }]]) },
    recipients: { forLead: () => id, byWeCom: () => id, toWeCom: (recipient, corp) => {
      assert.equal(recipient, id);
      assert.equal(corp, corpId);
      return 'fixture-user';
    } },
    async fetchImpl(url, options) {
      assert.equal(url.origin, 'https://qyapi.weixin.qq.com');
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fake', expires_in: 7200 });
      assert.match(url.pathname, /message\/send$/);
      delivered.push(JSON.parse(options.body).touser);
      return Response.json({ errcode: 0 });
    },
  });
  await notices.tick();
  await notices.tick();
  assert.deepEqual(delivered, ['fixture-user']);
  assert.equal(notices.status().recent[0].recipient, id);
  assert.equal(notices.status().recent[0].status, 'sent');
});
