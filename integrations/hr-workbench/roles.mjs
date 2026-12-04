import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createFeishuApi } from '../../sales-inbox/feishu-api.mjs';
import { RequestError } from '../../sales-inbox/core/request-error.mjs';
import { assignHrAccount, bindUniqueHrAccount, ensureHrOfficeSchema, getHrOfficeAccount, listUnboundHrAccounts } from '../../plugins/dsh-hr-workbench/office-accounts.mjs';

const incomplete = () => new Error('飞书通讯录读取不完整，不能自动关联人事账号');

async function readPages(api, path, parameters, visit, signal) {
  const cursors = new Set();
  const query = new URLSearchParams({ ...parameters, page_size: '50' });
  for (;;) {
    const { data } = await api.authorized(path + '?' + query, { signal, retryLimit: 0 });
    if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw incomplete();
    for (const item of data.items) visit(item);
    if (!data.has_more) return;
    if (typeof data.page_token !== 'string' || !data.page_token || cursors.has(data.page_token)) throw incomplete();
    cursors.add(data.page_token);
    query.set('page_token', data.page_token);
  }
}

async function readTenantNames(api, tenant, signal) {
  const tenantInfo = await api.authorized('/tenant/v2/tenant/query', { signal });
  if (tenantInfo.data?.tenant?.tenant_key !== tenant) throw incomplete();
  const departments = new Set(['0']);
  // 应用身份查询根部门的子部门需要通讯录数据范围为“全部成员”。子部门授权失败时不能以局部名单判断重名。
  await readPages(api, '/contact/v3/departments/0/children', { department_id_type: 'open_department_id', fetch_child: 'true' }, row => {
    if (typeof row?.open_department_id !== 'string' || !row.open_department_id) throw incomplete();
    departments.add(row.open_department_id);
  }, signal);
  const people = new Map();
  for (const department of departments) {
    await readPages(api, '/contact/v3/users/find_by_department', {
      department_id: department, department_id_type: 'open_department_id', user_id_type: 'user_id',
    }, row => {
      const name = typeof row?.name === 'string' && row.name.trim();
      if (!name || typeof row.user_id !== 'string' || !row.user_id) throw incomplete();
      const active = row.status?.is_resigned === false && row.status?.is_frozen !== true && row.status?.is_activated !== false;
      const previous = people.get(row.user_id);
      if (previous && (previous.name !== name || previous.active !== active)) throw incomplete();
      people.set(row.user_id, { name, active });
    }, signal);
  }
  return people;
}

export function createHrRoles({ database, getApp, tenant, fetchImpl, now, currentPerson, logger = console }) {
  let client;
  let pending;
  function identity(person, name = person?.name) {
    const tenantKey = tenant();
    if (!tenantKey || person?.status !== 'active' || person.placeholder || person.feishu_tenant !== tenantKey ||
        !person.feishu_user_id || !person.id || typeof name !== 'string' || !name.trim()) return null;
    return { employeeId: person.id, tenant: tenantKey, userId: person.feishu_user_id, name: name.trim() };
  }
  function withDb(work) {
    if (!database || !existsSync(database)) throw new RequestError(503, '人事数据库暂不可用', { code: 'HR_DATABASE_UNAVAILABLE' });
    let db;
    try {
      db = new DatabaseSync(database, { timeout: 2000 });
      const prior = db.prepare("SELECT value FROM workbench_settings WHERE key='auth_binding'").get();
      if (prior?.value && String(prior.value).split(':')[0] !== tenant()) {
        throw new RequestError(409, '原人事账号所属租户与公司不一致', { code: 'HR_TENANT_MISMATCH' });
      }
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='office_hr_identities'").get()) ensureHrOfficeSchema(db);
      return work(db);
    } catch (error) {
      if (error.status) throw new RequestError(error.status, error.message, { code: error.code });
      throw new RequestError(503, '人事数据库暂不可用，请检查数据库和服务权限', { code: 'HR_DATABASE_UNAVAILABLE', cause: error });
    } finally { db?.close(); }
  }
  function role(person) {
    const member = identity(person);
    if (!member || !database) return null;
    try { return withDb(db => getHrOfficeAccount(db, member)?.role || null); }
    catch { return null; }
  }
  function roster(app, tenantKey) {
    if (pending && pending.id === app.id && pending.secret === app.secret && pending.tenant === tenantKey) return pending.promise;
    if (client?.id !== app.id || client?.secret !== app.secret) {
      client = { ...app, api: createFeishuApi({ appId: app.id, appSecret: app.secret, fetchImpl, now }) };
    }
    const reading = { ...app, tenant: tenantKey };
    reading.promise = readTenantNames(client.api, tenantKey, AbortSignal.timeout(45000))
      .finally(() => { if (pending === reading) pending = null; });
    pending = reading;
    return reading.promise;
  }
  async function migrate(person, verifiedName = person?.name) {
    const member = identity(person, verifiedName);
    if (!member || !database) return null;
    try {
      const state = withDb(db => {
        const bound = getHrOfficeAccount(db, member);
        if (bound) return { role: bound.role };
        const candidates = listUnboundHrAccounts(db, member.name);
        return { expected: candidates.length === 1 && candidates[0].enabled ? candidates[0].actorId : null };
      });
      if (!state.expected) return state.role || null;
      const app = await getApp();
      if (!app?.id || !app.secret) return null;
      const people = await roster(app, member.tenant);
      const found = people.get(member.userId);
      if (!found?.active || found.name !== member.name || [...people.values()].filter(row => row.name === member.name).length !== 1) return null;
      const current = currentPerson ? identity(currentPerson(member.employeeId), verifiedName) : identity(person, verifiedName);
      const currentApp = await getApp();
      if (!current || current.userId !== member.userId || current.tenant !== member.tenant ||
          currentApp?.id !== app.id || currentApp?.secret !== app.secret) return null;
      return withDb(db => bindUniqueHrAccount(db, member, state.expected));
    } catch (error) {
      logger.warn?.('[公司工作台] 人事权限未自动关联，请由公司管理员核对', error.code || error.name);
      return null;
    }
  }
  function assign(person, values, administrator) {
    const member = identity(person);
    const operator = identity(administrator);
    if (!member || !operator) throw new RequestError(400, '请选择本租户具备飞书员工 ID 的在职员工');
    return withDb(db => assignHrAccount(db, member, values, operator));
  }
  function unboundActors() {
    if (!database) return [];
    try { return withDb(db => listUnboundHrAccounts(db)); }
    catch { return []; }
  }
  return { role, migrate, assign, unboundActors };
}
