import { configuredOfficeRoles, isSalesDelegate, pluginRolesFor } from './plugins-registry.mjs';
import { RequestError } from './core/request-error.mjs';
import { revokeMobilePerson } from './modules/auth/mobile-sessions.mjs';
import { auditPerson } from './people.mjs';
import { carryManagerChats } from './modules/sidebar/coach-chat-scope.mjs';

const validDepartment = id => typeof id === 'string' && /^od[-_][\w-]{1,128}$/.test(id);
const salesRoles = new Set(['super_admin','admin','owner','manager','sales','sales_manager','sales_rep']);
export const governedSales = (office, tenant) => Boolean(tenant && office?.salesGovernance?.tenantKey === tenant);

// Only a fresh, positively identified primary department can change an automatic grant.
export function verifiedDepartment(user) {
  const ids = user.department_ids;
  if (!Array.isArray(ids) || !ids.length || user.status?.is_resigned !== false ||
      user.status?.is_activated !== true || user.status?.is_frozen || user.status?.is_exited) return null;
  const primary = user.orders?.filter?.(entry => entry?.is_primary_dept === true) ?? [];
  const id = primary.length === 1 ? primary[0].department_id :
    !primary.length && ids.length === 1 ? ids[0] : null;
  return id && ids.includes(id) && (validDepartment(id) || id === '0') ? id : null;
}

