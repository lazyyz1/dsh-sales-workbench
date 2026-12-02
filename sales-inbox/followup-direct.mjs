// 云端只跑工作台、没有 Harness 时的一户一档执行器：读上下文 → 模型一次写好纪要 JSON → 交给档案服务保存并发布。
// 和 Harness 版用同一套写作要求和保存校验，模型只负责写内容，不碰任何工具和飞书接口。
import { randomUUID } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';
import { followupPromptLines, followupWriteArgs } from './followup-harness.mjs';
import { followupQuoteFits } from './customer-followup.mjs';

const toolOnly = /先调用读取工具。|用输入版本调用保存并发布工具/;
export const directFollowupInstructions = [
  ...followupPromptLines.map(line => line.replace('先调用读取工具。', '')).filter(line => line && !toolOnly.test(line)),
  '输入是这位客户的档案上下文：units 是本次要整理的沟通单元，每个单元的 sources 是原话来源，ref 是来源编号。',
  'notes 里每个 unit 都要有一条，unit 填单元 id；引用的 ref 只能填 sources 里出现过的 ref，text 摘原话。',
  '只输出一个 JSON 对象，结构如下（inputVersion 不用填）：' + JSON.stringify({
    notes: followupWriteArgs.properties.notes, minutes: followupWriteArgs.properties.minutes }),
].join('\n');

// 原话对不上来源或说话人的引用直接丢掉，免得一条错引用让整份档案保存失败
const quoteList = (value, sources, kind) => (Array.isArray(value) ? value : [])
  .filter(item => item && typeof item.ref === 'string' && typeof item.text === 'string' && item.text.trim() &&
    followupQuoteFits(sources.get(item.ref), item.text.slice(0, 220), kind))
  .map(item => ({ ref: item.ref, text: item.text.slice(0, 220) })).slice(0, 4);
const shortString = (value, max = 220) => typeof value === 'string' ? value.slice(0, max) : undefined;

/** 把模型结果整理成保存接口要的结构：每个单元一条，缺的补空纪要，多的丢掉 */
export function directFollowupArgs(result, context) {
  const raw = new Map((Array.isArray(result?.notes) ? result.notes : []).filter(note => note && typeof note.unit === 'string')
    .map(note => [note.unit, note]));
  const notes = (context.units || []).map(unit => {
    const note = raw.get(unit.id) || {};
    const sources = new Map((unit.sources || []).map(source => [source.ref, source]));
    const entry = { unit: unit.id, ...Object.fromEntries(['customer', 'sales', 'results', 'blockers']
      .map(kind => [kind, quoteList(note[kind], sources, kind)])) };
    for (const key of ['title', 'summary', 'suggestion']) {
      const text = shortString(note[key], key === 'title' ? 80 : 220);
      if (text) entry[key] = text;
    }
    if (Array.isArray(note.factsUpdated)) entry.factsUpdated = note.factsUpdated.filter(item => typeof item === 'string').map(item => item.slice(0, 120)).slice(0, 4);
    if (Array.isArray(note.purchaseIds)) entry.purchaseIds = note.purchaseIds.filter(item => typeof item === 'string').slice(0, 8);
    // keep 只有销售选中的单元才收；会话整理必须给，且没有可核对原话时只能算没有新进展
    if (context.mode === 'conversation') {
      entry.keep = note.keep === true && ['customer', 'sales', 'results'].some(kind => entry[kind].length);
    } else if (unit.selected && typeof note.keep === 'boolean') entry.keep = note.keep;
    if (context.mode === 'retrospective') {
      const review = note.retrospective || {};
      Object.assign(entry, { customer: [], sales: [], results: [], blockers: [], retrospective: {
        effective: shortString(review.effective) || '', gap: shortString(review.gap) || '', next: shortString(review.next) || '',
        evidence: quoteList(review.evidence, sources, 'retrospective') } });
    }
    return entry;
  });
  const args = { inputVersion: context.inputVersion, notes };
  if (context.mode !== 'retrospective' && result?.minutes && typeof result.minutes === 'object' && !Array.isArray(result.minutes)) args.minutes = result.minutes;
  return args;
}

export function createDirectFollowupRunner({ generate, hasModel, model = () => '' }) {
  function status() {
    return hasModel() ? { ready: true, provider: 'deepseek', model: model() || 'deepseek' } : { ready: false, reason: '还没配置 AI 模型' };
  }
  async function run(task, service, signal) {
    if (!hasModel()) throw Object.assign(new Error('还没配置 AI 模型'), { code: 'HARNESS_UNAVAILABLE' });
    const sessionId = 'followup-direct-' + randomUUID();
    const failures = [];
    const trace = tool => ({ sessionId, tool, callId: randomUUID(), provider: 'deepseek', model: model() || 'deepseek' });
    const context = await service.context(task, {}, trace('context'));
    signal?.throwIfAborted();
    const answer = await generate({ instructions: directFollowupInstructions, context, signal });
    signal?.throwIfAborted();
    try { await service.save(task, directFollowupArgs(answer?.result, context), trace('save')); }
    catch (error) {
      if (!(error instanceof RequestError)) throw error;
      failures.push({ tool: 'save', code: 'TOOL_ERROR', issue: error.message.slice(0, 120) });
    }
    if (!failures.length) await service.result(task, {}, trace('result'));
    return { sessionId, provider: 'deepseek', model: answer?.model || model(), usage: answer?.usage, failures };
  }
  return { status, run, metersModelRequests: true };
}
