import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatGradeRules, chatSignature, createChatGrading, validateChatGrade } from '../sales-inbox/chat-grading.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createCrmCommand } from '../sales-inbox/modules/crm-v2/command.mjs';
import { gradeReview, isTopProspect, returnSignal } from '../sales-inbox/modules/crm-v2/grade-review.mjs';

const friday = '2026-12-04T10:00:00+08:00';
const monday = '2026-12-07T10:00:00+08:00';
const wednesday = '2026-12-09T10:00:00+08:00';
const ref = { ref: 'M1', quote: '怎么收费' };
const model = { grade: 'S', identity: 'chain_owner', scale: 'chain', evidence: [ref], reason: '机构老板问了价格' };
const conversation = [{ ...ref, from: '客户', text: '怎么收费？' }];
test('v2 校验身份、规模与客户原话', () => {
  assert.equal(chatGradeRules.version, 'chat-sabc-v2');
  for (const identity of ['parent', 'competitor', 'other']) {
    const result = validateChatGrade({ ...model, identity, evidence: [] }, conversation);
    assert.deepEqual([result.grade, result.nonTarget], ['C', true]);
  }
  assert.equal(validateChatGrade({ ...model, identity: 'teacher' }, conversation).grade, 'C');
  assert.equal(validateChatGrade({ ...model, grade: 'B' }, conversation).grade, 'B');
  assert.equal(validateChatGrade(model, conversation).scale, 'chain');
  for (const grade of ['S','A','B']) {
    for (const from of ['销售','未知','通话记录']) assert.equal(validateChatGrade({ ...model, grade }, [{ ...conversation[0], from }]), null);
    for (const quote of ['', '销售推测']) assert.equal(validateChatGrade({ ...model, grade, evidence: [{ ...ref, quote }] }, conversation), null);
  }
  assert.equal(isTopProspect({ grade: 'S', nonTarget: true }), false);
});

function fixture(t, crm = {}, existing = []) {
  const dir = mkdtempSync(join(tmpdir(), 'sabc-v2-'));
  const storage = initializeWorkbench(dir);
  t.after(() => { storage.close(); rmSync(dir, { recursive: true, force: true }); });
  let clock = Date.parse(friday), available = true, calls = 0, result = model;
  const now = () => clock;
  const messages = [...existing], recordings = [];
  const id = 'fixture';
  storage.insertCustomer({ id, owner: { id: 'sales' }, events: [], crmV2: { stage: 'contacting', sabcGrade: 'pending', ...crm } });
  const row = () => storage.getCustomer(id);
  const lead = () => row().body;
  const grading = createChatGrading({ storage, now, scanEvery: 0, load: () => [lead()], getLead: lead,
    readMessages: () => messages, readRecordings: () => recordings, hasModel: () => available,
    generate: () => { calls++; return { result }; } });
  const command = createCrmCommand({ storage, now });
  const input = () => ({ id, expectedVersion: row().version, actor: { id: 'sales', name: '本人' } });
  function message(direction = 'incoming', text = '怎么收费？', source = 'screenshot_vlm') {
    messages.push({ id: 's' + messages.length, direction, text, at: new Date(clock++).toISOString(), source });
  }
  return { grading, messages, message, recordings, id, lead, input, command, calls: () => calls,
    move: at => { clock = Date.parse(at); }, available: value => { available = value; }, answer: value => { result = value; } };
}

test('复核跨周末，S/A 第二个工作日只降一次并记录原因，B 满七天降 C', async t => {
  for (const [start, lower] of [['S','A'],['A','B']]) {
    const f = fixture(t, { sabcGrade: start, gradeSource: 'manual', gradeReviewAt: friday });
    f.move('2026-12-06T10:00:00+08:00');
    assert.equal(f.grading.view(f.lead()).reviewDue, false);
    f.move(monday);
    assert.equal(f.grading.view(f.lead()).reviewDue, true);
    f.move('2026-12-08T10:00:00+08:00');
    assert.equal(f.grading.view(f.lead()).grade, lower);
    await f.grading.tick();
    await f.grading.tick();
    assert.equal(f.lead().crmV2.sabcGrade, lower);
    assert.equal(f.lead().crmV2.gradeSource, 'manual');
    assert.equal(f.lead().events.length, 1);
    assert.match(f.lead().events[0].text, /2 个工作日/);
    assert.equal(f.grading.view(f.lead()).autoDowngraded, true);
  }
  const b = { sabcGrade: 'B', gradeReviewAt: friday };
  assert.equal(gradeReview(b, Date.parse(friday) + 7 * 86400000 - 1).grade, 'B');
  assert.equal(gradeReview(b, Date.parse(friday) + 7 * 86400000).grade, 'C');
  for (const stage of ['won','sleeping','lost']) assert.equal(gradeReview({ ...b, stage, sabcGrade: 'S' }, wednesday).grade, 'S');
});