export function createSalesPolicy({ storage, directory, office, now, mobileCredentialEpoch }) {
  const rules = storage.doc('office-sales-departments');
  const exceptions = storage.doc('office-sales-exceptions');
  const grants = storage.doc('office-sales-grants');
  const managers = storage.doc('office-sales-managers');
  const departmentSources = storage.doc('office-sales-department-sources');
  const policy = tenant => rules.get(tenant) ?? { departments: [], version: 0 };
  const time = () => new Date(now()).toISOString();
  const write = fn => storage.transaction(() => storage.read(fn));

  function resolve(person, assigned, config = office, hrRole, grant = grants.get(person.id)) {
    const plugins = pluginRolesFor(person, assigned, config, hrRole);
    const configured = configuredOfficeRoles(person, config);
    const governed = governedSales(config, person.feishu_tenant);
    const direct = governed && Object.hasOwn(config.employeeRoles ?? {}, person.id) && config.employeeRoles[person.id];
    const switched = governed && departmentSources.get(person.id);
    const departmentOnly = direct?.sales === 'department' || Boolean(switched && switched.tenant === person.feishu_tenant &&
      switched.user === person.feishu_user_id && (!plugins.sales || plugins.sales === 'sales'));
    if (departmentOnly) delete plugins.sales;
    // A legacy role or a display name cannot appoint a super administrator.
    const unlistedAdmin = governed && plugins.sales === 'admin' && direct?.sales !== 'admin';
    if (unlistedAdmin) {
      delete plugins.sales;
      if (plugins.company === 'sales_admin') delete plugins.company;
    }
    const explicit = departmentOnly || Object.hasOwn(configured, 'sales');
    const hasRole = plugins.sales;
    const blocked = person.status !== 'active' || person.sales_removed || person.placeholder || person.roster_dismissed;
    const exception = exceptions.get(person.id);
    const manual = exception && exception.tenant === person.feishu_tenant && exception.action;
    const automatic = grant && grant.tenant === person.feishu_tenant && grant.enabled;
    let source = hasRole ? explicit ? 'configuration' : 'assigned' : explicit ? 'configuration' : 'none';
    if (blocked) source = 'inactive';
    else if (!hasRole || hasRole === 'sales') {
      if (manual === 'deny') { delete plugins.sales; source = 'denied'; }
      else if (manual === 'grant' && !departmentOnly) { plugins.sales = 'sales'; source = 'manual'; }
      else if ((!explicit || departmentOnly) && !hasRole && automatic) { plugins.sales = 'sales'; source = 'department'; }
      else if (departmentOnly) source = 'none';
    }
    const eligible = governed && source === 'department' && !plugins.company && !plugins.boss &&
      !assigned?.some(role => ['boss','hr_admin','platform_admin'].includes(role)) &&
      Boolean(person.feishu_user_id && grant.departmentId);
    const appointment = eligible && managers.get(person.id);
    if (appointment && appointment.tenant === person.feishu_tenant && appointment.user === person.feishu_user_id &&
        appointment.department === grant.departmentId && appointment.epoch === person.sales_epoch) {
      plugins.sales = 'manager';
      plugins.company = 'sales_delegate';
    }
    let roles = assigned;
    if (explicit || blocked || unlistedAdmin || ['denied','manual','department'].includes(source)) {
      roles = (assigned ?? [person.role]).filter(r => !salesRoles.has(r));
      if (plugins.sales) roles.push(plugins.sales === 'sales' && ['department','manual'].includes(source) ? 'sales_rep' : plugins.sales);
    }
    const canUseDepartment = Boolean(governed && automatic && person.feishu_user_id && plugins.sales === 'sales' &&
      ['assigned','configuration'].includes(source) && !plugins.company && !plugins.boss &&
      !assigned?.some(role => ['boss','hr_admin','platform_admin'].includes(role)));
    return { plugins, roles, source, eligible, canUseDepartment, departmentOnly };
  }
  const decision = (person, config) => resolve(person, directory.access(person.id).roles, config);
  function projection(person, config, departmentId, enabled) {
    return resolve(person, directory.access(person.id).roles, config, undefined,
      { tenant: person.feishu_tenant, departmentId, enabled });
  }
  function recordChange(db, person, actor, before, config, detail) {
    const after = decision(person, config);
    if ((before.plugins.sales && !after.plugins.sales) || (isSalesDelegate(before.plugins) && !isSalesDelegate(after.plugins))) {
      managers.delete(person.id);
      db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(person.id);
      revokeMobilePerson(storage, person.id, {}, 'MOBILE_SALES_REVOKED');
    }
    auditPerson(db, person.id, actor, 'sales-authorization', time(), {
      ...detail, from: before.source, to: after.source, role: after.plugins.sales ?? null,
    });
  }
  function validatePolicy(tenant, body) {
    const { departments, version } = body;
    if (!tenant || !Array.isArray(departments) || departments.length > 100 || !departments.every(validDepartment))
      throw new RequestError(400, '请选择有效的飞书部门编号');
    if (policy(tenant).version !== version) throw new RequestError(409, '部门授权规则已变化，请刷新后重试');
    return [...new Set(departments)];
  }
  function setPolicy(tenant, actor, body, config) {
    return write(db => {
      const departments = validatePolicy(tenant, body);
      const previous = policy(tenant);
      const next = { departments, version: previous.version + 1 };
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
  function useDepartment(person, actor, primary, config) {
    return write(db => {
      const operator = directory.get(actor);
      if (!operator || actor === person.id || operator.feishu_tenant !== person.feishu_tenant ||
          decision(operator,config).plugins.sales !== 'admin')
        throw new RequestError(403, '仅销售超级管理员可切换销售资格来源');
      const before = decision(person,config);
      if (!before.canUseDepartment || !primary || !policy(person.feishu_tenant).departments.includes(primary) ||
          grants.get(person.id)?.departmentId !== primary)
        throw new RequestError(409, '主部门授权尚未核实或已变化，请重新核对范围');
      departmentSources.set(person.id, {tenant:person.feishu_tenant, user:person.feishu_user_id, actor, at:time()});
      recordChange(db, person, actor, before, config, { departmentId:primary, action:'department' });
    });
  }
  function override(person, actor, action, config) {
    if (!['grant','deny','inherit'].includes(action)) throw new RequestError(400, '请选择销售授权操作');
    return write(db => {
      if (!person || person.status !== 'active' || person.sales_removed || !person.feishu_tenant)
        throw new RequestError(409, '员工已停用或已移出销售岗位');
      const before = decision(person, config);
      if (['admin', 'manager'].includes(before.plugins.sales) || actor === person.id ||
          (governedSales(config, person.feishu_tenant) && (before.plugins.company || before.plugins.boss)))
        throw new RequestError(403, '此处仅管理其他员工的普通销售资格');
      const { departmentOnly } = before;
      if (departmentOnly && action === 'grant' && !grants.get(person.id)?.enabled)
        throw new RequestError(409, '请先核实该员工的飞书主部门');
      if (action === 'inherit' || (action === 'grant' && (departmentOnly || before.source === 'department'))) exceptions.delete(person.id);
      else exceptions.set(person.id, { tenant: person.feishu_tenant, action, actor, at: time() });
      recordChange(db, person, actor, before, config, { action });
    });
  }
  function changeManager(person, actor, action, config) {
    if (!['appoint','remove'].includes(action)) throw new RequestError(400, '请选择任命或免去销售管理员');
    return write(db => {
      const operator = directory.get(actor), current = directory.get(person.id);
      if (!current || !operator || current.id === actor || current.feishu_tenant !== operator.feishu_tenant ||
          !governedSales(config, current.feishu_tenant) || decision(operator,config).plugins.sales !== 'admin')
        throw new RequestError(403, '只有本公司销售超级管理员可任免其他员工');
      const before = decision(current,config);
      if (!before.eligible || isSalesDelegate(before.plugins) !== (action === 'remove'))
        throw new RequestError(409, '请核对当前管理员身份和主部门授权');
      const epoch = current.sales_epoch + 1;
      carryManagerChats(db, current, mobileCredentialEpoch(current.id), epoch, now(), () => {
        db.prepare('UPDATE people SET sales_epoch=? WHERE id=?').run(epoch,current.id);
        revokeMobilePerson(storage, current.id, {}, 'MOBILE_SALES_REVOKED');
        if (action === 'remove') managers.delete(current.id);
        else managers.set(current.id, {tenant:current.feishu_tenant, user:current.feishu_user_id,
          department:grants.get(current.id).departmentId, epoch, actor, at:time()});
        auditPerson(db, current.id, actor, 'sales-manager', time(), {action, epoch});
      });
    });
  }
  return { policy, validatePolicy, setPolicy, observe, override, resolve, decision, projection, useDepartment, changeManager };
}
