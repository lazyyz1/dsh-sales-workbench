import { applyDealState } from './modules/crm-v2/sync.mjs';
import { actorId, assertActorCurrent, can, canReadOwner, canWriteOwner, hasAllScope } from './core/authorization.mjs';
import { RequestError } from './core/request-error.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { GradeSuggestionError, intentRulesVersion, manualGradeLocked } from './sales-grading.mjs';
import { makePersonnelPreview } from './personnel-preview.mjs';
import { CommunicationReviewError } from './communication-review.mjs';
import { AppointmentReviewError } from './appointment-review.mjs';
import { DiagnosisReviewError } from './diagnosis-review.mjs';
import { CustomerMasterError, isMasterCustomer } from './customer-master.mjs';
import { DossierError } from './customer-dossier.mjs';
import { purchaseEditableFields, purchaseGrades, purchasePlanApplies, purchaseRepairPreview, purchaseRulesVersion } from './purchase-grading.mjs';
import { DailyUploadError } from './daily-upload.mjs';
import { SandboxBlocked } from './sandbox.mjs';
import { CustomerAnalysisError } from './customer-analysis.mjs';
import { FeishuApiError } from './feishu-api.mjs';
import { WorkbenchStorageError } from './store/index.mjs';
import { projectionValue, withReadProjectionSync } from './store/projection.mjs';
import { customerLifecycle, manualQueueStates, queueLabels } from './customer-lifecycle.mjs';
import { customerEvidence } from './customer-evidence.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { outgoingMessageKind } from './collector/archive-messages.mjs';
import { instantForDate, localBusinessInstant, shiftBusinessDate, validBusinessDate } from './business-clock.mjs';

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
export const businessDayStart = value => Date.parse(businessDate(value) + 'T00:00:00+08:00');
const reviewsByKind = { communication: 'reviews', appointment: 'appointments', diagnosis: 'diagnoses' };
const afterTime = (at, time) => at >= Date.parse(businessDate(at) + 'T' + time + ':00+08:00');
const dailyClock = (value, fallback) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
export function dailySettings(raw) {
  return { autoAdopt: raw?.autoAdopt !== false, reviewAt: dailyClock(raw?.reviewAt, '20:30'),
    autoUpload: raw?.autoUpload === true, autoUploadAt: dailyClock(raw?.autoUploadAt, '10:00') };
}
const grades = ['S', 'A', 'B', 'C'];
const channels = new Set(['企微', '电话', '会议', '线下', '其他']);
const clean = value => typeof value === 'string' ? value.trim() : '';
const isBackfill = event => event.type === 'follow' && event.recordedBy && event.recordedAt && event.occurredAt;
export const mayEditCustomer = (lead, actor) => canWriteOwner(actor, lead.owner?.id);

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
    ...(lead.id.startsWith('local-wecom-') ? { identityPending: true } : {}),
    ...(isClosed && (rawPlan.nextAt || rawPlan.nextStep) ? { closedLegacyPlan: rawPlan } : {}),
    ...(actor ? { capabilities: { edit: mayEditCustomer(lead, actor) } } : {}),
    ...(chatFacts ? { chatFacts } : {}) };
}

export function businessDate(value) {
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? dayFormat.format(at) : '';
}

const validDate = validBusinessDate;

export class DailyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function activityByDay(evidence, dateFor) {
  return projectionValue([activityByDay, evidence, dateFor], () => ({
    chats: Map.groupBy(evidence.chats.filter(row => ['human', 'unknown'].includes(outgoingMessageKind(row))), row => dateFor(row.at)),
    manual: Map.groupBy(evidence.manual.filter(row => row.channel !== '电话' && (!row.channel || channels.has(row.channel))),
      row => dateFor(row.occurredAt || row.at)),
    calls: Map.groupBy(evidence.calls, row => dateFor(row.occurredAt)),
    recordings: Map.groupBy(evidence.recordings, row => dateFor(row.uploadedAt)),
  }));
}

