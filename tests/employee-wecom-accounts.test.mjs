import { scanFixture } from './fixtures/claim-m1.mjs';
import { customerAcquisitions } from '../sales-inbox/daily-acquisitions.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { prepareWeComImport, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { attachFeishu, createPeople, ensurePeopleSchema, insertPerson } from '../sales-inbox/people.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { randomBytes } from 'node:crypto';

const at = '2026-12-04T01:00:00Z';
const corp = 'wwTest';
const identity = (id, appId = 'app1') => ({ appId, tenantKey: 'tenant', userId: id, name: id, openId: 'ou_' + appId + id });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'employee-accounts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  const directory = createPeople(storage, Date.now, undefined, undefined, undefined,
    () => scanFixture(folder, corp, { unclaimed:['before'] }, () => Date.now() - 1000));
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
  const before = weComCustomerId(corp, 'before');
  storage.insertCustomer({ id: before, owner: { id: 'P-unclaimed', name: '原负责人' }, events: [],
    wecom: { corpId: corp, memberId: 'unclaimed', externalId: 'before' } });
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
  assert.throws(() => directory.assignUnclaimed(corp, 'unclaimed', 'P-employee', 'P-employee'), /预览/);
  directory.ignoreUnclaimed(corp, 'unclaimed', 'P-employee');
  directory.forWeCom(corp, 'unclaimed', '新名');
  assert.deepEqual(directory.unclaimed(corp), []);
  assert.throws(() => directory.bind('P-employee', { corpId: corp, userId: 'unclaimed' }), /已忽略/);
  directory.restoreUnclaimed(corp, 'unclaimed', 'P-employee');
  storage.transaction(() => storage.read(db => db.exec("CREATE TRIGGER interrupt_claim BEFORE UPDATE ON customers BEGIN SELECT RAISE(ABORT, '中断认领'); END")));
  assert.throws(() => directory.previewClaim(corp,'unclaimed','P-employee','P-employee'),{status:409});
  assert.equal(directory.bindingOwner(corp,'unclaimed'), undefined);
  directory.bind('P-employee',{corpId:corp,userId:'unclaimed'});
  const { preview } = directory.previewClaim(corp, 'unclaimed', 'P-employee', 'P-employee');
  const claim = () => directory.assignUnclaimed(corp, 'unclaimed', 'P-employee', 'P-employee', preview);
  assert.throws(claim, /中断认领/);
  assert.equal(directory.bindingOwner(corp, 'unclaimed').id, 'P-employee');
  assert.equal(storage.getCustomer(before).body.owner.id, 'P-unclaimed');
  storage.transaction(() => storage.read(db => db.exec('DROP TRIGGER interrupt_claim')));
  claim();
  claim();
  assert.equal(storage.getCustomer(before).body.owner.id, 'P-employee');
  assert.deepEqual(storage.getCustomer(before).body.events.map(e => [e.fromOwner.id, e.reason]), [['P-unclaimed', '企微号认领']]);
  assert.equal(directory.get('P-unclaimed').status, 'placeholder');
  migrate();
  assert.deepEqual(directory.unclaimed(corp), []);
});

