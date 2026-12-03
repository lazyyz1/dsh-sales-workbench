import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dailyFirstResponseFields, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createWorkbenchConfig, masterKeyFile } from '../sales-inbox/workbench-config.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createSandbox } from '../sales-inbox/sandbox.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const tenantKey = 'fixture_tenant';
const corpId = 'wwFixture';
const origin = 'https://workbench.example.test';
const secret = 'secret-for-r4-fixtures-only';
const appId = 'cli_r4fixture';
const fixedNow = Date.parse('2026-11-24T09:30:00+08:00');
const write = (folder, name, data) => writeFileSync(join(folder, name), JSON.stringify(data));
const keys = (value, expected) => assert.deepEqual(Object.keys(value).sort(), expected.split(' ').sort());
const ok = data => Response.json({ code: 0, data });

function fixture(t, { sandbox, network, timeout, env = {}, gateway = true, portraitAcceptance = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'r4-setup-'));
  const cores = [];
  t.after(async () => {
    for (const core of cores.reverse()) await core.stop();
    rmSync(folder, { force: true, recursive: true });
  });
  const runtimeEnv = { DSH_SALES_CONFIG_KEY: '21'.repeat(32), ...env };
  write(folder, 'sales-feishu-company.json', { tenantKey });
  if (gateway) write(folder, 'sales-team-access.json', { origin, port: 3443 });
  if (portraitAcceptance) writeFileSync(join(folder, 'portrait-acceptance.local'), '');
  write(folder, 'wecom-sync.config.json', { corpId, secret });
  write(folder, 'wecom-sync.state.json', {
    members: ['linked', 'denied'],
    memberNames: { linked: '员工甲', denied: '员工乙' },
    memberWarnings: { blocked: { userId: 'denied', code: 84061 } },
  });
  let accounts;
  let at = fixedNow;
  const logger = { error: assert.fail, warn() {}, log() {} };
  const start = () => {
    const core = createWorkbenchCore({ dataDir: folder,
      fetch: network || (() => assert.fail('Unexpected fetch')),
      clock: { now: () => at },
      config: { workerHome: folder, prepareHost: false, syncDaemon: false, env: runtimeEnv, sandbox,
        setupTimeoutMs: timeout, createFeishuLogin(args) {
          accounts = args.accounts;
          return { teamAppId: () => appId };
        } }, logger,
    });
    cores.push(core);
    return core;
  };
  const core = start();
  const make = (name, user, body, requestHeaders) => new Request(origin + name, { headers: {
    'content-type': 'application/json', ...(user && { cookie: user.cookie }), ...requestHeaders,
  }, ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }) });
  const login = (id, { linked = true, admin = false } = {}) => {
    const identity = { appId, tenantKey, openId: 'ou_' + id, name: id };
    const user = accounts.loginCompanyFeishu(identity, { tenantKey }, true);
    const cookie = user.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, appId, tenantKey);
    if (linked) accounts.linkWeCom(session, { corpId, userId: id, name: id });
    if (admin) assert.equal(accounts.setTeamOwner(session.person.id, appId, tenantKey), true);
    return { cookie, id: session.person.id, wecomId: id };
  };
  const hv = (name, body, app = core) => app.routes.get('/api/sales/' + name)(make('/api/sales/' + name, null, body));
  const team = (name, user, body, requestHeaders) =>
    core.routes.get('/sales/team-api')(make('/sales/team-api/' + name, user, body, requestHeaders));
  const settings = createWorkbenchConfig(folder, { env: runtimeEnv });
  return { folder, start, hv, team, login, settings, core, advance: ms => { at += ms; }, now: () => at };
}

async function jsonOf(response, expectedStatus = 200) {
  const result = await response;
  assert.equal(result.status, expectedStatus, await result.clone().text());
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.match(result.headers.get('content-type'), /^application\/json/);
  return result.json();
}

