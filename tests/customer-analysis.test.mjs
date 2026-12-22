import { makePersonnelPreview } from '../sales-inbox/personnel-preview.mjs';
import { fixtureMessages, seedHistoricalChats } from './fixtures/historical-chats.mjs';
import { createDossierQueue } from '../sales-inbox/modules/dossier-queue.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createChatGrading } from '../sales-inbox/chat-grading.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { appointmentInstructions, createAppointmentReviews } from '../sales-inbox/appointment-review.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { communicationInstructions, createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { analysisInstructions, createCustomerAnalysis, createCustomerAnalysisQueue } from '../sales-inbox/customer-analysis.mjs';
import { allDossierFields, createCustomerDossiers } from '../sales-inbox/customer-dossier.mjs';
import { dossierInstructions } from '../sales-inbox/customer-dossier-extraction.mjs';
import { createDiagnosisReviews, diagnosisInstructions } from '../sales-inbox/diagnosis-review.mjs';
import { analyzeLead, generateCaseDraft, generateChatWorkspaceAnalysis, generateCustomerAnalysis } from '../sales-inbox/profile.mjs';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { businessDate, createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { createGradeSuggestions, gradeInstructions, gradeSignalLabels } from '../sales-inbox/sales-grading.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { defaultBusinessProfile } from '../sales-inbox/business-profile.mjs';

const date = '2026-11-23';
const time = clock => date + 'T' + clock + ':00+08:00';
const owner = { id: 'sales-one', name: '销售甲' };
const lead = { id: weComCustomerId('wwFixture', 'customer'), name: '客户甲', owner, wecom: true, events: [] };
const idFor = key => createHash('sha256').update(key).digest('hex');
const chat = (id, text, clock, direction = 'incoming') => ({ id: idFor(id), text, at: time(clock), direction });
const messages = [
  chat('proposal', '约明天下午3点电话可以吗？', '09:00', 'outgoing'),
  chat('basics', '我们公司叫海蓝学校，我们需要一个销售工作台。', '09:01'),
  chat('accepted', '好，先谈具体实施方案。', '09:02'),
  chat('done', '诊断已完成，发现报价流程的问题是审批耗时。', '09:03', 'outgoing'),
];
const request = (body, search = '') => new Request('https://fixture.test/' + search, body ? {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
} : {});

function responseFor(input) {
  const ref = phrase => input.messages.find(row => row.text.includes(phrase))?.ref || '';
  const accepted = input.messages.find(row => row.ref === ref('先谈'));
  const company = input.messages.find(row => row.ref === ref('海蓝学校'));
  const nextAction = '核对具体实施方案';
  return {
    dossier: { ...Object.fromEntries(Object.keys(allDossierFields).map(key => [key, []])),
      company: company ? [{ ref: company.ref, quote: company.text, value: '海蓝学校' }] : [] },
    gradeSignals: { ...Object.fromEntries(Object.keys(gradeSignalLabels).map(key => [key, []])),
      need: company ? [company.ref] : [], consult: accepted ? [accepted.ref] : [], missing: [], nextAction },
    days: input.days.map(({ date }) => {
      const rows = input.messages.filter(row => row.date === date);
      return { date,
        communication: { status: 'effective', reason: '讨论实施', evidence: [rows.find(row => row.from === '客户')?.ref || 'M9999'],
          confidence: 'high' },
        appointment: { status: accepted?.date === date ? 'ready' : 'none', reason: '核对是否约定时间',
          acceptedAt: accepted?.at || '', acceptedRef: accepted?.ref || '', scheduledAt: '2026-11-24T15:00',
          timeRefs: [ref('约明天')], evidence: [accepted?.ref || 'M9999'], confidence: 'high' },
        diagnosis: { status: rows.some(row => row.ref === ref('诊断已完成')) ? 'completed' : 'none', reason: '核对诊断完成',
          completedOn: date, completedRef: ref('诊断已完成'), findingRef: ref('审批耗时'),
          evidence: [ref('审批耗时')], confidence: 'high' } };
    }),
    portrait: { summary: '客户正在谈销售工作台实施', intent: '高', urgency: '中', budget: '未提及',
      decisionMaker: '未明确', needs: ['销售工作台'], objections: [], talkingPoints: [], tags: [], risks: [],
      evidence: [ref('海蓝学校')], nextAction, confidence: 'medium' },
    nextAction,
  };
}

function fixture(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-unified-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let current = { ...lead };
  let now = Date.parse(time('10:00'));
  let requestedModel = 'fixture-model';
  const submissions = [];
  const advice = [];
  const caseCalls = [];
  const local = createDossierQueue(folder, { now: () => now });
  const storage = workbenchFor(folder);
  const ai = options.r4 ? createAiShadow({ storage, now: () => now }) : undefined;
  const file = name => join(folder, name + '.json');
  const read = name => workbenchFor(folder).readFile(name + '.json');
  const hasModel = () => options.hasModel !== false;
  const workspace = createChatWorkspace({ folder, evidenceMessages: fixtureMessages(folder), loadLeads: () => [current],
    gradeOf: options.shareGrade ? item => chatGrading.view(item).grade : undefined,
    unifiedAnalysis: () => analysis, async generate(input) {
      advice.push(input);
      return { summary: '独立草稿', approach: '先核实', draft: options.draft || '请问想先核对哪一项？',
        evidence: [input.messages[1]?.id] };
    }, async generateCaseDraft(input) {
      caseCalls.push(input);
      return { title: '实施沟通案例', situation: '客户咨询实施', actionText: '先核实', lesson: '核对细节', tags: '实施' };
    } });
  const readMessages = workspace.readMessages;
  const fallback = [];
  const chatGrading = options.shareGrade && createChatGrading({ storage, readMessages, now: () => now, scanEvery: 0,
    load: () => [current], generate(input) { fallback.push(input); return { result: { identity: 'single_owner', scale: 'single', grade: 'B', evidence: [{ ref: 'M2', quote: input.messages.find(row => row.ref === 'M2').text }] } }; } });
  const dossiers = createCustomerDossiers({ file: file('customer-dossiers'), readMessages, hasModel,
    fieldVersion: 'fixture-fields', generate: options.historyModel });
  const analysis = createCustomerAnalysis({ folder, chatGrading, ...(options.historyModel && { dossiers }), readMessages, readContext: workspace.readAnalysisContext,
    refreshLead: () => current, commitFiles: local.commitCustomerAnalysis, dateFor: businessDate, hasModel,
    now: () => now, autoGrade: true, model: () => requestedModel, fieldVersion: 'fixture-fields',
    enablePurchases: options.enablePurchases === true,
    readProfile: options.readProfile, readRecordings: options.readRecordings,
    async generate(input) {
      submissions.push(input);
      now += 25;
      const result = responseFor(input);
      await options.adjust?.(result, input);
      return { result, model: 'fixture-actual', usage: { total_tokens: 100 } };
    }, ai, autoAdopt: () => options.autoAdopt !== false });
  const opts = { readMessages, dateFor: businessDate, unifiedAnalysis: () => analysis, ai };
  const grade = createGradeSuggestions({ ...opts, file: file('sales-grade-suggestions') });
  const communication = createCommunicationReviews({ ...opts, file: file('communication-reviews') });
  const appointment = createAppointmentReviews({ ...opts, file: file('appointment-reviews') });
  const diagnosis = createDiagnosisReviews({ ...opts, file: file('diagnosis-reviews') });
  const daily = createSalesDaily({ loadLeads: () => [current], peopleFor: () => [owner], readMessages, ai,
    ...(ai && { transaction: storage.transaction, updateLead: (_id, mutate) => storage.transaction(() => current = mutate(current)) }),
    gradeSuggestions: grade, communicationReviews: communication, appointmentReviews: appointment, diagnosisReviews: diagnosis });
  const tick = createCustomerAnalysisQueue({ dossierQueue: local, loadLead: () => current, analysis, hasModel,
    retainEvidence: dossiers.retainEvidence });
  const ingest = async (rows = messages) => {
    seedHistoricalChats(folder, current, rows, local);
  };
  return { chatGrading, fallback, local, ai, analysis, grade, dossiers, communication, appointment, diagnosis, workspace, read, submissions, advice, caseCalls, ingest, tick,
    chat: (action, actor = owner.id, fields) => workspace(request({ action, leadId: lead.id, ...fields }), actor),
    daily: (action, fields = {}) => daily(request({ action, date, id: lead.id, ...fields }), owner.id),
    reviewProjection: () => makePersonnelPreview([current], [owner], { date, today: date, dateFor: businessDate,
      readMessages, reviewRecords: communication.load(), appointmentRecords: appointment.load(), diagnosisRecords: diagnosis.load() }),
    advance(ms) { now += ms; }, update(fields) { current = { ...current, ...fields }; }, setModel(value) { requestedModel = value; },
    lead: () => current, folder };
}

test('portrait deal outcome requires a real inbound chat and stores the same stable evidence ID', async t => {
  let phrase = '销售称已付款';
  const env = fixture(t, { adjust(result, input) {
    const evidence = input.messages.find(row => row.text === phrase);
    assert.ok(evidence, 'fixture must include evidence in model input');
    result.portrait.card = { headline: '客户购买进度待核对', outcome: { state: 'won', quote: phrase, ref: evidence.ref, amount: 199 } };
  } });
  env.update({ events: [{ id: 'manual-note', type: 'follow', actor: '销售甲', at: time('09:04'), text: '人工记录已付款' }] });
  await env.ingest([...messages, chat('sales-said', '销售称已付款', '09:05', 'outgoing'), chat('customer-paid', '我已付款', '09:06')]);
  for (const candidate of ['销售称已付款', '人工记录已付款', '我已付款']) {
    phrase = candidate;
    const result = await env.analysis.analyze(env.lead(), undefined, { force: true });
    const outcome = result.portrait.card.outcome;
    if (candidate === '我已付款') {
      assert.deepEqual({ state: outcome.state, quote: outcome.quote, evidenceId: outcome.evidenceId },
        { state: 'won', quote: candidate, evidenceId: idFor('customer-paid') });
    } else assert.deepEqual(outcome, { state: 'open' });
  }
});

test('R4 shadows all four judgments and records inferred or explicit verdicts against the shown recommendation', async t => {
  const env = fixture(t, { r4: true });
  await env.ingest();
  env.advance(121000);
  await env.tick();
  const result = env.reviewProjection();
  const items = [['communication', result.reviews[0]], ['appointment', result.appointments[0]], ['diagnosis', result.diagnoses[0]]];
  for (const [kind, item] of items) {
    assert.equal(item.source, 'ai-shadow', kind);
    assert.equal(item.suggestion.confidence, 'high');
    assert.equal(item.confirmation, null);
    assert.deepEqual(item.factHistory, []);
  }
  assert.equal(env.grade.automatic(env.lead()), null);
  assert.ok(['high', 'medium', 'low'].includes(env.grade.inspect(env.lead()).suggestion.confidence));
  assert.ok(env.read('customer-dossiers')[lead.id].extraction.facts.length);
  assert.equal(env.dossiers.view(env.lead()).fields.company.value, '海蓝学校');
  assert.equal((await env.daily('communication-confirm', { decision: 'effective', version: result.reviews[0].version,
    aiVerdict: 'bad' })).status, 400);
  env.ai.update({ action: 'set-auto-enable', enabled: true, threshold: 0.9 });
  for (const [kind, item] of items) {
    const body = { decision: 'effective', version: item.version, ...(kind === 'appointment' && { aiVerdict: 'override' }) };
    const response = await env.daily(kind + '-confirm', body);
    assert.equal(response.status, 200, await response.clone().text());
  }
  const grade = env.grade.inspect(env.lead()).suggestion;
  assert.equal((await env.daily('plan', { grade: grade.grade, adoptedAt: grade.at, cReason: grade.reason })).status, 200);
  const after = env.reviewProjection();
  assert.equal(after.reviews[0].source, 'manual');
  assert.equal(after.reviews[0].confirmation.decision, 'effective');
  assert.equal(after.reviews[0].confirmation.aiVerdict, 'adopt');
  assert.equal(after.appointments[0].confirmation.aiVerdict, 'override');
  assert.deepEqual(env.ai.view().stats, {
    communication: { judged: 1, reviewed: 1, agreed: 1, rate: 1 },
    appointment: { judged: 1, reviewed: 1, agreed: 0, rate: 0 },
    diagnosis: { judged: 1, reviewed: 1, agreed: 1, rate: 1 },
    grade: { judged: 1, reviewed: 1, agreed: 1, rate: 1 },
  });
  assert.equal(env.ai.view().mode, 'shadow');
  assert.equal(env.ai.update({ action: 'set-auto-enable', enabled: true, threshold: 0 }).mode, 'auto');
  assert.equal(env.ai.canWrite(date), false);
});

test('切换四款到七款后，分析沿用商机编号和原话，送入现行产品编号，自动缓存失效', async t => {
  let profile = defaultBusinessProfile();
  profile.products = profile.products.slice(0, 4);
  profile.products[2].aliases.push('天工少年');
  const env = fixture(t, { enablePurchases: true, readProfile: () => profile, adjust(result, input) {
    const name = input.customerContext.productCatalog.length === 4 ? '入企定制' : '联合校';
    const message = input.messages.find(m => m.text.includes(name));
    const proof = { ref: message.ref, quote: message.text };
    result.purchaseItems = [{ name, ...proof, signals: [{ ...proof, kind: 'fit' }] }];
    result.quality = [];
  } });
  await env.ingest([...messages, chat('old', '我需要入企定制', '09:04'), chat('current', '我需要联合校', '09:05')]);
  await env.analysis.analyze(env.lead());
  const original = env.read('sales-grade-suggestions');
  const old = env.analysis.rating(env.lead()).active;
  assert.equal(old.productId, 'enterprise-custom');
  assert.equal(env.submissions[0].customerContext.productCatalog.length, 4);
  profile = defaultBusinessProfile();
  const projected = env.analysis.rating(env.lead()).active;
  assert.deepEqual([projected.productId, projected.review], ['ruqi-lianhexiao', true]);
  assert.deepEqual(env.read('sales-grade-suggestions'), original);
  await env.analysis.analyze(env.lead());
  const { purchases, productCatalog } = env.submissions[1].customerContext;
  assert.equal(productCatalog.length, 7);
  assert.deepEqual([purchases[0].id, purchases[0].name, purchases[0].productId], [old.id, '入企定制', 'ruqi-lianhexiao']);
  const items = env.read('sales-grade-suggestions')[lead.id].purchases.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].id, old.id);
  assert.deepEqual(items[0].proofs.map(p => p.quote), ['我需要入企定制', '我需要联合校']);
});

