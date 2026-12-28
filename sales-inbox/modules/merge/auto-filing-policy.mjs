const employeeId = /^P-[A-Za-z0-9_-]{1,120}$/;

export function parseEmployeeAllowlist(raw) {
  const entries = typeof raw === 'string' ? raw.split(',') : raw;
  if (!Array.isArray(entries) || !entries.length) return null;
  const employees = new Set();
  for (const entry of entries) {
    if (typeof entry !== 'string') return null;
    const id = entry.trim();
    if (!employeeId.test(id)) return null;
    employees.add(id);
  }
  return employees;
}

export function bossCohortEnabled(env, personId) {
  if (env?.DSH_SALES_COHORT !== '1' || typeof personId !== 'string' || !employeeId.test(personId)) return false;
  const list = env.DSH_SALES_COHORT_EMPLOYEES;
  return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
}

export function teamCohortEnabled(env, personId) {
  if (env?.DSH_SALES_TEAM_COHORT !== '1' || typeof personId !== 'string' || !employeeId.test(personId)) return false;
  const list = env.DSH_SALES_TEAM_COHORT_EMPLOYEES;
  return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
}

export function dispositionEnabled(env, personId) {
  if (env?.DSH_SALES_DISPOSITION !== '1' || typeof personId !== 'string' || !employeeId.test(personId)) return false;
  const list = env.DSH_SALES_DISPOSITION_EMPLOYEES;
  return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
}

export function dispositionShadowEnabled(env) {
  return env?.DSH_SALES_DISPOSITION === '1' && env?.DSH_SALES_DISPOSITION_SHADOW === '1';
}

export function dispositionApplyEnabled(env) {
  return env?.DSH_SALES_DISPOSITION === '1' && env?.DSH_SALES_DISPOSITION_APPLY === '1';
}

export function materialFocusEnabled(env, personId) {
  if (env?.DSH_SALES_MATERIAL_FOCUS !== '1' || typeof personId !== 'string' || !personId.trim()) return false;
  const list = env.DSH_SALES_MATERIAL_FOCUS_EMPLOYEES;
  return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
}

export function overnightCardEnabled(env, personId) {
  if (env?.DSH_SALES_OVERNIGHT_CARD !== '1' || typeof personId !== 'string' || !employeeId.test(personId)) return false;
  const list = env.DSH_SALES_OVERNIGHT_CARD_EMPLOYEES;
  return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
}

export function privateReviewEnabled(env, personId) {
  if (env?.DSH_SALES_PRIVATE_REVIEW !== '1' || typeof personId !== 'string' || !employeeId.test(personId)) return false;
  const list = env.DSH_SALES_PRIVATE_REVIEW_EMPLOYEES;
  return list === undefined || parseEmployeeAllowlist(list)?.has(personId) === true;
}

export function privateReviewGenerateEnabled(env, personId) {
  return privateReviewEnabled(env, personId) && env?.DSH_SALES_PRIVATE_REVIEW_GENERATE === '1';
}

export function pricingSourceGuardEnabled(env) {
  return env?.DSH_SALES_PRICING_SOURCE_GUARD === '1';
}

export function tacticLibraryEnabled(env) {
  return pricingSourceGuardEnabled(env) && env?.DSH_SALES_TACTIC_LIBRARY === '1';
}

export function reviewTacticsEnabled(env, personId) {
  return tacticLibraryEnabled(env) && privateReviewGenerateEnabled(env, personId) && env?.DSH_SALES_REVIEW_TACTICS === '1';
}

export function coachTacticsEnabled(env) {
  return tacticLibraryEnabled(env) && env?.DSH_SALES_COACH_TACTICS === '1';
}

export function privateReviewDraftsEnabled(env, personId) {
  return privateReviewGenerateEnabled(env, personId) && env?.DSH_SALES_PRIVATE_REVIEW_DRAFTS === '1';
}

function limit(raw, fallback) {
  if (raw === undefined) return fallback;
  return typeof raw === 'string' && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : 0;
}

export function privateReviewLimits(env = {}) {
  return {
    privateReviewDailyLimit: limit(env.DSH_SALES_PRIVATE_REVIEW_DAILY_LIMIT, 12),
    privateReviewCustomerDailyLimit: limit(env.DSH_SALES_PRIVATE_REVIEW_CUSTOMER_DAILY_LIMIT, 3),
  };
}

