import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAnalysisServices } from '../sales-inbox/core/analysis.mjs';
import { allDossierFields, createCustomerDossiers } from '../sales-inbox/customer-dossier.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { customerLifecycle } from '../sales-inbox/customer-lifecycle.mjs';
import { createDossierQueue } from '../sales-inbox/modules/dossier-queue.mjs';
import { gradeSignalLabels } from '../sales-inbox/sales-grading.mjs';
import { createWorkbench, initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createCrmCommand } from '../sales-inbox/modules/crm-v2/command.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { mergeSuggestion, suggestionFromAnalysis } from '../sales-inbox/modules/crm-v2/suggestion.mjs';
import { createCrmV2WriteHook } from '../sales-inbox/modules/crm-v2/sync.mjs';

const at = '2026-12-07T02:00:00.000Z';
const now = () => Date.parse(at);
const today = '2026-12-07';
const id = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa';
const actor = { id: 'P-1', name: '销售甲' };
const lead = { id, name: '客户甲', owner: actor, stage: '已跟进', events: [] };
const crm = legacyToCrmV2({ lead, today }).crmV2;
const source = { quote: '以后再说', evidenceId: 'message-1', at: '2026-12-06T08:00:00Z' };
const metadata = { analysisId: 'analysis-1', signature: 'signature-1', at };
const suggest = (state, fields = {}, options = {}) => suggestionFromAnalysis({
  ...metadata, outcome: { ...source, state, ...fields }, ...options,
});

test('画像仅建议结束和休眠、原话、证据和分析版本', () => {
  const expected = { ...source, analysisId: metadata.analysisId, signature: metadata.signature, createdAt: at };
  assert.deepEqual(suggest('closed'), { ...expected, type: 'lost', reason: 'refused' });
  assert.deepEqual(suggest('later', { until: '2027-01-05' }), { ...expected, type: 'sleeping', wakeAt: '2027-01-05' });
  assert.equal(suggest('won', { product: '课程', amount: '399' }), null);
  assert.equal(suggest('open'), null);
  assert.equal(suggest('closed', {}, { lastIncomingAt: at }), null);
  for (const outcomeStatus of ['confirmed', 'dismissed', 'revoked']) assert.equal(suggest('won', {}, { outcomeStatus }), null);
});

test('建议合并按类型和签名幂等，替换和清除各记一次审计', () => {
  const first = suggest('closed');
  const initial = mergeSuggestion(crm, first, { at });
  assert.deepEqual(initial.audit, [{ at, source: 'ai', changes: { aiPendingSuggestion: [null, first] } }]);
  assert.equal(crm.aiPendingSuggestion, null);
  assert.equal(mergeSuggestion(initial, { ...first, analysisId: 'retry' }, { at }), undefined);
  const second = suggest('later');
  const replaced = mergeSuggestion(initial, second, { at });
  assert.deepEqual(replaced.audit[0].changes.aiPendingSuggestion, [first, second]);
  assert.equal(mergeSuggestion(replaced, null, metadata), undefined);
  const cleared = mergeSuggestion(replaced, null, { at, signature: 'new' });
  assert.deepEqual(cleared.audit[0].changes.aiPendingSuggestion, [second, null]);
  assert.equal(cleared.aiPendingSuggestion, null);
  assert.equal(mergeSuggestion(cleared, null, metadata), undefined);
  assert.equal(cleared.stage, crm.stage);
});

test('已忽略的同类型同签名不再提出，新签名或其他类型仍可提出', () => {
  const card = { ...crm, suggestionDismissed: { type: 'lost', signature: metadata.signature, at, actorId: actor.id } };
  assert.equal(mergeSuggestion(card, suggest('closed'), metadata), undefined);
  assert.equal(mergeSuggestion(card, suggest('closed', {}, { signature: 'new' }), metadata).aiPendingSuggestion.signature, 'new');
  assert.equal(mergeSuggestion(card, suggest('later'), metadata).aiPendingSuggestion.type, 'sleeping');
});

