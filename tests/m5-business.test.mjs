import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBusinessProfile, defaultBusinessProfile, automationKeys } from '../sales-inbox/business-profile.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createFeishuReplyKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { collectPurchaseEvidence, purchaseProjection, storePurchases } from '../sales-inbox/purchase-grading.mjs';
import { redactConversationText } from '../sales-inbox/sales-grading.mjs';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { meterHarnessPublication } from '../sales-inbox/followup-harness.mjs';
import { createBehaviorQuality, qualityInput, validateQuality } from '../sales-inbox/behavior-quality.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { businessDate, createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { salesBoardProjection } from '../sales-inbox/platform/boss-board.mjs';
import { buildFollowupGraphicSpecs } from '../sales-inbox/followup-graphics.mjs';
import { completePurchaseMessages, initialPurchaseMessages, responsesFor, workbenchProduct } from './fixtures/purchase-acceptance.mjs';

const day = '2026-11-25';
const owner = { id: 'P-sales', name: '测试销售' };
const now = Date.parse(day + 'T12:00:00+08:00');
const lead = { id: 'customer', owner, name: '合成客户', events: [] };
const at = minute => new Date(now + minute * 60000).toISOString();
const post = (url, data) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-m5-'));
  const storage = workbenchFor(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  return { folder, storage };
}

test('M5 encrypted business defaults, collision preview and four independent persisted switches', t => {
  const { folder, storage } = fixture(t);
  const settings = createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: 'a'.repeat(64) }, storage });
  const defaults = () => defaultBusinessProfile({ company: { name: '鑫世界' },
    feishu: { product: 'prod', principles: 'rules', dailyTable: 'tblDaily' }, worker: { daily: { autoUpload: true } } });
  const profile = createBusinessProfile({ settings, storage, defaults, opportunities: () =>
    [{ leadId: 'c1', opportunityId: 'order-a', name: '获客坊' }, { leadId: 'c1', opportunityId: 'order-b', name: '招生获客坊' }] });
  const initial = profile.read();
  assert.equal(initial.timezone, 'Asia/Shanghai');
  assert.equal(dateInTimezone('2026-11-25T16:00:00Z', initial.timezone), '2026-11-26');
  assert.equal(initial.products[0].knowledgeNode, 'prod');
  assert.equal(initial.feishu.tables.dailyTable, 'tblDaily');
  assert.equal(initial.automation.autoQualityAlert, false);
  assert.equal(initial.automation.autoUploadDaily, true);
  const backup = storage.read(db => db.prepare('SELECT payload FROM workbench_config WHERE section = ?').get('business_profile')).payload;
  assert.equal(backup.includes('Asia/Shanghai'), false);
  const products = structuredClone(initial.products);
  products[1].aliases.push('获客坊');
  const preview = profile.update({ action: 'preview-products', products });
  assert.equal(preview.aliases.length, 1);
  assert.equal(preview.opportunities[0].collision.length, 2);
  assert.equal(preview.opportunities[1].productId, initial.products[0].productId);
  assert.throws(() => profile.update({ action: 'save', revision: initial.revision, profile: { products } }), { status: 409 });
  for (const key of automationKeys) {
    const prior = profile.read();
    const automation = { ...prior.automation, [key]: !prior.automation[key] };
    const next = profile.update({ action: 'save', revision: prior.revision, profile: { automation } });
    assert.deepEqual(next.automation, automation);
    assert.deepEqual(settings.get('business_profile').automation, automation);
    assert.throws(() => profile.update({ action: 'save', revision: prior.revision, profile: { automation } }), { status: 409 });
  }
});