test('M5 caches purchase analysis across midnight and commits good partitions independently', async t => {
  const profile = defaultBusinessProfile();
  let partial = false;
  const env = fixture(t, { enablePurchases: true, readProfile: () => profile, adjust(result) {
    result.purchaseItems = [];
    result.quality = [];
    if (partial) {
      delete result.days[0].diagnosis.confidence;
      result.days[0].communication.reason = '补充沟通证据后复核';
      result.purchaseItems = 'invalid';
      result.portrait.summary = '新增明确需求';
    }
  } });
  await env.ingest();
  const first = await env.analysis.analyze(env.lead());
  const signature = env.analysis.signature(env.lead());
  env.advance(86400000);
  assert.equal(env.analysis.signature(env.lead()), signature);
  assert.equal((await env.analysis.analyze(env.lead())).id, first.id);
  assert.equal(env.submissions.length, 1);
  const key = date + '|' + lead.id;
  const grade = env.read('sales-grade-suggestions');
  const diagnosis = env.read('diagnosis-reviews');
  partial = true;
  await env.ingest([chat('additional', '现在还要补一条材料', '09:30')]);
  const next = await env.analysis.analyze(env.lead());
  assert.equal(next.portrait.summary, '新增明确需求');
  assert.equal(env.read('communication-reviews')[key].suggestion.reason, '补充沟通证据后复核');
  assert.deepEqual(env.read('diagnosis-reviews'), diagnosis);
  assert.deepEqual(env.read('sales-grade-suggestions'), grade);
  assert.equal(next.analysisDays.includes(date), false);
  assert.equal(env.submissions.length, 2);
});

