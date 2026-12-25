import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectPurchaseEvidence, isContactRestricted, purchasePlanApplies, purchaseProjection, purchaseRepairPreview, storePurchases } from '../sales-inbox/purchase-grading.mjs';
import { createCustomerDossiers, dossierContext } from '../sales-inbox/customer-dossier.mjs';
import { contactPolicy } from '../sales-inbox/customer-ai-context.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createSalesDaily, makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { createPortraitAcceptance, historicalChats, sampleChat } from './fixtures/portrait-acceptance.mjs';
import { completePurchaseMessages, course, defaultPurchaseResponse, initialPurchaseMessages, responsesFor, revisedQuote,
  samplePurchaseChats, stopped, workbenchProduct } from './fixtures/purchase-acceptance.mjs';

const today = '2026-11-25';
const at = today + 'T09:00:00+08:00';
const lead = { id: 'sample-lead', name: '验收客户', owner: { id: 'seller', name: '销售' }, events: [] };
const full = [...initialPurchaseMessages, ...completePurchaseMessages];
const grade = item => item.active?.candidate.grade;
const itemFor = (value, name = workbenchProduct) => value.items.find(item => item.name === name);
const without = (entries, ...kinds) => entries.filter(([kind]) => !kinds.includes(kind));
function source(entries) {
  return entries.map(([, text, direction], index) => ({ ref: 'M' + (index + 1), evidenceId: 'e' + index, text,
    at: new Date(Date.parse(at) + index * 60000).toISOString(), from: direction === 'outgoing' ? '销售' : direction === 'manual' ? '人工记录' : '客户',
    source: direction === 'manual' ? '电话跟进' : '企微聊天', ...(direction === 'manual' && { recorder: '销售' }) }));
}
function project(entries, { customer = lead, date = today, auto = false, old = {}, groups, revise } = {}) {
  const evidence = source(entries);
  const raw = responsesFor({ messages: evidence }, groups || [{ name: workbenchProduct, entries }]);
  revise?.(raw, evidence);
  const stored = { ...old, purchases: storePurchases({ raw, evidence, all: evidence, lead: customer,
    old, signature: String(entries.length), at, auto, today: date }) };
  return { ...purchaseProjection(customer, stored, { today: date, evidence }), stored };
}

