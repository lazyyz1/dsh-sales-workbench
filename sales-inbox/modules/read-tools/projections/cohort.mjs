import { coverageFor } from '../coverage.mjs';

export function project(raw, context, args) {
  return {
    status: 'unavailable',
    coverage: coverageFor(['cohort', 'disposition']),
    data: context.scopeLevel === 'ALL' ? { companyCohort: null } : { teamCohort: null },
  };
}
