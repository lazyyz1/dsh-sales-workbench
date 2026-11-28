import { communicationSourcesByDate, communicationStatus } from './communication-review.mjs';
import { appointmentStatus } from './appointment-review.mjs';
import { diagnosisStatus } from './diagnosis-review.mjs';
import { createHash } from 'node:crypto';
import { funnelKinds } from './business-facts.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { summarizeConfirmedDeals } from './customer-deals.mjs';
import { projectionValue } from './store/projection.mjs';

const metrics = [
  { id: 'newLeads', label: '新增线索', detail: '按独立表单、线索池或渠道导入记录的发生时间计入。' },
  { id: 'wechatAdded', label: '成功加微', status: '可统计', detail: '使用企微外部联系人的实际添加时间。同一天同一负责人下，每张客户卡计一次。' },
  { id: 'conversation', label: '有效沟通', status: '证据核对', detail: '按实际业务日归属客户负责人，系统判定或人工确认有效后计入。' },
  { id: 'booking', label: '预约', status: '证据核对', detail: '有证据表明客户同意具体时间后，计入客户同意当天。' },
  { id: 'diagnosis', label: '实际完成诊断', status: '证据核对', detail: '核实诊断确实完成且有具体发现后，计入实际完成日。' },
  { id: 'sale', label: '成交', detail: '按已核验订单、合同或付款凭据确认的成交时间计入。' },
  { id: 'payment', label: '付款', detail: '按已核验的付款凭据计入，退款和撤销保留修订过程。' },
];

function reviewDays(reviews, appointments, diagnoses, dateFor, today) {
  return projectionValue([reviewDays, reviews, appointments, diagnoses, dateFor, today], () => {
    const days = new Map();
    for (const records of [reviews, appointments, diagnoses]) {
      for (const [key, value] of Object.entries(records || {})) {
        if (!value?.confirmation && !value?.businessEvents?.length) continue;
        const day = key.slice(0, 10);
        const id = key.slice(11);
        if (key[10] !== '|' || dateFor(day + 'T12:00:00+08:00') !== day || day > today) continue;
        if (!days.has(id)) days.set(id, new Set());
        days.get(id).add(day);
      }
    }
    return days;
  });
}

