import { randomBytes } from 'node:crypto';
import { publicPlugins, allowedPlugins, officePlugins, isOfficeAdmin } from '../plugins-registry.mjs';
import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';
import { staffQrPng } from './staff-qr.mjs';

const methods = new Map([
  ...['plugins', 'me', 'wecom/finish', 'admin/employees', 'admin/unclaimed', 'admin/offboarding'].map(path => [path, 'GET']),
  ...['login/start', 'login/poll', 'enter', 'logout', 'wecom/start', 'wecom/primary', 'wecom/unbind', 'admin/roles',
    'admin/unclaimed/assign', 'admin/unclaimed/ignore', 'admin/unclaimed/restore', 'admin/settings',
    'admin/offboarding/successor', 'admin/offboarding/wecom-confirm', 'admin/offboarding/retry'].map(path => [path, 'POST']),
]);
const errorCode = { 400: 'INVALID_INPUT', 401: 'LOGIN_REQUIRED', 403: 'ACCESS_DENIED', 404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED', 409: 'CONFLICT', 413: 'BODY_TOO_LARGE', 415: 'INVALID_CONTENT_TYPE',
  429: 'TOO_MANY_REQUESTS', 502: 'UPSTREAM_ERROR', 503: 'SERVICE_UNAVAILABLE' };
const errorReply = (status, error, code) => reply(status, { error, code: code || errorCode[status] || 'OFFICE_ERROR' });
const flowCookie = (key, age, secure) => 'office_login=' + key + '; Path=/office-api/login; HttpOnly; SameSite=Strict; Max-Age=' +
  age + (secure ? '; Secure' : '');
const showAccount = ({ corpId, userId, name, primary, status }) => ({ corpId, userId, name, primary, status });
const ok = () => reply(200, { ok: true });
const denied = plugin => '你没有' + plugin.name + '岗位权限，请联系管理员';

