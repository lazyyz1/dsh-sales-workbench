import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus, wecomMismatchMessage } from '../people.mjs';
import { assertActorCurrent, can, withBrowserWrite } from './authorization.mjs';

const names = {
  'connection-status': ['GET', 'POST'], 'team-login': ['GET', 'POST'],
  'session-info': ['GET'], setup: ['GET', 'POST'], 'ai-shadow': ['GET', 'POST'], onboarding: ['GET'],
  'business-profile': ['GET', 'POST'], 'behavior-quality': ['GET', 'POST'], 'boss-radar': ['GET', 'POST'],
};
const errorReply = (status, error, code) => reply(status, { error, code });
export const isR4Endpoint = name => Object.hasOwn(names, name);

// 只看本次请求切换视角后的 actor。团队可读与全员补传分别对齐日报的 TEAM / ALL 范围。
export function salesCapabilities(actor, pluginRoles) {
  const access = (!pluginRoles || Boolean(pluginRoles.sales)) && can(actor, 'customers:read');
  const viewTeamDaily = access && ['TEAM', 'ALL'].includes(actor.dataScope);
  return { viewTeamDaily, viewTeamDealDetails: viewTeamDaily,
    backfillAllDaily: access && actor.dataScope === 'ALL', qualityReview: access && can(actor, 'quality:review') };
}

