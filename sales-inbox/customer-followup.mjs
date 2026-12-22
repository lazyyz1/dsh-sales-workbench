import { filterFinancial, forViewer } from './customer-finance.mjs';
import { submissionFacts } from './followup-submissions.mjs';
import { callBackground } from './call-context.mjs';
import { legacyArchiveActor } from './followup-events.mjs';
import { actorId, assertActorCurrent, canReadOwner, canWriteOwner, hasAllScope, withBrowserWrite } from './core/authorization.mjs';
import { randomUUID } from 'node:crypto';
import { contextHash } from './customer-ai-context.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { validBusinessDate } from './business-clock.mjs';
import { isContactRestricted, outreachPlanMatches, purchasePlanApplies } from './purchase-grading.mjs';
import { crmCardView } from './modules/crm-v2/view.mjs';
import { projectPortrait } from './modules/crm-v2/portrait.mjs';
import { redactFollowupText } from './sales-grading.mjs';
import { RequestError } from './core/request-error.mjs';
import { readBody, reply } from './core/http.mjs';
import { followupRecommendation } from './followup-recommendation.mjs';
import { transcriptSources, customerEvidence } from './customer-evidence.mjs';
import { projectionValue } from './store/projection.mjs';

const rule = 'followup-v1';
const maxParts = 4;
const batchMessages = 24;
const leaseMs = 180000;
const guard = (ok, status, message) => { if (!ok) throw new RequestError(status, message); };
const iso = at => Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : null;
const clean = (value, max = 220) => redactFollowupText(value, Math.min(max, 500));
const currentName = (owner) => ({ id: owner?.id || '', name: clean(owner?.name, 100) || '待分派' });
const simpleState = item => item.restriction?.status || 'open';
const versionKey = (id, version) => id + '|' + version;
const categories = ['customer', 'sales', 'results', 'blockers'];
const automationNames = new Set(['purchase-grade', 'grade', 'handoff', 'queue-status']);
const eligibleSuggestion = (picture, ids) => picture.stage !== '已结束' && picture.contact.canFollow && !picture.purchases.some(item =>
  (ids.length === 0 || ids.includes(item.id)) && ['stopped', 'closed', 'paused', 'won'].includes(item.restriction));
const permittedPlan = (item, contact, dateFor) => !contact.outreachPermission ? contact.canProactiveOutreach !== false : outreachPlanMatches({
  nextStep: item.text, nextAt: dateFor(item.at), nextPurchaseId: item.purchaseId, nextOutreachChannel: item.channel,
}, contact.outreachPermission);

export function workPulsePlanRef(customerId, actionId) {
  return 'sales-plan:' + Buffer.from(JSON.stringify([customerId, actionId])).toString('base64url');
}

function unpackPlanRef(ref) {
  try {
    const [customer, action] = JSON.parse(Buffer.from(ref.slice(11), 'base64url').toString());
    if (typeof customer === 'string' && typeof action === 'string' && customer && action &&
        ref === workPulsePlanRef(customer, action)) return [customer, action];
  } catch {}
  throw new RequestError(400, '跟进计划编号无效');
}

function pictureOf(lead, dossier, rating, appointments, actions, dateFor) {
  const useActive = rating?.active;
  const legacy = rating?.legacy || (lead.grade === 'D' ? { grade: 'D', reason: lead.cReason || '' } : null);
  const scope = rating?.items || [];
  const restricted = isContactRestricted(lead, rating);
  const stop = restricted || legacy?.grade === 'D' || /(?:不要|别|请勿)(?:再|主动)?联系/.test(lead.contactRestriction || '');
  const canProactiveOutreach = !restricted && (rating?.canProactiveOutreach ?? !stop);
  const canFollow = canProactiveOutreach;
  const contact = { stopped: stop && !canProactiveOutreach, canFollow,
    canProactiveOutreach, canReply: true, canRecordInternalWork: true,
    outreachPermission: canProactiveOutreach && useActive?.restriction?.allowance ? { ...useActive.restriction.allowance, purchaseId: useActive.id } : null,
    description: clean(dossier?.fields?.contact?.value || lead.contactRestriction) };
  const lifecycle = customerLifecycle(lead);
  const owner = currentName(lead.owner);
  const livePlan = lifecycle.activePlan.nextStep;
  const plan = livePlan ? [{ id: 'existing-plan', type: 'plan', state: 'pending', text: clean(lifecycle.activePlan.nextStep),
    owner, at: lifecycle.activePlan.nextAt || null, precision: 'date', purchaseId: lead.nextPurchaseId || useActive?.id || null,
    source: '销售已保存计划' }] : [];
  const confirmed = appointments.map(item => ({ ...item, type: 'appointment', state: 'pending', owner }));
  const fields = Object.fromEntries(Object.entries(dossier?.fields || {}).map(([key, item]) => [key, {
    label: item.label, state: item.state, manual: item.manual, value: clean(item.value, 400),
    evidenceId: item.source?.evidenceId || null,
  }]));
  return { owner, stage: lifecycle.stage, contact,
    fields, legacy: legacy ? { grade: legacy.grade || null, reason: clean(legacy.reason), cleared: Boolean(legacy.cleared) } : null,
    activePurchaseId: useActive?.id || null,
    purchases: scope.map(item => ({ id: item.id, name: clean(item.name, 100),
      grade: item.effective?.grade || null, gradeSource: item.effective?.source || null, gradeCleared: Boolean(item.effective?.cleared),
      suggestion: item.candidate?.grade || null, suggestionStatus: item.candidate?.status || 'undecided', review: Boolean(item.review),
      restriction: simpleState(item), next: canFollow && item.permittedOutreach ? clean(item.candidate?.nextAction) : '',
      payment: item.payment?.status || 'unknown', blockers: (item.candidate?.missing || []).map(value => clean(value, 100)),
      fields: Object.fromEntries(Object.entries(item.fields || {}).map(([key, value]) =>
        [key, { value: clean(value.value, 400), state: value.state, manual: Boolean(value.manual) }])) })),
    actions: [...plan, ...confirmed, ...actions].map(item => ({ ...item,
      blocked: item.state === 'pending' && item.type !== 'internal' && (!canFollow ||
        (item.type === 'plan' && (item.id === 'existing-plan' ? !purchasePlanApplies(lead, rating) : !permittedPlan(item, contact, dateFor))) ||
        scope.some(purchase => purchase.id === item.purchaseId && !purchase.permittedOutreach)) })),
  };
}

function readTimeline(lead, messages, dateFor, readRecordings, submittedOnly = false) {
  const evidence = customerEvidence(lead, () => messages, readRecordings);
  return projectionValue([readTimeline, lead, evidence, dateFor, submittedOnly], () => projectTimeline(lead, evidence, dateFor, submittedOnly));
}