test('the portrait acceptance marker leaves Feishu reads and model access open and pauses automatic jobs', async t => {
  const app = fixture(t);
  writeFileSync(join(app.folder, 'portrait-acceptance.local'), '');
  const guarded = app.start();
  guarded.start();
  assert.equal(guarded.health().feishu.readOnly, true);
  assert.equal(guarded.health().storage.status, 'ready');
  assert.deepEqual(guarded.health().scheduler.timers, []);
  assert.equal(guarded.health().wecomSync.status, 'disabled');
  const sandbox = createSandbox({ readConfig: () => ({}), storage: workbenchFor(app.folder), feishuReadOnly: true });
  const fetch = sandbox.guard(url => url);
  const records = 'https://open.feishu.cn/open-apis/bitable/v1/apps/appFixture/tables/tableFixture/records';
  assert.equal(fetch(records + '/search', { method: 'POST' }), records + '/search');
  assert.equal(fetch('https://api.deepseek.com/chat/completions', { method: 'POST' }), 'https://api.deepseek.com/chat/completions');
  assert.throws(() => fetch(records, { method: 'POST' }), { code: 'FEISHU_READ_ONLY', definitelyNotSent: true });
  assert.throws(() => sandbox.cli(['im', '+messages-send']), { code: 'FEISHU_READ_ONLY', definitelyNotSent: true });
  assert.doesNotThrow(() => sandbox.cli(['base', '+record-list']));
});

test('temporary sales view scopes an admin session to their own customers and preserves the admin account', async t => {
  const app = fixture(t, { portraitAcceptance: true });
  const admin = app.login('admin-view-fixture', { admin: true });
  const colleague = app.login('colleague-view-fixture');
  const otherSession = app.login('admin-view-fixture', { linked: false });
  const storage = workbenchFor(app.folder);
  const customer = (suffix, owner) => ({
    id: weComCustomerId(corpId, suffix), name: suffix, owner: { id: owner.id, name: owner.wecomId }, events: [],
  });
  const mine = customer('own-customer', admin);
  const other = customer('other-customer', colleague);
  storage.insertCustomer(mine);
  storage.insertCustomer(other);
  const changeMode = (who, mode, site = origin) => app.team('view-mode', who, { mode }, { origin: site });
  const hasAllCustomers = data => assert.deepEqual(new Set(data.leads.map(item => item.id)), new Set([mine.id, other.id]));

  assert.equal((await jsonOf(app.team('customers', admin))).viewMode, 'admin');
  hasAllCustomers(await jsonOf(app.team('customers', admin)));
  await jsonOf(changeMode(null, 'sales'), 401);
  await jsonOf(changeMode(colleague, 'sales'), 403);
  await jsonOf(changeMode(admin, 'sales', 'https://another.test'), 403);
  await jsonOf(app.team('view-mode', admin, { mode: 'sales' }), 403);
  await jsonOf(app.team('view-mode', admin, { mode: 'sales', personId: colleague.id }, { origin }), 400);
  assert.deepEqual(await jsonOf(changeMode(admin, 'sales')), { viewMode: 'sales' });
  assert.equal(storage.read(db => db.prepare('SELECT role FROM people WHERE id = ?').get(admin.id).role), 'admin');
  hasAllCustomers(await jsonOf(app.team('customers', otherSession)));
  const self = await jsonOf(app.team('customers', admin));
  assert.equal(self.person.id, admin.id);
  assert.equal(self.role, 'sales');
  assert.equal(self.viewMode, 'sales');
  assert.equal(self.peopleAdmin, undefined);
  assert.equal(self.person.capabilities.viewTeam, false);
  assert.deepEqual(self.leads.map(item => [item.id, item.capabilities.edit]), [[mine.id, true]]);
  await jsonOf(app.team('people', admin), 403);
  await jsonOf(app.team('setup', admin), 403);
  await jsonOf(app.team('notify-settings', admin), 403);
  const view = id => app.team('daily?view=customer-dossier&id=' + id, admin);
  await jsonOf(view(other.id), 403);
  await jsonOf(app.team('chat?lead=' + other.id, admin), 403);
  const chats = await jsonOf(app.team('chat?lead=' + mine.id, admin));
  assert.deepEqual(chats.customers.map(item => item.id), [mine.id]);
  const dossier = await jsonOf(view(mine.id));
  assert.equal(dossier.history.previewOnly, true);
  const edit = (version, value, id = mine.id) => app.team('daily', admin,
    { action: 'dossier-edit', id, version, changes: { budget: { value } } });
  await jsonOf(edit(dossier.version, '2万', other.id), 403);
  const saved = await jsonOf(edit(dossier.version, '2万'));
  assert.equal(saved.fields.budget.value, '2万');
  assert.equal((await jsonOf(edit(saved.version, ''))).fields.budget.state, 'cleared');
  await jsonOf(app.team('daily', admin, { action: 'dossier-organize', id: mine.id }), 409);
  assert.deepEqual(await jsonOf(changeMode(admin, 'admin')), { viewMode: 'admin' });
  hasAllCustomers(await jsonOf(app.team('customers', admin)));
  await jsonOf(app.team('people', admin));
});