test('确认不变、新截图客户发言、新录音重置复核，历史、销售单边和补记不重置', async t => {
  const f = fixture(t, { sabcGrade: 'A', gradeSource: 'manual', gradeReviewAt: friday });
  f.available(false);
  f.grading.scan();
  f.move(monday);
  f.message('outgoing');
  f.message('incoming', '我想报课', 'manual');
  f.message('incoming', '历史聊天', 'archive');
  f.grading.scan();
  assert.equal(f.grading.view(f.lead()).reviewDue, true);
  f.command.confirmGrade(f.input());
  assert.equal(f.lead().events[0].type, 'grade-confirmed');
  assert.equal(f.grading.view(f.lead()).reviewDue, false);
  f.move('2026-12-08T10:00:00+08:00');
  f.message();
  f.grading.scan();
  assert.equal(f.grading.view(f.lead()).reviewDue, false);
  f.move(wednesday);
  assert.equal(f.grading.view(f.lead()).reviewDue, true);
  f.recordings.push({ id: 'call', state: 'ready', occurredAt: friday, uploadedAt: wednesday,
    transcript: { segments: [{ speaker: '客户', text: '我在咨询课程' }] } });
  await f.grading.tick();
  assert.equal(f.grading.view(f.lead()).reviewDue, false);
  assert.equal(f.grading.view(f.lead()).grade, 'A');
  assert.equal(f.calls(), 0);
});

test('人工等级在暂停时可改，恢复后只产生等级建议；采纳或忽略不覆盖阶段建议', async t => {
  for (const decision of ['accept','dismiss']) {
    const stage = { type: 'sleeping', signature: 'stage-1' };
    const f = fixture(t, { aiPendingSuggestion: stage });
    f.available(false);
    f.command.apply({ ...f.input(), patch: { sabcGrade: 'B' } });
    f.grading.scan();
    f.move(monday);
    f.message();
    await f.grading.tick();
    assert.equal(f.calls(), 0);
    f.available(true);
    await f.grading.tick();
    const crm = f.lead().crmV2;
    assert.equal(crm.sabcGrade, 'B');
    assert.equal(crm.gradeSuggestion.grade, 'S');
    f.command.resolveSuggestion({ ...f.input(), signature: crm.gradeSuggestion.signature, decision });
    await f.grading.tick();
    assert.equal(f.lead().crmV2.sabcGrade, decision === 'accept' ? 'S' : 'B');
    assert.equal(f.lead().crmV2.gradeSuggestion, null);
    assert.deepEqual(f.lead().crmV2.aiPendingSuggestion, stage);
  }
});

test('12 月 9 日降 C 后，10 日补传 1 日的询价不回流，10 日新询价仍回流', t => {
  const f = fixture(t, { sabcGrade: 'B', gradeSource: 'manual', gradeReviewAt: '2026-12-02T09:00:00+08:00' });
  f.move(wednesday);
  f.grading.scan();
  assert.equal(f.lead().crmV2.sabcGrade, 'C');
  f.move('2026-12-10T10:00:00+08:00');
  f.messages.push({ id: 'old', at: '2026-12-01T09:00:00+08:00', source: 'screenshot_vlm',
    observedAt: '2026-12-10T09:00:00+08:00', direction: 'incoming', text: '怎么收费？' });
  f.grading.scan();
  assert.equal(f.grading.view(f.lead()).returning, false);
  f.message('incoming', '课程多少钱？');
  f.grading.scan();
  assert.equal(f.grading.view(f.lead()).returning, true);
  assert.match(f.lead().crmV2.gradeReturnReason, /询问产品/);
});

test('回流四轮按连续交替计数，产品询问可单独触发，休眠保留原阶段', async t => {
  for (const question of [false,true]) {
    const f = fixture(t, { stage: 'sleeping', terminalType: 'sleeping', terminalAt: friday,
      wakeAt: '2026-12-25', gradeReviewAt: friday, sabcGrade: 'C', gradeSource: 'ai' });
    f.grading.scan();
    f.move(monday);
    if (question) f.message();
    else for (let i = 0; i < 4; i++) { f.message('incoming', '学校需要招生'); f.message('outgoing', '收到'); }
    const text = f.messages[0].text;
    f.answer({ ...model, grade: 'B', evidence: [{ ref: 'M1', quote: text }] });
    await f.grading.tick();
    assert.equal(f.lead().crmV2.sabcGrade, 'C');
    const suggestion = f.lead().crmV2.gradeSuggestion;
    assert.match(suggestion.reason, question ? /询问产品/ : /4 轮/);
    assert.equal(f.grading.view(f.lead()).returning, true);
    f.command.resolveSuggestion({ ...f.input(), signature: suggestion.signature, decision: 'accept' });
    assert.equal(f.lead().crmV2.stage, 'sleeping');
    assert.equal(f.grading.view(f.lead()).returning, false);
  }
  const repeated = Array.from({ length: 10 }, () => ({ from: '客户', text: '有需求', key: 'new', at: monday }));
  assert.equal(returnSignal(repeated, friday, new Set(['new'])), null);
});