function projectTimeline(lead, { chats, calls, recordingSources }, dateFor, submittedOnly) {
  const callForNote = new Map(calls.filter(call => call.recordings.some(recording => recording.transcript))
    .flatMap(call => call.notes.map(note => [note, call.callId])));
  const groups = new Map();
  function add(key, row) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const message of chats) {
    if (!message.id || !clean(message.text) || !['incoming', 'outgoing'].includes(message.direction) ||
        /^(?:\[销售发送了|\[客户发送了)|通过了你的联系人验证|我已经添加了你/.test(message.text)) continue;
    const at = iso(message.at);
    const source = clean(message.source, 80) || '企微聊天';
    const sender = clean(message.senderName || message.actor, 100);
    add('wecom:' + (at ? dateFor(at) : 'unknown'), { ref: 'msg-' + contextHash([source, message.id]).slice(0, 28),
      originalId: message.id, at, channel: '企微', source, actor: sender, from: message.direction === 'incoming' ? '客户' : '销售',
      text: clean(message.text), recordedAt: iso(message.recordedAt) });
  }
  const events = [];
  const followEvents = new Map((lead.events || []).filter(event => event.type === 'follow' && !event.revokedAt && event.id)
    .map(event => [event.id, event]));
  for (const event of lead.events || []) {
    if (!['follow', 'attempt', ...automationNames].includes(event.type)) continue;
    const id = event.id || contextHash([event.type, event.at, event.actor, event.text]);
    const at = iso(event.occurredAt || event.at);
    const recordedAt = iso(event.recordedAt || event.at);
    const actor = clean(event.actor, 100);
    const text = clean(event.text || event.quickTags?.join('、') || (event.type === 'attempt' && '未接通') || (event.product && event.product + ' · ' + (event.grade || '评级变更')), 420);
    const root = { id, at, recordedAt, actor, text, type: event.type, revoked: Boolean(event.revokedAt) };
    if (event.type !== 'follow' || event.revokedAt) {
      events.push(root);
      continue;
    }
    const sourceEvent = followEvents.get(event.sourceEventId);
    const groupId = sourceEvent && sourceEvent.channel === event.channel && !sourceEvent.sourceEventId ? sourceEvent.id : id;
    const callId = callForNote.get(event);
    if (text && event.actor !== legacyArchiveActor) add(callId ? 'call:' + callId : 'follow:' + groupId,
      { ...root, ref: 'follow-' + contextHash(id).slice(0, 28), originalId: id, from: '补录',
        source: '销售补录', channel: clean(event.channel, 40) || '补录' });
  }
  const placement = new Map(), contexts = new Map();
  for (const [i,message] of chats.entries()) for (const slot of message.positions || []) {
    const neighbour = offset => {
      const item = chats[offset];
      return item && item.kind !== 'call' ? (item.direction === 'incoming' ? '客户' : '销售') + '：' + clean(item.text,240) : '';
    };
    const context = { position:slot.id, revision:slot.version, channel:slot.channel,
      before:neighbour(i - (slot.side === 'after' ? 0 : 1)), after:neighbour(i + (slot.side === 'before' ? 0 : 1)) };
    contexts.set('call:' + slot.id,context);
    slot.recordingIds.forEach((id,part)=>placement.set(id,{position:slot.id,part}));
    if (slot.note || slot.status !== 'ready') add('call:' + slot.id, {
      ref:'position-' + contextHash(slot.id), originalId:slot.id, at:slot.at, channel:slot.channel, from:'补录',
      source:'通话背景', text:callBackground(slot) });
  }
  for (const item of recordingSources) {
    const position = placement.get(item.recordingId);
    add('call:' + (position?.position || item.callId), {
      ...(position && { part:position.part }),
      ...(item.document && {turnIndex:item.turnIndex}),
      ref: item.evidenceId, originalId: item.evidenceId, at: item.at, channel: item.document?'转写文档':'电话', source: item.source,
      from: item.document?'补录':item.from, actor: clean(item.speakerName || item.speaker, 80), text: clean(item.text, 1600), recordedAt: item.recordedAt,
      recordingId: item.recordingId, transcriptVersion: item.transcriptVersion, evidenceVersion: item.evidenceVersion,
      startSec: item.startSec, endSec: item.endSec,
    });
  }
  const units = [...groups].flatMap(([group, items]) => {
    const unique = [...new Map(items.map(item => [item.ref, item])).values()]
      .sort((a, b) => (a.part ?? -1)-(b.part ?? -1) || (a.at || '').localeCompare(b.at || '') ||
        (a.turnIndex??0)-(b.turnIndex??0) || (a.startSec ?? 0) - (b.startSec ?? 0) ||
        (submittedOnly && group.startsWith('wecom:') ? 0 : a.ref.localeCompare(b.ref)));
    if (!submittedOnly && group.startsWith('wecom:') && !unique.some(item => item.source === 'screenshot_vlm') && unique.every(item => /^(?:收到|好的?|你好|您好|嗯|谢谢|可以)[。！!.\s]*$/.test(item.text))) return [];
    const result = [];
    for (let offset = 0; offset < unique.length; offset += batchMessages) {
      const rows = unique.slice(offset, offset + batchMessages);
      // Each chunk carries its neighbours once, outside the quotable transcript lines.
      const context = contexts.get(group);
      result.push({ id: group + ':' + offset / batchMessages, group, ...(context && {context}),
        version: contextHash(context ? [context,rows] : rows), sources: rows,
        at: rows.at(-1).at, firstAt: rows[0].at, channel: rows[0].channel });
    }
    return result;
  }).sort((a, b) => (a.at || '').localeCompare(b.at || '') || a.id.localeCompare(b.id));
  const lastBy = type => chats.findLast(message => message.direction === type && iso(message.at))?.at || null;
  return { units, events, lastSales: iso(lastBy('outgoing')), lastReply: iso(lastBy('incoming')) };
}

const normalizeQuote = value => String(value ?? '').replace(/[\s\p{P}]+/gu, '').toLowerCase();
function quoteMatches(sourceText, quoteText) {
  if (!sourceText || !quoteText) return false;
  if (sourceText.includes(quoteText)) return true;
  const a = normalizeQuote(sourceText), b = normalizeQuote(quoteText);
  return b.length >= 2 && a.includes(b);
}

/** 和保存时同一套核对：原话能在来源里找到，客户/销售分类对得上说话人 */
export function followupQuoteFits(source, text, kind) {
  const quote = clean(text);
  return Boolean(source && quote && quoteMatches(source.text, quote) &&
    (kind !== 'customer' || source.from === '客户') && (kind !== 'sales' || ['销售', '补录'].includes(source.from)));
}

function quoteValue(value, sources, kind) {
  guard(Array.isArray(value) && value.length <= 4, 400, '纪要的依据格式有误');
  return value.map(quote => {
    const source = sources.get(quote?.ref);
    const text = clean(quote?.text);
    guard(source && text && quoteMatches(source.text, text), 409, '无法核对纪要引用的原话');
    guard(kind !== 'customer' || source.from === '客户', 400, '销售补录不能写成客户原话');
    guard(kind !== 'sales' || ['销售', '补录'].includes(source.from), 400, '销售动作须对应销售原话或补录');
    return { text, ref: source.ref, from: source.from, at: source.at, actor: source.actor, source: source.source, originalId: source.originalId,
      ...(source.recordingId && { recordingId: source.recordingId, transcriptVersion: source.transcriptVersion,
        startSec: source.startSec, endSec: source.endSec }) };
  });
}

function noteOf(raw, unit, picture, at) {
  const valid = ['unit', 'title', 'summary', 'factsUpdated', ...categories, 'suggestion', 'purchaseIds', ...(unit.selected ? ['keep'] : [])];
  guard(raw && Object.keys(raw).every(key => valid.includes(key)), 400, '档案工具只接受当前任务的纪要字段');
  const sources = new Map(unit.sources.map(row => [row.ref, row]));
  const purchaseIds = [...new Set(raw.purchaseIds || [])].filter(id => picture.purchases.some(item => item.id === id));
  const title = typeof raw.title === 'string' ? clean(raw.title, 80) : '';
  const summary = typeof raw.summary === 'string' ? clean(raw.summary, 220) : '';
  const factsUpdated = Array.isArray(raw.factsUpdated) ? raw.factsUpdated.map(item => clean(item, 120)).filter(Boolean).slice(0, 4) : [];
  return { unit: unit.id, group: unit.group, sourceVersion: unit.version, at: unit.at, firstAt: unit.firstAt, channel: unit.channel,
    recordedAt: unit.sources.find(row => row.recordedAt)?.recordedAt || null, processedAt: at,
    actors: [...new Set(unit.sources.map(row => row.actor).filter(Boolean))], purchaseIds,
    ...(title && { title }), ...(summary && { summary }), ...(factsUpdated.length && { factsUpdated }),
    ...Object.fromEntries(categories.map(kind => [kind, quoteValue(raw[kind], sources, kind)])),
    suggestion: eligibleSuggestion(picture, purchaseIds) ? clean(raw.suggestion) : '', sourceCount: unit.sources.length,
    ...(unit.selected && { selected: true }), origin: 'Harness 整理' };
}

function minutesOf(raw, picture) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const listOf = (value, max, maxLen) => Array.isArray(value) ? value.map(item => clean(item, maxLen)).filter(Boolean).slice(0, max) : [];
  const allowedTones = new Set(['blue', 'teal', 'green', 'orange', 'rose', 'purple', 'gray']);
  const allowedKinds = new Set(['confirmed', 'sales_commitment', 'ai_suggestion']);
  const card = raw.summaryCard && typeof raw.summaryCard === 'object' ? {
    ...(raw.summaryCard.headline && { headline: clean(raw.summaryCard.headline, 80) }),
    overviewLines: listOf(raw.summaryCard.overviewLines, 3, 120),
    needs: listOf(raw.summaryCard.needs, 5, 100),
    purchases: listOf(raw.summaryCard.purchases, 5, 100),
    progress: listOf(raw.summaryCard.progress, 5, 100),
    blockers: listOf(raw.summaryCard.blockers, 5, 100),
    strategy: listOf(raw.summaryCard.strategy, 5, 100),
    journeySteps: Array.isArray(raw.summaryCard.journeySteps) ? raw.summaryCard.journeySteps.slice(0, 7).flatMap(step => {
      const label = clean(step?.label, 60), detail = clean(step?.detail, 100);
      return label && detail ? [{ label, at: clean(step?.at, 32), detail, tone: allowedTones.has(step?.tone) ? step.tone : 'blue' }] : [];
    }) : [],
  } : null;
  const topics = Array.isArray(raw.topics) ? raw.topics.slice(0, 5).flatMap(topic => {
    const title = clean(topic?.title, 60), points = listOf(topic?.points, 5, 220);
    return title && points.length ? [{ title, points }] : [];
  }) : [];
  const milestones = Array.isArray(raw.milestones) ? raw.milestones.slice(0, 8).flatMap(row => {
    const date = clean(row?.date, 32), actor = clean(row?.actor, 60), summary = clean(row?.summary, 220);
    return date && summary ? [{ date, actor: actor || '跟进记录', summary }] : [];
  }) : [];
  const todos = Array.isArray(raw.todos) ? raw.todos.slice(0, 8).flatMap(item => {
    const kind = allowedKinds.has(item?.kind) ? item.kind : 'ai_suggestion';
    const text = clean(item?.text, 220);
    if (!text || (kind === 'ai_suggestion' && !picture.contact.canFollow)) return [];
    return [{ kind, text, ...(item?.due && { due: clean(item.due, 40) }) }];
  }) : [];
  const tldr = clean(raw.tldr, 220);
  if (!tldr && !card && !topics.length && !milestones.length && !todos.length) return null;
  return { ...(tldr && { tldr }), ...(card && { summaryCard: card }), ...(topics.length && { topics }),
    ...(milestones.length && { milestones }), ...(todos.length && { todos }) };
}

