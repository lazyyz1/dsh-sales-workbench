import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHrRoles } from '../integrations/hr-workbench/roles.mjs';
import { getHrOfficeAccount } from '../plugins/dsh-hr-workbench/office-accounts.mjs';

const tenant = 'tenant-office';
const app = { id: 'cli_office_main', secret: 'fixture' };
const legacySchema = readFileSync(new URL('../dsh-hr-workbench/harness/hr-preflight/archive/local_schema_v6.sql', import.meta.url), 'utf8');
const employee = (userId, name) => ({ id: 'P-' + userId, feishu_tenant: tenant, feishu_user_id: userId, status: 'active', name });
const dbIdentity = p => ({ tenant: p.feishu_tenant, userId: p.feishu_user_id, employeeId: p.id });
const admin = employee('operator', '公司管理员');
const c = employee('c', '崔金秀'), y = employee('y', '袁玉娇');
const member = p => ({ user_id: p.feishu_user_id, name: p.name, status: { is_resigned: false } });
const response = data => Response.json({ code: 0, data });
const page = (items, next) => response({ items, has_more: Boolean(next), ...(next && { page_token: next }) });

function fixture(t, { directory, tenantResponse = tenant } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'hr-actor-'));
  const database = join(folder, 'hr.db');
  const db = new DatabaseSync(database);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  db.exec(legacySchema);
  db.exec(`CREATE TABLE audit(id INTEGER PRIMARY KEY,action TEXT,entity_id TEXT,title TEXT,actor_id TEXT,actor_name TEXT,at TEXT,details TEXT);
    CREATE TABLE workbench_settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE historical_tasks(owner_id TEXT);`);
  db.prepare('INSERT INTO workbench_settings VALUES(?,?)').run('auth_binding', tenant + ':cli_aa7037e38df89bcd');
  const addActor = (id, name) => db.prepare("INSERT INTO access_accounts VALUES(?,?,?,'admin',1,1)").run('ou_' + id, id, name);
  addActor('hr-maintainer', c.name);
  addActor('hr-a940837b765c455d8de58d976e9a17f5', y.name);
  db.prepare('INSERT INTO historical_tasks VALUES(?)').run('hr-maintainer');
  const calls = [];
  const departmentsPath = '/open-apis/contact/v3/departments/0/children';
  const roles = createHrRoles({ database, tenant: () => tenant, getApp: () => app, logger: { warn() {} },
    fetchImpl: async input => {
      const url = new URL(input);
      calls.push(url.pathname + url.search);
      if (url.pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
      if (url.pathname.endsWith('/tenant/query')) return response({ tenant: { tenant_key: tenantResponse } });
      if (directory) return directory(url);
      if (url.pathname === departmentsPath) return url.searchParams.get('page_token') ? page([{ open_department_id: 'od-two' }]) :
        page([{ open_department_id: 'od-one' }], 'another-department');
      assert.equal(url.pathname, '/open-apis/contact/v3/users/find_by_department');
      assert.equal(url.searchParams.get('user_id_type'), 'user_id');
      const dept = url.searchParams.get('department_id');
      if (dept === '0') return page([member(c)]);
      if (dept === 'od-one') return page([member(c)]);
      if (dept === 'od-two') return url.searchParams.get('page_token') ? page([member(y)]) : page([member(admin)], 'another-member');
      throw new Error('未模拟的部门');
    } });
  return { roles, calls, db, addActor };
}

test('本租户全员分页后匹配本人姓名及 user_id，跨部门同一员工只算一次，保留原人事账号和审计', async t => {
  const { roles, calls, db } = fixture(t);
  await Promise.all([roles.migrate(c), roles.migrate(y)]);
  assert.equal(calls.filter(path => path.startsWith('/open-apis/contact/v3/departments/0/children')).length, 2);
  assert.equal(roles.role(c), 'admin');
  assert.equal(roles.role(y), 'admin');
  assert.equal(getHrOfficeAccount(db, dbIdentity(c)).id, 'hr-maintainer');
  assert.equal(getHrOfficeAccount(db, dbIdentity(y)).id, 'hr-a940837b765c455d8de58d976e9a17f5');
  for (const wrong of [{ tenant: 'other' }, { userId: 'y' }, { employeeId: y.id }]) {
    assert.equal(getHrOfficeAccount(db, { ...dbIdentity(c), ...wrong }), undefined);
  }
  assert.equal(db.prepare('SELECT owner_id FROM historical_tasks').get().owner_id, 'hr-maintainer');
  const n = calls.length;
  assert.equal(await roles.migrate(c), 'admin');
  assert.equal(await roles.migrate(employee('none', '无原账户')), null);
  assert.equal(calls.length, n);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit WHERE action='office.hr.bind'").get().n, 2);
});