test('已有第 1 版和后续版四款目录在重启、预览及单改开关时均保留别名和资料节点', t => {
  const { folder, storage } = fixture(t);
  const settings = createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: 'f'.repeat(64) }, storage });
  t.after(() => settings.clear());
  for (const revision of [1, 6]) {
    const saved = defaultBusinessProfile({ feishu: { product: 'oldPage', principles: 'oldRules' } });
    saved.revision = revision;
    saved.products = saved.products.slice(0, 4);
    saved.products[2].aliases.push('天工少年');
    settings.setMany({ business_profile: saved });
    const profile = createBusinessProfile({ settings, storage, defaults: defaultBusinessProfile,
      opportunities: () => [{ name: '天工少年' }, { name: '入企' }, { name: '私董会' }] });
    assert.deepEqual(profile.read().products, saved.products);
    const preview = profile.update({ action: 'preview-products', products: profile.read().products });
    assert.deepEqual(preview.opportunities.map(row => row.productId), ['shaoer-xiangmu', null, null]);
    assert.deepEqual(settings.get('business_profile'), saved);
    profile.update({ action: 'save', revision, profile: { automation: { ...saved.automation, autoUploadDaily: true } } });
    assert.deepEqual(settings.get('business_profile').products, saved.products);
  }
});

test('客户规则页手动新增三款的空编号仅在明确正名时补齐，预览、碰撞与保存一致', t => {
  const { folder, storage } = fixture(t);
  const settings = createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: 'e'.repeat(64) }, storage });
  t.after(() => settings.clear());
  const saved = defaultBusinessProfile();
  const added = saved.products.splice(4).map(row => ({ ...row, productId: '' }));
  saved.products[2].aliases.push('天工少年');
  settings.setMany({ business_profile: saved });
  const profile = createBusinessProfile({ settings, storage, defaults: defaultBusinessProfile,
    opportunities: () => [{ name: '天工少年' }, { name: '私董会' }, { name: '入企' }] });
  const products = [...structuredClone(saved.products), ...added];
  const preview = () => profile.update({ action: 'preview-products', products });
  const save = () => profile.update({ action: 'save', revision: 1, profile: { products } });
  assert.equal(preview().aliases.length, 1);
  assert.throws(save, { status: 409 });
  products[2].aliases.pop();
  products.push({ ...added[0], name: '自定义' });
  assert.throws(preview, { status: 400 });
  assert.throws(save, { status: 400 });
  products.pop();
  const ids = ['tiangong-shaonian', 'xinshijie-xuefu', 'ruqi-lianhexiao'];
  assert.deepEqual(preview().opportunities.map(item => item.productId), ids);
  assert.deepEqual(settings.get('business_profile'), saved);
  assert.deepEqual(save().products.slice(4).map(p => p.productId), ids);
});