export function privateReviewWindows(env = {}) {
  const debounce = limit(env.DSH_SALES_PRIVATE_REVIEW_DEBOUNCE_MS, 45000);
  const debounceMs = debounce >= 30000 && debounce <= 60000 ? debounce : 45000;
  const merge = limit(env.DSH_SALES_PRIVATE_REVIEW_MERGE_WINDOW_MS, 300000);
  return { debounceMs, mergeWindowMs: merge >= debounceMs && merge <= 3600000 ? merge : 300000 };
}

export function parseSinceMs(raw) {
  if (typeof raw !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(raw)) return NaN;
  // Check the written calendar day before applying the offset. Date.parse can roll February 30 into March.
  const day = raw.slice(0, 10);
  const midnight = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(raw);
}

export function autoCallFactsAllowed({ config, env, recording }) {
  const explicit = config?.autoCallFacts === true;
  if (config?.autoCallFacts === false || (!explicit && env?.DSH_AUTO_CALL_FACTS !== '1')) return false;
  if (!recording || recording.revokedAt || recording.revoked || recording.state === 'revoked' ||
      typeof recording.uploadedBy !== 'string' || !employeeId.test(recording.uploadedBy)) return false;
  const uploadedMs = parseSinceMs(recording.uploadedAt);
  if (!Number.isFinite(uploadedMs)) return false;

  const employees = explicit ? config.autoCallFactsEmployees : env.DSH_AUTO_CALL_FACTS_EMPLOYEES;
  if ((!explicit || employees !== undefined) && !parseEmployeeAllowlist(employees)?.has(recording.uploadedBy)) return false;
  const since = explicit ? config.autoCallFactsSince : env.DSH_AUTO_CALL_FACTS_SINCE;
  if (explicit && since === undefined) return true;
  const sinceMs = parseSinceMs(since);
  return Number.isFinite(sinceMs) && uploadedMs >= sinceMs;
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

// 实际运行状态和正向证明由可信调用方提供，不能从环境开关推定已通过。
export function playbookEnabled(env) {
  return pricingSourceGuardEnabled(env) && env?.DSH_SALES_PLAYBOOK === '1';
}

export function playbookDistillEnabled(env, state) {
  return playbookEnabled(env) && env.DSH_SALES_PLAYBOOK_DISTILL === '1' &&
    state?.paused === false && state.sandbox === false &&
    [env.DSH_SALES_PAUSE_AI, env.DSH_SALES_SANDBOX_LOCAL, env.DSH_SALES_SANDBOX]
      .every(value => value === undefined || value === '0');
}

export function playbookSyncEnabled(env, state) {
  return playbookEnabled(env) && env.DSH_SALES_PLAYBOOK_SYNC === '1' &&
    state?.rootVerified === true && state.aclVerified === true && !state.playbookConflict;
}

export function playbookAutoPublishEnabled(env, proof) {
  return playbookEnabled(env) && env.DSH_SALES_PLAYBOOK_AUTO_PUBLISH === '1' &&
    proof?.governanceConfirmed === true && proof.methodVerified === true && proof.actionVerified === true &&
    proof.redactionVerified === true && proof.commercialTermsClear === true && proof.structureVerified === true;
}

export function playbookManualReviewsEnabled(env, state) {
  return playbookDistillEnabled(env, state) && env.DSH_SALES_PLAYBOOK_ALLOW_MANUAL_REVIEWS === '1' &&
    state.governanceConfirmed === true;
}

export function playbookRecallAllowed(env, personId) {
  if (!playbookEnabled(env) || typeof personId !== 'string' || !employeeId.test(personId)) return false;
  const list = env.DSH_SALES_PLAYBOOK_RECALL_EMPLOYEES;
  return list === undefined || (typeof list === 'string' && parseEmployeeAllowlist(list)?.has(personId) === true);
}

export function coachPlaybookEnabled(env, personId) {
  return playbookRecallAllowed(env, personId) && env.DSH_SALES_PLAYBOOK_COACH === '1';
}

export function reviewPlaybookEnabled(env, personId) {
  return playbookRecallAllowed(env, personId) && env.DSH_SALES_PLAYBOOK_REVIEW === '1';
}