function shape(step, id) {
  keys(step, 'id title status summary fields copy checks actions version' + (id === 'staff' ? ' qr' : '') +
    (id === 'notify' && step.notificationCheck ? ' notificationCheck' : ''));
  assert.match(step.version, /^[a-f0-9]{64}$/);
  assert.equal(step.id, id);
  assert.ok(['ok', 'warn', 'error', 'todo'].includes(step.status));
  for (const field of step.fields) {
    keys(field, 'key label type value options help required');
    assert.ok(['text', 'secret', 'select', 'time', 'number', 'toggle'].includes(field.type));
    if (field.type === 'secret') {
      keys(field.value, 'set');
      assert.equal(typeof field.value.set, 'boolean');
    }
    for (const option of field.options) keys(option, 'value label');
  }
  for (const part of step.copy) keys(part, 'label value');
  for (const check of step.checks) keys(check, 'id label status message' + (check.fix ? ' fix' : ''));
  for (const action of step.actions) keys(action, 'id label' + (action.id === 'test-notify' ? ' disabled' : ''));
  if (id === 'staff') {
    assert.equal(step.qr, '');
    assert.deepEqual(step.copy, []);
  }
  return step;
}

test('R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces', async t => {
  const app = fixture(t, { sandbox: { enabled: true } });
  const admin = app.login('admin', { admin: true });
  const sales = app.login('linked');
  const unbound = app.login('later', { linked: false });
  assert.deepEqual(await jsonOf(app.hv('session-info')), { sandbox: true, role: 'manager', setupComplete: false });
  for (const [actor, role] of [[admin, 'admin'], [sales, 'sales']]) {
    const { sandbox, setupComplete, role: actual } = await jsonOf(app.team('customers', actor));
    assert.deepEqual({ sandbox, role: actual, setupComplete }, { sandbox: true, role, setupComplete: false });
  }
  assert.equal((await jsonOf(app.team('customers', unbound), 409)).code, 'WECOM_BINDING_REQUIRED');
  for (const endpoint of ['setup', 'sandbox-log', 'ai-shadow']) {
    assert.deepEqual(await jsonOf(app.team(endpoint, sales), 403), { error: '请使用管理员账号操作', code: 'ADMIN_ONLY' });
    const response = await app.team(endpoint);
    assert.equal((await jsonOf(response, 401)).code, 'LOGIN_REQUIRED');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors/);
  }
  const storage = workbenchFor(app.folder);
  storage.transaction(() => storage.read(db => db.prepare("UPDATE people SET role = 'admin' WHERE id = ?").run(unbound.id)));
  for (const endpoint of ['setup', 'sandbox-log', 'ai-shadow']) {
    const response = await app.team(endpoint, unbound);
    await jsonOf(response, 200);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors/);
  }
  assert.equal((await jsonOf(app.team('session-info', unbound))).role, 'admin');
  assert.equal((await jsonOf(app.team('onboarding', unbound))).steps[1].status, 'todo');
  const getSetup = await jsonOf(app.team('setup', admin));
  keys(getSetup, 'overall sandbox steps');
  assert.deepEqual(getSetup, await jsonOf(app.hv('setup')));
  ['feishu', 'wecom', 'tables', 'notify', 'model', 'staff'].forEach((id, index) => shape(getSetup.steps[index], id));
  assert.equal(getSetup.sandbox, true);
  const ai = await jsonOf(app.hv('ai-shadow'));
  keys(ai, 'mode since autoEnableThreshold autoEnable stats daily');
  assert.equal(ai.since, new Date(fixedNow).toISOString());
  assert.equal(ai.autoEnableThreshold, 0.9);
  assert.equal(ai.autoEnable, false);
  assert.equal(ai.mode, 'shadow');
  assert.deepEqual(ai.daily, { limit: 500, used: 0, paused: false, pausedUntil: null });
  keys(ai.stats, 'communication appointment diagnosis grade');
  for (const value of Object.values(ai.stats)) assert.deepEqual(value, { judged: 0, reviewed: 0, agreed: 0, rate: null });
  assert.deepEqual(await jsonOf(app.team('ai-shadow', admin)), ai);
  const changed = await jsonOf(app.team('ai-shadow', admin, { action: 'set-auto-enable', enabled: true, threshold: 0.95 }));
  assert.deepEqual(changed, { ...ai, autoEnable: true, autoEnableThreshold: 0.95 });
  assert.equal((await jsonOf(app.hv('ai-shadow', { action: 'set-mode', mode: 'auto' }))).mode, 'auto');
  assert.equal((await jsonOf(app.hv('ai-shadow', { action: 'set-auto-enable', enabled: true, threshold: 2 }), 400)).code,
    'INVALID_AI_SETTINGS');
  assert.deepEqual(await jsonOf(app.team('sandbox-log', admin)), { enabled: true, allowReads: false, allowModel: true, entries: [], next: null });
  const onboarding = await jsonOf(app.team('onboarding', unbound));
  keys(onboarding, 'steps canEnterWorkbench');
  assert.equal(onboarding.canEnterWorkbench, false);
  assert.deepEqual(onboarding.steps.map(({ id, status }) => [id, status]),
    [['feishu', 'done'], ['wecom', 'todo'], ['installer', 'error'], ['collector', 'todo'], ['ready', 'todo']]);
  assert.equal(onboarding.steps[2].action, null);
  assert.match(onboarding.steps[2].message, /尚未发布/);
  assert.equal((await jsonOf(app.hv('onboarding'))).steps[1].status, 'verified');
  const devices = workbenchFor(app.folder).doc('collector-devices');
  const id = '11111111-2222-4333-8444-555555555555';
  devices.set(id, { tenant: tenantKey, personId: sales.id, userId: sales.wecomId, corpId,
    state: 'ok', lastSuccessAt: app.now(), lastReportAt: app.now(), signingKey: 'fixture' });
  const active = await jsonOf(app.team('onboarding?device=' + id, sales));
  assert.deepEqual(active.steps.map(row => row.status), ['done', 'verified', 'done', 'done', 'done']);
  assert.match(active.steps[3].message, /本次无新增消息/);
  app.advance(600001);
  assert.equal((await jsonOf(app.team('onboarding?device=' + id, sales))).steps.at(-1).status, 'done');
  assert.equal((await jsonOf(app.team('onboarding', sales))).steps.at(-1).status, 'todo');
});

