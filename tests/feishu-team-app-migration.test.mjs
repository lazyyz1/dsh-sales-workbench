import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { createFeishuTransport } from '../sales-inbox/feishu-api.mjs';
import { createFollowupTestPublication } from '../sales-inbox/followup-test-publication.mjs';
import { ensurePeopleSchema, attachFeishu, createPeople, insertPerson } from '../sales-inbox/people.mjs';
import { createHarnessSalesFeishuLogin } from '../sales-inbox/sales-feishu-login.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { connect } from '../sales-inbox/store/schema.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { applyFeishuIdentityMigration, planFeishuIdentityMigration } from '../scripts/migrate-feishu-app-identities.mjs';
import { customer, fixture, saveFixture } from './fixtures/followup-data.mjs';

const tenantKey = 'tenant_company';
const oldApp = 'cli_oldcompany';
const appId = 'cli_newcompany';
const appSecret = 'fixture-secret-only';
const token = 'fixture-tenant-token';
const credentials = { DSH_SALES_FEISHU_APP_ID: appId, DSH_SALES_FEISHU_APP_SECRET: appSecret };
const authPath = '/open-apis/auth/v3/tenant_access_token/internal';
const tokenResponse = () => Response.json({ code: 0, tenant_access_token: token, expire: 7200 });
const response = data => Response.json({ code: 0, data });
const message = { chatId: 'oc_fixture', text: '<at user_id="all"></at> 新客待跟进', idempotencyKey: 'group_notice-123' };

test('group notices use the team bot, preserve @all and send deterministic idempotency UUIDs', async () => {
  const requests = [];
  let receipt = { message_id: 'om_fixture', chat_id: message.chatId };
  const { sendFeishuGroupText } = createFeishuServices({ env: credentials,
    execute: () => assert.fail('app mode reached the CLI'),
    async fetchImpl(url, request) {
      const { pathname, search } = new URL(url);
      assert.equal(request.method, 'POST');
      if (pathname === authPath) {
        assert.deepEqual(JSON.parse(request.body), { app_id: appId, app_secret: appSecret });
        return tokenResponse();
      }
      assert.equal(pathname + search, '/open-apis/im/v1/messages?receive_id_type=chat_id');
      assert.equal(request.headers.authorization, 'Bearer ' + token);
      requests.push(JSON.parse(request.body));
      return response(receipt);
    },
  });
  const unsafe = '群提醒/' + 'x'.repeat(60);
  assert.equal(await sendFeishuGroupText(message), 'om_fixture');
  await sendFeishuGroupText({ ...message, idempotencyKey: unsafe });
  await sendFeishuGroupText({ ...message, idempotencyKey: unsafe });
  receipt = { message_id: 'om_withoutchat' };
  assert.equal(await sendFeishuGroupText({ ...message, idempotencyKey: undefined }), 'om_withoutchat');
  assert.deepEqual(requests[0], { receive_id: message.chatId, msg_type: 'text',
    content: JSON.stringify({ text: message.text }), uuid: message.idempotencyKey });
  assert.equal(requests[1].uuid, createHash('sha256').update(unsafe).digest('hex').slice(0, 48));
  assert.equal(requests[2].uuid, requests[1].uuid);
  assert.equal(Object.hasOwn(requests[3], 'uuid'), false);
  receipt = { message_id: 'om_wrongchat', chat_id: 'oc_other' };
  await assert.rejects(sendFeishuGroupText(message), { status: 502 });
  receipt = { message_id: 'invalid' };
  await assert.rejects(sendFeishuGroupText(message), { status: 502 });
});

test('group notices preserve CLI arguments in forced CLI mode and without app credentials', async () => {
  const cli = fileURLToPath(import.meta.url);
  for (const env of [{ ...credentials, DSH_SALES_FEISHU_MODE: 'cli' }, {}]) {
    let invoked = false;
    const { sendFeishuGroupText } = createFeishuServices({
      env: { ...env, DSH_SALES_LARK_CLI_JS: cli }, fetchImpl: () => assert.fail('CLI mode reached the API'),
      async execute(command, args) {
        invoked = true;
        assert.equal(command, process.execPath);
        assert.deepEqual(args, [cli, 'im', '+messages-send', '--chat-id', message.chatId, '--as', 'bot',
          '--text', message.text, '--idempotency-key', message.idempotencyKey, '--format', 'json']);
        return { stdout: JSON.stringify({ ok: true, data: { item: { message_id: 'om_cli', chat_id: message.chatId } } }) };
      },
    });
    assert.equal(await sendFeishuGroupText(message), 'om_cli');
    assert.equal(invoked, true);
  }
});

