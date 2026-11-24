import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus, wecomMismatchMessage } from '../people.mjs';

const names = {
  'session-info': ['GET'], setup: ['GET', 'POST'], 'sandbox-log': ['GET'], 'ai-shadow': ['GET', 'POST'], onboarding: ['GET'],
};
const errorReply = (status, error, code) => reply(status, { error, code });
export const isR4Endpoint = name => Object.hasOwn(names, name);

export function createR4Routes({ setup, sandbox, ai, devices, staffInstaller, accounts, companyIdentity, wecomLogin, storage, now, logger }) {
  const sessionInfo = role => ({ sandbox: sandbox.settings().enabled, role, setupComplete: setup.complete() });
  function onboarding(session, request) {
    const person = session?.person || accounts.members().find(row => row.role === 'admin' && row.status === 'active');
    const binding = session ? wecomLogin.status(session) : { bindingStatus: wecomBindingStatus(person) };
    const status = binding.bindingStatus;
    const tenant = companyIdentity()?.tenantKey;
    const observed = person && tenant && devices.evidence(tenant).get(person.id);
    const paired = observed?.paired === true;
    const id = new URL(request.url).searchParams.get('collectorPair');
    let pairing;
    if (id && session) {
      try { pairing = devices.pairing(id, person.id); }
      catch (error) { if (![404, 410].includes(error.status)) throw error; }
    }
    const installed = paired || Boolean(pairing);
    const collected = Boolean(status === 'verified' && paired && observed.lastSuccessAt && now() - observed.lastSuccessAt <= 600000);
    const download = staffInstaller.status().url || (status !== 'todo' ? '/sales/team-api/collector?download=1' : '');
    const downloadAction = download ? { type: 'download', url: download } : null;
    const pairAction = pairing && !pairing.confirmed ? { type: 'pair', url: '/sales/team?collectorPair=' + encodeURIComponent(id) } : null;
    return { steps: [
      { id: 'feishu', status: person ? 'done' : 'todo', message: '', action: person ? null : { type: 'login', url: '/sales/team' } },
      { id: 'wecom', status, message: binding.message || (status === 'todo' ? '请绑定你的企业微信账号' :
        status === 'mismatch' ? wecomMismatchMessage : ''),
        action: status === 'todo' || status === 'mismatch' ? { type: 'choose-wecom', url: pairAction?.url || '/sales/team' } : null },
      { id: 'installer', status: installed ? 'done' : 'todo',
        message: installed ? pairing ? '已检测到这台电脑的采集助手' : '账号已有配对的采集助手' : '请下载并安装采集助手',
        action: installed ? null : downloadAction },
      { id: 'collector', status: collected ? 'done' : status === 'mismatch' || paired && observed.lastFailureAt &&
          observed.failureReason !== '等待配对' ? 'error' : 'todo',
        message: collected ? '' : status === 'mismatch' ? wecomMismatchMessage :
          paired ? observed.failureReason || '请在电脑上完成一次采集' : '请确认这台电脑并完成一次采集',
        action: collected ? null : status === 'mismatch' ? { type: 'choose-wecom', url: '/sales/team' } :
          pairAction || (paired ? { type: 'collector', url: '/sales/team?collector=1' } : downloadAction),
        download },
      { id: 'ready', status: installed && collected ? 'done' : 'todo', message: '', action: null },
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
      if (endpoint === 'onboarding') return reply(200, onboarding(session, request));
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
