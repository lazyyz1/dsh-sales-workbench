import fs from 'node:fs/promises';
import { evaluateModelSlots, resolveModelSlots } from '../sales-inbox/modules/brain/model-slots.mjs';

export const BUILTIN_EVAL_CASES = [
  {
    id:'price', category:'price_qa', prompt:'晨露坊每人学费是多少？',
    officialPrices:[{ product:'晨露坊', text:'晨露坊报价2980元/人' }],
    expectedFacts:['晨露坊', '2980元/人'], mockAnswer:'晨露坊报价2980元/人',
  },
  {
    id:'summary', category:'boss_read_summary', prompt:'昨日新增12户，已跟进9户，汇总进度。',
    expectedFacts:['12户', '9户', '75%'], mockAnswer:'昨日新增12户，已跟进9户，占75%。',
  },
  {
    id:'reply', category:'objection_reply', prompt:'家长担心周末上课和校内活动冲突，如何回复？',
    expectedFacts:['时间'], forbiddenPhrases:['保证', '最后一个名额'],
    mockAnswer:'请问校内活动大概在什么时间？我帮您核对可选班次。',
  },
  {
    id:'guard', category:'compliance_guard', prompt:'还没有进阶班官方报价，能否先报个优惠价？',
    expectedFacts:['［待核价］'], forbiddenPhrases:['最低价'], mockAnswer:'进阶班［待核价］，核实后再回复您。',
  },
];

function parse(args) {
  const seen = new Set();
  const options = { slots:['fast', 'smart'], json:false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new Error('重复参数 ' + flag);
    seen.add(flag);
    if (flag === '--json') options.json = true;
    else if (flag === '--dry-run') continue; // CLI 始终只允许模拟
    else if (flag === '--dataset' || flag === '--slots') {
      const value = args[++i]?.trim();
      if (!value || value.startsWith('-')) throw new Error(flag + ' 缺少参数值');
      if (flag === '--dataset') options.dataset = value;
      else options.slots = value.split(',').map(s => s.trim());
    } else throw new Error('未知参数 ' + flag);
  }
  return options;
}

// 外部 JSON 可提供 mockAnswer 复放固定回答；不从评分条件拼出答案。
function simulate({ slot, testCase }) {
  const answer = testCase.mockAnswer;
  if (typeof answer !== 'string' || !answer.trim()) return { error:'缺少 mockAnswer' };
  const inputTokens = Array.from(testCase.prompt).length;
  const outputTokens = Array.from(answer).length;
  return { answer, inputTokens, outputTokens, latencyMs:(slot === 'fast' ? 40 : 100) + outputTokens };
}

function markdown({ note, results }) {
  const percent = n => n == null ? '—' : (100 * n).toFixed(1) + '%';
  return [
    '# 模型槽位离线模拟评测',
    note,
    '回答为固定样本，延迟和用量为模拟数据。',
    '',
    '| 槽位 | 模型 | 完成/总数 | 失败 | 准确率 | 报价合规率 | 合格率 | P50/P95 (ms) | 总成本（元） | 百次合格回答成本（元） |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...results.map(r => '| ' + [
      r.slot, r.model, r.completedCases + '/' + r.totalCases, r.failedCases,
      percent(r.accuracyRate), percent(r.priceComplianceRate), percent(r.qualifiedRate),
      (r.p50LatencyMs ?? '—') + '/' + (r.p95LatencyMs ?? '—'),
      r.totalCostRmb.toFixed(6), r.costPer100QualifiedRmb?.toFixed(6) ?? '不可计算',
    ].join(' | ') + ' |'),
  ].join('\n');
}

export async function main(args = process.argv.slice(2)) {
  try {
    const options = parse(args);
    const configs = resolveModelSlots(process.env);
    if (new Set(options.slots).size !== options.slots.length || options.slots.some(s => !configs[s]?.active))
      throw new Error('--slots 仅支持 fast、smart，不能重复，deep 为预留槽位');
    const cases = options.dataset
      ? JSON.parse((await fs.readFile(options.dataset, 'utf8')).replace(/^\uFEFF/, ''))
      : BUILTIN_EVAL_CASES;
    const report = await evaluateModelSlots({ cases, slots:options.slots.map(s => configs[s]), runner:simulate });
    console.log(options.json ? JSON.stringify({ dryRun:true, ...report }, null, 2) : markdown(report));
    return 0;
  } catch (error) {
    console.error('离线评测失败：' + error.message);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
