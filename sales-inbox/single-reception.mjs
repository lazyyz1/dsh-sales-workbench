// A rollout selector, never a grant. The sales policy still decides entitlement.
export function receptionProtectedTenant(office, tenant) {
  const trial = office?.singleReception;
  return Boolean(tenant && tenant === office?.salesGovernance?.tenantKey &&
    (trial?.enabled === true || trial?.guardOnly === true) &&
    Array.isArray(trial.employeeIds) && trial.employeeIds.length);
}

export function receptionPilot(office, tenant) {
  return office?.singleReception?.enabled === true && receptionProtectedTenant(office, tenant);
}

export function receptionProtected(office, person) {
  return Boolean(person?.id && receptionProtectedTenant(office, person.feishu_tenant) &&
    office.singleReception.employeeIds.includes(person.id));
}

export function singleReception(office, person) {
  return office?.singleReception?.enabled === true && receptionProtected(office, person);
}

export function receptionState(office, person) {
  return singleReception(office, person) ? protectedReceptionState(office, person) : 'disabled';
}

export function protectedReceptionState(office, person) {
  if (!receptionProtected(office, person)) return 'disabled';
  const rows = (person.wecomAccounts || []).filter(row => row.status === 'active');
  if (!rows.length) {
    const direct = office.employeeRoles?.[person.id];
    return direct?.sales === 'admin' && direct.boss === 'boss' && direct.salesReception !== true
      ? 'exempt' : 'missing';
  }
  const row = rows[0];
  // An old primary flag or an administrative entry is not proof of personal use.
  const retained = office.singleReception.retained?.some(item => item.employeeId === person.id &&
    item.corpId === row.corpId && item.userId === row.userId && item.boundAt === row.boundAt);
  return rows.length === 1 && row.bindingStatus === 'verified' && (row.method === 'scan' || retained)
    ? 'ready' : 'conflict';
}