test('M5 historical organizer prepares the model input before the single queue analysis', async () => {
  let state = 0;
  const calls = [];
  const tick = createCustomerAnalysisQueue({
    dossierQueue: { dossierJobs: () => [{ lead: 'c1' }], finishDossier: (_job, error) => assert.equal(error, undefined) },
    loadLead: id => ({ id }), hasModel: () => true,
    organize: async () => { calls.push('organize'); state++; return { state: 'complete' }; },
    analysis: { analyze: async () => { calls.push('analyze'); assert.equal(state, 1); } },
    retainEvidence: () => {}, uploadCustomer: async () => calls.push('publish'),
  });
  await tick();
  assert.deepEqual(calls, ['organize', 'analyze', 'publish']);
});

test('M5 internal adoption switch leaves valid suggestions visible and only enables new system decisions when opened', async t => {
  const profile = defaultBusinessProfile();
  profile.automation.autoAdoptInternal = false;
  const env = fixture(t, { readProfile: () => profile });
  await env.ingest();
  await env.analysis.analyze(env.lead());
  assert.equal(env.reviewProjection().reviews[0].source, 'ai-shadow');
  profile.automation.autoAdoptInternal = true;
  await env.analysis.analyze(env.lead(), date, { force: true });
  assert.equal(env.reviewProjection().reviews[0].confirmation.by, 'system');
  assert.equal(profile.automation.autoQualityAlert, false);
  assert.equal(profile.automation.autoUploadDaily, false);
});

test('R4 auto mode writes only later business days even when the model judges historical evidence again', async t => {
  const env = fixture(t, { r4: true });
  await env.ingest();
  env.ai.update({ action: 'set-mode', mode: 'auto' });
  await env.analysis.analyze(env.lead());
  const read = () => env.read('communication-reviews');
  assert.equal(read()[date + '|' + lead.id].businessEvents, undefined);
  env.advance(86400000);
  const next = '2026-11-24';
  await env.ingest([{ id: idFor('later-day'), text: '我想详细沟通下一次实施方案。', at: next + 'T09:00:00+08:00', direction: 'incoming' }]);
  await env.analysis.analyze(env.lead());
  assert.equal(read()[date + '|' + lead.id].businessEvents, undefined);
  assert.equal(read()[next + '|' + lead.id].businessEvents[0].source, '系统判定');
  assert.ok(env.grade.automatic(env.lead()));
});

test('the combined prompt preserves the four business judgment sections and includes the current dossier rules', () => {
  const originals = [gradeInstructions, communicationInstructions, appointmentInstructions, diagnosisInstructions, dossierInstructions];
  assert.deepEqual(originals.map(idFor), [
    '9ca4ebc82e61208a18843750856126fe44286c6925b9a48e1d5fd4fb7232af46',
    '248851172b63de09fd9c54c1617ca4f1c5f787d9343e68f76b9180f134b9f3f2',
    'b6fa705b0b1861459ea42b4be50ae3990993d91bc5be23d0ac7dd0f62953ba4d',
    '1bb780cf2ddbd25f7c115e115ba5afab928be7c38e1b3cc7d3ec1da96d2a2eff',
    'f97a43ba6193d447453167b72b5b998616e97c28c889dd5de20d90ac8b8e9baf',
  ]);
  for (const original of originals) assert.ok(analysisInstructions.includes(original));
});