test('旧 AI 收据不触发上线重评；之后仅新依据入队，纯销售消息不触发模型', async t => {
  const history = [{ id: 'history', source: 'archive', direction: 'incoming', at: friday, text: '怎么收费？' }];
  const f = fixture(t, { gradeSource: 'ai', sabcGrade: 'B', gradeLastCustomerAt: friday }, history);
  const signature = chatSignature(history);
  f.grading.records.set(f.id, { ownerId: 'sales', rulesVersion: 'chat-sabc-v1', grade: 'B', signature, gradedSignature: signature, gradedAt: friday });
  f.message('outgoing');
  assert.equal(f.grading.analysisInput(f.lead()).requested, false);
  await f.grading.tick();
  assert.equal(f.calls(), 0);
  assert.equal(f.grading.view(f.lead()).grade, 'B');
  f.move(monday);
  f.message();
  await f.grading.tick();
  assert.equal(f.calls(), 1);
  assert.equal(f.lead().crmV2.sabcGrade, 'S');
  assert.equal(f.lead().crmV2.scale, 'chain');
  f.message('outgoing');
  await f.grading.tick();
  assert.equal(f.calls(), 1);
});

test('管理员名单 dry-run 不写收据，显式排队只重新评该客户，成交冻结', async t => {
  const f = fixture(t);
  f.message();
  await f.grading.tick();
  const before = f.grading.records.get(f.id);
  assert.equal(f.grading.enqueueRegrade(f.lead(), false), 'dry-run');
  assert.deepEqual(f.grading.records.get(f.id), before);
  assert.equal(f.grading.enqueueRegrade(f.lead(), true), 'queued');
  await f.grading.tick();
  assert.equal(f.calls(), 2);
  assert.equal(f.grading.enqueueRegrade({ ...f.lead(), crmV2: { stage: 'won' } }, true), 'ineligible');
});

test('新录音上传时即复核，未转写前不利用旧谈话重评', async t => {
  const f = fixture(t, { sabcGrade: 'A', gradeSource: 'manual', gradeReviewAt: friday },
    [{ id: 'old', direction: 'incoming', at: friday, text: '怎么收费？' }]);
  f.grading.scan();
  f.move(monday);
  f.recordings.push({ id: 'new-call', state: 'queued', uploadedAt: monday, occurredAt: friday });
  await f.grading.tick();
  assert.equal(f.grading.view(f.lead()).reviewDue, false);
  assert.equal(f.calls(), 0);
});

test('v2 cutover: grades from before DSH_SALES_SABC_V2_SINCE start their review clock at the cutover, not at old evidence', async () => {
  const { gradeReview, reviewStart } = await import('../sales-inbox/modules/crm-v2/grade-review.mjs');
  const since = '2026-12-10T02:00:00.000Z';
  const old = { sabcGrade: 'A', gradeSource: 'ai', gradeLastCustomerAt: '2026-11-20T03:00:00.000Z', stage: 'contacting' };
  const before = process.env.DSH_SALES_SABC_V2_SINCE;
  try {
    delete process.env.DSH_SALES_SABC_V2_SINCE;
    assert.equal(gradeReview(old, Date.parse('2026-12-10T06:00:00Z')).grade, 'B');
    process.env.DSH_SALES_SABC_V2_SINCE = since;
    const day0 = gradeReview(old, Date.parse('2026-12-10T06:00:00Z'));
    assert.equal(day0.grade, 'A'); assert.equal(day0.reviewDue, false);
    const day1 = gradeReview(old, Date.parse('2026-12-11T06:00:00Z'));
    assert.equal(day1.grade, 'A'); assert.equal(day1.reviewDue, true);
    assert.equal(gradeReview(old, Date.parse('2026-12-15T06:00:00Z')).grade, 'B');
    const fresh = '2026-12-12T01:00:00.000Z';
    assert.equal(reviewStart(fresh, since), fresh);
  } finally {
    if (before === undefined) delete process.env.DSH_SALES_SABC_V2_SINCE; else process.env.DSH_SALES_SABC_V2_SINCE = before;
  }
});

test('F7 未知录音只能作背景，S/A/B 需要聊天或录音里的客户原话', () => {
  const call = { ref: 'R1', quote: '我想交定金' };
  const hello = { ref: 'M1', quote: '您好' };
  for (const from of ['未知', '通话记录']) {
    const rows = [{ ref: call.ref, from, text: call.quote }, { ref: hello.ref, from: '客户', text: hello.quote }];
    for (const grade of ['S', 'A', 'B']) {
      assert.equal(validateChatGrade({ ...model, grade, evidence: [call] }, rows), null);
      assert.equal(validateChatGrade({ ...model, grade, evidence: [call, hello] }, rows), null);
    }
    for (const ref of ['M2', 'R2']) {
      const customer = { ref, from: '客户', text: '我想交定金，怎么付？' };
      const accepted = validateChatGrade({ ...model, evidence: [call, { ref, quote: call.quote }] }, [...rows, customer]);
      assert.equal(accepted.grade, 'S');
      assert.deepEqual(accepted.evidence.map(row => row.ref), ['R1', ref]);
    }
  }
});
