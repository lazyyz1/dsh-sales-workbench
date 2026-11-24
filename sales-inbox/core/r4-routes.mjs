import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';

const names = {
  'session-info': ['GET'], setup: ['GET', 'POST'], 'sandbox-log': ['GET'], 'ai-shadow': ['GET', 'POST'], onboarding: ['GET'],
};
const errorReply = (status, error, code) => reply(status, { error, code });
export const isR4Endpoint = name => Object.hasOwn(names, name);

export function createR4Routes({ setup, sandbox, ai, devices, accounts, companyIdentity, wecomLogin, storage, now, logger }) {
  const sessionInfo = role => ({ sandbox: sandbox.settings().enabled, role, setupComplete: setup.complete() });
  function onboarding(session) {
    const person = session?.person || accounts.members().find(row => row.role === 'admin' && row.status === 'active');
    const linked = session ? wecomLogin.status(session).linked : Boolean(person?.wecom_user_id);
    const tenant = companyIdentity()?.tenantKey;
    const observed = person && tenant && devices.evidence(tenant).get(person.id);
    const collected = Boolean(linked && observed?.lastSuccessAt && now() - observed.lastSuccessAt <= 600000);
    return { steps: [
      { id: 'feishu', status: 'done' },
      { id: 'wecom', status: linked ? 'done' : 'todo', message: linked ? '' : '请扫码绑定企业微信' },
      { id: 'collector', status: collected ? 'done' : observed?.lastReportAt && observed.outcome !== 'success' ? 'error' : 'todo',
        message: collected ? '' : observed?.failureReason || '请下载采集助手，配对后完成一次采集',
        download: '/sales/team-api/collector?download=1' },
      { id: 'ready', status: linked && collected ? 'done' : 'todo' },
    ] };
  }
  async function handle(endpoint, request, session) {
    const trustedHarness = !session;
    if (!names[endpoint].includes(request.method)) return errorReply(405, '不支持此操作方式', 'METHOD_NOT_ALLOWED');
    if (!trustedHarness && !['session-info', 'onboarding'].includes(endpoint) && session.role !== 'admin') {
      return errorReply(403, '请使用管理员账号操作', 'ADMIN_ONLY');
    }
    const role = trustedHarness ? 'manager' : session.role === 'owner' ? 'admin' : session.role;
    try {
      if (endpoint === 'session-info') return reply(200, sessionInfo(role));
      if (endpoint === 'onboarding') return reply(200, onboarding(session));
      if (endpoint === 'sandbox-log') return reply(200, sandbox.list(new URL(request.url)));
      if (request.method === 'GET') return reply(200, endpoint === 'setup' ? setup.view(request) : ai.view());
      if (storage.readOnly) return errorReply(503, storage.unavailable().message, 'STORAGE_READ_ONLY');
      const body = await readBody(request);
      return reply(200, endpoint === 'setup' ? await setup.handle(request, body) : ai.update(body));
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