const date = '2026-11-26T00:00:00.000Z';
const oldIdentity = id => ({ appId: oldApp, tenantKey, openId: 'ou_old_' + id });
const newIdentity = (id, extra = {}) => ({ appId, tenantKey, openId: 'ou_new_' + id, ...extra });

function databaseFixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'sales-feishu-app-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const storage = initializeWorkbench(dataDir);
  const env = { DSH_SALES_CONFIG_KEY: 'b'.repeat(64) };
  const settings = createWorkbenchConfig(dataDir, { env, storage });
  settings.setMany({ company: { tenantKey }, feishu: { appId, appSecret } });
  settings.clear();
  return { dataDir, env, read: storage.read, write: fn => storage.transaction(() => storage.read(fn)),
    directory: createPeople(storage) };
}

function contactFetch({ users = [], actualTenant = tenantKey, calls = [] } = {}) {
  return async (url, request) => {
    const { pathname, searchParams } = new URL(url);
    calls.push(pathname);
    if (pathname === authPath) {
      assert.deepEqual(JSON.parse(request.body), { app_id: appId, app_secret: appSecret });
      return tokenResponse();
    }
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.authorization, 'Bearer ' + token);
    if (pathname === '/open-apis/tenant/v2/tenant/query') return response({ tenant: { tenant_key: actualTenant } });
    assert.equal(searchParams.get('page_size'), '50');
    const cursor = searchParams.get('page_token');
    if (pathname === '/open-apis/contact/v3/departments/0/children') {
      assert.equal(searchParams.get('fetch_child'), 'true');
      return cursor ? response({ has_more: false, items: [{ department_id: 'custom' }] }) :
        response({ has_more: true, page_token: 'departments/next+', items: [{ open_department_id: 'od-sales' }] });
    }
    assert.equal(pathname, '/open-apis/contact/v3/users/find_by_department');
    assert.equal(searchParams.get('user_id_type'), 'open_id');
    const department = searchParams.get('department_id');
    assert.equal(searchParams.get('department_id_type'), department === 'custom' ? 'department_id' : 'open_department_id');
    if (department === 'custom') return response({ has_more: false, items: [] });
    if (department === 'od-sales') return response({ has_more: false, items: users.slice(0, 1) });
    assert.equal(department, '0');
    if (cursor) {
      assert.equal(cursor, 'members/next+');
      return response({ has_more: false, items: users.slice(1) });
    }
    return response({ has_more: true, page_token: 'members/next+', items: users.slice(0, 1) });
  };
}

const remoteUser = (id, name, fields = {}) => ({ open_id: newIdentity(id).openId, name, ...fields });

