import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { applyChatDecay, chatGradeInstructions, createChatGrading, gradeConversation, manualChatGrade, validateChatGrade } from '../sales-inbox/chat-grading.mjs';

const day = 86400000;
const base = Date.parse('2026-12-10T12:00:00+08:00');
const iso = at => new Date(at).toISOString();
const say = (id, text, at, direction = 'incoming') => ({ id, text, direction, at: iso(at) });

test('the standard is chat-only and never mentions the knowledge base or products', () => {
  assert.doesNotMatch(chatGradeInstructions, /知识库|产品列表|私董会|入企定制|经营实操课/);
  for (const grade of ['S 即将成交', 'A 高意向', 'B 有兴趣待培养', 'C 低意向或无效']) assert.match(chatGradeInstructions, new RegExp(grade));
});

test('the AI answer must quote the customer for S, A and B', () => {
  const conversation = gradeConversation([say('1', '我们机构招生跟不上，你们怎么帮？多少钱？', base), say('2', '可以先看方案', base + 1, 'outgoing')]);
  assert.deepEqual(conversation.map(row => [row.ref, row.from]), [['M1', '客户'], ['M2', '销售']]);
  assert.equal(validateChatGrade({ grade: 'X' }, conversation), null);
  assert.equal(validateChatGrade({ grade: 'A', reason: '问了价格', evidence: [] }, conversation), null, 'no quote');
  assert.equal(validateChatGrade({ grade: 'A', evidence: [{ ref: 'M2', quote: '可以先看方案' }] }, conversation), null, 'sales words do not count');
  const ok = validateChatGrade({ grade: 'a', reason: '说了需求并问价格', evidence: [{ ref: 'M1', quote: '编造的话' }] }, conversation);
  assert.equal(ok.grade, 'A');
  assert.equal(ok.evidence[0].quote, '我们机构招生跟不上，你们怎么帮？多少钱？', 'an invented quote falls back to what the customer really said');
  assert.equal(validateChatGrade({ grade: 'C', evidence: [] }, conversation).grade, 'C');
});

test('silence lowers the grade by fixed days', () => {
  assert.deepEqual(applyChatDecay('S', iso(base - 8 * day), base).grade, 'A');
  assert.deepEqual(applyChatDecay('A', iso(base - 8 * day), base).grade, 'B');
  assert.deepEqual(applyChatDecay('A', iso(base - 7 * day), base).grade, 'A');
  assert.deepEqual(applyChatDecay('B', iso(base - 15 * day), base).grade, 'C');
  assert.deepEqual(applyChatDecay('B', iso(base - 10 * day), base).grade, 'B');
  assert.match(applyChatDecay('S', iso(base - 9 * day), base).decayed, /9 天没回，降一级/);
});

test('a manual grade wins until the customer says something new', () => {
  const lead = { events: [{ type: 'grade', decision: 'manual', toGrade: 'B', gradeReason: '主管核实还在比较', at: iso(base) }] };
  assert.deepEqual(manualChatGrade(lead, iso(base - day)), { grade: 'B', reason: '主管核实还在比较', at: iso(base) });
  assert.equal(manualChatGrade(lead, iso(base + day)), null);
  assert.equal(manualChatGrade({ events: [{ type: 'purchase-grade', mode: 'manual', grade: 'S', at: iso(base) }] }, null).grade, 'S');
});

