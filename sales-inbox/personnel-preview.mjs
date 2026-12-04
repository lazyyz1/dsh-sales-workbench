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
        if (!value?.confirmation && !value?.businessEvents?.length && !value?.suggestion) continue;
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

const positiveReview = { communication: 'effective', appointment: 'ready', diagnosis: 'completed' };

// 日报直接采用与当前证据版本一致的正向结论。人工改判、撤销和旧人工记录优先。
function reportFact(kind, state, lead) {
  if (!state) return null;
  const { confirmation, revokedByOwner, legacyIncomplete, suggestion } = state;
  const confirmed = confirmation && (kind === 'communication' ? confirmation.decision === 'effective' : confirmation.decision !== 'none');
  if (revokedByOwner || legacyIncomplete || (confirmation && confirmation.by !== 'system') || !suggestion) {
    return confirmed ? confirmation : null;
  }
  if (suggestion.status !== positiveReview[kind] || !suggestion.evidence?.length) return null;
  if (confirmed) return confirmation;
  const occurredAt = kind === 'appointment' ? suggestion.acceptedAt :
    kind === 'diagnosis' ? suggestion.evidence[0].at : suggestion.evidence.at(-1).at;
  return { by: 'system', businessOwner: businessOwnerAt(lead, occurredAt), occurredAt };
}

export function makePersonnelPreview(leads, people, { date, today, dateFor, reviewRecords, appointmentRecords, diagnosisRecords, readMessages, readRecordings,
  canReadLead = () => true, funnel = { histories: [], coverage: {} }, deals = [] }) {
  const entries = new Map(people.map(person => [person.id, {
    id: person.id, name: person.name, ...(person.status === 'disabled' && { status: 'disabled' }), wechatAdded: 0, communicationPending: 0, communicationConfirmed: 0,
    appointmentPending: 0, appointmentConfirmed: 0,
    diagnosisPending: 0, diagnosisConfirmed: 0, reviewNeeded: 0, unknownAddedDates: false,
    communicationAiRecognized: 0, appointmentAiRecognized: 0, diagnosisAiRecognized: 0, aiRecognized: 0,
    newLeads: 0, sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0, refunds: 0,
  }]));
  const versions = new Map(people.map(person => [person.id, []]));
  const systemCustomers = new Map();
  const ownerOf = fact => fact?.businessOwner ?? (fact?.by === 'system' ? null : fact?.by);
  const trackVersion = fact => {
    if (fact?.eventId) versions.get(ownerOf(fact))?.push([fact.eventId, fact.revision]);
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
    const belongsToRoster = record => {
      const last = record?.businessEvents?.at(-1) ?? record?.confirmation;
      if (entries.has(last?.businessOwner ?? last?.by)) return true;
      return record?.suggestion?.evidence?.some(source => entries.has(businessOwnerAt(lead, source.at)));
    };
    for (const day of storedDays.get(lead.id) || []) {
      if (mayRead || [reviewRecords, appointmentRecords, diagnosisRecords].some(records =>
        belongsToRoster(records?.[day + '|' + lead.id]))) allDates.add(day);
    }
    if (!mayRead && !storedForLead.some(belongsToRoster) && !cohortRow) continue;
    const evidence = communicationSourcesByDate(lead, dateFor, readMessages, readRecordings);
    if (mayRead) for (const day of evidence.keys()) if (day <= today) allDates.add(day);
    const sources = evidence.get(date) || [];
    const statusFor = (kind, day) => {
      if (kind === 'appointment') return appointmentStatus(lead, day, evidence, appointmentRecords);
      const daySources = evidence.get(day) || [];
      return kind === 'communication' ? communicationStatus(lead, day, daySources, reviewRecords)
        : diagnosisStatus(lead, day, daySources, diagnosisRecords);
    };
    for (const [kind, records, cards] of [
      ['communication', reviewRecords, reviews], ['appointment', appointmentRecords, appointments], ['diagnosis', diagnosisRecords, diagnoses],
    ]) {
      if (!records) continue;
      const state = statusFor(kind, date);
      if (!state) continue;
      trackVersion(state.factHistory.at(-1));
      const fact = reportFact(kind, state, lead);
      const target = entries.get(ownerOf(fact));
      const aiRecognized = fact?.by === 'system';
      if (target) {
        target[kind + 'Confirmed']++;
        if (aiRecognized) {
          target[kind + 'AiRecognized']++;
          target.aiRecognized++;
          const customers = systemCustomers.get(target.id) || new Set();
          customers.add(lead.id);
          systemCustomers.set(target.id, customers);
        }
      }
      const sourceCount = state.sourceCount ?? sources.length;
      const uncertain = !state.confirmation && !state.revokedByOwner && !state.legacyIncomplete &&
        !aiRecognized && sourceCount > 0 && !['none', 'scheduled'].includes(state.suggestion?.status);
      if (mayRead && uncertain) entry[kind + 'Pending']++;
      if (state.stale || state.legacyIncomplete) {
        const owner = ownerOf(state.confirmation);
        const reviewOwner = owner ? entries.get(owner) : mayRead ? entry : null;
        if (reviewOwner) reviewOwner.reviewNeeded++;
      }
      if (mayRead && (state.suggestion || sourceCount || state.factHistory.length || state.legacyIncomplete)) {
        cards.push({ id: lead.id, name: lead.name, owner: lead.owner, ...state, sourceCount, aiRecognized,
          ...(aiRecognized && !state.confirmation && { sourceLabel: 'AI 识别' }),
          needsConfirmation: uncertain || state.stale || state.legacyIncomplete });
      }
    }
    if (cohortRow) {
      for (const [kind, records] of Object.entries({ communication: reviewRecords, appointment: appointmentRecords, diagnosis: diagnosisRecords })) {
        cohortRow[kind] = [...(storedDays.get(lead.id) || [])].some(day => {
          const record = records?.[day + '|' + lead.id];
          const fact = record && reportFact(kind, statusFor(kind, day), lead);
          return fact &&
            Date.parse(fact.occurredAt ?? fact.acceptedAt) >= Date.parse(cohortRow.fact.occurredAt);
        });
      }
    }
  }
  const rows = [...entries.values()];
  const sumKeys = ['wechatAdded', 'communicationPending', 'communicationConfirmed', 'appointmentPending', 'appointmentConfirmed',
    'diagnosisPending', 'diagnosisConfirmed', 'communicationAiRecognized', 'appointmentAiRecognized', 'diagnosisAiRecognized',
    'aiRecognized', 'newLeads', 'sales', 'payments', 'refunds'];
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
