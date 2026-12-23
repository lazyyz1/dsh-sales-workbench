export const offboardingActions = Object.freeze({ session: 'revoke-session',
  accounts: 'unbind-wecom', customers: 'transfer-customers', inheritance: 'wecom-inherit' });
const { session, accounts, customers, inheritance } = offboardingActions;

export const mediaRoles = ['member', 'access_admin', 'board_reader'];

// 岗位卡同时定义登录入口、额外步骤和旧角色到岗位角色的映射。
export const officePlugins = [
  { id: 'sales', name: '销售', description: '跟进客户、查看会话和销售日报', entry: '/?sales-entry=workbench', status: 'ready',
    access: { admin: ['admin', 'super_admin'], manager: ['manager', 'owner', 'sales_manager', 'boss'], sales: ['sales', 'sales_rep'] },
    steps: [], roles: ['admin', 'manager', 'sales'],
    offboard: [session, accounts, customers, inheritance] },
  { id: 'media', name: '新媒体工作台', description: '拍剪排期、投流数据与一视频一档复盘', entry: '/media', status: 'ready',
    runtime: 'external-web', access: {}, steps: [], roles: mediaRoles, offboard: [session] },
  { id: 'hr', name: '人事', description: '维护员工档案、考勤和人事任务', entry: '/?panel=hr-workbench', status: 'ready',
    roleSource: 'access_accounts', access: {}, steps: [], roles: ['admin', 'reviewer', 'staff'], offboard: [session] },
  { id: 'boss', name: '老板看板', description: '按权限查看各部门经营数据', entry: '/boss-board', status: 'ready',
    access: {},
    steps: [], roles: ['boss', 'hr'], offboard: [session] },
  { id: 'work-pulse', name: '工作脉搏', description: '查看工作记录和部门进展', entry: '/work-pulse', status: 'ready',
    access: { admin: ['admin', 'super_admin'], boss: ['boss', 'owner'], manager: ['manager', 'sales_manager'],
      employee: ['sales_rep', 'sales', 'am_rep', 'production_rep', 'hr_admin'] },
    steps: [], roles: ['admin', 'boss', 'manager', 'employee'], offboard: [session] },
  { id: 'work-journal', name: '工作记录', description: '补录工作与查看日报', entry: '/?panel=work-journal', status: 'ready',
    access: {}, defaultRole: 'employee', steps: [], roles: ['boss', 'manager', 'employee'], offboard: [session] },
  { id: 'company', name: '公司管理', description: '管理员工、企微工作账号和离职交接', entry: '/office-admin', status: 'ready',
    access: { admin: ['platform_admin', 'super_admin'] }, steps: [], roles: ['admin', 'sales_admin', 'sales_delegate'], offboard: [session] },
  { id: 'finance', name: '财务', description: '财务工作台筹备中', entry: '', status: 'soon',
    access: {}, steps: [], roles: [], offboard: [] },
];

export function employeeOffboardActions(roles, hasSalesAssets) {
  // 先调岗再离职的员工，也要处理调岗前留下的客户、设备或账号。
  const cards = officePlugins.filter(plugin => plugin.roles.includes(roles[plugin.id]) || (plugin.id === 'sales' && hasSalesAssets));
  return [...new Set([session, ...cards.flatMap(plugin => plugin.offboard)])];
}

export function publicPlugins(mediaEnabled = false) {
  return officePlugins.filter(plugin => plugin.id !== 'media' || mediaEnabled === true)
    .map(({ id, name, description, status, steps }) => ({ id, name, description, status, steps }));
}

export function configuredOfficeRoles(person, officeConfig) {
  if (!person || !officeConfig) return {};
  const own = (object, key) => object && typeof key === 'string' && Object.hasOwn(object, key) ? object[key] : undefined;
  const byTenant = own(own(officeConfig, 'feishuRoles'), person.feishu_tenant);
  const local = !officeConfig.salesGovernance || officeConfig.salesGovernance.tenantKey === person.feishu_tenant;
  return { ...own(byTenant, person.feishu_user_id), ...(local && own(own(officeConfig, 'employeeRoles'), person.id)) };
}

export function pluginRolesFor(person, assignedRoles, officeConfig = {}, hrRole) {
  if (!person || person.status !== 'active' || person.placeholder || person.roster_dismissed) return {};
  const assigned = assignedRoles ?? [person.role];
  const configured = configuredOfficeRoles(person, officeConfig);
  if (officeConfig?.salesGovernance && configured.boss === 'boss' &&
      (officeConfig.salesGovernance.tenantKey !== person.feishu_tenant ||
       officeConfig.employeeRoles?.[person.id]?.boss !== 'boss')) delete configured.boss;
  const roles = {};
  for (const plugin of officePlugins) {
    if (plugin.runtime === 'external-web') continue;
    if (plugin.status !== 'ready' || plugin.id === 'work-journal' && officeConfig.workJournalAvailable !== true) continue;
    if (plugin.roleSource === 'access_accounts') {
      if (plugin.roles.includes(hrRole)) roles[plugin.id] = hrRole;
      continue;
    }
    if (plugin.id === 'sales' && person.sales_removed) continue;
    const mapped = Object.entries(plugin.access).find(([, sources]) => sources.some(role => assigned.includes(role)))?.[0];
    const role = plugin.defaultRole && !plugin.roles.includes(configured[plugin.id]) ? plugin.defaultRole
      : Object.hasOwn(configured, plugin.id) ? configured[plugin.id] : mapped;
    // A sales delegation is calculated from a verified department and appointment.
    if (plugin.roles.includes(role) && role !== 'sales_delegate') roles[plugin.id] = role;
  }
  // 销售超级管理员可以进管理页处理销售业务；授予人事权限需要独立的公司管理员授权。
  if (roles.sales === 'admin' && !roles.company) roles.company = 'sales_admin';
  return roles;
}

export function allowedPlugins(roles, mediaEnabled = false) {
  return officePlugins.filter(plugin => plugin.status === 'ready' && (plugin.id === 'media'
    ? mediaEnabled === true && roles?.media === 'member' : plugin.roles.includes(roles?.[plugin.id])))
    .map(({ id, name, entry, status }) => ({ id, name, entry, status }));
}

export const isSalesDelegate = roles => roles?.sales === 'manager' && roles?.company === 'sales_delegate';
export const isHarnessAdmin = roles => roles?.sales === 'admin' || roles?.company === 'admin';
export const isOfficeAdmin = roles => isHarnessAdmin(roles) || isSalesDelegate(roles);