test('目录存在重名、无该员工、缺页、权限不足、租户不符或当前姓名不同均不能自动绑定', async t => {
  const cases = {
    '重名': () => page([member(c), { ...member(c), user_id: 'someone-else' }]),
    '查不到': () => page([]),
    '同名但非本次登录者': () => page([{ ...member(c), user_id: 'else' }]),
    '姓名过时': () => page([{ ...member(c), name: '现用名' }]),
    '缺少姓名字段': () => page([member(c), { user_id: 'unknown' }]),
    '分页不完整': () => response({ items: [member(c)], has_more: true }),
    '请求无权限': () => Response.json({ code: 41050 }, { status: 403 }),
    '已离职': () => page([{ ...member(c), status: { is_resigned: true } }]),
  };
  for (const [reason, members] of Object.entries(cases)) await t.test(reason, async t => {
    const { roles, db } = fixture(t, { directory: url => url.pathname.endsWith('/children') ? page([]) : members() });
    assert.equal(await roles.migrate(c), null);
    assert.equal(db.prepare('SELECT count(*) AS n FROM office_hr_identities').get().n, 0);
  });
  const { roles, db } = fixture(t, { tenantResponse: 'another-tenant' });
  assert.equal(await roles.migrate(c), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM office_hr_identities').get().n, 0);
});

test('管理员选择原 actor_id 处理重名，设置、修改、撤权及重试都保留同一人事业务主键', async t => {
  const { roles, calls, db, addActor } = fixture(t);
  addActor('hr-second', c.name);
  assert.equal(await roles.migrate(c), null);
  assert.deepEqual(calls, []);
  assert.throws(() => roles.assign(c, { role: 'reviewer' }, admin), { status: 409 });
  assert.ok(roles.unboundActors().some(row => row.actorId === 'hr-maintainer'));
  const granted = roles.assign(c, { role: 'reviewer', actorId: 'hr-maintainer' }, admin);
  assert.deepEqual(granted, { employeeId: c.id, plugin: 'hr', role: 'reviewer', actorId: 'hr-maintainer' });
  assert.deepEqual(roles.assign(c, { role: 'reviewer' }, admin), granted);
  assert.throws(() => roles.assign(y, { role: 'admin', actorId: granted.actorId }, admin), { status: 409 });
  assert.throws(() => roles.assign(c, { role: 'owner' }, admin), { status: 400 });
  assert.equal(roles.assign(c, { role: 'admin' }, admin).actorId, granted.actorId);
  assert.equal(roles.assign(c, { role: null }, admin).actorId, granted.actorId);
  assert.equal(await roles.migrate(c), null);
  assert.equal(getHrOfficeAccount(db, dbIdentity(c)), undefined);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit WHERE action='office.hr.role'").get().n, 3);
  const fresh = employee('new', '新员工');
  const assigned = roles.assign(fresh, { role: 'staff' }, admin);
  assert.equal(roles.role(fresh), 'staff');
  assert.match(assigned.actorId, /^hr-/);
  assert.equal(getHrOfficeAccount(db, dbIdentity(fresh)).id, assigned.actorId);
});

test('旧应用绑定可缺省，审计失败会回滚整次分配，同一 user_id 不能被第二个员工占用', async t => {
  const { roles, db } = fixture(t);
  db.prepare("DELETE FROM workbench_settings WHERE key='auth_binding'").run();
  assert.equal(await roles.migrate(c), 'admin');
  const fresh = employee('fresh', '新职员');
  db.exec("CREATE TRIGGER reject_role_audit BEFORE INSERT ON audit WHEN NEW.action='office.hr.role' BEGIN SELECT RAISE(ABORT,'审计写入失败'); END");
  assert.throws(() => roles.assign(fresh, { role: 'staff' }, admin), { status: 503 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM access_accounts').get().n, 2);
  db.exec('DROP TRIGGER reject_role_audit');
  assert.throws(() => roles.assign({ ...fresh, feishu_user_id: c.feishu_user_id }, { role: 'staff' }, admin), { status: 409 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM access_accounts').get().n, 2);
  assert.equal(getHrOfficeAccount(db, dbIdentity(c)).id, 'hr-maintainer');
});