export function makeDailyReport(leads, people, at = new Date().toISOString(), readMessages, systemCustomers, readRating, readRecordings,
  dateFor = businessDate, gradeOf) {
  const date = dateFor(at);
  const byId = new Map(people.map(person => [person.id, {
    id: person.id, name: person.name, ...(person.status === 'disabled' && { status: 'disabled' }), newCustomers: 0, chat: new Set(), manual: new Set(), calls: new Set(),
    automatic: new Set(systemCustomers?.get(person.id)),
    followEvents: 0, phoneCalls: 0, recordingsImported: 0, due: 0, overdue: 0,
  }]));
  const allFollowed = new Set();
  const allChat = new Set();
  const allManual = new Set();
  const pending = [];
  const idsByName = new Map();
  for (const person of people) idsByName.set(person.name, idsByName.has(person.name) ? null : person.id);

  for (const lead of leads) {
    const owner = byId.get(lead.owner?.id);
    const initial = byId.get(lead.initialOwnerId ?? businessOwnerAt(lead, lead.enteredAt));
    if (initial && lead.enteredAt && dateFor(lead.enteredAt) === date) {
      initial.newCustomers += 1;
      initial.automatic.add(lead.id);
    }
    const { chats, manual, calls, recordings } = activityByDay(customerEvidence(lead, readMessages, readRecordings), dateFor);
    for (const message of chats.get(date) || []) {
      const sender = byId.get(message.senderOwnerId ?? businessOwnerAt(lead, message.at));
      if (!sender) continue;
      sender.chat.add(lead.id);
      sender.automatic.add(lead.id);
      allChat.add(lead.id);
      allFollowed.add(lead.id);
    }
    const linkedSource = new Map((lead.events || []).filter(event => event.type === 'follow' && !event.revokedAt && event.id)
      .map(event => [event.id, event]));
    for (const event of manual.get(date) || []) {
      const original = linkedSource.get(event.sourceEventId);
      if (original?.channel === event.channel && original?.id && !original.sourceEventId) continue;
      const actor = byId.get(event.businessOwner ?? event.employeeId ?? idsByName.get(event.actor));
      if (!actor) continue;
      actor.manual.add(lead.id);
      actor.followEvents += 1;
      allManual.add(lead.id);
      allFollowed.add(lead.id);
    }
    for (const call of calls.get(date) || []) {
      const note = call.notes[0];
      const actor = byId.get(call.businessOwner ?? note?.employeeId ?? idsByName.get(note?.actor));
      if (!actor) continue;
      actor.calls.add(lead.id);
      actor.phoneCalls++;
      if (note) {
        actor.manual.add(lead.id);
        actor.followEvents++;
        allManual.add(lead.id);
        allFollowed.add(lead.id);
      }
    }
    for (const recording of recordings.get(date) || []) {
      const uploader = byId.get(recording.uploadedBy);
      if (uploader) uploader.recordingsImported++;
    }
    const { activePlan } = customerLifecycle(lead);
    if (!owner || !validDate(activePlan.nextAt) || activePlan.nextAt > date) continue;
    const rating = readRating?.(lead);
    if (!purchasePlanApplies(lead, rating)) continue;
    const overdue = activePlan.nextAt < date;
    owner[overdue ? 'overdue' : 'due'] += 1;
    pending.push({
      id: lead.id, name: lead.name, owner: owner.name, grade: gradeOf ? gradeOf(lead) : rating ? rating.active?.effective?.grade || '' : lead.grade || '',
      ...(rating?.active && { purchase: rating.active.name }), nextStep: activePlan.nextStep || '待补充下一步',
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
      phoneCalls: rows.reduce((total, row) => total + row.phoneCalls, 0),
      recordingsImported: rows.reduce((total, row) => total + row.recordingsImported, 0),
      pending: pending.length,
    },
  };
}

export function createSalesDaily({ loadLeads, updateLead, transaction = work => work(), peopleFor: listPeople, gradeSuggestions, communicationReviews, readMessages, readRecordings,
  projectCustomer = (lead, actor) => salesCustomerCard(lead, null, actor),
  appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers, queueDossier = () => {},
  includeLead = () => true, leadBusy = () => false, readDailyConfig = () => ({}),
  commitReviewChanges, uploadConfigured = Boolean(dailyUpload), now = Date.now, reportUploadError, firstResponse, ai, funnelLedger, deals,
  collectionFor, readProfile, dateFor = businessDate, uploadTargetVersion, notifyDaily, dailyAllowed = () => true, gradeOf,
  corrections = new Map(), reportDailyInfo }) {
  const canUpload = () => typeof uploadConfigured === 'function' ? uploadConfigured() : uploadConfigured;
  const dateTime = (date, time) => instantForDate(date, time, readProfile?.().timezone);
  const peopleFor = (leads, includeDisabled = false) => listPeople(leads, { includeDisabled }).filter(person =>
    person.status !== 'dismissed' && (includeDisabled || person.status !== 'disabled'));
  const locked = mode => mode === 'manual' || mode === 'withdrawn';
  const dealCustomer = lead => isMasterCustomer(lead) && includeLead(lead);
  const canReadDeal = (actor, row, lead) => canReadOwner(actor, row.ownerId) || Boolean(lead && canReadOwner(actor, lead.owner?.id));
  const canRevokeDeal = (actor, row, lead) => row.status === 'confirmed' && canReadDeal(actor, row, lead) &&
    (canWriteOwner(actor, row.ownerId) || Boolean(lead && mayEditCustomer(lead, actor)));

  function masterLead(actor, id) {
    if (!customerMaster) throw new DailyError(404, '客户主表尚未连接');
    const lead = loadLeads().find(item => item.id === id);
    if (!isMasterCustomer(lead)) throw new DailyError(404, '找不到这张客户卡');
    return checkLead(lead, actor);
  }

  function checkLead(lead, actor) {
    if (!lead || !includeLead(lead)) {
      throw new DailyError(404, '在当前身份下找不到这张客户卡');
    }
    if (!canReadOwner(actor, lead.owner?.id)) throw new DailyError(403, '无权访问当前客户的原文或待办');
    return lead;
  }

  function delegate(actor, body) {
    if (body.onBehalfOf === undefined) return actor;
    if (!can(actor, 'facts:confirm-for-owner') || typeof body.onBehalfOf !== 'string' ||
        (actor?.onBehalfOf && actor.onBehalfOf !== body.onBehalfOf) ||
        !canReadOwner(actor, body.onBehalfOf)) throw new DailyError(403, '无权为该销售核验业务事实');
    return { ...actor, realActorId: actorId(actor), onBehalfOf: body.onBehalfOf };
  }

  const operatorName = (actor, people) => people.find(person => person.id === actor)?.name ||
    (actor === 'manager' ? '老板' : '未知操作人');

  function purchaseChange(lead, actor, people, body, at) {
    const purchase = gradeSuggestions?.rating?.(lead);
    const item = purchase?.items.find(row => row.id === body.purchaseId);
    if (!item) throw new DailyError(404, '没有找到此购买事项');
    if (item.version !== body.version) throw new DailyError(409, '购买事项或证据有更新，请刷新后再操作');
    if (body.action === 'purchase-select') return { ...lead, activePurchaseId: item.id };
    let entry;
    if (body.action === 'purchase-fact') {
      if (!purchaseEditableFields.includes(body.field) ||
          (body.mode !== 'restore' && (typeof body.value !== 'string' || body.value.length > 800))) {
        throw new DailyError(400, '请选择购买事项中的资料字段');
      }
      entry = { type: 'purchase-fact', field: body.field, mode: body.mode === 'restore' ? 'restore' : 'manual',
        value: clean(body.value), prior: item.fields[body.field] };
    } else {
      const mode = body.mode;
      if (!['adopt', 'manual', 'clear', 'restore'].includes(mode)) throw new DailyError(400, '请选择评级操作');
      if (mode === 'adopt' && (item.candidate.status !== 'ready' || !purchaseGrades.includes(item.candidate.grade))) {
        throw new DailyError(409, '建议待复核，请更新后再采用');
      }
      if (mode === 'manual' && (!purchaseGrades.includes(body.grade) || !clean(body.reason) || clean(body.reason).length > 200)) {
        throw new DailyError(400, '请选择 S、A、B 或 C 并填写分级理由');
      }
      entry = { type: 'purchase-grade', mode, grade: mode === 'adopt' ? item.candidate.grade : mode === 'manual' ? body.grade : null,
        oldGrade: item.effective?.grade || null, reason: mode === 'adopt' ? item.candidate.reason : clean(body.reason),
        ...(mode === 'adopt' && { evidence: item.candidate.evidence, quotation: item.quotation?.evidence || null }) };
      if (ai && item.candidate.status === 'ready' && (mode === 'adopt' || mode === 'manual')) {
        const matching = entry.grade === item.candidate.grade;
        entry.aiVerdict = ai.confirm('grade', lead.id + '|' + item.id, { judgment: purchase.evidenceVersion },
          matching ? 'adopt' : 'override', matching);
      }
    }
    return { ...lead, events: [{ ...entry, purchaseId: item.id, product: item.name, actor: operatorName(actor, people), actorId: actor, at, version: item.version,
      rulesVersion: purchase.rulesVersion || purchaseRulesVersion }, ...(lead.events || [])] };
  }

  // 成交确认 / 登记 / 撤销后，同一事务内按最新已确认成交更新客户卡的 crmV2
  function syncDealCrm(result) {
    const id = result?.customerId;
    const target = id && loadLeads().find(item => item.id === id);
    if (target?.crmV2 && applyDealState(target, deals.latestConfirmed(id), { now: now() })) {
      updateLead(id, current => applyDealState(current, deals.latestConfirmed(id), { now: now() }) ?? current);
    }
    return result;
  }

  function mutate(lead, body, actor, people, at) {
    const next = { ...lead, events: [...(lead.events || [])] };
    const names = new Map(people.map(p => [p.id, p]));
    const by = operatorName(actor, people);
    if (body.action === 'queue-status') {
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
        next.events.unshift({ type: 'queue-status', actor: by, actorId: actor, at, fromQueue: before.queueStatus, toQueue: after.queueStatus,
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
      const hasGrade = Object.hasOwn(body, 'grade');
      const choice = hasGrade ? clean(body.grade) : lead.grade || '';
      if (lead.grade === 'D') {
        if (hasGrade && choice !== 'D') throw new DailyError(409, '旧 D 需要按原原因核对，历史等级暂时保留');
        if (clean(body.nextStep) || clean(body.nextAt)) throw new DailyError(409, '先核对旧 D 的联系许可');
        return next;
      }
      const purchase = gradeSuggestions?.rating?.(next);
      if (purchase && (hasGrade && choice !== (lead.grade || '') || body.adoptedAt)) {
        throw new DailyError(409, '请在画像评级卡中调整当前购买事项的等级');
      }
      const restoreAutomatic = choice === '__auto';
      const clearManually = choice === '__clear';
      const grade = restoreAutomatic || clearManually ? '' : choice;
      const lifecycle = customerLifecycle(lead);
      if (lifecycle.isClosed && (clean(body.nextStep) || clean(body.nextAt))) {
        throw new DailyError(409, '客户已结束，重新激活后可安排下一步跟进');
      }
      const nextStep = lifecycle.isClosed || !Object.hasOwn(body, 'nextStep') ? lifecycle.rawPlan.nextStep : clean(body.nextStep);
      const nextAt = lifecycle.isClosed || !Object.hasOwn(body, 'nextAt') ? lifecycle.rawPlan.nextAt : clean(body.nextAt);
      const gradeReason = clean(body.gradeReason);
      const cReason = clean(body.cReason);
      const adoptedAt = clean(body.adoptedAt);
      const oldGrade = lead.grade || '';
      const planChanged = nextStep !== (lead.nextStep || '') || nextAt !== (lead.nextAt || '');
      if (planChanged && (nextStep || nextAt)) {
        if (purchase?.active) {
          next.nextPurchaseId = purchase.active.id;
          next.nextOutreachChannel = clean(body.outreachChannel) || purchase.active.restriction.allowance?.channel;
        }
        if (!purchasePlanApplies({ ...next, nextAt, nextStep }, purchase)) {
          throw new DailyError(409, '安排主动触达需确认购买事项、客户许可的渠道及日期');
        }
      }
      if (grade && !grades.includes(grade)) throw new DailyError(400, '等级请选择 S、A、B 或 C');
      if (gradeReason.length > 200) throw new DailyError(400, '分级理由最多 200 字');
      if (planChanged && (nextStep.length > 240 || Boolean(nextStep) !== Boolean(nextAt) || (nextAt && !validDate(nextAt)))) {
        throw new DailyError(400, '下一步和日期可一起填写或清空，内容最多 240 字');
      }
      const reclassifying = oldGrade !== grade || (grade === 'C' && cReason && cReason !== lead.cReason) ||
        (restoreAutomatic && manualGradeLocked(lead)) || (clearManually && !manualGradeLocked(lead));
      if (reclassifying || adoptedAt || body.aiVerdict !== undefined) {
        const suggestion = gradeSuggestions?.inspect(lead).suggestion;
        if (adoptedAt && (!suggestion || suggestion.at !== adoptedAt || suggestion.grade !== grade ||
            (grade === 'C' && suggestion.reason !== cReason))) {
          throw new DailyError(409, '这条 AI 建议已更新，请重新初评或手动选择等级');
        }
        if (grade === 'C' && !['待了解', '暂无意向'].includes(cReason)) {
          throw new DailyError(400, '请说明 C 级是待了解还是暂无意向');
        }
        const last = next.events.find(event => event.type === 'grade');
        if (body.aiVerdict !== undefined && !['adopt', 'override'].includes(body.aiVerdict)) {
          throw new DailyError(400, 'AI 复核结果只能是采纳或改判');
        }
        const aiVerdict = !restoreAutomatic && ai
          ? ai.confirm('grade', lead.id, suggestion, body.aiVerdict, suggestion?.grade === grade) : undefined;
        if (!reclassifying && last?.suggestedAt === (adoptedAt || suggestion?.at) && last.confirmedBy === actor && last.aiVerdict === aiVerdict) {
          return { ...next, grade, nextStep, nextAt };
        }
        if (grade === 'C') next.cReason = cReason;
        else delete next.cReason;
        const decisionText = oldGrade === grade ? '确认等级为 ' : '等级调整为 ';
        next.events.unshift({
          type: 'grade', actor: by, actorId: actor, confirmedBy: actor, at, fromGrade: oldGrade, toGrade: grade,
          decision: restoreAutomatic ? 'automatic-restored' : adoptedAt ? 'adopted' : 'manual', rulesVersion: intentRulesVersion,
          text: restoreAutomatic ? '恢复系统评级' : decisionText + (grade || '待分级') + (grade === 'C' ? ' · ' + cReason : '') + (gradeReason ? '（' + gradeReason + '）' : ''),
          ...(grade === 'C' ? { cReason } : {}),
          ...(gradeReason ? { gradeReason } : {}),
          ...(aiVerdict && { aiVerdict, aiJudgment: suggestion.judgment }),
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
      const employee = names.get(actor === 'manager' ? (body.employeeId || lead.owner?.id) : actor) ?? names.get(lead.owner?.id);
      const happened = clean(body.occurredAt);
      const immediate = body.action === 'follow';
      const when = immediate ? at : localBusinessInstant(happened, dateFor);
      const note = clean(body.note);
      if (!employee || !channels.has(body.channel) || !note || note.length > 500) throw new DailyError(400, '请选择销售和渠道，并填写沟通结果');
      if (!immediate && (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(happened) ||
          !validDate(happened.slice(0, 10)) || !Number.isFinite(Date.parse(when)) || Date.parse(when) > Date.parse(at))) {
        throw new DailyError(400, '发生时间需为已发生的业务时间');
      }
      const occurredAt = new Date(when).toISOString();
      const duplicate = next.events.some(event => event.type === 'follow' && !event.revokedAt && event.employeeId === employee.id &&
        event.channel === body.channel && event.occurredAt === occurredAt && event.text === note);
      if (!duplicate) next.events.unshift({
        id: randomUUID(), type: 'follow', actor: employee.name, employeeId: employee.id,
        realActorId: actor, onBehalfOf: null, businessOwner: businessOwnerAt(lead, occurredAt) ?? employee.id,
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

  function personnel(leads, people, date, today, canReadLead, input = {}) {
    return makePersonnelPreview(leads, people, {
      date, today, dateFor, readMessages: input.messages || readMessages, readRecordings: input.recordings || readRecordings,
      reviewRecords: input.reviews ?? communicationReviews?.load(), appointmentRecords: input.appointments ?? appointmentReviews?.load(),
      diagnosisRecords: input.diagnoses ?? diagnosisReviews?.load(), canReadLead, funnel: input.funnel ?? funnelLedger?.read(),
      deals: input.deals ?? deals?.all().filter(row => ['confirmed', 'revoked'].includes(row.status)),
    });
  }

  function reportFor(leads, people, date, today, canReadLead, input = {}) {
    const { systemCustomers, ...preview } = personnel(leads, people, date, today, canReadLead, input);
    const report = makeDailyReport(leads, people, new Date(dateTime(date, '12:00')).toISOString(), input.messages || readMessages,
      systemCustomers, input.rating || gradeSuggestions?.rating, input.recordings || readRecordings, dateFor, gradeOf);
    const response = firstResponse?.report?.(leads, people, date, input.at ?? now(), dateFor, input.responses);
    const responseRows = response?.rows ?? firstResponse?.stats(leads, people, date);
    const snapshots = report.rows.map((row, index) => ({
      metrics: preview.rows[index],
      activity: responseRows ? { ...row, firstResponse: responseRows[index] } : row,
    }));
    const activity = snapshots.map(({ metrics, activity: scopedRow }, index) => {
      const sync = dailyUpload?.status?.(people[index], date, { metrics, activity: scopedRow }) ||
        { receipt: dailyUpload?.receipt?.(scopedRow.id, date) ?? null };
      const hasBusiness = Boolean(scopedRow.followed || scopedRow.newCustomers || scopedRow.automaticallyCounted ||
        metrics.communicationPending || metrics.appointmentPending || metrics.diagnosisPending || metrics.reviewNeeded ||
        metrics.factCount || metrics.sales || metrics.payments || metrics.wechatAdded || metrics.communicationConfirmed ||
        metrics.appointmentConfirmed || metrics.diagnosisConfirmed ||
        scopedRow.firstResponse?.overdue || scopedRow.firstResponse?.cohort?.handoff);
      const notice = sync.receipt && notifyDaily?.status?.(scopedRow.id, date, sync.receipt.version);
      return { ...scopedRow, ...sync, hasBusiness, aiRecognized: metrics.aiRecognized || 0,
        dailyStatus: sync.receipt?.mode === 'withdrawn' ? '已撤回' : sync.receipt?.mode === 'manual' ? '已手动锁定' :
          !sync.receipt && hasBusiness && !dailyAllowed(scopedRow.id, date) ? '历史日报待确认' :
          sync.syncState === 'needs-review' ? '上次上传待核对' : sync.syncState === 'retryable' ? '上传待重试' :
          sync.syncState === 'updated' ? '有改动，要重新上传' : notice === 'pending' ? '已上传，群播报待补发' :
          notice === 'failed' ? '已上传，群播报待核对' : sync.receipt ? '已上传' : hasBusiness ? '待上传' : '今天没业务' };
    });
    return { preview, activity, activityTotal: report.total, snapshots,
      firstResponse: responseRows, firstResponseSamples: response?.samples || [], pendingPlans: report.pending };
  }

  function aggregate(dates, scoped = () => true, includeDisabled = false) {
    const leads = loadLeads().filter(includeLead);
    const people = peopleFor(leads, includeDisabled).filter(person => person.id !== 'manager' && scoped(person.id));
    const visibleIds = new Set(people.map(person => person.id));
    const at = now();
    const today = dateFor(at);
    const cached = read => {
      if (!read) return undefined;
      const values = new Map();
      return lead => {
        if (!values.has(lead.id)) values.set(lead.id, read(lead));
        return values.get(lead.id);
      };
    };
    const input = { at, messages: cached(readMessages), recordings: cached(readRecordings), rating: cached(gradeSuggestions?.rating),
      reviews: communicationReviews?.load(), appointments: appointmentReviews?.load(), diagnoses: diagnosisReviews?.load(),
      funnel: funnelLedger?.read(), deals: deals?.all().filter(row => ['confirmed', 'revoked'].includes(row.status)),
      responses: firstResponse?.snapshotBatches?.(leads, at) };
    const reports = dates.map(date => reportFor(leads, people, date, today, lead => scoped(lead.owner?.id), input));
    const focus = leads.filter(lead => visibleIds.has(lead.owner?.id) && !customerLifecycle(lead).isClosed).flatMap(lead => {
      // 有统一的聊天评级就用它；没有时沿用旧的购买事项评级
      const rating = gradeOf ? null : input.rating?.(lead);
      const item = rating?.active;
      const grade = gradeOf ? gradeOf(lead) : item ? item.effective?.cleared ? '' : item.effective?.grade || item.candidate?.grade : lead.grade;
      return ['S', 'A'].includes(grade) ? [{ id: lead.id, name: lead.name, personId: lead.owner?.id, grade,
        nextAt: customerLifecycle(lead).activePlan.nextAt || null }] : [];
    });
    return { reports, people, focus };
  }

  function reviewRows(at, date = dateFor(at)) {
    return withReadProjectionSync(() => {
      const leads = loadLeads().filter(includeLead);
      return reportFor(leads, peopleFor(leads).filter(person => person.id !== 'manager' && dailyAllowed(person.id, date)), date, dateFor(at)).activity;
    });
  }

  function overdueRows(at) {
    const config = dailySettings(readDailyConfig());
    const profile = readProfile?.();
    if (profile ? !profile.automation.autoUploadDaily || at < dateTime(dateFor(at), profile.daily.uploadAt) :
      !config.autoUpload || !afterTime(at, config.autoUploadAt)) return [];
    return reviewRows(at, shiftBusinessDate(dateFor(at), -1)).filter(row =>
      row.hasBusiness && !locked(row.receipt?.mode) && (!row.receipt || row.syncState !== 'synced'));
  }

  function pendingReviewItems(preview) {
    return Object.entries(reviewsByKind).flatMap(([kind, key]) => preview[key].filter(item =>
      !item.confirmation && !item.revokedByOwner && !item.legacyIncomplete && (item.needsConfirmation || item.aiRecognized)).map(item => {
      const status = item.suggestion?.status;
      const decision = status === 'none' ? 'none'
        : ((kind === 'communication' && status === 'effective') || (kind === 'appointment' && status === 'ready') ||
          (kind === 'diagnosis' && status === 'completed')) ? 'effective' : null;
      return { kind, id: item.id, name: item.name, version: item.version, suggestionAt: item.suggestion?.at,
        result: item.suggestion?.reason, decision, canConfirmNegative: Boolean(item.suggestion),
        eventId: item.confirmation?.eventId, revision: item.factHistory.at(-1)?.revision };
    }));
  }

  function batchVersion(date, actor, pending) {
    return createHash('sha256').update(JSON.stringify([date, actor, pending])).digest('hex');
  }

  function prepareBatch(leads, actor, date, pending, body) {
    if (body.version !== batchVersion(date, actorId(actor), pending)) throw new DailyError(409, '日报证据有更新，请刷新后再确认');
    const choices = body.decisions ?? [];
    if (!Array.isArray(choices)) throw new DailyError(400, '日报确认选项格式有误');
    const keyFor = item => JSON.stringify([item.kind, item.id]);
    const byKey = new Map(pending.map(item => [keyFor(item), item]));
    const decisions = new Map();
    for (const choice of choices) {
      if (!choice || choice.decision !== 'none' || !byKey.get(keyFor(choice))?.canConfirmNegative || decisions.has(keyFor(choice))) {
        throw new DailyError(400, '日报确认选项无效，请刷新后再确认');
      }
      decisions.set(keyFor(choice), choice.decision);
    }
    const services = { communication: communicationReviews, appointment: appointmentReviews, diagnosis: diagnosisReviews };
    const staged = new Map();
    for (const item of pending) {
      const decision = decisions.get(keyFor(item)) || item.decision;
      if (!decision) continue;
      const lead = checkLead(leads.find(lead => lead.id === item.id), actor);
      const review = services[item.kind];
      review.confirm(lead, date, actor, { decision: decision === 'none' ? 'none' : 'effective', version: item.version,
        eventId: item.eventId, revision: item.revision },
        (key, fields) => {
          const file = basename(review.file);
          const records = staged.get(file) || review.load();
          records[key] = { ...records[key], ...fields };
          staged.set(file, records);
        });
    }
    if (staged.size) saveReviewChanges(leads, date, () => commitReviewChanges(staged));
  }

  function uploadSnapshot(person, date, today) {
    const leads = loadLeads().filter(includeLead);
    return reportFor(leads, [person], date, today, lead => lead.owner?.id === person.id).snapshots[0];
  }

  function saveReviewChanges(leads, date, save) {
    const people = peopleFor(loadLeads().filter(includeLead)).filter(person => {
      const receipt = dailyUpload?.receipt?.(person.id, date);
      return receipt && !locked(receipt.mode);
    });
    if (!people.length) return save();
    // 比较本次修改涉及的客户，交接前后的业务可分别影响两位销售的历史日报。
    const snapshot = () => personnel(leads, people, date, dateFor(now()), undefined,
      { funnel: { histories: [], coverage: {} }, deals: [] }).rows;
    const before = snapshot();
    save();
    const fields = ['communicationConfirmed', 'appointmentConfirmed', 'diagnosisConfirmed', 'aiRecognized'];
    for (const [index, row] of snapshot().entries()) {
      if (fields.some(key => row[key] !== before[index][key])) corrections.set(date + '|' + row.id, randomUUID());
    }
  }

  function confirmReview(review, leadId, actor, date, body) {
    transaction(() => {
      const lead = checkLead(loadLeads().find(item => item.id === leadId), actor);
      saveReviewChanges([lead], date, () => review.confirm(lead, date, delegate(actor, body), body));
    });
  }

  function writeCoverage(person, date, settings, at) {
    const row = collectionFor?.(person.id);
    if (!settings || !row?.paired || (!row.pendingClaim && !row.pendingRepair && !row.reviewRequired &&
        row.evidenceCutoffAt >= dateTime(date, settings.cutoff))) return 'covered';
    return at >= dateTime(shiftBusinessDate(date, 1), settings.uploadAt) ? 'catchup' : 'waiting';
  }

  function lastBackfillDate(at) {
    const day = dateFor(at);
    const cutoff = readProfile?.().daily.cutoff || '21:30';
    return at >= dateTime(day, cutoff) ? day : shiftBusinessDate(day, -1);
  }

  async function uploadDaily(person, date, today, actor, { mode, notify = true } = {}) {
    const frozen = uploadSnapshot(person, date, today);
    const targetVersion = uploadTargetVersion?.();
    const businessRevision = readProfile?.().revision;
    function validateSnapshot() {
      assertActorCurrent(actor);
      if (mode === 'backfill' && date > lastBackfillDate(now())) throw new DailyError(409, '未到当前日报截点，请稍后补传');
      const roster = peopleFor(loadLeads().filter(includeLead), mode === 'backfill' && date < today);
      if (!roster.some(row => row.id === person.id && (row.status === 'disabled') === (person.status === 'disabled')) || leadBusy() ||
          readProfile?.().revision !== businessRevision || uploadTargetVersion?.() !== targetVersion ||
          JSON.stringify(uploadSnapshot(person, date, today)) !== JSON.stringify(frozen)) {
        throw new DailyError(409, '日报证据有更新，请刷新后再上传');
      }
      if (mode === 'automatic' && (!dailyAllowed(person.id, date) || (readProfile && !readProfile().automation.autoUploadDaily) ||
          writeCoverage(person, date, readProfile?.().daily, now()) === 'waiting')) {
        throw new DailyError(409, '采集证据未覆盖统计截点，日报尚不能自动上传');
      }
    }
    const receipt = await dailyUpload.upload(person, date, () => frozen, { beforeWrite: validateSnapshot, mode });
    const groupNotice = mode === 'withdrawn' || !notify || person.status === 'disabled' ? undefined : await notifyDaily?.(person, date, receipt);
    return { receipt, ...(groupNotice && { groupNotice }) };
  }

  function backfillScope(today, { from, to, personIds } = {}) {
    const leads = loadLeads().filter(includeLead);
    const filterSet = Array.isArray(personIds) && personIds.length ? new Set(personIds.map(String)) : null;
    const people = peopleFor(leads, true).filter(person => person.id !== 'manager' && (!filterSet || filterSet.has(person.id)));
    const lastDate = lastBackfillDate(now());
    const active = new Set();
    const addDate = value => {
      if (!value) return;
      const day = validDate(value) ? value : dateFor(value);
      if (day && validDate(day) && day <= lastDate) active.add(day);
    };
    const preview = personnel(leads, people, today, today, () => true);
    for (const day of preview.availableDates) addDate(day);
    for (const lead of leads) {
      addDate(lead.enteredAt);
      addDate(lead.createdAt);
      addDate(lead.wecom?.addedAt);
      for (const event of lead.events || []) addDate(event.occurredAt || event.at);
    }
    const allDates = [...active].sort();
    const earliestDate = allDates[0] || lastDate;
    const resolvedFrom = from && from !== 'auto' ? from : earliestDate;
    const resolvedTo = to && to !== 'auto' ? to : today;
    if (!validDate(resolvedFrom) || !validDate(resolvedTo) || resolvedFrom > resolvedTo || resolvedTo > today) {
      throw new DailyError(400, '请选择有效的历史补传日期范围');
    }
    const end = resolvedTo < lastDate ? resolvedTo : lastDate;
    const dates = allDates.filter(day => day >= resolvedFrom && day <= end);
    return { people, earliestDate, from: resolvedFrom, to: resolvedFrom > end ? resolvedTo : end, dates };
  }

  function backfillRows(rows, date, today) {
    return rows.filter(row => row.status === 'disabled' ? date < today && row.hasBusiness : row.hasBusiness || row.receipt);
  }

  function backfillPreview(today, options = {}) {
    return withReadProjectionSync(() => {
      const { people, earliestDate, from, to, dates } = backfillScope(today, options);
      const personIds = new Set(people.map(person => person.id));
      const { reports } = aggregate(dates, id => personIds.has(id), true);
      let totalRows = 0;
      let toUpload = 0;
      let alreadySynced = 0;
      let skippedLocked = 0;
      const byPerson = new Map();
      const activeDates = [];
      for (let index = 0; index < dates.length; index++) {
        const date = dates[index];
        let dateHasRows = false;
        for (const row of backfillRows(reports[index].activity, date, today)) {
          dateHasRows = true;
          totalRows++;
          const stat = byPerson.get(row.id) || { id: row.id, name: row.name, total: 0, toUpload: 0, synced: 0 };
          stat.total++;
          if (['manual', 'withdrawn'].includes(row.receipt?.mode)) {
            skippedLocked++;
          } else if (row.receipt && row.syncState === 'synced') {
            alreadySynced++;
            stat.synced++;
          } else {
            toUpload++;
            stat.toUpload++;
          }
          byPerson.set(row.id, stat);
        }
        if (dateHasRows) activeDates.push(date);
      }
      return {
        configured: Boolean(dailyUpload && canUpload()),
        earliestDate,
        from,
        to,
        activeDates,
        totalDays: activeDates.length,
        totalRows,
        toUpload,
        alreadySynced,
        skippedLocked,
        skippedPending: 0,
        people: [...byPerson.values()].sort((a, b) => b.toUpload - a.toUpload || b.total - a.total),
      };
    });
  }

  async function runDailyBackfill(today, actor, { from, to, cursorDate, personIds, notify = false, maxUploads = 15, pacingMs = 120 } = {}) {
    if (!dailyUpload || !canUpload()) throw new DailyError(503, '飞书日报上传尚未配置');
    if (leadBusy()) throw new DailyError(409, '客户资料正在更新，请稍后再补传');
    const limit = Math.max(1, Math.min(50, Number.isFinite(Number(maxUploads)) ? Math.floor(Number(maxUploads)) : 15));
    const pace = Math.max(0, Math.min(1000, Number.isFinite(Number(pacingMs)) ? Math.floor(Number(pacingMs)) : 120));
    const scope = withReadProjectionSync(() => backfillScope(today, { from, to, personIds }));
    const personSet = new Set(scope.people.map(person => person.id));
    const startCursor = cursorDate && validDate(cursorDate) ? cursorDate : scope.from;
    const pendingDates = scope.dates.filter(day => day >= startCursor && day <= scope.to);
    let uploaded = 0;
    let skippedSynced = 0;
    let skippedLocked = 0;
    let failed = 0;
    const processedDates = [];
    const details = [];
    const errors = [];
    let nextDate = null;
    let stoppedEarly = false;

    for (let i = 0; i < pendingDates.length; i++) {
      const date = pendingDates[i];
      const report = withReadProjectionSync(() => aggregate([date], id => personSet.has(id), true).reports[0]);
      const rows = backfillRows(report.activity, date, today);
      for (const row of rows) {
        if (['manual', 'withdrawn'].includes(row.receipt?.mode)) {
          skippedLocked++;
          continue;
        }
        if (row.receipt && row.syncState === 'synced') {
          skippedSynced++;
          continue;
        }
        if (uploaded + failed >= limit) {
          nextDate = date;
          stoppedEarly = true;
          break;
        }
        try {
          if (row.syncState === 'needs-review' && dailyUpload.recover) {
            const recovered = await dailyUpload.recover({ id: row.id, name: row.name }, date);
            if (recovered) {
              skippedSynced++;
              details.push({ date, personId: row.id, personName: row.name, status: 'recovered' });
              continue;
            }
          }
          await uploadDaily(row, date, today, actor, { mode: 'backfill', notify });
          uploaded++;
          details.push({ date, personId: row.id, personName: row.name, status: 'uploaded', aiRecognized: row.aiRecognized });
          if (pace > 0 && uploaded + failed < limit) await new Promise(resolve => setTimeout(resolve, pace));
        } catch (error) {
          if (error instanceof SandboxBlocked) throw error;
          failed++;
          const message = error?.message || '补传失败';
          errors.push({ date, personId: row.id, personName: row.name, error: message });
          details.push({ date, personId: row.id, personName: row.name, status: 'failed', error: message });
        }
      }
      if (stoppedEarly) break;
      processedDates.push(date);
    }

    return {
      ok: true,
      earliestDate: scope.earliestDate,
      from: scope.from,
      to: scope.to,
      done: !stoppedEarly,
      nextDate,
      processedDates,
      remainingDates: stoppedEarly ? pendingDates.slice(pendingDates.indexOf(nextDate)).length : 0,
      uploaded,
      skippedSynced,
      skippedLocked,
      skippedPending: 0,
      failed,
      details,
      errors,
    };
  }

  let autoUploading = false;
  let logDate;
  const logged = new Set();
  function logOnce(today, id, date, reason) {
    if (!reportDailyInfo) return;
    if (logDate !== today) {
      logDate = today;
      logged.clear();
    }
    const key = JSON.stringify([id, date, reason]);
    if (logged.has(key)) return;
    reportDailyInfo(today, id, date, reason);
    logged.add(key);
  }

  async function tick(stopped = () => false) {
    const at = now();
    const config = dailySettings(readDailyConfig());
    const profile = readProfile?.();
    const settings = profile?.daily;
    const today = dateFor(at);
    if (autoUploading || stopped()) return;
    if (!canUpload() || !dailyUpload) return logOnce(today, '全部人员', today, '日报上传尚未配置');
    if (leadBusy()) return logOnce(today, '全部人员', today, '客户资料正在更新');
    const automatic = profile ? profile.automation.autoUploadDaily : config.autoUpload;
    autoUploading = true;
    try {
      await notifyDaily?.retry?.(stopped, dailyUpload.receipt);
      const regularDays = settings ? Array.from({ length: settings.catchupDays + 1 }, (_, index) => shiftBusinessDate(today, index - settings.catchupDays))
        : [shiftBusinessDate(today, -1)];
      const queued = new Map(corrections.entries());
      const days = [...new Set([...regularDays, ...Array.from(queued.keys(), key => key.slice(0, 10))])].sort();
      function clearCorrection(key) {
        if (queued.has(key)) transaction(() => {
          if (corrections.get(key) === queued.get(key)) corrections.delete(key);
        });
      }
      const planned = withReadProjectionSync(() => aggregate(days, undefined, true).reports.map((report, index) => {
        const date = days[index];
        return [date, report.activity.map(person => ({ person, allowed: dailyAllowed(person.id, date),
          coverage: writeCoverage(person, date, settings, at) }))];
      }));
      for (const [date, rows] of planned) {
        const due = settings ? at >= (date === today ? dateTime(today, settings.cutoff) :
          dateTime(shiftBusinessDate(date, 1), settings.uploadAt)) : afterTime(at, config.autoUploadAt);
        for (const { person, allowed, coverage } of rows) {
          const key = date + '|' + person.id;
          if (!regularDays.includes(date) && !queued.has(key)) continue;
          if (stopped()) return;
          const log = reason => logOnce(today, person.id, date, reason);
          if (leadBusy()) return log('客户资料正在更新');
          if (person.status === 'disabled') {
            log('人员已停用');
            clearCorrection(key);
            continue;
          }
          if (!allowed) {
            log('首次整理尚未放行该日期');
            continue;
          }
          try {
            if (person.syncState === 'needs-review' && dailyUpload.recover) {
              const recovered = await dailyUpload.recover(person, date);
              if (recovered) {
                if (recovered.mode !== 'backfill') await notifyDaily?.(person, date, recovered);
                continue;
              }
              if (person.operationPending && (!person.operationExistingRecord || locked(person.operationMode))) {
                log('上次上传结果待核对');
                continue;
              }
            }
            if (locked(person.receipt?.mode) || person.receipt && person.syncState === 'synced') {
              log(locked(person.receipt?.mode) ? '已手动锁定' : '日报已同步');
              clearCorrection(key);
              continue;
            }
            if (!automatic) { log('自动上传已关闭'); continue; }
            if (!due) { log(date === today ? '未到截点' : '未到补传时间'); continue; }
            if (!person.hasBusiness && !person.receipt) { log('当天无业务'); continue; }
            if (coverage === 'waiting') { log('采集未覆盖'); continue; }
            await uploadDaily(person, date, today, undefined, { mode: 'automatic' });
            if (coverage === 'catchup') log('采集未覆盖，按已有数据上传');
            clearCorrection(key);
          } catch (error) {
            reportUploadError?.(error, person.id, date);
          }
        }
      }
      for (const key of queued.keys()) {
        if (!planned.some(([date, rows]) => date === key.slice(0, 10) && rows.some(({ person }) => person.id === key.slice(11)))) clearCorrection(key);
      }
    } finally { autoUploading = false; }
  }

  const handle = async (request, authenticatedActor) => {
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
      const owner = actorId(actor);
      const all = hasAllScope(actor);
      const team = actor?.dataScope === 'TEAM';
      const ownWrites = canWriteOwner(actor, owner);
      if (!owner) throw new DailyError(401, '请先登录工作台');
      const at = new Date(now()).toISOString();
      if (request.method === 'GET') {
        if (!['', 'customer-master', 'customer-dossier', 'customer-fill-preview', 'personnel-preview', 'grade-suggestion',
          'purchase-repair-preview', 'funnel-facts', 'deals', 'receipt', 'backfill-preview'].includes(url.searchParams.get('view') || '')) {
          throw new DailyError(404, '找不到这个日报视图');
        }
        if (url.searchParams.get('view') === 'backfill-preview') {
          if (!all) throw new DailyError(403, '仅管理员或老板可补传全员历史日报');
          const today = dateFor(at);
          const from = clean(url.searchParams.get('from') || '');
          const to = clean(url.searchParams.get('to') || '');
          return Response.json(backfillPreview(today, { from, to }), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'receipt') {
          const today = dateFor(at);
          const date = url.searchParams.get('date') ?? today;
          if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
          const receipt = ownWrites ? dailyUpload?.receipt?.(owner, date) ?? null : null;
          return Response.json({ date, receipt }, { headers: noCache });
        }
        // 成交：AI 发现的「可能成交」等确认，加上最近 30 天确认过的成交
        if (url.searchParams.get('view') === 'deals') {
          if (!deals) throw new DailyError(404, '成交记录还没开通');
          const customers = new Map(loadLeads().filter(dealCustomer).map(lead => [lead.id, lead]));
          const leadId = url.searchParams.get('id');
          const projectDeal = row => ({ ...row, canRevoke: canRevokeDeal(actor, row, customers.get(row.customerId)) });
          const canSee = row => canReadDeal(actor, row, customers.get(row.customerId));
          if (leadId) {
            const lead = customers.get(leadId);
            if (!lead) throw new DailyError(404, '找不到这张客户卡');
            const history = deals.forLead(leadId).filter(row => row.status === 'confirmed' && canSee(row))
              .sort((a, b) => b.date.localeCompare(a.date)).map(projectDeal);
            if (!canReadOwner(actor, lead.owner?.id) && !history.length) throw new DailyError(403, '无权访问当前客户的成交');
            return Response.json({ deals: history }, { headers: noCache });
          }
          const pending = deals.pending(row => {
            const lead = customers.get(row.customerId);
            return lead?.owner?.id && canReadOwner(actor, lead.owner.id);
          }).map(row => {
            const lead = customers.get(row.customerId);
            return { ...row, ownerId: lead.owner.id, ownerName: lead.owner.name, canConfirm: mayEditCustomer(lead, actor) };
          });
          return Response.json({ pending, recent: deals.recent(canSee).map(projectDeal) }, { headers: noCache });
        }
        if (url.searchParams.get('view') === 'purchase-repair-preview') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          const purchase = gradeSuggestions?.rating?.(lead);
          if (!purchase) throw new DailyError(404, '尚未开通购买事项评级');
          return Response.json(purchaseRepairPreview(purchase), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-master') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          const { automaticGrade } = projectCustomer(lead, actor);
          return Response.json({ ...customerMaster.view(lead), ...(automaticGrade && { automaticGrade }) }, { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-dossier') {
          if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
          return Response.json(dossiers.view(masterLead(actor, url.searchParams.get('id'))), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-fill-preview') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          return Response.json(await customerMaster.preview(lead.id), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'funnel-facts') {
          if (!funnelLedger) throw new DailyError(404, '漏斗事实台账尚未启用');
          const id = url.searchParams.get('id');
          const date = url.searchParams.get('date') ?? dateFor(at);
          if (!validDate(date) || date > dateFor(at)) throw new DailyError(400, '请选择有效的业务日期');
          const leads = loadLeads().filter(includeLead);
          if (id !== null) checkLead(leads.find(item => item.id === id), actor);
          const readable = new Set(leads.filter(lead => canReadOwner(actor, lead.owner?.id)).map(lead => lead.id));
          const { histories, coverage } = funnelLedger.read();
          const events = histories.filter(history => {
            const latest = history.at(-1);
            return latest && (id === null || latest.customerId === id) && (latest.customerId ? readable.has(latest.customerId)
              : canReadOwner(actor, latest.businessOwner)) && history.some(event =>
              event.businessDate === date || (event.adjustmentAt && dateFor(event.adjustmentAt) === date));
          });
          return Response.json({ date, events, coverage }, { headers: noCache });
        }
        const leads = loadLeads().filter(includeLead);
        const people = peopleFor(leads);
        if (!all && !team && !people.some(p => p.id === owner)) throw new DailyError(403, '销售账号无效');
        const scopedLeads = leads.filter(lead => canReadOwner(actor, lead.owner?.id));
        const scopedPeople = people.filter(person => canReadOwner(actor, person.id));
        if (url.searchParams.get('view') === 'personnel-preview') {
          const today = dateFor(at);
          const date = url.searchParams.get('date') ?? today;
          if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
          const report = reportFor(leads, scopedPeople, date, today, lead => canReadOwner(actor, lead.owner?.id));
          const { preview, activity, activityTotal } = report;
          for (const key of ['reviews', 'appointments', 'diagnoses']) {
            preview[key] = preview[key].map(item => {
              const onBehalfOf = can(actor, 'facts:confirm-for-owner') && item.owner?.id !== owner &&
                canReadOwner(actor, item.owner?.id) ? item.owner?.id : undefined;
              return { ...item, canConfirm: Boolean(onBehalfOf || mayEditCustomer(item, actor)), ...(onBehalfOf && { onBehalfOf }) };
            });
          }
          const receipt = ownWrites ? activity.find(row => row.id === owner)?.receipt : null;
          const scopedIds = new Set(scopedLeads.map(lead => lead.id));
          const pending = date === today ? report.pendingPlans.filter(item => scopedIds.has(item.id)) : [];
          const manualTargets = scopedLeads.filter(lead => mayEditCustomer(lead, actor)).map(lead => ({ id: lead.id, name: lead.name }));
          const pendingReviews = ownWrites ? pendingReviewItems(preview).filter(item => !team || manualTargets.some(lead => lead.id === item.id)) : [];
          return Response.json({ ...preview, pending, activity, activityTotal, receipt, manualTargets, at, firstResponse: report.firstResponse,
            pendingReviews, batchVersion: batchVersion(date, owner, pendingReviews),
            overdueDaily: all && date === today ? overdueRows(Date.parse(at))
              .map(({ id, name, dailyStatus }) => ({ id, name, dailyStatus })) : [],
          }, { headers: noCache });
        }
        if (url.searchParams.get('view') === 'grade-suggestion') {
          if (!gradeSuggestions) throw new DailyError(404, '此工作台暂未开启 AI 初评');
          const lead = checkLead(leads.find(item => item.id === url.searchParams.get('id')), actor);
          return Response.json(gradeSuggestions.inspect(lead), { headers: noCache });
        }
        const report = makeDailyReport(leads, people, at, readMessages, undefined, gradeSuggestions?.rating, readRecordings, dateFor, gradeOf);
        report.firstResponse = firstResponse?.stats(leads, scopedPeople, report.date);
        if (!all) {
          const ids = new Set(scopedPeople.map(person => person.id));
          report.rows = report.rows.filter(row => ids.has(row.id));
          report.pending = report.pending.filter(item => scopedLeads.some(lead => lead.id === item.id));
          report.total = Object.fromEntries(['followed', 'chatFollowed', 'manualFollowed', 'followEvents'].map(key =>
            [key, report.rows.reduce((total, row) => total + row[key], 0)]));
          report.total.pending = report.pending.length;
        }
        return Response.json(report, { headers: noCache });
      }
      if (request.method !== 'POST') throw new DailyError(405, '操作方式不支持');
      if (!request.headers.get('content-type')?.startsWith('application/json')) throw new DailyError(415, '提交格式有误');
      const raw = await request.text();
      if (raw.length > 8192) throw new DailyError(413, '提交内容过长');
      const amountNotation = new WeakSet();
      const body = JSON.parse(raw, function (key, value, context) {
        if ((key === 'amount' || key === 'paid') && typeof value === 'number' && /e/i.test(context?.source)) {
          amountNotation.add(this);
        }
        return value;
      });
      assertActorCurrent(actor);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new DailyError(400, '提交内容有误');
      if (['deal-confirm', 'deal-dismiss', 'deal-add', 'deal-revoke'].includes(body.action)) {
        if (!deals) throw new DailyError(404, '成交记录还没开通');
        if (amountNotation.has(body) && ['deal-add', 'deal-confirm'].includes(body.action)) {
          throw new DailyError(400, '成交金额和收款金额请用普通小数填写');
        }
        const result = transaction(() => syncDealCrm((() => {
          const existing = body.action === 'deal-add' ? null : deals.get(String(body.dealId || ''));
          if (body.action !== 'deal-add' && !existing) throw new DailyError(404, '找不到这笔成交，请刷新');
          const id = body.action === 'deal-add' ? body.id : existing.customerId;
          const lead = loadLeads().find(item => item.id === id && dealCustomer(item));
          if (body.action === 'deal-revoke') {
            if (!canRevokeDeal(actor, existing, lead)) throw new DailyError(403, '无权撤销这笔成交');
            return deals.revoke(owner, existing.id, body.reason);
          }
          if (!lead) throw new DailyError(404, '找不到这张客户卡');
          if (!canReadOwner(actor, lead.owner?.id) || !mayEditCustomer(lead, actor)) {
            throw new DailyError(403, '请由负责这个客户的销售处理成交');
          }
          if (body.action === 'deal-add') return deals.add(owner, lead, body);
          return body.action === 'deal-confirm' ? deals.confirm(owner, existing.id, body, lead) : deals.dismiss(owner, existing.id);
        })()));
        const latest = loadLeads().find(item => item.id === result.customerId && dealCustomer(item));
        const lead = latest && canReadOwner(actor, latest.owner?.id) ? projectCustomer(latest, actor) : null;
        return Response.json({ ok: true, deal: result, lead }, { headers: noCache });
      }
      if (body.action === 'funnel-coverage' && funnelLedger) {
        funnelLedger.declareCoverage(actor, body.kind, body.start, dateFor(at));
        return Response.json({ ok: true }, { headers: noCache });
      }
      if (body.action === 'funnel-fact' && funnelLedger) {
        const fact = transaction(() => {
          const lead = body.id == null ? null : checkLead(loadLeads().find(item => item.id === body.id), actor);
          if (!lead && all && body.onBehalfOf === undefined) throw new DailyError(403, '请选择事实归属销售');
          const effectiveActor = delegate(actor, body);
          const target = lead?.owner?.id ?? (effectiveActor.onBehalfOf || owner);
          if (!peopleFor(loadLeads().filter(includeLead)).some(person => person.id === target)) throw new DailyError(403, '销售账号无效');
          return funnelLedger.save(effectiveActor, lead, body, at);
        });
        return Response.json({ fact }, { headers: noCache });
      }
      if (['purchase-select', 'purchase-decision', 'purchase-fact'].includes(body.action)) {
        const lead = masterLead(actor, body.id);
        if (!mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责销售处理此购买事项');
        const current = transaction(() => {
          if (!mayEditCustomer(masterLead(actor, lead.id), actor)) throw new DailyError(403, '客户归属已更新');
          return updateLead(lead.id, latest => purchaseChange(latest, owner, peopleFor([latest]), body, at));
        });
        return Response.json(gradeSuggestions.rating(current), { headers: noCache });
      }
      if (body.action === 'dossier-edit') {
        if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
        const dossier = transaction(() => {
          const lead = masterLead(actor, body.id);
          if (!all && !mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责销售更新档案');
          return dossiers.edit(lead, all ? null : owner, body);
        });
        queueDossier(body.id);
        return Response.json(dossier, { headers: noCache });
      }
      if (body.action === 'dossier-repair-preview' || body.action === 'dossier-organize') {
        if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
        const lead = masterLead(actor, body.id);
        const dryRun = body.action === 'dossier-repair-preview';
        if (!dryRun && !mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责销售整理资料');
        if (leadBusy(lead.id)) throw new DailyError(409, '客户资料正在更新，请稍后重试');
        const refresh = () => loadLeads().find(item => item.id === lead.id);
        const preview = await dossiers.organize(lead, refresh, { dryRun, retry: body.retry === true, maxBatches: 1 });
        const latest = masterLead(actor, lead.id);
        if (latest.owner?.id !== lead.owner?.id) throw new DailyError(409, '客户归属已更新，请刷新后重试');
        return Response.json(dryRun ? preview : dossiers.view(latest), { headers: noCache });
      }
      if (body.action === 'master-upload') {
        const lead = masterLead(actor, body.id);
        if (!mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责销售上传客户');
        if (leadBusy(lead.id)) throw new DailyError(409, '客户资料正在更新，请稍后上传');
        return Response.json(await customerMaster.upload(lead.id), { headers: noCache });
      }
      if (body.action === 'daily-backfill') {
        if (!all) throw new DailyError(403, '仅管理员或老板可补传全员历史日报');
        const today = dateFor(at);
        return Response.json(await runDailyBackfill(today, actor, {
          from: clean(body.from || ''),
          to: clean(body.to || ''),
          cursorDate: clean(body.cursorDate || ''),
          personIds: Array.isArray(body.personIds) ? body.personIds : undefined,
          notify: body.notify === true,
          maxUploads: body.maxUploads,
          pacingMs: body.pacingMs,
        }), { headers: noCache });
      }
      if (['daily-upload', 'daily-confirm-upload', 'daily-finalize', 'daily-withdraw'].includes(body.action)) {
        if (!dailyUpload || !ownWrites) throw new DailyError(403, '请由销售上传自己的日报');
        if (!canUpload()) throw new DailyError(503, '日报上传尚未配置');
        const today = dateFor(at);
        const date = clean(body.date);
        if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
        const leads = loadLeads().filter(includeLead);
        const person = peopleFor(leads).find(item => item.id === owner);
        if (!person) throw new DailyError(403, '销售账号无效');
        if (leadBusy()) throw new DailyError(409, '客户资料正在更新，请稍后上传');
        const batch = body.action === 'daily-confirm-upload';
        if (batch) {
          if (!canUpload() || !commitReviewChanges) throw new DailyError(503, '日报上传尚未配置');
          transaction(() => {
            const scoped = loadLeads().filter(lead => includeLead(lead) && lead.owner?.id === owner);
            prepareBatch(scoped, actor, date, pendingReviewItems(personnel(scoped, [person], date, today)), body);
          });
        }
        const mode = body.action === 'daily-finalize' ? 'manual' : body.action === 'daily-withdraw' ? 'withdrawn' : undefined;
        return Response.json(await uploadDaily(person, date, today, actor, { mode }), { headers: noCache });
      }
      const leads = loadLeads();
      const reportLeads = leads.filter(includeLead);
      const people = peopleFor(reportLeads);
      const index = leads.findIndex(item => item.id === body.id);
      if (!all && !people.some(p => p.id === owner)) throw new DailyError(403, '销售账号无效');
      const lead = checkLead(leads[index], actor);
      const reviewConfirmation = ['communication-confirm', 'appointment-confirm', 'diagnosis-confirm'].includes(body.action);
      if (!mayEditCustomer(lead, actor) && !reviewConfirmation && !['grade-suggest', 'communication-suggest', 'appointment-suggest', 'diagnosis-suggest'].includes(body.action)) {
        throw new DailyError(403, '请由负责销售更新客户和确认日报');
      }
      if (body.action === 'diagnosis-suggest' || body.action === 'diagnosis-confirm') {
        if (!diagnosisReviews) throw new DailyError(404, '此工作台暂未开启诊断完成确认');
        const date = clean(body.date);
        if (!validDate(date) || date > dateFor(at)) throw new DailyError(400, '请选择有效的统计日期');
        if (body.action === 'diagnosis-suggest') {
          await diagnosisReviews.suggest(lead, date);
          checkLead(loadLeads().find(item => item.id === lead.id), actor);
        } else {
          confirmReview(diagnosisReviews, lead.id, actor, date, body);
        }
        return Response.json({ ok: true }, { headers: noCache });
      }
      if (body.action === 'appointment-suggest' || body.action === 'appointment-confirm') {
        if (!appointmentReviews) throw new DailyError(404, '此工作台暂未开启预约确认');
        const date = clean(body.date);
        if (!validDate(date) || date > dateFor(at)) throw new DailyError(400, '请选择有效的统计日期');
        if (body.action === 'appointment-suggest') {
          await appointmentReviews.suggest(lead, date);
          checkLead(loadLeads().find(item => item.id === lead.id), actor);
        } else {
          confirmReview(appointmentReviews, lead.id, actor, date, body);
        }
        return Response.json({ ok: true }, { headers: noCache });
      }
      if (body.action === 'communication-suggest' || body.action === 'communication-confirm') {
        if (!communicationReviews) throw new DailyError(404, '此工作台暂未开启沟通确认');
        const date = clean(body.date);
        if (!validDate(date) || date > dateFor(at)) throw new DailyError(400, '请选择有效的统计日期');
        if (body.action === 'communication-suggest') {
          await communicationReviews.suggest(lead, date);
          checkLead(loadLeads().find(item => item.id === lead.id), actor);
        } else {
          confirmReview(communicationReviews, lead.id, actor, date, body);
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
      const saved = updateLead(lead.id, current => {
        if (!mayEditCustomer(checkLead(current, actor), actor)) throw new DailyError(403, '客户归属已更新');
        return mutate(current, body, owner, people, at);
      });
      queueDossier(saved.id);
      return Response.json({ ok: true, lead: projectCustomer(saved, actor) }, { headers: noCache });
    } catch (error) {
      const known = error instanceof RequestError || error instanceof DailyError || error instanceof GradeSuggestionError ||
        error instanceof CommunicationReviewError || error instanceof AppointmentReviewError || error instanceof DiagnosisReviewError ||
        error instanceof CustomerMasterError || error instanceof DailyUploadError || error instanceof DossierError ||
        error instanceof CustomerAnalysisError || error instanceof FeishuApiError || error instanceof WorkbenchStorageError || error instanceof SandboxBlocked;
      return Response.json({ error: known ? error.message : error instanceof SyntaxError ? '提交内容有误' : '日报操作暂不可用',
        ...(error instanceof SandboxBlocked && { code: error.code }) },
        { status: known ? error.status : error instanceof SyntaxError ? 400 : 500, headers: noCache });
    }
  };
  return Object.assign(handle, { tick, reviewRows, overdueRows, aggregate });
}