test('a valid insufficient communication result saves the portrait without counting effective communication', async t => {
  const env = fixture(t, { r4: true, adjust(result) {
    result.days[0].communication = { status: 'insufficient', reason: '当日没有客户业务回应', evidence: [], confidence: 'low' };
  } });
  await env.ingest([messages[0]]);
  const response = await env.chat('portrait');
  assert.equal(response.status, 200, await response.clone().text());
  const chat = await response.json();
  assert.equal(chat.active.portraitHistory[0].kind, 'portrait');
  const day = env.reviewProjection();
  assert.equal(day.reviews[0].suggestion.status, 'insufficient');
  assert.equal(day.reviews[0].confirmation, null);
});

test('debounces three ingested batches and publishes every customer projection from one model call', async t => {
  const env = fixture(t);
  await env.ingest(messages.slice(0, 1));
  env.advance(60000);
  await env.ingest(messages.slice(1, 2));
  env.advance(59000);
  await env.ingest(messages.slice(2));
  env.advance(119999);
  await env.tick();
  assert.equal(env.submissions.length, 0);
  env.advance(1);
  await env.tick();
  assert.equal(env.submissions.length, 1);
  const input = env.submissions[0];
  for (const original of [gradeInstructions, communicationInstructions, appointmentInstructions, diagnosisInstructions, dossierInstructions]) {
    assert.ok(input.instructions.includes(original));
  }
  const view = env.reviewProjection();
  assert.deepEqual([view.reviews[0].suggestion.status, view.appointments[0].suggestion.status,
    view.diagnoses[0].suggestion.status], ['effective', 'ready', 'completed']);
  assert.equal(env.analysis.latest(lead).portrait.summary, '客户正在谈销售工作台实施');
  assert.equal(env.grade.inspect(lead).suggestion.grade, 'A');
  assert.equal(env.grade.automatic(lead).grade, 'A');
  assert.equal(env.dossiers.view(lead).fields.company.value, '海蓝学校');
  const refs = new Set(input.messages.map(item => item.ref));
  for (const row of [...view.reviews[0].suggestion.evidence, ...env.grade.inspect(lead).suggestion.evidence]) assert.ok(refs.has(row.ref));
  await env.ingest(messages);
  env.advance(120000);
  await env.tick();
  await env.analysis.analyze(lead);
  assert.equal(env.submissions.length, 1);
  assert.deepEqual(env.analysis.status(), { calls: 1, failures: 0, averageMs: 25 });
});

test('portrait and every report suggest share single-flight and reuse the result until the signature changes', async t => {
  const waiting = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const env = fixture(t, { async adjust() { entered.resolve(); await waiting.promise; } });
  await env.ingest();
  const requests = () => [env.chat('portrait'), ...['grade', 'communication', 'appointment', 'diagnosis'].map(kind => env.daily(kind + '-suggest'))];
  const first = Promise.all(requests());
  await entered.promise;
  assert.equal(env.submissions.length, 1);
  waiting.resolve();
  for (const response of await first) assert.equal(response.status, 200, await response.text());
  for (const response of await Promise.all(requests())) assert.equal(response.status, 200);
  assert.equal(env.submissions.length, 1);
  env.update({ events: [{ id: 'note', type: 'follow', actor: owner.name, text: '客户补充了经营问题', at: time('09:04') }] });
  for (const response of await Promise.all(requests())) assert.equal(response.status, 200);
  assert.equal(env.submissions.length, 2);
  assert.ok(env.submissions.at(-1).messages.some(row => row.from === '人工记录'));
  env.setModel('fixture-model-v2');
  await env.analysis.analyze(env.lead());
  assert.equal(env.submissions.length, 3);
  assert.equal(env.submissions.at(-1).model, 'fixture-model-v2');
});

test('validates shared evidence, softens model grades, honors contact limits and never writes a locked automatic grade', async t => {
  const env = fixture(t, { adjust(result, input) {
    const ref = phrase => input.messages.find(row => row.text.includes(phrase)).ref;
    result.gradeSignals.need = [ref('初步了解'), ref('诊断已完成'), 'M999'];
    result.gradeSignals.advance = [ref('先了解')];
    result.gradeSignals.resources = [ref('还没定')];
    result.gradeSignals.decision = [ref('我来定')];
    result.days[0].communication.evidence.push(ref('诊断已完成'), 'M999');
    result.dossier.budget = [{ ref: ref('诊断已完成'), quote: '报价', value: '报价' }];
    result.portrait.talkingPoints = ['现在给您打电话', '售价是 300 元'];
    result.nextAction = '给客户打电话';
  } });
  await env.ingest([...messages, chat('vague', '只是初步了解，先了解，预算还没定，方案合适我来定。', '09:05')]);
  env.update({ contactRestriction: '只用文字联系' });
  await env.analysis.analyze(env.lead());
  const first = env.grade.inspect(env.lead()).suggestion;
  assert.equal(first.grade, 'B');
  assert.match(first.reason, /具体需求待核实/);
  assert.ok(first.evidence.every(row => row.from === '客户' && row.ref !== 'M999' && !/投入条件|近期推进/.test(row.label)));
  const communication = env.communication.load()[date + '|' + lead.id].suggestion;
  assert.equal(communication.evidence.length, 1);
  assert.equal(communication.evidence[0].from, '客户');
  assert.equal(env.dossiers.view(lead).fields.budget.value, '');
  assert.deepEqual(env.analysis.latest(lead).portrait.talkingPoints, []);
  assert.match(env.analysis.latest(lead).nextAction, /文字/);
  assert.equal(env.analysis.latest(lead).portrait.intent, '中');
  const automatic = env.read('sales-grade-suggestions')[lead.id].automatic;
  env.update({ grade: 'S' });
  await env.analysis.analyze(env.lead());
  assert.deepEqual(env.read('sales-grade-suggestions')[lead.id].automatic, automatic);
  assert.equal(env.grade.automatic(env.lead()), null);
  assert.equal(env.submissions.length, 2);
});