test('M5 Feishu knowledge matches configured aliases, coalesces concurrent reads, expires TTL and switches nodes', async () => {
  let current = now;
  const profile = defaultBusinessProfile();
  profile.knowledge.ttlSeconds = 30;
  profile.products = [{ productId: 'fixture', name: '专属工坊', aliases: ['工坊'], knowledgeNode: 'nodeA', principlesNode: 'rules' }];
  const calls = [];
  const read = createFeishuReplyKnowledge(async args => {
    const url = args[args.indexOf('--doc') + 1];
    calls.push(url);
    return { document: { revision_id: calls.length, content: url.endsWith('rules') ?
      '<h2>原则</h2><p id="policy">请核对当前商品并且使用能够验证的商业事实。</p>' :
      '<h2>专属工坊价目</h2><p id="product">专属工坊的报价与费用只能参考当前已确认的销售政策。</p>' } };
  }, {}, () => profile, () => current);
  const input = { messages: [{ text: '想了解工坊', direction: 'incoming' }, { text: '多少钱', direction: 'incoming' }], followups: [] };
  const [one, two] = await Promise.all([read(input), read(input)]);
  assert.equal(calls.length, 2);
  assert.equal(one.version, two.version);
  assert.equal(one.principles.length, 1);
  assert.match(one.candidates[0].url, /nodeA#product$/);
  current += 30001;
  await read(input);
  assert.equal(calls.length, 4);
  profile.products[0].knowledgeNode = 'nodeB';
  assert.match((await read(input)).candidates[0].url, /nodeB#product$/);
  assert.equal(calls.length, 5);
});

test('M5 phone redaction retains budget, revenue and order numbers in context', () => {
  const input = '营收8000000元，预算 13800138000 元，订单号 02112345678。手机 13800138000，联系座机(0755)12345678，座机 12345678。';
  const result = redactConversationText(input);
  assert.match(result, /营收8000000元，预算 13800138000 元，订单号 02112345678/);
  assert.equal(result.match(/号码已隐藏/g).length, 3);
  assert.match(redactConversationText('销售额 2,600,000，合同号 SO123456789012'), /2,600,000.*SO123456789012/);
});

const salesText = (ref, text, n, from = '销售', source = '企微聊天') =>
  ({ ref, text, at: at(n), from, source, evidenceId: 'id-' + ref, evidenceVersion: 'v1-' + ref });
const draft = (name, record) => ({ name, ref: record.ref, quote: record.text, signals: [{ kind: 'fit', ref: record.ref, quote: record.text }] });

test('M5 standardizes product ids without merging separate purchase opportunities or rewriting historical ids', () => {
  const profile = defaultBusinessProfile();
  const root = salesText('M1', '我需要私董会解决经营管理问题', 0, '客户');
  const alias = salesText('M2', '我需要私董解决经营管理问题', 3, '客户');
  const renewal = salesText('M3', '我需要再次购买私董会解决经营管理问题', 1500, '客户');
  const evidence = [root, alias, renewal];
  const historical = collectPurchaseEvidence([draft('私董会', root)], [root]);
  historical[0].productId = 'private-board';
  const items = collectPurchaseEvidence([draft('私董', alias), draft('私董会', renewal)], evidence, historical, evidence, profile.products);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, historical[0].id);
  assert.notEqual(items[0].id, items[1].id);
  const projection = purchaseProjection(lead, { purchases: { items } }, { today: day, profile, evidence });
  assert.deepEqual(projection.items.map(row => row.productId), ['xinshijie-xuefu', 'xinshijie-xuefu']);
  assert.equal(items[0].productId, 'private-board');
  assert.deepEqual(items.map(row => row.proofs.map(p => p.evidence.id)), [['id-M1', 'id-M2'], ['id-M3']]);
  assert.ok(!profile.products.some(row => row.productId === 'private-board'));
  const picture = { purchases: projection.items, activePurchaseId: historical[0].id };
  assert.match(JSON.stringify(buildFollowupGraphicSpecs({ name: lead.name, picture })), /私董会/);
});

test('旧商机仅凭原编号也能接续现名、去重和保留人工评级，回放不改变历史证据', () => {
  const profile = defaultBusinessProfile();
  for (const [productId, oldName, name, currentId] of [
    ['private-board', '旧权益', '鑫世界学府', 'xinshijie-xuefu'],
    ['enterprise-custom', '原方案', 'AI 入企·联合校', 'ruqi-lianhexiao'],
  ]) {
    const root = salesText('P1', '我需要' + oldName, 0, '客户');
    const next = salesText('P2', '我需要' + name, 25, '客户');
    const evidence = [root, next];
    const [item] = collectPurchaseEvidence([draft(oldName, root)], [root]);
    const old = { purchases: { items: [{ ...item, productId }] } };
    const original = structuredClone(old);
    const customer = { ...lead, activePurchaseId: item.id, events: [
      { type: 'purchase-grade', purchaseId: item.id, grade: 'A', mode: 'manual', at: at(2) },
    ] };
    const input = { raw: [draft(name, next)], evidence, all: evidence, lead: customer, profile, today: day };
    const purchases = storePurchases({ ...input, old });
    const replay = storePurchases({ ...input, old: { purchases } });
    assert.equal(replay.items.length, 1);
    assert.equal(replay.items[0].productId, productId);
    assert.deepEqual(replay.items[0].proofs.map(p => p.evidence.id), ['id-P1', 'id-P2']);
    const { active } = purchaseProjection(customer, { purchases: replay }, { profile, today: day, evidence });
    assert.deepEqual([active.id, active.productId, active.effective.grade, active.candidate.grade], [item.id, currentId, 'A', 'B']);
    assert.deepEqual(old, original);
  }
});

test('仅有历史产品编号的商机显示可读名称，能继续接收报价，不能串到其他产品', () => {
  const profile = defaultBusinessProfile();
  const root = salesText('T1', '我需要私董会', 0, '客户');
  const other = salesText('T2', '我需要入企定制', 1, '客户');
  const evidence = [root, other, salesText('T3', '鑫世界学府报价5万元', 2)];
  const stored = collectPurchaseEvidence([draft('私董会', root), draft('入企定制', other)], evidence);
  delete stored[0].name;
  stored[0].productId = 'private-board';
  const items = collectPurchaseEvidence([], evidence, stored, evidence, profile.products);
  const view = purchaseProjection(lead, { purchases: { items } }, { today: day, profile, evidence });
  assert.deepEqual(view.items.map(item => [item.name, item.quotation?.evidence.id]), [
    ['鑫世界学府', 'id-T3'], ['入企定制', undefined],
  ]);
  assert.equal(stored[0].name, undefined);
});

test('天工少年按留存原名投影，旧少儿坊编号不回填，少儿坊的否定和报价不串入', () => {
  const profile = defaultBusinessProfile();
  const root = salesText('T1', '我需要天工少年', 0, '客户');
  const other = salesText('T2', '少儿坊暂时不买', 1, '客户');
  const quote = salesText('T3', '少儿坊报价5万元', 2);
  const fresh = salesText('T4', '我需要天工少年', 3, '客户');
  const evidence = [root, other, quote, fresh];
  const stored = collectPurchaseEvidence([draft('天工少年', root)], [root]);
  stored[0].productId = 'shaoer-xiangmu';
  const original = structuredClone(stored);
  const current = draft('天工少年', fresh);
  current.signals.push({ kind: 'low', ref: other.ref, quote: other.text });
  const items = collectPurchaseEvidence([current], evidence, stored, evidence, profile.products);
  const result = purchaseProjection(lead, { purchases: { items } }, { profile, evidence, today: day });
  assert.deepEqual(items.map(row => [row.id, row.productId]), [[stored[0].id, 'shaoer-xiangmu']]);
  assert.deepEqual(items[0].proofs.map(p => p.evidence.id), ['id-T1', 'id-T4']);
  assert.deepEqual([result.active.productId, result.active.candidate.grade], ['tiangong-shaonian', 'B']);
  assert.deepEqual(stored, original);
  const split = collectPurchaseEvidence([draft('少儿坊', other), draft('天工少年', fresh)], evidence, stored, evidence, profile.products);
  assert.equal(split.length, 2);
  assert.deepEqual(split[1].proofs.map(p => p.evidence.id), ['id-T2', 'id-T3']);
});

test('M5 evaluates unknown, valid, expired, withdrawn and accepted quotes at read time with manual locks', () => {
  const profile = defaultBusinessProfile();
  const base = [...initialPurchaseMessages, ...completePurchaseMessages];
  profile.products = [{ productId: 'crm', name: workbenchProduct, aliases: [] }];
  const run = (entries, date = day, customer = lead) => {
    const evidence = entries.map(([, value, direction], i) => salesText('M' + (i + 1), value, i, direction === 'outgoing' ? '销售' : '客户'));
    const raw = responsesFor({ messages: evidence }, [{ name: workbenchProduct, entries }]);
    const purchases = storePurchases({ raw, evidence, all: evidence, lead: customer, signature: 'sig', at: at(0), today: date, profile });
    return purchaseProjection(customer, { purchases }, { today: date, evidence, profile });
  };
  const undated = base.map(row => row[0] === 'quote' ? [row[0], row[1].split('且有效')[0], row[2]] : row);
  assert.equal(run(undated.filter(row => row[0] !== 'quoteAccepted')).active.quoteState, 'unknown');
  const accepted = run(undated);
  assert.equal(accepted.active.quoteState, 'accepted');
  assert.equal(accepted.active.candidate.grade, 'S');
  assert.equal(accepted.active.quotation.quote, undated.find(row => row[0] === 'quote')[1]);
  assert.equal(run(base.filter(row => row[0] !== 'quoteAccepted')).active.quoteState, 'valid');
  assert.equal(run(base, '2026-12-01').active.quoteState, 'expired');
  const rejected = run([...base, ['rejectQuote', '销售工作台的报价我不接受']]);
  assert.equal(rejected.active.quoteState, 'withdrawn');
  const locked = run(base, '2026-12-01', { ...lead, events: [{ type: 'purchase-grade', purchaseId: accepted.active.id, mode: 'manual', grade: 'B' }] });
  assert.equal(locked.active.effective.grade, 'B');
  assert.equal(locked.active.locked, true);
  profile.grading = { ruleVersion: 'fixture-revised', signals: { S: ['fit'], A: ['funds'], B: ['interest'], C: ['low'] } };
  assert.equal(run(base, '2026-12-01').active.candidate.grade, 'S');
  assert.equal(run(base).rulesVersion, 'fixture-revised');
});

test('M5 shares admission and pause between DeepSeek and Harness, validates bodies and retries transient responses', async t => {
  const { storage } = fixture(t);
  const ai = createAiShadow({ storage, now: () => now, retries: 1, limit: 8 });
  const success = () => Response.json({ model: 'ds', choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 30 } });
  let tries = 0;
  const call = ai.wrapModel(async () => ++tries === 1 ? new Response(null, { status: 429 }) : success());
  assert.equal((await call('https://api.deepseek.com/chat/completions', { body: '{bad json' })).status, 200);
  assert.equal(tries, 2);
  const receipts = storage.doc('model-task-receipts');
  const retried = receipts.entries()[0][1];
  assert.deepEqual([retried.attempts, retried.status, retried.state, retried.failureKind], [2, 200, 'failed', 'invalid_json']);
  const valid = ai.wrapModel(async () => success());
  await valid('https://api.deepseek.com/chat/completions', { body: '{"response_format":{"type":"json_object"}}' });
  const harness = meterHarnessPublication({ async runPublication() { throw new Error('fixture failure'); } }, ai);
  for (let i = 0; i < 5; i++) await assert.rejects(harness.runPublication(), /fixture failure/);
  assert.equal(ai.view().daily.used, 7);
  assert.equal(ai.view().daily.paused, true);
  await assert.rejects(valid('https://api.deepseek.com/chat/completions'), { code: 'MODEL_PAUSED' });
  await assert.rejects(harness.runPublication(), { code: 'MODEL_PAUSED' });
  assert.equal(receipts.entries().filter(([, row]) => row.provider === 'harness' && row.state === 'failed').length, 5);
});