function retrospectiveOf(raw, unit, picture, prior, at) {
  const review = raw?.retrospective;
  const keys = ['effective', 'gap', 'next', 'evidence'];
  guard(review && Object.keys(review).every(key => keys.includes(key)) &&
    keys.slice(0, 3).every(key => typeof review[key] === 'string'), 400, '请提交结构化复盘和原话依据');
  const effective = clean(review.effective), gap = clean(review.gap);
  guard(effective || gap, 400, '本次复盘缺少可核对的评价');
  const evidence = quoteValue(review.evidence, new Map(unit.sources.map(source => [source.ref, source])), 'retrospective');
  guard(evidence.length, 409, '本次复盘缺少可核对的聊天原话');
  return { effective, gap, next: eligibleSuggestion(picture, prior.purchaseIds) ? clean(review.next) : '',
    evidence, at, sourceVersion: unit.version };
}

function viewNotes(units, notes, corrections, perUnit = false) {
  const groups = new Map();
  for (const unit of units) {
    const note = notes[unit.id];
    if (note?.sourceVersion !== unit.version || note.skipped) continue;
    const key = perUnit ? note.unit : note.group;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(note);
  }
  return [...groups.values()].map(items => {
    const { reviewHistory: _, ...latest } = items.at(-1);
    const reviewHistory = items.flatMap(item => (item.reviewHistory || []).map(review => ({
      ...review, stale: review.sourceVersion !== item.sourceVersion,
    }))).sort((a, b) => b.at.localeCompare(a.at));
    const joined = { ...latest, ...(reviewHistory.length && { reviewHistory }), actors: [...new Set(items.flatMap(item => item.actors))],
      purchaseIds: [...new Set(items.flatMap(item => item.purchaseIds))], firstAt: items[0].firstAt,
      sourceCount: items.reduce((sum, item) => sum + item.sourceCount, 0),
      ...Object.fromEntries(categories.map(key => [key, items.flatMap(item => item[key])])) };
    const changed = corrections[joined.group];
    if (changed) return { ...joined, correction: changed, origin: '人工已修正' };
    return joined;
  }).reverse();
}

/** 客户回过话：至少有一条客户发来的、带文字的消息 */
export function customerReplied(messages) {
  return Array.isArray(messages) && messages.some(message => message?.direction === 'incoming' && String(clean(message.text) || '').trim());
}

const followupSmallTalk = /^(?:你好|您好|好的?|嗯+|哦+|收到|谢谢|多谢|了解|可以|明白了?|行|没问题|ok|\[.{1,6}\])[\s，。！？、,.!?~～]*$/i;
const followupAskLike = /[？?]|怎么|多少|如何|能不能|可以.{0,6}吗|有没有|是什么|什么样/;

/**
 * 仅用于旧版无 CRM 的本地聊天整理，不适用于销售正式提交的记录。
 * 1. 客户回过话；2. 不是一两句寒暄（至少 2 句有内容的话，或问过具体问题）；
 * 3. DeepSeek 每日客户分析认为有价值（意向高/中，或等级 S/A/B）。还没分析的先等，意向低的不建。
 */
export function followupWorth({ messages, recordings, analysis, grade }) {
  const phone = transcriptSources(recordings).filter(row => row.from !== '销售');
  if (phone.length && ['S', 'A', 'B'].includes(grade)) return { ok: true, reason: '' };
  if (!customerReplied(messages)) return { ok: false, reason: '客户还没回过话' };
  const said = messages.filter(message => message?.direction === 'incoming')
    .map(message => String(clean(message.text) || '').trim()).filter(text => text && !followupSmallTalk.test(text));
  if (!said.length) return { ok: false, reason: '客户只有寒暄，没有实际内容' };
  if (said.length < 2 && !said.some(text => followupAskLike.test(text))) return { ok: false, reason: '客户说得太少' };
  const intent = analysis?.portrait?.intent;
  if (!intent) return { ok: false, reason: 'AI 还没分析这位客户', wait: true };
  if (['S', 'A', 'B'].includes(grade) || !grade && ['高', '中'].includes(intent)) return { ok: true, reason: '' };
  return { ok: false, reason: '意向较低' };
}

export function qualifiesForAutoDossier({ confirmedEvidence }) {
  return confirmedEvidence === true;
}

