import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { chatGradeInstructions, createChatGrading, gradeConversation, manualChatGrade, onlySmallTalk, validateChatGrade } from '../sales-inbox/chat-grading.mjs';

const day = 86400000;
const base = Date.parse('2026-12-10T12:00:00+08:00');
const iso = at => new Date(at).toISOString();
const say = (id, text, at, direction = 'incoming') => ({ id, text, direction, source: 'screenshot_vlm', at: iso(at) });

test('the standard is chat-only and never mentions the knowledge base or products', () => {
  assert.doesNotMatch(chatGradeInstructions, /知识库|产品列表|私董会|入企定制|经营实操课/);
  for (const grade of ['S 即将成交', 'A 高意向', 'B 有兴趣待培养', 'C 低意向或无效']) assert.match(chatGradeInstructions, new RegExp(grade));
});

test('the AI answer must quote the customer for S, A and B', () => {
  const conversation = gradeConversation([say('1', '我们机构招生跟不上，你们怎么帮？多少钱？', base), say('2', '可以先看方案', base + 1, 'outgoing')]);
  assert.deepEqual(conversation.map(row => [row.ref, row.from]), [['M1', '客户'], ['M2', '销售']]);
  assert.equal(validateChatGrade({ identity: 'single_owner', scale: 'single', grade: 'X' }, conversation), null);
  assert.equal(validateChatGrade({ identity: 'single_owner', scale: 'single', grade: 'A', reason: '问了价格', evidence: [] }, conversation), null, 'no quote');
  assert.equal(validateChatGrade({ identity: 'single_owner', scale: 'single', grade: 'A', evidence: [{ ref: 'M2', quote: '可以先看方案' }] }, conversation), null, 'sales words do not count');
  assert.equal(validateChatGrade({ identity: 'single_owner', scale: 'single', grade: 'A', evidence: [{ ref: 'M1', quote: '编造的话' }] }, conversation), null);
  const ok = validateChatGrade({ identity: 'single_owner', scale: 'single', grade: 'a', evidence: [{ ref: 'M1', quote: '多少钱' }] }, conversation);
  assert.equal(ok.grade, 'A');
  assert.equal(ok.evidence[0].quote, '多少钱');
  assert.equal(validateChatGrade({ identity: 'single_owner', scale: 'single', grade: 'C', evidence: [] }, conversation).grade, 'C');
});

test('a manual grade remains binding when the customer says something new', () => {
  const lead = { events: [{ type: 'grade', decision: 'manual', toGrade: 'B', gradeReason: '主管核实还在比较', at: iso(base) }] };
  assert.deepEqual(manualChatGrade(lead, iso(base - day)), { grade: 'B', reason: '主管核实还在比较', at: iso(base) });
  assert.equal(manualChatGrade(lead, iso(base + day)).grade, 'B');
  assert.equal(manualChatGrade({ events: [{ type: 'purchase-grade', mode: 'manual', grade: 'S', at: iso(base) }] }, null), null);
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
  const chats = { new: [say('n1', '您好，我是顾问', base - day, 'outgoing')], silent: [say('s1', '您好', base - 4 * day, 'outgoing')], hello: [say('h1', '你好', base - day), say('h2', '收到👍', base - day + 1)],
    real: [say('r1', '我们是做少儿编程的机构，招生跟不上', base - day), say('r2', '你们方案大概多少钱？', base - day + 60000)] };
  const calls = [];
  let answer = { identity: 'single_owner', scale: 'single', grade: 'A', reason: '说了具体需求并问了价格', evidence: [{ ref: 'M2', quote: '方案大概多少钱' }] };
  const grading = createChatGrading({ storage: initializeWorkbench(dir), load: () => leads, readMessages: lead => chats[lead.id] || [], now: () => now, logger: {},
    async generate(input) { calls.push(input); return { result: answer, model: 'fixture' }; } });
  assert.equal(grading.view(leads[3]).grade, '待评估');
  await grading.tick();
  assert.deepEqual(leads.map(lead => grading.view(lead).grade), ['待评估', '待评估', 'C', 'A']);
  assert.equal(calls.length, 1, 'only the real conversation goes to the model');
  assert.equal(grading.view(leads[1]).source, '');
  assert.match(grading.view(leads[2]).reason, /寒暄/);
  assert.match(grading.view(leads[3]).reason, /说了具体需求并问了价格；客户说「方案大概多少钱」/);

  chats.real.push(say('r3', '这周能报名吗？怎么付款', base + 60000));
  answer = { identity: 'single_owner', scale: 'single', grade: 'S', reason: '问了怎么付款', evidence: [{ ref: 'M3', quote: '怎么付款' }] };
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
    return { result: { identity: 'single_owner', scale: 'single', grade: 'A', evidence: [{ ref: 'M1', quote: '怎么收费' }] } };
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
  const f = retryFixture(t, () => ({ result: { identity: 'single_owner', scale: 'single', grade: 'A', evidence: [] } }));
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
  const f = retryFixture(t, () => ({ result: { identity: 'single_owner', scale: 'single', grade: 'B', evidence: [{ ref: 'M1', quote: '怎么收费' }] } }));
  f.grading.scan();
  const old = f.grading.records.get('x');
  f.grading.records.set('x', { signature: old.signature, failedSignature: old.signature, customerCount: 1 });
  await f.tick();
  assert.equal(f.grading.view(f.lead).grade, 'B');
});

