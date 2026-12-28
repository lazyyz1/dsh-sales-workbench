import { coverageFor } from '../coverage.mjs';

export function project(raw, context, args) {
  const include = key => !args.categories || args.categories.includes(key);
  const data = {};
  const coverage = {};
  if (include('materialPending')) {
    data.materialPending = null;
    Object.assign(coverage, coverageFor(['materials', 'callSlots', 'gradeBlockingLongAudio']));
  }
  if (include('scheduledPlans')) {
    data.scheduledPlans = null;
    coverage.plans = 'unavailable';
  }
  if (include('cohortReview')) {
    data.cohortReview = null;
    coverage.cohort = raw.cohortAllowed ? 'unavailable' : 'disabled';
  }
  if (context.scopeLevel === 'ALL' && include('ownershipAndIntake')) {
    data.ownershipAndIntake = null;
    coverage.ownership = 'unavailable';
  }
  if (include('complianceAndRisk')) {
    data.complianceAndRisk = null;
    coverage.compliance = 'unavailable';
  }
  return { status: 'unavailable', coverage, data };
}