test('identity migration plans read-only, backs up the DB, keeps old identities and is idempotent', async t => {
  const db = databaseFixture(t);
  const backups = join(db.dataDir, '.feishu-app-migration-backups');
  const names = { union: '旧姓名', user: '本地用户', name: '  杨杨 ', pending: '待登录', already: '已绑定',
    same1: '同名', same2: ' 同名 ', duplicate: '通讯录重名', explicit: '本地别名', disabled: '离职', absent: '未同步' };
  db.write(sql => {
    for (const [id, name] of Object.entries(names)) {
      insertPerson(sql, { id: 'P-' + id, name, corpId: 'wecomcorp', userId: 'wecom-' + id,
        role: id === 'name' ? 'manager' : 'sales',
        status: id === 'disabled' ? 'disabled' : id === 'pending' ? 'pending-login' : 'active' }, date);
      if (id !== 'pending') attachFeishu(sql, 'P-' + id, oldIdentity(id), date);
    }
    sql.prepare("UPDATE people SET feishu_union_id = 'on_union' WHERE id = 'P-union'").run();
    sql.prepare('INSERT INTO people_feishu_user VALUES (?, ?, ?)').run(tenantKey, 'user_fixture', 'P-user');
    attachFeishu(sql, 'P-already', newIdentity('already'), date);
  });
  const users = [remoteUser('union', '飞书新姓名', { union_id: 'on_union' }),
    remoteUser('user', '飞书用户', { user_id: 'user_fixture' }),
    remoteUser('name', '杨杨', { union_id: 'on_yang', user_id: 'feishu-yang' }),
    remoteUser('pending', '待登录', { union_id: 'on_pending' }),
    remoteUser('already', '改了名字', { union_id: 'on_already' }),
    remoteUser('same', '同名'), remoteUser('duplicate1', '通讯录重名'), remoteUser('duplicate2', '通讯录重名'),
    remoteUser('explicit', '飞书显示名'), remoteUser('disabled', '离职')];
  const options = { dataDir: db.dataDir, env: db.env, mappings: new Map([['P-explicit', '飞书显示名']]),
    fetchImpl: contactFetch({ users }), now: () => Date.parse(date) + 1000 };
  const eventCount = () => db.read(sql => sql.prepare('SELECT count(*) AS count FROM people_events').get().count);
  const appLinks = () => db.read(sql => sql.prepare('SELECT count(*) AS count FROM people_feishu WHERE app_id = ?').get(appId).count);
  const preview = await planFeishuIdentityMigration(options);
  const entries = new Map(preview.entries.map(entry => [entry.personId, entry]));
  assert.equal(preview.tenantKey, tenantKey);
  for (const [id, method] of Object.entries({ union: 'unionId', user: 'userId', name: 'name', explicit: 'explicit' })) {
    assert.equal(entries.get('P-' + id).status, 'linked');
    assert.equal(entries.get('P-' + id).match, method);
  }
  for (const id of ['same1', 'same2', 'duplicate']) assert.equal(entries.get('P-' + id).status, 'ambiguous');
  assert.equal(entries.get('P-absent').status, 'unmatched');
  assert.equal(entries.has('P-disabled'), false);
  assert.equal(entries.get('P-already').status, 'alreadyLinked');
  assert.equal(entries.get('P-already').needsWrite, true);
  assert.equal(existsSync(backups), false);
  assert.equal(appLinks(), 1);
  assert.equal(eventCount(), 0);

  const applied = await applyFeishuIdentityMigration(options);
  assert.equal(applied.applied, 6);
  assert.equal(appLinks(), 6);
  assert.equal(eventCount(), 6);
  assert.match(readdirSync(backups)[0], /^workbench-2026-11-26T.*\.sqlite$/);
  const backup = connect(applied.backupPath, true);
  try {
    assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(backup.prepare('SELECT count(*) AS count FROM people_feishu WHERE app_id = ?').get(appId).count, 1);
    assert.equal(backup.prepare('SELECT count(*) AS count FROM people_events').get().count, 0);
  } finally { backup.close(); }
  assert.equal(db.directory.get('P-name').feishu_open_id, 'ou_old_name');
  assert.equal(db.directory.feishuOpenIdFor('P-name', oldApp, tenantKey), 'ou_old_name');
  assert.equal(db.directory.feishuUnionIdFor('P-already', tenantKey), 'on_already');
  assert.equal(db.directory.resolvePerson({ feishuTenant: tenantKey, feishuUserId: 'feishu-yang' }).id, 'P-name');
  assert.equal(db.directory.get('P-pending').status, 'pending-login');
  const rerun = await applyFeishuIdentityMigration(options);
  assert.equal(rerun.applied, 0);
  assert.equal(rerun.backupPath, null);
  assert.equal(eventCount(), 6);
  assert.equal(readdirSync(backups).length, 1);

  // 测试夹具模拟旧版人员列，启动升级后从账号表读取。
  db.write(ensurePeopleSchema);
  const person = db.directory.login(newIdentity('name', { unionId: 'on_yang', userId: 'feishu-yang', name: '杨杨' }));
  assert.equal(person.id, 'P-name');
  assert.equal(person.wecom_user_id, 'wecom-name');
  assert.equal(person.role, 'manager');
  assert.equal(db.directory.login(newIdentity('wrong', { unionId: 'on_pending', name: '待登录' })), null);
  const pending = db.directory.login(newIdentity('pending', { unionId: 'on_pending', name: '待登录' }));
  assert.equal(pending.id, 'P-pending');
  assert.equal(pending.status, 'active');
  assert.equal(pending.wecom_user_id, 'wecom-pending');
  assert.equal(db.directory.list().length, Object.keys(names).length);
});

test('the tenant guard stops both modes before fetching contacts or writing a backup', async t => {
  const db = databaseFixture(t);
  const calls = [];
  const options = { dataDir: db.dataDir, env: db.env, appId, appSecret,
    fetchImpl: contactFetch({ actualTenant: 'other-tenant', calls }) };
  for (const migrate of [planFeishuIdentityMigration, applyFeishuIdentityMigration]) {
    await assert.rejects(migrate(options), /租户.*不一致/);
  }
  assert.deepEqual(calls, [authPath, '/open-apis/tenant/v2/tenant/query', authPath, '/open-apis/tenant/v2/tenant/query']);
  assert.equal(existsSync(join(db.dataDir, '.feishu-app-migration-backups')), false);
});

