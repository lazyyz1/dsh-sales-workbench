import { createHash } from 'node:crypto';
import { coverageFor } from '../coverage.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const sources = ['acquisitions', 'communications', 'calls', 'deals'];

function sourceCoverage(board, tables, members, from) {
  // The daily preview publishes sale/payment coverage. The other counters
  // depend on local tables whose absence the board normally treats as empty.
  const preview = board.coverage.sources;
  const covered = source => source?.missing === false && (!source.start || source.start <= from);
  const intake = tables.has('intake_event_facts');
  const recordings = tables.has('phone_recordings');
  const calls = recordings && tables.has('transcript_materials') && tables.has('speaker_reviews');
  const screenshots = tables.has('confirmed_screenshot_batches');
  const sales = tables.has('documents') && covered(preview.sale);
  const payments = tables.has('documents') && covered(preview.payment);
  const queues = tables.has('unclaimed_wecom_accounts') && tables.has('wecom_account_profiles');
  const coverage = {
    acquisitions: !intake ? 'unavailable' : !queues || (preview.lead && !covered(preview.lead)) ? 'partial' : 'ok',
    communications: calls && screenshots && tables.has('evidence_messages') ? 'ok' : 'partial',
    calls: !recordings || !members.size ? 'unavailable' : calls ? 'ok' : 'partial',
    deals: sales && payments ? 'ok' : sales || payments ? 'partial' : 'unavailable',
  };
  return { coverage, sales, payments, screenshots, queues };
}

function breakdown(groupBy, context, board, members, salesByPerson, available) {
  const { coverage, screenshots } = available;
  const allowed = row => context.allowedPersonIds.has(row.personId);
  const added = row => coverage.acquisitions === 'ok' ? count(row.newCustomers) : null;
  const effective = row => coverage.communications === 'ok' ? count(row.effectiveComm) : null;
  if (groupBy === 'sales') {
    return board.bySales.filter(allowed).map(row => ({
      personId: row.personId, personName: typeof row.personName === 'string' ? row.personName : null,
      newCustomers: added(row), effectiveComm: effective(row),
      phoneCalls: coverage.calls === 'ok' ? count(members.get(row.personId)) : null,
      dealsConfirmed: available.sales ? count(salesByPerson.get(row.personId)) : null,
      uploadWeekDone: screenshots ? count(row.uploadWeekDone) : null, saPipeline: count(row.saPipeline),
    }));
  }
  if (groupBy === 'wecomAccount') {
    // Display names can be free text or even the raw account id. Only expose
    // a scoped pseudonym for accounts attached to an authorized current owner.
    return board.byWecomAccount.filter(row => allowed(row) && row.corpId && row.userId).map(row => ({
      accountRef: createHash('sha256').update(JSON.stringify([context.tenantKey, row.corpId, row.userId])).digest('hex'),
      personId: row.personId, newCustomers: added(row), effectiveComm: effective(row),
      uploadWeekDone: screenshots ? count(row.uploadWeekDone) : null, saPipeline: count(row.saPipeline),
    }));
  }
  return [];
}

export function project({ period, board, tables, salesByPerson }, context, args) {
  const data = {
    period: {
      range: args.range, from: period.from, to: period.to, datesCount: period.businessWindows.length,
      businessWindows: period.businessWindows.map(({ date, start, end }) => ({ date, start, end })),
    },
    flow: null, currentStock: null, customerPool: null, rollingWindows: null, acquisitions: null, breakdown: [],
  };
  const caveats = context.scopeLevel === 'TEAM'
    ? ['同一客户同一业务日可能跨组沟通，各组有效沟通数不可直接相加作为全公司总数。'] : [];
  if (!board?.v2Funnel) return { status: 'unavailable', coverage: coverageFor(sources), data, caveats };

  const members = new Map(board.members.filter(row => context.allowedPersonIds.has(row.personId))
    .map(row => [row.personId, row.businessActivity.phoneCalls]));
  const available = sourceCoverage(board, tables, members, period.from);
  const { coverage, screenshots } = available;
  const { v2Summary: summary, v2Funnel: funnel, acquisitions: acq } = board;
  const metric = id => count(board.metrics.find(row => row.metricId === id)?.value);
  const intake = value => coverage.acquisitions === 'ok' ? count(value) : null;
  data.flow = {
    newCustomers: intake(summary.newCustomers),
    effectiveComm: coverage.communications === 'ok' ? count(funnel.flow.find(row => row.key === 'effectiveComm')?.count) : null,
    phoneCalls: coverage.calls === 'ok' ? count([...members.values()].reduce((sum, n) => sum + n, 0)) : null,
    dealsConfirmed: available.sales ? metric('sales.funnel.sales') : null,
    paymentCount: available.payments ? metric('sales.funnel.payments') : null,
    deletedByCustomer: intake(summary.deletedByCustomer),
    singleDeleteRate: coverage.acquisitions === 'ok' && Number.isFinite(summary.singleDeleteRate) ? summary.singleDeleteRate : null,
  };
  const stage = key => count(funnel.stages.find(row => row.key === key)?.count);
  const sleeping = count(funnel.closed.sleeping), lost = count(funnel.closed.lost);
  data.currentStock = {
    held: count(acq.held),
    stageDistribution: {
      new: stage('new'), contacting: stage('contacting'), proposal: stage('proposal'),
      appointed: stage('appointed'), won: stage('won'), sleeping, lost,
    },
    closed: { sleeping, lost }, saPipeline: count(summary.saPipeline), saOverdue: count(summary.saOverdue),
  };
  if (board.customerPool && typeof board.customerPool === 'object') {
    const p = board.customerPool;
    data.customerPool = {
      total: count(p.total), activePool: count(p.activePool), historicalHold: count(p.historicalHold),
      unclaimedOrFormer: count(p.unclaimedOrFormer), uploadedTotal: count(p.uploadedTotal),
      unuploadedTotal: count(p.unuploadedTotal), uploadedActivePool: count(p.uploadedActivePool),
      unuploadedActivePool: count(p.unuploadedActivePool), waived: count(p.waived),
      explicitOverduePlans: count(p.explicitOverduePlans),
      uploadRate: Number.isFinite(p.uploadRate) ? p.uploadRate : null,
    };
  }
  data.rollingWindows = {
    uploadWeekDone: screenshots ? count(summary.uploadWeekDone) : null,
    screenshotSuggested7d: screenshots ? count(summary.uploadSuggested) : null,
  };
  if (context.scopeLevel === 'ALL') {
    data.acquisitions = {
      actual: intake(acq.actual), daily: intake(acq.daily), first: intake(acq.first), unknownFirst: intake(acq.unknownFirst),
      held: count(acq.held), unclaimedHeld: available.queues ? count(acq.unclaimedHeld) : null,
      takeoverHeld: tables.has('documents') ? count(acq.takeoverHeld) : null,
      conflictHeld: available.queues ? count(acq.conflictHeld) : null, pending: intake(acq.pending),
    };
  }
  data.breakdown = breakdown(args.groupBy, context, board, members, salesByPerson, available);
  return {
    status: Object.values(coverage).every(state => state === 'ok') ? 'ok' : 'partial',
    coverage, data, caveats,
  };
}
