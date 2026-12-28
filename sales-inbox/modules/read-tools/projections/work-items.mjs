const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const coverageState = value => ['ok','partial','disabled'].includes(value) ? value : 'unavailable';
const materials = row => ({
  pendingScreenshots:count(row.pendingScreenshots),
  highRiskScreenshots:count(row.highRiskScreenshots),
  recognizingScreenshots:count(row.recognizingScreenshots),
  multiSpeakerAudioReviews:count(row.multiSpeakerAudioReviews),
  mdPrimarySpeakerReviews:count(row.mdPrimarySpeakerReviews),
  pendingCallSlots:null,
  gradeBlockingLongAudioReviews:null,
});
const plans = row => ({
  overduePlans:count(row.overduePlans),
  dueTodayPlans:count(row.dueTodayPlans),
});
const ownership = row => ({
  takeoverHeld:count(row.takeoverHeld),
  unclaimedHeld:count(row.unclaimedHeld),
  conflictHeld:count(row.conflictHeld),
  pendingAcquisitions:count(row.pendingAcquisitions),
});
const compliance = row => ({
  redlineOpen:count(row.redlineOpen),
  p0RedlineOpen:count(row.p0RedlineOpen),
  riskyWecomAccounts:count(row.riskyWecomAccounts),
});

function aggregate(states) {
  if (states.every(state => state === 'ok')) return 'ok';
  return states.some(state => state === 'ok' || state === 'partial') ? 'partial' : 'unavailable';
}

export function project(raw, context, args) {
  const data = {}, coverage = {};
  const include = key => (!args.categories || args.categories.includes(key)) && Object.hasOwn(raw, key);
  const bySales = args.groupBy === 'sales'
    ? [...context.allowedPersonIds].map(personId => ({ personId })) : [];
  function category(key, projectRow) {
    const source = raw[key];
    data[key] = source ? projectRow(source) : null;
    for (const row of bySales) {
      const values = source?.bySales?.get(row.personId);
      row[key] = values ? projectRow(values) : null;
    }
  }
  if (include('materialPending')) {
    category('materialPending', materials);
    const m = data.materialPending;
    coverage.materials = aggregate([m.pendingScreenshots,m.highRiskScreenshots,m.recognizingScreenshots,
      m.multiSpeakerAudioReviews,m.mdPrimarySpeakerReviews].map(v => v === null ? 'unavailable' : 'ok'));
    coverage.callSlots = coverage.gradeBlockingLongAudio = 'unavailable';
  }
  if (include('scheduledPlans')) {
    category('scheduledPlans', plans);
    coverage.plans = data.scheduledPlans ? 'ok' : 'unavailable';
  }
  if (include('cohortReview')) {
    category('cohortReview', row => ({
      businessDate:context.businessDate, status:coverageState(row.status),
      actionableCount:row.status === 'ok' ? count(row.actionableCount) : null,
      waivedCount:row.status === 'ok' ? count(row.waivedCount) : null,
    }));
    coverage.cohort = data.cohortReview?.status ?? 'disabled';
  }
  if (context.scopeLevel === 'ALL' && include('ownershipAndIntake')) {
    data.ownershipAndIntake = raw.ownershipAndIntake ? ownership(raw.ownershipAndIntake) : null;
    coverage.ownership = data.ownershipAndIntake ? 'ok' : 'unavailable';
  }
  if (include('complianceAndRisk')) {
    category('complianceAndRisk', compliance);
    coverage.compliance = coverageState(raw.complianceAndRisk.compliance);
    coverage.accountHealth = coverageState(raw.complianceAndRisk.accountHealth);
  }
  if (bySales.length && Object.keys(data).some(key => key !== 'ownershipAndIntake')) data.bySales = bySales;
  return { status:aggregate(Object.values(coverage)), coverage, data };
}