test('explicitly refreshing a portrait replaces the view while ordinary calls reuse the current result', async t => {
  const env = fixture(t);
  await env.ingest();
  const first = await env.analysis.analyze(env.lead());
  assert.equal((await env.analysis.analyze(env.lead())).id, first.id);
  assert.equal(env.submissions.length, 1);
  const response = await env.chat('portrait', owner.id, { refresh: true });
  assert.equal(response.status, 200);
  const { active } = await response.json();
  assert.equal(env.submissions.length, 2);
  assert.notEqual(active.portraitHistory[0].id, first.id);
  assert.equal(active.portraitHistory[1].id, first.id);
  assert.equal((await env.analysis.analyze(env.lead())).id, active.portraitHistory[0].id);
});

test('reply generation targets the latest customer message and stores that target', async t => {
  const env = fixture(t);
  await env.ingest();
  const response = await env.chat('reply');
  assert.equal(response.status, 200);
  const { active } = await response.json();
  assert.equal(env.advice[0].target.id, messages[2].id);
  assert.equal(active.replyHistory[0].targetMessageId, messages[2].id);
  const outgoing = await env.chat('reply', owner.id, { messageId: messages[3].id });
  assert.equal(outgoing.status, 422);
  assert.equal(env.advice.length, 1);
});

test('G25 勿扰复盘接受空话术，不要求模型重试示范回复', async () => {
  const prompts = [];
  const result = await generateChatWorkspaceAnalysis({ kind: 'review', restricted: true, messages, followups: [], cases: [] },
    { apiKey: 'fixture', model: 'fixture', fetchImpl: async (_url, init) => {
      prompts.push(JSON.parse(init.body).messages[0].content);
      return Response.json({ choices: [{ finish_reason: 'stop', message: {
        content: JSON.stringify({ summary: '只核对事实', approach: '', draft: '' }),
      } }] });
    } });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /勿扰/);
  assert.equal(result.draft, '');
});

test('reply-only model generation retries a truncated draft once without reasoning', async () => {
  const requests = [];
  const result = await generateChatWorkspaceAnalysis({ kind: 'reply', messages: [messages[2]],
    followups: [], cases: [], knowledge: [] }, { apiKey: 'fixture', model: 'fixture', async fetchImpl(_url, options) {
    requests.push(JSON.parse(options.body));
    const choice = requests.length === 1 ? { finish_reason: 'length', message: { content: '{' } } :
      { finish_reason: 'stop', message: { content: JSON.stringify({ draft: '您方便先说一下最想核对的功能吗？', evidence: ['M1'] }) } };
    return Response.json({ choices: [choice] });
  } });
  assert.equal(requests.length, 2);
  assert.ok(requests.every(request => request.thinking.type === 'disabled'));
  assert.deepEqual(result.evidence, [messages[2].id]);
  assert.match(result.draft, /最想核对/);
});

test('lead, portrait and case generation disable thinking and reserve room for structured output', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const requests = [];
  const portrait = { summary: '摘要', approach: '跟进方式', portrait: { summary: '画像' } };
  const draft = { title: '脱敏案例', situation: '背景', actionText: '做法', lesson: '经验', tags: '跟进' };
  const results = [[{ summary: '片段' }, 'length'], [{ summary: '完成画像' }, 'stop'], [portrait, 'stop'], [draft, 'stop']];
  const opts = { apiKey: 'fixture', fetchImpl(_url, init) {
    assert.equal(init.signal.aborted, false);
    requests.push(JSON.parse(init.body));
    const [result, finish_reason] = results.shift();
    return Response.json({ choices: [{ finish_reason, message: { content: JSON.stringify(result) } }] });
  } };
  const lead = { name: '客户甲', profile: { chats: [{ at: '2026-11-24T01:00:00Z', text: '请介绍产品' }] } };
  assert.equal((await analyzeLead(lead, opts)).ai.summary, '完成画像');
  assert.deepEqual((await generateChatWorkspaceAnalysis({ kind: 'portrait', messages: [messages[2]],
    followups: [], cases: [], knowledge: [] }, opts)).portrait, portrait.portrait);
  assert.deepEqual(await generateCaseDraft({ review: {}, portrait }, opts), draft);
  assert.deepEqual(requests.map(body => body.max_tokens), [1600, 1600, 2400, 2400]);
  assert.ok(requests.every(body => body.thinking?.type === 'disabled'));
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[60000], [60000]]);
});

test('purchase portraits accept omitted legacy grading and empty appointment details without approving events', async t => {
  let incompleteClaim = false;
  const env = fixture(t, { enablePurchases: true, adjust(result, input) {
    assert.doesNotMatch(input.instructions, /gradeSignals/);
    result.purchaseItems = [];
    if (incompleteClaim) result.gradeSignals = [];
    else delete result.gradeSignals;
    for (const day of result.days) {
      if (!incompleteClaim) day.appointment.status = 'none';
      day.appointment.acceptedAt = null;
      if (!incompleteClaim) {
        delete day.appointment.acceptedRef;
        day.appointment.timeRefs = null;
      }
      delete day.diagnosis.completedRef;
      day.diagnosis.findingRef = null;
    }
  } });
  await env.ingest();
  assert.ok((await env.analysis.analyze(env.lead())).portrait.summary);
  const key = date + '|' + lead.id;
  assert.equal(env.read('appointment-reviews')[key].suggestion.status, 'none');
  assert.equal(env.read('diagnosis-reviews')[key].suggestion.status, 'unclear');
  incompleteClaim = true;
  await env.ingest([chat('extra-context', '再看看参会人员', '09:10')]);
  assert.ok((await env.analysis.analyze(env.lead())).portrait.summary);
  assert.equal(env.read('appointment-reviews')[key].suggestion.status, 'pending');
  assert.equal(env.read('appointment-reviews')[key].suggestion.scheduledAt, undefined);
  assert.equal(env.read('diagnosis-reviews')[key].suggestion.completedOn, undefined);
  assert.equal(env.analysis.status().failures, 0);
});

