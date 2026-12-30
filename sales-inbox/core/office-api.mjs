import { createAccountReassignment } from './account-reassignment.mjs';
import { createClaimOrders } from './wecom-claim-orders.mjs';
import { createAccountRetirement } from './account-retirement.mjs';
import { createDirectorySync } from './wecom-directory-sync.mjs';
import { createOwnershipReview } from './wecom-ownership-review.mjs';
import { verifyClaimDetails } from '../modules/intake-master/claim-details.mjs';
import { accountHistory } from '../wecom-account-history.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { addRestriction, setAddRestriction } from '../wecom-add-restrictions.mjs';
import { actorContext } from './authorization.mjs';
import { auditPerson } from '../people.mjs';
import { publicPlugins, allowedPlugins, officePlugins, isHarnessAdmin, isOfficeAdmin, isSalesDelegate } from '../plugins-registry.mjs';
import { governedSales } from '../sales-access-policy.mjs';
import { singleReception, receptionState, receptionPilot, receptionProtected, receptionProtectedTenant } from '../single-reception.mjs';
import { followupPool } from '../followup-pool.mjs';
import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';
import { staffQrPng } from './staff-qr.mjs';
import { feishuAuthorization, feishuUserInfo } from './feishu-oauth.mjs';
import { salesHandover } from './sales-handover.mjs';
import { isMediaHotDisabled } from './external-proof.mjs';