test('explicit IDs cannot steal another person’s identity and conflicting claims produce no writes', async t => {
  const db = databaseFixture(t);
  db.write(sql => {
    for (const id of ['first', 'second', 'third', 'fourth', 'disabled']) {
      insertPerson(sql, { id: 'P-' + id, name: id, status: id === 'disabled' ? 'disabled' : 'active' }, date);
      attachFeishu(sql, 'P-' + id, oldIdentity(id), date);
    }
    attachFeishu(sql, 'P-disabled', newIdentity('disabled'), date);
  });
  const options = { dataDir: db.dataDir, env: { ...db.env, ...credentials },
    mappings: new Map([['P-first', 'ou_new_shared'], ['P-second', 'on_shared'],
      ['P-third', 'uid_disabled'], ['P-fourth', 'employee-four']]),
    fetchImpl: contactFetch({ users: [remoteUser('shared', 'shared', { union_id: 'on_shared' }),
      remoteUser('disabled', 'disabled', { user_id: 'uid_disabled' }),
      remoteUser('fourth', 'new name', { user_id: 'employee-four' })] }) };
  const result = await applyFeishuIdentityMigration(options);
  assert.equal(result.applied, 1);
  assert.deepEqual(Object.fromEntries(result.entries.map(({ personId, status, reason }) => [personId, reason || status])), {
    'P-first': 'multiple-claims', 'P-second': 'multiple-claims', 'P-third': 'identity-ownership', 'P-fourth': 'linked',
  });
  assert.equal(db.directory.feishuOpenIdFor('P-disabled', appId, tenantKey), 'ou_new_disabled');
});

