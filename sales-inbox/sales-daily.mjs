import { createHash, randomUUID } from 'node:crypto';
import { GradeSuggestionError, intentRulesVersion, manualGradeLocked } from './sales-grading.mjs';
import { makePersonnelPreview } from './personnel-preview.mjs';
import { CommunicationReviewError } from './communication-review.mjs';
import { AppointmentReviewError } from './appointment-review.mjs';
import { DiagnosisReviewError } from './diagnosis-review.mjs';
import { CustomerMasterError, isMasterCustomer } from './customer-master.mjs';
import { DossierError } from './customer-dossier.mjs';
import { DailyUploadError } from './daily-upload.mjs';
import { CustomerAnalysisError } from './customer-analysis.mjs';
import { customerLifecycle, manualQueueStates, queueLabels } from './customer-lifecycle.mjs';

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
});
export const businessDayStart = value => Date.parse(businessDate(value) + 'T00:00:00+08:00');
const grades = ['S', 'A', 'B', 'C'];
const channels = new Set(['企微', '电话', '其他']);
const clean = value => typeof value === 'string' ? value.trim() : '';
const isBackfill = event => event.type === 'follow' && event.recordedBy && event.recordedAt && event.occurredAt;
export const mayEditCustomer = (lead, actor) => Boolean(actor && actor !== 'manager' && lead.owner?.id === actor);