test('G01 建议可见且只建议模式没有生效等级', () => {
  const result = project(initialPurchaseMessages);
  assert.equal(grade(result), 'A');
  assert.equal(result.active.candidate.status, 'ready');
  assert.equal(result.active.effective, null);
});
test('G02 人工 B 与 AI S 各有来源', () => {
  const product = itemFor(project(full));
  const result = project(full, { customer: { ...lead, events: [{ type: 'purchase-grade', purchaseId: product.id,
    mode: 'manual', grade: 'B', at, reason: '人工核实适用范围' }] } });
  assert.equal(result.active.effective.grade, 'B');
  assert.equal(result.active.effective.source, 'manual');
  assert.equal(result.active.candidate.grade, 'S');
  assert.equal(result.active.candidate.quality, '依据很充分');
  assert.equal(result.active.candidate.satisfied.length, 6);
});
test('G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期', async () => {
  const classes = [['fit', 'AI课程需要帮助提升工具使用能力'], ['interest', 'AI课程想先比较课程内容'], ['budget', 'AI课程预算2万']];
  const result = project([...initialPurchaseMessages, ...classes], { groups: [{ name: workbenchProduct, entries: initialPurchaseMessages },
    { name: course, entries: classes }] });
  assert.equal(result.active, null);
  assert.deepEqual(result.items.map(item => [item.name, item.candidate.grade, item.fields.budget.value]), [[workbenchProduct, 'A', '5万'], [course, 'B', '2万']]);
  assert.deepEqual([result.canReply, result.canRecordInternalWork, result.canProactiveOutreach], [true, true, false]);
  let latest = structuredClone(lead);
  const service = createSalesDaily({ loadLeads: () => [latest], peopleFor: () => [lead.owner],
    updateLead: (id, update) => latest = update(latest), gradeSuggestions: { rating: () => result },
    now: () => Date.parse(at) });
  const submit = body => service(new Request('https://fixture.test/daily', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: lead.id, ...body }) }), lead.owner.id);
  assert.equal((await submit({ action: 'backfill', occurredAt: today + 'T08:55', channel: '电话', note: '补录已发生的沟通' })).status, 200);
  assert.equal(latest.events[0].type, 'follow');
  assert.equal((await submit({ action: 'plan', nextAt: today, nextStep: '通过微信主动推介课程' })).status, 409);
});
test('G04 只有寒暄或无产品线索保持待判断', () => {
  assert.equal(project([['interest', '你好'], ['interest', '先发资料看看']]).status, 'undecided');
});
test('G05 口语表述的业务问题与评估也能判 A', () => {
  assert.equal(grade(project([['fit', '销售工作台这块招生线索很乱老师每天漏跟进'], initialPurchaseMessages[1]])), 'A');
});
test('G06 提交必要业务资料并实质推进，预算仍未知时可为 A', () => {
  const result = project([initialPurchaseMessages[0], ['progress', '销售工作台我提交了业务数据和实施清单']]);
  assert.equal(grade(result), 'A');
  assert.equal(result.active.fields.budget.state, 'unknown');
  assert.ok(result.active.candidate.missing.length <= 2);
});
test('G07 有适配业务问题但还在比较属于 B', () => {
  assert.equal(grade(project([initialPurchaseMessages[0], ['interest', '销售工作台想先了解价值并比较']])),'B');
});
test('G08 没有方案及有效报价认可，即使准备推进也不能判 S', () => {
  assert.equal(grade(project(without(full, 'planAccepted', 'quoteAccepted'))), 'A');
});
test('G09 六项有效依据齐全判 S，未认定已成交或到账', () => {
  const result = project(full);
  assert.equal(grade(result), 'S');
  assert.equal(result.active.candidate.satisfied.length, 6);
  assert.equal(result.active.restriction.status, 'open');
  assert.equal(result.active.payment.status, 'planned');
});
test('G10 附带无关条件的分句不冲掉已接受购买依据', () => {
  const result = project(full.map(entry => entry[0] === 'buy' ? [entry[0], entry[1] + '，如果有可选培训也介绍'] : entry));
  assert.equal(grade(result), 'S');
});
test('G11 假设预算、决策和购买安排不能凑 S', () => {
  const entries = without(full, 'funds', 'decision', 'buy').concat([
    ['funds', '销售工作台如果预算已批可以买'], ['decision', '销售工作台如果合伙人同意'], ['buy', '销售工作台下周可能购买'],
  ]);
  assert.equal(grade(project(entries)), 'A');
});
test('G12 收到或索要方案报价不是认可', () => {
  const entries = [initialPurchaseMessages[0], ...completePurchaseMessages.slice(0, 2),
    ['planAccepted', '销售工作台方案收到了', 'incoming', 'plan'], ['quoteAccepted', '销售工作台报价发来看看', 'incoming', 'quote']];
  assert.equal(grade(project(entries)), 'B');
});
test('G13 短答只认清晰相邻的问题，并可用于有效报价', () => {
  const entries = [...without(full, 'quoteAccepted'), ['ask', '销售工作台确认接受这个报价吗？', 'outgoing'], ['quoteAccepted', '好', 'incoming', 'quote']];
  const result = project(entries, { revise(raw, evidence) { raw[0].signals.at(-1).questionRef = evidence.at(-2).ref; } });
  assert.equal(grade(result), 'S');
  const proof = result.active.candidate.satisfied.find(row => row.kind === 'quoteAccepted').proof;
  assert.equal(proof.question.text, entries.at(-2)[1]);
  const ambiguous = [...entries.slice(0, -2), ['ask', '销售工作台接受报价还是只收资料？', 'outgoing'], entries.at(-1)];
  assert.equal(grade(project(ambiguous, { revise(raw, evidence) { raw[0].signals.at(-1).questionRef = evidence.at(-2).ref; } })), 'A');
});
test('G14 约会、看演示或发合同看看不能作为购买动作', () => {
  for (const value of ['销售工作台同意开会', '销售工作台同意下周看演示', '销售工作台发合同看看']) {
    assert.equal(grade(project([...without(full, 'buy'), ['buy', value]])), 'A');
  }
});
test('G15 一次问价或通用资料不直接升 A', () => {
  for (const inquiry of ['销售工作台多少钱', '销售工作台领个通用资料']) {
    assert.equal(grade(project([initialPurchaseMessages[0], ['progress', inquiry]])), 'B');
  }
});
test('G16 分期或嫌贵只是顾虑，原条件没被撤回', () => {
  assert.equal(grade(project([...full, ['objection', '销售工作台有点贵能否分期']])), 'S');
});
test('G17 明确拒报价、预算撤回和共同决策否决都会失去对应条件', () => {
  const first = project(full, { auto: true });
  for (const [kind, text] of [['rejectQuote', '销售工作台这个报价我不接受'], ['withdrawFunds', '销售工作台预算已撤回'],
    ['veto', '销售工作台合伙人不同意']]) {
    const result = project([...full, [kind, text]], { old: first.stored });
    assert.equal(grade(result), 'A', kind);
    assert.equal(result.active.review, true, kind);
  }
});
test('G18 报价过期或被更新、方案改版，旧 S 待复核', () => {
  const before = project(full, { auto: true });
  assert.equal(project(full, { old: before.stored, date: '2026-12-01' }).active.review, true);
  const price = project([...full, ...revisedQuote], { old: before.stored });
  assert.equal(grade(price), 'A');
  assert.equal(price.active.review, true);
  assert.match(price.active.quotation.quote, /V2/);
  assert.equal(grade(project([...full, ['plan', '销售工作台V2实施方案新增了报价审批范围', 'outgoing']], { old: before.stored })), 'A');
  const adopted = { ...lead, events: [{ type: 'purchase-grade', purchaseId: before.active.id, mode: 'adopt', grade: 'S', at }] };
  const changed = project([...full, ...revisedQuote], { old: before.stored, customer: adopted });
  const again = project([...full, ...revisedQuote, ...stopped], { old: changed.stored, customer: adopted });
  assert.equal(again.active.effective.grade, 'S');
  assert.equal(again.active.review, true);
  assert.equal(again.active.previousGrade, 'S');
});
test('G19 估价或未核有效性，已有实质推进可以为 A', () => {
  for (const quote of ['销售工作台估算报价5万', '销售工作台V1报价5万']) {
    const entries = full.map(item => item[0] === 'quote' ? ['quote', quote, 'outgoing'] : item);
    assert.equal(grade(project(entries)), 'A');
  }
});
test('G20 明确明年预算后再考虑为 C，复联仍需许可', () => {
  const result = project([initialPurchaseMessages[0], ['low', '销售工作台今年不买'], ['low', '销售工作台等明年预算后再考虑']]);
  assert.equal(grade(result), 'C');
  assert.equal(result.active.restriction.recontact, '未确认');
  assert.equal(result.canFollow, false);
});
test('G21 改沟通日期或未回复无明确低意向证据', () => {
  assert.equal(grade(project([...initialPurchaseMessages, ['low', '销售工作台今天忙下周再聊']])), 'A');
  assert.equal(grade(project([initialPurchaseMessages[0], ['low', '销售工作台之前没回复']])), 'B');
});
test('G22 停止联系覆盖任何等级和主动下一步', () => {
  const result = project([...full, ...stopped]);
  assert.equal(grade(result), 'S');
  assert.equal(result.active.restriction.status, 'stopped');
  assert.equal(result.canFollow, false);
});
test('G23 拒绝电话保留评级和文字渠道', () => {
  const result = project([...initialPurchaseMessages, ['channel', '销售工作台不要电话联系']]);
  assert.equal(grade(result), 'A');
  assert.equal(result.active.restriction.status, 'open');
  assert.match(result.active.candidate.nextAction, /只用客户同意的方式联系/);
  assert.equal(purchasePlanApplies({...lead,nextStep:'打电话确认'}, result),false);
  assert.equal(purchasePlanApplies({...lead,nextStep:'微信文字确认'}, result),true);
});
test('G24 只拒绝课程推荐不会关闭另一个工作台事项', () => {
  const classes = [['fit', 'AI课程需要提高课堂效率'], ['stop', 'AI课程别再推荐']];
  const result = project([...initialPurchaseMessages, ...classes], { groups: [{ name: workbenchProduct, entries: initialPurchaseMessages },
    { name: course, entries: classes }] });
  assert.equal(itemFor(result, course).restriction.status, 'stopped');
  assert.equal(itemFor(result).restriction.status, 'open');
});
test('旧计划保存重验实际渠道和产品，拒绝电话不影响合法文字，不能选 B 推 A', async () => {
  const schedule = async (rating, nextStep, extra={}) => {
    const service = createSalesDaily({loadLeads:()=>[lead],peopleFor:()=>[lead.owner],
      updateLead:(_,fn)=>fn(lead),gradeSuggestions:{rating:()=>rating},now:()=>Date.parse(at)});
    return service(new Request('https://fixture.test/daily',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({id:lead.id,action:'plan',nextAt:today,nextStep,...extra})}),lead.owner.id);
  };
  const textOnly=project([...initialPurchaseMessages,['channel','销售工作台不要电话联系']]);
  assert.equal((await schedule(textOnly,'打电话核实',{outreachChannel:'微信'})).status,409);
  assert.equal((await schedule(textOnly,'发微信文字确认')).status,200);
  const classes=[['fit','AI课程需要提高课堂效率'],['stop','AI课程别再推荐']];
  const both=project([...initialPurchaseMessages,...classes],{groups:[{name:workbenchProduct,entries:initialPurchaseMessages},{name:course,entries:classes}]});
  const selected=purchaseProjection({...lead,activePurchaseId:itemFor(both).id},both.stored,{today,evidence:source([...initialPurchaseMessages,...classes])});
  assert.equal((await schedule(selected,'通过微信主动推介AI课程')).status,409);
  assert.equal((await schedule(selected,'发微信确认销售工作台方案')).status,200);
});