test('grading runs on chats only: pending, silent, small talk, AI with quotes, history, decay and manual override', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-grading-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = base;
  const leads = [
    { id: 'new', enteredAt: iso(base - day), events: [] },
    { id: 'silent', enteredAt: iso(base - 4 * day), events: [] },
    { id: 'hello', enteredAt: iso(base - day), events: [] },
    { id: 'real', enteredAt: iso(base - 2 * day), events: [] },
  ];
  const chats = { new: [say('n1', '您好，我是顾问', base - day, 'outgoing')], silent: [], hello: [say('h1', '你好', base - day), say('h2', '好的👍', base - day + 1)],
    real: [say('r1', '我们是做少儿编程的机构，招生跟不上', base - day), say('r2', '你们方案大概多少钱？', base - day + 60000)] };
  const calls = [];
  let answer = { grade: 'A', reason: '说了具体需求并问了价格', evidence: [{ ref: 'M2', quote: '方案大概多少钱' }] };
  const grading = createChatGrading({ storage: initializeWorkbench(dir), load: () => leads, readMessages: lead => chats[lead.id] || [], now: () => now, logger: {},
    async generate(input) { calls.push(input); return { result: answer, model: 'fixture' }; } });
  assert.equal(grading.view(leads[3]).grade, '待评估');
  await grading.tick();
  assert.deepEqual(leads.map(lead => grading.view(lead).grade), ['待回复', 'C', 'C', 'A']);
  assert.equal(calls.length, 1, 'only the real conversation goes to the model');
  assert.equal(grading.view(leads[1]).source, '规则');
  assert.match(grading.view(leads[2]).reason, /寒暄/);
  assert.match(grading.view(leads[3]).reason, /说了具体需求并问了价格；客户说「方案大概多少钱」/);

  chats.real.push(say('r3', '这周能报名吗？怎么付款', base + 60000));
  answer = { grade: 'S', reason: '问了怎么付款', evidence: [{ ref: 'M3', quote: '怎么付款' }] };
  now += 6 * 60000;
  await grading.tick();
  assert.equal(grading.view(leads[3]).grade, 'S');
  assert.match(grading.view(leads[3]).change, /^A → S（12月10日，问了怎么付款）$/);

  now += 9 * day;
  assert.equal(grading.view(leads[3]).grade, 'A', 'nine silent days lower S to A');
  leads[3].events = [{ type: 'grade', decision: 'manual', toGrade: 'B', gradeReason: '暂缓', at: iso(now) }];
  assert.deepEqual([grading.view(leads[3]).grade, grading.view(leads[3]).source], ['B', '人工']);
});

function retryFixture(t, generate) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-grading-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lead = { id: 'x', enteredAt: iso(base), events: [] };
  const chats = [say('1', '你们课程怎么收费？', base)];
  let clock = base, calls = 0;
  const grading = createChatGrading({ storage: initializeWorkbench(dir), load: () => [lead], readMessages: () => chats,
    now: () => clock, scanEvery: 0, logger: {}, generate: () => generate(++calls) });
  return { grading, lead, chats, calls: () => calls, tick(ms = 0) { clock += ms; return grading.tick(); } };
}

test('quota and network failures back off to six hours then grade the same chat', async t => {
  const f = retryFixture(t, n => {
    if (n <= 5) throw Error(n === 1 ? 'quota' : 'network');
    return { result: { grade: 'A', evidence: [{ ref: 'M1' }] } };
  });
  await f.tick();
  for (const [index, delay] of [10, 30, 120, 360, 360].entries()) {
    assert.equal(f.grading.records.get('x').attempts, index + 1);
    await f.tick(delay * 60000 - 1);
    assert.equal(f.calls(), index + 1);
    await f.tick(1);
  }
  assert.equal(f.grading.view(f.lead).grade, 'A');
  assert.equal(f.grading.records.get('x').retryAt, null);
});

test('invalid output retries three times at 24h intervals and shows a reason until the chat changes', async t => {
  const f = retryFixture(t, () => ({ result: { grade: 'A', evidence: [] } }));
  await f.tick();
  for (let i = 1; i <= 3; i++) {
    await f.tick(day - 1);
    assert.equal(f.calls(), i);
    await f.tick(1);
  }
  await f.tick(7 * day);
  assert.equal(f.calls(), 4);
  assert.match(f.grading.view(f.lead).reason, /未返回有效评级/);
  f.chats.push(say('2', '下周可以约时间聊方案', base + 1));
  await f.tick();
  assert.equal(f.calls(), 5);
  assert.equal(f.grading.records.get('x').invalidAttempts, 1);
});

