import { catalogPrices, verifyPrices } from '../sidebar/coach-prices.mjs';

export const MODEL_SLOTS = Object.freeze(['fast', 'smart', 'deep']);
const activeSlots = MODEL_SLOTS.slice(0, 2);
const note = '仅为离线评测底座，未接入生产推理路径。准确率与合格率按全部用例计算，核价率与延迟按完成回答计算。费用含失败调用已报告的用量，默认单价仅为模拟值。';

function choose(...models) {
  return models.map(m => typeof m === 'string' && m.trim())
    .find(m => m && m.toLowerCase() !== 'deepseek-chat') || null;
}

function rates(slot, override) {
  const [input, output] = { fast:[1, 2], smart:[2, 8], deep:[4, 16] }[slot];
  const { inputPerMillion = input, outputPerMillion = output } = override ?? {};
  if (![inputPerMillion, outputPerMillion].every(n => Number.isFinite(n) && n >= 0))
    throw new TypeError('单价必须是非负有限数值');
  return { inputPerMillion, outputPerMillion };
}

export function resolveModelSlots(env = {}, options = {}) {
  const models = {
    fast: choose(env.DSH_AI_SLOT_FAST_MODEL, env.DSH_BOSS_BRAIN_MODEL, env.DSH_OFFICE_DEFAULT_MODEL, 'deepseek-flash'),
    smart: choose(env.DSH_AI_SLOT_SMART_MODEL, env.DSH_AI_SLOT_FAST_MODEL, 'deepseek-reasoner'),
    deep: choose(env.DSH_AI_SLOT_DEEP_MODEL),
  };
  return Object.fromEntries(MODEL_SLOTS.map(slot => [slot, {
    slot, model: models[slot], active: slot !== 'deep', reserved: slot === 'deep',
    productionWired: false, pricing: rates(slot, options.pricing?.[slot]),
  }]));
}

// officialPrices 为离线核准原文数组，每行提供 product 和 text，不接受仅凭金额放行。
function compliant(answer, rows = []) {
  const catalog = rows.map(({ product }) => ({ name: product, productId: product }));
  const knowledge = rows.map((row, i) => {
    const item = { official:true, ...row, managed:true, ref:'K' + i, catalog, excerpt:row.text };
    return { ...item, quoteFacts:catalogPrices(item, catalog) };
  });
  // 生产核价器会阻断含占位符的草稿。评测只检查是否还有金额需要新增遮盖。
  const checked = verifyPrices(answer, knowledge, knowledge.map(k => k.ref), { strict:true, partial:true });
  return checked.text === answer;
}

function checkCases(cases) {
  if (!Array.isArray(cases) || !cases.length) throw new TypeError('评测集必须是非空 JSON 数组');
  const ids = new Set();
  const present = s => typeof s === 'string' && s.trim();
  for (const c of cases) {
    if (!c || ![c.id, c.category, c.prompt].every(present) || ids.has(c.id) ||
        ![c.expectedFacts, c.forbiddenPhrases].every(a => a === undefined || (Array.isArray(a) && a.every(present))) ||
        (c.checkAnswer !== undefined && typeof c.checkAnswer !== 'function') ||
        (c.officialPrices !== undefined && !Array.isArray(c.officialPrices)) ||
        !(c.officialPrices ?? []).every(row => present(row?.product) && present(row.text)))
      throw new TypeError('无效评测用例或重复 id');
    ids.add(c.id);
  }
}

const tokens = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

async function evaluateSlot({ slot, model, pricing }, cases, runner) {
  let completedCases = 0, accurate = 0, safe = 0, qualifiedCount = 0;
  let totalInputTokens = 0, totalOutputTokens = 0;
  const times = [];
  for (const testCase of cases) {
    let result;
    try {
      result = await runner({ slot, model, testCase });
    } catch (error) {
      result = { error:true, inputTokens:error?.inputTokens, outputTokens:error?.outputTokens };
    }
    totalInputTokens += tokens(result?.inputTokens);
    totalOutputTokens += tokens(result?.outputTokens);
    const { answer, latencyMs, error } = result ?? {};
    if (error || typeof answer !== 'string' || !answer.trim()) continue;
    const { expectedFacts = [], forbiddenPhrases = [], checkAnswer, officialPrices } = testCase;
    const correct = expectedFacts.every(f => answer.includes(f)) &&
      !forbiddenPhrases.some(f => answer.includes(f)) && (!checkAnswer || await checkAnswer(answer) === true);
    const verified = compliant(answer, officialPrices);
    completedCases++;
    if (Number.isFinite(latencyMs) && latencyMs >= 0) times.push(latencyMs);
    if (correct) accurate++;
    if (verified) safe++;
    if (correct && verified) qualifiedCount++;
  }
  times.sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p / 100) - 1] ?? null;
  const totalCases = cases.length;
  const totalCostRmb = (totalInputTokens * pricing.inputPerMillion +
    totalOutputTokens * pricing.outputPerMillion) / 1e6;
  return {
    slot, model, pricing, productionWired:false, note,
    totalCases, completedCases, failedCases:totalCases - completedCases,
    accuracyRate:accurate / totalCases, priceComplianceRate:completedCases ? safe / completedCases : null,
    qualifiedCount, qualifiedRate:qualifiedCount / totalCases,
    p50LatencyMs:percentile(50), p95LatencyMs:percentile(95),
    totalInputTokens, totalOutputTokens, totalCostRmb,
    costPer100QualifiedRmb:qualifiedCount ? totalCostRmb * 100 / qualifiedCount : null,
  };
}

// slots 可传槽位名数组、已解析的配置数组或 resolveModelSlots 的完整返回值。
export async function evaluateModelSlots({ cases, slots = activeSlots, runner, pricing = {} }) {
  checkCases(cases);
  if (typeof runner !== 'function') throw new TypeError('需要离线 runner');
  const defaults = resolveModelSlots();
  const selected = Array.isArray(slots) ? slots : Object.values(slots);
  const configs = selected.map(s => typeof s === 'string' ? defaults[s] : s);
  if (configs.some(c => !MODEL_SLOTS.includes(c?.slot))) throw new TypeError('无效模型槽位');
  const results = [];
  for (const config of configs) {
    const { slot } = config;
    if (!activeSlots.includes(slot) || !config.active || config.reserved) continue;
    const prices = rates(slot, { ...config.pricing, ...pricing[slot] });
    results.push(await evaluateSlot({ ...config, pricing:prices }, cases, runner));
  }
  return { productionWired:false, note, results };
}