test('NO_MODEL leaves attempts untouched and the next scan can grade', async t => {
  const f = retryFixture(t, n => {
    if (n === 1) throw Object.assign(Error(), { code: 'NO_MODEL' });
    return { result: { identity: 'single_owner', scale: 'single', grade: 'B', evidence: [{ ref: 'M1', quote: '怎么收费' }] } };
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
  const columns = ['客户编号', '客户', '负责销售', '等级', '评级依据', '评级来源', '等级变化', '状态理由'];
  const app = { async authorized(path, options) {
    if (path.includes('/fields?')) return { data: { items: columns.map(field_name => ({ field_name })), has_more: false } };
    if (path.includes('/records/search?')) return { data: { items: [], has_more: false } };
    written.push(...options.payload.records);
    return { data: { records: options.payload.records.map((row, i) => ({ record_id: 'rec' + i, fields: row.fields })) } };
  } };
  const lead = { id: 'C-1', name: '客户', owner: { id: 'P-1', name: '甲' }, enteredAt: iso(base - day) };
  const view = { grade: 'S', reviewDue: true, source: 'AI', reason: '问了怎么付款；客户说「怎么付款」（12月10日）', at: iso(base), change: 'A → S（12月10日，问了怎么付款）' };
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
  assert.match(fields.状态理由, /待复核/);
  written.length = 0;
  Object.assign(view, { grade: 'A', reviewDue: false, decayed: '连续 3 个工作日无新依据，S 自动降为 A' });
  await service.run({ reason: 'test' });
  assert.match(written.at(-1).fields.状态理由, /S 自动降为 A/);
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
    classificationOf: () => 'silent',
    now: () => base,
    logger: {},
    generate: async () => { throw new Error('should not call model without customer messages'); },
  });
  await grading.tick();
  assert.equal(grading.view(oldLead).grade, '待评估');
  assert.match(grading.view(oldLead).reason, /没有.*聊天记录/);
  assert.equal(grading.view(collectedLead).grade, '待评估');
});

test('agreement is substantive, and new customer evidence cannot overwrite a manual grade', async t => {
  for (const word of ['可以', '可以的', '好的', '好滴', '行', '没问题', 'ok', 'okay', '明白了', '明白', '知道了', '了解']) {
    assert.equal(onlySmallTalk([say('m', word, base)]), false, word);
  }
  const f = retryFixture(t, () => ({ result: { identity: 'single_owner', scale: 'single', grade: 'B', evidence: [{ ref: 'M1', quote: '怎么收费' }] } }));
  const manual = { type: 'grade', decision: 'manual', toGrade: 'S', at: iso(base + 1) };
  f.lead.events = [manual];
  f.chats.push(say('hello', '你好👍', base + 2));
  await f.tick();
  assert.equal(f.grading.view(f.lead).grade, 'S');
  assert.equal(f.calls(), 1);
  for (const decision of ['clear', 'restore']) {
    const latest = { type: 'grade', decision, at: iso(base + 3) };
    assert.equal(manualChatGrade({ events: [manual, latest] }), null);
  }
  f.chats.push(say('agreement', '可以的', base + 4));
  await f.tick();
  assert.equal(f.grading.view(f.lead).grade, 'S');
  assert.equal(f.calls(), 2);
});