test('an old failed signature without a terminal reason becomes eligible after upgrade', async t => {
  const f = retryFixture(t, () => ({ result: { grade: 'B', evidence: [{ ref: 'M1' }] } }));
  f.grading.scan();
  const old = f.grading.records.get('x');
  f.grading.records.set('x', { signature: old.signature, failedSignature: old.signature, customerCount: 1 });
  await f.tick();
  assert.equal(f.grading.view(f.lead).grade, 'B');
});

test('NO_MODEL leaves attempts untouched and the next scan can grade', async t => {
  const f = retryFixture(t, n => {
    if (n === 1) throw Object.assign(Error(), { code: 'NO_MODEL' });
    return { result: { grade: 'B', evidence: [{ ref: 'M1' }] } };
  });
  await f.tick();
  assert.equal(f.grading.records.get('x').attempts, 0);
  assert.equal(f.grading.records.get('x').retryAt, null);
  await f.tick();
  assert.equal(f.grading.view(f.lead).grade, 'B');
});

test('the customer table takes the chat grade, basis, source, time and change, and skips missing columns', async t => {
  const { createAiTableFill } = await import('../sales-inbox/ai-table-fill.mjs');
  const folder = mkdtempSync(join(tmpdir(), 'chat-grading-table-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const written = [];
  const columns = ['客户编号', '客户', '负责销售', '等级', '评级依据', '评级来源', '等级变化'];
  const app = { async authorized(path, options) {
    if (path.includes('/fields?')) return { data: { items: columns.map(field_name => ({ field_name })), has_more: false } };
    if (path.includes('/records/search?')) return { data: { items: [], has_more: false } };
    written.push(...options.payload.records);
    return { data: { records: options.payload.records.map((row, i) => ({ record_id: 'rec' + i, fields: row.fields })) } };
  } };
  const lead = { id: 'C-1', name: '客户', owner: { id: 'P-1', name: '甲' }, enteredAt: iso(base - day) };
  const view = { grade: 'S', source: 'AI', reason: '问了怎么付款；客户说「怎么付款」（12月10日）', at: iso(base), change: 'A → S（12月10日，问了怎么付款）' };
  const service = createAiTableFill({ folder, load: () => [lead], feishu: () => app, hasModel: () => false, now: () => base,
    analysis: { latest: () => null }, gradeView: () => view, readMessages: () => [say('1', '怎么付款', base)],
    dateFor: () => '2026-12-10', timezoneClock: () => '19:00', logger: {}, settings: () => ({ base: 'b', table: 't', at: '19:00' }) });
  await service.basics();
  assert.equal(written[0].fields.等级, 'S', 'new rows already carry the chat grade');
  written.length = 0;
  await service.run({ reason: 'test' });
  const fields = written.find(row => row.fields.评级依据)?.fields;
  assert.ok(fields, JSON.stringify(written));
  assert.deepEqual([fields.等级, fields.评级来源, fields.等级变化], ['S', 'AI 评定', 'A → S（12月10日，问了怎么付款）']);
  assert.match(fields.评级依据, /客户说「怎么付款」/);
  assert.equal('评级时间' in fields, false, 'a column the table lacks is skipped');
});

test('customers whose salesperson has not collected chats yet stay 待评估 instead of becoming C after 3 days', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-grading-no-collector-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const oldLead = { id: 'C-uncollected', name: '未采集客户', owner: { id: 'P-uncollected' }, enteredAt: iso(base - 10 * day) };
  const collectedLead = { id: 'C-collected', name: '已采集未回客户', owner: { id: 'P-collected' }, enteredAt: iso(base - 10 * day) };
  const grading = createChatGrading({
    storage: initializeWorkbench(dir),
    load: () => [oldLead, collectedLead],
    readMessages: () => [],
    hasChats: lead => lead.owner?.id === 'P-collected',
    now: () => base,
    logger: {},
    generate: async () => { throw new Error('should not call model without customer messages'); },
  });
  await grading.tick();
  assert.equal(grading.view(oldLead).grade, '待评估');
  assert.match(grading.view(oldLead).reason, /尚未采集/);
  assert.equal(grading.view(collectedLead).grade, 'C');
});