export function makePersonnelPreview(leads, people, { date, today, dateFor, reviewRecords, appointmentRecords, diagnosisRecords, readMessages, readRecordings,
  canReadLead = () => true, funnel = { histories: [], coverage: {} }, deals = [] }) {
  const entries = new Map(people.map(person => [person.id, {
    id: person.id, name: person.name, ...(person.status === 'disabled' && { status: 'disabled' }), wechatAdded: 0, communicationPending: 0, communicationConfirmed: 0,
    appointmentPending: 0, appointmentConfirmed: 0,
    diagnosisPending: 0, diagnosisConfirmed: 0, reviewNeeded: 0, unknownAddedDates: false,
    newLeads: 0, sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0, refunds: 0,
  }]));
  const versions = new Map(people.map(person => [person.id, []]));
  const systemCustomers = new Map();
  const ownerOf = fact => fact?.businessOwner ?? (fact?.by === 'system' ? null : fact?.by);
  const trackVersion = fact => {
    if (fact?.eventId) versions.get(ownerOf(fact))?.push([fact.eventId, fact.revision]);
    if (fact?.confirmed && fact.by === 'system' && entries.has(fact.businessOwner)) {
      const customers = systemCustomers.get(fact.businessOwner) || new Set();
      customers.add(fact.customerId);
      systemCustomers.set(fact.businessOwner, customers);
    }
  };
  const coverage = Object.fromEntries(Object.keys(funnelKinds).map(kind => {
    const start = funnel.coverage[kind]?.start ?? null;
    return [kind, { start, missing: kind !== 'sale' && kind !== 'payment' && (!start || date < start) }];
  }));
  const funnelForDay = metrics.map(metric => {
    const kind = metric.id === 'newLeads' ? 'lead' : metric.id;
    // 成交、付款改由「成交记录」统计：AI 发现、销售确认，或销售直接登记
    if (kind === 'sale' || kind === 'payment') return { ...metric, status: '可统计',
      detail: kind === 'sale' ? '销售确认的成交（AI 从聊天里发现后确认，或在客户详情里登记），按成交日期计入。' : '成交时填了收款金额的，按成交日期计入。' };
    if (!Object.hasOwn(coverage, kind)) return metric;
    const { missing, start } = coverage[kind];
    return { ...metric, status: missing ? '缺来源' : '可统计', detail: metric.detail +
      (start ? ' 来源覆盖自 ' + start + ' 起。' : ' 来源覆盖起始日尚未登记。') };
  });
  const allDates = new Set();
  const dealKinds = new Set(['sale', 'payment']);
  const events = funnel.histories.map(history => history.at(-1)).filter(fact => fact && !dealKinds.has(fact.kind));
  const includedIds = new Set(leads.map(lead => lead.id));
  const cohort = new Map();
  for (const history of funnel.histories) {
    const fact = history.at(-1);
    if (!fact) continue;
    const entry = entries.get(fact.businessOwner);
    if (!entry || (fact.customerId && !includedIds.has(fact.customerId))) continue;
    const adjustmentDate = fact.adjustmentAt && dateFor(fact.adjustmentAt);
    if (fact.status === 'refunded' && adjustmentDate === date) entry.refunds += 1;
    if (dealKinds.has(fact.kind)) continue;
    if (fact.businessDate <= today) allDates.add(fact.businessDate);
    if (adjustmentDate && adjustmentDate <= today) allDates.add(adjustmentDate);
    if (history.some(revision => revision.businessDate === date || (revision.adjustmentAt && dateFor(revision.adjustmentAt) === date))) {
      trackVersion(fact);
    }
    if (fact.businessDate !== date || fact.status === 'revoked') continue;
    entry[funnelKinds[fact.kind]] += 1;
    if (fact.kind === 'lead') cohort.set(fact.eventId, { fact, added: false, communication: false, appointment: false, diagnosis: false,
      sale: false, payment: false });
  }
  const visibleDeals = (deals || []).filter(deal => entries.has(deal.ownerId) && deal.date <= today);
  const dealsToday = visibleDeals.filter(deal => deal.date === date);
  const byOwner = Map.groupBy(dealsToday, deal => deal.ownerId);
  for (const deal of visibleDeals) allDates.add(deal.date);
  for (const [id, entry] of entries) {
    const { count, payments, amount, paid } = summarizeConfirmedDeals(byOwner.get(id) || []);
    Object.assign(entry, { sales: count, payments, saleAmount: amount, paymentAmount: paid });
  }
  const confirmedByCustomer = Map.groupBy(visibleDeals.filter(deal => deal.status === 'confirmed'), deal => deal.customerId);
  for (const row of cohort.values()) {
    const related = (confirmedByCustomer.get(row.fact.customerId) || [])
      .filter(deal => deal.ownerId === row.fact.businessOwner && deal.date >= row.fact.businessDate);
    row.sale = related.length > 0;
    row.payment = related.some(deal => deal.paid > 0);
  }
  for (const event of events) {
    const row = cohort.get(event.leadEventId);
    if (row && event.businessDate <= today && Date.parse(event.occurredAt) >= Date.parse(row.fact.occurredAt) && event.status === 'confirmed') {
      row[event.kind] = true;
    }
  }
  const linked = Map.groupBy(events.filter(fact => fact.kind === 'lead' && fact.customerId &&
    fact.status === 'confirmed' && fact.businessDate <= today), fact => fact.customerId);
  const seen = new Set();
  const reviews = [];
  const appointments = [];
  const diagnoses = [];
  const storedDays = reviewDays(reviewRecords, appointmentRecords, diagnosisRecords, dateFor, today);
  for (const lead of leads) {
    const entry = entries.get(lead.owner?.id);
    if (seen.has(lead.id)) continue;
    seen.add(lead.id);
    const mayRead = Boolean(entry && canReadLead(lead));
    const leadEvents = linked.get(lead.id) ?? [];
    const cohortRow = leadEvents.length === 1 && cohort.get(leadEvents[0].eventId);
    if (lead.wecom) {
      const addedAt = lead.enteredAt ? dateFor(lead.enteredAt) : '';
      const initial = entries.get(businessOwnerAt(lead, lead.enteredAt));
      if (!addedAt && entry) entry.unknownAddedDates = true;
      if (initial && addedAt && addedAt <= today) allDates.add(addedAt);
      if (initial && addedAt === date) initial.wechatAdded += 1;
      if (cohortRow && addedAt && addedAt <= today && Date.parse(lead.enteredAt) >= Date.parse(cohortRow.fact.occurredAt)) cohortRow.added = true;
    }
    const dayKey = date + '|' + lead.id;
    const storedForLead = [reviewRecords, appointmentRecords, diagnosisRecords].map(records => records?.[dayKey]);
    const historical = storedForLead.some(record => {
      const last = record?.businessEvents?.at(-1) ?? record?.confirmation;
      return entries.has(last?.businessOwner ?? last?.by);
    });
    if (!mayRead && !historical && !cohortRow) continue;
    const evidence = communicationSourcesByDate(lead, dateFor, readMessages, readRecordings);
    if (mayRead) for (const day of evidence.keys()) if (day <= today) allDates.add(day);
    for (const day of storedDays.get(lead.id) || []) {
      if (mayRead || [reviewRecords, appointmentRecords, diagnosisRecords].some(records => {
        const record = records?.[day + '|' + lead.id];
        const last = record?.businessEvents?.at(-1) ?? record?.confirmation;
        return entries.has(last?.businessOwner ?? last?.by);
      })) allDates.add(day);
    }
    const sources = evidence.get(date) || [];
    const status = communicationStatus(lead, date, sources, reviewRecords);
    const credited = confirmation => entries.get(ownerOf(confirmation));
    const trackReview = state => {
      if (!state.stale && !state.legacyIncomplete) return;
      const owner = ownerOf(state.confirmation);
      const target = owner ? entries.get(owner) : mayRead ? entry : null;
      if (target) target.reviewNeeded++;
    };
    const communicationEntry = credited(status.confirmation);
    trackVersion(status.factHistory.at(-1));
    const communicationPending = reviewRecords && !status.confirmation && !status.revokedByOwner &&
      !status.legacyIncomplete && Boolean(sources.length);
    if (mayRead && communicationPending) entry.communicationPending += 1;
    if (communicationEntry && status.confirmation?.decision === 'effective') communicationEntry.communicationConfirmed += 1;
    trackReview(status);
    if (mayRead && reviewRecords && (sources.length || status.factHistory.length || status.legacyIncomplete)) reviews.push({
      id: lead.id, name: lead.name, owner: lead.owner, sourceCount: sources.length, ...status,
      needsConfirmation: communicationPending || status.stale || status.legacyIncomplete,
    });
    if (appointmentRecords) {
      const appointment = appointmentStatus(lead, date, evidence, appointmentRecords);
      if (appointment) {
        const target = credited(appointment.confirmation);
        trackVersion(appointment.factHistory.at(-1));
        const draft = appointment.suggestion;
        const pending = !appointment.confirmation && !appointment.revokedByOwner && !appointment.legacyIncomplete &&
          Boolean(appointment.sourceCount && (draft?.status !== 'none' || (draft.unified && draft.confidence !== 'high')));
        if (target && appointment.confirmation && appointment.confirmation.decision !== 'none') target.appointmentConfirmed += 1;
        if (mayRead && pending) entry.appointmentPending += 1;
        trackReview(appointment);
        if (mayRead && (appointment.suggestion || appointment.sourceCount || appointment.factHistory.length || appointment.legacyIncomplete)) {
          appointments.push({ id: lead.id, name: lead.name, owner: lead.owner, ...appointment,
            needsConfirmation: pending || appointment.stale || appointment.legacyIncomplete });
        }
      }
    }
    if (diagnosisRecords) {
      const diagnosis = diagnosisStatus(lead, date, sources, diagnosisRecords);
      if (diagnosis) {
        const target = credited(diagnosis.confirmation);
        trackVersion(diagnosis.factHistory.at(-1));
        const draft = diagnosis.suggestion;
        const pending = !diagnosis.confirmation && !diagnosis.revokedByOwner && !diagnosis.legacyIncomplete &&
          Boolean(diagnosis.sourceCount && (!['scheduled', 'none'].includes(draft?.status) ||
            (draft.unified && draft.confidence !== 'high')));
        if (target && diagnosis.confirmation && diagnosis.confirmation.decision !== 'none') target.diagnosisConfirmed += 1;
        if (mayRead && pending) entry.diagnosisPending += 1;
        trackReview(diagnosis);
        if (mayRead && (diagnosis.suggestion || diagnosis.candidate || diagnosis.factHistory.length || diagnosis.legacyIncomplete)) {
          diagnoses.push({ id: lead.id, name: lead.name, owner: lead.owner, ...diagnosis,
            needsConfirmation: pending || diagnosis.stale || diagnosis.legacyIncomplete });
        }
      }
    }
    if (cohortRow) {
      for (const [kind, records] of Object.entries({ communication: reviewRecords, appointment: appointmentRecords, diagnosis: diagnosisRecords })) {
        cohortRow[kind] = [...(storedDays.get(lead.id) || [])].some(day => {
          const record = records?.[day + '|' + lead.id];
          const fact = record?.businessEvents?.at(-1) ?? record?.confirmation;
          return fact && fact.confirmed !== false && fact.decision !== 'none' &&
            Date.parse(fact.occurredAt ?? fact.acceptedAt) >= Date.parse(cohortRow.fact.occurredAt);
        });
      }
    }
  }
  const rows = [...entries.values()];
  const sumKeys = ['wechatAdded', 'communicationPending', 'communicationConfirmed', 'appointmentPending', 'appointmentConfirmed',
    'diagnosisPending', 'diagnosisConfirmed', 'newLeads', 'sales', 'payments', 'refunds'];
  const totals = Object.fromEntries(sumKeys.map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  const dealTotals = summarizeConfirmedDeals(dealsToday);
  totals.saleAmount = dealTotals.amount;
  totals.paymentAmount = dealTotals.paid;
  for (const row of rows) {
    row.coverage = coverage;
    row.factCount = versions.get(row.id).length;
    row.factVersion = createHash('sha256').update(JSON.stringify(versions.get(row.id).sort())).digest('hex');
  }
  const cohortStages = ['added', 'communication', 'appointment', 'diagnosis', 'sale', 'payment'];
  const leadCohort = { size: cohort.size };
  let converted = [...cohort.values()];
  for (const stage of cohortStages) {
    converted = converted.filter(row => row[stage]);
    leadCohort[stage] = converted.length;
  }
  return { date, today, metrics: funnelForDay, rows, totals, coverage, leadCohort, reviews, appointments, diagnoses,
    systemCustomers, availableDates: [...allDates].sort().reverse() };
}