test('迁移建议可由带签名的画像接替，审计只保留最近 50 条', () => {
  const outcome = { ...source, state: 'closed' };
  const migrated = legacyToCrmV2({ lead, today, outcome }).crmV2;
  const card = { ...migrated, audit: Array.from({ length: 50 }, (_, index) => ({ source: 'legacy', index })) };
  const next = mergeSuggestion(card, suggest('closed'), metadata);
  assert.equal(next.aiPendingSuggestion.signature, metadata.signature);
  assert.deepEqual(next.audit.slice(1), card.audit.slice(0, 49));
  assert.equal(mergeSuggestion(card, null, metadata).aiPendingSuggestion, null);
});

test('未迁移和已结案不写；休眠客户只接收结束建议', () => {
  for (const card of [undefined, { terminalType: 'lost' }, { terminalType: 'won' }]) {
    assert.equal(mergeSuggestion(card, suggest('closed'), metadata), undefined);
  }
  const sleeping = { ...crm, stage: 'sleeping', terminalType: 'sleeping', wakeAt: '2027-01-02' };
  assert.equal(mergeSuggestion(sleeping, suggest('later'), metadata), undefined);
  assert.equal(mergeSuggestion(sleeping, suggest('closed'), metadata).stage, 'sleeping');
  assert.equal(mergeSuggestion(sleeping, { type: 'won', ...metadata }, metadata), undefined);
});

function fixture(t, suggestion, fields = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'crm-v2-suggestion-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now }));
  const card = { ...lead, crmV2: { ...crm, aiPendingSuggestion: suggestion }, ...fields };
  const { version } = storage.insertCustomer(card);
  const deals = createCustomerDeals({ storage, now, dateFor: dateInTimezone });
  const command = createCrmCommand({ storage, deals, now });
  const resolve = (options = {}) => command.resolveSuggestion({
    id, actor, expectedVersion: version, decision: 'accept', signature: metadata.signature, ...options,
  });
  return { storage, deals, folder, resolve, version, row: () => storage.getCustomer(id) };
}

test('采纳结束建议同事务清计划、结束旧队列并记录时间线和审计', t => {
  const pending = suggest('closed');
  const { resolve, version, row } = fixture(t, pending);
  const result = resolve();
  const { body } = row();
  assert.deepEqual(result, { id, version: version + 1, crmV2: body.crmV2 });
  assert.deepEqual([result.crmV2.stage, result.crmV2.terminalReason, result.crmV2.aiPendingSuggestion], ['lost', 'refused', null]);
  assert.deepEqual([customerLifecycle(body).queueStatus, body.nextAt, body.nextStep], ['closed', '', '']);
  assert.deepEqual([body.events[0].type, body.events[0].toQueue], ['queue-status', 'closed']);
  const [audit] = result.crmV2.audit;
  assert.deepEqual([audit.source, audit.actorId, audit.decision, audit.signature], ['command', actor.id, 'accept', metadata.signature]);
  assert.deepEqual(audit.changes.aiPendingSuggestion, [pending, null]);
});

test('采纳休眠使用建议的唤醒日，销售可覆盖；无效日期保留待确认建议', t => {
  const wakeAt = '2027-01-05';
  for (const override of [undefined, '2027-01-06']) {
    const { resolve, row } = fixture(t, suggest('later', { until: wakeAt }));
    const before = row();
    for (const invalid of [today, '明天']) assert.throws(() => resolve({ wakeAt: invalid }), { status: 400 });
    assert.deepEqual(row(), before);
    const result = resolve({ wakeAt: override });
    assert.equal(result.crmV2.aiPendingSuggestion, null);
    assert.deepEqual([result.crmV2.terminalType, result.crmV2.wakeAt], ['sleeping', override ?? wakeAt]);
    assert.deepEqual([customerLifecycle(row().body).queueStatus, row().body.nextAt], ['following', override ?? wakeAt]);
  }
});

