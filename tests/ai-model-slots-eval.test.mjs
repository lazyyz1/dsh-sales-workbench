import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { MODEL_SLOTS, resolveModelSlots, evaluateModelSlots } from '../sales-inbox/modules/brain/model-slots.mjs';
import { BUILTIN_EVAL_CASES, main } from '../scripts/eval-ai-model-slots.mjs';

const sample = { id:'a', category:'price_qa', prompt:'学费是多少？', expectedFacts:['学费'] };
const casesOf = n => Array.from({ length:n }, (_, i) => ({ ...sample, id:String(i) }));
const pricing = { fast:{ inputPerMillion:2, outputPerMillion:5 } };

test('槽位优先级、停用型号与画像环境隔离', () => {
  assert.deepEqual(MODEL_SLOTS, ['fast', 'smart', 'deep']);
  const original = process.env.SALES_PROFILE_MODEL;
  const env = Object.freeze({
    get SALES_PROFILE_MODEL() { throw new Error('不应读画像配置'); },
    DSH_AI_SLOT_FAST_MODEL:' DeepSeek-Chat ', DSH_AI_SLOT_SMART_MODEL:'deepseek-chat',
    DSH_BOSS_BRAIN_MODEL:'deepseek-chat', DSH_OFFICE_DEFAULT_MODEL:' office ',
    DSH_AI_SLOT_DEEP_MODEL:' future ',
  });
  const { fast, smart, deep } = resolveModelSlots(env, { pricing });
  assert.equal(fast.model, 'office');
  assert.deepEqual(fast.pricing, pricing.fast);
  assert.equal(smart.model, 'deepseek-reasoner');
  assert.equal(deep.model, 'future');
  assert.equal(deep.reserved, true);
  assert.equal(deep.active, false);
  for (const s of [fast, smart, deep]) assert.equal(s.productionWired, false);
  assert.equal(resolveModelSlots().deep.model, null);
  assert.equal(resolveModelSlots().fast.model, 'deepseek-flash');
  assert.equal(resolveModelSlots({ DSH_BOSS_BRAIN_MODEL:'boss', DSH_OFFICE_DEFAULT_MODEL:'office' }).fast.model, 'boss');
  const explicit = { DSH_AI_SLOT_FAST_MODEL:'F', DSH_BOSS_BRAIN_MODEL:'boss' };
  assert.equal(resolveModelSlots(explicit).fast.model, 'F');
  assert.equal(resolveModelSlots(explicit).smart.model, 'F');
  assert.equal(resolveModelSlots({ ...explicit, DSH_AI_SLOT_SMART_MODEL:'S' }).smart.model, 'S');
  assert.equal(process.env.SALES_PROFILE_MODEL, original);
  assert.throws(() => resolveModelSlots({}, { pricing:{ fast:{ inputPerMillion:-1 } } }), /单价/);
});

test('事实、禁用语、回调和核价分别计分，保留 deep 不执行', async () => {
  const cases = casesOf(5);
  cases[2].forbiddenPhrases = ['保过'];
  cases[3].checkAnswer = async answer => answer.includes('确认');
  const answers = ['学费［待核价］', '学费8999元', '学费保过', '学费待定', '未知'];
  const called = new Set();
  const report = await evaluateModelSlots({
    cases, slots:resolveModelSlots({ DSH_AI_SLOT_DEEP_MODEL:'future' }),
    runner:({ slot, model, testCase }) => {
      called.add(model);
      return { answer:answers[testCase.id], latencyMs:slot === 'fast' ? 5 : 10 };
    },
  });
  assert.deepEqual([...called], ['deepseek-flash', 'deepseek-reasoner']);
  assert.equal(report.productionWired, false);
  assert.match(report.note, /未接入生产推理路径/);
  assert.equal(report.results.length, 2);
  for (const r of report.results) {
    assert.equal(r.accuracyRate, 2/5);
    assert.equal(r.priceComplianceRate, 4/5);
    assert.equal(r.qualifiedCount, 1);
    assert.equal(r.qualifiedRate, 1/5);
    assert.equal(r.productionWired, false);
  }
});

test('核价按产品与计费单位匹配，已有占位符不能掩盖另一笔违规报价', async () => {
  for (const [answer, rate] of [
    ['晨露坊报价2980元/人', 1], ['晨露坊报价2980元/年', 0], ['青松坊报价2980元/人', 0],
    ['［待核价］', 1], ['［待核价］，另收500元', 0], ['晨露坊报价2980元/人，另收500元', 0],
  ]) {
    const { results:[r] } = await evaluateModelSlots({
      cases:[BUILTIN_EVAL_CASES[0]], slots:['fast'], runner:() => ({ answer }),
    });
    assert.equal(r.priceComplianceRate, rate, answer);
  }
});