export function createCustomerFollowup({ storage, getLead, readMessages, readRecordings, dossierFor, displayDossier, lastScreenshotAt = () => null, ratingFor = () => null,
  appointmentsFor = () => [], readTarget = () => null, ownerLocationFor = () => null, harness, status = () => harness?.status(), publish,
  publicationBlock = () => '', now = Date.now, dateFor, credentialEpoch, aiExecution, autoPublish = () => true,
  listLeads = () => [], deferred = () => false, analysisFor = () => null, gradeFor = null, autoEnrollEvery = 5 * 60000, autoEnrollLimit = 10,
  submittedMessages, autoSince = -Infinity, autoEnabled = () => readTarget()?.auto === true,
  autoRetryAfter = 30 * 60000, autoRetryLimit = 3, autoScanEvery = 60000,
  yieldToLoop = () => new Promise(resolve => setImmediate(resolve)) }) {
  const files = storage.doc('customer-followup');
  const versions = storage.doc('customer-followup-versions');
  const tasks = storage.doc('customer-followup-tasks');
  const outbox = storage.doc('customer-followup-outbox');
  let running = false;
  let paused = false;
  let manualWork;
  let lastEnrollScan = -Infinity;
  let lastAutoScan = -Infinity;
  const manualQueue = new Set();

  const empty = () => ({ notes: {}, corrections: {}, actions: [], enrolled: false });
  const currentFile = id => files.get(id) || empty();
  function workPulsePlans(lead) {
    const owner = lead.owner?.id;
    const plan = customerLifecycle(lead).activePlan;
    const saved = currentFile(lead.id).actions.filter(action => ['internal', 'plan'].includes(action.type));
    const version = contextHash([owner, plan, lead.workPulsePlanId, lead.workPulseRevision]);
    const pulse = lead.workPulsePlan?.version === version ? lead.workPulsePlan : {};
    const actions = plan.nextStep ? [{ id: lead.workPulsePlanId || 'existing-plan', state: 'pending', text: plan.nextStep, at: plan.nextAt,
      version, ...pulse }, ...saved] : saved;
    return actions.map(action => ({
      externalRef: workPulsePlanRef(lead.id, action.id), personId: owner, title: clean(action.text),
      dueAt: action.at || null, status: action.state === 'pending' && action.inProgress ? 'doing'
        : { pending: 'todo', completed: 'done', cancelled: 'cancelled' }[action.state],
      version: action.version || 1, ...(action.lastCommandId && { lastCommandId: action.lastCommandId }),
    }));
  }
  function workPulsePlanOwner(command, authorizeOwner) {
    const { externalRef, actorGrant } = command;
    const [id, actionId] = unpackPlanRef(externalRef);
    guard(typeof actorGrant?.personId === 'string', 403, '需要跟进计划授权');
    const lead = getLead(id);
    guard(lead?.owner?.id && lead.owner.id === actorGrant.personId, 409, '客户负责人已经变化');
    guard(command.personId == null || command.personId === lead.owner.id, 409, '计划负责人已经变化');
    guard(!lead.tenantKey || lead.tenantKey === actorGrant.tenantId, 403, '客户租户不符');
    authorizeOwner(actorGrant, lead.owner.id);
    return { lead, id, actionId };
  }
  function applyWorkPulsePlanUpdate(command, authorizeOwner) {
    const { externalRef, expectedVersion, commandId, proof } = command;
    return storage.transaction(() => {
      const { lead, id, actionId } = workPulsePlanOwner(command, authorizeOwner);
      const plan = workPulsePlans(lead).find(row => row.externalRef === externalRef);
      guard(plan && String(expectedVersion) === String(plan.version), 409, '跟进计划版本已经变化');
      guard(['doing', 'todo'].includes(plan.status), 409, '行动状态已经变化');
      const status = command.status ?? plan.status;
      guard(['todo', 'doing', 'done', 'cancelled'].includes(status), 400, '行动状态无效');
      const title = command.title === undefined ? plan.title : typeof command.title === 'string' && clean(command.title);
      const dueAt = command.dueAt === undefined ? plan.dueAt : command.dueAt;
      guard(title && (dueAt == null || validBusinessDate(dueAt) || typeof dueAt === 'string' && iso(dueAt)), 400, '行动或时间格式有误');
      const evidence = clean(proof || '');
      guard(status !== 'done' || evidence, 400, '请填写完成依据');
      const row = currentFile(id);
      const finished = ['done', 'cancelled'].includes(status);
      const patch = { state: finished ? (status === 'done' ? 'completed' : 'cancelled') : 'pending',
        text: title, at: dueAt, precision: validBusinessDate(dueAt) ? 'date' : 'minute', proof: evidence, inProgress: status === 'doing',
        changedAt: stamp(), changedBy: lead.owner.id, lastCommandId: commandId };
      const native = actionId === (lead.workPulsePlanId || 'existing-plan');
      const action = row.actions.find(item => item.id === actionId);
      if (!finished && action?.type !== 'internal') {
        guard(!customerLifecycle(lead).isClosed && purchasePlanApplies({ ...lead, nextStep: title,
          nextAt: dueAt && (validBusinessDate(dueAt) ? dueAt : dateFor(dueAt)),
          nextPurchaseId: action?.purchaseId ?? lead.nextPurchaseId, nextOutreachChannel: action?.channel ?? lead.nextOutreachChannel,
        }, ratingFor(lead)), 409, '此客户当前不允许这项跟进');
      }
      let version;
      if (native && !finished) {
        const nextAt = dueAt && (validBusinessDate(dueAt) ? dueAt : dateFor(dueAt)) || '';
        version = contextHash([lead.owner.id, { nextAt, nextStep: title }, lead.workPulsePlanId, commandId]);
        storage.updateCustomer(id, current => ({ ...current, nextStep: title, nextAt, workPulseRevision: commandId,
          workPulsePlan: { version, inProgress: patch.inProgress, lastCommandId: commandId } }));
      } else if (native) {
        // Preserve the completed action in the dossier when clearing the native next step.
        storage.updateCustomer(id, current => ({ ...current, nextStep: '', nextAt: '', workPulsePlanId: 'existing-plan-' + randomUUID() }));
        version = contextHash([plan.version, status, commandId]);
        row.actions.push({ id: actionId, type: 'plan', owner: currentName(lead.owner), source: 'Work Pulse', version, ...patch });
      } else {
        version = plan.version + 1;
        row.actions = row.actions.map(action => action.id === actionId ? { ...action, version, ...patch } : action);
      }
      files.set(id, row);
      return { ok: true, externalRef, version, status, commandId };
    });
  }
  const stamp = () => new Date(now()).toISOString();
  function scope(id, actor) {
    const lead = typeof id === 'string' && getLead(id);
    actor.customers?.requireCustomer(lead);
    guard(lead, 404, '找不到此客户');
    guard(actor.customers || canReadOwner(actor, lead.owner?.id), 403, '无权访问当前客户的跟进档案');
    return lead;
  }
  function current(lead, row = currentFile(lead.id)) {
    // Keep the source window of every existing file. Changing publication mode
    // must not remove old paragraphs or cause a mass rewrite of active files.
    const since=row.submittedSince ?? (submittedMessages && !row.version ? autoSince : null);
    const scoped=Number.isFinite(since) && !!submittedMessages;
    const messages = scoped ? submittedMessages(lead,since) : readMessages(lead);
    const materials=scoped ? item=>(readRecordings?.(item)||[]).filter(r=>Date.parse(r.uploadedAt)>=since) : readRecordings;
    if (scoped) lead={...lead, events:(lead.events||[]).filter(e=>Date.parse(e.recordedAt||e.at)>=since)};
    const dossier = dossierFor(lead, messages);
    const picture = pictureOf(lead, dossier, ratingFor(lead), appointmentsFor(lead, messages), row.actions, dateFor);
    // 档案里的等级和客户总表、日报用同一个聊天评级
    const facts = dossierFacts(lead,materials);
    if (gradeFor) picture.customerGrade = facts.grade || '待评估';
    const fields = projectPortrait(dossier || {}).fields;
    picture.portrait = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, {
      label: field.label, value: clean(field.value, 400), quote: clean(field.quote), at: field.at,
      state: field.state, manual: field.manual,
    }]));
    picture.wecomAccount = clean(lead.wecom?.memberId, 100);
    picture.systemTags = filterFinancial(facts.card)?.systemTags || [];
    picture.lastUploadedAt = facts.lastUploadedAt;
    if (facts.transcribing) picture.transcribing = true;
    if (facts.asrFailed) picture.asrFailed = true;
    if (facts.card) {
      picture.customerGrade = facts.card.grade.grade === 'pending' ? '待评估' : facts.card.grade.grade;
      picture.crmStage = ({ new: '未首联', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间',
        won: '已成交', sleeping: '休眠', lost: '已流失' })[facts.card.stage];
    }
    const chronology = readTimeline(lead, messages, dateFor, materials, scoped);
    const sources = new Map(chronology.units.flatMap(unit => unit.sources.map(source => [source.ref, source])));
    const chosen = Object.values(row.selectedUnits || {}).flatMap(unit => {
      const currentSources = unit.sources.map(source => sources.get(source.ref)).filter(Boolean);
      return currentSources.length ? [{ ...unit, sources: currentSources, version: contextHash(currentSources),
        at: currentSources.at(-1).at, firstAt: currentSources[0].at }] : [];
    }).sort((a, b) => (a.at || '').localeCompare(b.at || ''));
    const calls = chronology.units.filter(unit => unit.group.startsWith('call:'));
    const legacy = row.selectionMode ? chronology.units.filter(unit => unit.group.startsWith('call:') ||
      row.notes[unit.id] && !row.notes[unit.id].selected) : chronology.units;
    const timeline = { ...chronology, units: [...legacy, ...chosen] };
    const organizeUnits = row.selectionMode ? [...chosen, ...calls] : chronology.units;
    const inputVersion = contextHash([rule, lead.id, lead.name, picture, facts.eligible, timeline.events,
      timeline.units.map(unit => [unit.id, unit.version]), row.corrections]);
    const included = note => {
      const allowed = eligibleSuggestion(picture, note.purchaseIds);
      return { ...note, suggestion: allowed ? note.suggestion : '',
        ...(note.reviewHistory && { reviewHistory: note.reviewHistory.map(review => ({
          ...review, next: allowed && !review.stale ? review.next : '',
        })) }) };
    };
    const notes = viewNotes(timeline.units, row.notes, row.corrections).map(included);
    const publicationNotes = viewNotes(timeline.units, row.notes, row.corrections, true).map(included);
    const pending = organizeUnits.filter(unit => row.notes[unit.id]?.sourceVersion !== unit.version);
    const progress = [...notes.flatMap(note => note.correction ? [{ at: note.at, text: note.correction.text }] :
      [...note.results, ...note.customer, ...note.sales].map(item => ({ ...item, text: item.from + ' · ' + item.text })))].find(item => item.text) || null;
    return { inputVersion, ...(scoped && {submittedSince:since}), autoEligible: facts.eligible, picture, timeline, organizeUnits, sourceUnits: chronology.units, pending, notes, publicationNotes, progress,
      recommendation: followupRecommendation({ lead, messages, picture, dateFor, now: now() }),
      identityPending: Boolean(dossier?.unresolvedIdentity), name: clean(lead.name, 100) };
  }
  function organizerFor(lead, actor, managerId) {
    if (!lead.owner?.id) return null;
    if (canWriteOwner(actor, lead.owner.id)) return actor === 'manager' && managerId ? managerId : actorId(actor);
    return null;
  }
  const taskIsCurrent = task => task.credentialEpoch == null ||
    credentialEpoch?.(task.requestedBy) === task.credentialEpoch;
  function requestTask(id, actor, retry = false, managerId, { manual = false, refresh = false, reviewGroup, inherited } = {}) {
    return storage.transaction(() => {
      const lead = scope(id, actor);
      const requestedBy = organizerFor(lead, actor, managerId);
      guard(requestedBy, 403, '请由负责人发起整理');
      const epoch = inherited?.credentialEpoch ?? (typeof actor === 'object' ? credentialEpoch?.(requestedBy) : undefined);
      const authorization = { requestedBy, credentialEpoch: epoch, onBehalfOf: requestedBy === lead.owner.id ? null : lead.owner.id };
      const row = currentFile(id), input = current(lead, row);
      guard(!input.identityPending, 409, '客户身份待核对');
      const prior = row.latestTask && tasks.get(row.latestTask);
      const reviewParts = reviewGroup && input.timeline.units.filter(unit => unit.group === reviewGroup &&
        row.notes[unit.id]?.sourceVersion === unit.version && unit.sources.length).slice(-maxParts);
      if (reviewGroup) guard(reviewParts.length, 409, '请先整理并保存这次沟通的纪要');
      if (prior?.owner === lead.owner.id && prior.inputVersion === input.inputVersion && taskIsCurrent(prior) &&
          ['queued', 'running'].includes(prior.state)) {
        guard(!reviewGroup || prior.reviewGroup === reviewGroup, 409, '这张卡正在处理，请完成后再复盘');
        if (!manual || prior.manual) return prior;
        const next = { ...prior, manual: true, ...authorization };
        tasks.set(prior.id, next);
        return next;
      }
      if (!reviewGroup && !refresh && row.inputVersion === input.inputVersion && !input.pending.length && prior?.state === 'saved') return prior;
      if (!input.timeline.units.length && !Object.keys(row.notes).length && !input.autoEligible && !manual && !publish?.isBound?.(id)) return null;
      const refetch = refresh && !row.selectionMode && !input.pending.length && input.organizeUnits.length > 0;
      const parts = (reviewParts || (refetch ? input.organizeUnits.slice(-maxParts) : input.pending.slice(0, maxParts))).map(unit => unit.id);
      const idempotency = contextHash([id, input.inputVersion, parts, ...(refetch || reviewGroup ? [randomUUID()] : [])]);
      const old = tasks.get(idempotency);
      const next = old && (old.state==='superseded' || retry && (['failed', 'cancelled'].includes(old.state) || !taskIsCurrent(old)))
        ? { ...old, ...authorization, manual: old.manual || manual, finishedAt: null, state: 'queued', issue: '', lease: null } : old || {
          id: idempotency, customerId: id, owner: lead.owner.id, ...authorization, inputVersion: input.inputVersion, parts,
          createdAt: stamp(), manual, ...(reviewGroup && { reviewGroup }), ...(row.selectionMode && !reviewGroup && { conversation: true }), state: 'queued', trace: [],
        };
      if (next !== old) tasks.set(next.id, next);
      files.set(id, { ...row, ...(input.submittedSince!=null && {submittedSince:input.submittedSince}), enrolled: true, transcribing:!!input.picture.transcribing, asrFailed:!!input.picture.asrFailed, latestTask: next.id });
      return next;
    });
  }
  function requestConversation(id, actor, managerId) {
    return storage.transaction(() => {
      const lead = scope(id, actor);
      guard(organizerFor(lead, actor, managerId), 403, '请由负责人整理会话');
      const row = currentFile(id), input = current(lead, row);
      guard(!input.identityPending, 409, '客户身份待核对');
      const previous = row.latestTask && tasks.get(row.latestTask);
      if (previous && ['queued', 'running'].includes(previous.state)) return previous;
      const chosen = Object.values(row.selectedUnits || {});
      const used = new Set(chosen.flatMap(unit => unit.sources.map(source => source.ref)));
      const selectedUnits = { ...row.selectedUnits };
      for (const unit of input.sourceUnits) {
        const sources = unit.sources.filter(source => source.channel === '企微' && source.at && !used.has(source.ref));
        if (!sources.length) continue;
        const version = contextHash(sources);
        const key = 'selected:' + version.slice(0, 32);
        selectedUnits[key] = { id: key, group: key, version, sources, selected: true,
          at: sources.at(-1).at, firstAt: sources[0].at, channel: sources[0].channel };
      }
      if (Object.keys(selectedUnits).length === chosen.length &&
          !input.pending.some(unit => unit.selected || unit.group.startsWith('call:'))) {
        return row.selectionMode && row.version && row.inputVersion !== input.inputVersion ?
          requestTask(id, actor, true, managerId, { manual: true }) : null;
      }
      files.set(id, { ...row, selectionMode: true, selectedUnits });
      return requestTask(id, actor, true, managerId, { manual: true });
    });
  }
  function claim(id, { manualOnly = false, metersModelRequests = false } = {}) {
    return storage.transaction(() => {
      const queue = id ? [tasks.get(id)] : tasks.entries().map(([, task]) => task);
      for (const task of queue) {
        if (!task || manualOnly && !task.manual || !(task.state === 'queued' || task.state === 'running' && task.lease?.until <= now())) continue;
        if (!taskIsCurrent(task)) {
          tasks.set(task.id, { ...task, state: 'cancelled', lease: null, finishedAt: stamp(), issue: '发起人的权限已撤回' });
          continue;
        }
        const lead = getLead(task.customerId);
        if (lead && !task.manual && deferred(lead)) continue;
        const folder = lead && current(lead);
        if (!folder || folder.identityPending || lead.owner?.id !== task.owner || folder.inputVersion !== task.inputVersion) {
          tasks.set(task.id, { ...task, state: 'superseded', issue: '客户资料或负责人已更新' });
          continue;
        }
        const lease = { key: randomUUID(), until: now() + leaseMs };
        if (aiExecution && !task.lease?.requestMetered && task.state === 'running' && task.lease) aiExecution.settle(task.lease.key, { success: false });
        try { if (!metersModelRequests) aiExecution?.admit('harness', lease.key); }
        catch (error) {
          if (['MODEL_PAUSED', 'MODEL_LIMIT'].includes(error.code)) return null;
          throw error;
        }
        if (metersModelRequests) lease.requestMetered = true;
        const active = { ...task, startedAt: stamp(), state: 'running', lease };
        tasks.set(active.id, active);
        return { id: active.id, lease: active.lease.key };
      }
      return null;
    });
  }
  function permitted(handle, saved = false) {
    const task = tasks.get(handle?.id);
    guard(task && task.lease?.key === handle.lease, 403, '档案任务执行范围无效');
    guard(taskIsCurrent(task), 403, '发起人的权限已撤回');
    if (saved && task.state === 'saved') return task;
    guard(task.state === 'running' && task.lease.until > now(), 409, '整理任务已结束或过期');
    const lead = getLead(task.customerId);
    const input = lead && current(lead);
    guard(input && !input.identityPending && (task.manual || !deferred(lead)) && lead.owner?.id === task.owner && input.inputVersion === task.inputVersion,
      409, '客户资料或负责人已变化，请重新整理');
    return task;
  }
  function traceFor(task, trace) {
    const evidence = trace && Object.fromEntries(['sessionId', 'tool', 'callId', 'provider', 'model']
      .filter(key => typeof trace[key] === 'string' && trace[key].length <= 180).map(key => [key, trace[key]]));
    return evidence ? [...task.trace, evidence].slice(-30) : task.trace;
  }
  function report(task) {
    const published = task.operationId && outbox.get(task.operationId);
    return { state: task.state, savedVersion: task.savedVersion || null,
      publish: published ? safeReceipt(published) : null, issue: task.issue || null };
  }
  const service = {
    context(handle, args, trace) {
      guard(args && Object.keys(args).length === 0, 400, '读取范围由任务确定');
      return storage.transaction(() => {
        const task = permitted(handle);
        const input = current(getLead(task.customerId));
        tasks.set(task.id, { ...task, trace: traceFor(task, trace) });
        return { inputVersion: task.inputVersion, customer: input.name, picture: input.picture,
          ...(task.reviewGroup ? { mode: 'retrospective' } : task.conversation ? { mode: 'conversation', prior: input.notes.filter(note => note.selected).slice(0, 3).map(note => ({
            at: note.at, customer: note.customer.map(item => item.text), sales: note.sales.map(item => item.text),
            results: note.results.map(item => item.text),
          })) } : {}), coverage: {
          total: input.organizeUnits.length, pending: input.pending.length,
        }, units: input.timeline.units.filter(unit => task.parts.includes(unit.id)).map(unit => ({
          ...unit, sources: unit.sources.map(({ originalId: _, ...source }) => source),
        })) };
      });
    },
    async save(handle, args, trace) {
      const receipt = storage.transaction(() => {
        const task = permitted(handle, true);
        guard(args && Object.keys(args).every(key => ['inputVersion', 'notes', 'minutes'].includes(key)) &&
          args.inputVersion === task.inputVersion && Array.isArray(args.notes) && args.notes.length <= maxParts,
        400, '保存参数必须符合当前任务的结构');
        const digest = contextHash(args);
        if (task.state === 'saved') {
          guard(task.digest === digest, 409, '此操作已有不同的保存结果');
          return report(task);
        }
        const lead = getLead(task.customerId);
        const input = current(lead);
        const entries = args.notes;
        guard(entries.length === task.parts.length && new Set(entries.map(note => note?.unit)).size === entries.length &&
          entries.every(note => task.parts.includes(note.unit)), 400, '请为本批每个沟通单元提交一份纪要');
        const row = currentFile(lead.id);
        const unitById = new Map(input.timeline.units.map(unit => [unit.id, unit]));
        const notes = { ...row.notes };
        for (const raw of entries) {
          guard(!task.conversation || typeof raw.keep === 'boolean', 400, '会话整理需明确是否有值得新增的进展');
          const unit = unitById.get(raw.unit);
          const previous = notes[raw.unit];
          if (task.reviewGroup) {
            guard(previous?.sourceVersion === unit.version, 409, '原纪要已变化，请重新整理后复盘');
            const review = retrospectiveOf(raw, unit, input.picture, previous, stamp());
            notes[raw.unit] = { ...previous, reviewHistory: [...(previous.reviewHistory || []), review] };
          } else if (task.conversation && raw.keep !== true) {
            notes[raw.unit] = { skipped: true, selected: true, unit: unit.id, sourceVersion: unit.version };
          } else {
            const note = noteOf(raw, unit, input.picture, stamp());
            guard(!task.conversation || note.results.length || note.customer.length || note.sales.length, 409, '有效进展需有原话依据');
            notes[raw.unit] = { ...note,
              ...(previous?.reviewHistory?.length && { reviewHistory: previous.reviewHistory }) };
          }
        }
        const next = current(lead, { ...row, notes });
        const minutes = !task.reviewGroup && args.minutes ? minutesOf(args.minutes, next.picture) :
          (next.autoEligible || task.manual ? row.minutes || null : null);
        const priorVersion = row.version && versions.get(versionKey(lead.id, row.version));
        if (task.conversation && entries.length && entries.every(raw => raw.keep !== true) && (!priorVersion ||
            contextHash([priorVersion.picture, priorVersion.notes, priorVersion.events]) ===
            contextHash([next.picture, next.notes, next.timeline.events]))) {
          const saved = { ...task, digest, state: 'saved', noProgress: true, savedVersion: row.version || null,
            trace: traceFor(task, trace) };
          tasks.set(task.id, saved);
          files.set(lead.id, { ...row, notes, ...(minutes && { minutes }), inputVersion: next.inputVersion, latestTask: task.id });
          return report(saved);
        }
        const content = { customerId: lead.id, name: next.name, owner: next.picture.owner, picture: next.picture, notes: next.notes,
          ...(minutes && { minutes }),
          progress: next.progress, recommendation: next.recommendation, ...(row.selectionMode && { selectionMode: true }),
          publicationNotes: next.publicationNotes, publicationPending: next.pending.map(unit => unit.id),
          events: next.timeline.events, coverage: coverage(next), lastSales: next.timeline.lastSales,
          lastReply: next.timeline.lastReply, inputVersion: next.inputVersion };
        const version = contextHash([next.inputVersion, next.notes.map(({ processedAt: _, ...note }) => note), next.recommendation, minutes || null]);
        const target = readTarget();
        const operationId = contextHash([lead.id, version, target?.id || 'awaiting-target']);
        const at = stamp();
        if (!versions.get(versionKey(lead.id, version))) versions.set(versionKey(lead.id, version), { ...content, version, at });
        if (!outbox.get(operationId)) outbox.set(operationId, { id: operationId, customerId: lead.id, owner: task.owner, version,
          manual: Boolean(task.manual), inputVersion: task.inputVersion, targetId: target?.id || null, phase: 'queued', createdAt: at });
        const saved = { ...task, digest, state: 'saved', savedVersion: version, operationId, trace: traceFor(task, trace) };
        tasks.set(task.id, saved);
        files.set(lead.id, { ...row, notes, minutes, remaining:next.pending.length, inputVersion: next.inputVersion, latestTask: task.id, version, operationId });
        return report(saved);
      });
      if (receipt.publish?.id && publish && autoPublish()) await publish.run(receipt.publish.id);
      return report(tasks.get(handle.id));
    },
    result(handle, args, trace) {
      guard(args && Object.keys(args).length === 0, 400, '结果范围由任务确定');
      return storage.transaction(() => {
        const task = permitted(handle, true);
        tasks.set(task.id, { ...task, trace: traceFor(task, trace) });
        return report(task);
      });
    },
  };
  function finish(handle, issue, result) {
    storage.transaction(() => {
      const task = tasks.get(handle.id);
      if (task?.lease?.key !== handle.lease) return;
      if (!task.lease.requestMetered) aiExecution?.settle(handle.lease, { success: task.state === 'saved', model: result?.model,
        usage: result?.usage });
      const harness = result || task.harness || null;
      if (task.state === 'saved') {
        tasks.set(task.id, { ...task, harness, finishedAt: stamp() });
        if (task.conversation && taskIsCurrent(task)) {
          const row = currentFile(task.customerId);
          const lead = getLead(task.customerId);
          if (row.latestTask === task.id && lead?.owner?.id === task.owner && current(lead, row).pending.length) {
            const actor = task.requestedBy === task.owner ? task.owner : 'manager';
            const next = requestTask(task.customerId, actor, false, actor === 'manager' ? task.requestedBy : undefined,
              { manual: true, inherited: task });
            if (next?.state === 'queued') manualQueue.add(next.id);
          }
        }
      }
      else if (task.state === 'running') tasks.set(task.id, { ...task, state: 'failed', harness, finishedAt: stamp(),
        issue: result?.failures?.length ? (result.failures.findLast(item => item.issue)?.issue || 'Harness 业务工具未通过，本次纪要未保存，可重试') :
          issue || 'Harness 未提交可保存的纪要，请重试' });
    });
  }
  // A fresh submission is picked up on the next scheduler tick. Do not clear
  // a later submission with a stale read, or re-enqueue an unchanged version.
  function drainSubmissions() {
    if (!storage.sqlite) return;
    const pending = storage.read(db => db.prepare(`SELECT key FROM documents
      WHERE namespace='customer-followup' AND body->>'$.pendingSince' IS NOT NULL
      AND coalesce(body->>'$.retrySubmissionAt',0)<=? ORDER BY updated_at LIMIT ?`).all(now(),autoEnrollLimit));
    for (const {key} of pending) {
      storage.transaction(() => {
        const row = files.get(key), lead = getLead(key);
        if (!row?.pendingSince) return;
        try {
          if (lead?.owner?.id && !deferred(lead) && requestTask(key,lead.owner.id)) {
            files.update(key, value=>({...value, pendingSince:null, retrySubmissionAt:null, submissionIssue:null}));
            return;
          }
        } catch (error) {
          if (!(error instanceof RequestError)) throw error;
        }
        files.update(key, value=>({...value, retrySubmissionAt:now()+60000, submissionIssue:'客户身份或归属待核对'}));
      });
    }
  }
  function drainManualQueue() {
    if (paused || running || !manualQueue.size) return;
    const id = manualQueue.values().next().value;
    manualQueue.delete(id);
    manualWork = withBrowserWrite(undefined, () => tick({ id })).catch(() => {});
  }
  function gradeOf(lead) {
    if (gradeFor) {
      try {
        const grade = gradeFor(lead);
        return typeof grade === 'string' ? { grade } : grade || {};
      } catch { return {}; }
    }
    let rating = null;
    try { rating = ratingFor(lead); } catch { rating = null; }
    const deal = rating?.active || (rating?.items?.length === 1 ? rating.items[0] : null);
    return { grade: (deal?.effective && !deal.effective.cleared && deal.effective.grade) ||
      (rating?.legacy && !rating.legacy.cleared && rating.legacy.grade) || lead.effectiveGrade || lead.grade || '' };
  }
  function dossierFacts(lead, materials=readRecordings) {
    const screenshot = lastScreenshotAt(lead);
    const card = crmCardView(lead, null, { now: now() });
    // rowsFor returns committed audio uploads. Transcription can still be queued.
    const recordings = materials?.(lead) || [];
    const facts = submissionFacts(lead, screenshot, recordings, autoSince);
    return { card, eligible: qualifiesForAutoDossier(facts), grade: (card?.grade || gradeOf(lead)).grade,
      lastUploadedAt: facts.lastUploadedAt, transcribing: facts.transcribing, asrFailed:facts.asrFailed };
  }
  async function enrollSubmissions(stopped) {
    let enrolled = 0;
    const leads = [...listLeads()].filter(lead => lead?.id && lead.owner?.id && !files.get(lead.id)?.enrolled)
      .sort((a, b) => (Date.parse(b.enteredAt) || 0) - (Date.parse(a.enteredAt) || 0));
    for (const lead of leads) {
      await yieldToLoop();
      if (stopped() || paused || enrolled >= autoEnrollLimit) return;
      if (files.get(lead.id)?.enrolled) continue;
      if (!dossierFacts(lead).eligible && !publish?.isBound?.(lead.id)) {
        // Local-only organizers can still process legacy chats without a Feishu publication target.
        if (lead.crmV2 || lead.nonTarget || publish) continue;
        let messages, analysis;
        try { messages = readMessages(lead); analysis = analysisFor(lead); } catch { continue; }
        if (!followupWorth({ messages, recordings: readRecordings?.(lead), analysis, grade: gradeOf(lead).grade }).ok) continue;
      }
      if (deferred(lead)) continue;
      try { if (requestTask(lead.id, lead.owner.id)) enrolled++; }
      catch (error) { if (!(error instanceof RequestError)) throw error; }
    }
  }
  // The model task stays queued (or retryable). This provisional snapshot is
  // for the first document only and never replaces a previous published summary.
  function stageBasic(taskId) {
    storage.transaction(() => {
      const task=tasks.get(taskId);
      if (!task || task.manual || !['queued','failed'].includes(task.state)) return;
      const id=task.customerId, lead=getLead(id), row=files.get(id);
      if (!lead || row?.latestTask!==taskId || row.version || lead.owner?.id!==task.owner ||
          deferred(lead) || publish?.isBound?.(id)) return;
      const input=current(lead,row);
      if (!input.autoEligible || input.identityPending || input.inputVersion!==task.inputVersion) return;
      const {picture,inputVersion}=input;
      const version=contextHash(['basic',id,inputVersion]);
      const target=readTarget(), at=stamp();
      const operationId=contextHash([id,version,target?.id || 'awaiting-target']);
      versions.set(versionKey(id,version),{basic:true,version,at,customerId:id,name:input.name,
        owner:picture.owner,picture,inputVersion,notes:[],events:input.timeline.events.filter(e=>e.type==='attempt' && !e.revoked),
        progress:{text:picture.transcribing?'录音已保存，等待转写':'记录已保存，等待整理'},
        coverage:coverage(input),lastSales:input.timeline.lastSales,lastReply:input.timeline.lastReply});
      outbox.set(operationId,{id:operationId,customerId:id,owner:task.owner,version,inputVersion,basic:true,
        manual:false,targetId:target?.id || null,phase:'queued',createdAt:at});
      files.set(id,{...row,version,operationId});
    });
  }
  async function tick({ id, stopped = () => false, manualOnly = false } = {}) {
    if (paused || running || stopped() || storage.readOnly) return;
    running = true;
    try {
      if (!id && !manualOnly && autoEnabled()) drainSubmissions();
      // 逐户重算跟进输入是同步的重活：每分钟扫一次，户与户之间让出主线程，避免卡住登录校验等请求。
      if (!id && !manualOnly && autoEnabled() && now() - lastAutoScan >= autoScanEvery) {
        lastAutoScan = now();
        for (const [customerId] of [...files.entries()]) {
          await yieldToLoop();
          if (stopped() || paused) break;
          const row = files.get(customerId);
          const owner = row?.enrolled && getLead(customerId)?.owner?.id;
          if (owner && !stopped() && !deferred(getLead(customerId))) {
            // 失败的整理隔 30 分钟自动重来一次，最多 3 次；之后等客户有新聊天或有人点「整理」
            const latest = row.latestTask && tasks.get(row.latestTask);
            const tries = latest?.autoRetries || 0;
            const retry = latest?.state === 'failed' && tries < autoRetryLimit &&
              now() - (Date.parse(latest.finishedAt) || 0) >= autoRetryAfter;
            try {
              const next = requestTask(customerId, owner, retry);
              if (retry && next?.id === latest.id && next.state === 'queued') tasks.set(next.id, { ...next, autoRetries: tries + 1 });
            } catch (error) { if (!(error instanceof RequestError)) throw error; }
          }
        }
        if (!stopped() && now() - lastEnrollScan >= autoEnrollEvery) {
          lastEnrollScan = now();
          await enrollSubmissions(stopped);
        }
      }
      const ready=harness?.status()?.ready;
      if (ready && !stopped() && (id || manualOnly || autoEnabled())) {
        const task = claim(id, { manualOnly, metersModelRequests: harness.metersModelRequests === true });
        if (task) {
          try { finish(task, '', await harness.run(task, service, AbortSignal.timeout(105000))); }
          catch (error) { finish(task, ['TimeoutError', 'AbortError'].includes(error?.name) ?
            'Harness 整理超时。可重试，已保存的纪要仍可查看。' : 'Harness 暂未完成本次整理'); }
          if (!stopped() && !manualOnly && !id && autoEnabled()) stageBasic(task.id);
        }
      } else if (!ready && !id && !manualOnly && !stopped() && autoEnabled() && publish) {
        const waiting=files.entries().filter(([,r])=>r.latestTask && !r.version).slice(0,autoEnrollLimit);
        for (const [,row] of waiting) stageBasic(row.latestTask);
      }
      if (!id && !manualOnly && !stopped()) await publish?.tick();
    } finally {
      running = false;
      drainManualQueue();
    }
  }
  function progressState(id) {
    const row=files.get(id);
    if (!row?.enrolled && !row?.version) return null;
    const task=row.latestTask && tasks.get(row.latestTask);
    const op=row.operationId && outbox.get(row.operationId);
    const at=row.pendingSince || task?.createdAt || op?.createdAt || row.submission?.at;
    const issue=row.submissionIssue || (row.asrFailed && '录音已保存，转写失败，可重试') || task?.issue || op?.issue;
    const synced=!row.remaining && op?.phase==='synced' && op.document?.version===row.version && op.version===row.version &&
      op.targetId===readTarget()?.id && task?.state==='saved' && task.operationId===op.id;
    const state=row.submissionIssue ? 'review' : row.pendingSince ? 'pending' : row.asrFailed ? 'failed' : row.transcribing ? 'transcribing' :
      task?.state==='failed' ? 'failed' : !task || ['queued','running','superseded'].includes(task.state) ? 'pending' :
      task.state==='cancelled' ? 'review' : synced ? 'synced' :
      ['needs-review','permission-denied','ineligible'].includes(op?.phase) ? 'review' : 'publishing';
    return {state,at,overdue:state!=='synced' && now()-Date.parse(at)>(state==='pending'?5:15)*60000,
      ...(state==='synced' && {url:op.url,verifiedAt:op.document.verifiedAt}), ...(issue && state!=='synced' && {issue})};
  }
  function view(id, actor, query = new URLSearchParams(), managerId) {
    const lead = scope(id, actor);
    const row = currentFile(id), input = current(lead, row);
    const task = row.latestTask && tasks.get(row.latestTask);
    const receipt = row.operationId && outbox.get(row.operationId);
    const stale = row.inputVersion !== input.inputVersion || input.pending.length > 0;
    const callUnits = new Map(input.timeline.units.filter(unit => unit.group.startsWith('call:')).map(unit => [unit.id, unit]));
    const recordingRevisions = Object.values(row.notes).filter(note => note.unit?.startsWith('call:') &&
      callUnits.get(note.unit)?.version !== note.sourceVersion).map(note => ({
      unit: note.unit, state: callUnits.has(note.unit) ? 'needs-revision' : 'withdrawn',
    }));
    const at = query.get('date');
    const channel = query.get('channel');
    const purchase = query.get('purchase');
    const timeline = [...input.notes.map(note => ({ ...note, type: 'memo' })), ...input.timeline.events]
      .filter(item => (!at || item.at && dateFor(item.at) === at) && (!channel || item.channel === channel) &&
        (!purchase || item.purchaseIds?.includes(purchase)))
      .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
    const offset = Math.max(0, Math.min(1000000, Number.parseInt(query.get('offset'), 10) || 0));
    const target = readTarget();
    const stableReceipt = receipt ? safeReceipt(receipt) : null;
    const migration = publish?.needsMigration?.(id);
    const acl = publish?.aclStatus?.(id, lead.owner?.id);
    const runtime = status() || { ready: false, reason: '等待 Harness 处理' };
    const organizer = organizerFor(lead, actor, managerId);
    const canEdit = canWriteOwner(actor, lead.owner?.id);
    const ownerLocation = lead.owner?.id ? ownerLocationFor(lead.owner.id) : null;
    const display=displayDossier?.(lead);
    const picture=display ? {...input.picture,fields:display.fields,portrait:projectPortrait(display).fields} : input.picture;
    return forViewer({ id, name: input.name, archiveProgress:progressState(id), canEdit, canOrganize: Boolean(organizer),
      canCancel: canEdit, inputVersion: input.inputVersion, picture,
      progress: input.progress, recommendation: input.recommendation, ...(row.minutes && { minutes: row.minutes }),
      notes: timeline.slice(offset, offset + 18), total: timeline.length,
      ...(offset + 18 < timeline.length && { next: offset + 18 }),
      rawCount: input.timeline.units.reduce((n, unit) => n + unit.sources.length, 0),
      coverage: coverage(input), selectionMode: Boolean(row.selectionMode), availableSources: input.sourceUnits.length,
      lastSales: input.timeline.lastSales, lastReply: input.timeline.lastReply,
      version: row.version || null, stale, recordingRevisions, identityPending: input.identityPending, runtime,
      task: task ? { id: task.id, state: task.state, ...(task.noProgress && { noProgress: true }), ...(task.reviewGroup && { review: true, reviewGroup: task.reviewGroup }), issue: task.issue || null, startedAt: task.startedAt || null,
        finishedAt: task.finishedAt || null } : null, publicationBlock: publicationBlock(lead.owner?.id,id),
      sync: stableReceipt ? { ...stableReceipt, ...(migration && { issue: '已保存的飞书档案待迁移到三区结构' }),
        synced: Boolean(!stale && !migration && stableReceipt.synced && stableReceipt.version === row.version &&
          (!target || !receipt.targetId || target.id === receipt.targetId)) } : null,
      ownerLocation, allowSelfSelectLocation: Boolean(target?.allowSalesSelfSelect),
      acl, targetConfigured: Boolean(target), ...(hasAllScope(actor) && { diagnostics: task ? { trace: task.trace, harness: task.harness || null } : null }),
    },lead,actor);
  }
  function edit(id, context, body) {
    const actor = actorId(context);
    return storage.transaction(() => {
      const lead = scope(id, context);
      guard(canWriteOwner(context, lead.owner?.id), 403, '请由当前负责销售维护档案');
      const row = currentFile(id), input = current(lead, row);
      if (body.action === 'correct') {
        const text = clean(body.text, 360);
        guard(input.notes.some(note => note.group === body.group) && (text || body.text === ''), 400, '请指定要修正的纪要');
        const before = row.corrections[body.group];
        row.corrections = { ...row.corrections, [body.group]: { text, actor, at: stamp(),
          history: before ? [...(before.history || []), { text: before.text, actor: before.actor, at: before.at }] : [] } };
      } else if (body.action === 'plan') {
        const text = clean(body.text);
        const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(body.at || '') ? iso(body.at + ':00+08:00') : iso(body.at);
        const purchaseId = body.purchaseId || null;
        guard(text && (!body.at || at) && (!purchaseId || input.picture.purchases.some(item => item.id === purchaseId)), 400, '行动或时间格式有误');
        const channel = clean(body.channel, 10);
        guard(body.internal === true || input.picture.stage !== '已结束', 409, '客户已结束，仅能保留内部安排');
        row.actions = [...row.actions, { id: randomUUID(), type: body.internal === true ? 'internal' : 'plan', state: 'pending',
          text, at: body.at?.length === 10 ? body.at : at, precision: body.at?.length === 10 ? 'date' : 'minute',
          owner: currentName(lead.owner), purchaseId, channel: body.internal === true ? null : channel, source: '销售已保存计划' }];
      } else if (body.action === 'action-state') {
        const entry = row.actions.find(item => item.id === body.actionId);
        guard(entry && entry.state === 'pending' && ['completed', 'cancelled'].includes(body.state), 409, '行动状态已经变化');
        const proof = clean(body.proof, 240);
        guard(body.state !== 'completed' || proof, 400, '请填写完成依据');
        row.actions = row.actions.map(item => item.id === entry.id ? { ...item, state: body.state, proof, version: (item.version || 1) + 1, lastCommandId: undefined,
          changedAt: stamp(), changedBy: actor } : item);
      }
      files.set(id, row);
    });
  }
  async function handle(request, actor, { managerId } = {}) {
    const url = new URL(request.url);
    const id = url.searchParams.get('lead');
    if (request.method === 'GET') {
      const data = view(id, actor, url.searchParams, managerId);
      if (actor.customers) actor.customers.audit(getLead(id));
      return reply(200, data);
    }
    const body = await readBody(request);
    assertActorCurrent(actor);
    const lead = scope(body.id, actor);
    actor.customers?.requireCustomer(lead, true);
    guard(canWriteOwner(actor, lead.owner?.id), 403, '请由负责销售维护档案');
    const currentView = () => view(lead.id, actor, undefined, managerId);
    if (['organize', 'organize-conversation', 'review-followup'].includes(body.action)) {
      const reviewGroup = body.action === 'review-followup' ? body.group : undefined;
      if (body.action === 'review-followup') guard(typeof reviewGroup === 'string' && Boolean(reviewGroup), 400, '请选择要复盘的沟通');
      const task = body.action === 'organize-conversation' ? requestConversation(lead.id, actor, managerId) :
        requestTask(lead.id, actor, true, managerId, { manual: true, refresh: body.refresh === true, reviewGroup });
      if (!task && body.action === 'organize-conversation') return reply(200, { ...currentView(), organizeResult: 'no-new-sources' });
      guard(task, 422, '请先上传聊天截图，或补记一次沟通');
      if (task.state === 'queued') {
        manualQueue.add(task.id);
        drainManualQueue();
      }
      if (task.state === 'saved' && task.operationId && autoPublish() && outbox.get(task.operationId)?.phase === 'ineligible') {
        await publish?.run(task.operationId, { retry: true, manual: true });
      }
      const view = currentView();
      return reply(202, { ...view, organizeResult: task.state === 'saved' ? 'up-to-date' : view.task?.state });
    }
    if (body.action === 'retry-sync') {
      guard(canWriteOwner(actor, lead.owner?.id), 403, '请由负责销售重试发布');
      const row = currentFile(lead.id);
      guard(row.operationId && publish, 409, '当前没有已保存的发布操作');
      let operationId = row.operationId;
      const target = readTarget();
      const previous = outbox.get(operationId);
      if (target && previous?.targetId && target.id !== previous.targetId) {
        const input = current(lead, row);
        guard(!input.identityPending, 409, '客户身份待核对，请先统一身份再同步');
        operationId = contextHash([lead.id, row.version, target.id]);
        storage.transaction(() => {
          if (!outbox.get(operationId)) outbox.set(operationId, { id: operationId, customerId: lead.id, owner: lead.owner.id,
            version: row.version, inputVersion: input.inputVersion, targetId: target.id, phase: 'queued', createdAt: stamp() });
          files.set(lead.id, { ...row, operationId });
        });
      }
      await publish.run(operationId, { retry: true, manual: true });
      return reply(200, currentView());
    }
    if (['keep-feishu', 'overwrite-ai'].includes(body.action)) {
      guard(canWriteOwner(actor, lead.owner?.id), 403, '请由负责销售确认飞书概览差异');
      const row = currentFile(lead.id);
      const receipt = row.operationId && outbox.get(row.operationId);
      guard(receipt?.conflict && publish && receipt.version === body.version && Number.isInteger(body.revision) && body.revision > 0,
        409, '档案冲突已变化，请刷新后查看差异');
      await publish.run(row.operationId, { retry: true, decision: { action: body.action, revision: body.revision,
        actor: actorId(actor), assertCurrent: () => assertActorCurrent(actor) } });
      return reply(200, currentView());
    }
    if (body.action === 'cancel') {
      storage.transaction(() => {
        const task = tasks.get(currentFile(lead.id).latestTask);
        guard(canWriteOwner(actor, scope(lead.id, actor).owner?.id), 403, '请由负责人取消');
        if (task && ['queued', 'running'].includes(task.state)) {
          manualQueue.delete(task.id);
          tasks.set(task.id, { ...task, state: 'cancelled', finishedAt: stamp(), issue: '本次整理已取消' });
        }
      });
      return reply(200, currentView());
    }
    guard(['correct', 'plan', 'action-state'].includes(body.action), 400, '未知档案操作');
    edit(lead.id, actor, body);
    return reply(200, currentView());
  }
  return { handle, tick, claim, service, finish, view, requestTask, progressState, workPulsePlans, workPulsePlanOwner, applyWorkPulsePlanUpdate,
    autoArchiveEligible: lead => !deferred(lead) && dossierFacts(lead).eligible,
    pause() { paused = true; return manualWork; }, resume() { paused = false; drainManualQueue(); },
    checkInput(id) {
    const lead = getLead(id);
    if (!lead) return null;
    const input = current(lead);
    return { inputVersion: input.inputVersion, autoEligible: input.autoEligible, identityPending: input.identityPending, owner: lead.owner?.id || null };
  }, source: { files, versions, tasks, outbox } };
}

function coverage(input) {
  const done = input.organizeUnits.filter(unit => !input.pending.includes(unit));
  return { done: done.length, total: input.organizeUnits.length,
    through: done.at(-1)?.at || null, from: done[0]?.firstAt || null, pending: input.pending.length };
}

function safeReceipt(row) {
  return { id: row.id, version: row.version, phase: row.phase, ...(row.phase === 'permission-denied' && { status: row.phase, retryAt: row.due }), issue: row.issue || null, url: row.url || null,
    document: row.document ? { verifiedAt: row.document.verifiedAt, version: row.document.version,
      ...(row.document.images && { images: Object.fromEntries(Object.entries(row.document.images)
        .map(([slot, image]) => [slot, { status: image.status }])) }),
      overview: row.document.overview, pages: row.document.pages, rich: Boolean(row.document.rich) } : null,
    table: row.table ? { verifiedAt: row.table.verifiedAt, version: row.table.version } : null,
    tableSkipped: Boolean(row.tableSkipped),
    conflict: row.conflict || null, tableIssue: row.tableIssue || null,
    synced: row.phase === 'synced' && row.document?.version === row.version &&
      (row.tableSkipped === true || row.table?.version === row.version) };
}