test('历史成交建议冻结，即使提供真实成交编号也不采纳或改动休眠安排', t => {
  const pending = { type: 'won', ...metadata };
  const { resolve, row, deals } = fixture(t, pending, { crmV2: { ...crm, stage: 'sleeping', terminalType: 'sleeping',
    wakeAt: '2027-01-05', aiPendingSuggestion: pending } });
  const before = row();
  const data = { amount: 100, date: today };
  const other = deals.add(actor.name, { ...lead, id: 'other' }, data);
  const revoked = deals.add(actor.name, lead, data);
  deals.revoke(actor.name, revoked.id, '取消');
  for (const dealId of [undefined, ' ', 'missing', other.id, revoked.id]) assert.throws(() => resolve({ dealId }), { status: 409, code: 'NO_SUGGESTION' });
  assert.deepEqual(row(), before);
  const { id: dealId } = deals.add(actor.name, lead, data);
  assert.throws(() => resolve({ dealId }), { status: 409, code: 'NO_SUGGESTION' });
  assert.deepEqual(row(), before);
});

test('忽略只改建议和审计，保留旧队列与时间线', t => {
  const pending = suggest('closed');
  const { resolve, row } = fixture(t, pending, { queueOverride: 'reactivate' });
  const result = resolve({ decision: 'dismiss' });
  assert.deepEqual(result.crmV2.suggestionDismissed, { type: 'lost', signature: metadata.signature, at, actorId: actor.id });
  assert.equal(result.crmV2.aiPendingSuggestion, null);
  assert.equal(result.crmV2.audit[0].decision, 'dismiss');
  assert.equal(mergeSuggestion(result.crmV2, pending, metadata), undefined);
  assert.equal(customerLifecycle(row().body).queueStatus, 'reactivate');
  assert.deepEqual(row().body.events, []);
  assert.throws(() => resolve({ expectedVersion: result.version }), { status: 409, code: 'NO_SUGGESTION' });
});

test('签名不符、版本冲突、无权限、无效操作均不改卡', t => {
  const { resolve, row, version } = fixture(t, suggest('later'));
  const before = row();
  assert.throws(() => resolve({ signature: 'previous' }), { status: 409, code: 'SUGGESTION_CHANGED' });
  assert.throws(() => resolve({ expectedVersion: version - 1 }), { status: 409 });
  const forbidden = Object.assign(new Error('无权修改'), { status: 403 });
  assert.throws(() => resolve({ authorize(card) { assert.deepEqual(card, before.body); throw forbidden; } }), error => error === forbidden);
  assert.throws(() => resolve({ decision: 'later' }), { status: 400 });
  assert.deepEqual(row(), before);
});

