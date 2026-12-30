// Account totals are indivisible. Collect operator evidence before applying
// customer/team visibility so an invisible second operator cannot disappear.
export function containsInstant(row, at) {
  return Date.parse(row.bound_at) <= at && (row.unbound_at == null || at < Date.parse(row.unbound_at));
}

export function recordOperator(facts, directory, id, owner, at) {
  if (!facts.has(id)) facts.set(id, { people: new Set(), uncertain:false });
  const fact = facts.get(id);
  if (!owner) fact.uncertain = true;
  else fact.people.add(owner);
  if (!directory.tenures) return;
  const matches = (directory.tenures.get(id) || []).filter(row =>
    row.binding_status === 'verified' && containsInstant(row, new Date(at).getTime()));
  if (matches.length !== 1 || matches[0].employee_id !== owner) fact.uncertain = true;
}

export function dailyAccountAccess(directory, window, facts, tenant, priorMixed = new Set()) {
  const accounts = new Map();
  for (const [id, account] of directory.accounts) {
    const fact = facts.get(id);
    const mixed = fact?.people.size > 1 || priorMixed.has(id);
    // Legacy in-process providers can pass an already scoped directory. SQLite
    // always supplies a tenure map (including an empty map for an unknown ID).
    let { employeeId, name } = account;
    if (directory.tenures) {
      const rows = (directory.tenures.get(id) || []).filter(row =>
        row.binding_status === 'verified' && row.tenant === (tenant || account.tenant) &&
        Date.parse(row.bound_at) < window.end &&
        (row.unbound_at == null ? row.status === 'active' : Date.parse(row.unbound_at) > window.start));
      const holders = new Set(rows.map(row => row.employee_id));
      // Without actual facts never resolve a change of holder by taking the latest row.
      employeeId = fact ? fact.people.values().next().value : holders.size === 1 ? rows[0].employee_id : null;
      if (!holders.has(employeeId) || !directory.held(employeeId) || fact?.uncertain) employeeId = null;
      if (employeeId) name = rows.findLast(row => row.employee_id === employeeId).name;
    }
    if (account.ignored || mixed || tenant && account.tenant && account.tenant !== tenant) employeeId = null;
    accounts.set(id, { ...account, name, employeeId });
  }
  return { ...directory, accounts };
}