test('phone-only evidence must identify the customer, stays redacted and can be revoked', async t => {
  const storage = initializeWorkbench(mkdtempSyncForTest(t));
  t.after(() => storage.close());
  const lead = { id: 'p', owner: { id: 'sales' } };
  const phone = { id: 'r', occurredAt: iso(base), state: 'ready', transcript: { text: '电话13812345678，可以付款' } };
  let calls = 0;
  const grading = createChatGrading({ storage, load: () => [lead], now: () => base, readMessages: () => [],
    readRecordings: () => [phone], scanEvery: 0, generate({ messages }) {
      calls++;
      assert.deepEqual(messages.map(m => m.ref), ['R2']);
      assert.doesNotMatch(JSON.stringify(messages), /13812345678|销售自述/);
      return { result: { identity: 'single_owner', scale: 'single', grade: 'S', evidence: [{ ref: 'R2', quote: '可以付款' }] } };
    } });
  await grading.tick();
  assert.equal(grading.view(lead).grade, '待评估');
  const signature = grading.records.get('p').signature;
  phone.transcript.segments = [{ speaker: '销售', text: '销售自述' }, { speaker: '客户', text: '可以付款，电话13812345678' }];
  await grading.tick();
  assert.notEqual(grading.records.get('p').signature, signature);
  assert.equal(calls, 1);
  assert.equal(grading.view(lead).grade, 'S');
  phone.revokedAt = iso(base);
  await grading.tick();
  assert.equal(grading.view(lead).grade, '待评估');
});

test('a verified employee with no evidence for this legacy lead never ages into C', async t => {
  const storage = initializeWorkbench(mkdtempSyncForTest(t));
  const lead = { id: 'legacy', enteredAt: iso(base - 30 * day) };
  let classification = '', until = base - 29 * day;
  const grading = createChatGrading({ storage, now: () => base, load: () => [lead], hasChats: () => true,
    classificationOf: () => classification, syncUntil: () => until, readMessages: () => [] });
  grading.scan();
  for (classification of ['', 'absent', 'claim', 'denied']) assert.equal(grading.view(lead).grade, '待评估');
  classification = 'silent';
  assert.equal(grading.view(lead).grade, '待评估');
  until = base;
  assert.equal(grading.view(lead).grade, '待评估');
  storage.close();
});

function mkdtempSyncForTest(t) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-grade-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('in-flight success and failure cannot overwrite changed chats or a reassigned lead', async t => {
  for (const change of ['message', 'owner', 'failed']) {
    let release;
    const f = retryFixture(t, () => new Promise(resolve => { release = resolve; }));
    f.lead.owner = { id: 'before' };
    const work = f.tick();
    if (change === 'owner') f.lead.owner.id = 'after';
    else f.chats.push(say('2', '我们要重新讨论', base + 1));
    release({ result: change === 'failed' ? {} : { grade: 'S', evidence: [{ ref: 'M1', quote: '怎么收费' }] } });
    await work;
    const record = f.grading.records.get(f.lead.id);
    assert.equal(record.grade, undefined);
    assert.equal(record.attempts, 0);
  }
});

test('two standalone callers share an in-flight grade and the request uses the dedicated model budget', async t => {
  const { generateStandaloneChatGrade } = await import('../sales-inbox/profile.mjs');
  let calls = 0, release;
  const storage = initializeWorkbench(mkdtempSyncForTest(t));
  const lead = { id: 'c', events: [] };
  const grading = createChatGrading({ storage, load: () => [lead], readMessages: () => [say('m', '怎么付款', base)], now: () => base,
    generate: input => generateStandaloneChatGrade(input, { apiKey: 'fixture', model: 'fixture', async fetchImpl(_url, init) {
      const body = JSON.parse(init.body);
      assert.equal(body.max_tokens, 1000);
      assert.equal(body.thinking.type, 'disabled');
      assert.ok(init.signal instanceof AbortSignal);
      calls++;
      await new Promise(resolve => { release = resolve; });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ identity: 'single_owner', scale: 'single', grade: 'S', evidence: [{ ref: 'M1', quote: '怎么付款' }] }) } }] });
    } }) });
  const first = grading.tick();
  const second = grading.gradeOne(lead);
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(grading.view(lead).grade, 'S');
  storage.close();
});

test('a newly ready call invalidates a cached silence decision before the next scan', t => {
  const storage = initializeWorkbench(mkdtempSyncForTest(t));
  const lead = { id: 'silent', enteredAt: iso(base - 10 * day) };
  const calls = [];
  const grading = createChatGrading({ storage, now: () => base, load: () => [lead], readMessages: () => [],
    classificationOf: () => 'silent', readRecordings: () => calls });
  grading.scan();
  assert.equal(grading.view(lead).grade, '待评估');
  calls.push({ id: 'new', occurredAt: iso(base), state: 'ready', transcript: { text: '想安排付款' } });
  assert.equal(grading.view(lead).grade, '待评估');
  storage.close();
});
