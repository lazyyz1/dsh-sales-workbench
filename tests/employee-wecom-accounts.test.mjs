import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { attachFeishu, createPeople, ensurePeopleSchema, insertPerson } from '../sales-inbox/people.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createCollectorDevices } from '../sales-inbox/collector-devices.mjs';
import { createCollectorRoutes } from '../sales-inbox/core/collector-routes.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { collectorDeviceProtocolVersion } from '../sales-inbox/collector/protocol.mjs';
import { randomBytes } from 'node:crypto';

const at = '2026-12-04T01:00:00Z';
const corp = 'wwTest';
const identity = (id, appId = 'app1') => ({ appId, tenantKey: 'tenant', userId: id, name: id, openId: 'ou_' + appId + id });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'employee-accounts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  const directory = createPeople(storage);
  return { storage, directory, folder };
}

test('启动迁移保留员工键，冻结离职账号和占位引用，多次执行结果一致', t => {
  const { storage, directory } = fixture(t);
  const migrate = () => storage.transaction(() => storage.read(ensurePeopleSchema));
  storage.transaction(() => storage.read(db => {
    for (const [id, status] of [['employee', 'active'], ['former', 'disabled'], ['unclaimed', 'pending-login']]) {
      insertPerson(db, { id: 'P-' + id, name: id, corpId: corp, userId: id, status }, at);
      if (id !== 'unclaimed') attachFeishu(db, 'P-' + id, identity(id), at);
    }
  }));
  storage.insertCustomer({ id: 'before', owner: { id: 'P-unclaimed', name: '原负责人' }, events: [] });
  migrate();
  const snapshot = () => storage.read(db => ['people', 'employee_wecom_accounts', 'unclaimed_wecom_accounts', 'people_events']
    .map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()));
  const migrated = snapshot();
  migrate();
  assert.deepEqual(snapshot(), migrated);
  assert.equal(directory.get('P-unclaimed').status, 'placeholder');
  assert.deepEqual(directory.list().map(row => row.id), ['P-employee', 'P-former']);
  assert.equal(directory.wecomAccounts('P-employee')[0].method, 'migrated');
  assert.equal(directory.get('P-former').status, 'active');
  assert.equal(directory.get('P-former').salesStatus, 'removed');
  assert.equal(directory.wecomAccounts('P-former', { includeUnbound: true })[0].reason, '销售岗位停用');
  assert.equal(directory.bindingOwner(corp, 'former'), undefined);
  assert.equal(directory.resolvePerson({ feishuTenant: 'tenant', feishuUserId: 'employee'}).id, 'P-employee');
  assert.equal(directory.login(identity('employee', 'second')).id, 'P-employee');
  assert.equal(directory.login({ ...identity('different', 'second'), openId: 'ou_secondemployee' }), null);
  assert.equal(directory.unclaimed(corp)[0].customerCount, 1);
  assert.throws(() => directory.bind('P-employee', { corpId: corp, userId: 'unclaimed' }), /管理员认领/);
  directory.ignoreUnclaimed(corp, 'unclaimed', 'P-employee');
  directory.forWeCom(corp, 'unclaimed', '新名');
  assert.deepEqual(directory.unclaimed(corp), []);
  assert.throws(() => directory.bind('P-employee', { corpId: corp, userId: 'unclaimed' }), /已忽略/);
  directory.restoreUnclaimed(corp, 'unclaimed', 'P-employee');
  storage.transaction(() => storage.read(db => db.exec("CREATE TRIGGER interrupt_claim BEFORE UPDATE ON customers BEGIN SELECT RAISE(ABORT, '中断认领'); END")));
  assert.throws(() => directory.assignUnclaimed(corp, 'unclaimed', 'P-employee', 'P-employee'), /中断认领/);
  assert.equal(directory.bindingOwner(corp, 'unclaimed'), undefined);
  assert.equal(storage.getCustomer('before').body.owner.id, 'P-unclaimed');
  storage.transaction(() => storage.read(db => db.exec('DROP TRIGGER interrupt_claim')));
  directory.assignUnclaimed(corp, 'unclaimed', 'P-employee', 'P-employee');
  directory.assignUnclaimed(corp, 'unclaimed', 'P-employee', 'P-employee');
  assert.equal(storage.getCustomer('before').body.owner.id, 'P-employee');
  assert.deepEqual(storage.getCustomer('before').body.events.map(e => [e.fromOwner.id, e.reason]), [['P-unclaimed', '企微号认领']]);
  assert.equal(directory.get('P-unclaimed').status, 'placeholder');
  migrate();
  assert.deepEqual(directory.unclaimed(corp), []);
});

