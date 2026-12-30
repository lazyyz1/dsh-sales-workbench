import { filterFinancial, forViewer } from './customer-finance.mjs';
import { salesCapabilities } from './core/r4-routes.mjs';
import { dailyAccountAccess } from './daily-account-access.mjs';
import { dailyAccountId, dailyAccountPreview, dailyStatuses } from './daily-accounts.mjs';
import { dailyMetrics, dailyPreview, dailyWindow, dealRegistrationTime } from './daily-metrics.mjs';
import { executeDealCommand } from './modules/crm-v2/deal-command.mjs';
import { sabcGradeView } from './modules/crm-v2/legacy-mapping.mjs';
import { isPipelineProspect } from './modules/crm-v2/view.mjs';
import { actorId, assertActorCurrent, can, canReadOwner, canWriteOwner, hasAllScope } from './core/authorization.mjs';
import { RequestError } from './core/request-error.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { GradeSuggestionError, intentRulesVersion, manualGradeLocked } from './sales-grading.mjs';
import { CommunicationReviewError } from './communication-review.mjs';
import { AppointmentReviewError } from './appointment-review.mjs';
import { DiagnosisReviewError } from './diagnosis-review.mjs';
import { CustomerMasterError, isMasterCustomer } from './customer-master.mjs';
import { DossierError } from './customer-dossier.mjs';
import { planPermission } from './plan-contact.mjs';
import { purchaseEditableFields, purchaseGrades, purchasePlanApplies, purchaseRepairPreview, purchaseRulesVersion } from './purchase-grading.mjs';
import { DailyUploadError } from './daily-upload.mjs';
import { SandboxBlocked } from './sandbox.mjs';
import { CustomerAnalysisError } from './customer-analysis.mjs';
import { FeishuApiError } from './feishu-api.mjs';
import { WorkbenchStorageError } from './store/index.mjs';
import { projectionValue, withReadProjectionSync } from './store/projection.mjs';
import { visibleCustomerEvent, customerLifecycle, manualQueueStates, queueLabels } from './customer-lifecycle.mjs';
import { customerEvidence } from './customer-evidence.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { outgoingMessageKind } from './outgoing-message.mjs';
import { dateInTimezone, instantForDate, localBusinessInstant, shiftBusinessDate, validBusinessDate } from './business-clock.mjs';

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
export const businessDayStart = value => Date.parse(businessDate(value) + 'T00:00:00+08:00');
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
  // Old lead documents retain their original fields and audit events in storage.
  const { firstResponse, followupResponse, ...customer } = withBackfillIds(lead);
  if (customer.events) customer.events = customer.events.filter(visibleCustomerEvent);
  return { ...customer, queueStatus, stage, ...activePlan,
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

export function createSalesDaily({ storage, loadLeads, updateLead, transaction = work => work(), peopleFor: listPeople, dailyPeople = () => ({ accounts: new Map() }), gradeSuggestions, communicationReviews, readRecordings,
  projectCustomer = (lead, actor) => salesCustomerCard(lead, null, actor),
  appointmentReviews, reconcileAutoStage, diagnosisReviews, customerMaster, dailyUpload, dossiers, queueDossier = () => {},
  includeLead = () => true, leadBusy = () => false, readDailyConfig = () => ({}),
  uploadConfigured = Boolean(dailyUpload), now = Date.now, reportUploadError, ai, funnelLedger, deals,
  readProfile, dateFor = value => dateInTimezone(value, readProfile?.().timezone), uploadTargetVersion, notifyDaily, gradeOf, gradeView,
  paused = () => false, tenantForDaily, readInputs, readScreenshots = () => [], sourceTimes = () => [], runState = new Map(),
  changes, mixedReceipts, recordAcquisitionReceipt }) {
  const canUpload = () => typeof uploadConfigured === 'function' ? uploadConfigured() : uploadConfigured;
  const dateTime = (date, time) => instantForDate(date, time, readProfile?.().timezone);
  const peopleFor = (leads, includeDisabled = false, roster = listPeople) => roster(leads, { includeDisabled }).filter(person =>
    person.status !== 'dismissed' && (includeDisabled || person.status !== 'disabled'));
  const locked = mode => mode === 'manual' || mode === 'withdrawn';
  const dealCustomer = lead => isMasterCustomer(lead) && includeLead(lead);
  const canReadDeal = (actor, row, lead) => actor.customers ? Boolean(lead && actor.customers.access(lead))
    : canReadOwner(actor, row.ownerId) || Boolean(lead && canReadOwner(actor, lead.owner?.id));
  const canRevokeDeal = (actor, row, lead) => row.status === 'confirmed' && canReadDeal(actor, row, lead) &&
    Boolean(lead && mayEditCustomer(lead, actor));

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
    if (actor.customers) actor.customers.requireCustomer(lead);
    else if (!canReadOwner(actor, lead.owner?.id)) throw new DailyError(403, '无权访问当前客户的原文或待办');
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
        const target = body.purchaseId ?? purchase?.active?.id;
        const channel = clean(body.outreachChannel) || purchase?.active?.restriction?.allowance?.channel;
        const permission = planPermission(next, purchase, { title:nextStep, day:nextAt, purchaseId:target, channel });
        if (permission.code) throw new RequestError(409, permission.message, { code:permission.code });
        next.nextPurchaseId = permission.purchaseId;
        next.nextOutreachChannel = channel || (permission.channel === 'phone' ? '电话' :
          permission.channel === 'wecom_text' ? '微信' : null);
        if (!purchasePlanApplies({ ...next, nextAt, nextStep }, purchase)) {
          throw new DailyError(409, '安排主动触达需确认购买事项、客户许可的渠道及日期');
        }
      }
      if (grade && !grades.includes(grade)) throw new DailyError(400, '等级请选择 S、A、B 或 C');
      if (gradeReason.length > 200) throw new DailyError(400, '分级理由最多 200 字');
      if (planChanged && !nextStep && !nextAt) {
        delete next.nextPurchaseId;
        delete next.nextOutreachChannel;
      }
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

  // Determine scope before applying customer/team filters. A hidden second
  // operator must still prevent disclosure of the combined account receipt.
  function accountInputs(date, input = {}) {
    const profile = readProfile?.();
    const window = dailyWindow(date, profile);
    const rosterStart = dailyWindow(shiftBusinessDate(date, -29), profile).start;
    return { date, window, rosterStart, tenant:tenantForDaily?.(),
      leads: input.leads ?? loadLeads().filter(includeLead), deals: input.deals ?? deals?.all(),
      recordings: input.recordings ?? readRecordings,
      screenshots: input.screenshots ?? readScreenshots(window.start, window.end),
      ...readInputs?.(window.start, window.end, rosterStart) };
  }

  function accessDirectory(date, directory = dailyPeople(), input) {
    const day = accountInputs(date, input);
    const operators = new Map();
    dailyAccountPreview({ ...day, directory, operators });
    const scoped = dailyAccountAccess(directory, day.window, operators, day.tenant, mixedReceipts?.(date));
    return { ...scoped, day };
  }

  function reportFor(leads, people, date, today, input = {}) {
    const profile = readProfile?.();
    const window = dailyWindow(date, profile);
    const recordings = input.recordings ?? readRecordings;
    const screenshots = readScreenshots(window.start, window.end);
    const inputs = readInputs?.(window.start, window.end);
    const allDeals = input.deals ?? deals?.all();
    const preview = dailyPreview({ date, today, window, people, leads, recordings, screenshots, ...inputs, deals: allDeals });
    const report = reportWithStatus(preview);
    const receiptIds = dailyUpload?.accountIds?.(date);
    if (!receiptIds?.length) return report;

    // Only the upload status comes from work accounts. Keep person metrics and snapshots intact.
    const directory = accessDirectory(date, input.directory ??= dailyPeople(), { leads, deals: allDeals, recordings, screenshots });
    const allowed = new Set(people.map(person => person.id));
    const visible = (_id, account) => account?.employeeId && allowed.has(account.employeeId);
    const accountPreview = dailyAccountPreview({ ...directory.day, today, directory, visible, companyRollup: false,
      receiptIds, receipt: dailyUpload.receipt });
    const accountActivity = reportWithStatus(accountPreview).activity.map(row =>
      ({ ...row, employeeId: directory.accounts.get(row.id)?.employeeId }));
    const statuses = dailyStatuses(report.activity, accountActivity);
    for (const row of report.activity) row.dailyStatus = statuses.get(row.id);
    return report;
  }

  function accountReport(date, today, visible, directory = visible ? accessDirectory(date) : dailyPeople(), companyRollup = !visible, dealAccess) {
    const day = directory.day ?? accountInputs(date);
    const focusAt = Math.min(now(), day.window.end - 1);
    const preview = dailyAccountPreview({ ...day, today, directory, visible, companyRollup, dealAccess,
      focusFor: date===today || date===shiftBusinessDate(today,-1) ? lead=>lead.crmV2 && isPipelineProspect(lead,sabcGradeView(lead.crmV2,focusAt)) : undefined,
      receiptIds: dailyUpload?.accountIds?.(date), receipt: dailyUpload?.receipt });
    return reportWithStatus(preview);
  }

  function dealDetails(actor, params, date, today, visible) {
    if (!deals) throw new DailyError(404, '成交记录还没开通');
    if ([...params.keys()].some(key => !['view', 'date', 'accountId'].includes(key) || params.getAll(key).length !== 1)) {
      throw new DailyError(400, '查询参数有误');
    }
    const accountId = params.get('accountId');
    if (accountId !== null && !accountId.trim()) throw new DailyError(400, '请选择有效的企微号');
    const window = dailyWindow(date, readProfile?.());
    return transaction(() => {
      assertActorCurrent(actor);
      const tenant = tenantForDaily?.() ?? actor.tenantId;
      const directory = accessDirectory(date);
      const account = directory.accounts.get(accountId);
      if ((tenant && actor.tenantId && actor.tenantId !== tenant) ||
          (accountId && (!visible(accountId, account) || (tenant && account?.tenant && tenant !== account.tenant)))) {
        throw new DailyError(403, '无权查看该企微号');
      }
      const details = [], flags = new Map();
      const { totals } = dailyAccountPreview({ date, today, window, tenant, directory,
        leads: directory.day.leads.filter(dealCustomer), deals: directory.day.deals,
        visible: (id, row) => (!accountId || id === accountId) && visible(id, row),
        dealAccess: actor.customers.access,
        onDeal(lead, deal, wecomAccountId) {
          if (!flags.has(lead.id)) flags.set(lead.id, actor.customers.audit(lead, 'detail', 'deals'));
          details.push({ dealId: deal.id, customerId: lead.id, customerName: lead.name || deal.customerName || '',
            product: deal.product ?? '', amount: deal.amount, paid: deal.paid ?? 0, date: deal.date ?? '',
            confirmedAt: dealRegistrationTime(deal), confirmedOwnerName: deal.ownerName || '',
            currentOwnerName: lead.owner?.name || '', wecomAccountId, readOnly: flags.get(lead.id).readOnly });
        },
      });
      const { sales, payments, saleAmount, paymentAmount } = totals;
      return { date, accountId, summary: { sales, payments, saleAmount, paymentAmount }, dealDetails: details };
    });
  }

  function reportWithStatus(preview) {
    const { date } = preview;
    const snapshots = preview.rows.map(metrics => ({ metrics, activity: { id: metrics.id, name: metrics.name,
      ...(metrics.status && { status: metrics.status }), newCustomers: metrics.wechatAdded, phoneCalls: metrics.phoneCalls,
      recordingsImported: metrics.phoneCalls, followed: 0, due: 0, overdue: 0 } }));
    const activity = snapshots.map(({ metrics, activity: row }, i) => {
      const sync = dailyUpload?.status?.(metrics, date, snapshots[i]) ||
        { receipt: dailyUpload?.receipt?.(row.id, date) ?? null };
      const hasBusiness = dailyMetrics.some(({ id }) => metrics[id] > 0);
      const dailyStatus = sync.receipt?.mode === 'withdrawn' ? '已撤回' : sync.receipt?.mode === 'manual' ? '已手动锁定' :
        sync.syncState === 'needs-review' ? '上次上传待核对' : sync.syncState === 'retryable' ? '上传待重试' :
        sync.syncState === 'updated' ? '有改动，要重新上传' : sync.receipt ? '已上传' : hasBusiness ? '待上传' : '今天没业务';
      return { ...row, ...sync, hasBusiness, dailyStatus };
    });
    return { preview, activity, snapshots, activityTotal: { ...preview.totals, followed: 0, pending: 0,
      recordingsImported: preview.totals.phoneCalls }, pendingPlans: [], firstResponseSamples: [] };
  }

  function aggregate(dates, scoped = () => true, includeDisabled = false, at = now()) {
    if (paused()) return { people: [], focus: [], reports: dates.map(date => ({ preview: { date, rows: [], totals: {}, coverage: {} },
      activity: [], snapshots: [], activityTotal: {}, pendingPlans: [], firstResponseSamples: [] })) };
    const leads = loadLeads().filter(includeLead);
    const people = peopleFor(leads, includeDisabled)
      .filter(person => person.id !== 'manager' && scoped(person.id));
    const cache = new Map();
    const input = { deals: deals?.all() || [], recordings: lead => {
      if (!cache.has(lead.id)) cache.set(lead.id, readRecordings?.(lead) || []);
      return cache.get(lead.id);
    } };
    const today = dateFor(at);
    // Only the board requests its live focus list. Scheduled and manual daily rows never read grades.
    const visible = new Set(people.map(p => p.id));
    const tenant = tenantForDaily?.();
    const candidates = includeDisabled ? [] : leads.filter(lead => visible.has(lead.owner?.id) && isMasterCustomer(lead) &&
      (!tenant || !lead.tenantKey || lead.tenantKey === tenant));
    const hasCrm = candidates.some(lead => lead.crmV2);
    const focus = candidates.flatMap(lead => {
      const { isClosed, activePlan } = customerLifecycle(lead);
      // 尚未迁移的工作台仍显示旧等级，迁移后和看板共用 CRM 评级与终态。
      if (!lead.crmV2 && (hasCrm || isClosed)) return [];
      const view = lead.crmV2 ? sabcGradeView(lead.crmV2, at) : gradeView?.(lead);
      const item = !view && !gradeOf && gradeSuggestions?.rating?.(lead)?.active;
      const grade = view ? view.grade : gradeOf ? gradeOf(lead) :
        item ? item.effective?.cleared ? '' : item.effective?.grade || item.candidate?.grade : lead.grade;
      return isPipelineProspect(lead, { grade, nonTarget: view?.nonTarget ?? lead.chatGrade?.nonTarget })
        ? [{ id: lead.id, name: lead.name, personId: lead.owner.id, grade, nextAt: activePlan.nextAt || null }] : [];
    });
    return { reports: dates.map(date => reportFor(leads, people, date, today, input)), people, focus };
  }

  function reviewRows(at, date = dateFor(at), scoped) {
    if (paused()) return [];
    return withReadProjectionSync(() => {
      const directory = accessDirectory(date);
      const visible = scoped && ((_id, account) => account?.employeeId && scoped(account.employeeId));
      return accountReport(date, dateFor(at), visible, directory).activity.map(row =>
        ({ ...row, employeeId: directory.accounts.get(row.id)?.employeeId }));
    });
  }

  function overdueRows() {
    return [];
  }

  function confirmReview(review, leadId, actor, date, body) {
    transaction(() => {
      const lead = checkLead(loadLeads().find(item => item.id === leadId), actor);
      review.confirm(lead, date, delegate(actor, body), body);
    });
  }


  function lastBackfillDate(at) {
    const day = dateFor(at);
    const cutoff = readProfile?.().daily.cutoff || '22:00';
    return at >= dateTime(day, cutoff) ? day : shiftBusinessDate(day, -1);
  }

  async function uploadDaily(person, date, today, actor, { mode, snapshot, roster, revision } = {}) {
    if (paused()) throw new DailyError(503, '日报已暂停');
    const visible = (id, account) => id === person.id && (['automatic', 'backfill'].includes(mode) || account?.employeeId === actorId(actor));
    const system = mode === 'automatic' || mode === 'backfill';
    const tenant = tenantForDaily?.();
    const current = () => accountReport(date, today, visible, system ? dailyPeople() : accessDirectory(date)).snapshots[0];
    const frozen = snapshot || current();
    if (!frozen) throw new DailyError(409, '该号已不在可上传的日报名单');
    const targetVersion = uploadTargetVersion?.();
    const businessRevision = readProfile?.().revision;
    function validateSnapshot() {
      assertActorCurrent(actor);
      if (paused()) throw new DailyError(503, '日报已暂停');
      if (mode === 'backfill' && date > lastBackfillDate(now())) throw new DailyError(409, '未到当前日报截点，请稍后补传');
      if (tenant !== tenantForDaily?.() || leadBusy() || readProfile?.().revision !== businessRevision || uploadTargetVersion?.() !== targetVersion ||
          (snapshot && changes ? changes.current(date) !== revision : JSON.stringify(current()) !== JSON.stringify(frozen))) {
        throw new DailyError(409, '日报证据有更新，请刷新后再上传');
      }
      if (mode === 'automatic' && readProfile && !readProfile().automation.autoUploadDaily) {
        throw new DailyError(409, '当前人员或日报设置不允许自动上传');
      }
    }
    const receipt = await dailyUpload.upload(frozen.metrics, date, () => frozen, { beforeWrite: validateSnapshot, mode });
    recordAcquisitionReceipt?.({ date, accountId: person.id, mode, recordId: receipt?.recordId ?? null,
      refs: frozen.metrics.acquisitionRefs ?? [], mixedOperators: Boolean(frozen.metrics.mixedOperators),
      recordedAt: new Date(now()).toISOString() });
    if (!roster) await dailyUpload.ensureViews?.([frozen.metrics]);
    return { receipt };
  }

  function backfillScope(today, { from, to, personIds } = {}) {
    const directory = dailyPeople();
    const leads = loadLeads().filter(lead => includeLead(lead) && (!directory.includes || directory.includes(lead)));
    const customerIds = new Set(leads.map(lead => lead.id));
    const filterSet = Array.isArray(personIds) && personIds.length ? new Set(personIds.map(String)) : null;
    const visible = id => !filterSet || filterSet.has(id);
    const lastDate = lastBackfillDate(now());
    const active = new Set();
    const addDate = value => {
      if (!value) return;
      const day = validDate(value) ? value : dateFor(value);
      if (day && validDate(day) && day <= lastDate) active.add(day);
    };
    const addInstant = value => {
      if (!value) return;
      const day = dateFor(value);
      if (day) addDate(new Date(value).getTime() >= dailyWindow(day, readProfile?.()).end ? shiftBusinessDate(day, 1) : day);
    };
    for (const at of sourceTimes()) addInstant(at);
    for (const deal of deals?.all() || []) {
      if (customerIds.has(deal.customerId)) addInstant(dealRegistrationTime(deal));
    }
    for (const lead of leads) {
      addInstant(lead.wecom?.addedAt || lead.enteredAt);
      for (const call of readRecordings?.(lead) || []) addInstant(call.uploadedAt);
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
    if (from === to && validDate(from) && from <= end && !dates.includes(from)) dates.push(from);
    return { visible, earliestDate, from: resolvedFrom, to: resolvedFrom > end ? resolvedTo : end, dates };
  }

  function backfillRows(rows, singleDay) {
    return singleDay ? rows : rows.filter(row => row.hasBusiness || row.receipt);
  }

  function backfillPreview(today, options = {}) {
    return withReadProjectionSync(() => {
      const { visible, earliestDate, from, to, dates } = backfillScope(today, options);
      const directory = dailyPeople();
      let totalRows = 0;
      let toUpload = 0;
      let alreadySynced = 0;
      let skippedLocked = 0;
      const byPerson = new Map();
      const activeDates = [];
      for (const date of dates) {
        let dateHasRows = false;
        for (const row of backfillRows(accountReport(date, today, visible, directory).activity, options.from === date && options.to === date)) {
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

  async function runDailyBackfill(today, actor, { from, to, cursorDate, personIds, maxUploads = 15, pacingMs = 120 } = {}) {
    if (!dailyUpload || !canUpload()) throw new DailyError(503, '飞书日报上传尚未配置');
    if (leadBusy()) throw new DailyError(409, '客户资料正在更新，请稍后再补传');
    const limit = Math.max(1, Math.min(50, Number.isFinite(Number(maxUploads)) ? Math.floor(Number(maxUploads)) : 15));
    const pace = Math.max(0, Math.min(1000, Number.isFinite(Number(pacingMs)) ? Math.floor(Number(pacingMs)) : 120));
    const scope = withReadProjectionSync(() => backfillScope(today, { from, to, personIds }));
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
      const report = withReadProjectionSync(() => accountReport(date, today, scope.visible, dailyPeople()));
      const rows = backfillRows(report.activity, from === date && to === date);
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
          await uploadDaily(row, date, today, actor, { mode: 'backfill' });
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
  async function tick(stopped = () => false) {
    if (paused() || autoUploading || stopped()) return;
    const at = now(), today = dateFor(at);
    const profile = readProfile?.();
    if (!(profile ? profile.automation.autoUploadDaily : dailySettings(readDailyConfig()).autoUpload) ||
        !canUpload() || !dailyUpload || leadBusy()) return;
    autoUploading = true;
    try {
      const suppressedThrough = runState.get('table-only-through') || '';
      await notifyDaily?.retry?.(stopped, date => date > suppressedThrough);
      const window = dailyWindow(today, profile);
      const due = at >= window.end;
      const yesterday = shiftBusinessDate(today, -1);
      const armed = runState.get('armed-day');
      // A morning restart may finish yesterday's armed cutoff. A fresh activation starts with today.
      const scheduled = due ? today : armed === yesterday ? yesterday : null;
      const dates = new Set(changes?.dirty() || []);
      if (scheduled && !runState.get(scheduled)?.done) dates.add(scheduled);
      if (armed !== today && (scheduled !== yesterday || runState.get(yesterday)?.done)) runState.set('armed-day', today);
      for (const date of dates) {
        if (stopped() || paused()) break;
        const previous = runState.get(date);
        if (previous?.retryAt > at) continue;
        const version = changes?.watch(date, dailyWindow(date, profile));
        const report = withReadProjectionSync(() => accountReport(date, today));
        const roster = report.preview.rows;
        let complete = true;
        let target = dailyUpload.url;
        for (const [i, row] of report.activity.entries()) {
          if (stopped() || paused()) return;
          target ||= row.receipt?.target;
          if (locked(row.receipt?.mode) || row.syncState === 'synced') continue;
          try {
            if (row.syncState === 'needs-review' && dailyUpload.recover) await dailyUpload.recover(roster[i], date);
            const { receipt } = await uploadDaily(roster[i], date, today, undefined,
              { mode: 'automatic', snapshot: report.snapshots[i], roster, revision: version });
            target ||= receipt.target;
          } catch (error) {
            if (error instanceof SandboxBlocked) throw error;
            complete = false;
            reportUploadError?.(error, row.id, date);
          }
        }
        if (!complete) {
          const attempts = (previous?.attempts || 0) + 1;
          runState.set(date, { ...previous, attempts, retryAt: at + Math.min(30, 2 ** Math.min(attempts - 1, 5)) * 60000 });
          continue;
        }
        if (changes && changes.current(date) !== version) continue;
        await dailyUpload.ensureViews?.(roster);
        if (date === scheduled && date > suppressedThrough && !runState.get(date)?.done && roster.length && !stopped() && !paused()) {
          await notifyDaily?.(date, report.preview, target);
        }
        runState.set(date, { done: true });
        changes?.ack(date, version);
        if (date === yesterday && scheduled === yesterday) runState.set('armed-day', today);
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
      assertActorCurrent(actor);
      const owner = actorId(actor);
      if (actor?.tenantId && tenantForDaily && actor.tenantId !== tenantForDaily()) throw new DailyError(403, '公司范围已变化');
      const all = hasAllScope(actor);
      const team = actor?.dataScope === 'TEAM';
      const ownWrites = canWriteOwner(actor, owner);
      if (!owner) throw new DailyError(401, '请先登录工作台');
      const at = new Date(now()).toISOString();
      if (request.method === 'GET') {
        const customerId = url.searchParams.get('id');
        if (actor.customers && customerId && ['deals', 'customer-master', 'customer-dossier', 'customer-fill-preview',
          'purchase-repair-preview', 'funnel-facts', 'grade-suggestion'].includes(url.searchParams.get('view'))) {
          actor.customers.audit(loadLeads().find(row => row.id === customerId));
        }
        if (paused() && ['', 'personnel-preview', 'deal-details', 'backfill-preview'].includes(url.searchParams.get('view') || ''))
          throw new DailyError(503, '日报已暂停');
        if (!['', 'customer-master', 'customer-dossier', 'customer-fill-preview', 'personnel-preview', 'grade-suggestion',
          'purchase-repair-preview', 'funnel-facts', 'deals', 'deal-details', 'receipt', 'backfill-preview'].includes(url.searchParams.get('view') || '')) {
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
          const receipt = ownWrites ? [...accessDirectory(date).accounts].filter(([, a]) => a.employeeId === owner && !a.ignored)
            .sort(([a], [b]) => a.localeCompare(b)).map(([id]) => dailyUpload?.receipt?.(id, date)).find(Boolean) ?? null : null;
          return Response.json({ date, receipt }, { headers: noCache });
        }
        // 旧页面仅保留已确认记录，历史建议不再展示。
        if (url.searchParams.get('view') === 'deals') {
          if (!deals) throw new DailyError(404, '成交记录还没开通');
          const customers = new Map(loadLeads().filter(dealCustomer).map(lead => [lead.id, lead]));
          const leadId = url.searchParams.get('id');
          const projectDeal = row => ({ ...row, canRevoke: canRevokeDeal(actor, row, customers.get(row.customerId)) });
          const directory = team && !all ? dailyPeople() : null;
          const canSee = row => {
            const lead = customers.get(row.customerId);
            if (!canReadDeal(actor, row, lead)) return false;
            if (!directory) return true;
            const accountId = row.wecomAccountId || dailyAccountId(lead?.wecom?.corpId, lead?.wecom?.memberId);
            const account = directory.accounts.get(accountId);
            return (!account?.tenant || account.tenant === actor.tenantId) && canReadOwner(actor, account?.employeeId);
          };
          if (leadId) {
            const lead = customers.get(leadId);
            if (!lead) throw new DailyError(404, '找不到这张客户卡');
            const history = deals.forLead(leadId).filter(row => row.status === 'confirmed' && canSee(row))
              .sort((a, b) => b.date.localeCompare(a.date)).map(projectDeal);
            if (!actor.customers && !canReadOwner(actor, lead.owner?.id) && !history.length) throw new DailyError(403, '无权访问当前客户的成交');
            return Response.json({ deals: history }, { headers: noCache });
          }
          const recent = deals.recent(canSee).map(projectDeal);
          if (actor.customers) for (const id of new Set(recent.map(row => row.customerId))) {
            actor.customers.audit(customers.get(id), 'detail', 'deals');
          }
          return Response.json({ pending: [], recent }, { headers: noCache });
        }
        if (url.searchParams.get('view') === 'purchase-repair-preview') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          const purchase = gradeSuggestions?.rating?.(lead);
          if (!purchase) throw new DailyError(404, '尚未开通购买事项评级');
          return Response.json(forViewer(purchaseRepairPreview(purchase),lead,actor), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-master') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          const { automaticGrade } = projectCustomer(lead, actor);
          return Response.json(forViewer({ ...customerMaster.view(lead), ...(automaticGrade && { automaticGrade }) },lead,actor), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-dossier') {
          if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
          const lead=masterLead(actor, url.searchParams.get('id'));
          return Response.json(forViewer(dossiers.view(lead),lead,actor), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'customer-fill-preview') {
          const lead = masterLead(actor, url.searchParams.get('id'));
          const preview=await customerMaster.preview(lead.id);
          return Response.json(forViewer(preview,masterLead(actor,lead.id),actor), { headers: noCache });
        }
        if (url.searchParams.get('view') === 'funnel-facts') {
          if (!funnelLedger) throw new DailyError(404, '漏斗事实台账尚未启用');
          const id = url.searchParams.get('id');
          const date = url.searchParams.get('date') ?? dateFor(at);
          if (!validDate(date) || date > dateFor(at)) throw new DailyError(400, '请选择有效的业务日期');
          const leads = loadLeads().filter(includeLead);
          if (id !== null) checkLead(leads.find(item => item.id === id), actor);
          const readable = new Set(leads.filter(lead => actor.customers ? actor.customers.access(lead) : canReadOwner(actor, lead.owner?.id)).map(lead => lead.id));
          const { histories, coverage } = funnelLedger.read();
          const events = histories.filter(history => {
            const latest = history.at(-1);
            return latest && (id === null || latest.customerId === id) && (latest.customerId ? readable.has(latest.customerId)
              : canReadOwner(actor, latest.businessOwner)) && history.some(event =>
              event.businessDate === date || (event.adjustmentAt && dateFor(event.adjustmentAt) === date));
          });
          return Response.json({ date, events, coverage }, { headers: noCache });
        }
        const visible = (_id, account) => all || (team ? canReadOwner(actor, account?.employeeId) : account?.employeeId === owner);
        const view = url.searchParams.get('view');
        if (view === 'deal-details' && (!salesCapabilities(actor).viewTeamDealDetails || !actor.customers)) {
          throw new DailyError(403, '无权查看团队成交明细');
        }
        if (view === 'personnel-preview' || view === 'deal-details') {
          const calendarDay = dateFor(at);
          const today = Date.parse(at) >= dailyWindow(calendarDay, readProfile?.()).end ? shiftBusinessDate(calendarDay, 1) : calendarDay;
          const date = url.searchParams.get('date') ?? (view === 'personnel-preview' ? calendarDay : null);
          if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
          if (view === 'deal-details') return Response.json(dealDetails(actor, url.searchParams, date, today, visible), { headers: noCache });
          const directory = accessDirectory(date);
          const report = accountReport(date, today, visible, directory, all, actor.customers?.access);
          const { preview, activity, activityTotal } = report;
          const receipt = ownWrites ? activity.find(row => row.receipt && directory.accounts.get(row.id)?.employeeId === owner)?.receipt ?? null : null;
          return Response.json({ ...preview, pending: [], activity, activityTotal, receipt, at, pendingReviews: [], overdueDaily: [],
          }, { headers: noCache });
        }
        if (url.searchParams.get('view') === 'grade-suggestion') {
          if (!gradeSuggestions) throw new DailyError(404, '此工作台暂未开启 AI 初评');
          const leads = loadLeads().filter(includeLead);
          if (!all && !team && !peopleFor(leads).some(p => p.id === owner)) throw new DailyError(403, '销售账号无效');
          const lead = checkLead(leads.find(item => item.id === url.searchParams.get('id')), actor);
          return Response.json(forViewer(gradeSuggestions.inspect(lead),lead,actor), { headers: noCache });
        }
        const date = dateFor(at);
        const report = accountReport(date, date, visible, accessDirectory(date), all, actor.customers?.access);
        return Response.json({ date, at, rows: report.activity.map((row, i) => ({ ...row, ...report.preview.rows[i] })),
          total: report.activityTotal, pending: [] }, { headers: noCache });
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
      if (body.id != null && actor.customers && !body.action?.startsWith?.('daily-')) {
        actor.customers.requireCustomer(loadLeads().find(row => row.id === body.id), true);
      }
      if (['deal-confirm', 'deal-dismiss'].includes(body.action)) {
        throw new DailyError(409, '疑似成交建议已下线，请在客户卡登记成交');
      }
      if (['deal-add', 'deal-revoke'].includes(body.action)) {
        if (!deals) throw new DailyError(404, '成交记录还没开通');
        const revoke = body.action === 'deal-revoke';
        const result = transaction(() => {
          const id = revoke ? deals.get(String(body.dealId || ''))?.customerId : body.id;
          const lead = loadLeads().find(item => item.id === id && dealCustomer(item));
          if (!lead) throw new DailyError(404, '找不到这张客户卡');
          const authorize = current => {
            assertActorCurrent(actor);
            actor.customers?.requireCustomer(current, true);
            if (current.owner?.id !== owner || !mayEditCustomer(current, actor)) throw new DailyError(403, '请由负责这个客户的销售处理成交');
          };
          if (!revoke && amountNotation.has(body)) throw new DailyError(400, '成交金额和收款金额请用普通小数填写');
          const receipt = executeDealCommand({ storage, deals, now, lead, authorize, body, revoke, legacy: true,
            actor: { id: owner, name: owner }, present: deal => ({ deal }) });
          if ('conflict' in receipt) throw new RequestError(409, '客户已被更新，请刷新', { code: 'VERSION_CONFLICT' });
          return receipt.deal;
        });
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
          if (lead && !mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责人核验客户事实');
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
          if (!mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责销售更新档案');
          return dossiers.edit(lead, actor === 'manager' ? null : owner, body);
        });
        queueDossier(body.id);
        return Response.json(dossier, { headers: noCache });
      }
      if (body.action === 'dossier-repair-preview' || body.action === 'dossier-organize') {
        if (!dossiers) throw new DailyError(404, '客户档案尚未启用');
        const lead = masterLead(actor, body.id);
        const dryRun = body.action === 'dossier-repair-preview';
        if (!mayEditCustomer(lead, actor)) throw new DailyError(403, '请由负责销售整理资料');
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
      if (paused() && typeof body.action === 'string' && body.action.startsWith('daily-')) throw new DailyError(503, '日报已暂停');
      if (body.action === 'daily-backfill') {
        if (!all) throw new DailyError(403, '仅管理员或老板可补传全员历史日报');
        const today = dateFor(at);
        return Response.json(await runDailyBackfill(today, actor, {
          from: clean(body.from || ''),
          to: clean(body.to || ''),
          cursorDate: clean(body.cursorDate || ''),
          personIds: Array.isArray(body.personIds) ? body.personIds : undefined,
          maxUploads: body.maxUploads,
          pacingMs: body.pacingMs,
        }), { headers: noCache });
      }
      if (['daily-upload', 'daily-confirm-upload', 'daily-finalize', 'daily-withdraw'].includes(body.action)) {
        if (!dailyUpload || !ownWrites) throw new DailyError(403, '请由销售上传自己的日报');
        const today = dateFor(at);
        const date = clean(body.date);
        if (!validDate(date) || date > today) throw new DailyError(400, '请选择今天或之前的统计日期');
        const owned = accountReport(date, today, (id, account) => account?.employeeId === owner &&
          (!body.accountId || id === body.accountId)).preview.rows;
        if (body.accountId && !owned.length) throw new DailyError(403, '无权上传该号日报');
        if (!owned.length) return Response.json({ rows: [], receipt: null }, { headers: noCache });
        if (!canUpload()) throw new DailyError(503, '日报上传尚未配置');
        if (leadBusy()) throw new DailyError(409, '客户资料正在更新，请稍后上传');
        if (body.action === 'daily-confirm-upload' && body.decisions?.length)
          throw new DailyError(409, '日报口径已更新，请刷新后上传');
        const mode = body.action === 'daily-finalize' ? 'manual' : body.action === 'daily-withdraw' ? 'withdrawn' : undefined;
        const rows = [];
        for (const account of owned) {
          const { receipt } = await uploadDaily(account, date, today, actor, { mode });
          rows.push({ id: account.id, name: account.name, receipt });
        }
        return Response.json({ rows, receipt: rows[0]?.receipt ?? null }, { headers: noCache });
      }
      const leads = loadLeads();
      const reportLeads = leads.filter(includeLead);
      const people = peopleFor(reportLeads);
      const index = leads.findIndex(item => item.id === body.id);
      if (!all && !people.some(p => p.id === owner)) throw new DailyError(403, '销售账号无效');
      const lead = checkLead(leads[index], actor);
      if (!mayEditCustomer(lead, actor)) {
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
          reconcileAutoStage?.(lead.id, { triggerGrade:false });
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
        return Response.json(forViewer(gradeSuggestions.inspect(latest),latest,actor), { headers: noCache });
      }
      if (leadBusy(leads[index].id)) throw new DailyError(409, '客户资料正在更新，请稍后重新保存');
      const saved = updateLead(lead.id, current => {
        if (!mayEditCustomer(checkLead(current, actor), actor)) throw new DailyError(403, '客户归属已更新');
        return mutate(current, body, owner, people, at);
      });
      if (['follow','backfill','revoke-backfill'].includes(body.action))
        reconcileAutoStage?.(saved.id, { triggerGrade:false, evidenceChanged:body.action !== 'revoke-backfill' });
      if (['follow','backfill'].includes(body.action) && dossiers?.customerFacts?.configured) dossiers.customerFacts.trigger(saved.id);
      else queueDossier(saved.id);
      return Response.json({ ok: true, lead: projectCustomer(saved, actor) }, { headers: noCache });
    } catch (error) {
      const known = error instanceof RequestError || error instanceof DailyError || error instanceof GradeSuggestionError ||
        error instanceof CommunicationReviewError || error instanceof AppointmentReviewError || error instanceof DiagnosisReviewError ||
        error instanceof CustomerMasterError || error instanceof DailyUploadError || error instanceof DossierError ||
        error instanceof CustomerAnalysisError || error instanceof FeishuApiError || error instanceof WorkbenchStorageError || error instanceof SandboxBlocked;
      return Response.json(filterFinancial({ error: known ? error.message : error instanceof SyntaxError ? '提交内容有误' : '日报操作暂不可用',
        ...((error instanceof SandboxBlocked || error instanceof RequestError && error.code) && { code: error.code }), ...error.customerFlags }),
        { status: known ? error.status : error instanceof SyntaxError ? 400 : 500, headers: noCache });
    }
  };
  return Object.assign(handle, { tick, reviewRows, overdueRows, aggregate });
}