test('M5 quality evidence binds exact speaker and time, contact limits and discovery window', () => {
  const config = defaultBusinessProfile().quality;
  const evidence = [
    salesText('M1', '最近要改善经营', 0, '客户'),
    salesText('M2', '哦', 1),
    salesText('M3', '请别再联系我', 2, '客户'),
    { ...salesText('R1', '我给你保证盈利', 3, '销售', '电话转写'), recordingId: 'call' },
  ];
  const context = qualityInput(lead, evidence, config, true);
  const exact = (row, quote = row.text) => ({ ref: row.ref, quote, at: row.at, from: row.from });
  const issues = [
    { category: 'over_promise', evidence: [exact(evidence[3], '保证盈利')] },
    { category: 'contact_limit_breach', evidence: [exact(evidence[2]), exact(evidence[3])] },
    { category: 'perfunctory_reply', evidence: [exact(evidence[1])] },
    { category: 'missing_discovery', from: context.from, to: context.to, stage: context.stage, missing: [context.checklist[0]] },
  ];
  assert.equal(validateQuality(issues, evidence, context, config).length, 4);
  assert.deepEqual(validateQuality([
    { ...issues[0], evidence: [{ ...issues[0].evidence[0], at: at(4) }] },
    { ...issues[0], evidence: [{ ...issues[0].evidence[0], from: '客户' }] },
    { ...issues[0], evidence: [{ ...issues[0].evidence[0], quote: '我保证永远盈利' }] },
    { ...issues[1], evidence: [exact(evidence[3])] },
    { ...issues[3], stage: 'proposal' },
    { ...issues[3], missing: ['模型自编事项'] },
  ], evidence, context, config), []);
  assert.deepEqual(validateQuality([issues[3]], evidence, { ...context, complete: false }, config), []);
});

