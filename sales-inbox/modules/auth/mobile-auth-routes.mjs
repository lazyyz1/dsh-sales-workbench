import { randomBytes } from 'node:crypto';
import { actorContext, can } from '../../core/authorization.mjs';
import { feishuAuthorization, feishuUserInfo } from '../../core/feishu-oauth.mjs';
import { readBody, reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { bossSalesPath } from '../../platform/board-summary.mjs';
import { MOBILE_BEARER_PATTERN } from '../shared/contracts.mjs';
import { createMobileSessions } from './mobile-sessions.mjs';
import { createOneTime, mobileExchangeLocation, safeMobileNext } from './one-time.mjs';

const root = '/sales/m-api/auth';
const feishu = root + '/feishu';
const callbackPath = feishu + '/callback';
const flowCookie = 'sales_mobile_feishu_flow';
const bindCookie = 'sales_mobile_oauth';
const lifetime = 300;
const paths = new Map([[root + '/exchange', 'POST'], [root + '/logout', 'POST'],
  [feishu + '/start', 'GET'], [callbackPath, 'GET']]);
export const mobileAuthRouteSpecs = [...paths.keys()].map(path => ({ path, transport: 'web', access: 'team', kind: 'exact' }));

function bearer(request) {
  const authorization = request.headers.get('authorization');
  if (!MOBILE_BEARER_PATTERN.test(authorization)) {
    throw new RequestError(401, '请重新登录手机工作台', { code: 'MOBILE_SESSION_INVALID' });
  }
  return authorization.slice(7);
}

export function mobileAuth(request, { sessions, sessionKind, wecomRequired, customer, companyIdentity, ownerTenantFor }) {
  const current = sessions.verify(bearer(request));
  if (current.actor.boardSummaryOnly) {
    const { pathname, searchParams } = new URL(request.url);
    const tenant = companyIdentity?.()?.tenantKey;
    if (customer || wecomRequired || request.method !== 'GET' ||
        (pathname !== bossSalesPath && pathname !== '/sales/m-api/boss/board') ||
        [...searchParams.keys()].some(key => key !== 'range') || searchParams.getAll('range').length > 1 ||
        !tenant || tenant !== current.actor.tenantId)
      throw new RequestError(403, '当前会话仅可查看经营汇总', { code: 'MOBILE_SCOPE_FORBIDDEN' });
  }
  if (customer && current.session.sessionKind === 'boss_feishu') sessions.requireSalesRole(current.person);
  if (wecomRequired && !current.session.bindingId && (current.session.sessionKind === 'sales_feishu' ||
      !current.person.wecomAccounts?.some(row => row.bindingStatus === 'verified'))) {
    throw new RequestError(409, '请先绑定企业微信工作账号', { code: 'WECOM_BINDING_REQUIRED' });
  }
  if (sessionKind !== undefined && current.session.sessionKind !== sessionKind) {
    throw new RequestError(403, '当前登录方式没有该入口权限', { code: 'MOBILE_SESSION_KIND_FORBIDDEN' });
  }
  return { ...current, workspaceTenant: () => companyIdentity?.()?.tenantKey, ownerTenantFor };
}

export function redirect(status, location) {
  return new Response(null, { status, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

function flowHeader(value, age, secure, name = flowCookie) {
  return name + '=' + value + '; Path=' + feishu + '; HttpOnly; SameSite=Lax; Max-Age=' + age + (secure ? '; Secure' : '');
}

function readNamedCookie(request, name) {
  const cookies = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).filter(s => s.startsWith(name + '='));
  return cookies.length === 1 ? cookies[0].slice(name.length + 1) : '';
}

export function failure(status, code, workbench = false, wecomCallback = false) {
  const showCode = code === 'WECOM_AGENT_CHANGED' || code === 'SANDBOX_BLOCKED' ||
    (status === 409 && typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code));
  const detail = showCode ? '<p>' + code + '</p>' : '';
  const response = reply(status, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>手机登录</title>' +
    (workbench ? '<p>未能进入手机工作台。请联系管理员核对岗位授权。</p><a href="/sales/m/login?logged_out=1">退出登录流程</a>' :
      '<p>未能完成手机登录。请返回工作台重新发起授权。</p>') +
    (wecomCallback ? '<p>接待号核验未完成时，可在电脑工作台用企业微信扫码，再回手机用飞书登录。</p><a href="/sales/m/">返回工作台</a>' : '') +
    detail + '</html>', 'text/html; charset=utf-8');
  response.headers.set('content-security-policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  return response;
}

export function callbackUrl(value) {
  const url = typeof value === 'string' && URL.parse(value);
  return url?.protocol === 'https:' && url.pathname === callbackPath && url.href.endsWith(callbackPath) &&
    !url.username && !url.password && !url.search && !url.hash ? url : null;
}

export function createMobileAuthRoutes({ storage, accounts, companyIdentity, settings, getApp, officeCallback, refreshSalesProfile, fetchImpl = fetch, now = Date.now }) {
  const sessions = createMobileSessions({ storage, accounts, now });
  const once = createOneTime({ storage, accounts, sessions, now });
  const callback = callbackUrl(settings?.mobileRedirect);
  const app = () => getApp?.() || { id: settings?.appId, secret: settings?.appSecret };
  const flows = new Map();
  const protectedState = person => accounts.protectedReceptionState?.(person) ?? accounts.receptionState?.(person) ?? 'disabled';
  const pendingReception = person => Boolean(accounts.officeRolesFor(person).sales) &&
    ['missing', 'conflict'].includes(protectedState(person));
  function salesBinding(person) {
    if (!accounts.officeRolesFor(person).sales) return null;
    const state = protectedState(person);
    if (!['disabled', 'ready'].includes(state)) return null;
    const rows = person.wecomAccounts.filter(row => row.status === 'active' && row.bindingStatus === 'verified');
    if (rows.length <= 1) return rows[0];
    const primary = rows.find(row => row.primary && row.corpId === person.wecom_corp_id && row.userId === person.wecom_user_id);
    if (!primary) throw new RequestError(409, '请先选择主企业微信工作账号', { code: 'WECOM_BINDING_AMBIGUOUS' });
    return primary;
  }

  function issuePcSession(teamSession, parentToken) {
    return storage.transaction(() => {
      const personId = accounts.currentSession(teamSession);
      const person = accounts.directory.get(personId);
      const summary = person.sales_removed && !teamSession.salesView && accounts.boardSummaryOnly?.(person);
      if ((person.sales_removed && !summary) || (teamSession.salesEpoch ?? 0) !== person.sales_epoch) {
        throw new RequestError(403, '销售岗位授权已变化', { code: 'MOBILE_SALES_REVOKED' });
      }
      if (summary) {
        const sessionKind = 'boss_feishu';
        return { ...sessions.issue(personId, { sessionKind, origin: 'pc', pcSessionKey: teamSession.key, parentToken }),
          sessionKind, boardSummaryOnly: true };
      }
      const binding = salesBinding(person);
      const boardActor = actorContext(personId, accounts.boardRolesFor(person));
      const board = !teamSession.salesView && can(boardActor, 'boss:board') && can(boardActor, 'sales:board:read');
      const sessionKind = binding ? 'sales_wecom' : board && !pendingReception(person) ? 'boss_feishu' : 'sales_pc';
      return { ...sessions.issue(personId, { sessionKind, corpId: binding?.corpId,
        userId: binding?.userId, origin: 'pc', pcSessionKey: teamSession.key, parentToken, salesView: teamSession.salesView }), sessionKind };
    });
  }
  function discard(key) {
    clearTimeout(flows.get(key)?.timer);
    flows.delete(key);
  }

  function start(request, url) {
    const credentials = app();
    const tenant = companyIdentity()?.tenantKey;
    if (!callback || !tenant || !credentials.id || !credentials.secret || storage.readOnly) return failure(503);
    const purpose = url.searchParams.get('purpose');
    if (url.searchParams.getAll('purpose').length !== 1 || !['boss', 'bind', 'workbench'].includes(purpose)) return failure(400);
    if (purpose === 'bind' && url.searchParams.getAll('ticket').length !== 1) return failure(401);
    const ticket = purpose === 'bind' ? url.searchParams.get('ticket') : null;
    const bindGuard = purpose === 'bind' ? readNamedCookie(request, bindCookie) : null;
    const next = purpose === 'bind' ? once.peekBindTicket(ticket, bindGuard).next : safeMobileNext(url.searchParams.get('next'));
    for (const [key, flow] of flows) if (flow.until <= now()) discard(key);
    if (flows.size >= 64) return failure(429);
    const key = randomBytes(24).toString('base64url');
    const auth = feishuAuthorization(credentials.id, callback);
    flows.set(key, { state: auth.state, appId: credentials.id, verifier: auth.verifier, tenant, purpose, next, ticket, bindGuard,
      epoch: accounts.loginWatermark(), until: now() + lifetime * 1000,
      timer: setTimeout(() => discard(key), lifetime * 1000).unref() });
    const response = redirect(302, auth.url);
    response.headers.set('set-cookie', flowHeader(key, lifetime, url.protocol === 'https:'));
    return response;
  }

  async function finish(request, url) {
    const cookies = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).filter(s => s.startsWith(flowCookie + '='));
    const key = cookies.length === 1 && cookies[0].slice(flowCookie.length + 1);
    const flow = flows.get(key);
    if (!callback || url.origin !== callback.origin || !flow || flow.busy || flow.until <= now() ||
        url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== flow.state) return failure(400);
    // 占住槽位直到换取身份结束，重复回调无法发起第二次网络交换。
    flow.busy = true;
    let response;
    try {
      const code = url.searchParams.get('code');
      if (url.searchParams.has('error') || url.searchParams.getAll('code').length !== 1 || !/^[A-Za-z0-9_-]{1,512}$/.test(code || '')) {
        throw new RequestError(400, '授权未完成');
      }
      const credentials = app();
      if (credentials.id !== flow.appId || companyIdentity()?.tenantKey !== flow.tenant) throw new RequestError(403, '公司身份已变化');
      if (flow.purpose === 'bind') once.peekBindTicket(flow.ticket, flow.bindGuard);
      let data;
      try { ({ data } = await feishuUserInfo(fetchImpl, credentials, callback, flow.verifier, code)); }
      catch { throw new RequestError(502, '飞书授权请求失败'); }
      if (data?.tenant_key !== flow.tenant || !/^ou_[A-Za-z0-9_-]+$/.test(data.open_id || '')) throw new RequestError(403, '飞书身份无效');
      const identity = { appId: flow.appId, tenantKey: flow.tenant, openId: data.open_id, unionId: data.union_id,
        userId: data.user_id, name: data.name };
      if (flow.purpose !== 'boss' && refreshSalesProfile && accounts.salesPolicy?.policy(flow.tenant).departments.length) {
        if (flows.get(key) !== flow || now() >= flow.until || app().id !== flow.appId ||
            companyIdentity()?.tenantKey !== flow.tenant) throw new RequestError(403, '公司身份已变化');
        if (flow.purpose === 'bind') once.peekBindTicket(flow.ticket, flow.bindGuard);
        const candidate = accounts.identifyCompanyFeishu(identity, companyIdentity(), flow.epoch, { unassigned: true });
        if (candidate?.status !== 'active' || (candidate.sales_removed &&
            (flow.purpose !== 'workbench' || !accounts.boardSummaryOnly?.(candidate)))) {
          throw new RequestError(403, '员工授权已变化');
        }
        await refreshSalesProfile(candidate);
      }
      let destination = flow.next;
      const exchangeCode = storage.transaction(() => {
        if (flows.get(key) !== flow || now() >= flow.until) throw new RequestError(410, '流程已过期');
        const company = companyIdentity();
        if (app().id !== flow.appId || company?.tenantKey !== flow.tenant) throw new RequestError(403, '公司身份已变化');
        const person = accounts.identifyCompanyFeishu(identity, company, flow.epoch, { mobile: true });
        if (person?.status !== 'active') throw new RequestError(403, '员工授权已变化');
        if (person.sales_removed) {
          if (flow.purpose === 'bind' || !accounts.boardSummaryOnly?.(person)) throw new RequestError(403, '员工授权已变化');
          // Do not carry a sales deep link, customer selector or old view into a summary-only login.
          destination = '/sales/m/boss';
          return once.issueExchangeCode({ personId:person.id, sessionKind:'boss_feishu', next:destination });
        }
        // A legacy WeCom-first ticket has no initiating Feishu session. During the pilot it
        // may continue the login, but only the authenticated reception flow can bind a number.
        const firstLogin = flow.purpose === 'bind' && accounts.singleReception?.(person);
        if (flow.purpose === 'bind' && !firstLogin && accounts.protectedReception?.(person)) {
          throw new RequestError(403, '试点已暂停，请联系销售管理员');
        }
        if (flow.purpose === 'workbench' || firstLogin) {
          const original = firstLogin && once.consumeBindTicket(flow.ticket, flow.bindGuard);
          const binding = salesBinding(person);
          if (original && binding && (binding.corpId !== original.corpId || binding.userId !== original.userId)) {
            throw new RequestError(409, '当前企微身份与接待号不一致', { code: 'VERSION_CONFLICT' });
          }
          if (binding) return once.issueExchangeCode({ personId: person.id, sessionKind: 'sales_wecom', corpId: binding.corpId, userId: binding.userId, next: destination });
          if (pendingReception(person)) {
            if (!accounts.singleReception?.(person)) throw new RequestError(403, '接待核验已暂停，请联系销售管理员');
            return once.issueExchangeCode({ personId: person.id, sessionKind: 'sales_feishu', next: destination });
          }
          const path = new URL(destination, callback).pathname;
          destination = path === '/sales/m/' ? destination : '/sales/m/?notice=boss-only';
          return once.issueExchangeCode({ personId: person.id, sessionKind: 'boss_feishu', next: destination });
        }
        if (flow.purpose === 'boss') return once.issueExchangeCode({ personId: person.id, sessionKind: 'boss_feishu', next: flow.next });
        sessions.requireSalesRole(person);
        const { corpId, userId, next } = once.consumeBindTicket(flow.ticket, flow.bindGuard);
        accounts.directory.bind(person.id, { corpId, userId }, { bindingStatus: 'verified' });
        return once.issueExchangeCode({ personId: person.id, sessionKind: 'sales_wecom', corpId, userId, next });
      });
      response = redirect(303, mobileExchangeLocation(destination, exchangeCode));
    } catch (error) {
      response = failure(error instanceof RequestError ? error.status : 500, error.code, flow.purpose === 'workbench');
    } finally { discard(key); }
    response.headers.append('set-cookie', flowHeader('', 0, url.protocol === 'https:'));
    if (flow.purpose === 'bind') response.headers.append('set-cookie', flowHeader('', 0, url.protocol === 'https:', bindCookie));
    return response;
  }

  function receptionGuard(request) {
    const { person, session } = mobileAuth(request, { sessions, sessionKind: 'sales_feishu' });
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant || tenant !== person.feishu_tenant || accounts.receptionState?.(person) !== 'missing') {
      throw new RequestError(409, '接待状态已变化，请重新用飞书登录', { code: 'VERSION_CONFLICT' });
    }
    return { tenant, personId: person.id, tokenHash: session.tokenHash,
      revision: accounts.directory.receptionRevision(person.id) };
  }

  function confirmReception(request, ticket, config) {
    return storage.transaction(() => {
      const proof = once.consumeReceptionTicket(ticket);
      const current = receptionGuard(request);
      if (Object.keys(current).some(k => proof[k] !== current[k]) || !config ||
          proof.corpId !== config.corpId || proof.agentId !== String(config.agentId) || proof.origin !== config.origin) {
        throw new RequestError(401, '请回到发起核验的手机页面重新操作', { code: 'BIND_TICKET_INVALID' });
      }
      const { personId, corpId, userId, next } = proof;
      accounts.directory.bind(personId, { corpId, userId, name: proof.name }, { bindingStatus: 'verified' });
      const session = once.exchange(once.issueExchangeCode({ personId, sessionKind: 'sales_wecom', corpId, userId, next }));
      sessions.revoke(bearer(request));
      return { session, next };
    });
  }

  async function handle(request) {
    const url = new URL(request.url);
    const oauth = url.pathname.startsWith(feishu + '/');
    try {
      if (!paths.has(url.pathname)) throw new RequestError(404, '找不到此操作');
      if (request.method !== paths.get(url.pathname)) throw new RequestError(405, '操作方式不支持');
      if (url.pathname === callbackPath) return officeCallback?.(url) ?? await finish(request, url);
      if (oauth) return start(request, url);
      if (url.pathname === root + '/exchange') return reply(200, once.exchange((await readBody(request))?.code));
      const token = bearer(request);
      sessions.revoke(token);
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      if (oauth) return failure(error instanceof RequestError ? error.status : 500);
      if (!(error instanceof RequestError)) throw error;
      return reply(error.status, { error: error.message, ...(error.code && { code: error.code }) });
    }
  }
  return { handlers: [...paths.keys()].map(path => [path, handle]), issuePcSession,
    authorizeSalesTask: sessions.authorizeSalesTask,
    startWecomFlow: once.startWecomFlow, consumeWecomFlow: once.consumeWecomFlow,
    issueExchangeCode: once.issueExchangeCode, issueBindTicket: once.issueBindTicket,
    receptionGuard, issueReceptionTicket: once.issueReceptionTicket, confirmReception,
    mobileAuth: (request, options = {}) => mobileAuth(request, { ...options, sessions, companyIdentity,
      ownerTenantFor: id => accounts.directory?.get(id)?.feishu_tenant }) };
}