test('G25 客户重新问问题不会恢复长期主动触达', () => {
  const result = project([...full, ...stopped, ['progress', '销售工作台请问能提供结构说明吗？']]);
  assert.equal(result.canFollow, false);
});
test('G26 到期且复联无许可不会恢复主动建议', () => {
  const result = project([initialPurchaseMessages[0], ['low', '销售工作台今年不买明年再考虑']], { date: '2027-02-01' });
  assert.equal(result.canFollow, false);
  const entries = [...full, ...stopped, ['resume', '销售工作台我允许你在2026年11月25日通过微信再联系我']];
  const allowed = project(entries);
  assert.deepEqual(allowed.active.restriction.allowance, { channel: '微信', day: today });
  assert.equal(allowed.canFollow, true);
  assert.equal(allowed.canProactiveOutreach, true);
  const plan = { ...lead, nextPurchaseId: allowed.active.id, nextAt: today, nextOutreachChannel: '微信', nextStep: '发送工作台方案' };
  assert.equal(purchasePlanApplies(plan, allowed), true);
  for (const change of [{ nextPurchaseId: 'other' }, { nextOutreachChannel: '电话' }, { nextStep: '致电客户' }, { nextAt: '2026-11-26' }]) {
    assert.equal(purchasePlanApplies({ ...plan, ...change }, allowed), false);
  }
  const revoked = purchaseProjection(lead, allowed.stored, { today, stale: true, evidence: source([
    ...entries, ['stop', '销售工作台别再联系我'],
  ]) });
  assert.equal(revoked.canProactiveOutreach, false);
  const phonePermission = project([...full, ['channel', '销售工作台不要电话联系'], ...stopped,
    ['resume', '销售工作台我允许你在2026年11月25日通过电话再联系我']]);
  assert.equal(phonePermission.canProactiveOutreach, true);
  assert.equal(phonePermission.active.restriction.allowance.channel, '电话');
  assert.equal(project(entries, { date: '2026-11-26' }).canFollow, false);
});