test('补录询问和撤销客户首句后，看板与质检门槛逐项排除失效判定', t => {
  const { storage } = fixture(t);
  const profile = defaultBusinessProfile();
  const rows = [salesText('M1', '您好', 0, '客户'), salesText('M2', '哦', 1),
    { ...salesText('R1', '再聊聊', 60, '客户', '电话转写'), recordingId: 'call' }];
  const context = qualityInput(lead, rows, profile.quality, true);
  const field = context.checklist[0];
  const items = [
    { category: 'missing_discovery', from: context.from, to: context.to, stage: context.stage, missing: [field] },
    { category: 'perfunctory_reply', evidence: [{ ...rows[1], quote: '哦' }] },
  ];
  let reads = 0;
  const quality = createBehaviorQuality({ storage, profile: () => profile, now: () => now,
    getLead: () => lead, currentEvidence: () => { reads++; return rows; } });
  quality.record(lead, validateQuality(items, rows, context, profile.quality));
  const actor = actorContext('P-boss', 'boss');
  for (const { id } of quality.summaries()) quality.review(actor, { id, action: 'review', verdict: 'confirmed' });
  const snapshot = () => {
    const before = reads;
    const categories = quality.summaries().map(row => row.category).sort();
    const evidenceReads = reads - before;
    const gates = quality.gates();
    return { categories, evidenceReads, reviewed: [gates.missing_discovery.reviewed, gates.perfunctory_reply.reviewed] };
  };
  const initial = snapshot();
  rows.splice(2, 0, salesText('M3', '请说说您的' + field + '可以吗', 5));
  const added = snapshot();
  rows.shift();
  assert.deepEqual([initial, added, snapshot()], [
    { categories: ['missing_discovery', 'perfunctory_reply'], evidenceReads: 1, reviewed: [1, 1] },
    { categories: ['perfunctory_reply'], evidenceReads: 1, reviewed: [0, 1] },
    { categories: [], evidenceReads: 1, reviewed: [0, 0] },
  ]);
});

