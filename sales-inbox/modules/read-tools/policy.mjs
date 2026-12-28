import { createHash } from 'node:crypto';
import { parseEmployeeAllowlist, bossCohortEnabled, teamCohortEnabled } from '../merge/auto-filing-policy.mjs';

const flags = new Map([
  ['sales.summary.v1', 'DSH_SALES_READ_TOOL_SUMMARY'],
  ['sales.cohort.v1', 'DSH_SALES_READ_TOOL_COHORT'],
  ['sales.focusCustomers.v1', 'DSH_SALES_READ_TOOL_FOCUS'],
  ['sales.workItems.v1', 'DSH_SALES_READ_TOOL_WORK_ITEMS'],
]);
const allowlist = env => parseEmployeeAllowlist(env?.DSH_SALES_READ_TOOLS_EMPLOYEES);
export const teamScopeEnabled = env => env?.DSH_SALES_READ_TOOL_TEAM_SCOPE === '1';

export function entryEnabled(env, tool) {
  return env?.DSH_SALES_READ_TOOLS === '1' && Boolean(allowlist(env)) &&
    (tool == null || (flags.has(tool) && env[flags.get(tool)] === '1'));
}

export function readToolsEnabled(env, personId) {
  return env?.DSH_SALES_READ_TOOLS === '1' && allowlist(env)?.has(personId) === true;
}

// Work items inherit the source approval independently of the standalone cohort tool.
export function cohortCategoryAllowed(env, personId, scopeLevel) {
  if (!readToolsEnabled(env, personId)) return false;
  return scopeLevel === 'ALL' ? bossCohortEnabled(env, personId)
    : scopeLevel === 'TEAM' && teamScopeEnabled(env) && teamCohortEnabled(env, personId);
}

export function toolEnabled(env, personId, tool, scopeLevel) {
  return flags.has(tool) && env?.[flags.get(tool)] === '1' && readToolsEnabled(env, personId) &&
    (scopeLevel === 'ALL' || (scopeLevel === 'TEAM' && teamScopeEnabled(env))) &&
    (tool !== 'sales.cohort.v1' || cohortCategoryAllowed(env, personId, scopeLevel));
}

const switches = [...flags.values(), 'DSH_SALES_READ_TOOLS', 'DSH_SALES_READ_TOOLS_EMPLOYEES',
  'DSH_SALES_READ_TOOL_TEAM_SCOPE', 'DSH_SALES_COHORT', 'DSH_SALES_COHORT_EMPLOYEES',
  'DSH_SALES_TEAM_COHORT', 'DSH_SALES_TEAM_COHORT_EMPLOYEES',
  'DSH_SALES_DISPOSITION', 'DSH_SALES_DISPOSITION_EMPLOYEES', 'DSH_SALES_DISPOSITION_SHADOW',
  'DSH_SALES_DISPOSITION_APPLY'];

export function switchHash(env) {
  return createHash('sha256').update(JSON.stringify(switches.map(key => [key, env[key]]))).digest('hex');
}
