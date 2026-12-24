import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ensurePeopleSchema, insertPerson } from '../sales-inbox/people.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const company = { tenantKey: 'tenant-fixture' };
const appId = 'cli_fixture';
const corpId = 'wwFixture';
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-role-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const storage = initializeWorkbench(folder);
  const office = { employeeRoles:{}, workJournalAvailable:true,
    feishuRoles: { [company.tenantKey]: { seller: { boss: 'boss' } } } };
  const accounts = createSalesAccounts({ storage, office });
  function person(userId, roles) {
    const identity = { ...company, appId, userId, name: userId, openId: 'ou_' + userId };
    const employee = accounts.directory.login(identity);
    storage.transaction(() => storage.read(db =>
      db.prepare('INSERT INTO people_access VALUES (?,?,?)').run(employee.id, JSON.stringify(roles), '[]')));
    const signin = () => accounts.loginCompanyFeishu(identity, company).headers.get('set-cookie');
    const session = cookie => accounts.teamSession(cookie, appId, company.tenantKey);
    return { ...employee, signin, session };
  }
  return { storage, accounts, directory: accounts.directory, person, office };
}

test('移出销售只撤销销售授权和采集凭据，转交客户后原公司会话仍可进入独立岗位', t => {
  const { accounts, directory, storage, person, office } = fixture(t);
  const admin = person('负责人', ['admin']);
  const staff = person('seller', ['sales_rep', 'boss']);
  const manager = person('manager', ['sales_manager']);
  storage.doc('office-directory-state').set('leader:' + staff.id, { id: manager.id });
  directory.bind(staff.id, { userId: 'work', corpId });
  storage.insertCustomer({ id: 'customer', owner: { id: staff.id, name: staff.name }, events: [] });
  const devices = storage.doc('collector-devices');
  devices.set('one', { personId: staff.id, userId: 'work', corpId, signingKey: 'test' });
  const cookie = staff.signin();
  const before = staff.session(cookie);
  directory.manage(staff.id, admin.id, 'disable');
  directory.manage(staff.id, admin.id, 'disable');
  assert.equal(directory.get(staff.id).status, 'active');
  assert.equal(directory.get(staff.id).salesStatus, 'removed');
  assert.equal(devices.get('one').signingKey, 'test');
  assert.deepEqual(directory.wecomAccounts(staff.id), []);
  assert.equal(storage.getCustomer('customer').owner_id, manager.id);
  assert.equal(storage.getCustomer('customer').body.events.length, 1);
  assert.equal(storage.getCustomer('customer').body.events[0].reason, '销售岗位移除交接');
  assert.throws(() => accounts.currentSalesSession(before), { status: 403 });
  assert.equal(accounts.currentSession(staff.session(cookie)), staff.id);
  assert.equal(staff.session(cookie).pluginRoles['work-journal'], 'employee');
  assert.equal(staff.session(cookie).pluginRoles.boss, undefined);
  assert.equal(accounts.boardActorFor(before), null);
  // A legacy role cannot establish the independent board grant after removal.
  assert.equal(accounts.boardActorFor(staff.session(staff.signin())), null);
  office.employeeRoles[staff.id] = { boss:'boss' };
  assert.equal(accounts.boardActorFor(staff.session(cookie)), null);
  const board = accounts.boardActorFor(staff.session(staff.signin()));
  assert.equal(board.boardSummaryOnly, true);
  assert.equal(board.permissions.includes('customers:read'), false);
  assert.equal(staff.session(cookie).pluginRoles.sales, undefined);
  assert.deepEqual(storage.doc('office-offboarding').entries(), []);
  directory.manage(staff.id, admin.id, 'enable');
  assert.throws(() => board.assertCurrent(), { status:403 });
  assert.equal(staff.session(cookie).salesRevoked, true);
  assert.equal(accounts.currentSalesSession(staff.session(staff.signin())), staff.id);
});

test('从旧版 disabled 迁移时区分销售停用、企微误判和已核实的飞书离职，多次启动不复活凭据', t => {
  const { directory, storage, person } = fixture(t);
  const former = person('former', ['sales_rep']);
  const left = person('verified', ['sales_rep']);
  const wecomOnly = person('wecom', ['sales_rep']);
  const oldCookie = former.signin();
  const records = storage.doc('collector-devices');
  records.set('old-pc', { personId: former.id, signingKey: '旧设备' });
  const at = new Date().toISOString();
  storage.transaction(() => storage.read(db => {
    db.prepare("UPDATE people SET status='disabled',updated_at=?").run(at);
    for (const [owner, type, source] of [[former, 'disable', 'manual'], [left,'offboarding-revoke','feishu-event'],
      [wecomOnly,'offboarding-revoke','wecom-event']]) {
      db.prepare('INSERT INTO people_events(person_id,type,at,detail) VALUES(?,?,?,?)').run(owner.id,type,at,JSON.stringify({ source }));
    }
    ensurePeopleSchema(db);
    ensurePeopleSchema(db);
  }));
  assert.equal(former.session(oldCookie), null);
  assert.equal(records.get('old-pc').signingKey, '旧设备');
  assert.equal(directory.get(former.id).sales_removed, 1);
  assert.equal(directory.get(former.id).status, 'active');
  assert.equal(directory.get(wecomOnly.id).status, 'active');
  assert.equal(directory.get(left.id).status, 'disabled');
  assert.equal(directory.get(left.id).company_departure_source, 'feishu-event');
  assert.throws(() => directory.manage(left.id, former.id, 'enable'), { status: 409 });
  assert.equal(storage.read(db => db.prepare("SELECT count(*) n FROM people_events WHERE type='sales-status-migrated'").get().n), 2);
  assert.equal(storage.read(db => db.prepare("SELECT count(*) n FROM people_events WHERE type='enable' AND person_id=?").get(wecomOnly.id).n), 1);
});

test('暂无销售接手人时立即撤权，接手人到岗后只重试仍留在原员工名下的客户', t => {
  const { person, directory, storage } = fixture(t);
  const seller = person('seller', ['sales_rep']);
  storage.insertCustomer({ id: '待转', owner: { id: seller.id, name: seller.name }, events: [] });
  directory.manage(seller.id, null, 'disable');
  assert.equal(seller.session(seller.signin()).salesRevoked, true);
  assert.equal(storage.getCustomer('待转').owner_id, seller.id);
  const next = person('new-admin', ['admin']);
  directory.retrySalesHandoffs(company.tenantKey);
  directory.retrySalesHandoffs(company.tenantKey);
  assert.equal(storage.getCustomer('待转').owner_id, next.id);
  assert.equal(storage.getCustomer('待转').body.events.length, 1);
});

test('从未取得飞书身份的历史停用行在首次启动就保留为占位，重复迁移结果一致', t => {
  const { directory, storage } = fixture(t);
  const id = 'P-legacy-without-feishu';
  storage.transaction(() => storage.read(db => {
    insertPerson(db, { id, name: '历史账号', status: 'disabled' }, new Date().toISOString());
    ensurePeopleSchema(db);
    const migrated = directory.get(id);
    assert.equal(migrated.status, 'placeholder');
    assert.equal(migrated.sales_removed, 1);
    ensurePeopleSchema(db);
    assert.deepEqual(directory.get(id), migrated);
  }));
});