test('a malformed segment rejects all writes and records failed calls and token usage', async t => {
  let corrupt;
  const env = fixture(t, { adjust(result) {
    if (corrupt === 'day') delete result.days[0].diagnosis.confidence;
    if (corrupt === 'dossier') delete result.dossier.agreement;
  } });
  await env.ingest();
  await env.analysis.analyze(lead);
  const stores = ['sales-grade-suggestions', 'communication-reviews', 'appointment-reviews', 'diagnosis-reviews',
    'customer-dossiers', 'chat-workspace'];
  const before = stores.map(env.read);
  await env.ingest([chat('extra', '请补充资料', '09:10')]);
  for (corrupt of ['day', 'dossier']) {
    const response = await env.daily('grade-suggest');
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: corrupt === 'day' ?
      '模型已返回，但预约、诊断或沟通核对结果格式不完整，请重试。' : '模型已返回，但画像资料或日期结构不完整，请重试。' });
    assert.deepEqual(stores.map(env.read), before);
  }
  assert.equal(env.submissions.length, 3);
  assert.deepEqual(env.analysis.status(), { calls: 3, failures: 2, averageMs: 25 });
  const db = new DatabaseSync(join(env.folder, 'customer-analysis-calls.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT * FROM customer_analysis_calls ORDER BY started_at').all();
    assert.deepEqual(rows.map(row => [row.lead, row.model, row.outcome, JSON.parse(row.usage).total_tokens]),
      ['success', 'failed', 'failed'].map(outcome => [lead.id, 'fixture-actual', outcome, 100]));
    assert.notEqual(rows[0].signature, rows[1].signature);
    assert.equal(rows[1].signature, rows[2].signature);
  } finally { db.close(); }
  env.advance(86400000);
  assert.deepEqual(env.analysis.status(), { calls: 0, failures: 0, averageMs: 0 });
});

test('new evidence during a call invalidates the old response and waits before analyzing the changed input', async t => {
  const waiting = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const env = fixture(t, { async adjust(_result, input) {
    if (input.messages.length === messages.length) {
      entered.resolve();
      await waiting.promise;
    }
  } });
  await env.ingest();
  const first = env.analysis.analyze(lead);
  const rejected = assert.rejects(first, { status: 409 });
  await entered.promise;
  await env.ingest([chat('later', '刚收到资料', '09:08')]);
  const second = env.analysis.analyze(lead);
  assert.equal(env.submissions.length, 1);
  waiting.resolve();
  await rejected;
  assert.ok(await second);
  assert.equal(env.submissions.length, 2);
  assert.equal(env.analysis.latest(lead).signature, env.analysis.signature(lead));
  assert.equal(env.analysis.status().failures, 1);
});

test('a prior-day proposal can support the appointment but cannot prove communication on another day', async t => {
  const env = fixture(t, { adjust(result, input) {
    const proposal = input.messages.find(row => row.text.includes('24日'));
    const current = result.days.find(day => day.date === date);
    current.appointment.timeRefs = [proposal.ref];
    current.communication.evidence.push(proposal.ref);
  } });
  await env.ingest([{ ...messages[0], at: '2026-11-22T09:00:00+08:00', text: '约24日下午3点电话可以吗？' }, ...messages.slice(1)]);
  await env.analysis.analyze(lead);
  assert.equal(env.submissions.length, 1);
  const input = env.submissions[0];
  const proposal = input.messages.find(row => row.text.includes('24日'));
  assert.ok(input.days.find(day => day.date === date).appointmentContextRefs.includes(proposal.ref));
  const { reviews, appointments } = env.reviewProjection();
  assert.ok(reviews[0].suggestion.evidence.every(item => businessDate(item.at) === date));
  assert.equal(appointments[0].confirmation.scheduledAt, '2026-11-24T15:00');
  assert.ok(appointments[0].confirmation.evidence.some(item => item.ref === proposal.ref));
});

test('reply review and on-demand case drafting consume the latest portrait without another unified call', async t => {
  const env = fixture(t);
  await env.ingest();
  await env.analysis.analyze(lead);
  for (const [kind, actor] of [['reply', owner.id], ['review', 'manager']]) {
    const response = await env.chat(kind, actor);
    assert.equal(response.status, 200);
    const latest = env.analysis.latest(lead);
    assert.deepEqual(env.advice.at(-1).portrait, latest.portrait);
    assert.equal(env.advice.at(-1).nextAction, latest.nextAction);
    if (kind === 'review') {
      const { active } = await response.json();
      const draft = await env.chat('case-draft', 'manager', { reviewId: active.reviewHistory[0].id, preview: true });
      assert.equal(draft.status, 200);
      assert.equal((await draft.json()).draft.title, '实施沟通案例');
      assert.deepEqual(env.caseCalls[0].portrait, latest.portrait);
      assert.equal(env.caseCalls[0].nextAction, latest.nextAction);
    }
  }
  assert.equal(env.advice.length, 2);
  assert.equal(env.caseCalls.length, 1);
  assert.equal(env.submissions.length, 1);
});

test('the queue retains regex dossier facts with no model and never starts a call', async t => {
  const env = fixture(t, { hasModel: false });
  await env.ingest();
  env.advance(120000);
  await env.tick();
  assert.equal(env.dossiers.view(lead).fields.company.value, '海蓝学校');
  assert.equal((await env.chat('portrait')).status, 503);
  assert.equal(env.submissions.length, 0);
  assert.equal(env.local.dossierJob(lead.id).issue, 'waiting-model');
  assert.ok(Number.isFinite(env.local.dossierJob(lead.id).due));
});

test('unchanged chat history advances beyond two extraction batches across cached portrait requests', async t => {
  let calls = 0;
  const env = fixture(t, { historyModel: async () => { calls++; return { result: { facts: [] } }; } });
  const older = Array.from({ length: 260 }, (_, i) => ({ id: idFor('old-' + i), direction: 'incoming',
    at: new Date(Date.parse(time('08:00')) + i * 1000).toISOString(), text: '客户咨询销售流程 ' + i }));
  for (let i = 0; i < older.length; i += 40) await env.ingest(older.slice(i, i + 40));
  await env.ingest();
  let previous = 0;
  for (let i = 0; i < 10; i++) {
    const before = calls;
    await env.analysis.analyze(lead, undefined, { historyBatches: 2 });
    const history = env.dossiers.coverage(lead);
    assert.ok(calls - before <= 2);
    assert.ok(history.done > previous);
    if (history.state === 'complete') { assert.ok(i >= 2); break; }
    previous = history.done;
  }
  assert.equal(env.dossiers.coverage(lead).state, 'complete');
  const before = calls;
  await env.analysis.analyze(lead);
  assert.equal(calls, before);
});

test('the injected model transport performs one request and returns usage even on a parse error', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  let requests = 0;
  const input = { instructions: '测试', messages: [], days: [], model: 'fixture' };
  const fetchImpl = (_url, init) => {
    requests++;
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'fixture');
    assert.equal(body.max_tokens, requests === 1 ? 12000 : 6000);
    assert.deepEqual(body.thinking, { type: 'disabled' });
    return Response.json({ model: 'fixture-actual', usage: { total_tokens: 99 },
      choices: [{ message: { content: requests === 1 ? '{"valid":true}' : 'bad json' } }] });
  };
  const opts = { apiKey: 'fixture', fetchImpl };
  assert.deepEqual(await generateCustomerAnalysis(input, opts),
    { result: { valid: true }, model: 'fixture-actual', usage: { total_tokens: 99 } });
  await assert.rejects(generateCustomerAnalysis({ ...input, evidenceOnly: true }, opts), { usage: { total_tokens: 99 } });
  assert.equal(requests, 2);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[90000], [90000]]);
});

