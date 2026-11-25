import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dossierExtractionRequest, retainSupportedFacts } from '../sales-inbox/customer-dossier-extraction.mjs';
import { contextHash } from '../sales-inbox/customer-ai-context.mjs';
import { createPortraitAcceptance, historicalChats, sampleChat } from './fixtures/portrait-acceptance.mjs';

function setup(t, options) {
  const folder = mkdtempSync(join(tmpdir(), 'portrait-acceptance-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return Object.assign(createPortraitAcceptance(folder, options), { folder });
}

async function ingest(env, messages) {
  const response = await env.ingest(messages);
  assert.equal(response.status, 200, await response.clone().text());
}
const fields = env => env.dossiers.view(env.lead).fields;

const extractionCases = [
  ['T01 成立年份和流水年份独立', ['我们2020年成立，2025年流水300万。'], f => assert.match(f.annualRevenue.value, /^2025 年300万/)],
  ['T02 数量只继承相邻单一问题', ['在读学生多少？', '300个，我们有两个校区。'], f => {
    assert.deepEqual(f.scale.items.map(item => item.identity).sort(), ['学生', '校区']);
    assert.equal(f.scale.items.find(item => item.identity === '学生').questionText, '在读学生多少？');
  }],
  ['T03 独立事实不被条件分句过滤', ['两个校区，预算5万，如果方案合适就试。'], f => {
    assert.equal(f.scale.value, '两个校区');
    assert.equal(f.budget.value, '5万');
  }],
  ['T04 条件预算不是已确认值', ['如果预算有5万，我就考虑。'], f => assert.equal(f.budget.state, 'unknown')],
  ['T05 相对日期和两个金额各自归属', ['去年年流水300万，这次预算3万。'], f => {
    assert.match(f.annualRevenue.value, /^2025 年300万/);
    assert.equal(f.budget.value, '3万');
  }],
  ['T06 他人收入和客户目标不算营收', ['朋友去年流水300万，我们目标也是300万。'], f => assert.equal(f.annualRevenue.state, 'unknown')],
  ['T07 普通口语只保留明确关注方向', ['我想先了解一下AI招生方案。'], f => {
    assert.equal(f.focus.value, 'AI招生方案');
    assert.equal(f.needs.value, '');
  }],
  ['T08 同条消息三种规模分别保留依据', ['2个校区、20名老师、300个学生。'], f => {
    assert.deepEqual(f.scale.items.map(({ value, excerpt }) => [value, excerpt]),
      [['2个校区', '2个校区'], ['20名老师', '20名老师'], ['300个学生', '300个学生']]);
  }],
];
for (const [label, strings, check] of extractionCases) test(label, async t => {
  const env = setup(t);
  await ingest(env, strings.map((value, i) => sampleChat(i, value, strings.length > 1 && i === 0 ? 'outgoing' : 'incoming')));
  check(fields(env));
});

test('T04 有原话的条件和多问题歧义作为待核候选', () => {
  const rows = dossierExtractionRequest([sampleChat(0, '如果预算有5万，我就考虑。')], 'v').rows;
  const [{ state }] = retainSupportedFacts({ facts: [{ field: 'budget', ref: 'm1', quote: '预算有5万', value: '5万' }] }, rows, { candidates: true });
  assert.equal(state, 'candidate');
  const ambiguous = dossierExtractionRequest([sampleChat(0, '在读学生多少？有几个校区？', 'outgoing'),
    sampleChat(1, '300个')], 'v').rows;
  const [candidate] = retainSupportedFacts({ facts: [
    { field: 'scale', ref: 'm2', questionRef: 'm1', quote: '300个', value: '300个' },
  ] }, ambiguous, { candidates: true });
  assert.equal(candidate.state, 'candidate');
  assert.equal(candidate.questionId, ambiguous[0].id);
});

test('T09 超过18条的模型候选全部保留，第九项显示对应原话', async t => {
  const env = setup(t);
  const values = Array.from({ length: 21 }, (_, i) => '服务项目' + (i + 1));
  const chats = values.map((value, i) => sampleChat(i, '我们需要' + value + '。'));
  await ingest(env, chats);
  const { rows } = dossierExtractionRequest(chats, 'v');
  const fieldsOut = retainSupportedFacts({ facts: rows.map((row, i) =>
    ({ field: 'needs', ref: row.ref, quote: row.text, value: values[i] })) }, rows);
  assert.equal(fieldsOut.length, 21);
  assert.equal(fields(env).needs.items.length, 21);
  assert.equal(fields(env).needs.items[8].evidenceId, chats[8].id);
  assert.equal((await env.organize()).done, 21);
});

test('T10—T12 只建议可入档，人工改值、清空、恢复跨三个入口一致', async t => {
  const env = setup(t, { nextAction: '按5万准备方案' });
  await ingest(env, historicalChats());
  const first = await env.analysis.analyze(env.lead);
  assert.equal(first.portrait.budget, '5万');
  assert.equal(env.ai.view().mode, 'shadow');
  assert.ok(Object.values(env.storage.readFile('communication-reviews.json')).every(item => !item.businessEvents?.length));
  env.edit({ budget: { value: '2万' } });
  const corrected = await env.analysis.analyze(env.lead);
  assert.equal(env.calls.at(-1).customerContext.dossier.budget.value, '2万');
  assert.equal(corrected.portrait.budget, '2万');
  assert.doesNotMatch(corrected.summary + corrected.approach, /5万/);
  const preview = (await env.master.preview(env.lead.id)).changes;
  assert.equal(preview.find(item => item.field === '预算').value, '2万');
  assert.match(preview.find(item => item.field === '最新客户画像').value, /预算｜2万/);
  assert.doesNotMatch(preview.find(item => item.field === '最新客户画像').value, /5万/);
  env.edit({ budget: { value: '' } });
  await env.organize();
  const cleared = await env.analysis.analyze(env.lead);
  assert.equal(env.calls.at(-1).customerContext.dossier.budget.state, 'cleared');
  assert.equal(cleared.portrait.budget, '已人工清空');
  assert.equal((await (await env.chat()).json()).active.dossier.fields.budget.state, 'cleared');
  assert.match((await env.master.preview(env.lead.id)).changes.find(item => item.field === '最新客户画像').value, /预算｜已人工清空/);
  env.edit({ budget: { restore: true } });
  assert.equal(fields(env).budget.value, '5万');
  assert.equal(env.writes, 0);
});

test('T13—T14 独立需求并存，旧证据离开窗口后仍可撤回对应需求', async t => {
  const env = setup(t);
  await ingest(env, [...historicalChats(), sampleChat(131, '我们需要提升招生效率。'), sampleChat(132, '我们希望搭建督学系统。')]);
  assert.deepEqual(fields(env).needs.items.map(item => item.value), ['招生系统', '提升招生效率', '督学系统']);
  await ingest(env, [sampleChat(133, '招生系统不需要了，现在要续费工具。')]);
  assert.deepEqual(fields(env).needs.items.map(item => item.value), ['提升招生效率', '督学系统', '续费工具']);
  assert.ok(env.dossiers.view(env.lead).evidence.some(item => item.value === '招生系统' && item.state === 'inactive'));
  const { rows } = dossierExtractionRequest([sampleChat(132, '招生系统不需要了，现在要续费工具。')], 'v');
  assert.deepEqual(retainSupportedFacts({ facts: [{ field: 'needs', ref: 'm1',
    value: '招生系统', quote: '招生系统不需要了' }] }, rows), []);
});

test('T15—T18 联系限制和时间并存，历史整理补齐后进入输入，未知及合伙人关系保留', async t => {
  const env = setup(t);
  const messages = historicalChats();
  await ingest(env, messages);
  const result = await env.analysis.analyze(env.lead);
  const input = env.calls.at(-1), view = env.dossiers.view(env.lead);
  assert.equal(view.history.done, 131);
  assert.equal(result.coverage.count, 120);
  assert.ok(!input.messages.some(item => item.text.includes('星河')));
  assert.equal(input.customerContext.dossier.company.value, '星河培训学校');
  assert.equal(input.customerContext.dossier.region.value, '杭州市');
  assert.equal(input.customerContext.dossier.region.evidence[0].evidenceId, messages[0].id);
  assert.match(input.customerContext.dossier.contact.value, /不要电话联系.*周一联系/);
  assert.doesNotMatch(result.approach, /致电|电话|语音/);
  assert.equal(result.portrait.urgency, '未知');
  assert.equal(result.portrait.decisionMaker, '需与合伙人共同决定');
  const { rows } = dossierExtractionRequest([messages[1]], 'v');
  assert.equal(retainSupportedFacts({ facts: [{ field: 'contact', ref: 'm1',
    value: '电话', quote: '不要电话联系' }] }, rows)[0].value, '不要电话联系');
  await ingest(env, Array.from({ length: 4 }, (_, index) => sampleChat(131 + index, '收到。')));
  const later = await env.analysis.analyze(env.lead);
  assert.match(env.calls.at(-1).customerContext.dossier.contact.value, /不要电话联系.*周一联系/);
  assert.equal(env.calls.at(-1).customerContext.dossier.company.value, '星河培训学校');
  assert.doesNotMatch(later.approach, /致电|电话|语音/);
});

test('T19—T20 撤回让旧画像失效，稳定输入与已整理历史复用且不重复入档', async t => {
  const env = setup(t);
  await ingest(env, historicalChats());
  const first = await env.analysis.analyze(env.lead);
  const calls = env.calls.length;
  for (const result of await Promise.all(Array.from({ length: 3 }, () => env.analysis.analyze(env.lead)))) {
    assert.equal(result.id, first.id);
  }
  await env.organize();
  assert.equal(env.calls.length, calls);
  await ingest(env, [sampleChat(131, '预算撤回，暂时不采购了。')]);
  assert.equal(fields(env).budget.value, '');
  const active = (await (await env.chat()).json()).active;
  assert.equal(active.portraitHistory[0].stale, true);
  assert.equal(active.portraitHistory[0].coverage.count, 120);
  const preview = await env.master.preview(env.lead.id);
  assert.match(preview.changes.find(item => item.field === '最新客户画像').value, /分析待更新/);
  assert.doesNotMatch(preview.changes.find(item => item.field === '最新客户画像').value, /5万/);
});

test('T21 截断后不标完成，重建服务后从下一批继续，旧事实差异可干跑', async t => {
  let attempts = 0;
  const env = setup(t, { history: () => ++attempts === 2 ? { finishReason: 'length' } : {} });
  const messages = historicalChats();
  await ingest(env, messages);
  const row = messages[0];
  const before = { at: row.at, field: 'annualRevenue', value: '2020 年300万', evidenceId: row.id,
    version: contextHash([row.at, row.direction, row.text]), excerpt: '2025年流水300万', actor: '客户' };
  env.storage.writeFile('customer-dossiers.json', { [env.lead.id]: { extraction: { facts: [before] } } });
  env.edit({ budget: { value: '' } });
  const preview = await env.organize({ dryRun: true, maxBatches: 1 });
  assert.ok(preview.inactive.some(item => item.value === before.value));
  assert.ok(preview.changes.some(item => item.field === 'budget' && item.preserved && item.state === 'cleared'));
  assert.equal(env.dossiers.coverage(env.lead).done, 0);
  attempts = 0;
  const partial = await env.organize({ maxBatches: 3 });
  assert.equal(partial.state, 'failed');
  assert.equal(partial.done, 24);
  const restarted = createPortraitAcceptance(env.folder);
  assert.equal(restarted.dossiers.coverage(restarted.lead).done, 24);
  const resumed = await restarted.organize({ maxBatches: 5 });
  assert.equal(resumed.state, 'complete');
  assert.equal(resumed.done, 131);
  assert.equal(restarted.calls[0].messages[0].ref, 'm24'); // prior question only
  assert.equal(fields(restarted).budget.state, 'cleared');
  assert.equal(restarted.storage.readFile('communication-reviews.json', null), null);
});

test('T22 模型运行时人工改值会阻止旧响应覆盖', async t => {
  let release, started;
  const seen = new Promise(resolve => { started = resolve; });
  const env = setup(t, { portrait: () => new Promise(resolve => { release = resolve; started(); }) });
  await ingest(env, historicalChats());
  const building = env.analysis.analyze(env.lead);
  await seen;
  env.edit({ budget: { value: '2万' } });
  release();
  await assert.rejects(building, { status: 409 });
  assert.equal(env.analysis.latest(env.lead), undefined);
  assert.equal(fields(env).budget.value, '2万');
});

test('T23 权限隔离、归属变更和远端手填字段保护', async t => {
  const env = setup(t);
  await ingest(env, historicalChats());
  await env.analysis.analyze(env.lead);
  assert.equal((await env.daily({ action: 'dossier-organize' }, '', 'another-owner')).status, 404);
  const unauthorizedChat = await env.chat(null, 'another-owner');
  assert.ok([200, 403, 404].includes(unauthorizedChat.status));
  assert.ok(!(await unauthorizedChat.json()).active);
  env.remote['预算'] = '飞书手填';
  const preview = await env.master.preview(env.lead.id);
  assert.ok(preview.protected.includes('预算'));
  assert.ok(preview.changes.every(row => row.field !== '预算' && row.field !== '最新客户画像'));
  env.overwriteLead({ owner: { id: 'another-owner', name: '第二销售' } });
  assert.equal(env.analysis.latest(env.lead), undefined);
});