test('敷衍复核按证据 ID 跟随编号变化，只看当天同负责人，旧判定保留原窗口规则', t => {
  const { storage } = fixture(t);
  const profile = defaultBusinessProfile();
  const rows = [salesText('M1', '您好', 0, '客户'), salesText('M2', '哦', 1),
    { ...salesText('R1', '再聊聊', 5, '客户', '电话转写'), recordingId: 'call' }];
  const quality = createBehaviorQuality({ storage, profile: () => profile, now: () => now,
    getLead: () => lead, currentEvidence: () => rows });
  quality.record(lead, validateQuality([{ category: 'perfunctory_reply', evidence: [{ ...rows[1], quote: '哦' }] }],
    rows, qualityInput(lead, rows, profile.quality, true), profile.quality));
  const [initial] = quality.summaries();
  rows.unshift(salesText('old', '昨天有个问题', -1440, '客户'));
  rows.forEach((item, index) => { if (!item.recordingId) item.ref = 'M' + (index + 1); });
  assert.deepEqual(quality.summaries(), [initial]);
  rows[1].businessOwner = 'another';
  assert.deepEqual(quality.summaries(), []);
  storage.doc('behavior-quality').update(initial.id, ({ original, ...old }) => old);
  assert.deepEqual(quality.summaries(), [initial]);
});

test('M5 category rollout requires volume and source mix, pauses for false positives and sends summary only', async t => {
  const { storage } = fixture(t);
  const profile = defaultBusinessProfile();
  Object.assign(profile.quality.rules.over_promise, { minSamples: 20, maxFalsePositiveRate: 0.1, pauseFalsePositives: 3, minPerSource: { wecom: 1, call: 1 } });
  profile.quality.rules.over_promise.notifyPeople = ['P-boss'];
  const sent = [];
  const messages = Array.from({ length: 22 }, (_, i) => salesText('M' + (i + 1), '保证盈利 ' + i, i, '销售', i === 19 ? '电话转写' : '企微聊天'));
  const quality = createBehaviorQuality({ storage, profile: () => profile, now: () => now, getLead: () => lead,
    currentEvidence: () => messages, send: async (row, card) => { sent.push({ row, card }); return 'om_fixture'; },
    workbenchUrl: () => 'https://fixture.test/sales/team', nameFor: () => owner.name });
  const actor = actorContext('P-boss', 'boss');
  const hr = actorContext('P-hr', 'hr_admin');
  const risks = validateQuality(messages.map(row => ({ category: 'over_promise', evidence: [{ ...row, quote: row.text }] })),
    messages, {}, profile.quality);
  quality.record(lead, risks);
  const initial = quality.review(actor).rows.reverse();
  const confirm = (row, verdict = 'confirmed') => quality.review(actor, { id: row.id, action: 'review', verdict });
  for (const row of initial.slice(0, 19)) confirm(row);
  profile.automation.autoQualityAlert = true;
  await quality.tick();
  assert.equal(sent.length, 0);
  confirm(initial[20]);
  assert.equal(quality.gates().over_promise.distribution.call, 0);
  await quality.tick();
  assert.equal(sent.length, 0);
  confirm(initial[19]);
  assert.equal(quality.gates().over_promise.ready, true);
  assert.equal(quality.gates().contact_limit_breach.ready, false);
  profile.automation.autoQualityAlert = false;
  await quality.tick();
  assert.equal(sent.length, 0);
  profile.automation.autoQualityAlert = true;
  await quality.tick();
  await quality.tick();
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].card), /违规承诺/);
  assert.doesNotMatch(JSON.stringify(sent[0].card), /保证盈利|合成客户/);
  assert.throws(() => quality.review(hr, { id: initial[0].id, action: 'evidence' }), { status: 403 });
  assert.match(quality.review(actor, { id: initial[0].id, action: 'evidence' }).proof.excerpts[0].quote, /保证盈利/);
  assert.equal(quality.review(actor).rows[0].proof, undefined);
  for (const row of initial.slice(0, 3)) confirm(row, 'false_positive');
  assert.equal(quality.gates().over_promise.paused, true);
  for (const row of initial.slice(0, 3)) confirm(row);
  assert.equal(quality.gates().over_promise.ready, false);
  quality.review(actor, { action: 'resume-category', category: 'over_promise' });
  assert.equal(quality.gates().over_promise.ready, true);
});