test('high verified decisions create system facts while changed proof revises system records and flags human records', async t => {
  const env = fixture(t);
  await env.ingest();
  await env.analysis.analyze(lead);
  const preview = () => env.reviewProjection();
  const first = await preview();
  for (const item of [first.reviews[0], first.appointments[0], first.diagnoses[0]]) {
    assert.equal(item.sourceLabel, '系统判定');
    assert.equal(item.confirmation.source, '系统判定');
    assert.equal(item.confirmation.by, 'system');
    assert.equal(item.confirmation.businessOwner, owner.id);
    assert.ok(item.confirmation.evidence.length);
  }
  assert.deepEqual([first.rows[0].communicationConfirmed, first.rows[0].appointmentConfirmed, first.rows[0].diagnosisConfirmed], [1, 1, 1]);
  const approved = await env.daily('communication-confirm', { decision: 'effective', version: first.reviews[0].version });
  assert.equal(approved.status, 200);
  await env.ingest([{ ...messages[1], text: messages[1].text + ' 预算三万。' },
    { ...messages[3], text: '诊断已完成，发现报价流程的问题是审批耗时和人员不足。' }]);
  const stale = await preview();
  assert.ok(stale.reviews[0].needsReview);
  await env.analysis.analyze(lead);
  const revised = await preview();
  assert.equal(revised.diagnoses[0].confirmation.revision, 2);
  assert.equal(revised.diagnoses[0].confirmation.eventId, first.diagnoses[0].confirmation.eventId);
  assert.match(revised.diagnoses[0].confirmation.evidence[0].text, /人员不足/);
  assert.equal(revised.reviews[0].confirmation.by, owner.id);
  assert.equal(revised.reviews[0].sourceLabel, '人工确认');
  assert.ok(revised.reviews[0].needsReview);
  assert.equal(revised.reviews[0].confirmation.revision, 2);
  assert.equal(revised.reviews[0].factHistory[0].by, 'system');
  assert.equal(env.submissions.length, 2);
});

test('an owner can overturn and revoke system decisions and analysis cannot restore the revoked fact', async t => {
  const env = fixture(t);
  await env.ingest();
  await env.analysis.analyze(lead);
  const preview = () => env.reviewProjection();
  const first = (await preview()).appointments[0].confirmation;
  const edit = await env.daily('appointment-confirm', { manual: true, decision: 'none', occurredAt: time('09:02'),
    reason: '原预约未最终达成', eventId: first.eventId });
  assert.equal(edit.status, 200, await edit.text());
  assert.equal((await preview()).rows[0].appointmentConfirmed, 0);
  const remove = await env.daily('appointment-confirm', { operation: 'revoke', eventId: first.eventId, reason: '移除该记录' });
  assert.equal(remove.status, 200);
  await env.ingest([chat('new', '补充材料', '09:20')]);
  await env.analysis.analyze(lead);
  const item = (await preview()).appointments[0];
  assert.equal(item.confirmation, null);
  assert.equal(item.needsConfirmation, false);
  assert.deepEqual(item.factHistory.map(row => [row.revision, row.by, row.confirmed]),
    [[1, 'system', true], [2, owner.id, true], [3, owner.id, false]]);
  assert.equal(env.submissions.length, 2);
});

test('事实核对投影保留 AI 正项，未达成的预约不计，人工修改覆盖 AI', async t => {
  const off = fixture(t, { autoAdopt: false });
  await off.ingest();
  await off.analysis.analyze(lead);
  const pending = off.reviewProjection();
  assert.ok([pending.reviews[0], pending.appointments[0], pending.diagnoses[0]]
    .every(item => item.aiRecognized && item.sourceLabel === 'AI 识别' && !item.needsConfirmation && !item.confirmation));
  const counts = totals => [totals.communicationConfirmed, totals.appointmentConfirmed, totals.diagnosisConfirmed, totals.aiRecognized];
  assert.deepEqual(counts(pending.totals), [1, 1, 1, 3]);
  assert.deepEqual(counts(pending.rows[0]), counts(pending.totals));
  assert.equal((await off.daily('diagnosis-confirm', { decision: 'none', version: pending.diagnoses[0].version })).status, 200);
  const corrected = off.reviewProjection();
  assert.equal(corrected.diagnoses[0].sourceLabel, '人工确认');
  assert.deepEqual(counts(corrected.totals), [1, 1, 0, 2]);
  assert.equal(off.submissions.length, 1);

  const mixed = fixture(t, { adjust(result) {
    const day = result.days[0];
    day.communication.status = 'none';
    day.appointment.acceptedAt = '2020-01-01T09:00:00+08:00';
    day.diagnosis.confidence = 'medium';
  } });
  await mixed.ingest();
  await mixed.analysis.analyze(lead);
  const result = mixed.reviewProjection();
  assert.equal(result.reviews[0].confirmation.decision, 'none');
  assert.equal(result.rows[0].communicationConfirmed, 0);
  assert.equal(result.appointments[0].suggestion.status, 'pending');
  assert.ok(result.appointments[0].needsConfirmation);
  assert.equal(result.diagnoses[0].needsConfirmation, false);
  assert.equal(result.diagnoses[0].aiRecognized, true);
  assert.deepEqual(counts(result.totals), [0, 0, 1, 1]);
  assert.equal(mixed.submissions.length, 1);
});

test('a system result that loses its supporting evidence becomes pending with an audited revision', async t => {
  let uncertain = false;
  const env = fixture(t, { adjust(result) {
    if (uncertain) result.days[0].diagnosis.completedOn = '2026-11-22';
  } });
  await env.ingest();
  await env.analysis.analyze(lead);
  uncertain = true;
  await env.ingest([{ ...messages[3], text: '昨天诊断已完成，发现报价流程的问题是审批耗时。' }]);
  await env.analysis.analyze(lead);
  const { diagnoses, rows } = env.reviewProjection();
  assert.equal(rows[0].diagnosisConfirmed, 0);
  assert.equal(diagnoses[0].confirmation, null);
  assert.equal(diagnoses[0].suggestion.status, 'unclear');
  assert.equal(diagnoses[0].needsConfirmation, true);
  assert.deepEqual(diagnoses[0].factHistory.map(row => [row.by, row.revision, row.confirmed]),
    [['system', 1, true], ['system', 2, false]]);
  assert.equal(env.submissions.length, 2);
});

