export function parseEmployeeAllowlist(raw) {
  const entries = typeof raw === 'string' ? raw.split(',') : raw;
  if (!Array.isArray(entries) || !entries.length) return null;
  const employees = new Set();
  for (const entry of entries) {
    if (typeof entry !== 'string') return null;
    const id = entry.trim();
    if (!/^P-[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
    employees.add(id);
  }
  return employees;
}

export function autoScreenshotsEnabled({ config, env, personId }) {
  if (typeof personId !== 'string' || !personId.trim()) return false;
  if (config?.autoFile === true) {
    const list = config.autoFileEmployees;
    return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
  }
  return env?.DSH_AUTO_SCREENSHOTS === '1' &&
    parseEmployeeAllowlist(env.DSH_AUTO_SCREENSHOTS_EMPLOYEES)?.has(personId) === true;
}