const methods = new Map([
  ...['admin/wecom-ownership-review', 'admin/wecom-reassignments', 'admin/wecom-claims', 'plugins', 'me', 'media-entry', 'wecom/finish', 'admin/employees', 'admin/unclaimed', 'admin/offboarding',
    'admin/wecom-directory','admin/offboarding/details','admin/archive','admin/archive/overview'].map(path => [path, 'GET']),
  ...['login/start', 'login/poll', 'enter', 'logout', 'wecom/start', 'wecom/primary', 'wecom/unbind', 'admin/roles',
    'admin/wecom-reassignments/prepare','admin/wecom-reassignments/authorize','admin/wecom-reassignments/cancel',
    'admin/wecom-claims/prepare','admin/wecom-claims/authorize','admin/wecom-claims/cancel','admin/wecom-claims/retry',
    'admin/wecom-ownership-review/check', 'admin/wecom-directory/sync', 'admin/wecom-retirement/preview', 'admin/wecom-retirement/confirm',
    'admin/reception/preview', 'admin/reception/confirm',
    'admin/unclaimed/preview', 'admin/unclaimed/assign', 'admin/unclaimed/ignore', 'admin/unclaimed/restore', 'admin/settings',
    'admin/sales-policy', 'admin/sales-policy/preview', 'admin/sales-access', 'admin/sales-manager', 'wecom/restriction', 'admin/wecom-restriction',
    'admin/offboarding/account','wecom/accept','admin/offboarding/successor', 'admin/offboarding/wecom-confirm', 'admin/offboarding/retry',
    'wecom/transfers','admin/transfer/check','admin/transfer/confirm','admin/archive/retry','admin/archive/folder','admin/offboarding/approve-unmatched'].map(path => [path, 'POST']),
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

export function createOfficeApi({ directorySync, ownershipReview, accounts, feishuLogin, mobileFeishu, readSyncConfig, claimFetch, wecomLogin, wecomLoginConfig, companyIdentity, verifyDesktop,
  offboarding, followup, customerAccess, publish, hrRoles, storage, officeConfig = {}, workPulseAvailable = false, workJournalAvailable = false,
  external, env = process.env, salesEnabled = true, now = Date.now, logger = console }) {
  const flows = new Map();
  const directory = accounts.directory;
  const tenant = () => companyIdentity()?.tenantKey;
  const review = ownershipReview ?? createOwnershipReview({storage,accounts,customerAccess,offboarding,tenant,
    config:wecomLoginConfig,office:officeConfig,credentials:readSyncConfig,env,now});
  const workDirectory = directorySync ?? createDirectorySync({ storage, directory, tenant,
    config: wecomLoginConfig, env, now, fetchImpl:claimFetch });
  const claims = createClaimOrders({storage,accounts,tenant,corp:()=>wecomLoginConfig?.()?.corpId,
    office:officeConfig,salesRole:p=>baseRolesFor(p,false).sales,audit:auditPerson,readSyncConfig,fetchImpl:claimFetch,now,env});
  const seats = createAccountReassignment({storage,accounts,tenant,corp:()=>wecomLoginConfig?.()?.corpId,
    office:officeConfig,salesRole:p=>baseRolesFor(p,false).sales,audit:auditPerson,now,env});
  const retirementEnabled = () => env.DSH_SALES_WECOM_ACCOUNT_RETIRE === '1';
  const mediaLive = () => Boolean(external) && !isMediaHotDisabled(env, now);
  const pilot = () => salesEnabled && receptionPilot(officeConfig, tenant());
  const reception = person => singleReception(officeConfig, person)
    ? { receptionState: receptionState(officeConfig, person) } : {};
  function pendingCustomers(corp, company, actor, session, role) {
    if (!customerAccess) return new Map();
    const scope = customerAccess.snapshot({
      actor: actorContext(actor, role, () => accounts.currentSalesSession(session), { tenantId: company }),
      session: { sessionKind: 'sales_pc' }, workspaceTenant: tenant,
      ownerTenantFor: id => directory.get(id)?.feishu_tenant,
    });
    const inPool = followupPool(storage);
    const rows = storage.read(db => db.prepare(`SELECT u.user_id,c.id,c.body
      FROM unclaimed_wecom_accounts u JOIN customers c ON c.owner_id=u.owner_key
      WHERE u.corp_id=? AND (u.tenant_key IS NULL OR u.tenant_key=?)
        AND (c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=?)
        AND c.body->>'$.wecom.corpId'=u.corp_id AND c.body->>'$.wecom.memberId'=u.user_id
      ORDER BY c.body->>'$.enteredAt' DESC, c.id`).all(corp,company,company));
    return Map.groupBy(rows.flatMap(row => {
      const card = JSON.parse(row.body);
      if (card.id !== row.id || !scope.access(card)) return [];
      return [{ userId: row.user_id, suffix: row.id.slice(-8), enteredAt: card.enteredAt,
        restricted: Boolean(card.crmV2?.contactRestricted), inPool: inPool(card),
        review: Boolean(card.wecom?.transferReview || card.wecom?.pendingInheritance || card.wecom?.removed) }];
    }), row => row.userId);
  }
  const accountView = row => ({ ...showAccount(row), bindingStatus: row.bindingStatus,
    ...accountHistory(storage,tenant(),row.corpId,row.userId),
    restriction: row.status === 'active' ? addRestriction(storage, tenant(), row.corpId, row.userId, now()) : null });
  const pluginAvailable = plugin => plugin.id === 'media' ? mediaLive()
    : plugin.id === 'work-pulse' ? workPulseAvailable
    : plugin.id === 'work-journal' ? workJournalAvailable : plugin.id !== 'sales' || salesEnabled;
  const entryPlugin = id => officePlugins.find(plugin => plugin.id === id && plugin.status === 'ready' && pluginAvailable(plugin));
  const canManageMedia = roles => env.OFFICE_MEDIA_STATE_FILE
    ? env.OFFICE_MEDIA_MANUAL_GRANTS === 'true' && roles?.sales === 'admin'
    : external?.superAdminUnrestricted === true ? roles?.sales === 'admin' : roles?.company === 'admin';
  function baseRolesFor(person, includeHr = true) {
    let hrRole = null;
    if (includeHr && person?.status === 'active' && person.feishu_tenant === tenant()) {
      try { hrRole = hrRoles?.role(person); }
      catch { logger.warn?.('[office] 人事角色未能核实，本次不授予人事访问'); }
    }
    const roles = accounts.officeRolesFor(person, workJournalAvailable ? { ...officeConfig, workJournalAvailable } : officeConfig, hrRole);
    if (!salesEnabled) {
      delete roles.sales;
      if (['sales_admin','sales_delegate'].includes(roles.company)) delete roles.company;
    }
    return roles;
  }
  function rolesFor(person, includeHr = true) {
    const roles = baseRolesFor(person, includeHr);
    try {
      if (mediaLive() && person && person.feishu_tenant === tenant() && external.read(person, roles).roles.includes('member')) {
        roles.media = 'member';
      }
    } catch { logger.warn?.('[office] media directory unavailable'); }
    return roles;
  }
  const localPerson = id => {
    const person = typeof id === 'string' && directory?.get(id);
    return person && person.feishu_tenant === tenant() ? person : null;
  };
  function salesManagement(roles, session) {
    const governed = governedSales(officeConfig, tenant());
    const available = salesEnabled && !session.salesView && !session.salesRevoked;
    const superAdmin = available && roles.sales === 'admin';
    const policy = governed ? superAdmin : salesEnabled && roles.company === 'admin';
    return { governed, manageDepartments:policy, manageManagers:governed && superAdmin,
      manageSales:policy || governed && available && isSalesDelegate(roles),
      manageSettings:governed ? superAdmin : isHarnessAdmin(roles) };
  }
  const transfers = corp => salesHandover({ storage,rolesFor,localPerson,now,tenant:tenant(),corp,offboarding,publish });
  const accessVersion = person => createHash('sha256').update(JSON.stringify([tenant(),person.id,person.status,
    person.sales_epoch,person.sales_removed,rolesFor(person,false).sales,accounts.salesPolicy.decision(person,officeConfig).source,
    storage.doc('office-sales-grants').get(person.id)?.departmentId,
    storage.doc('office-sales-grants').get(person.id)?.enabled,
    storage.doc('office-directory-state').get('profile:' + person.id)?.primaryDepartmentId,
    accounts.salesPolicy.policy(tenant()).version])).digest('hex');
  function bindingSetup() {
    const cfg=wecomLoginConfig?.() || {};
    const missing=[];
    if (!cfg.corpId) missing.push('企业编号');
    if (!/^\d{5,20}$/.test(String(cfg.agentId || ''))) missing.push('应用编号');
    if (!cfg.redirectUrl) missing.push('可信回调地址');
    if (!(cfg.agentSecret || cfg.secret)) missing.push('应用凭证');
    if (!cfg.enabled && !missing.length) missing.push('应用配置有效性');
    return { enabled:!!cfg.enabled, missing };
  }
  // Display and coverage only. This never grants a role or bypasses work-account verification.
  const wecomExempt = (person, roles) => roles.sales === 'admin' && roles.boss === 'boss' &&
    officeConfig.employeeRoles?.[person.id]?.salesReception !== true && !person.wecomAccounts?.length;
  const profile = person => {
    const cached = storage.doc('office-directory-state').get('profile:' + person.id);
    const primary = cached?.primaryDepartmentId ??
      (cached?.departmentIds?.length === 1 ? cached.departmentIds[0] : null);
    const department = primary === '0' ? '公司直属' : cached?.departmentNames?.[primary] ||
      (primary && cached?.departmentIds?.length > 1 ? '主部门名称待核实' : cached?.department || person.department || '');
    return { id: person.id, name: person.name, department };
  };
  async function resolveSession(cookie, { touch = true } = {}) {
    const appId = await feishuLogin.teamAppId();
    const tenantKey = tenant();
    if (!touch && (!appId || !tenantKey)) throw new RequestError(503, '无法核验公司登录');
    return touch ? accounts.teamSession(cookie, appId, tenantKey) : accounts.readTeamSession(cookie, appId, tenantKey);
  }
  const readTeamSession = cookie => resolveSession(cookie, { touch:false });
  function unbindImpact(employee, row) {
    return storage.read(db => {
      const customers = db.prepare(`SELECT id FROM customers WHERE owner_id=?
        AND body->>'$.wecom.corpId'=? AND body->>'$.wecom.memberId'=? AND
        (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=?) ORDER BY id`)
        .all(employee,row.corpId,row.userId,tenant()).map(r=>r.id);
      const related = customers.length ? db.prepare(`WITH owned AS (SELECT value id FROM json_each($ids))
        SELECT 'task' kind,key,version FROM documents WHERE namespace='customer-followup-tasks'
          AND body->>'$.customerId' IN (SELECT id FROM owned)
          AND body->>'$.state' NOT IN ('done','cancelled','superseded','failed')
        UNION ALL SELECT 'task',d.key,d.version FROM owned JOIN documents d
          ON d.namespace='a-followup-plans-v1' AND d.key=json_array($tenant,$corp,owned.id), json_each(d.body) plan
          WHERE plan.value->>'$.state' IN ('open','retry')
        UNION ALL SELECT 'file',key,version FROM documents WHERE namespace='customer-followup-bindings'
          AND substr(key,1,instr(key,'|')-1) IN (SELECT id FROM owned)
        ORDER BY 1,2,3`).all({ids:JSON.stringify(customers),tenant:tenant(),corp:row.corpId}) : [];
      const version = createHash('sha256').update(JSON.stringify([employee,tenant(),row.corpId,row.userId,row.boundAt,customers,related])).digest('hex');
      const files = related.filter(r=>r.kind==='file').length;
      return { ownedCustomers:customers.length, unbindImpact:{tasks:related.length-files,files,version} };
    });
  }
  function context(session, includeImpact = false, salesOnly = false) {
    const person = localPerson(session?.person.id);
    if (!person || person.status !== 'active') throw new RequestError(401, '请先用公司飞书登录');
    const subject = session.salesRevoked ? { ...person, sales_removed: 1 } : person;
    const roles = salesOnly ? baseRolesFor(subject,false) : rolesFor(subject);
    if (session.boardReauthRequired) delete roles.boss;
    const plugins = allowedPlugins(roles, mediaLive()).filter(pluginAvailable);
    const pendingSteps = officePlugins.filter(plugin => plugins.some(row => row.id === plugin.id))
      .flatMap(plugin => plugin.steps);
    return { employee: profile(person), roles, plugins, pendingSteps, wecomExempt:wecomExempt(person,roles),
      ...(roles.boss === 'boss' && accounts.boardSummaryOnly?.(person) && { boardSummaryOnly: true }),
      ...(roles.sales && reception(person)),
      salesManagement:salesManagement(roles,session),
      wecomAccounts: directory.wecomAccounts(person.id).map(row => ({ ...accountView(row),
        ...(roles.sales && includeImpact && !singleReception(officeConfig, person) && unbindImpact(person.id,row)),
      })) };
  }
  async function mediaPrincipal(request) {
    if (!mediaLive() || storage.readOnly) return reply(503, { status: 'UNAVAILABLE' });
    const session = await resolveSession(request.headers.get('cookie'));
    if (!session) return errorReply(401, '请先登录公司工作台');
    const person = localPerson(accounts.currentSession(session));
    if (person?.status !== 'active') return errorReply(401, '请先登录公司工作台');
    const baseRoles = baseRolesFor(session.salesRevoked ? { ...person, sales_removed: 1 } : person);
    const principal = external.principal(person, session, baseRoles);
    return principal ? reply(200, principal) : errorReply(403, '未获新媒体岗位权限');
  }
  async function mediaSession(request) {
    if (!mediaLive() || storage.readOnly) return reply(503, {status:'UNAVAILABLE'});
    try {
      const query = await readBody(request, 2048);
      return reply(200, external.sessionCheck(query, accounts, baseRolesFor, tenant()) || {status:'INVALID'});
    } catch (error) {
      return reply(error instanceof RequestError ? error.status : 503, {status:'UNAVAILABLE'});
    }
  }
  function reconcileMedia() { external?.reconcile(accounts, baseRolesFor, tenant()); }

  async function authorityCheck(request) {
    if (!external || storage.readOnly) return reply(503, { status: 'UNAVAILABLE' });
    if (isMediaHotDisabled(env, now)) return reply(200, { status: 'INVALID' });
    try {
      const input = await readBody(request, 2048);
      const person = localPerson(input?.personId);
      const baseRoles = person ? baseRolesFor(person) : {};
      const valid = external.check(input, person, baseRoles);
      return reply(200, { status: valid ? 'VALID' : 'INVALID' });
    } catch (error) {
      return reply(error instanceof RequestError ? error.status : 503, { status: 'UNAVAILABLE' });
    }
  }
  async function internalSession(request) {
    const cookie = request.headers.get('cookie');
    // Only the authenticated gateway sets this on its two internal checks.
    if (request.headers.get('x-office-read-tools') === '1') {
      try {
        return sessionInfo(request, await readTeamSession(cookie), true);
      } catch (error) {
        if (error instanceof RequestError && [401,403].includes(error.status))
          return errorReply(error.status, '请重新核对电脑登录', error.status === 403 ? 'FORBIDDEN_SCOPE' : 'LOGIN_REQUIRED');
        return errorReply(503, '暂时无法核对销售资格');
      }
    }
    return sessionInfo(request, await resolveSession(cookie), false);
  }
  function sessionInfo(request, session, readTools) {
    if (!session) return errorReply(401, '请先用公司飞书登录');
    if (readTools || request.headers.get('x-office-sales-check') === '1') {
      const person = localPerson(session.person.id);
      if (!salesEnabled || session.salesRevoked || person?.status !== 'active' || !session.pluginRoles?.sales)
        return errorReply(403, '销售资格已变化，请重新登录', 'SALES_ACCESS_REVOKED');
      const bearer = request.headers.get('x-office-pc-bearer');
      if (bearer !== null) {
        const identity = verifyDesktop(new Request(request.url, { headers:{authorization:bearer} }));
        if (identity.session.origin !== 'pc' || identity.session.pcSessionKey !== session.key ||
            identity.person.id !== person.id || identity.actor.tenantId !== tenant())
          return errorReply(403, '请使用当前电脑登录会话', 'MOBILE_ACCESS_REVOKED');
      }
      return reply(200, { personId:person.id, tenantId:person.feishu_tenant, pluginRoles:{ sales:session.pluginRoles.sales },
        desktopVerified:true, pcVerified:bearer !== null });
    }
    const data = context(session, false, request.headers.get('x-office-view') === 'sales');
    const employmentEpoch = storage.read(db => db.prepare("SELECT coalesce(max(id), 0) AS epoch FROM people_events WHERE person_id = ? AND type = 'enable'")
      .get(data.employee.id).epoch);
    return reply(200, { ...data, personId: data.employee.id, isAdmin: isHarnessAdmin(data.roles),
      ...(data.roles.boss === 'boss' && !session.salesView &&
        Object.hasOwn(officeConfig.employeeRoles ?? {}, data.employee.id) &&
        officeConfig.employeeRoles[data.employee.id]?.boss === 'boss' && { explicitBoard: true }),
      pluginRoles: data.roles, roles: session.roles ?? [session.role], tenantId: tenant(), employmentEpoch,
      feishuUserId: localPerson(data.employee.id).feishu_user_id });
  }

  // 手机在同一窗口授权。state 仅供飞书回调，不能用来领会话。
  function startMobile(origin, plugin, next) {
    const app = mobileFeishu.getApp();
    const tenantKey = tenant();
    if (!app?.id || !app.secret || !tenantKey) return errorReply(503, '工作台尚未配置公司飞书登录');
    const { state, verifier, url } = feishuAuthorization(app.id, mobileFeishu.callback);
    const proof = randomBytes(24).toString('base64url');
    flows.set(state, { proof, plugin, next, until: now() + 300000, mobile: { origin, appId: app.id,
      tenantKey, verifier, epoch: accounts.loginWatermark() } });
    const response = reply(200, { mode: 'redirect', url });
    response.headers.set('set-cookie', flowCookie(proof, 300, true));
    return response;
  }

  function mobileCallback(url) {
    const state = url.searchParams.get('state');
    const flow = flows.get(state);
    if (!flow?.mobile || flow.returned || flow.until <= now() || url.searchParams.getAll('state').length !== 1 ||
        url.origin !== mobileFeishu.callback.origin || url.pathname !== mobileFeishu.callback.pathname) return null;
    flows.delete(state);
    const codes = url.searchParams.getAll('code');
    const code = !url.searchParams.has('error') && codes.length === 1 && /^[A-Za-z0-9_-]{1,512}$/.test(codes[0]) ? codes[0] : null;
    // 回执仅交给完成授权的浏览器。授权码留在服务端，回到办公域后还须提交原 Strict Cookie。
    const ticket = randomBytes(24).toString('base64url');
    flows.set(ticket, { ...flow, returned: true, code, until: Math.min(flow.until, now() + 60000) });
    return new Response(null, { status: 303, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      location: flow.mobile.origin + '/office-login?step=feishu#' + ticket } });
  }

  async function finishMobile(flow, authorize, prepare) {
    const { appId, tenantKey, verifier, epoch } = flow.mobile;
    if (!flow.code) return errorReply(403, '飞书授权未完成，请重新登录');
    const current = () => mobileFeishu.getApp()?.id === appId && tenant() === tenantKey;
    if (!current()) return errorReply(403, '公司登录配置已变更，请重新登录');
    let data;
    try {
      ({ data } = await feishuUserInfo(mobileFeishu.fetchImpl, mobileFeishu.getApp(), mobileFeishu.callback, verifier, flow.code));
    } catch { return errorReply(502, '未能取得飞书身份，请重新登录'); }
    if (now() >= flow.until) return errorReply(410, '登录已过期，请重新登录');
    if (!current() || data?.tenant_key !== tenantKey || !/^ou_[A-Za-z0-9_-]+$/.test(data.open_id || '')) {
      return errorReply(403, '请在飞书切换到本公司身份后重新登录');
    }
    const identity = { appId, tenantKey, openId: data.open_id, unionId: data.union_id, userId: data.user_id, name: data.name };
    return await accounts.loginCompanyFeishu(identity, companyIdentity(), true, epoch, authorize, prepare)
      || errorReply(403, '飞书身份已失效，请重新登录');
  }

  // 岗位选择与发起浏览器分别绑定，知道轮询编号或扫过二维码都无法单独领取会话。
  async function login(path, request, body) {
    const { origin, protocol } = new URL(request.url);
    const secure = protocol === 'https:';
    for (const [id, flow] of flows) if (flow.until <= now()) flows.delete(id);
    if (path === 'login/start') {
      const plugin = entryPlugin(body.plugin);
      if (!plugin) return errorReply(400, '请选择已开放的岗位');
      if (flows.size >= 128) return errorReply(429, '扫码请求较多，请稍后再试');
      if (body.mobile === true && mobileFeishu?.callback && mobileFeishu.origins.includes(origin)) {
        const target = body.next;
        const next = plugin.id === 'media' && typeof target === 'string' && target.length <= 2048 &&
          /^\/media(?:[/?#]|$)/.test(target) && !/[\\\x00-\x1f\x7f]/.test(target) &&
          !/%|\/\/|\/(?:\.{1,2}|api|internal|healthz|readyz)(?:\/|$)/.test(target.split(/[?#]/)[0]) ? target : undefined;
        return startMobile(origin, plugin, next);
      }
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
    const cookies = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).filter(s => s.startsWith('office_login='));
    if (!flow || cookies.length !== 1 || cookies[0] !== 'office_login=' + flow.proof ||
        flow.mobile && (!flow.returned || flow.mobile.origin !== origin)) {
      return reply(200, { state: 'expired', error: '登录已过期，请在发起登录的浏览器重试', code: 'FLOW_EXPIRED' });
    }
    if (flow.busy) return reply(200, { state: 'waiting' });
    flow.busy = true;
    try {
      const salesLogin = flow.plugin.id === 'sales';
      const authorize = person => (salesLogin ? baseRolesFor(person,false) : rolesFor(person))[flow.plugin.id] ? null : errorReply(403, denied(flow.plugin), 'PLUGIN_DENIED');
      const prepare = async (person, identity) => {
        const requireFresh = Boolean(flow.plugin.id === 'media' && mediaLive() && external?.hasDepartmentPolicy &&
          env.OFFICE_MEDIA_STATE_FILE);
        const profile = await offboarding?.refreshProfile(person, {
          force: Boolean(salesEnabled && accounts.salesPolicy?.policy(tenant()).departments.length) ||
            Boolean(flow.plugin.id === 'media' && mediaLive() && external?.hasDepartmentPolicy),
          requireFresh
        });
        if (requireFresh && !profile) return errorReply(403,'暂时无法核实新媒体岗位，请稍后重试','PLUGIN_DENIED');
        const current = localPerson(person.id);
        if (current?.status !== 'active') return errorReply(403, '该员工已离职，请联系管理员', 'EMPLOYEE_DISABLED');
        if (flow.plugin.id === 'hr' && hrRoles && identity.name) {
          try { await hrRoles.migrate(current, identity.name); }
          catch (error) {
            return errorReply(error.status || 503, '暂时无法核实人事权限，请联系公司管理员', 'HR_VERIFICATION_UNAVAILABLE');
          }
        }
      };
      let result;
      if (flow.mobile) {
        flows.delete(body.flow);
        result = await finishMobile(flow, authorize, prepare);
      } else {
        const poll = new Request(request.url, { headers: { cookie: 'sales_feishu_flow=' + flow.proof } });
        result = await feishuLogin.web(poll, 'feishu-poll', secure, authorize, prepare);
      }
      const data = await result.json();
      if (result.ok && data.phase) return reply(200, { state: 'waiting' });
      flows.delete(body.flow);
      let response;
      if (result.ok) {
        const cookie = result.headers.getSetCookie().find(value => value.startsWith('sales_workbench='));
        const session = cookie && await resolveSession(cookie);
        if (!session) return errorReply(401, '登录会话已失效，请重新登录');
        const person = localPerson(session.person.id);
        if (!person || person.status !== 'active') return reply(200, { state: 'denied', error: '该员工已停用，请联系管理员', code: 'EMPLOYEE_DISABLED' });
        accounts.currentSession(session);
        if (!context(session, false, salesLogin).roles[flow.plugin.id]) {
          accounts.logout(session, secure);
          response = reply(200, { state: 'denied', error: denied(flow.plugin), code: 'PLUGIN_DENIED' });
        } else {
          response = reply(200, { state: 'ok', employee: profile(person), ...(flow.mobile && { plugin: flow.plugin.id }),
            ...(flow.plugin.id === 'sales' && reception(person)),
            next: { step: flow.plugin.steps[0] || null, entry: flow.next || flow.plugin.entry } });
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

  async function departmentPolicy(session, actor, body, preview) {
    const company = tenant(), policy = accounts.salesPolicy;
    function check() {
      accounts.currentSession(session);
      const rights = salesManagement(baseRolesFor(localPerson(actor),false), session);
      if (tenant() !== company || !rights.manageDepartments || session.salesView)
        throw new RequestError(403, '没有销售部门授权权限');
      if (rights.governed) accounts.currentSalesSession(session);
      return policy.validatePolicy(company, body);
    }
    const departments = check();
    if (!offboarding?.inspectDepartments) {
      if (preview || body.previewVersion !== undefined) throw new RequestError(503, '无法连接飞书通讯录，请稍后重试');
      return reply(200, policy.setPolicy(company, actor, body, officeConfig));
    }
    const scan = await offboarding.inspectDepartments();
    return storage.transaction(() => {
      check();
      scan.assertCurrent();
      if (departments.length && scan.rows.length && scan.rows.every(r=>r.pending) &&
          (preview || body.previewVersion !== undefined))
        throw new RequestError(503, '未能核实任何员工的飞书主部门，请检查通讯录权限后重试');
      const matched = [], added = [], removed = [], pending = [], managersRemoved = [], changes = [];
      for (const {person, primary, pending: unknown} of scan.rows) {
        const before = policy.decision(person, officeConfig);
        const match = departments.includes(primary);
        const previous = storage.doc('office-sales-grants').get(person.id);
        const keep = unknown && departments.includes(previous?.departmentId);
        const after = keep ? before : policy.projection(person, officeConfig, primary, match && !!person.feishu_user_id);
        const row = { id: person.id, name: person.name, source: before.source };
        if (match) matched.push(row);
        if (unknown || (match && !person.feishu_user_id)) pending.push(row);
        if (!before.plugins.sales && after.plugins.sales) added.push(row);
        if (before.plugins.sales && !after.plugins.sales) removed.push(row);
        if (isSalesDelegate(before.plugins) && !isSalesDelegate(after.plugins)) managersRemoved.push(row);
        changes.push([person.id, person.name, person.feishu_user_id, accessVersion(person), primary, unknown, after.source, after.plugins.sales]);
      }
      const previewVersion = createHash('sha256').update(JSON.stringify([company, actor, body.version, departments, changes])).digest('hex');
      if (preview) return reply(200, { matched, added, removed, pending, managersRemoved, previewVersion });
      if (body.previewVersion !== undefined && body.previewVersion !== previewVersion)
        throw new RequestError(409, '飞书主部门或员工权限已变化，请重新核对范围');
      const next = policy.setPolicy(company, actor, body, officeConfig);
      scan.apply();
      return reply(200, { ...next, pending: pending.length });
    });
  }

  async function handle(request) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.slice('/office-api/'.length);
      if (!methods.has(path)) return errorReply(404, '找不到此操作');
      const reviewPath = path.startsWith('admin/wecom-ownership-review');
      if (reviewPath && (!salesEnabled || !review.reviewEnabled())) return errorReply(404,'客户归属核对未启用');
      if (!salesEnabled && (path.startsWith('wecom/') || path.startsWith('admin/unclaimed') ||
          path === 'admin/offboarding/wecom-confirm' || path === 'admin/offboarding/account' || path === 'admin/offboarding/successor')) return errorReply(404, '找不到此操作');
      if (methods.get(path) !== request.method) return errorReply(405, '操作方式不支持');
      if (path === 'plugins') return reply(200, { plugins: publicPlugins(mediaLive())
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
      if (path === 'wecom/finish') return await wecomLogin.officeFinish(request, id => Boolean(baseRolesFor(localPerson(id),false).sales),
        resolveSession, (id,task,profile)=>offboarding.verifyAccount(id,task,profile), claims, seats);
      const session = await resolveSession(request.headers.get('cookie'));
      if (path === 'media-entry') {
        if (!mediaLive()) return errorReply(404,'找不到此操作');
        if (!session) return errorReply(401,'请登录公司工作台');
        const person = localPerson(accounts.currentSession(session));
        const roles = rolesFor(session.salesRevoked ? { ...person, sales_removed:1 } : person);
        return reply(200,{ visible:roles.media === 'member' });
      }
      if (path === 'wecom/transfers' && request.headers.has('x-sales-employee-id') &&
          request.headers.get('x-sales-employee-id') !== session?.person.id)
        return errorReply(403,'登录员工已变化，请重新登录','MOBILE_ACCESS_REVOKED');
      if (path === 'logout') {
        const revoke = () => accounts.logout(session, url.protocol === 'https:');
        let response;
        try { response = external && session ? external.logout(localPerson(session.person.id), revoke, session) : revoke(); }
        catch (error) {
          if (!external || !session) throw error;
          logger.warn?.('[office] retrying logout independently of media');
          response = revoke();
        }
        if (wecomLogin) response.headers.append('set-cookie', wecomLogin.clearOfficeCookie(url.origin));
        return response;
      }
      const salesOnly = path.startsWith('wecom/') || (path.startsWith('admin/') && !['admin/employees','admin/roles'].includes(path)) ||
        (path === 'enter' && body.plugin === 'sales') || (path === 'me' && request.headers.get('x-office-view') === 'sales');
      const data = context(session, path === 'me', salesOnly);
      if (path === 'me') {
        if (data.roles.sales) {
          data.wecomBindingEnabled=bindingSetup().enabled;
          if (seats.available()) data.wecomReassignments = seats.list(accounts.currentSalesSession(session));
          if (claims.available() && wecomLoginConfig?.()?.corpId)
            data.wecomClaims = claims.list(accounts.currentSalesSession(session));
          data.pendingTransfers=storage.doc('sales-active-handovers').entries().filter(([,p])=>p.state==='pending' &&
            p.tenant===tenant() && p.corp===wecomLoginConfig()?.corpId && p.receiverId===data.employee.id).length;
        }
        if (data.roles.sales && offboarding?.takeoversFor) data.takeovers = offboarding.takeoversFor(accounts.currentSalesSession(session));
        return reply(200, data);
      }
      const actor = accounts.currentSession(session);
      if (path === 'wecom/restriction' || path === 'admin/wecom-restriction') {
        const admin = path.startsWith('admin/');
        if (!salesEnabled || (admin ? !isOfficeAdmin(data.roles) ||
            (data.salesManagement.governed && !data.salesManagement.manageSales) : !data.roles.sales))
          return errorReply(403, '没有此工作号的管理权限');
        return reply(200, { restriction: setAddRestriction({ storage, tenant: tenant(), corp: body.corpId,
          member: body.userId, actorId: actor, admin, change: body.restriction, now }) });
      }
      if (path === 'enter') {
        const plugin = entryPlugin(body.plugin);
        if (!plugin) return errorReply(400, '请选择已开放的岗位');
        if (plugin.id === 'hr' && !data.roles.hr) {
          try { await hrRoles?.migrate(localPerson(actor)); }
          catch { return errorReply(503,'暂时无法核实人事权限','HR_VERIFICATION_UNAVAILABLE'); }
        }
        const current = context(await resolveSession(request.headers.get('cookie')), false, salesOnly);
        if (!current.roles[plugin.id]) return errorReply(403, denied(plugin), 'PLUGIN_DENIED');
        return reply(200, { employee: current.employee, ...(plugin.id === 'sales' && reception(localPerson(actor))),
          next: { step: plugin.steps.find(step => current.pendingSteps.includes(step)) || null, entry: plugin.entry } });
      }
      if (path.startsWith('wecom/')) {
        if (!data.roles.sales) return errorReply(403, '你没有销售岗位权限，请联系管理员');
        if (officeConfig.singleReception?.guardOnly && receptionProtected(officeConfig, localPerson(actor)) &&
            ['wecom/start', 'wecom/unbind', 'wecom/accept', 'wecom/primary'].includes(path))
          return errorReply(409, '正在复核接待关系，暂时不能更改');
        if (data.receptionState && ['wecom/primary','wecom/unbind'].includes(path))
          return errorReply(409, '接待号变动请联系销售管理员');
        if (path === 'wecom/transfers') {
          const company=tenant(), corp=wecomLoginConfig()?.corpId;
          if (!corp || !customerAccess || !offboarding) return errorReply(409,'请先配置企微客户联系');
          const check=()=>{
            accounts.currentSalesSession(session);
            const role=baseRolesFor(localPerson(actor),false).sales;
            if (!role || role!==data.roles.sales || tenant()!==company || wecomLoginConfig()?.corpId!==corp)
              throw new RequestError(403,'销售资格已变化，请重新登录');
            const scope=customerAccess.snapshot({ actor:actorContext(actor,role,check,{tenantId:company}),
              session:{sessionKind:'sales_pc'}, workspaceTenant:tenant, ownerTenantFor:id=>directory.get(id)?.feishu_tenant });
            return {scope,supervisor:!session.salesView && ['admin','manager'].includes(role)};
          };
          return reply(200,await transfers(corp).handle(actor,body,check));
        }
        if (path === 'wecom/start') {
          if (data.receptionState && !body.takeover && data.receptionState !== 'missing')
            return errorReply(409, '请先核对当前接待状态，不能添加第二个工作号');
          if (Object.hasOwn(body,'reassign')) {
            const ref = body.reassign;
            if (url.search || Object.keys(body).length !== 1 || typeof ref?.id !== 'string' ||
                !Number.isSafeInteger(ref.version) || Object.keys(ref).length !== 2)
              return errorReply(400,'请只提交换人单编号及版本');
            return wecomLogin.begin(session,url.origin,undefined,undefined,seats.start(session,ref));
          }
          if (Object.hasOwn(body,'claim')) {
            if (url.search || Object.keys(body).length !== 1 || typeof body.claim?.id !== 'string' ||
                !Number.isSafeInteger(body.claim.version) || Object.keys(body.claim).length !== 2)
              return errorReply(400,'请只提交授权单编号及版本');
            const claim = claims.start(session,body.claim);
            return wecomLogin.begin(session,url.origin,undefined,claim);
          }
          let task;
          if (body.takeover) {
            const available = offboarding.takeoversFor(accounts.currentSalesSession(session));
            task = available.find(a=>a.id===body.takeover.id && a.version===body.takeover.version && a.corpId===wecomLoginConfig().corpId);
            if (!task) return errorReply(409,'接管任务已变化，请刷新后重新扫码');
          }
          const result = wecomLogin.begin(session,url.origin,task);
          return result.ok ? result : errorReply(result.status, (await result.json()).error);
        }
        if (path === 'wecom/accept') {
          accounts.currentSalesSession(session);
          if (!localPerson(body.employeeId)) return errorReply(404,'找不到本公司的交接记录');
          return reply(200,offboarding.acceptAccount(actor,body));
        }
        if (path === 'wecom/primary') directory.primaryWecom(actor, body.userId, body.corpId);
        else storage.transaction(() => {
          const matches = directory.wecomAccounts(actor).filter(a=>a.userId===body.userId && (!body.corpId || a.corpId===body.corpId));
          const row = matches.length === 1 && matches[0];
          if (!row) throw new RequestError(404,'请刷新工作号列表');
          const impact = unbindImpact(actor,row);
          if ((body.version || impact.ownedCustomers) && body.version !== impact.unbindImpact.version)
            throw new RequestError(409,'解绑范围已变化，请刷新后重新核对客户、待办和档案');
          directory.unbindWecom(actor, body.userId, body.corpId);
        });
        return ok();
      }
      if (!isOfficeAdmin(data.roles) || (data.salesManagement.governed && session.salesView))
        return errorReply(403, '此操作需要有效的管理会话');
      if (data.salesManagement.governed && !data.salesManagement.manageSales &&
          !['admin/employees','admin/roles'].includes(path))
        return errorReply(403,'此操作需要销售管理权限');
      const requireReviewAdmin = () => {
        if (!salesEnabled || !review.reviewEnabled()) throw new RequestError(404,'客户归属核对未启用');
        const person = localPerson(actor);
        if (!tenant() || !person || person.status!=='active' || person.sales_removed || session.salesView || session.salesRevoked ||
            data.roles.sales!=='admin' || accounts.currentSession(session)!==actor || accounts.currentSalesSession(session)!==actor ||
            baseRolesFor(person,false).sales!=='admin') throw new RequestError(403,'请使用本公司销售超级管理员身份');
      };
      if (reviewPath) {
        requireReviewAdmin();
        if (url.search || Object.keys(body).length) return errorReply(400,'归属核对不接受筛选或改派参数');
        const result = path.endsWith('/check')
          ? await review.checkTransfers({manual:true,check:requireReviewAdmin}) : review.read();
        requireReviewAdmin();
        return reply(200,result);
      }
      if (path.startsWith('admin/wecom-claims') || path.startsWith('admin/wecom-reassignments')) {
        const check = () => {
          if (!salesEnabled || session.salesView || session.salesRevoked || accounts.currentSalesSession(session)!==actor ||
              baseRolesFor(localPerson(actor),false).sales!=='admin') throw new RequestError(403,'请使用本公司销售超级管理员身份');
        };
        check();
        if (path.startsWith('admin/wecom-reassignments')) {
          if (url.search) return errorReply(400,'换人操作不接受查询参数');
          if (path==='admin/wecom-reassignments') return reply(200,{orders:seats.list()});
          const action = path.split('/').at(-1);
          const prepare = action==='prepare' && !Object.hasOwn(body,'id');
          const allowed = prepare ? ['userId','fromEmployeeId','toEmployeeId','clearCustomAlias']
            : action==='authorize' ? ['id','version','clearCustomAlias','acceptCoachLoss','acceptLastAccount'] : ['id','version'];
          if (Object.keys(body).some(k=>!allowed.includes(k)) ||
              ['clearCustomAlias','acceptCoachLoss','acceptLastAccount'].some(k=>Object.hasOwn(body,k) && typeof body[k]!=='boolean'))
            return errorReply(400,'请仅提交换人所需的员工、工作号或确认选项');
          return reply(200,seats[action](actor,body));
        }
        if (path==='admin/wecom-claims') return reply(200,{orders:claims.list()});
        const action = path.split('/').at(-1);
        const fields = action==='prepare' && !Object.hasOwn(body,'id') ? ['userId','employeeId'] : ['id','version'];
        if (url.search || Object.keys(body).length!==2 || !fields.every(k=>Object.hasOwn(body,k)) ||
            (fields[0]==='id' && (typeof body.id!=='string' || !body.id || !Number.isSafeInteger(body.version))))
          return errorReply(400,'请只提交工作号和员工，或授权单编号及版本');
        if (action==='cancel') return reply(200,claims.cancel(actor,body));
        const result = action==='retry' ? await claims.execute(body,check,request.signal)
          : await claims[action](actor,body,check,request.signal);
        check();
        return reply(200,result);
      }
      if (path.startsWith('admin/wecom-directory') || path.startsWith('admin/wecom-retirement/')) {
        const company = tenant(), corpId = wecomLoginConfig?.()?.corpId;
        const check = () => {
          if (!salesEnabled || !company || company !== tenant() || !corpId || corpId !== wecomLoginConfig?.()?.corpId ||
              data.roles.sales !== 'admin' || session.salesRevoked || accounts.currentSession(session) !== actor ||
              baseRolesFor(localPerson(actor),false).sales !== 'admin') throw new RequestError(403,'请使用本公司销售超级管理员身份');
          accounts.currentSalesSession(session);
          return 'admin';
        };
        check();
        if (path === 'admin/wecom-directory') {
          if (!workDirectory.enabled() && !retirementEnabled() && (!seats.available() || session.salesView)) return errorReply(404, '工作号管理未启用');
          return reply(200, { ...workDirectory.read(), retireEnabled:retirementEnabled() });
        }
        if (path === 'admin/wecom-directory/sync') {
          if (!workDirectory.enabled()) return errorReply(404, '目录同步未启用');
          const result = await workDirectory.sync(undefined, check);
          check();
          if (result.stale || result.breaker) return errorReply(409, '配置、工作号或目录数量异常，已保留上次观测，请核实后刷新');
          return reply(200, result);
        }
        const retirement = createAccountRetirement({ storage, directory, tenant, corp:() => corpId, authorize:check, deletion:workDirectory.deletion, env, now });
        return reply(200, path.endsWith('/preview') ? retirement.preview(actor,body) : retirement.confirm(actor,body));
      }
      if (['admin/offboarding/details','admin/transfer/check','admin/transfer/confirm','admin/archive','admin/archive/overview',
        'admin/archive/folder','admin/archive/retry','admin/offboarding/approve-unmatched'].includes(path)) {
        if (!data.roles.sales || session.salesRevoked || !customerAccess) return errorReply(403,'请先核实销售工作台资格');
        const company = tenant();
        const check = () => {
          accounts.currentSession(session);
          const roles = baseRolesFor(localPerson(actor),false);
          if (!salesEnabled || tenant() !== company || !isOfficeAdmin(roles) ||
              (data.roles.sales && data.roles.sales !== roles.sales)) throw new RequestError(403,'管理权限已变化');
          if (data.roles.sales) accounts.currentSalesSession(session);
        };
        check();
        const freshScope = () => customerAccess.snapshot({ actor:actorContext(actor,data.roles.sales,check,{tenantId:company}),
          session:{sessionKind:'sales_pc'}, workspaceTenant:tenant, ownerTenantFor:id=>directory.get(id)?.feishu_tenant });
        const read = work => storage.transaction(() => { check(); return work(freshScope()); });
        const archive = lead => followup ? followup.archiveState(lead.id,lead.owner?.id) : {status:'unverified'};
        const folderVersion = person => createHash('sha256').update(JSON.stringify([
          actor,accessVersion(person),person.name,person.feishu_user_id,followup.folderScope?.(),
        ])).digest('hex');
        if (path === 'admin/archive/overview') return read(scope => {
          if (!followup?.employeeFolder || session.salesView) throw new RequestError(403,'请使用具备销售资格的管理会话');
          const rows = new Map();
          for (const p of accounts.members()) {
            if (p.feishu_tenant!==company || p.status!=='active' || !baseRolesFor(p,false).sales) continue;
            const person=localPerson(p.id);
            rows.set(p.id,{employeeId:p.id,name:p.name,version:folderVersion(person),
              folder:followup.employeeFolder(p.id).state,customers:0,archived:0,review:0,eligible:0,pending:0,overdue:0,failed:0,
              accounts:directory.wecomAccounts(p.id).filter(b=>b.status==='active' && b.bindingStatus==='verified').length});
          }
          for (const {body:lead} of storage.listCustomers()) {
            const row=rows.get(lead.owner?.id);
            if (!row || !scope.access(lead)) continue;
            row.customers++;
            const {status,progress}=archive(lead);
            if (progress && progress.state!=='synced') {
              row.pending++;
              if (progress.overdue) row.overdue++;
              if (['failed','review'].includes(progress.state)) row.failed++;
              if (!row.oldest || progress.at<row.oldest) row.oldest=progress.at;
            }
            if (status==='unbound') {
              if (followup.autoArchiveEligible(lead)) row.eligible++;
            } else {
              row.archived++;
              if (status!=='verified') row.review++;
            }
          }
          return reply(200,{rows:[...rows.values()]});
        });
        if (path === 'admin/archive/folder') {
          if (!followup?.prepareEmployeeFolder || session.salesView) throw new RequestError(403,'请使用具备销售资格的管理会话');
          const authorize = () => {
            check();
            const person=localPerson(body.employeeId);
            if (session.salesView || !person || person.status!=='active' || !baseRolesFor(person,false).sales ||
                body.version!==folderVersion(person)) throw new RequestError(409,'销售资格、员工或目录已变化，请刷新核对');
          };
          authorize();
          const result=await followup.prepareEmployeeFolder(body.employeeId,authorize,actor);
          authorize();
          storage.transaction(()=>storage.read(db=>auditPerson(db,body.employeeId,actor,'sales-folder-ready',
            new Date(now()).toISOString(),{state:result.state})));
          return reply(200,result);
        }
        if (path === 'admin/offboarding/details') {
          const employeeId = url.searchParams.get('employeeId');
          if (!localPerson(employeeId)) return errorReply(404,'找不到本公司员工');
          return read(scope => {
            const result = offboarding.details(employeeId);
            const rows = [];
            for (const row of result.rows) {
              const card = storage.getCustomer(row.customerId)?.body;
              if (!card || !scope.viewed(card,'offboarding')) continue;
              rows.push({ ...row, archive:archive(card), ownerName:localPerson(row.ownerId)?.name || '',
                suffix:row.customerId.slice(-8) });
            }
            return reply(200,{rows,remoteReview:result.unmatched});
          });
        }
        if (path === 'admin/offboarding/approve-unmatched') {
          if (!localPerson(body.employeeId) || !localPerson(body.successorId)) return errorReply(404,'找不到本公司员工');
          return reply(200,offboarding.approveUnmatched(body.employeeId,body,actor));
        }
        if (path === 'admin/transfer/check' || path === 'admin/transfer/confirm') {
          const corp = wecomLoginConfig().corpId;
          if (!corp || body.corpId !== corp || !['active','resigned'].includes(body.mode)) return errorReply(400,'请核实企微企业和查询类型');
          const confirming = path.endsWith('/confirm');
          if (confirming && (body.mode!=='active' || session.salesView || typeof body.confirmation!=='string'))
            return errorReply(403,'请由管理员核对在职转接回执');
          const reviewing = Object.hasOwn(body,'reviewKey');
          if (reviewing) {
            requireReviewAdmin();
            review.requireCandidate(body);
          }
          const result = await offboarding.reviewPair(corp,body.from,body.to,body.mode==='resigned',()=>{
            check();
            if (reviewing) requireReviewAdmin();
            if (wecomLoginConfig().corpId !== corp) throw new RequestError(409,'工作号所属企业已变化');
          }, reviewing || confirming ? new Set([body.customerId]) : undefined);
          return read(scope => {
            if (wecomLoginConfig().corpId!==corp) throw new RequestError(409,'企微企业已变化');
            if (reviewing) requireReviewAdmin();
            const service=transfers(corp);
            const rows=[];
            for (const r of result.rows) {
              if ((reviewing || confirming) && r.customerId!==body.customerId) continue;
              if (reviewing) review.requireCandidate(body,r);
              const row=storage.getCustomer(r.customerId);
              if (!scope.viewed(row?.body,'transfer')) continue;
              if (confirming) return reply(200,service.confirm(actor,scope,body,r));
              rows.push(body.mode==='active' && !session.salesView ? service.describe(actor,row,r,body.from,body.to,body.reviewKey) : r);
            }
            if (confirming) throw new RequestError(409,'接替记录已变化，请重新查询');
            return reply(200,{ ...result, rows, unmatched:result.total-rows.length });
          });
        }
        if (path === 'admin/archive') return read(scope => {
          const rows = [];
          let unverified = 0;
          const employeeId = url.searchParams.get('employeeId');
          for (const {body:lead} of storage.listCustomers()) {
            if (employeeId && lead.owner?.id!==employeeId) continue;
            if (!scope.access(lead)) {
              if (scope.companyProof(lead).decision === 'propose' && archive(lead).status !== 'unbound') unverified++;
              continue;
            }
            const state = archive(lead);
            if ((state.status !== 'unbound' || state.progress) && scope.viewed(lead,'archive')) rows.push({customerId:lead.id, ownerName:localPerson(lead.owner?.id)?.name || '',
              archive:state, accountSuffix:lead.wecom?.memberId?.slice(-6),
              responsibility:lead.owner?.id?.startsWith('unclaimed-') ? 'waiting' : 'assigned'});
          }
          return reply(200,{rows,unverified});
        });
        const card = typeof body.customerId === 'string' && storage.getCustomer(body.customerId)?.body;
        if (!card || !read(scope=>scope.viewed(card,'archive'))) return errorReply(404,'找不到本公司的客户');
        const holder = localPerson(card.owner?.id);
        const authorized = () => {
          check();
          accounts.currentSalesSession(session);
          if (!baseRolesFor(localPerson(actor),false).sales || !holder || !baseRolesFor(localPerson(holder.id),false).sales ||
              storage.getCustomer(card.id)?.body.owner?.id !== holder.id || !freshScope().access(storage.getCustomer(card.id)?.body))
            throw new RequestError(409,'请先核实当前负责人和销售资格');
        };
        authorized();
        const version = archive(card).claimVersion;
        if (version && (body.approveMigration !== true || body.claimVersion !== version))
          return errorReply(409,'存量档案需要独立确认，或接手人及目录发生了变化，请刷新');
        if (version && followup.automatic?.()) {
          // Persist consent before slow Feishu calls. The scheduler rechecks the
          // exact version, current administrator and recipient before using it.
          const result=storage.transaction(()=>{
            authorized();
            const latest=storage.getCustomer(card.id).body;
            const state=archive(latest);
            if (state.claimVersion!==version) throw new RequestError(409,'原件或目标已变化，请刷新后再授权');
            if (!state.authorized) storage.read(db=>auditPerson(db,holder.id,actor,'archive-claim-approval',
              new Date(now()).toISOString(),{customerId:card.id,version,status:'queued'}));
            const accepted=archive(latest);
            if (!accepted.authorized) throw new RequestError(409,'授权未生效，请重新核对管理资格和目标目录');
            return accepted;
          });
          return reply(200,{archive:result});
        }
        await followup.retryAcl(card.id,authorized,version);
        if (version) storage.transaction(() => storage.read(db=>auditPerson(db,holder.id,actor,'archive-claim-approval',
          new Date(now()).toISOString(),{ customerId:card.id, version, status:archive(card).status })));
        authorized();
        return reply(200,{archive:archive(storage.getCustomer(card.id).body)});
      }
      if (path === 'admin/sales-policy' || path === 'admin/sales-policy/preview')
        return await departmentPolicy(session, actor, body, path.endsWith('/preview'));
      if (path === 'admin/sales-access' && body.action === 'department') {
        const check = () => {
          accounts.currentSalesSession(session);
          if (!salesManagement(baseRolesFor(localPerson(actor),false),session).manageManagers)
            throw new RequestError(403, '仅销售超级管理员可切换销售资格来源');
          const person = localPerson(body.employeeId);
          if (!person || body.version !== accessVersion(person) || !accounts.salesPolicy.decision(person,officeConfig).canUseDepartment)
            throw new RequestError(409, '请先核对该员工的主部门授权及销售岗位');
          return person;
        };
        const scan = await offboarding.inspectDepartments(check().id);
        return storage.transaction(() => {
          const person = check();
          scan.assertCurrent();
          accounts.salesPolicy.useDepartment(person, actor, scan.rows[0]?.primary, officeConfig);
          scan.apply();
          return ok();
        });
      }
      if (path === 'admin/sales-access' || path === 'admin/sales-manager') {
        return storage.transaction(() => {
          accounts.currentSession(session);
          const rights = salesManagement(baseRolesFor(localPerson(actor),false),session);
          const manager = path === 'admin/sales-manager';
          const allowed = manager ? rights.manageManagers : rights.manageSales;
          if (!allowed) return errorReply(403, '没有此项销售授权权限');
          if (rights.governed) accounts.currentSalesSession(session);
          const target = localPerson(body.employeeId);
          if (!target) return errorReply(404, '找不到本公司的员工');
          if ((manager || body.version!==undefined) && body.version!==accessVersion(target))
            throw new RequestError(409,'员工岗位或部门授权已变化，请刷新后重新核对');
          if (manager) accounts.salesPolicy.changeManager(target, actor, body.action, officeConfig);
          else accounts.salesPolicy.override(target, actor, body.action, officeConfig);
          return ok();
        });
      }
      if (path === 'admin/roles' && body.plugin === 'media') {
        if (!mediaLive() || !canManageMedia(data.roles)) return errorReply(403, '需要销售超级管理员身份');
        if (request.headers.get('origin') !== url.origin) return errorReply(403, '请在公司工作台内操作');
        const person = localPerson(body.employeeId);
        if (!person) return errorReply(404, '找不到本公司的员工');
        return reply(200, external.assign(person, actor, body, baseRolesFor(person)));
      }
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
      if (path.startsWith('admin/reception/')) {
        const corp = wecomLoginConfig?.()?.corpId;
        const check = () => {
          accounts.currentSalesSession(session);
          const target = localPerson(body.employeeId);
          if (!pilot() || !context(session,false,true).salesManagement.manageManagers ||
              !singleReception(officeConfig, target) || actor === target.id || !baseRolesFor(target,false).sales)
            throw new RequestError(403, '仅销售超管可处理其他试点员工的接待号');
          if (!corp || corp !== wecomLoginConfig()?.corpId || (body.keepUserId !== null &&
              (typeof body.keepUserId !== 'string' || !target.wecomAccounts.some(a => a.corpId === corp &&
                a.userId === body.keepUserId && a.method === 'scan' && a.bindingStatus === 'verified'))))
            throw new RequestError(409, '工作号已变化或未由本人核验');
        };
        check();
        const args = [body.employeeId, actor, corp, body.keepUserId];
        if (path.endsWith('/preview')) return reply(200, directory.previewReception(...args));
        if (body.keepUserId !== null) {
          const member = await wecomLogin.verifyMember(body.keepUserId);
          if (member.corpId !== corp || member.userId !== body.keepUserId)
            throw new RequestError(409, '未能核实保留的企微成员');
          check();
        }
        return reply(200, directory.confirmReception(...args, body.preview, body.reason));
      }
      if (path === 'admin/employees') {
        const canAssignHr = data.roles.company === 'admin';
        const canSeeReception = data.salesManagement.manageSales;
        const employees = accounts.members().filter(person => person.feishu_tenant === tenant()).map(person => {
          const roles = baseRolesFor(person, canAssignHr);
          const pluginStates = {};
          for (const plugin of officePlugins.filter(row => row.status === 'ready' &&
            (row.id !== 'hr' || canAssignHr) && (row.id !== 'work-journal' || workJournalAvailable))) {
            if (plugin.id === 'media') {
              if (mediaLive() && canManageMedia(data.roles)) pluginStates.media = external.read(person, baseRolesFor(person));
              continue;
            }
            const role = roles[plugin.id] || null;
            const status = person.status === 'disabled' ? 'disabled' : plugin.id === 'sales' && person.sales_removed ? 'removed' : role ? 'active' : 'unassigned';
            pluginStates[plugin.id] = { status, role };
          }
          const cached = storage.doc('office-directory-state').get('profile:' + person.id);
          const decision = accounts.salesPolicy.decision(person, officeConfig);
          return { ...profile(person), status: person.status, roles, pluginStates, wecomExempt:wecomExempt(person,roles),
            ...(canSeeReception && roles.sales && reception(person)),
            ...(accounts.boardSummaryOnly?.(person) && { boardSummaryOnly:true }),
            departmentCheckedAt: cached?.checkedAt || null,
            salesAccessVersion:accessVersion(person),
            salesSource: decision.source, managerEligible:decision.eligible, salesDelegate:isSalesDelegate(roles),
            canUseDepartment:data.salesManagement.manageManagers && decision.canUseDepartment,
            primaryDepartmentId: cached?.primaryDepartmentId || null, departmentNames: cached?.departmentNames || {},
            wecomAccounts: !canSeeReception ? [] : directory.wecomAccounts(person.id, { includeUnbound: true }).map(a => ({
              ...accountView(a), ...(singleReception(officeConfig, person) && { method: a.method })
            })) };
        });
        return reply(200, { employees, ...(canSeeReception && {wecomCorpId:wecomLoginConfig?.()?.corpId}), salesPolicy: accounts.salesPolicy.policy(tenant()),
          salesSetup:{binding:bindingSetup(),
            ...(salesEnabled && !session.salesView && !session.salesRevoked && data.roles.sales==='admin' &&
              review.reviewEnabled() && {ownershipReview:true}),
            ...(salesEnabled && !session.salesView && data.roles.sales==='admin' && claims.available() &&
              wecomLoginConfig?.()?.corpId && {preauthorizedClaim:true}),
            ...(salesEnabled && !session.salesView && data.roles.sales==='admin' && seats.available() && {seatReassignment:true}),
            ...(salesEnabled && data.roles.sales === 'admin' && (workDirectory.enabled() || retirementEnabled() || (!session.salesView && seats.available())) && { workDirectory:true }), ...(pilot() && { singleReception:true }),companyAdmins:employees.filter(p=>p.status==='active' && p.roles.company==='admin').length,
            salesSuperAdmins:employees.filter(p=>p.status==='active' && p.roles.sales==='admin').length},
          unboundHrAccounts: data.roles.company === 'admin' ? hrRoles?.unboundActors() || [] : [] });
      }
      if (path.startsWith('admin/unclaimed')) {
        const corp = wecomLoginConfig().corpId;
        if (!pilot() && receptionProtectedTenant(officeConfig, tenant()) && path !== 'admin/unclaimed')
          return errorReply(409, '正在复核接待关系，暂时不能分配客户');
        if (pilot() && path !== 'admin/unclaimed') {
          if (!data.salesManagement.manageManagers) return errorReply(403, '仅销售超管可处理待分配客户');
          if (path.endsWith('/preview') && body.selective !== true ||
              path.endsWith('/assign') && (!Array.isArray(body.selected) || !body.selected.length))
            return errorReply(400, '请逐户预览并选择待分配客户');
        }
        if (path === 'admin/unclaimed') {
          const includeIgnored = url.searchParams.get('includeIgnored') === '1';
          const pending = pilot() && data.salesManagement.manageManagers &&
            storage.transaction(() => pendingCustomers(corp || '', tenant(), actor, session, data.roles.sales));
          return reply(200, { ...(pilot() && { singleReception:true }),
            accounts: directory.unclaimed(corp || '', { includeIgnored, tenant: tenant() })
              .filter(row => !pilot() || row.customerCount > 0)
              .map(({ ignored, ...row }) => ({ ...row, ...(includeIgnored && { ignored }),
                ...(pending && { customers: pending.get(row.userId) || [] }) })) });
        }
        if (!corp) return errorReply(409, '请先配置企业微信企业身份');
        if (!body.userId || typeof body.userId !== 'string') return errorReply(400, '请选择企微账号');
        if (path.endsWith('/preview') || path.endsWith('/assign')) {
          if (!baseRolesFor(localPerson(body.employeeId),false).sales) return errorReply(400, '请选择本公司在职销售员工');
          if (pilot() && receptionState(officeConfig, localPerson(body.employeeId)) === 'conflict')
            return errorReply(409, '请先处理员工的接待号冲突');
          const previewing = path.endsWith('/preview'), company = tenant();
          const args = [corp, body.userId, body.employeeId, actor];
          const pending = directory.pendingClaimChecks(...args, previewing ? undefined : body.preview ?? null);
          let verified;
          if (pending.size) {
            const config = readSyncConfig?.();
            verified = await verifyClaimDetails(pending, corp, body.userId, config, claimFetch, request.signal);
            // No SQLite transaction spans the network. Re-check the session and roles
            // before rebuilding the scope and validating the preview in the write transaction.
            if (accounts.currentSession(session) !== actor || !isOfficeAdmin(context(session,false,true).roles) ||
                (pilot() && !context(session,false,true).salesManagement.manageManagers) ||
                company !== tenant() || corp !== wecomLoginConfig()?.corpId || config.secret !== readSyncConfig()?.secret ||
                !baseRolesFor(localPerson(body.employeeId),false).sales)
              throw new RequestError(403, '管理权限或企业配置已变化，请刷新');
          }
          if (previewing) return reply(200, directory.previewClaim(...args, body.selective===true, verified));
          return reply(200, directory.assignUnclaimed(...args, body.preview, body.selected, verified));
        } else if (path.endsWith('/ignore')) directory.ignoreUnclaimed(corp, body.userId, actor);
        else directory.restoreUnclaimed(corp, body.userId, actor);
        return ok();
      }
      if (path === 'admin/offboarding') return reply(200, offboarding.list());
      if (path === 'admin/settings') {
        if (!data.salesManagement.manageSettings) return errorReply(403,'无权修改销售系统设置');
        return reply(200, await offboarding.setSettings(body, actor));
      }
      if (!localPerson(body.employeeId)) return errorReply(404, '找不到本公司的员工');
      if (path === 'admin/offboarding/account') {
        if (!baseRolesFor(localPerson(body.successorId),false).sales) return errorReply(400,'请选择本公司在职销售员工');
        return reply(200,offboarding.assignAccount(body.employeeId,body,actor));
      }
      if (path.endsWith('/successor')) {
        if (!baseRolesFor(localPerson(body.successorId),false).sales) return errorReply(400, '请选择本公司在职销售员工');
        return reply(200, await offboarding.changeSuccessor(body.employeeId, body.successorId, actor));
      }
      return reply(200, path.endsWith('/retry') ? await offboarding.retry(body.employeeId, actor) : await offboarding.confirm(body.employeeId, actor));
    } catch (error) {
      if (!(error instanceof RequestError)) logger.error('[公司工作台] 接口请求失败', error.code || error.name);
      return errorReply(error.status || 500, error instanceof RequestError ? error.message : '工作台暂时不可用', error instanceof RequestError && error.code);
    }
  }
  return { handle, internalSession, readTeamSession, mobileCallback, mediaPrincipal, authorityCheck, mediaSession, reconcileMedia, mediaReady: () => Boolean(external) };
}
