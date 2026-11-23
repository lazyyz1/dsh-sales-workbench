import { communicationSourcesByDate, communicationStatus } from './communication-review.mjs';
import { appointmentStatus } from './appointment-review.mjs';
import { diagnosisStatus } from './diagnosis-review.mjs';

const metrics = [
  { id: 'newLeads', label: '新增线索', status: '缺来源', detail: '需要独立的线索进入时间。目前的企微进入时间对应加微，无法还原加微前的线索。' },
  { id: 'wechatAdded', label: '成功加微', status: '可统计', detail: '使用企微外部联系人的实际添加时间。同一天同一负责人下，每张客户卡计一次。' },
  { id: 'conversation', label: '有效沟通', status: '人工确认', detail: '按沟通实际发生日期归属到客户负责人。AI 核对当天记录，负责人确认为有效后计入。' },
  { id: 'booking', label: '预约', status: '人工确认', detail: '客户同意具体日期和时间后，由负责人确认。计入客户同意那天；实际完成诊断另计。' },
  { id: 'diagnosis', label: '实际完成诊断', status: '人工确认', detail: '根据实际完成日的诊断记录和诊断结果核对，经负责人确认后计入。补录日期和预约日期分别记录。' },
  { id: 'sale', label: '成交', status: '缺来源', detail: '需要已确认的成交记录及成交时间，例如已核实的订单或付款记录。' },
];

export function makePersonnelPreview(leads, people, { date, today, dateFor, reviewRecords, appointmentRecords, diagnosisRecords, readMessages }) {
  const entries = new Map(people.map(person => [person.id, {
    id: person.id, name: person.name, wechatAdded: 0, communicationPending: 0, communicationConfirmed: 0,
    appointmentPending: 0, appointmentConfirmed: 0,
    diagnosisPending: 0, diagnosisConfirmed: 0, reviewNeeded: 0, unknownAddedDates: false,
  }]));
  const allDates = new Set();
  const seen = new Set();
  const reviews = [];
  const appointments = [];
  const diagnoses = [];
  const storedDays = new Map();
  for (const records of [reviewRecords, appointmentRecords, diagnosisRecords]) {
    for (const [key, value] of Object.entries(records || {})) {
      if (!value?.confirmation && !value?.businessEvents?.length) continue;
      const day = key.slice(0, 10);
      const id = key.slice(11);
      if (key[10] !== '|' || dateFor(day + 'T12:00:00+08:00') !== day || day > today) continue;
      if (!storedDays.has(id)) storedDays.set(id, new Set());
      storedDays.get(id).add(day);
    }
  }
  for (const lead of leads) {
    const entry = entries.get(lead.owner?.id);
    if (!entry || seen.has(lead.id)) continue;
    seen.add(lead.id);
    if (lead.wecom) {
      const addedAt = lead.enteredAt ? dateFor(lead.enteredAt) : '';
      if (!addedAt) entry.unknownAddedDates = true;
      if (addedAt && addedAt <= today) allDates.add(addedAt);
      if (addedAt === date) entry.wechatAdded += 1;
    }
    const evidence = communicationSourcesByDate(lead, dateFor, readMessages);
    for (const day of evidence.keys()) if (day <= today) allDates.add(day);
    for (const day of storedDays.get(lead.id) || []) allDates.add(day);
    const sources = evidence.get(date) || [];
    const status = communicationStatus(lead, date, sources, reviewRecords);
    const credited = confirmation => confirmation?.businessOwner || confirmation?.by
      ? entries.get(confirmation.businessOwner || confirmation.by) : entry;
    const communicationEntry = credited(status.confirmation);
    if (!status.confirmation && (sources.length || status.legacyIncomplete)) entry.communicationPending += 1;
    else if (communicationEntry && status.confirmation?.decision === 'effective') communicationEntry.communicationConfirmed += 1;
    if (communicationEntry && (status.stale || status.legacyIncomplete)) communicationEntry.reviewNeeded += 1;
    if (reviewRecords && (sources.length || status.factHistory.length || status.legacyIncomplete)) reviews.push({
      id: lead.id, name: lead.name, owner: lead.owner, sourceCount: sources.length, ...status,
    });
    if (appointmentRecords) {
      const appointment = appointmentStatus(lead, date, evidence, appointmentRecords);
      if (appointment) {
        const target = credited(appointment.confirmation);
        if (appointment.confirmation) { if (target) target.appointmentConfirmed += 1; }
        else if (appointment.legacyIncomplete || (appointment.sourceCount && appointment.suggestion?.status !== 'none')) entry.appointmentPending += 1;
        if (target && (appointment.stale || appointment.legacyIncomplete)) target.reviewNeeded += 1;
        appointments.push({ id: lead.id, name: lead.name, owner: lead.owner, ...appointment });
      }
    }
    if (diagnosisRecords) {
      const diagnosis = diagnosisStatus(lead, date, sources, diagnosisRecords);
      if (diagnosis) {
        const target = credited(diagnosis.confirmation);
        if (diagnosis.confirmation) { if (target) target.diagnosisConfirmed += 1; }
        else if (diagnosis.legacyIncomplete || (diagnosis.sourceCount && !['scheduled', 'none'].includes(diagnosis.suggestion?.status))) entry.diagnosisPending += 1;
        if (target && (diagnosis.stale || diagnosis.legacyIncomplete)) target.reviewNeeded += 1;
        diagnoses.push({ id: lead.id, name: lead.name, owner: lead.owner, ...diagnosis });
      }
    }
  }
  const rows = [...entries.values()];
  const totals = rows.reduce((total, row) => ({
    wechatAdded: total.wechatAdded + row.wechatAdded,
    communicationPending: total.communicationPending + row.communicationPending,
    communicationConfirmed: total.communicationConfirmed + row.communicationConfirmed,
    appointmentPending: total.appointmentPending + row.appointmentPending,
    appointmentConfirmed: total.appointmentConfirmed + row.appointmentConfirmed,
    diagnosisPending: total.diagnosisPending + row.diagnosisPending,
    diagnosisConfirmed: total.diagnosisConfirmed + row.diagnosisConfirmed,
  }), { wechatAdded: 0, communicationPending: 0, communicationConfirmed: 0, appointmentPending: 0, appointmentConfirmed: 0,
    diagnosisPending: 0, diagnosisConfirmed: 0 });
  return { date, today, metrics, rows, totals, reviews, appointments, diagnoses, availableDates: [...allDates].sort().reverse() };
}
