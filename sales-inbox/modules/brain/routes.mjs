import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { invalid, jsonBody, wrongMethod } from '../mobile-api/shared.mjs';
import { resolveBossBrainActor } from './auth.mjs';
import { bossCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { createBrainOrchestrator } from './orchestrator.mjs';
import { BOSS_BRAIN_BODY_LIMIT, bossMethods, brainRoot, isBossDirectivesPath, isJson } from './contract.mjs';

export { BOSS_BRAIN_BODY_LIMIT, isBossBrainPath, isBossDirectivesPath, isBossBusinessApiPath } from './contract.mjs';

function respond(status, body) {
  const response = reply(status, body);
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export function bossBusinessError(error) {
  if (error instanceof RequestError && (error.status < 500 ||
      ['BOSS_BRAIN_UNAVAILABLE','BOSS_BRAIN_PAUSED'].includes(error.code)))
    return respond(error.status, { code:error.code, error:error.message });
  return respond(503, { code:'UPSTREAM_UNAVAILABLE', error:'暂时无法核验工作台身份' });
}

async function validateBody(request) {
  const length = Number(request.headers.get('content-length'));
  if (length > BOSS_BRAIN_BODY_LIMIT) throw new RequestError(413, '提交内容太长', { code:'BODY_TOO_LARGE' });
  const hasBody = length > 0 || request.headers.has('transfer-encoding');
  if (request.method === 'GET') {
    if (hasBody || request.body) throw invalid();
    return;
  }
  const optional = request.method === 'DELETE';
  const type = request.headers.get('content-type');
  if ((!optional || hasBody || type) && !isJson(type))
    throw new RequestError(415, '请提交 JSON 数据', { code:'UNSUPPORTED_MEDIA_TYPE' });
  const body = await jsonBody(request, BOSS_BRAIN_BODY_LIMIT, {optional});
  // Also reject scope selectors embedded in tool arguments or arrays.
  const pending = [body];
  while (pending.length) {
    const item = pending.pop();
    if (Object.hasOwn(item, 'teamId')) throw invalid();
    for (const value of Object.values(item)) if (value && typeof value === 'object') pending.push(value);
  }
  return body;
}

function chatInput(body) {
  const { message, conversationId, idempotencyKey } = body;
  const valid = (value, min, max) => typeof value === 'string' && value.trim() &&
    [...value].length >= min && [...value].length <= max && !value.includes('\0');
  if (Object.keys(body).some(key => !['message','conversationId','idempotencyKey'].includes(key)) ||
      !valid(message, 1, 1000) || !valid(idempotencyKey, 8, 128) ||
      (conversationId !== undefined && (typeof conversationId !== 'string' || !/^[\w-]{1,128}$/.test(conversationId))))
    throw invalid();
  return { message, conversationId, idempotencyKey };
}

export function createBossBusinessApi(deps, env) {
  // A conversation can contain 4A figures. Losing that grant must also
  // invalidate saved answers, model context and idempotent replays.
  const authDeps = { ...deps, historyScope:id => bossCohortEnabled(env, id) };
  const chat = createBrainOrchestrator(deps);
  const list = brainRoot + '/conversations';
  return async request => {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const methods = bossMethods(path);
      if (!methods.length) return respond(404, { code:'NOT_FOUND', error:'找不到此操作' });
      if (!methods.includes(request.method)) throw wrongMethod();
      const directives = isBossDirectivesPath(path);
      const actor = await resolveBossBrainActor({ request, deps:authDeps, env, requireSwitch:directives ? 'directives' : 'brain' });
      const body = await validateBody(request);
      if (!directives && url.search) throw invalid();
      const modelConfigured = path === brainRoot + '/meta' && deps.hasModel();
      const current = await actor.reverify();
      if (directives) return respond(503, { code:'UPSTREAM_UNAVAILABLE', error:'指令服务正在接入中' });
      if (path === brainRoot + '/meta') return respond(200, {
        schemaVersion:1, enabled:true, contextId:current.contextId, scopeLevel:actor.scopeLevel, modelConfigured,
        ...deps.brainTools.listPublicMeta(current), quickPrompts:['今天的销售情况如何？', '哪些新客需要核实跟进情况？'],
      });
      if (path === brainRoot + '/chat') return respond(200, await chat(current, chatInput(body), request));
      const id = path.slice(list.length + 1);
      if (request.method === 'DELETE') {
        deps.brainStore.remove(current, id);
        return respond(200, { ok:true, deleted:true });
      }
      const history = path === list ? { conversations:deps.brainStore.list(current) } : deps.brainStore.detail(current, id);
      await current.reverify();
      return respond(200, { schemaVersion:1, ...history });
    } catch (error) {
      return bossBusinessError(error);
    }
  };
}