test('统一画像独立提交后写卡；同签名重算不加版本，写卡失败也保留画像', async t => {
  const { storage, folder, row, version } = fixture(t, null);
  const messages = [{ id: source.evidenceId, at: source.at, text: '我已付款', from: '客户', direction: 'incoming' }];
  const readMessages = () => messages;
  const localWeCom = createDossierQueue(folder, { storage, now });
  const dossiers = createCustomerDossiers({ file: join(folder, 'customer-dossiers.json'), readMessages, fieldVersion: 'v1' });
  const independentReader = createWorkbench(folder);
  const observedPortraits = [], warnings = [], dealChecks = [];
  let state = 'later', failCommit = false;
  const { customerAnalysis } = createAnalysisServices({
    storage, folder, dossiers, now, readMessages, getLead: () => row().body, portraitAcceptance: true,
    fieldVersion: 'v1', hasModel: () => true, profileModel: () => 'local-fixture',
    dossierQueue: { commitCustomerAnalysis(changes) {
      localWeCom.commitCustomerAnalysis(changes);
      if (failCommit) throw new Error('模拟画像提交失败');
    } },
    logger: { warn: (...args) => warnings.push(args) },
    deals: { evidenceMatch(id, outcome) { dealChecks.push([id, outcome.evidenceId]); return { status: 'pending' }; } },
    chatWorkspace: { readAnalysisContext: () => ({}), customerFacts() {
      // 第二个连接只能读到已经提交的画像。
      observedPortraits.push(independentReader.readFile('chat-workspace.json')?.analyses[0]?.id);
      return { lastIncomingAt: messages.at(-1).at };
    } },
    generateCustomerAnalysis({ messages: evidence, days }) {
      const plain = { status: 'none', reason: '无相关证据', confidence: 'high', evidence: [] };
      const nextAction = '核对客户原话';
      return { result: {
        dossier: Object.fromEntries(Object.keys(allDossierFields).map(key => [key, []])),
        gradeSignals: { ...Object.fromEntries(Object.keys(gradeSignalLabels).map(key => [key, []])), missing: [], nextAction },
        days: days.map(({ date }) => ({ date, communication: plain, appointment: plain, diagnosis: plain })),
        portrait: { summary: '核实进展', intent: '未知', urgency: '未知', budget: '', decisionMaker: '', nextAction,
          needs: [], objections: [], talkingPoints: [], tags: [], risks: [], evidence: [], confidence: 'high',
          card: { headline: '客户进展', outcome: { state, ref: evidence[0].ref, quote: evidence[0].text } } }, nextAction,
      } };
    },
  });
  const analyze = () => customerAnalysis.analyze(row().body, undefined, { force: true });
  const first = await analyze();
  const pending = row().body.crmV2.aiPendingSuggestion;
  assert.deepEqual([pending.type, pending.signature, pending.analysisId], ['sleeping', first.signature, first.id]);
  assert.deepEqual(dealChecks, []);
  assert.equal(row().body.crmV2.stage, crm.stage);
  assert.equal(row().version, version + 1);
  assert.equal((await customerAnalysis.analyze(row().body)).id, first.id);
  assert.deepEqual(observedPortraits, [first.id]);
  const second = await analyze();
  assert.notEqual(first.id, second.id);
  assert.equal(second.signature, first.signature);
  assert.deepEqual(observedPortraits, [first.id, second.id]);
  assert.deepEqual(row().body.crmV2.aiPendingSuggestion, pending);
  assert.equal(row().version, version + 1);

  // 新来信使原证据过期；先让真实的客户表拒绝更新，验证画像仍成功。
  state = 'closed';
  messages.push({ ...messages[0], id: 'message-2', text: '我再想想', at });
  storage.transaction(() => storage.read(db => db.exec("CREATE TRIGGER fail_card BEFORE UPDATE ON customers BEGIN SELECT RAISE(ABORT, '模拟写卡失败'); END")));
  const third = await analyze();
  assert.notEqual(third.signature, first.signature);
  assert.equal(customerAnalysis.latest(row().body).id, third.id);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].join(' '), /模拟写卡失败/);
  assert.deepEqual(row().body.crmV2.aiPendingSuggestion, pending);
  assert.equal(row().version, version + 1);

  storage.transaction(() => storage.read(db => db.exec('DROP TRIGGER fail_card')));
  failCommit = true;
  await assert.rejects(analyze);
  assert.equal(customerAnalysis.latest(row().body).id, third.id);
  assert.deepEqual(observedPortraits, [first.id, second.id, third.id]);
  failCommit = false;
  const fourth = await analyze();
  assert.equal(observedPortraits.at(-1), fourth.id);
  assert.equal(dealChecks.length, 0);
  assert.equal(row().body.crmV2.aiPendingSuggestion, null);
  assert.equal(row().version, version + 2);
  state = 'won';
  messages.push({ ...messages[0], id: 'message-3', text: '已付款', at });
  await analyze();
  assert.equal(row().version, version + 2);
  assert.deepEqual(dealChecks, []);
  assert.equal(row().body.crmV2.aiPendingSuggestion, null);
});