export function createOfficeApi({ accounts, feishuLogin, wecomLogin, wecomLoginConfig, companyIdentity,
  offboarding, hrRoles, storage, officeConfig = {}, workPulseAvailable = false, workJournalAvailable = false,
  salesEnabled = true, now = Date.now, logger = console }) {
  const flows = new Map();
  const directory = accounts.directory;
  const tenant = () => companyIdentity()?.tenantKey;
  const pluginAvailable = plugin => plugin.id === 'work-pulse' ? workPulseAvailable
    : plugin.id === 'work-journal' ? workJournalAvailable : plugin.id !== 'sales' || salesEnabled;
  const entryPlugin = id => officePlugins.find(plugin => plugin.id === id && plugin.status === 'ready' && pluginAvailable(plugin));
  function rolesFor(person) {
    const hrRole = person?.status === 'active' && person.feishu_tenant === tenant() ? hrRoles?.role(person) : null;
    const roles = accounts.officeRolesFor(person, workJournalAvailable ? { ...officeConfig, workJournalAvailable } : officeConfig, hrRole);
    if (!salesEnabled) {
      delete roles.sales;
      if (roles.company === 'sales_admin') delete roles.company;
    }
    return roles;
  }
  const localPerson = id => {
    const person = typeof id === 'string' && directory?.get(id);
    return person && person.feishu_tenant === tenant() ? person : null;
  };
  const profile = person => {
    const cached = storage.doc('office-directory-state').get('profile:' + person.id);
    return { id: person.id, name: person.name, department: cached?.department || person.department || '' };
  };
  const outstanding = (plugin, person) => plugin.steps.filter(step => step !== 'wecom' ||
    !directory.wecomAccounts(person.id).some(row => row.bindingStatus === 'verified'));
  const resolveSession = async cookie => accounts.teamSession(cookie, await feishuLogin.teamAppId(), tenant());
  function context(session) {
    const person = localPerson(session?.person.id);
    if (!person || person.status !== 'active') throw new RequestError(401, '请先用公司飞书登录');
    const roles = rolesFor(session.salesRevoked ? { ...person, sales_removed: 1 } : person);
    const plugins = allowedPlugins(roles).filter(pluginAvailable);
    const pendingSteps = officePlugins.filter(plugin => plugins.some(row => row.id === plugin.id))
      .flatMap(plugin => outstanding(plugin, person));
    return { employee: profile(person), roles, plugins, pendingSteps,
      wecomAccounts: directory.wecomAccounts(person.id).map(showAccount) };
  }
  async function internalSession(request) {
    const session = await resolveSession(request.headers.get('cookie'));
    if (!session) return errorReply(401, '请先用公司飞书登录');
    const data = context(session);
    const employmentEpoch = storage.read(db => db.prepare("SELECT coalesce(max(id), 0) AS epoch FROM people_events WHERE person_id = ? AND type = 'enable'")
      .get(data.employee.id).epoch);
    return reply(200, { ...data, personId: data.employee.id, isAdmin: isOfficeAdmin(data.roles),
      pluginRoles: data.roles, roles: session.roles ?? [session.role], tenantId: tenant(), employmentEpoch,
      feishuUserId: localPerson(data.employee.id).feishu_user_id });
  }

  // 岗位选择与发起浏览器分别绑定，知道轮询编号或扫过二维码都无法单独领取会话。
  async function login(path, request, body) {
    const secure = new URL(request.url).protocol === 'https:';
    for (const [id, flow] of flows) if (flow.until <= now()) flows.delete(id);
    if (path === 'login/start') {
      const plugin = entryPlugin(body.plugin);
      if (!plugin) return errorReply(400, '请选择已开放的岗位');
      if (flows.size >= 128) return errorReply(429, '扫码请求较多，请稍后再试');
      const started = await feishuLogin.web(new Request(request.url), 'feishu-start', secure);
      const data = await started.json();
      if (!started.ok) return errorReply(started.status, data.error, data.code);
      const proof = started.headers.getSetCookie().map(value => /^sales_feishu_flow=([\w-]{32});/.exec(value)?.[1]).find(Boolean);
      if (!proof || URL.parse(data.url)?.protocol !== 'https:') return errorReply(502, '飞书未返回有效授权链接');
      const flow = randomBytes(24).toString('base64url');
      flows.set(flow, { proof, plugin, until: data.expiresAt });
      // 特别长的已授权 HTTPS 链接仍可直接打开。
      const qr = Buffer.byteLength(data.url) <= 520 ? staffQrPng(data.url) : null;
      const response = reply(200, { flow, qr, url: data.url, interval: data.interval });
      response.headers.set('set-cookie', flowCookie(proof, Math.ceil((data.expiresAt - now()) / 1000), secure));
      return response;
    }
    const flow = flows.get(body.flow);
    const cookies = (request.headers.get('cookie') || '').split(';').map(s => s.trim());
    if (!flow || !cookies.includes('office_login=' + flow.proof)) return reply(200, { state: 'expired', error: '扫码已过期，请重新登录', code: 'FLOW_EXPIRED' });
    if (flow.busy) return reply(200, { state: 'waiting' });
    flow.busy = true;
    try {
      const poll = new Request(request.url, { headers: { cookie: 'sales_feishu_flow=' + flow.proof } });
      const result = await feishuLogin.web(poll, 'feishu-poll', secure,
        person => rolesFor(person)[flow.plugin.id] ? null : errorReply(403, denied(flow.plugin), 'PLUGIN_DENIED'),
        async (person, identity) => {
          await offboarding?.refreshProfile(person);
          const current = localPerson(person.id);
          if (current?.status !== 'active') return errorReply(403, '该员工已离职，请联系管理员', 'EMPLOYEE_DISABLED');
          if (hrRoles && identity.name) {
            try { await hrRoles.migrate(current, identity.name); }
            catch (error) {
              if (flow.plugin.id === 'hr') return errorReply(error.status || 503, '暂时无法核实人事权限，请联系公司管理员', 'HR_VERIFICATION_UNAVAILABLE');
              logger.warn?.('[公司工作台] 人事身份未能核实', error.code || error.name);
            }
          }
        });
      const data = await result.json();
      if (result.ok && data.phase) return reply(200, { state: 'waiting' });
      flows.delete(body.flow);
      let response;
      if (result.ok) {
        const cookie = result.headers.getSetCookie().find(value => value.startsWith('sales_workbench='));
        const session = cookie && await resolveSession(cookie);
        if (!session) return errorReply(401, '登录会话已失效，请重新扫码');
        const person = localPerson(session.person.id);
        if (!person || person.status !== 'active') return reply(200, { state: 'denied', error: '该员工已停用，请联系管理员', code: 'EMPLOYEE_DISABLED' });
        accounts.currentSession(session);
        if (!context(session).roles[flow.plugin.id]) {
          accounts.logout(session, secure);
          response = reply(200, { state: 'denied', error: denied(flow.plugin), code: 'PLUGIN_DENIED' });
        } else {
          response = reply(200, { state: 'ok', employee: profile(person),
            next: { step: outstanding(flow.plugin, person)[0] || null, entry: flow.plugin.entry } });
          response.headers.append('set-cookie', cookie);
          if (wecomLogin) response.headers.append('set-cookie', wecomLogin.clearOfficeCookie(new URL(request.url).origin));
        }
      } else if ([403, 410].includes(result.status)) {
        response = reply(200, { state: result.status === 410 ? 'expired' : 'denied', error: data.error, code: data.code || errorCode[result.status] || 'FLOW_EXPIRED' });
      } else response = errorReply(result.status, data.error, data.code);
      response.headers.append('set-cookie', flowCookie('', 0, secure));
      return response;
    } finally { flow.busy = false; }
  }

  async function handle(request) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.slice('/office-api/'.length);
      if (!methods.has(path)) return errorReply(404, '找不到此操作');
      if (!salesEnabled && (path.startsWith('wecom/') || path.startsWith('admin/unclaimed') ||
          path === 'admin/offboarding/wecom-confirm' || path === 'admin/offboarding/successor')) return errorReply(404, '找不到此操作');
      if (methods.get(path) !== request.method) return errorReply(405, '操作方式不支持');
      if (path === 'plugins') return reply(200, { plugins: publicPlugins()
        .filter(plugin => workJournalAvailable || plugin.id !== 'work-journal')
        .map(plugin => pluginAvailable(plugin) ? plugin : { ...plugin, status: 'soon' }) });
      if (storage.readOnly || !directory) return errorReply(503, '员工数据库暂不可用');
      let body = {};
      if (request.method === 'POST') {
        const origin = request.headers.get('origin');
        if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') return errorReply(403, '请在公司工作台内操作');
        if (request.body && request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return errorReply(415, '请提交 JSON 数据');
        body = await readBody(request);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return errorReply(400, '提交内容格式有误');
      }
      if (path.startsWith('login/')) return await login(path, request, body);
      if (path === 'wecom/finish') return await wecomLogin.officeFinish(request, id => Boolean(rolesFor(localPerson(id)).sales), resolveSession);
      const session = await resolveSession(request.headers.get('cookie'));
      if (path === 'logout') {
        const response = accounts.logout(session, url.protocol === 'https:');
        if (wecomLogin) response.headers.append('set-cookie', wecomLogin.clearOfficeCookie(url.origin));
        return response;
      }
      const data = context(session);
      if (path === 'me') return reply(200, data);
      const actor = accounts.currentSession(session);
      if (path === 'enter') {
        const plugin = entryPlugin(body.plugin);
        if (!plugin) return errorReply(400, '请选择已开放的岗位');
        if (plugin.id === 'hr' && !data.roles.hr) await hrRoles?.migrate(localPerson(actor));
        const current = context(await resolveSession(request.headers.get('cookie')));
        if (!current.roles[plugin.id]) return errorReply(403, denied(plugin), 'PLUGIN_DENIED');
        return reply(200, { employee: current.employee, next: { step: plugin.steps.find(step => current.pendingSteps.includes(step)) || null, entry: plugin.entry } });
      }
      if (path.startsWith('wecom/')) {
        if (!data.roles.sales) return errorReply(403, '你没有销售岗位权限，请联系管理员');
        if (path === 'wecom/start') {
          const result = wecomLogin.begin(session, url.origin);
          return result.ok ? result : errorReply(result.status, (await result.json()).error);
        }
        if (path === 'wecom/primary') directory.primaryWecom(actor, body.userId);
        else directory.unbindWecom(actor, body.userId);
        return ok();
      }
      if (!isOfficeAdmin(data.roles)) return errorReply(403, '此操作需要公司管理员或销售超级管理员权限');
      if (path === 'admin/roles') {
        if (data.roles.company !== 'admin') return errorReply(403, '分配人事权限需要公司管理员身份');
        if (body.plugin !== 'hr' || ![null, 'admin', 'reviewer', 'staff'].includes(body.role) ||
            (body.actorId !== undefined && (typeof body.actorId !== 'string' || !body.actorId.trim()))) return errorReply(400, '请选择有效的人事角色和账号');
        const person = localPerson(body.employeeId);
        if (!person) return errorReply(404, '找不到本公司的员工');
        if (person.status !== 'active') return errorReply(409, '只能给公司在职员工分配人事权限');
        if (!hrRoles) return errorReply(503, '尚未配置人事权限数据库');
        return reply(200, hrRoles.assign(person, { role: body.role, actorId: body.actorId }, localPerson(actor)));
      }
      if (path === 'admin/employees') {
        const counts = new Map();
        for (const [, row] of salesEnabled ? storage.doc('collector-devices').entries() : []) {
          if (row.tenant === tenant() && row.revokedAt == null && row.signingKey) counts.set(row.personId, (counts.get(row.personId) || 0) + 1);
        }
        const employees = accounts.members().filter(person => person.feishu_tenant === tenant()).map(person => {
          const roles = rolesFor(person);
          const pluginStates = {};
          for (const plugin of officePlugins.filter(row => row.status === 'ready' &&
            (row.id !== 'work-journal' || workJournalAvailable))) {
            const role = roles[plugin.id] || null;
            const status = person.status === 'disabled' ? 'disabled' : plugin.id === 'sales' && person.sales_removed ? 'removed' : role ? 'active' : 'unassigned';
            pluginStates[plugin.id] = { status, role };
          }
          return { ...profile(person), status: person.status, roles, pluginStates,
            wecomAccounts: directory.wecomAccounts(person.id, { includeUnbound: true }).map(showAccount), devices: counts.get(person.id) || 0 };
        });
        return reply(200, { employees, unboundHrAccounts: data.roles.company === 'admin' ? hrRoles?.unboundActors() || [] : [] });
      }
      if (path.startsWith('admin/unclaimed')) {
        const corp = wecomLoginConfig().corpId;
        if (path === 'admin/unclaimed') {
          const includeIgnored = url.searchParams.get('includeIgnored') === '1';
          return reply(200, { accounts: directory.unclaimed(corp || '', { includeIgnored }).map(({ ignored, ...row }) => includeIgnored ? { ...row, ignored } : row) });
        }
        if (!corp) return errorReply(409, '请先配置企业微信企业身份');
        if (!body.userId || typeof body.userId !== 'string') return errorReply(400, '请选择企微账号');
        if (path.endsWith('/assign')) {
          if (!rolesFor(localPerson(body.employeeId)).sales) return errorReply(400, '请选择本公司在职销售员工');
          directory.assignUnclaimed(corp, body.userId, body.employeeId, actor);
        } else if (path.endsWith('/ignore')) directory.ignoreUnclaimed(corp, body.userId, actor);
        else directory.restoreUnclaimed(corp, body.userId, actor);
        return ok();
      }
      if (path === 'admin/offboarding') return reply(200, offboarding.list());
      if (path === 'admin/settings') return reply(200, await offboarding.setSettings(body, actor));
      if (!localPerson(body.employeeId)) return errorReply(404, '找不到本公司的员工');
      if (path.endsWith('/successor')) {
        if (!rolesFor(localPerson(body.successorId)).sales) return errorReply(400, '请选择本公司在职销售员工');
        return reply(200, await offboarding.changeSuccessor(body.employeeId, body.successorId, actor));
      }
      return reply(200, path.endsWith('/retry') ? await offboarding.retry(body.employeeId, actor) : await offboarding.confirm(body.employeeId, actor));
    } catch (error) {
      if (!(error instanceof RequestError)) logger.error('[公司工作台] 接口请求失败', error.code || error.name);
      return errorReply(error.status || 500, error instanceof RequestError ? error.message : '工作台暂时不可用', error instanceof RequestError && error.code);
    }
  }
  return { handle, internalSession };
}