test('an audit failure rolls back all identity writes and keeps the pre-migration backup', async t => {
  const db = databaseFixture(t);
  db.write(sql => {
    for (const id of ['first', 'second']) {
      insertPerson(sql, { id: 'P-' + id, name: id }, date);
      attachFeishu(sql, 'P-' + id, oldIdentity(id), date);
    }
    sql.exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON people_events
      WHEN new.person_id = 'P-second' BEGIN SELECT raise(abort, 'test audit failure'); END`);
  });
  await assert.rejects(applyFeishuIdentityMigration({ dataDir: db.dataDir, env: db.env,
    fetchImpl: contactFetch({ users: [remoteUser('first', 'first'), remoteUser('second', 'second')] }) }), /test audit failure/);
  assert.equal(db.directory.feishuOpenIdFor('P-first', appId, tenantKey), undefined);
  assert.equal(db.directory.feishuOpenIdFor('P-second', appId, tenantKey), undefined);
  assert.equal(db.read(sql => sql.prepare('SELECT count(*) AS count FROM people_events').get().count), 0);
  assert.equal(readdirSync(join(db.dataDir, '.feishu-app-migration-backups')).length, 1);
});

test('test publication uses the team app through document and Bitable readback without a CLI', async t => {
  const workbench = fixture(t);
  const saved = await saveFixture(workbench);
  const snapshot = workbench.service.source.versions.get(customer + '|' + saved.saved.savedVersion);
  const original = { base: 'baseFixture', table: 'tblFixture', keyField: '同步键', url: 'https://fixture.feishu.cn/base/baseFixture' };
  const docUrl = 'https://fixture.feishu.cn/docx/docFixture';
  const basePath = '/open-apis/base/v3/bases/baseFixture/blocks';
  const docPath = '/open-apis/docs_ai/v1/documents/docFixture';
  const fields = { 同步键: customer, 跟进档案: null, 工作台跟进摘要: null };
  let xml = '', version = 1, created = false, mode = 'app';
  const app = createFeishuTransport({ env: credentials, cli: () => assert.fail('publication reached CLI'),
    async fetchImpl(url, request) {
      const { pathname } = new URL(url);
      if (pathname === authPath) return tokenResponse();
      assert.equal(request.headers.authorization, 'Bearer ' + token);
      const payload = request.body && JSON.parse(request.body);
      if (pathname.endsWith('/fields')) return response({ has_more: false, items: Object.keys(fields).map(field_name =>
        ({ field_name, type: field_name === '跟进档案' ? 15 : 1 })) });
      if (pathname.endsWith('/records/search')) {
        assert.equal(payload.filter.conditions[0].value[0], customer);
        return response({ has_more: false, items: [{ record_id: 'recFixture', fields }] });
      }
      if (pathname.endsWith('/records/recFixture')) {
        assert.equal(request.method, 'PUT');
        assert.deepEqual(payload.fields.跟进档案, { text: '跟进档案', link: docUrl });
        Object.assign(fields, payload.fields);
        return response({ record: { record_id: 'recFixture', fields } });
      }
      if (pathname === '/open-apis/bitable/v1/apps/baseFixture') return response({ app: { name: '销售客资流转 · 专用测试' } });
      if (pathname === basePath + '/list') return response({ blocks: [] });
      if (pathname === basePath) {
        assert.equal(created, false);
        created = true;
        assert.equal(payload.type, 'docx');
        return response({ id: 'blockFixture', docx_token: 'docFixture' });
      }
      if (pathname === docPath + '/fetch') return response({ document: { document_id: 'docFixture', content: xml, revision_id: version } });
      assert.equal(pathname, docPath);
      assert.equal(request.method, 'PUT');
      assert.equal(payload.revision_id, version++);
      assert.equal(payload.command, 'block_insert_after');
      xml = payload.content + xml;
      return response({ result: 'success' });
    },
  });
  const options = { storage: workbench.storage, folder: workbench.storage.filename.replace(/[/\\]workbench\.sqlite$/, ''),
    env: { DSH_SALES_LARK_CLI_JS: 'missing-lark-cli.js' },
    feishuTransport: { application: () => mode === 'app' ? app.application() : null },
    readConfig: () => ({ enabled: true, base: original.base, table: original.table }),
    readOriginal: () => original, readSnapshot: () => snapshot, checkInput: workbench.service.checkInput,
    harness: { async runPublication(action) { await action(); return { sessionId: 'fixture' }; } },
  };
  const publication = createFollowupTestPublication(options);
  assert.equal(publication.status(customer, snapshot.version).available, true);
  const result = await publication.publish(customer, snapshot.version);
  assert.equal(result.published, true);
  assert.equal(result.receipt.url, docUrl);
  assert.equal(result.receipt.current, true);
  mode = 'cli';
  assert.deepEqual(publication.status(customer, snapshot.version), {});
  await assert.rejects(publication.publish(customer, snapshot.version), /暂不可用/);
  assert.equal(createFollowupTestPublication({ ...options, env: { DSH_SALES_LARK_CLI_JS: fileURLToPath(import.meta.url) } })
    .status(customer, snapshot.version).available, true);
  assert.equal(createFollowupTestPublication({ ...options, execute() {} }).status(customer, snapshot.version).available, true);
});

test('Harness can share the company app with team login and validates credentials before persisting them', async t => {
  const profileHome = mkdtempSync(join(tmpdir(), 'sales-feishu-harness-'));
  t.after(() => rmSync(profileHome, { recursive: true, force: true }));
  mkdirSync(join(profileHome, 'lib'));
  const manifest = join(profileHome, 'package.json');
  writeFileSync(manifest, '{"type":"module"}');
  writeFileSync(join(profileHome, 'lib', 'entry-config.js'), 'export const readEntryFile = () => ' +
    '(' + JSON.stringify({ ok: true, values: { appId, appSecretRef: 'fixture-ref', brand: 'feishu' } }) + ')');
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'dsh-feishu/package.json') return { shortCircuit: true, url: pathToFileURL(manifest).href };
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  assert.equal(createRequire(import.meta.url).resolve('dsh-feishu/package.json'), manifest);
  let configured, verificationCount = 0;
  const login = createHarnessSalesFeishuLogin({
    profileHome, ctx: { get: () => ({ resolve: async () => ({ value: appSecret }) }) },
    getApp: () => configured,
    settings: { setMany: values => { configured = values.loginFeishu; } },
    async fetchImpl(url, request) {
      verificationCount++;
      assert.equal(url, 'https://accounts.feishu.cn/oauth/v1/device_authorization');
      assert.equal(request.body.get('client_id'), appId);
      const expected = 'Basic ' + Buffer.from(appId + ':' + appSecret).toString('base64');
      if (request.headers.authorization !== expected) return Response.json({ error: 'invalid_client' }, { status: 401 });
      return Response.json({ device_code: 'fixture', verification_uri_complete: 'https://accounts.feishu.cn/fixture' });
    },
  });
  await assert.rejects(login.configureTeamApp('personal-id', appSecret), /App ID/);
  await assert.rejects(login.configureTeamApp(appId, 'short'), /App Secret/);
  assert.equal(verificationCount, 0);
  await assert.rejects(login.configureTeamApp(appId, 'invalid-secret'), /未通过验证/);
  assert.equal(configured, undefined);
  await login.configureTeamApp(appId, appSecret);
  assert.deepEqual(configured, { id: appId, secret: appSecret });
  assert.equal(await login.teamAppId(), appId);
  assert.equal(verificationCount, 2);
});