test('精确近邻 P50、P95，按两档覆盖单价核算百次合格成本', async () => {
  const { results:[fast, smart] } = await evaluateModelSlots({
    cases:casesOf(20), pricing:{ ...pricing, smart:{ inputPerMillion:4, outputPerMillion:10 } },
    runner:({ testCase }) => ({
      answer:Number(testCase.id) < 10 ? '学费［待核价］' : '不知道',
      latencyMs:20 - Number(testCase.id), inputTokens:10000, outputTokens:1000,
    }),
  });
  assert.equal(fast.p50LatencyMs, 10);
  assert.equal(fast.p95LatencyMs, 19);
  assert.equal(fast.totalInputTokens, 200000);
  assert.equal(fast.totalOutputTokens, 20000);
  assert.equal(fast.totalCostRmb, 0.5);
  assert.equal(fast.costPer100QualifiedRmb, 5);
  assert.equal(smart.costPer100QualifiedRmb, 10);
});

test('异常和超时保留已报用量，失败不计合格，另一档正常运行', async () => {
  const { results:[fast, smart] } = await evaluateModelSlots({
    cases:casesOf(3), pricing,
    runner:async ({ slot, testCase }) => {
      if (slot === 'fast' && testCase.id === '0') throw Object.assign(new Error('超时'), { inputTokens:500 });
      if (slot === 'fast' && testCase.id === '1') return { error:'失败', outputTokens:200, latencyMs:900 };
      return { answer:'学费［待核价］', latencyMs:10, inputTokens:500, outputTokens:200 };
    },
  });
  assert.equal(fast.totalCases, 3);
  assert.equal(fast.completedCases, 1);
  assert.equal(fast.failedCases, 2);
  assert.equal(fast.accuracyRate, 1/3);
  assert.equal(fast.qualifiedRate, 1/3);
  assert.equal(fast.priceComplianceRate, 1);
  assert.equal(fast.p95LatencyMs, 10);
  assert.equal(fast.totalCostRmb, 0.004);
  assert.equal(fast.costPer100QualifiedRmb, 0.4);
  assert.equal(smart.qualifiedCount, 3);
});

test('零合格返回 null，无完成回答时延迟和报价率不可计算', async () => {
  const { results:[fast, smart] } = await evaluateModelSlots({
    cases:[sample], runner:({ slot }) => ({ answer:slot === 'fast' ? '学费900元' : '', inputTokens:20 }),
  });
  assert.equal(fast.costPer100QualifiedRmb, null);
  assert.equal(fast.priceComplianceRate, 0);
  assert.equal(smart.costPer100QualifiedRmb, null);
  assert.equal(smart.priceComplianceRate, null);
  assert.equal(smart.p95LatencyMs, null);
});

test('CLI JSON 与中文表格只输出模拟统计', async t => {
  const log = t.mock.method(console, 'log', () => {});
  assert.equal(await main(['--dry-run', '--json']), 0);
  const json = log.mock.calls[0].arguments[0];
  const report = JSON.parse(json);
  assert.equal(report.dryRun, true);
  assert.equal(report.productionWired, false);
  assert.deepEqual(report.results.map(r => r.slot), ['fast', 'smart']);
  assert.ok(report.results.every(r => r.qualifiedCount === BUILTIN_EVAL_CASES.length));
  assert.ok(!json.includes(BUILTIN_EVAL_CASES[0].prompt));
  assert.equal(await main(['--slots', 'smart']), 0);
  const table = log.mock.calls[1].arguments[0];
  assert.match(table, /百次合格回答成本/);
  assert.match(table, /\| smart \|/);
  assert.doesNotMatch(table, /\| fast \|/);
});
test('外部 JSON 复放不依赖评分答案，缺失模拟回答记失败', async t => {
  const read = t.mock.method(fs, 'readFile', async () => JSON.stringify([
    { ...sample, mockAnswer:'错误答案' }, { ...sample, id:'b' },
  ]));
  const log = t.mock.method(console, 'log', () => {});
  assert.equal(await main(['--dataset', 'synthetic.json', '--json', '--slots', 'fast']), 0);
  assert.equal(read.mock.calls[0].arguments[0], 'synthetic.json');
  const { results:[r] } = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(r.completedCases, 1);
  assert.equal(r.failedCases, 1);
  assert.equal(r.accuracyRate, 0);
});

test('拒绝非法参数、预留槽位、空集和无效用例', async t => {
  const err = t.mock.method(console, 'error', () => {});
  t.mock.method(fs, 'readFile', async path => path);
  for (const args of [
    ['--slots'], ['--slots', 'fast,'], ['--slots', 'deep'], ['--slots', 'fast,fast'],
    ['--slots', 'unknown'], ['--live'], ['--dataset', '--json'], ['--dataset', '[]'],
    ['--dataset', '[{}]'], ['--dataset', '{'], ['--json', '--json'],
  ]) {
    assert.equal(await main(args), 1);
    assert.match(err.mock.calls.at(-1).arguments[0], /离线评测失败/);
  }

});