test('M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions', async t => {
  const { folder } = fixture(t);
  const profile = defaultBusinessProfile();
  profile.automation.autoUploadDaily = true;
  const historicalDate = '2026-11-22';
  let clock = Date.parse(historicalDate + 'T22:00:00+08:00');
  const customer = { ...lead, wecom:{corpId:'corp',memberId:'rep'}, enteredAt: historicalDate + 'T09:00:00+08:00' };
  const documents = new Map();
  const writes = [];
  const errors = [];
  let late = false;
  let lost = true;
  const mapping = { 同步键: '统计同步键' };
  const fields = Object.keys(dailyUploadFields).map(name => mapping[name] || name);
  const create = () => createSalesDaily({ now: () => clock, loadLeads: () => [customer], peopleFor: () => [owner],
    dailyPeople: () => ({ accounts: new Map([['WA-corp-rep', {employeeId:owner.id}]]) }),
    readProfile: () => profile, allowLegacyUpload: false,
    reportUploadError: error => errors.push(error),
    readMessages: () => [], readRecordings: () => [], readDailyConfig: () => ({}),
    deals: { all: () => late ? [{ id: 'deal-fixture', customerId: customer.id, ownerId: owner.id, date: historicalDate, confirmedAt: historicalDate + 'T20:00:00+08:00',
      status: 'confirmed', amount: 200, paid: 100 }] : [] },
    dailyUpload: createDailyUpload({ file: join(folder, 'personnel-feishu-sync.json'), table: 'fixture',
      url: 'https://fixture.test/base', dateFor: businessDate, fieldMapping: mapping, async callFeishu(action, args) {
        if (action === '+field-list') return { fields: fields.map(name => ({ name, type: dailyUploadFields[name] || 'text' })) };
        if (action === '+record-list') {
          const [column, , key] = JSON.parse(args[args.indexOf('--filter-json') + 1]).conditions[0];
          assert.equal(column, '统计同步键');
          const row = documents.get(key);
          return { fields, record_id_list: row ? ['recFixture'] : [], data: row ? [fields.map(name => row[name])] : [] };
        }
        const data = JSON.parse(args[args.indexOf('--json') + 1]);
        documents.set(data.统计同步键, data);
        writes.push(data);
        if (lost) { lost = false; throw new Error('fixture crash after remote write'); }
      } }),
  });
  let service = create();
  await service.tick();
  assert.equal(errors.length, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].统计同步键, historicalDate + '|WA-corp-rep');
  assert.equal(service.reviewRows(now, historicalDate)[0].operationPending, true);
  service = create();
  profile.automation.autoUploadDaily = false;
  await service.tick();
  assert.equal(writes.length, 1);
  assert.equal(service.reviewRows(now, historicalDate)[0].operationPending, true);
  late = true;
  profile.automation.autoUploadDaily = true;
  await service.tick();
  assert.equal(writes.length, 2);
  assert.deepEqual([writes[1].成交单数, writes[1].成交金额, writes[1].收款金额], [1, 200, 100]);
  assert.equal(service.reviewRows(now, historicalDate)[0].receipt.revision, 2);
  const write = async action => await service(post('https://fixture.test/daily', { action, date: historicalDate }), owner.id);
  assert.equal((await write('daily-finalize')).status, 200);
  late = false;
  await service.tick();
  assert.equal(writes.length, 2);
  assert.equal((await write('daily-withdraw')).status, 200);
  assert.equal(writes.at(-1).数据状态, '已撤回');
  assert.equal(service.reviewRows(now, historicalDate)[0].receipt.mode, 'withdrawn');
});