test('两个企微号的客户归到同一个员工，配对码和设备凭据随账号授权', async t => {
  const { storage, directory, folder } = fixture(t);
  const employee = directory.login(identity('employee'));
  const other = directory.login(identity('other'));
  for (const userId of ['a', 'b']) {
    directory.forWeCom(corp, userId, userId);
    assert.equal(directory.bindingOwner(corp, userId), undefined);
    directory.bind(employee.id, { corpId: corp, userId, name: userId });
    const { id, name } = directory.leadOwner(corp, userId, userId);
    storage.insertCustomer({ id: userId, owner: { id, name }, wecom: { corpId: corp, memberId: userId } });
  }
  assert.equal(directory.list().length, 2);
  assert.deepEqual(storage.listCustomers({ ownerId: employee.id }).map(row => row.id), ['a', 'b']);
  assert.throws(() => directory.bind(other.id, { corpId: corp, userId: 'a' }), { status: 409 });
  const devices = createCollectorDevices({ storage, directory, tenant: () => 'tenant', corpId: () => corp, releaseDir: folder });
  const code = devices.issue(directory.get(employee.id));
  const nonce = randomBytes(32).toString('base64url');
  const { id } = devices.begin({ code, nonce, name: '电脑' });
  directory.primaryWecom(employee.id, 'b', corp);
  devices.pairing(id, employee.id, true);
  const key = 'Bearer ' + devices.claim({ id, nonce }).token;
  assert.equal(devices.authenticate(key).row.userId, 'a');
  directory.primaryWecom(employee.id, 'a', corp);
  const routes = createCollectorRoutes({ storage, devices, readSyncConfig: () => ({}) });
  const secondProof = randomBytes(32).toString('base64url');
  const second = devices.begin({ nonce: secondProof, name: '电脑' });
  const pair = userId => routes.browserRoute(new Request('https://office.example/sales/team-api/collector', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: second.id, action: 'pair', userId }),
  }), directory.get(employee.id), 'session');
  await assert.rejects(pair('foreign'), { status: 409 });
  assert.equal((await pair('b')).status, 200);
  const secondKey = 'Bearer ' + devices.claim({ id: second.id, nonce: secondProof }).token;
  assert.equal(devices.authenticate(secondKey).row.userId, 'b');
  assert.equal(devices.authenticate(key).row.userId, 'a');
  assert.throws(() => directory.unbindWecom(other.id, 'a', corp), { status: 404 });
  directory.unbindWecom(employee.id, 'a', corp);
  assert.throws(() => devices.authenticate(key), { status: 401 });
  assert.equal(devices.authenticate(secondKey).row.userId, 'b');
  assert.throws(() => directory.unbindWecom(employee.id, 'b', corp), { status: 409 });
  assert.deepEqual(directory.wecomAccounts(employee.id).map(row => [row.userId, row.primary]), [['b', true]]);
  directory.bind(other.id, { corpId: corp, userId: 'a' });
  assert.equal(directory.bindingOwner(corp, 'a').id, other.id);
  assert.equal(storage.getCustomer('a').owner_id, employee.id);
});

test('首次验证成功的账号成为主号，旧账号核验失败或重新选择只影响原账号和设备', t => {
  const { storage, folder } = fixture(t);
  const accounts = createSalesAccounts({ storage });
  const directory = accounts.directory;
  const company = { tenantKey: 'tenant' };
  const cookie = accounts.loginCompanyFeishu(identity('seller'), company, true).headers.get('set-cookie');
  const session = () => accounts.teamSession(cookie, 'app1', company.tenantKey);
  const id = session().person.id;
  const devices = createCollectorDevices({ storage, directory, tenant: () => company.tenantKey, corpId: () => corp, releaseDir: folder });
  const pair = userId => {
    const code = devices.issue(directory.get(id), undefined, userId);
    const nonce = randomBytes(32).toString('base64url');
    const device = devices.begin({ code, nonce, name: userId });
    devices.pairing(device.id, id, true);
    const bearer = 'Bearer ' + devices.claim({ id: device.id, nonce }).token;
    return () => devices.authenticate(bearer);
  };
  accounts.linkWeCom(session(), { corpId: corp, userId: 'legacy' }, 'pending-verify');
  const legacy = pair('legacy');
  accounts.linkWeCom(session(), { corpId: corp, userId: 'verified' });
  assert.equal(session().account.wecom.userId, 'verified');
  assert.equal(session().account.wecom.bindingStatus, 'verified');
  const verified = pair('verified');
  accounts.linkWeCom(session(), { corpId: corp, userId: 'third' });
  assert.equal(session().account.wecom.userId, 'verified');

  const cutoff = Date.now() - 1000;
  const success = { state: 'ok', uploaded: 1, pendingClaim: 0, evidenceCutoffAt: cutoff, collectorProtocolVersion: collectorDeviceProtocolVersion };
  devices.authorizeSource(verified(), 'a'.repeat(64), undefined, cutoff);
  devices.confirmSource(verified());
  assert.equal(devices.report(verified(), success).status, 200);
  devices.rejectSource(legacy(), 60000, true);
  assert.throws(() => devices.report(legacy(), success), { status: 403 });
  assert.equal(legacy().person.wecom_binding_status, 'mismatch');
  assert.equal(verified().row.verifiedState, true);
  assert.equal(devices.evidence(company.tenantKey, verified().row).get(id).evidenceCutoffAt, cutoff);
  assert.equal(devices.evidence(company.tenantKey, legacy().row).get(id).evidenceCutoffAt, null);
  directory.releaseUnverifiedBinding(legacy().person);
  assert.throws(legacy, { status: 401 });
  assert.equal(verified().row.verifiedState, true);
  assert.equal(session().account.wecom.userId, 'verified');
  assert.deepEqual(directory.wecomAccounts(id).map(account => account.userId).sort(), ['third', 'verified']);

  const third = pair('third');
  const adminCookie = accounts.loginCompanyFeishu(identity('admin'), company, true).headers.get('set-cookie');
  const admin = () => accounts.teamSession(adminCookie, 'app1', company.tenantKey);
  accounts.linkWeCom(admin(), { corpId: corp, userId: 'admin' });
  assert.equal(accounts.setTeamOwner(admin().person.id, 'app1', company.tenantKey), true);
  accounts.manage(admin(), id, 'rebind', { corpId: corp, userId: 'fourth' });
  assert.equal(session(), null);
  assert.throws(verified, { status: 401 });
  assert.equal(third().row.userId, 'third');
  assert.equal(directory.get(id).wecom_user_id, 'fourth');
  accounts.manage(admin(), id, 'unbind');
  assert.equal(directory.get(id).wecom_user_id, 'third');
  assert.equal(third().row.userId, 'third');
});