test('V4 人工停用保留企微绑定，新客进队列仅分配客户，不把工作号给接手人', t => {
  const {storage,folder} = fixture(t);
  const office = {employeeRoles:{}}, tenant = 'tenant';
  const accounts = createSalesAccounts({storage,office,tenantKey:()=>tenant,
    claimDatabase: () => scanFixture(folder, corp, { wxA:['new','prior'] }, () => Date.now() - 1000)});
  const d = accounts.directory;
  const [seller,receiver,admin] = ['old','next','admin'].map(id=>d.login(identity(id),null,{unassigned:true}));
  for (const p of [seller,receiver,admin]) office.employeeRoles[p.id]={sales:'sales'};
  const userId='wxA';
  d.bind(seller.id,{corpId:corp,userId});
  assert.equal(d.leadOwner(corp,userId).id,seller.id);
  accounts.salesPolicy.override(seller,admin.id,'deny',office);
  const owner = d.leadOwner(corp,userId);
  assert.equal(owner.status,'unclaimed');
  const id = weComCustomerId(corp,'new');
  const card = prepareWeComImport({corpId:corp,externalId:'new',name:'模拟新客',ownerName:'工作号',memberId:userId,
    enteredAt:at,addWay:16},at,null,Error,d.leadOwner);
  storage.insertCustomer({...card,tenantKey:tenant});
  assert.equal(card.events[0].wecomNotice,undefined);
  const earlier = weComCustomerId(corp,'prior');
  storage.insertCustomer({id:earlier,tenantKey:tenant,owner,wecom:{corpId:corp,memberId:userId,externalId:'prior'}});
  assert.equal(d.unclaimed(corp)[0].customerOnly,true);
  assert.throws(()=>d.previewClaim(corp,userId,seller.id,admin.id),{status:409});
  const {preview} = d.previewClaim(corp,userId,receiver.id,admin.id);
  d.assignUnclaimed(corp,userId,receiver.id,admin.id,preview);
  const saved = storage.getCustomer(id).body;
  assert.equal(saved.owner.id,receiver.id);
  assert.equal(saved.wecomOwnerId,seller.id);
  const result = customerAcquisitions(saved,{facts:new Map(),ownerAt:()=>seller.id},{start:0,end:Date.parse(at)+1});
  assert.equal(result.winner.owner,null);
  assert.equal(result.winner.member,userId);
  assert.equal(storage.getCustomer(earlier).owner_id,owner.id);
  assert.equal(d.bindingOwner(corp,userId).id,seller.id);
  assert.equal(d.wecomAccounts(receiver.id).length,0);
});

test('两个企微号的客户归到同一个员工，各账号可单独解绑', async t => {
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
  assert.throws(() => directory.unbindWecom(other.id, 'a', corp), { status: 404 });
  directory.unbindWecom(employee.id, 'a', corp);
  assert.throws(() => directory.unbindWecom(employee.id, 'b', corp), { status: 409 });
  assert.deepEqual(directory.wecomAccounts(employee.id).map(row => [row.userId, row.primary]), [['b', true]]);
  directory.bind(other.id, { corpId: corp, userId: 'a' });
  assert.equal(directory.bindingOwner(corp, 'a').id, other.id);
  assert.equal(storage.getCustomer('a').owner_id, employee.id);
});

test('首次验证成功的账号成为主号，管理员可重新绑定账号', t => {
  const { storage, folder } = fixture(t);
  const accounts = createSalesAccounts({ storage });
  const directory = accounts.directory;
  const company = { tenantKey: 'tenant' };
  const cookie = accounts.loginCompanyFeishu(identity('seller'), company, true).headers.get('set-cookie');
  const session = () => accounts.teamSession(cookie, 'app1', company.tenantKey);
  const id = session().person.id;
  accounts.linkWeCom(session(), { corpId: corp, userId: 'legacy' }, 'pending-verify');
  accounts.linkWeCom(session(), { corpId: corp, userId: 'verified' });
  assert.equal(session().account.wecom.userId, 'verified');
  assert.equal(session().account.wecom.bindingStatus, 'verified');
  accounts.linkWeCom(session(), { corpId: corp, userId: 'third' });
  assert.equal(session().account.wecom.userId, 'verified');

  assert.equal(session().account.wecom.userId, 'verified');
  const adminCookie = accounts.loginCompanyFeishu(identity('admin'), company, true).headers.get('set-cookie');
  const admin = () => accounts.teamSession(adminCookie, 'app1', company.tenantKey);
  accounts.linkWeCom(admin(), { corpId: corp, userId: 'admin' });
  assert.equal(accounts.setTeamOwner(admin().person.id, 'app1', company.tenantKey), true);
  accounts.manage(admin(), id, 'rebind', { corpId: corp, userId: 'fourth' });
  assert.equal(session(), null);
  assert.equal(directory.get(id).wecom_user_id, 'fourth');
  accounts.manage(admin(), id, 'unbind');
  assert.equal(directory.get(id).wecom_user_id, 'third');
});