test('revoking the only manual source reopens the review window to clear its former system result', async t => {
  const env = fixture(t, { adjust(result, input) {
    const [day] = result.days;
    assert.equal(day.date, date);
    day.communication.evidence = input.messages.map(row => row.ref);
    day.communication.status = input.messages.length ? 'effective' : 'none';
  } });
  const event = { id: 'manual-proof', type: 'follow', actor: owner.name, text: '客户在电话中确认需要实施工作台', at: time('09:00') };
  env.update({ events: [event] });
  await env.analysis.analyze(env.lead());
  assert.equal(env.reviewProjection().rows[0].communicationConfirmed, 1);
  env.update({ events: [{ ...event, revokedAt: time('09:05') }] });
  await env.analysis.analyze(env.lead());
  const { reviews, rows } = env.reviewProjection();
  assert.equal(rows[0].communicationConfirmed, 0);
  assert.equal(reviews[0].factHistory.at(-1).confirmed, false);
  assert.equal(env.submissions.length, 2);
});

test('one combined model response feeds the portrait, reply context and standalone grade queue', async t => {
  const env = fixture(t, { shareGrade: true, adjust(result) {
    result.chatGrade = { identity: 'single_owner', scale: 'single', grade: 'S', reason: '客户确认实施', evidence: [{ ref: 'M3', quote: '先谈具体实施方案' }] };
  } });
  await env.ingest();
  env.chatGrading.scan();
  await env.analysis.analyze(env.lead());
  assert.equal(env.chatGrading.view(env.lead()).grade, 'S');
  assert.equal(env.workspace.readCustomerContext(env.lead()).grade, 'S');
  assert.equal(env.analysis.signature(env.lead()), env.analysis.latest(env.lead()).signature);
  await env.analysis.analyze(env.lead());
  await env.chatGrading.tick();
  assert.equal(env.chatGrading.view(env.lead()).grade, 'S');
  assert.equal(env.submissions.length, 1);
  assert.equal(env.fallback.length, 0);
});

test('combined grade with a seller ref is rejected and standalone fallback still completes', async t => {
  const env = fixture(t, { shareGrade: true, adjust(result) {
    result.chatGrade = { identity: 'single_owner', scale: 'single', grade: 'S', evidence: [{ ref: 'M1' }] };
  } });
  await env.ingest();
  await env.analysis.analyze(env.lead());
  assert.equal(env.chatGrading.view(env.lead()).grade, '待评估');
  await env.chatGrading.tick();
  assert.equal(env.chatGrading.view(env.lead()).grade, 'B');
  assert.equal(env.fallback.length, 1);
});

test('统一分析只用当日转写打开漏问判断，其他日期的录音不能补齐截图', async t => {
  for (const sameDay of [false, true]) {
    const env = fixture(t, { readProfile: defaultBusinessProfile,
      readRecordings: () => [{ state: 'ready', id: 'call', callId: 'call', businessOwner: owner.id,
        occurredAt: sameDay ? time('09:06') : '2026-11-22T09:06:00+08:00', transcriptVersion: 1,
        transcript: { segments: [{ speaker: '客户', text: '我想再了解一下' }, { speaker: '销售', text: '好的' }] } }] });
    await env.ingest();
    await env.analysis.analyze(env.lead());
    assert.equal(env.submissions[0].customerContext.qualityContext.complete, sameDay);
  }
});

test('指定昨日质检不能复用今日仅有截图的画像，昨日完整质检可以复用', async t => {
  const yesterday = '2026-11-22';
  const env = fixture(t, { readProfile: defaultBusinessProfile,
    readRecordings: () => [{ state: 'ready', id: 'yesterday', callId: 'old', businessOwner: owner.id,
      occurredAt: yesterday + 'T09:06:00+08:00', transcriptVersion: 1,
      transcript: { segments: [{ speaker: '客户', text: '我想再了解一下' }, { speaker: '销售', text: '哦' }] } }] });
  const storage = workbenchFor(env.folder);
  storage.transaction(() => storage.read(db => createEvidenceStore(db).appendMessages(messages.map(row => ({
    tenantKey: 'fixture', corpId: 'wwFixture', customerId: env.lead().id, source: 'screenshot_vlm',
    direction: row.direction, occurredAt: row.at, content: row.text,
  })))));
  const analyze = day => env.analysis.analyze(env.lead(), day);
  const first = await analyze();
  assert.deepEqual(first.analysisDays, [yesterday, date]);
  assert.equal(env.submissions[0].customerContext.qualityContext.complete, false);
  assert.equal((await analyze()).id, first.id);
  assert.equal(env.submissions.length, 1);
  const second = await analyze(yesterday);
  assert.equal(env.submissions.length, 2);
  assert.notEqual(second.id, first.id);
  assert.equal(env.submissions[1].customerContext.qualityContext.complete, true);
  assert.equal((await analyze(yesterday)).id, second.id);
  assert.equal(env.submissions.length, 2);
});

test('同日质检不完整时，显式指定该日仍需重新分析', async t => {
  const env = fixture(t, { readProfile: defaultBusinessProfile });
  await env.ingest();
  const first = await env.analysis.analyze(env.lead(), date);
  assert.deepEqual(first.analysisDays, [date]);
  await env.analysis.analyze(env.lead(), date);
  assert.deepEqual(env.submissions.map(row => row.customerContext.qualityContext.complete), [false, false]);
});

test('两天均有录音时，并发的不同日期请求各自完成质检', async t => {
  const yesterday = '2026-11-22';
  const env = fixture(t, { readProfile: defaultBusinessProfile,
    readRecordings: () => [yesterday, date].map(day => ({ state: 'ready', id: day, callId: day,
      businessOwner: owner.id, occurredAt: day + 'T09:06:00+08:00', transcriptVersion: 1,
      transcript: { segments: [{ speaker: '客户', text: '请发一份方案' }, { speaker: '销售', text: '好的' }] } })) });
  await env.ingest();
  const [today, prior] = await Promise.all([date, yesterday].map(day => env.analysis.analyze(env.lead(), day)));
  assert.notEqual(today.id, prior.id);
  assert.deepEqual(env.submissions.map(({ customerContext: { qualityContext } }) =>
    [businessDate(qualityContext.from), qualityContext.complete]), [[date, true], [yesterday, true]]);
});