function backfillId(event) {
  if (event.id) return event.id;
  // Identify older backfills without writing to the lead when its card is opened.
  const fields = [event.recordedBy, event.recordedAt, event.employeeId, event.occurredAt, event.channel, event.text];
  return 'backfill-' + createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export function withBackfillIds(lead) {
  if (!lead?.events?.some(event => isBackfill(event) && !event.id)) return lead;
  return {
    ...lead,
    events: lead.events.map(event => isBackfill(event) && !event.id ? { ...event, id: backfillId(event) } : event),
  };
}

export function salesCustomerCard(lead, facts, actor) {
  if (!lead) return lead;
  const chatFacts = facts && typeof facts === 'object' ? facts : null;
  const firstOutgoingAt = chatFacts?.firstOutgoingAt || (typeof facts === 'string' ? facts : '');
  const { queueStatus, stage, activePlan, rawPlan, isClosed } = customerLifecycle(lead, firstOutgoingAt);
  return { ...withBackfillIds(lead), queueStatus, stage, ...activePlan,
    ...(isClosed && (rawPlan.nextAt || rawPlan.nextStep) ? { closedLegacyPlan: rawPlan } : {}),
    ...(actor ? { capabilities: { edit: mayEditCustomer(lead, actor) } } : {}),
    ...(chatFacts ? { chatFacts } : {}) };
}

export function businessDate(value) {
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? dayFormat.format(at) : '';
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return businessDate(value + 'T00:00:00+08:00') === value;
}

class DailyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function makeDailyReport(leads, people, at = new Date().toISOString(), readMessages, systemCustomers) {
  const date = businessDate(at);
  const byId = new Map(people.map(person => [person.id, {
    id: person.id, name: person.name, newCustomers: 0, chat: new Set(), manual: new Set(), calls: new Set(),
    automatic: new Set(systemCustomers?.get(person.id)),
    followEvents: 0, due: 0, overdue: 0,
  }]));
  const allFollowed = new Set();
  const allChat = new Set();
  const allManual = new Set();
  const pending = [];
  const idsByName = new Map();
  for (const person of people) idsByName.set(person.name, idsByName.has(person.name) ? null : person.id);

  for (const lead of leads) {
    const owner = byId.get(lead.owner?.id);
    const initial = byId.get(lead.initialOwnerId ?? lead.owner?.id);
    if (initial && lead.enteredAt && businessDate(lead.enteredAt) === date) {
      initial.newCustomers += 1;
      initial.automatic.add(lead.id);
    }
    const handoffs = (lead.events || []).filter(event => event.type === 'handoff' && event.fromOwner?.id &&
      Number.isFinite(Date.parse(event.at))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    for (const message of readMessages?.(lead) ?? lead.profile?.chats ?? []) {
      if ((message.direction !== 'outgoing' && message.from !== '我') || businessDate(message.at) !== date) continue;
      let senderId = message.senderOwnerId;
      if (!senderId) {
        senderId = lead.owner?.id;
        for (const event of handoffs) {
          if (Date.parse(message.at) >= Date.parse(event.at)) break;
          senderId = event.fromOwner.id;
        }
      }
      const sender = byId.get(senderId);
      if (!sender) continue;
      sender.chat.add(lead.id);
      sender.automatic.add(lead.id);
      allChat.add(lead.id);
      allFollowed.add(lead.id);
    }
    for (const event of lead.events || []) {
      if (event.type !== 'follow' || event.revokedAt || event.actor === '企微归档' || (event.channel && !channels.has(event.channel)) ||
          businessDate(event.occurredAt || event.at) !== date) continue;
      const actor = byId.get(event.employeeId ?? idsByName.get(event.actor));
      if (!actor) continue;
      actor.manual.add(lead.id);
      actor.followEvents += 1;
      allManual.add(lead.id);
      allFollowed.add(lead.id);
      if (event.channel === '电话') actor.calls.add(lead.id);
    }
    const { activePlan } = customerLifecycle(lead);
    if (!owner || !validDate(activePlan.nextAt) || activePlan.nextAt > date) continue;
    const overdue = activePlan.nextAt < date;
    owner[overdue ? 'overdue' : 'due'] += 1;
    pending.push({
      id: lead.id, name: lead.name, owner: owner.name, grade: lead.grade || '', nextStep: activePlan.nextStep || '待补充下一步',
      nextAt: activePlan.nextAt, overdue,
    });
  }
  pending.sort((a, b) => (grades.includes(a.grade) ? grades.indexOf(a.grade) : 4) -
    (grades.includes(b.grade) ? grades.indexOf(b.grade) : 4) || a.nextAt.localeCompare(b.nextAt));

  const rows = Array.from(byId.values(), ({ chat, manual, calls, automatic, ...row }) => ({
    ...row, followed: new Set([...chat, ...manual]).size, chatFollowed: chat.size, manualFollowed: manual.size,
    phoneCustomers: calls.size, automaticallyCounted: automatic.size,
  }));

  return {
    date, at, rows, pending,
    total: {
      followed: allFollowed.size,
      chatFollowed: allChat.size, manualFollowed: allManual.size,
      followEvents: rows.reduce((total, row) => total + row.followEvents, 0),
      pending: pending.length,
    },
  };
}

export function createSalesDaily({ loadLeads, saveLeads, peopleFor, gradeSuggestions, communicationReviews, readMessages,
  projectCustomer = (lead, actor) => salesCustomerCard(lead, null, actor),
  appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers, queueDossier = () => {},
  includeLead = () => true, leadBusy = () => false }) {
  function masterLead(actor, id) {
    if (!customerMaster) throw new DailyError(404, '客户主表尚未连接');
    const lead = loadLeads().find(item => item.id === id);
    if (!isMasterCustomer(lead)) throw new DailyError(404, '找不到这张客户卡');
    return checkLead(lead, actor);
  }

  function checkLead(lead, actor) {
    if (!lead || !includeLead(lead) || (actor !== 'manager' && lead.owner?.id !== actor)) {
      throw new DailyError(404, '在当前身份下找不到这张客户卡');
    }
    return lead;
  }

  function mutate(lead, body, actor, people, at) {
    const next = { ...lead, events: [...(lead.events || [])] };
    const names = new Map(people.map(p => [p.id, p]));
    const by = names.get(actor)?.name || '老板';
    if (body.action === 'queue-status') {
      if (lead.owner?.id !== actor) throw new DailyError(403, '请由负责销售调整客户状态');
      const choice = clean(body.queue);
      if (choice !== 'auto' && !manualQueueStates.has(choice)) throw new DailyError(400, '请选择有效的客资状态');
      const firstOutgoingAt = projectCustomer(lead, actor).chatFacts?.firstOutgoingAt;
      const before = customerLifecycle(lead, firstOutgoingAt);
      if (choice === 'auto') delete next.queueOverride;
      else next.queueOverride = choice;
      if (before.isClosed && choice !== 'closed' && lead.stage === '已结束') next.stage = '待首联';
      const after = customerLifecycle(next, firstOutgoingAt);
      if (before.queueStatus !== after.queueStatus) {
        const exitPlan = before.isClosed || after.isClosed;
        const archivedPlan = exitPlan && (before.rawPlan.nextStep || before.rawPlan.nextAt) ? before.rawPlan : null;
        if (exitPlan) { next.nextAt = ''; next.nextStep = ''; }
        next.events.unshift({ type: 'queue-status', actor: by, at, fromQueue: before.queueStatus, toQueue: after.queueStatus,
          text: queueLabels[before.queueStatus] + ' → ' + queueLabels[after.queueStatus],
          ...(archivedPlan ? { archivedPlan } : {}) });
      }
      return next;
    }
    if (body.action === 'plan') {
      for (const [field, max] of [['note', 500], ['contactRestriction', 240]]) {
        if (!Object.hasOwn(body, field)) continue;
        const value = clean(body[field]);
        if (value.length > max) throw new DailyError(400, '客户备注或联系限制过长');
        next[field] = value;
      }
      const choice = clean(body.grade);
      const restoreAutomatic = choice === '__auto';
      const clearManually = choice === '__clear';
      const grade = restoreAutomatic || clearManually ? '' : choice;
      const lifecycle = customerLifecycle(lead);
      if (lifecycle.isClosed && (clean(body.nextStep) || clean(body.nextAt))) {
        throw new DailyError(409, '客户已结束，重新激活后可安排下一步跟进');
      }
      const nextStep = lifecycle.isClosed ? lifecycle.rawPlan.nextStep : clean(body.nextStep);
      const nextAt = lifecycle.isClosed ? lifecycle.rawPlan.nextAt : clean(body.nextAt);
      const gradeReason = clean(body.gradeReason);
      const cReason = clean(body.cReason);
      const adoptedAt = clean(body.adoptedAt);
      const oldGrade = lead.grade || '';
      const planChanged = nextStep !== (lead.nextStep || '') || nextAt !== (lead.nextAt || '');
      if (grade && !grades.includes(grade)) throw new DailyError(400, '等级请选择 S、A、B 或 C');
      if (gradeReason.length > 200) throw new DailyError(400, '分级理由最多 200 字');
      if (planChanged && (nextStep.length > 240 || Boolean(nextStep) !== Boolean(nextAt) || (nextAt && !validDate(nextAt)))) {
        throw new DailyError(400, '下一步和日期可一起填写或清空，内容最多 240 字');
      }
      const reclassifying = oldGrade !== grade || (grade === 'C' && cReason && cReason !== lead.cReason) ||
        (restoreAutomatic && manualGradeLocked(lead)) || (clearManually && !manualGradeLocked(lead));
      if (reclassifying || adoptedAt) {
        const suggestion = gradeSuggestions?.inspect(lead).suggestion;
        if (adoptedAt && (!suggestion || suggestion.at !== adoptedAt || suggestion.grade !== grade ||
            (grade === 'C' && suggestion.reason !== cReason))) {
          throw new DailyError(409, '这条 AI 建议已更新，请重新初评或手动选择等级');
        }
        if (grade === 'C' && !['待了解', '暂无意向'].includes(cReason)) {
          throw new DailyError(400, '请说明 C 级是待了解还是暂无意向');
        }
        const last = next.events.find(event => event.type === 'grade');
        if (!reclassifying && last?.suggestedAt === adoptedAt && last.confirmedBy === actor) {
          return { ...next, grade, nextStep, nextAt };
        }
        if (grade === 'C') next.cReason = cReason;
        else delete next.cReason;
        const decisionText = oldGrade === grade ? '确认等级为 ' : '等级调整为 ';
        next.events.unshift({
          type: 'grade', actor: by, confirmedBy: actor, at, fromGrade: oldGrade, toGrade: grade,
          decision: restoreAutomatic ? 'automatic-restored' : adoptedAt ? 'adopted' : 'manual', rulesVersion: intentRulesVersion,
          text: restoreAutomatic ? '恢复系统评级' : decisionText + (grade || '待分级') + (grade === 'C' ? ' · ' + cReason : '') + (gradeReason ? '（' + gradeReason + '）' : ''),
          ...(grade === 'C' ? { cReason } : {}),
          ...(gradeReason ? { gradeReason } : {}),
          ...(!lifecycle.isClosed && nextStep ? { confirmedNextStep: nextStep, confirmedNextAt: nextAt } : {}),
          ...(suggestion ? {
            suggestedGrade: suggestion.grade, suggestedAt: suggestion.at, suggestedReason: suggestion.reason,
            evidence: suggestion.evidence, suggestedNextAction: suggestion.nextAction,
          } : {}),
        });
      }
      return { ...next, grade, nextStep, nextAt };
    }
    if (body.action === 'backfill' || body.action === 'follow') {
      const employee = names.get(actor === 'manager' ? body.employeeId : actor);
      const happened = clean(body.occurredAt);
      const immediate = body.action === 'follow';
      const when = immediate ? at : happened + '+08:00';
      const note = clean(body.note);
      if (!employee || !channels.has(body.channel) || !note || note.length > 500) throw new DailyError(400, '请选择销售和渠道，并填写沟通结果');
      if (!immediate && (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(happened) ||
          !validDate(happened.slice(0, 10)) || !Number.isFinite(Date.parse(when)) || Date.parse(when) > Date.parse(at))) {
        throw new DailyError(400, '发生时间需为已发生的新加坡时间');
      }
      const occurredAt = new Date(when).toISOString();
      const duplicate = next.events.some(event => event.type === 'follow' && !event.revokedAt && event.employeeId === employee.id &&
        event.channel === body.channel && event.occurredAt === occurredAt && event.text === note);
      if (!duplicate) next.events.unshift({
        id: randomUUID(), type: 'follow', actor: employee.name, employeeId: employee.id,
        channel: body.channel, at: occurredAt, occurredAt, recordedAt: at, recordedBy: actor, text: note,
      });
      return immediate ? { ...next, stage: customerLifecycle(lead).isClosed ? lead.stage : '已跟进',
        firstFollowAt: lead.firstFollowAt || at } : next;
    }
    if (body.action === 'revoke-backfill') {
      const id = clean(body.eventId);
      const index = id ? next.events.findIndex(event => isBackfill(event) && backfillId(event) === id) : -1;
      if (index < 0) throw new DailyError(404, '找不到这条补录记录');
      const event = next.events[index];
      if (actor !== 'manager' && event.recordedBy !== actor) throw new DailyError(403, '只能撤销自己补录的跟进');
      if (!event.revokedAt) {
        next.events[index] = { ...event, id, revokedAt: at, revokedBy: actor, revokedByName: by };
      }
      return next;
    }
    throw new DailyError(400, '未知操作');
  }

  function personnel(leads, people, date, today) {
    return makePersonnelPreview(leads, people, {
      date, today, dateFor: businessDate, readMessages, reviewRecords: communicationReviews?.load(),
      appointmentRecords: appointmentReviews?.load(), diagnosisRecords: diagnosisReviews?.load(),
    });
  }

  return async (request, authenticatedActor) => {
    const noCache = { 'cache-control': 'no-store' };
    try {
      const url = new URL(request.url);
      const origin = request.headers.get('origin');
      // Harness uses an internal Request URL and preserves the admitted HTTP Host header.
      const host = request.headers.get('host') || url.host;
      const crossOrigin = origin && origin !== 'http://' + host && origin !== 'https://' + host;
      if (crossOrigin || request.headers.get('sec-fetch-site') === 'cross-site') {
        throw new DailyError(403, '请在当前工作台内操作');
      }
      const actor = authenticatedActor;
      if (!actor) throw new DailyError(401, '请先登录工作台');
      const at = new Date().toISOString();
      if (request.method === 'GET') {
        if (!['', 'customer-master', 'customer-dossier', 'customer-fill-preview', 'personnel-preview', 'grade-suggestion'].includes(url.searchParams.get('view') || '')) {
          throw new DailyError(404, '找不到这个日报视图');
        }
        if (url.searchParams.get('view') === 'customer-master') {
          return Response.json(customerMaster.view(masterLead(actor, url.searchParams.get('id'))), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-dossier') {
          if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
          return Response.json(dossiers.view(masterLead(actor, url.searchParams.get('id'))), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-fill-preview') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          return Response.json(await customerMaster.preview(lead.id), { headers: noCache });
        }
        const leads = loadLeads().filter(includeLead);
        const people = peopleFor(leads);
        if (actor !== 'manager' && !people.some(p => p.id === actor)) throw new DailyError(403, '销售账号无效');
        if (url.searchParams.get('view') === 'personnel-preview') {
          const today = businessDate(at);
          const date = url.searchParams.get('date') ?? today;
          if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
          const scopedLeads = actor === 'manager' ? leads : leads.filter(lead => lead.owner?.id === actor);
          const scopedPeople = actor === 'manager' ? people : people.filter(person => person.id === actor);
          const preview = personnel(scopedLeads, scopedPeople, date, today);
          for (const key of ['reviews', 'appointments', 'diagnoses']) {
            preview[key] = preview[key].map(item => ({ ...item, canConfirm: mayEditCustomer(item, actor) }));
          }
          const activityReport = makeDailyReport(leads, scopedPeople, date + 'T12:00:00+08:00', readMessages);
          const activity = activityReport.rows
            .map((row, index) => ({ ...row, ...(dailyUpload?.status?.(scopedPeople[index], date, {
              metrics: preview.rows[index], activity: row,
            }) || { receipt: dailyUpload?.receipt?.(row.id, date) ?? null }) }));
          const receipt = actor !== 'manager' ? activity[0]?.receipt : null;
          const pending = date === today ? makeDailyReport(scopedLeads, scopedPeople, at).pending : [];
          const manualTargets = actor === 'manager' ? [] : scopedLeads.map(lead => ({ id: lead.id, name: lead.name }));
          return Response.json({ ...preview, pending, activity, activityTotal: activityReport.total, receipt, manualTargets, at }, { headers: noCache });
        }
        if (url.searchParams.get('view') === 'grade-suggestion') {
          if (!gradeSuggestions) throw new DailyError(404, '此工作台暂未开启 AI 初评');
          const lead = checkLead(leads.find(item => item.id === url.searchParams.get('id')), actor);
          return Response.json(gradeSuggestions.inspect(lead), { headers: noCache });
        }
        const report = makeDailyReport(leads, people, at, readMessages);
        if (actor !== 'manager') {
          const person = people.find(p => p.id === actor);
          report.rows = report.rows.filter(row => row.id === actor);
          report.pending = report.pending.filter(item => leads.some(lead => lead.id === item.id && lead.owner?.id === person.id));
          const [row] = report.rows;
          report.total = { followed: row.followed, chatFollowed: row.chatFollowed, manualFollowed: row.manualFollowed,
            followEvents: row.followEvents, pending: report.pending.length };
        }
        return Response.json(report, { headers: noCache });
      }
      if (request.method !== 'POST') throw new DailyError(405, '操作方式不支持');
      if (!request.headers.get('content-type')?.startsWith('application/json')) throw new DailyError(415, '提交格式有误');
      const raw = await request.text();
      if (raw.length > 8192) throw new DailyError(413, '提交内容过长');
      const body = JSON.parse(raw);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new DailyError(400, '提交内容有误');
      if (body.action === 'dossier-edit') {
        if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
        const lead = masterLead(actor, body.id);
        const dossier = dossiers.edit(lead, actor, body);
        queueDossier(lead.id);
        return Response.json(dossier, { headers: noCache });
      }
      if (body.action === 'master-upload') {
        if (actor === 'manager') throw new DailyError(403, '请由负责销售上传客户');
        const lead = masterLead(actor, body.id);
        if (leadBusy(lead.id)) throw new DailyError(409, '客户资料正在更新，请稍后上传');
        return Response.json(await customerMaster.upload(lead.id), { headers: noCache });
      }
      if (body.action === 'daily-upload') {
        if (!dailyUpload || actor === 'manager') throw new DailyError(403, '请由销售上传自己的日报');
        const today = businessDate(at);
        const date = clean(body.date);
        if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
        const person = peopleFor(loadLeads().filter(includeLead)).find(item => item.id === actor);
        if (!person) throw new DailyError(403, '销售账号无效');
        if (leadBusy()) throw new DailyError(409, '客户资料正在更新，请稍后上传');
        const receipt = await dailyUpload.upload(person, date, () => {
          const leads = loadLeads().filter(lead => lead.owner?.id === actor && includeLead(lead));
          return {
            metrics: personnel(leads, [person], date, today).rows[0],
            activity: makeDailyReport(loadLeads().filter(includeLead), [person], date + 'T12:00:00+08:00', readMessages).rows[0],
          };
        });
        return Response.json({ receipt }, { headers: noCache });
      }
      const leads = loadLeads();
      const reportLeads = leads.filter(includeLead);
      const people = peopleFor(reportLeads);
      const index = leads.findIndex(item => item.id === body.id);
      if (actor !== 'manager' && !people.some(p => p.id === actor)) throw new DailyError(403, '销售账号无效');
      const lead = checkLead(leads[index], actor);
      if (actor === 'manager' && !['grade-suggest', 'communication-suggest', 'appointment-suggest', 'diagnosis-suggest'].includes(body.action)) {
        throw new DailyError(403, '请由负责销售更新客户和确认日报');
      }
      if (body.action === 'diagnosis-suggest' || body.action === 'diagnosis-confirm') {
        if (!diagnosisReviews) throw new DailyError(404, '此工作台暂未开启诊断完成确认');
        const date = clean(body.date);
        if (!validDate(date) || date > businessDate(at)) throw new DailyError(400, '请选择有效的统计日期');
        if (body.action === 'diagnosis-suggest') {
          await diagnosisReviews.suggest(lead, date);
          checkLead(loadLeads().find(item => item.id === lead.id), actor);
        } else {
          diagnosisReviews.confirm(lead, date, actor, body);
        }
        return Response.json({ ok: true }, { headers: noCache });
      }
      if (body.action === 'appointment-suggest' || body.action === 'appointment-confirm') {
        if (!appointmentReviews) throw new DailyError(404, '此工作台暂未开启预约确认');
        const date = clean(body.date);
        if (!validDate(date) || date > businessDate(at)) throw new DailyError(400, '请选择有效的统计日期');
        if (body.action === 'appointment-suggest') {
          await appointmentReviews.suggest(lead, date);
          checkLead(loadLeads().find(item => item.id === lead.id), actor);
        } else {
          appointmentReviews.confirm(lead, date, actor, body);
        }
        return Response.json({ ok: true }, { headers: noCache });
      }
      if (body.action === 'communication-suggest' || body.action === 'communication-confirm') {
        if (!communicationReviews) throw new DailyError(404, '此工作台暂未开启沟通确认');
        const date = clean(body.date);
        if (!validDate(date) || date > businessDate(at)) throw new DailyError(400, '请选择有效的统计日期');
        if (body.action === 'communication-suggest') {
          await communicationReviews.suggest(lead, date);
          checkLead(loadLeads().find(item => item.id === lead.id), actor);
        } else {
          communicationReviews.confirm(lead, date, actor, body);
        }
        return Response.json({ ok: true }, { headers: noCache });
      }
      if (body.action === 'grade-suggest') {
        if (!gradeSuggestions) throw new DailyError(404, '此工作台暂未开启 AI 初评');
        await gradeSuggestions.suggest(lead);
        const latest = checkLead(loadLeads().find(item => item.id === lead.id), actor);
        return Response.json(gradeSuggestions.inspect(latest), { headers: noCache });
      }
      if (leadBusy(leads[index].id)) throw new DailyError(409, '客户资料正在更新，请稍后重新保存');
      leads[index] = mutate(leads[index], body, actor, people, at);
      saveLeads(leads);
      queueDossier(leads[index].id);
      return Response.json({ ok: true, lead: projectCustomer(leads[index], actor) }, { headers: noCache });
    } catch (error) {
      const known = error instanceof DailyError || error instanceof GradeSuggestionError ||
        error instanceof CommunicationReviewError || error instanceof AppointmentReviewError || error instanceof DiagnosisReviewError ||
        error instanceof CustomerMasterError || error instanceof DailyUploadError || error instanceof DossierError ||
        error instanceof CustomerAnalysisError;
      return Response.json({ error: known ? error.message : error instanceof SyntaxError ? '提交内容有误' : '日报操作暂不可用' },
        { status: known ? error.status : error instanceof SyntaxError ? 400 : 500, headers: noCache });
    }
  };
}