test('imports the old config once, encrypts credentials and never echoes secrets', async t => {
  const app = fixture(t, { env: { SALES_PROFILE_MODEL: 'deployment-selected' } });
  assert.equal(app.settings.get('worker').secret, secret);
  const old = await jsonOf(app.hv('setup'));
  assert.deepEqual(old.steps[1].fields.find(field => field.key === 'secret').value, { set: true });
  const fresh = 'replacement-secret-known-only-to-fixture';
  const after = shape(await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', version: old.steps[0].version,
    values: { appId, appSecret: fresh } })), 'feishu');
  assert.deepEqual(after.fields.find(field => field.key === 'appSecret').value, { set: true });
  assert.ok(!JSON.stringify(after).includes(fresh));
  const preserved = await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', version: after.version, values: { appSecret: '' } }));
  assert.deepEqual(preserved.fields.find(field => field.key === 'appSecret').value, { set: true });
  assert.equal(app.settings.get('feishu').appSecret, fresh);
  const configRows = workbenchFor(app.folder).read(db => db.prepare('SELECT * FROM workbench_config').all());
  assert.ok(configRows.length >= 8);
  assert.ok(!JSON.stringify(configRows).includes(secret) && !JSON.stringify(configRows).includes(fresh));
  for (const file of ['workbench.sqlite', 'workbench.sqlite-wal']) {
    try { assert.ok(!readFileSync(join(app.folder, file)).includes(Buffer.from(fresh))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  writeFileSync(join(app.folder, 'wecom-sync.config.json'), 'malformed legacy config ignored after import');
  const restarted = app.start();
  const setup = await jsonOf(app.hv('setup', undefined, restarted));
  assert.equal(setup.steps[4].fields.find(field => field.key === 'model').value, 'deployment-selected');
  assert.deepEqual(setup.steps[0].fields.find(field => field.key === 'appSecret').value, { set: true });
  assert.equal(app.settings.get('worker').secret, secret);
});

test('persisted master key encrypts configuration and can be reopened under the service account', t => {
  const folder = mkdtempSync(join(tmpdir(), 'r4-local-key-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const keyStore = createWorkbenchConfig(folder, { env: {}, legacy: () => ({ model: { apiKey: secret } }) });
  assert.ok(!readFileSync(join(folder, masterKeyFile)).includes(Buffer.from(secret)));
  assert.equal(keyStore.get('model').apiKey, secret);
  assert.equal(createWorkbenchConfig(folder, { env: {}, readOnly: true }).get('model').apiKey, secret);
});

test('explicit table checks use the mapped customer ID, edit permission and independent daily target; changing targets invalidates results', async t => {
  const targets = { tenantKey, aiTable: { enabled: true, at: '19:15', base: 'customerBase', table: 'customers',
    fieldMap: { 客户编号: '工作台编号' } }, daily: { base: 'dailyBase', table: 'daily' } };
  let writable = false, idColumn = '';
  const app = fixture(t, { env: { DSH_SALES_FEISHU_APP_ID: appId, DSH_SALES_FEISHU_APP_SECRET: secret }, network: async resource => {
    const url = new URL(resource);
    if (url.pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'token', expire: 7200 });
    if (url.pathname.endsWith('/customerBase/tables/customers/fields')) return ok({ items: [{ field_name: idColumn, type: 1 }] });
    if (url.pathname.endsWith('/dailyBase/tables/daily/fields')) {
      const types = { text: 1, number: 2, datetime: 5 };
      return ok({ items: Object.entries({ ...dailyUploadFields, ...dailyFirstResponseFields })
        .map(([field_name, type]) => ({ field_name, type: types[type] })) });
    }
    assert.ok(url.pathname.endsWith('/permissions/customerBase/members/auth'), url.href);
    assert.equal(url.searchParams.get('action'), 'edit');
    return ok({ auth_result: writable });
  } });
  app.settings.setMany({ feishuTargets: targets });
  const admin = app.login('admin', { admin: true });
  const check = () => jsonOf(app.team('setup', admin, { step: 'tables', action: 'check' }));
  const missing = await check();
  assert.deepEqual(missing.checks.map(row => [row.id, row.status]), [['customers', 'warn'], ['daily', 'ok'], ['writable', 'warn']]);
  assert.match(missing.checks[0].message, /工作台编号/);
  writable = true;
  idColumn = '工作台编号';
  const ready = await check();
  assert.equal(ready.status, 'ok');
  app.settings.setMany({ feishuTargets: { ...targets, daily: { base: 'dailyBase', table: 'other' } } });
  const changed = (await jsonOf(app.team('setup', admin))).steps.find(step => step.id === 'tables');
  assert.equal(changed.status, 'todo');
  assert.notEqual(changed.version, ready.version);
});

test('checks success and failure for all wizard steps, provisions tables and corrects missing fields', async t => {
  let failToken = false;
  let failModel = false;
  let badIP = false;
  let failSend = false;
  let restrictedSpeech = false;
  const tables = new Map();
  const groups = [];
  const writes = [];
  const app = fixture(t, { network: async (resource, init) => {
    const url = new URL(resource);
    const path = url.pathname;
    const method = init.method || 'GET';
    const payload = init.body ? JSON.parse(init.body) : null;
    if (path.endsWith('/tenant_access_token/internal')) return Response.json(failToken ? { code: 403 } :
      { code: 0, tenant_access_token: 'fake', expire: 7200 });
    if (path.endsWith('/tenant/query')) return ok({ tenant: { tenant_key: tenantKey } });
    if (path.endsWith('/gettoken')) return Response.json(badIP ?
      { errcode: 60020, errmsg: 'invalid ip, from ip: 203.0.113.12' } : { errcode: 0, access_token: 'fake', expires_in: 7200 });
    if (path.endsWith('/get_follow_user_list')) return Response.json({ errcode: 0, follow_user: ['linked'] });
    if (url.hostname === 'api.ipify.org') return new Response('203.0.113.11');
    if (url.hostname === 'api.deepseek.com') return failModel ? Response.json({ error: true }, { status: 401 })
      : Response.json({ choices: [{ message: { content: 'OK' } }] });
    if (path.endsWith('/bitable/v1/apps') && method === 'POST') return ok({ app: { app_token: 'baseFixture' } });
    if (path.endsWith('/tables')) {
      if (method === 'GET') return ok({ items: [...tables].map(([table_id, table]) => ({ table_id, name: table.name })) });
      const id = 'tbl' + tables.size;
      tables.set(id, { ...payload.table, fields: new Map(payload.table.fields.map(field => [field.field_name, field])) });
      writes.push('table');
      return ok({ table_id: id });
    }
    if (path.endsWith('/fields')) {
      const table = tables.get(path.split('/').at(-2));
      if (method === 'GET') return ok({ items: [...table.fields.values()].map(field => ({ ...field, field_id: 'fld' + field.field_name.length })) });
      table.fields.set(payload.field_name, payload);
      writes.push(payload.field_name);
      return ok({ field: payload });
    }
    if (path.endsWith('/im/v1/chats')) {
      if (method === 'GET') return ok({ items: groups });
      groups.push({ chat_id: 'oc_fixture', name: payload.name });
      writes.push('group');
      return ok(groups.at(-1));
    }
    if (path.endsWith('/chats/oc_fixture')) {
      assert.equal(method, 'GET');
      return ok({ name: '销售首响播报', moderation_permission: restrictedSpeech ? 'only_owner' : 'all_members' });
    }
    if (path.endsWith('/chats/oc_fixture/members')) {
      assert.equal(method, 'GET');
      return ok({ items: [{ member_id: 'ou_admin', name: 'admin' }] });
    }
    if (path.endsWith('/im/v1/messages')) {
      assert.equal(method, 'POST');
      assert.equal(payload.msg_type, 'interactive');
      assert.match(payload.content, /【演练】/);
      writes.push('message');
      return ok({ message_id: 'om_test' });
    }
    if (path.endsWith('/im/v1/messages/om_test')) {
      assert.equal(method, 'PATCH');
      assert.equal(JSON.parse(payload.content).header.template, 'green');
      writes.push('patch');
      return failSend ? Response.json({ code: 403 }) : ok({});
    }
    assert.fail('Unexpected fixture path ' + path);
  } });
  const admin = app.login('admin', { admin: true });
  const versionOf = async step => (await jsonOf(app.team('setup', admin))).steps.find(row => row.id === step).version;
  const post = async (action, step, values) => jsonOf(app.team('setup', admin, { action, step, values,
    ...((action === 'create-group' || action === 'save') && { version: await versionOf(step || 'notify') }) }));
  const checked = id => post('check', id).then(step => shape(step, id));
  await post('save', 'feishu', { appId, appSecret: secret });
  assert.deepEqual((await checked('feishu')).checks.map(check => check.status), ['ok', 'ok', 'ok']);
  failToken = true;
  assert.equal((await checked('feishu')).checks[0].status, 'error');
  failToken = false;
  const contact = await checked('wecom');
  assert.deepEqual(contact.checks.map(check => check.status), ['ok', 'ok', 'warn']);
  assert.match(contact.checks[2].message, /员工乙/);
  assert.match(contact.checks[2].fix, /权限配置/);
  assert.equal(contact.copy[0].value, '203.0.113.11');
  badIP = true;
  const ip = await checked('wecom');
  assert.equal(ip.checks[1].status, 'error');
  assert.equal(ip.copy[0].value, '203.0.113.12');
  assert.equal((await checked('tables')).status, 'warn');
  const first = shape(await post('provision-tables'), 'tables');
  assert.equal(first.status, 'ok');
  assert.equal(tables.size, 2);
  assert.equal(writes.length, 2);
  assert.equal((await jsonOf(app.team('customers', admin))).customerMaster.configured, true);
  tables.get('tbl0').fields.delete('首联时间');
  tables.get('tbl1').fields.get('跟进客户').type = 1;
  assert.match((await post('provision-tables')).checks[1].message, /字段类型需调整：跟进客户/);
  assert.ok(writes.includes('首联时间'));
  assert.equal(tables.get('tbl1').fields.get('跟进客户').type, 1);
  assert.deepEqual(await post('list-groups'), { groups: [] });
  assert.equal((await checked('notify')).checks[0].status, 'error');
  assert.equal((await post('create-group')).id, 'notify');
  assert.deepEqual(await post('list-groups'), { groups: [{ chatId: 'oc_fixture', name: '销售首响播报' }] });
  const beforeSelect = await versionOf('notify');
  const selected = await jsonOf(app.hv('setup', { action: 'select-group', chatId: 'oc_fixture_two', version: beforeSelect }));
  shape(selected, 'notify');
  assert.equal(selected.fields.find(field => field.key === 'chatId').value, 'oc_fixture_two');
  assert.equal((await jsonOf(app.hv('setup', { action: 'save', step: 'notify', version: beforeSelect, values: { chatId: '' } }), 409)).code,
    'CONFIG_CHANGED');
  const restored = await jsonOf(app.hv('setup', { action: 'select-group', chatId: 'oc_fixture', version: selected.version }));
  const collectorSettings = { collectorMode: 'daily_once', dailyCollectAt: '23:30', catchupMissedDay: false,
    firstResponseAlerts: true, followupResponseAlerts: false };
  const saved = await jsonOf(app.team('setup', admin, { action: 'save', step: 'notify', version: restored.version,
    values: { enabled: true, start: '08:00', end: '18:00', minutes1: 3, minutes2: 9, minutes3: 20,
      followupMinutes1: 35, followupMinutes2: 70, dailyChatId: 'oc_fixture', ...collectorSettings } }));
  assert.equal(saved.fields.find(field => field.key === 'chatId').value, 'oc_fixture');
  for (const [key, value] of Object.entries(collectorSettings)) {
    assert.equal(saved.fields.find(field => field.key === key).value, value);
  }
  const loaded = (await jsonOf(app.team('setup', admin))).steps.find(step => step.id === 'notify');
  assert.deepEqual(loaded.fields, saved.fields);
  assert.deepEqual(app.settings.get('worker').collector, { mode: 'daily_once', dailyAt: '23:30', catchupMissedDay: false });
  assert.equal(app.settings.get('worker').notify.enabledAt, new Date(app.now()).toISOString());
  assert.equal(app.settings.get('worker').notify.deliveryEnabledAt, new Date(app.now()).toISOString());
  assert.deepEqual(app.settings.get('worker').notify.escalationMinutes, [3, 9, 20]);
  assert.deepEqual(app.settings.get('worker').notify.followupStages, [35, 70]);
  const inspected = await checked('notify');
  assert.equal(inspected.notificationCheck.ok, true);
  assert.equal(inspected.notificationCheck.groups.length, 1);
  assert.match(inspected.checks[2].message, /已识别 \d+\/\d+ 位活跃成员可 @/);
  assert.deepEqual(writes.filter(row => row === 'message' || row === 'patch'), []);
  const drill = await post('test-notify');
  assert.equal(drill.ok, true);
  assert.equal(drill.mentioned, true);
  assert.deepEqual(writes.filter(row => row === 'message' || row === 'patch'), ['message', 'patch']);
  failSend = true;
  assert.equal((await post('test-notify')).patched, false);
  restrictedSpeech = true;
  assert.equal((await checked('notify')).checks[1].status, 'error');
  await post('save', 'model', { apiKey: secret, model: 'r4-fixture' });
  assert.equal((await checked('model')).status, 'ok');
  failModel = true;
  assert.equal((await checked('model')).status, 'error');
  const staff = await checked('staff');
  assert.equal(staff.status, 'error');
  assert.deepEqual(staff.checks.map(({ id, status }) => [id, status]), [['installer', 'error'], ['package', 'error']]);
  await post('save', 'feishu', { appId: '' });
  assert.equal((await checked('staff')).status, 'error');
  assert.equal((await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', version: await versionOf('feishu'),
    values: { unknown: true } }), 400)).code, 'INVALID_VALUES');
});

