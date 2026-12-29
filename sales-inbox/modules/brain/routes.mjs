import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { invalid, jsonBody, parameters, wrongMethod } from '../mobile-api/shared.mjs';
import { resolveBossBrainActor } from './auth.mjs';
import { bossDirectivesEnabled } from './policy.mjs';
import { label } from './tools/sales-roster.mjs';
import { eligibleAssignees } from '../directives/adapters/sales.mjs';
import { bossCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { createBrainOrchestrator } from './orchestrator.mjs';
import { createBrainTurnProgress } from './turn-progress.mjs';
import { withVoiceBody, transcribeVoice } from '../voice-input/index.mjs';
import { BOSS_BRAIN_BODY_LIMIT, BOSS_VOICE_BODY_LIMIT, bossMethods, brainRoot, directivesRoot,
  isBossDirectivesPath, isBossVoicePath, isJson, validClientRequestId } from './contract.mjs';

export { BOSS_BRAIN_BODY_LIMIT, isBossBrainPath, isBossDirectivesPath, isBossBusinessApiPath } from './contract.mjs';

function respond(status, body) {
  const response = reply(status, body);
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export function bossBusinessError(error) {
  if (error instanceof RequestError && (error.status < 500 ||
      ['BOSS_BRAIN_UNAVAILABLE','BOSS_BRAIN_PAUSED','VOICE_UNAVAILABLE','VOICE_ASR_UNAVAILABLE'].includes(error.code)))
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
  const { message, conversationId, idempotencyKey, clientRequestId } = body;
  const valid = (value, min, max) => typeof value === 'string' && value.trim() &&
    [...value].length >= min && [...value].length <= max && !value.includes('\0');
  if (Object.keys(body).some(key => !['message','conversationId','idempotencyKey','clientRequestId'].includes(key)) ||
      (clientRequestId !== undefined && !validClientRequestId(clientRequestId)) ||
      !valid(message, 1, 1000) || !valid(idempotencyKey, 8, 128) ||
      (conversationId !== undefined && (typeof conversationId !== 'string' || !/^[\w-]{1,128}$/.test(conversationId))))
    throw invalid();
  return { message, conversationId, idempotencyKey, clientRequestId };
}

export function createBossBusinessApi(deps, env) {
  // Saved replies may contain cohort figures, drafts and receipts. Scope
  // their history and idempotent replays to the same grants as the tools.
  const authDeps = { ...deps, historyScope:id => {
    const cohort = bossCohortEnabled(env, id);
    return bossDirectivesEnabled(env, id) ? { cohort, directives:true } : cohort;
  } };
  const { turnProgress = createBrainTurnProgress({ now:deps.now }) } = deps;
  const chat = createBrainOrchestrator({ ...deps, turnProgress });
  const progress = brainRoot + '/progress/';
  const list = brainRoot + '/conversations';
  return async request => {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const methods = bossMethods(path);
      if (!methods.length) return respond(404, { code:'NOT_FOUND', error:'找不到此操作' });
      if (!methods.includes(request.method)) throw wrongMethod();
      const directives = isBossDirectivesPath(path);
      const polling = path.startsWith(progress);
      const actor = await resolveBossBrainActor({ request, deps:authDeps, env,
        requireSwitch:directives ? 'directives' : 'brain', touch:!polling });
      if (isBossVoicePath(path)) {
        if (url.search) throw invalid();
        return await withVoiceBody(request, BOSS_VOICE_BODY_LIMIT, async buffer => {
          const current = await actor.reverify();
          const result = await transcribeVoice(deps.voiceInput, buffer, current, request.signal);
          await current.reverify();
          return respond(200, result);
        });
      }
      const body = await validateBody(request);
      if (url.search && path !== directivesRoot) throw invalid();
      const modelConfigured = path === brainRoot + '/meta' && deps.hasModel();
      const current = await actor.reverify();
      if (polling) {
        const result = turnProgress && turnProgress.read({ ...current, businessDate:deps.businessDate() },
          path.slice(progress.length));
        await actor.reverify();
        return result ? respond(200, result) : respond(404, { code:'NOT_FOUND', error:'找不到此操作' });
      }
      if (directives) {
        const bus = deps.directiveBus;
        const [id, action] = path.slice(directivesRoot.length + 1).split('/');
        const result = path === directivesRoot
          ? bus.listForBoss(current, parameters(url.searchParams, ['status','id','department','assigneePersonId']))
          : id === 'draft' ? bus.createDraft(current, body)
          : action === 'confirm' ? bus.confirmDraft(current, id, body)
          : action === 'cancel' ? bus.cancelByBoss(current, id, body)
          : bus.editDraft(current, id, body);
        await current.reverify();
        return respond(200, result);
      }
      if (path === brainRoot + '/meta') {
        const directivesEnabled = bossDirectivesEnabled(env, current.personId);
        const assignees = directivesEnabled ? eligibleAssignees(deps.accounts, current.tenantKey)
          .map(p => ({ personId:p.id, name:label(p.name) || null })) : undefined;
        return respond(200, {
          schemaVersion:1, enabled:true, contextId:current.contextId, scopeLevel:actor.scopeLevel, modelConfigured,
          directivesEnabled, assignees, voiceInputEnabled:Boolean(deps.voiceInput?.enabled?.()),
          turnProgressEnabled:Boolean(turnProgress),
          ...deps.brainTools.listPublicMeta(current), quickPrompts:['今天的销售情况如何？', '哪些新客需要核实跟进情况？',
            ...(directivesEnabled ? ['我安排的交办谁完成了？'] : [])],
        });
      }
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