test('a reasoned contact correction takes effect while actual customer refusal remains in force', t => {
  const folder = mkdtempSync(join(tmpdir(), 'm2-contact-correction-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let messages = [];
  const customer = { ...lead, contactRestriction: '不要再联系' };
  const dossier = createCustomerDossiers({ file: join(folder, 'customer-dossiers.json'), readMessages: () => messages });
  const edit = { version: dossier.view(customer).version, changes: { contact: { value: '', reason: '这项限制误录自另一客户' } } };
  assert.throws(() => dossier.edit(customer, 'other', edit), { status: 403 });
  assert.throws(() => dossier.edit(customer, customer.owner.id, { ...edit, changes: { contact: { value: '' } } }), { status: 400 });
  const corrected = dossier.edit(customer, customer.owner.id, edit);
  assert.equal(contactPolicy(customer.contactRestriction, dossierContext(corrected).contact).blocks('主动发消息'), false);
  assert.equal(workbenchFor(folder).readFile('customer-dossiers.json')[lead.id].corrections.at(-1).changes.contact.reason, edit.changes.contact.reason);
  messages = [{ id: 'real-stop', at: new Date(at).toISOString(), direction: 'incoming', text: '麻烦以后不要再联系我' }];
  const updated = dossier.view(customer);
  const evidence = source([['stop', messages[0].text]]);
  assert.ok(purchaseProjection(customer, null, { today, evidence, contactCorrection: updated.contactCorrection }).globalStop);
  assert.equal(contactPolicy(customer.contactRestriction, dossierContext(updated).contact).blocks('主动发消息'), true);
});
test('G27 不适配或无效单独关闭，避免变 C', () => {
  const result = project([initialPurchaseMessages[0], ['close', '销售工作台实际不适配我们的流程不用跟进']]);
  assert.equal(grade(result), null);
  assert.equal(result.active.restriction.status, 'closed');
});
test('G28 旧 D 原值原因和联系限制保留，禁止自动恢复', () => {
  const customer = { ...lead, grade: 'D', cReason: '原始原因', contactRestriction: '不要联系', events: [{ type: 'grade', toGrade: 'D', at }] };
  const result = project(full, { customer, auto: true });
  assert.equal(result.legacy.status, 'legacy-review');
  assert.equal(result.legacy.grade, 'D');
  assert.equal(result.legacy.reason, '原始原因');
  assert.equal(result.legacy.contactRestriction, '不要联系');
  assert.equal(result.active.effective, null);
  assert.equal(result.canFollow, false);
});
test('G29 暂停后愿意评估不恢复旧购买承诺', () => {
  const result = project([...full, ['pause', '销售工作台现在暂停推进'], ['progress', '销售工作台愿意先评估具体实施范围']]);
  assert.equal(grade(result), 'A');
  assert.ok(!result.active.candidate.satisfied.some(row => row.kind === 'buy'));
});
test('G30 付款安排和可靠到账核验分开', () => {
  assert.equal(project(full).active.payment.status, 'planned');
  const result = project([...full, ['paid', '销售工作台财务核验5万元已到账', 'manual']]);
  assert.equal(result.active.payment.status, 'paid');
});
test('G31 成交事项与新续费评级独立', () => {
  const renew = [['fit', '我们要用销售工作台续费服务解决后续维护需求'], ['progress', '销售工作台续费服务愿意评估本期实施方案']];
  const won = ['won', '销售工作台成交订单已核验', 'manual'];
  const result = project([...full, won, ...renew], { groups: [{ name: workbenchProduct, entries: [...full, won] },
    { name: '销售工作台续费服务', entries: renew }] });
  assert.equal(itemFor(result).restriction.status, 'won');
  assert.equal(itemFor(result, '销售工作台续费服务').candidate.grade, 'A');
});
test('G37 人工 C 及旧系统 C 可看差异，来源不会被自动覆盖', () => {
  for (const customer of [{ ...lead, grade: 'C', cReason: '暂无意向' }, lead]) {
    const result = project(initialPurchaseMessages, { customer, old: { automatic: { grade: 'C', reason: '待了解' } } });
    const preview = purchaseRepairPreview(result);
    assert.equal(preview.legacy.grade, 'C');
    assert.equal(preview.items[0].grade, 'A');
    assert.equal(preview.legacy.locked, customer.grade === 'C');
  }
});
test('G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库', () => {
  const result = project(full);
  assert.equal(result.active.candidate.quality, '依据很充分');
  assert.deepEqual(result.active.candidate.satisfied.map(item => item.kind).sort(),
    ['buy','decision','fit','funds','planAccepted','quoteAccepted']);
  const evidence = source([['interest', '销售工作台想看看'], ['interest', '销售工作台想看看']]);
  const raw = responsesFor({ messages: evidence }, [{ name: workbenchProduct, entries: [['interest', evidence[0].text]] }]);
  raw[0].signals.push(raw[0].signals[0]);
  assert.equal(collectPurchaseEvidence(raw, evidence)[0].proofs.length, 1);
  assert.equal(grade(project(evidence.map(row => ['interest', row.text]))), null);
  const sellers = completePurchaseMessages.slice(0, 2);
  const clauses = [initialPurchaseMessages[0], ...completePurchaseMessages.slice(2)];
  const grouped = [...sellers, ['customer', clauses.map(entry => entry[1]).join('；')]];
  const combined = project(grouped, { revise(raw, rows) {
    raw.push({ name: workbenchProduct, ref: 'M3', quote: clauses[0][1],
      signals: [...sellers.map(([kind, quote], index) => ({ kind, quote, ref: rows[index].ref })),
        ...clauses.map(([kind, quote, , basis]) => ({ kind, quote, ref: 'M3',
          ...(basis && { basisRef: basis === 'plan' ? 'M1' : 'M2' }) }))] });
  } });
  assert.equal(grade(combined), 'S');
  assert.equal(new Set(combined.active.candidate.satisfied.map(row => row.proof.evidence.id)).size, 1);
});

function fixture(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'purchase-acceptance-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return createPortraitAcceptance(folder, { purchaseItems: defaultPurchaseResponse, ...options });
}
async function ingest(env, rows) {
  const result = await env.ingest(rows);
  assert.equal(result.status, 200, await result.clone().text());
}
const inputRows = () => [...historicalChats().slice(0, 128), ...samplePurchaseChats(initialPurchaseMessages, 128)];
const actionFor = (env, item, properties) => env.daily({ id: env.lead.id, purchaseId: item.id, version: item.version, ...properties });
test('已入档的明确产品需求可补出 B 建议，模型漏提事项、约电话都不影响正式等级', async t => {
  const env = fixture(t, { purchaseItems: () => [] });
  const request = '我想要做一个销售工作台给内部使用';
  await ingest(env, [
    sampleChat(0, '你好'), sampleChat(1, request),
    sampleChat(2, '您希望工作台主要实现哪些功能？', 'outgoing'),
    sampleChat(3, '什么时间方便'), sampleChat(4, '我们电话沟通'),
  ]);
  await env.analysis.analyze(env.lead);
  const store = 'sales-grade-suggestions.json';
  const snapshot = env.storage.readFile(store);
  assert.deepEqual(snapshot[env.lead.id].purchases.items, []);
  const calls = env.calls.length;
  const response = await env.chat();
  assert.equal(response.status, 200);
  const current = (await response.json()).active.purchaseRating.active;
  assert.equal(current.name, '销售工作台');
  assert.equal(current.candidate.grade, 'B');
  assert.equal(current.candidate.status, 'ready');
  assert.equal(current.effective, null);
  assert.ok(current.candidate.evidence.some(proof => proof.quote === request));
  assert.equal(env.calls.length, calls);
  assert.deepEqual(env.storage.readFile(store), snapshot);

  await ingest(env, [sampleChat(5, '销售工作台不需要了')]);
  await env.analysis.analyze(env.lead);
  assert.equal(env.analysis.rating(env.lead).active, null);
});

test('条件、泛称、了解或只提电话不触发档案评级补充', async t => {
  const env = fixture(t, { purchaseItems: () => [] });
  await ingest(env, ['如果合适我想做一个销售工作台', '我想要做一个系统', '我想先了解一下销售工作台', '我们电话沟通']
    .map((text, index) => sampleChat(index, text)));
  await env.analysis.analyze(env.lead);
  assert.equal(env.analysis.rating(env.lead).status, 'undecided');
});

test('G32—G36 真实本地接口共享模型调用、保护人工值、拒绝旧采用并对齐飞书预览及待办', async t => {
  const env = fixture(t);
  await ingest(env, inputRows());
  const unrun = env.analysis.rating(env.lead);
  assert.equal(unrun.status, 'undecided');
  const [first, repeat] = await Promise.all([env.analysis.analyze(env.lead), env.analysis.analyze(env.lead)]);
  assert.equal(first.id, repeat.id);
  const calls = env.calls.length;
  const suggestion = await env.daily({ action: 'grade-suggest', date: '2026-11-24' });
  assert.equal(suggestion.status, 200, await suggestion.clone().text());
  assert.equal(env.calls.length, calls);
  let item = env.analysis.rating(env.lead).active;
  assert.equal(item.candidate.grade, 'A');
  assert.equal(item.fields.budget.value, '5万');
  assert.equal((await actionFor(env, item, { action: 'purchase-decision', mode: 'adopt' })).status, 200);
  assert.deepEqual([env.lead.events[0].type, env.lead.events[0].actor, env.lead.events[0].actorId],
    ['purchase-grade', env.lead.owner.name, env.lead.owner.id]);
  item = env.analysis.rating(env.lead).active;
  assert.equal(item.effective.source, 'adopted');
  assert.equal(env.ai.view().stats.grade.agreed, 1);
  const edit = (item, value, mode = 'manual') => actionFor(env, item, { action: 'purchase-fact', field: 'budget', mode, value });
  assert.equal((await edit(item, '2万')).status, 200);
  assert.deepEqual([env.lead.events[0].type, env.lead.events[0].actor, env.lead.events[0].actorId],
    ['purchase-fact', env.lead.owner.name, env.lead.owner.id]);
  const revised = await env.analysis.analyze(env.lead);
  assert.equal(revised.portrait.budget, '2万');
  assert.equal(env.calls.at(-1).customerContext.purchases[0].fields.budget.value, '2万');
  let view = env.master.view(env.lead);
  assert.match(view.portrait, /预算｜2万/);
  assert.equal(view.dossier.fields.budget.value, '2万');
  item = env.analysis.rating(env.lead).active;
  assert.equal((await edit(item, '')).status, 200);
  await env.analysis.analyze(env.lead);
  assert.equal(env.calls.at(-1).customerContext.purchases[0].fields.budget.state, 'cleared');
  assert.match(env.master.view(env.lead).portrait, /已人工清空/);
  await ingest(env, samplePurchaseChats(completePurchaseMessages, 131));
  assert.equal(env.analysis.rating(env.lead).status, 'review');
  assert.equal((await actionFor(env, item, { action: 'purchase-decision', mode: 'adopt' })).status, 409);
  await env.analysis.analyze(env.lead);
  item = env.analysis.rating(env.lead).active;
  assert.equal(item.candidate.grade, 'S');
  assert.equal(item.fields.budget.state, 'cleared');
  assert.equal((await actionFor(env, item, { action: 'purchase-decision', mode: 'clear' })).status, 200);
  await env.analysis.analyze(env.lead);
  item = env.analysis.rating(env.lead).active;
  assert.equal(item.effective.cleared, true);
  assert.equal(item.candidate.grade, 'S');
  assert.equal((await actionFor(env, item, { action: 'purchase-decision', mode: 'restore' })).status, 200);
  item = env.analysis.rating(env.lead).active;
  assert.equal(item.effective, null);
  assert.equal((await actionFor(env, item, { action: 'purchase-decision', mode: 'manual', grade: 'B', reason: '人工核对' })).status, 200);
  item = env.analysis.rating(env.lead).active;
  assert.equal(item.effective.grade, 'B');
  assert.equal(item.candidate.grade, 'S');
  await ingest(env, samplePurchaseChats(revisedQuote, 138));
  assert.equal((await actionFor(env, item, { action: 'purchase-decision', mode: 'adopt' })).status, 409);
  await env.analysis.analyze(env.lead);
  assert.equal(env.analysis.rating(env.lead).active.review, true);
  assert.equal(env.analysis.rating(env.lead).active.effective.grade, 'B');
  await ingest(env, samplePurchaseChats(stopped, 139));
  await env.analysis.analyze(env.lead);
  const current = env.analysis.rating(env.lead);
  assert.equal(current.active.restriction.status, 'stopped');
  env.overwriteLead({ nextAt: '2026-11-24', nextStep: '旧的主动计划' });
  const daily = makeDailyReport([env.lead], [env.lead.owner], '2026-11-24T20:00:00+08:00', undefined, undefined, env.analysis.rating);
  assert.equal(daily.pending.length, 0);
  view = env.master.view(env.lead);
  assert.equal(view.nextAt, null);
  assert.match(view.portrait, /停止联系/);
  assert.equal(env.writes, 0);
});
test('G25 勿扰后客户发“你好”和具体问题都返回 409，不调用回复模型', async t => {
  let calls = 0;
  const env = fixture(t, { generateChat: async () => { calls++; return { draft: '可以提供。' }; } });
  const hello = sampleChat(140, '你好');
  const question = sampleChat(141, '请问销售工作台能提供结构说明吗？');
  await ingest(env, [...inputRows(), ...samplePurchaseChats(stopped, 139), hello, question]);
  await env.analysis.analyze(env.lead);
  for (const messageId of [hello.id, question.id, undefined]) {
    const reply = await env.chat({ action: 'reply', messageId });
    assert.equal(reply.status, 409);
    assert.deepEqual(await reply.json(), { code: 'CONTACT_RESTRICTED', error: '客户已设勿扰，不出回复草稿，请自己回复' });
  }
  assert.equal(calls, 0);
  assert.equal(env.analysis.rating(env.lead).canFollow, false);
});
test('G25 单独设置 CRM 勿扰也不生成回复', async t => {
  const env = fixture(t, { lead: { crmV2: { contactRestricted: true } } });
  await ingest(env, [sampleChat(1, '请问有什么资料？')]);
  const reply = await env.chat({ action: 'reply' });
  assert.equal(reply.status, 409);
  assert.equal((await reply.json()).code, 'CONTACT_RESTRICTED');
});
test('G25 仅 C 级或暂停的客户仍可针对新来信生成回复', async t => {
  for (const signal of [['low', '销售工作台今年不买明年再考虑'], ['pause', '销售工作台先暂停']]) {
    const entries = [initialPurchaseMessages[0], signal];
    const env = fixture(t, { purchaseItems: input => responsesFor(input, [{ name: workbenchProduct, entries }]) });
    await ingest(env, [...samplePurchaseChats(entries), sampleChat(2, '能说明一下具体功能吗？')]);
    await env.analysis.analyze(env.lead);
    const rating = env.analysis.rating(env.lead);
    assert.equal(rating.canProactiveOutreach, false);
    assert.equal((await env.chat({ action: 'reply' })).status, 200);
  }
});
test('G25 回复生成期间才设置勿扰，也不落库这次草稿', async t => {
  const env = fixture(t, { generateChat: async () => {
    env.overwriteLead({ crmV2: { contactRestricted: true } });
    return { draft: '我可以先发您一份资料。' };
  } });
  await ingest(env, [sampleChat(1, '请问有什么资料？')]);
  const reply = await env.chat({ action: 'reply' });
  assert.equal(reply.status, 409);
  assert.equal((await reply.json()).code, 'CONTACT_RESTRICTED');
  env.overwriteLead({ crmV2: { contactRestricted: false } });
  assert.deepEqual((await (await env.chat()).json()).active.replyHistory, []);
});
test('G25 勿扰保留主管复盘和画像事实，隐藏旧回复，不提供示范回复或主动话术', async t => {
  const env = fixture(t, { nextAction: '我明天发您一份资料。' });
  await ingest(env, inputRows());
  assert.equal((await env.chat({ action: 'reply' })).status, 200);
  env.overwriteLead({ crmV2: { contactRestricted: true } });
  const portrait = await env.analysis.analyze(env.lead);
  assert.deepEqual(portrait.talkingPoints, []);
  assert.deepEqual(portrait.portrait.talkingPoints, []);
  assert.doesNotMatch(portrait.nextAction, /致电|约好下一步/);
  const response = await env.chat({ action: 'review' }, 'manager');
  assert.equal(response.status, 200);
  const { active } = await response.json();
  assert.deepEqual(active.replyHistory, []);
  const review = active.reviewHistory[0];
  assert.equal(review.summary, '客户需要看资料');
  assert.equal(review.draft, '');
  assert.equal(review.approach, '');
  assert.doesNotMatch(active.purchaseRating.active.candidate.nextAction, /约好下一步/);
});
test('G34 quote changes in the middle of a model call reject the older result', async t => {
  let hold, release;
  const started = new Promise(resolve => { hold = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  let paused = false;
  const env = fixture(t, { async portrait() { if (!paused) { paused = true; hold(); await blocked; } } });
  await ingest(env, [...inputRows(), ...samplePurchaseChats(completePurchaseMessages, 131)]);
  const first = env.analysis.analyze(env.lead);
  await started;
  await ingest(env, samplePurchaseChats(revisedQuote, 138));
  release();
  await assert.rejects(first, { status: 409 });
  assert.equal(env.analysis.rating(env.lead).status, 'undecided');
  await env.analysis.analyze(env.lead);
  assert.equal(env.analysis.rating(env.lead).active.candidate.grade, 'A');
});
test('G35 分析失败与无数据及待复核不同', async t => {
  const env = fixture(t, { purchaseItems() { throw new Error('故障夹具'); } });
  await ingest(env, inputRows());
  assert.equal(env.analysis.rating(env.lead).status, 'undecided');
  await assert.rejects(env.analysis.analyze(env.lead), { status: 502 });
  assert.equal(env.analysis.rating(env.lead).status, 'failed');
});
test('勿扰判定：CRM 勿扰或停止联系即拦截，客户事后明确许可再联系则放开', () => {
  const lead = { crmV2: {} };
  const allowance = { channel: '电话', day: '2026-12-20' };
  assert.equal(isContactRestricted({ crmV2: { contactRestricted: true } }, null), true);
  assert.equal(isContactRestricted(lead, { globalStop: { kind: 'stop' }, active: null }), true);
  assert.equal(isContactRestricted(lead, { active: { restriction: { status: 'stopped', allowance: null } } }), true);
  assert.equal(isContactRestricted(lead, { globalStop: { kind: 'stop' }, active: { restriction: { status: 'stopped', allowance } } }), false);
  assert.equal(isContactRestricted({ crmV2: { contactRestricted: true } }, { active: { restriction: { status: 'stopped', allowance } } }), true);
  assert.equal(isContactRestricted(lead, { active: { restriction: { status: 'paused' } } }), false);
});