export function createR4Routes({ setup, sandbox, ai, accounts, wecomLogin, storage, logger, profile, quality, connectionStatus, connect, teamLogin }) {
  const sessionInfo = role => ({ sandbox: sandbox.settings().enabled, role, setupComplete: setup.complete() });
  function onboarding(session) {
    const person = session?.person || accounts.members().find(row => row.role === 'admin' && row.status === 'active');
    const binding = session ? wecomLogin.status(session) : { bindingStatus: wecomBindingStatus(person) };
    const status = binding.bindingStatus;
    const bindAction = { type: 'choose-wecom', url: '/sales/team' };
    const canEnterWorkbench = Boolean(person && (!session || can(session.actor, 'customers:read') || session.configuredBoardRole));
    return { canEnterWorkbench, steps: [
      { id: 'feishu', status: person ? 'done' : 'todo', message: '', action: person ? null : { type: 'login', url: '/sales/team' } },
      { id: 'wecom', status, message: binding.message || (status === 'todo' ? '建议绑定你的企业微信账号' :
        status === 'mismatch' ? wecomMismatchMessage : status === 'pending-verify' ? '已绑定' : ''),
        action: status === 'todo' || status === 'mismatch' ? bindAction : null },
      { id: 'ready', status: canEnterWorkbench ? 'done' : 'todo', message: '', action: null },
    ] };
  }
  async function handle(endpoint, request, session) {
    const trustedHarness = !session;
    if (!names[endpoint].includes(request.method)) return errorReply(405, '不支持此操作方式', 'METHOD_NOT_ALLOWED');
    // 主管可以看「业务规则」「AI 怎么判断」，但只有超级管理员能改
    const readOnlyView = request.method === 'GET' && ['business-profile', 'ai-shadow'].includes(endpoint) && can(session?.actor, 'customers:read') &&
      session?.actor?.dataScope === 'ALL';
    if (!trustedHarness && !readOnlyView && !['session-info', 'onboarding', 'behavior-quality', 'boss-radar'].includes(endpoint)) {
      if (!can(session.actor, 'settings:manage')) return errorReply(403, '请使用管理员账号操作', 'ADMIN_ONLY');
    }
    const role = trustedHarness ? 'manager' : session.role === 'owner' ? 'admin' : session.role;
    try {
      if (endpoint === 'boss-radar') {
        if (!can(session?.actor, 'boss:board') || !can(session.actor, 'sales:board:read')) return errorReply(403, '需要老板看板权限', 'BOSS_BOARD_REQUIRED');
        const tenant = session?.actor?.tenantId || (session?.person && accounts.directory.get(session.person.id)?.feishu_tenant) ||
          accounts.members().find(row => row.feishu_tenant)?.feishu_tenant || 'default';
        const doc = storage.doc('boss-radar-handled');
        const readMap = () => (storage.readOnly && !storage.sqlite ? {} : doc.get(tenant) || {});
        if (request.method === 'GET') return reply(200, { handled: readMap() });
        if (storage.readOnly) return errorReply(503, storage.unavailable().message, 'STORAGE_READ_ONLY');
        const body = await readBody(request, 65536);
        assertActorCurrent(session?.actor);
        const actorName = session?.person?.name || '管理员';
        const next = await withBrowserWrite(session?.actor, () => storage.transaction(() => {
          const current = { ...readMap() };
          const stamp = new Date().toISOString();
          const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 240;
          if (body?.action === 'mark') {
            if (!validId(body.id)) throw new RequestError(400, '缺少有效的预警编号');
            current[body.id] = { at: stamp, by: actorName, label: String(body.label || '').slice(0, 160) };
          } else if (body?.action === 'mark-many') {
            if (!Array.isArray(body.items) || !body.items.length || body.items.length > 200) throw new RequestError(400, '请选择有效的预警项');
            for (const item of body.items) {
              if (validId(item?.id)) current[item.id] = { at: stamp, by: actorName, label: String(item.label || '').slice(0, 160) };
            }
          } else if (body?.action === 'unmark') {
            if (!validId(body.id)) throw new RequestError(400, '缺少有效的预警编号');
            delete current[body.id];
          } else if (body?.action === 'clear-all') {
            for (const key of Object.keys(current)) delete current[key];
          } else {
            throw new RequestError(400, '请选择有效的雷达处理操作');
          }
          const trimmed = Object.fromEntries(Object.entries(current)
            .sort(([, a], [, b]) => String(b?.at || '').localeCompare(String(a?.at || ''))).slice(0, 500));
          doc.set(tenant, trimmed);
          return trimmed;
        }));
        return reply(200, { ok: true, count: Object.keys(next).length, handled: next });
      }
      if (endpoint === 'session-info') return reply(200, { ...sessionInfo(role),
        ...(session && { capabilities: salesCapabilities(session.actor, session.pluginRoles) }) });
      if (endpoint === 'onboarding') return reply(200, onboarding(session));
      const actor = session?.actor || 'manager';
      if (request.method === 'GET' && endpoint === 'connection-status') return reply(200, await connectionStatus());
      if (request.method === 'GET' && endpoint === 'team-login') return reply(200, await teamLogin.view());
      if (request.method === 'GET') return reply(200, endpoint === 'setup' ? setup.view(request) :
        endpoint === 'business-profile' ? profile.read() : endpoint === 'behavior-quality' ? quality.review(actor) : ai.view());
      if (storage.readOnly) return errorReply(503, storage.unavailable().message, 'STORAGE_READ_ONLY');
      const body = await readBody(request, endpoint === 'business-profile' ? 64000 : 8192);
      assertActorCurrent(session?.actor);
      if (endpoint === 'connection-status') {
        if (body?.action !== 'connect') return errorReply(400, '请选择有效的连接操作', 'INVALID_ACTION');
        return reply(200, await withBrowserWrite(session?.actor, connect));
      }
      if (endpoint === 'team-login') {
        if (body?.action !== 'configure-feishu-team-app') return errorReply(400, '请选择有效的账号操作', 'INVALID_ACTION');
        return reply(200, await withBrowserWrite(session?.actor, () => teamLogin.configure(body)));
      }
      const data = await withBrowserWrite(session?.actor,
        () => endpoint === 'setup' ? setup.handle(request, body, session?.person?.id) :
          endpoint === 'business-profile' ? profile.update(body) :
          endpoint === 'behavior-quality' ? quality.review(actor, body) : ai.update(body));
      return reply(200, data);
    } catch (error) {
      if (error instanceof SyntaxError) return errorReply(400, '请求数据格式有误', 'INVALID_JSON');
      if (typeof error.code === 'string' && /^[A-Z]+(?:_[A-Z]+)+$/.test(error.code) && error.status) {
        return errorReply(error.status, error.message, error.code);
      }
      if (error instanceof RequestError) return errorReply(error.status, error.message, error.status === 400 ? 'INVALID_JSON' : 'REQUEST_FAILED');
      logger.error('[sales-inbox] 设置操作失败', error.code || error.name);
      return errorReply(500, '工作台暂时无法处理此操作', 'INTERNAL_ERROR');
    }
  }
  return { sessionInfo, handle };
}