test('wizard timeout returns the affected step and aborts its upstream request', async t => {
  let aborted = false;
  const app = fixture(t, { timeout: 30, network: (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
  }) });
  const { steps } = await jsonOf(app.hv('setup'));
  await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', version: steps[0].version, values: { appId, appSecret: secret } }));
  const result = shape(await jsonOf(app.hv('setup', { action: 'check', step: 'feishu' })), 'feishu');
  assert.ok(result.checks.every(item => item.status === 'error' && item.message === '检测超时，请重试'));
  assert.ok(aborted);
});


test('moved settings require a settings administrator and persist separate notification groups and WeCom polling settings', async t => {
  const app = fixture(t);
  const rep = app.login('rep');
  const bootstrapRequest = () => app.core.routes.get('/api/sales/sales-accounts')(
    new Request(origin + '/api/sales/sales-accounts?view=bootstrap'));
  const bootstrap = await jsonOf(bootstrapRequest());
  assert.equal(bootstrap.people.length, 1);
  assert.equal(bootstrap.people[0].customerCount, undefined);
  const admin = app.login('admin', { admin: true });
  await jsonOf(bootstrapRequest(), 403);
  for (const endpoint of ['connection-status', 'team-login']) {
    await jsonOf(app.team(endpoint, null), 401);
    await jsonOf(app.team(endpoint, rep), 403);
    await jsonOf(app.team(endpoint, rep, { action: 'connect' }), 403);
    await jsonOf(app.team(endpoint, admin, { action: 'unexpected' }), 400);
  }
  const login = await jsonOf(app.team('team-login', admin));
  assert.equal(login.loginUrl, origin + '/sales/team');
  assert.equal(login.teamFeishuReady, true);
  assert.equal((await jsonOf(app.team('connection-status', admin, { action: 'connect' }))).running, false);
  const view = await jsonOf(app.team('setup', admin));
  const save = (step, values) => app.team('setup', admin, { action: 'save', step: step.id, version: step.version, values });
  const notify = view.steps.find(step => step.id === 'notify');
  const changed = await jsonOf(save(notify, { bChatId: 'oc_business', cChatId: 'oc_consumer' }));
  const updated = await jsonOf(save(changed, { bChatId: '' }));
  assert.equal(updated.fields.find(field => field.key === 'cChatId').value, 'oc_consumer');
  assert.equal(updated.fields.find(field => field.key === 'bChatId').value, '');
  const wecom = (await jsonOf(app.team('setup', admin))).steps.find(step => step.id === 'wecom');
  await jsonOf(save(wecom, { intervalSec: 10 }), 400);
  const configured = await jsonOf(save(wecom, { intervalSec: 90, egressIp: '192.0.2.10' }));
  assert.equal(configured.fields.find(field => field.key === 'intervalSec').value, 90);
  assert.equal(configured.fields.find(field => field.key === 'egressIp').value, '192.0.2.10');
});
