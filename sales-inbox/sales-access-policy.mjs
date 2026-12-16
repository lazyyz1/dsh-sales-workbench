import { configuredOfficeRoles, pluginRolesFor } from './plugins-registry.mjs';
import { RequestError } from './core/request-error.mjs';
import { revokeMobilePerson } from './modules/auth/mobile-sessions.mjs';
import { auditPerson } from './people.mjs';

const validDepartment = id => typeof id === 'string' && /^od[-_][\w-]{1,128}$/.test(id);
const salesRoles = new Set(['super_admin','admin','owner','manager','sales','sales_manager','sales_rep']);

// Only a fresh, positively identified primary department can change an automatic grant.
export function verifiedDepartment(user) {
  const ids = user.department_ids;
  if (!Array.isArray(ids) || !ids.length || user.status?.is_resigned !== false ||
      user.status?.is_activated === false || user.status?.is_frozen || user.status?.is_exited) return null;
  const primary = user.orders?.filter?.(entry => entry?.is_primary_dept === true) ?? [];
  const id = primary.length === 1 ? primary[0].department_id :
    !primary.length && ids.length === 1 ? ids[0] : null;
  return id && ids.includes(id) && (validDepartment(id) || id === '0') ? id : null;
}

export function createSalesPolicy({ storage, directory, office, now }) {
  const rules = storage.doc('office-sales-departments');
  const exceptions = storage.doc('office-sales-exceptions');
  const grants = storage.doc('office-sales-grants');
  const policy = tenant => rules.get(tenant) ?? { departments: [], version: 0 };
  const time = () => new Date(now()).toISOString();
  const write = fn => storage.transaction(() => storage.read(fn));

  function resolve(person, assigned, config = office, hrRole) {
    const plugins = pluginRolesFor(person, assigned, config, hrRole);
    const configured = configuredOfficeRoles(person, config);
    const explicit = Object.hasOwn(configured, 'sales');
    const hasRole = plugins.sales;
    const blocked = person.status !== 'active' || person.sales_removed || person.placeholder || person.roster_dismissed;
    const exception = exceptions.get(person.id);
    const grant = grants.get(person.id);
    const manual = exception && exception.tenant === person.feishu_tenant && exception.action;
    const automatic = grant && grant.tenant === person.feishu_tenant && grant.enabled;
    let source = hasRole ? explicit ? 'configuration' : 'assigned' : explicit ? 'configuration' : 'none';
    if (blocked) source = 'inactive';
    else if (!hasRole || hasRole === 'sales') {
      if (manual === 'deny') { delete plugins.sales; source = 'denied'; }
      else if (manual === 'grant') { plugins.sales = 'sales'; source = 'manual'; }
      else if (!explicit && !hasRole && automatic) { plugins.sales = 'sales'; source = 'department'; }
    }
    let roles = assigned;
    if (explicit || blocked || ['denied','manual','department'].includes(source)) {
      roles = (assigned ?? [person.role]).filter(r => !salesRoles.has(r));
      if (plugins.sales) roles.push(['department','manual'].includes(source) ? 'sales_rep' : plugins.sales);
    }
    return { plugins, roles, source };
  }
  const decision = (person, config) => resolve(person, directory.access(person.id).roles, config);
  function recordChange(db, person, actor, before, config, detail) {
    const after = decision(person, config);
    if (before.plugins.sales && !after.plugins.sales) {
      db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(person.id);
      revokeMobilePerson(storage, person.id, {}, 'MOBILE_SALES_REVOKED');
    }
    auditPerson(db, person.id, actor, 'sales-authorization', time(), {
      ...detail, from: before.source, to: after.source, role: after.plugins.sales ?? null,
    });
  }
  function setPolicy(tenant, actor, body, config) {
    const { departments, version } = body;
    if (!tenant || !Array.isArray(departments) || departments.length > 100 || !departments.every(validDepartment))
      throw new RequestError(400, '请选择有效的飞书部门编号');
    return write(db => {
      const previous = policy(tenant);
      if (previous.version !== version) throw new RequestError(409, '部门授权规则已变化，请刷新后重试');
      const next = { departments: [...new Set(departments)], version: version + 1 };
      rules.set(tenant, next);
      // Removing a department takes effect immediately. Adding one needs a fresh directory read.
      for (const [id, grant] of grants.entries()) {
        if (grant.tenant !== tenant || !grant.enabled || next.departments.includes(grant.departmentId)) continue;
        const person = directory.get(id);
        if (person?.feishu_tenant !== tenant) continue;
        const before = decision(person, config);
        grants.set(id, { ...grant, enabled: false });
        recordChange(db, person, actor, before, config, { departmentId: grant.departmentId });
      }
      auditPerson(db, actor, actor, 'sales-departments', time(), { previous, next });
      return next;
    });
  }
  function observe(person, departmentId, inactive = false) {
    if ((!departmentId && !inactive) || !person?.feishu_tenant || !person.feishu_user_id) return;
    return write(db => {
      const current = directory.get(person.id);
      if (current?.status !== 'active' || current.feishu_tenant !== person.feishu_tenant ||
          current.feishu_user_id !== person.feishu_user_id || current.sales_epoch !== person.sales_epoch) return;
      const tenant = current.feishu_tenant;
      const enabled = !inactive && policy(tenant).departments.includes(departmentId);
      const previous = grants.get(current.id);
      if (!previous && !enabled || previous?.enabled === enabled && previous.departmentId === departmentId) return;
      const before = decision(current);
      grants.set(current.id, { enabled, departmentId, tenant, checkedAt: time() });
      recordChange(db, current, null, before, office, { departmentId, enabled });
    });
  }
  function override(person, actor, action, config) {
    if (!['grant','deny','inherit'].includes(action)) throw new RequestError(400, '请选择销售授权操作');
    return write(db => {
      if (!person || person.status !== 'active' || person.sales_removed || !person.feishu_tenant)
        throw new RequestError(409, '员工已停用或已移出销售岗位');
      const before = decision(person, config);
      if (['admin', 'manager'].includes(before.plugins.sales) || actor === person.id)
        throw new RequestError(403, '此处仅管理其他员工的普通销售资格');
      if (action === 'inherit') exceptions.delete(person.id);
      else exceptions.set(person.id, { tenant: person.feishu_tenant, action, actor, at: time() });
      recordChange(db, person, actor, before, config, { action });
    });
  }
  return { policy, setPolicy, observe, override, resolve, decision };
}