test('M5 sales aggregation shares daily facts and leaves retired board samples empty', async () => {
  const other = { id: 'P-other', name: '其他销售' };
  const profile = defaultBusinessProfile();
  const daily = createSalesDaily({ loadLeads: () => [{ ...lead, wecom:{corpId:'corp',memberId:'rep'}, enteredAt: at(0), grade: 'S' }], peopleFor: () => [owner, other],
    now: () => now, readProfile: () => profile });
  const board = salesBoardProjection({ daily, collection: () => [{ ownerId: owner.id, lastHeartbeatAt: now - 60000, lastSuccessAt: now - 360000,
    evidenceCutoffAt: now - 360000 }], quality: () => [], profile, reviewAllowed: false, customerDetails: true,
    at: now, dates: ['2026-11-24', day], scoped: () => true });
  const metric = id => board.metrics.find(item => item.metricId === 'sales.' + id);
  assert.equal(metric('first_response.average'), undefined);
  const preview = await (await daily(new Request('https://fixture.test/daily?view=personnel-preview&date=' + day), 'manager')).json();
  assert.equal(metric('funnel.wechatAdded').value, preview.totals.wechatAdded);
  assert.equal(board.members[0].attendance, 'unknown');
  assert.equal(board.members[0].deviceOnline, null);
  assert.equal(board.members[0].lastSyncAt, null);
  assert.equal(board.focus[0].grade, 'S');
});

test('当天无录音时不报漏问或敷衍，截图承诺仍可质检，历史风险在汇总时复核录音', t => {
  const { storage } = fixture(t);
  const profile = defaultBusinessProfile(), config = profile.quality;
  const shots = [salesText('M1', '想了解一下', 0, '客户'), salesText('M2', '哦', 1),
    salesText('M3', '保证盈利', 2)];
  const note = { ...salesText('F1', '电话沟通', 3, '人工记录', '电话跟进'), callId: 'manual' };
  const call = { ...salesText('R1', '再聊聊', 1, '客户', '电话转写'), recordingId: 'recording' };
  const full = [...shots, call];
  const context = qualityInput(lead, full, config, true);
  assert.equal(context.complete, true);
  const issues = [
    { category: 'missing_discovery', from: context.from, to: context.to, stage: context.stage, missing: [context.checklist[0]] },
    { category: 'perfunctory_reply', evidence: [{ ...shots[1], quote: '哦' }] },
    { category: 'over_promise', evidence: [{ ...shots[2], quote: '保证盈利' }] },
  ];
  const accepted = validateQuality(issues, full, context, config);
  assert.equal(accepted.length, 3);
  for (const partial of [shots, [...shots, note], [...shots, { ...call, from: '未知' }]]) {
    const incomplete = qualityInput(lead, partial, config, true);
    assert.equal(incomplete.complete, false);
    assert.deepEqual(validateQuality(issues, partial, incomplete, config).map(row => row.category), ['over_promise']);
  }
  let current = full;
  const quality = createBehaviorQuality({ storage, profile: () => profile, now: () => now,
    getLead: () => lead, currentEvidence: () => current });
  quality.record(lead, accepted);
  assert.equal(quality.summaries().length, 3);
  current = [...shots, { ...call, at: at(-1440) }];
  assert.deepEqual(quality.summaries().map(row => row.category), ['over_promise']);
  current = shots;
  assert.deepEqual(quality.summaries().map(row => row.category), ['over_promise']);
});
