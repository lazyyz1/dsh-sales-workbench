import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createWorkbenchConfig, masterKeyFile } from '../sales-inbox/workbench-config.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';

const tenantKey = 'fixture_tenant';
const corpId = 'wwFixture';
const origin = 'https://workbench.example.test';
const secret = 'secret-for-r4-fixtures-only';
const appId = 'cli_r4fixture';
const fixedNow = Date.parse('2026-11-24T09:30:00+08:00');
const write = (folder, name, data) => writeFileSync(join(folder, name), JSON.stringify(data));
const keys = (value, expected) => assert.deepEqual(Object.keys(value).sort(), expected.split(' ').sort());
const ok = data => Response.json({ code: 0, data });

function fixture(t, { sandbox, network, timeout, env = {}, gateway = true } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'r4-setup-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const runtimeEnv = { DSH_SALES_CONFIG_KEY: '21'.repeat(32), ...env };
  write(folder, 'sales-feishu-company.json', { tenantKey });
  if (gateway) write(folder, 'sales-team-access.json', { origin, port: 3443 });
  write(folder, 'wecom-sync.config.json', { corpId, secret });
  write(folder, 'wecom-sync.state.json', {
    members: ['linked', 'denied'],
    memberNames: { linked: '员工甲', denied: '员工乙' },
    memberWarnings: { blocked: { userId: 'denied', code: 84061 } },
  });
  let accounts;
  let at = fixedNow;
  const logger = { error: assert.fail, warn() {}, log() {} };
  const start = () => createWorkbenchCore({ dataDir: folder,
    fetch: network || (() => assert.fail('Unexpected fetch')),
    clock: { now: () => at },
    config: { workerHome: folder, prepareHost: false, syncDaemon: false, env: runtimeEnv, sandbox,
      setupTimeoutMs: timeout, createFeishuLogin(args) {
        accounts = args.accounts;
        return { teamAppId: () => appId };
      } }, logger,
  });
  const core = start();
  t.after(() => core.stop());
  const make = (name, user, body) => new Request(origin + name, { headers: {
    'content-type': 'application/json', ...(user && { cookie: user.cookie }),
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
  const team = (name, user, body) => core.routes.get('/sales/team-api')(make('/sales/team-api/' + name, user, body));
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

function shape(step, id) {
  keys(step, 'id title status summary fields copy checks actions' + (id === 'staff' ? ' qr' : ''));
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
  for (const action of step.actions) keys(action, 'id label');
  if (id === 'staff') {
    assert.equal(step.qr, '');
    assert.deepEqual(step.copy, [{ label: '员工安装链接', value: '' }]);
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
    assert.equal((await jsonOf(app.team(endpoint), 401)).code, 'LOGIN_REQUIRED');
  }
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
  keys(onboarding, 'steps');
  assert.deepEqual(onboarding.steps.map(({ id, status }) => [id, status]),
    [['feishu', 'done'], ['wecom', 'todo'], ['installer', 'todo'], ['collector', 'todo'], ['ready', 'todo']]);
  assert.equal(onboarding.steps[3].download, '');
  assert.equal((await jsonOf(app.hv('onboarding'))).steps[1].status, 'verified');
  const devices = workbenchFor(app.folder).doc('collector-devices');
  devices.set('first', { tenant: tenantKey, personId: sales.id, userId: sales.wecomId, corpId,
    state: 'ok', lastSuccessAt: app.now(), lastReportAt: app.now(), signingKey: 'fixture' });
  assert.deepEqual((await jsonOf(app.team('onboarding', sales))).steps.map(row => row.status), ['done', 'verified', 'done', 'done', 'done']);
  app.advance(600001);
  assert.equal((await jsonOf(app.team('onboarding', sales))).steps.at(-1).status, 'todo');
});

test('imports the old config once, encrypts credentials and never echoes secrets', async t => {
  const app = fixture(t, { env: { SALES_PROFILE_MODEL: 'deployment-selected' } });
  assert.equal(app.settings.get('worker').secret, secret);
  const old = await jsonOf(app.hv('setup'));
  assert.deepEqual(old.steps[1].fields.find(field => field.key === 'secret').value, { set: true });
  const fresh = 'replacement-secret-known-only-to-fixture';
  const after = shape(await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', values: { appId, appSecret: fresh } })), 'feishu');
  assert.deepEqual(after.fields.find(field => field.key === 'appSecret').value, { set: true });
  assert.ok(!JSON.stringify(after).includes(fresh));
  const preserved = await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', values: { appSecret: '' } }));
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
  t.after(() => restarted.stop());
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

test('checks success and failure for all wizard steps, provisions tables and corrects missing fields', async t => {
  let failToken = false;
  let failModel = false;
  let badIP = false;
  let failSend = false;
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
    if (path.endsWith('/im/v1/messages')) {
      writes.push('message');
      return failSend ? Response.json({ code: 403 }) : ok({ message_id: 'om_test' });
    }
    assert.fail('Unexpected fixture path ' + path);
  } });
  const admin = app.login('admin', { admin: true });
  const post = async (action, step, values) => jsonOf(app.team('setup', admin, { action, step, values }));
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
  tables.get('tbl1').fields.get('跟进记录').type = 1;
  assert.match((await post('provision-tables')).checks[1].message, /字段类型需调整：跟进记录/);
  assert.ok(writes.includes('首联时间'));
  assert.equal(tables.get('tbl1').fields.get('跟进记录').type, 1);
  assert.deepEqual(await post('list-groups'), { groups: [] });
  assert.equal((await checked('notify')).checks[0].status, 'error');
  assert.equal((await post('create-group')).id, 'notify');
  assert.deepEqual(await post('list-groups'), { groups: [{ chatId: 'oc_fixture', name: '销售首响播报' }] });
  const selected = await jsonOf(app.hv('setup', { action: 'select-group', chatId: 'oc_fixture' }));
  shape(selected, 'notify');
  await post('save', 'notify', { enabled: true, start: '08:00', end: '18:00', minutes1: 3, minutes2: 9, minutes3: 20 });
  assert.equal(app.settings.get('worker').notify.enabledAt, new Date(app.now()).toISOString());
  assert.deepEqual(app.settings.get('worker').notify.escalationMinutes, [3, 9, 20]);
  assert.equal((await checked('notify')).status, 'ok');
  failSend = true;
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
  assert.equal((await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', values: { unknown: true } }), 400)).code, 'INVALID_VALUES');
});

test('wizard timeout returns the affected step and aborts its upstream request', async t => {
  let aborted = false;
  const app = fixture(t, { timeout: 30, network: (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
  }) });
  await jsonOf(app.hv('setup', { action: 'save', step: 'feishu', values: { appId, appSecret: secret } }));
  const result = shape(await jsonOf(app.hv('setup', { action: 'check', step: 'feishu' })), 'feishu');
  assert.ok(result.checks.every(item => item.status === 'error' && item.message === '检测超时，请重试'));
  assert.ok(aborted);
});
