import { limits } from './budget.mjs';

function invalid() {
  throw new SyntaxError('模型返回格式不正确');
}

function parseMessage(payload, model, injected) {
  const choice = payload?.choices?.[0] ?? (injected && (payload?.message ? payload : { message:payload }));
  const message = choice?.message;
  if (!message || (message.role && message.role !== 'assistant')) invalid();
  const { content, tool_calls:calls } = message;
  if (calls != null && !Array.isArray(calls)) invalid();
  const reason = calls?.length ? 'tool_calls' : 'stop';
  if (choice.finish_reason !== reason && !(injected && choice.finish_reason === undefined)) invalid();
  const result = { role:'assistant', content:content ?? null };
  if (content != null && (typeof content !== 'string' || Buffer.byteLength(content) > 16 * 1024)) invalid();
  if (!calls?.length && !content?.trim()) invalid();
  if (calls?.length) {
    const ids = new Set();
    if (calls.length > limits.calls) invalid();
    result.tool_calls = calls.map(call => {
      const { id, type, function:fn } = call ?? {};
      if (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id) || ids.has(id) ||
          type !== 'function' || typeof fn?.name !== 'string' || !/^[\w-]{1,64}$/.test(fn.name) ||
          typeof fn.arguments !== 'string' ||
          Buffer.byteLength(fn.arguments) > (fn.name === 'directives_draft_v1' ? 16 * 1024 : 4096)) invalid();
      ids.add(id);
      return { id, type, function:{ name:fn.name, arguments:fn.arguments } };
    });
  }
  const usage = {};
  for (const key of ['prompt_tokens','completion_tokens','total_tokens']) {
    const n = payload?.usage?.[key];
    if (Number.isSafeInteger(n) && n >= 0) usage[key] = n;
  }
  return { message:result, model, usage, finishReason:reason };
}

export function createBrainAdapter({ sourceEnv, modelOptions, fetchImpl, generateBrainTurn }) {
  return async ({ messages, tools, signal }) => {
    const options = modelOptions();
    const model = [sourceEnv.DSH_BOSS_BRAIN_MODEL, sourceEnv.DSH_OFFICE_DEFAULT_MODEL, options.model, 'deepseek-flash']
      .map(name => name?.trim()).find(name => name && name.toLowerCase() !== 'deepseek-chat');
    const params = { model, messages, tools, tool_choice:'auto', stream:false,
      thinking:{ type:'disabled' }, max_tokens:limits.outputTokens };
    const body = JSON.stringify(params);
    // A byte ceiling also bounds input tokens without a provider-specific tokenizer.
    if (Buffer.byteLength(body) > limits.inputBytes) invalid();
    if (generateBrainTurn) return parseMessage(await generateBrainTurn({ ...params, signal }), model, true);
    const response = await fetchImpl('https://api.deepseek.com/chat/completions', {
      method:'POST', redirect:'error', signal, body,
      headers:{ 'content-type':'application/json', authorization:'Bearer ' + options.apiKey },
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw Object.assign(new Error('模型服务暂时不可用'), { status:response.status });
    }
    return parseMessage(await response.json(), model, false);
  };
}
