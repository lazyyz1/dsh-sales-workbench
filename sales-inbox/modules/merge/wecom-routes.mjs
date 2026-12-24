import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { failure, redirect } from '../auth/mobile-auth-routes.mjs';
import { safeMobileNext } from '../auth/one-time.mjs';
import { createWeComMobileOAuth } from '../auth/wecom-oauth.mjs';
import { SESSION_KINDS } from '../shared/contracts.mjs';
import { createWeComJsSdkSigner } from '../sidebar-ai/jssdk-sign.mjs';
import { assertSalesTenant, fields, invalid, jsonBody, parameters, tenantForbidden, wrongMethod } from '../mobile-api/shared.mjs';

const root = '/sales/m-api/auth/wecom';
const start = root + '/start', callback = root + '/callback', verify = root + '/verify';
const sign = '/sales/m-api/wecom/jssdk-sign';
const cookieName = 'sales_mobile_wecom_flow';
const bindCookieName = 'sales_mobile_oauth';
const feishuAuthRoot = '/sales/m-api/auth/feishu';
const lifetime = 300;
const sales = SESSION_KINDS.SALES_WECOM;
export const wecomRouteSpecs = [start, callback, verify, sign].map(path => ({
  path, methods: path === start ? ['GET','POST'] : path === verify ? ['POST'] : ['GET'],
  kind: 'exact', transport: 'web', access: 'team',
}));

function cookie(value, maxAge, secure) {
  return cookieName + '=' + value + '; Path=' + root + '; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

function bindCookie(value, maxAge, secure) {
  return bindCookieName + '=' + value + '; Path=' + feishuAuthRoot + '; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

function readCookie(request) {
  const cookies = (request.headers.get('cookie') ?? '').split(';').map(s => s.trim()).filter(s => s.startsWith(cookieName + '='));
  return cookies.length === 1 ? cookies[0].slice(cookieName.length + 1) : '';
}

export function createMobileWecomRoutes({ storage, mobileLogin, wecomLoginConfig, sidebarConfig = () => ({}), workbenchOrigin, fetchImpl, now = Date.now }) {
  function getCorpConfig(corpId) {
    const app = wecomLoginConfig();
    const sidebar = sidebarConfig();
    const { sidebarAgentId, sidebarAgentSecret } = sidebar;
    if (corpId && corpId === app.corpId && (!sidebar.corpId || sidebar.corpId === corpId) && sidebarAgentId && sidebarAgentSecret) {
      return { corpId, agentId: sidebarAgentId, agentSecret: sidebarAgentSecret };
    }
    return corpId && corpId === app.corpId && app.agentSecret
      ? { corpId, agentId: app.agentId, agentSecret: app.agentSecret } : null;
  }
  function lookupBinding(corpId, userId) {
    assertFlowCurrent();
    return storage.read(db => db.prepare(`SELECT status, binding_status, employee_id AS personId, id AS bindingId
      FROM employee_wecom_accounts WHERE corp_id=? AND user_id=?
      ORDER BY (status='active') DESC, id DESC LIMIT 1`).get(corpId, userId));
  }
  // fetch 的 TypeError 属于企微请求故障，须与 A 对输入的 TypeError 区分。
  async function fetchWecom(url, options) {
    try { return await fetchImpl(url, options); }
    catch (error) {
      if (error?.status === 409 || error?.code === 'SANDBOX_BLOCKED') {
        throw new RequestError(error.status ?? 409, error.message, { code: error.code ?? 'SANDBOX_BLOCKED' });
      }
      throw new RequestError(502, '企微接口请求失败', { code: 'WECOM_UPSTREAM_ERROR' });
    }
  }
  function actorFor(request) {
    const identity = mobileLogin.mobileAuth(request, { sessionKind: sales, wecomRequired: true });
    assertSalesTenant(identity, tenantForbidden);
    const { person, session } = identity;
    const { corpId, bindingId, credentialEpoch: sessionEpoch, expiresAt, sessionKind } = session;
    const config = getCorpConfig(corpId);
    if (!config) throw new RequestError(403, '企微应用或绑定失效', { code: 'FORBIDDEN' });
    return { sessionKind, personId: person.id, corpId, bindingId, sessionEpoch, expiresAt, agentId: config.agentId };
  }
  // 共享 A 的应用票据缓存，验权和回调截止时间仍绑定到各自的请求。
  const context = new AsyncLocalStorage();
  function assertFlowCurrent() {
    const flow = context.getStore().flow;
    if (now() >= flow.expiresAt) throw new RequestError(410, '授权期间流程已过期');
    if (workbenchOrigin() !== flow.origin) throw new RequestError(403, '企业授权已变化');
    const config = getCorpConfig(flow.corpId);
    if (!config || !flow.agentId || flow.agentId !== String(config.agentId)) {
      throw new RequestError(403, '企微应用已变更，请重新授权', { code: 'WECOM_AGENT_CHANGED' });
    }
  }
  let cached;
  function services(publicOrigin) {
    if (cached?.origin === publicOrigin) return cached;
    const common = { getCorpConfig, fetchImpl: fetchWecom, now };
    const oauth = createWeComMobileOAuth({ ...common, publicOrigin, lookupBinding,
      consumeFlow(args) {
        const flow = mobileLogin.consumeWecomFlow(args, publicOrigin);
        context.getStore().flow = flow;
        if (flow) assertFlowCurrent();
        return flow;
      },
      issueExchangeCode({ personId, bindingId, corpId, wecomUserId, next }) {
        assertFlowCurrent();
        return mobileLogin.issueExchangeCode({ personId, bindingId: Number(bindingId), corpId, userId: wecomUserId, next, sessionKind: sales });
      },
      issueReceptionTicket({ corpId, wecomUserId, next, binding, name }) {
        assertFlowCurrent();
        const { flow } = context.getStore();
        if (binding?.status === 'active' && binding.personId !== flow.reception.personId) {
          throw new RequestError(409, '请核实接待号归属', { code: 'VERSION_CONFLICT' });
        }
        return mobileLogin.issueReceptionTicket({ ...flow.reception, corpId, userId: wecomUserId, name,
          next, origin: flow.origin, agentId: flow.agentId });
      },
      issueBindTicket({ corpId, wecomUserId, next }) {
        assertFlowCurrent();
        const bindGuard = randomBytes(32).toString('base64url');
        const bindGuardDigest = createHash('sha256').update(bindGuard).digest('hex');
        context.getStore().bindGuard = bindGuard;
        return mobileLogin.issueBindTicket({ corpId, userId: wecomUserId, next, bindGuardDigest });
      } });
    const signer = createWeComJsSdkSigner({ ...common, allowedOrigins: [publicOrigin], verifyActor: () => actorFor(context.getStore().request) });
    cached = { origin: publicOrigin, oauth, signer };
    return cached;
  }
  async function oauthRoute(request) {
    const url = new URL(request.url);
    const finish = url.pathname === callback;
    const reception = request.method === 'POST' && url.pathname === start;
    const secure = url.protocol === 'https:';
    let response;
    try {
      if (!reception && request.method !== 'GET') throw wrongMethod();
      const origin = workbenchOrigin();
      if (!origin || storage.readOnly) throw new RequestError(503, '企微授权暂不可用');
      const { oauth } = services(origin);
      const corpId = wecomLoginConfig().corpId;
      if (!finish) {
        const { next } = parameters(url.searchParams, ['next']);
        const state = randomBytes(32).toString('base64url');
        let location;
        try { location = oauth.buildAuthorizeUrl({ corpId, state }); }
        catch { throw new RequestError(503, '企微应用未配置'); }
        const agentId = new URL(location).searchParams.get('agentid');
        const guard = reception && mobileLogin.receptionGuard(request);
        const key = mobileLogin.startWecomFlow({ flowId: state, state, origin, corpId, agentId, next: safeMobileNext(next),
          ...(guard && { reception: guard }) }, lifetime * 1000);
        response = reception ? reply(200, { url: location }) : redirect(302, location);
        response.headers.set('set-cookie', cookie(key, lifetime, secure));
      } else {
        if (url.searchParams.getAll('state').length !== 1) throw invalid();
        const code = !url.searchParams.has('error') && url.searchParams.getAll('code').length === 1 ? url.searchParams.get('code') : null;
        const store = {};
        const result = await context.run(store, () => oauth.handleCallback({ corpId, state: url.searchParams.get('state'), code,
          flowCookie: readCookie(request) }));
        response = redirect(303, result.redirectTo);
        if (store.bindGuard) response.headers.append('set-cookie', bindCookie(store.bindGuard, 60, secure));
      }
    } catch (error) {
      if (reception) return verificationError(error);
      response = failure(error.status ?? (error.code?.startsWith('ERR_SQLITE') ? 500 : error instanceof TypeError ? 400 : 502), error.code,
        false, finish);
    }
    if (finish) response.headers.append('set-cookie', cookie('', 0, secure));
    return response;
  }
  function verificationError(error) {
    if (!(error instanceof RequestError)) throw error;
    return reply(error.status, { error: '未能核验接待号，请返回原页面重试或在电脑端扫码。', code: error.code });
  }
  async function confirm(request) {
    try {
      if (request.method !== 'POST') throw wrongMethod();
      if (storage.readOnly) throw new RequestError(503, '暂时无法核验');
      const body = await jsonBody(request);
      fields(body, ['ticket']);
      const config = getCorpConfig(wecomLoginConfig().corpId);
      return reply(200, mobileLogin.confirmReception(request, body.ticket, { corpId: config?.corpId,
        agentId: config?.agentId, origin: workbenchOrigin() }));
    } catch (error) { return verificationError(error); }
  }
  async function signature(request) {
    try {
      if (request.method !== 'GET') throw wrongMethod();
      const actor = actorFor(request);
      const { url } = parameters(new URL(request.url).searchParams, ['url']);
      const origin = workbenchOrigin();
      if (!origin) throw new RequestError(503, '公开地址未配置', { code: 'WECOM_UNCONFIGURED' });
      const result = await context.run({ request }, () => services(origin).signer.sign({ actor, corpId: actor.corpId, url }));
      // A 在获取 ticket 前复核，返回签名前再拦住等待期间的登出或撤权。
      try {
        const current = actorFor(request);
        if (current.agentId !== actor.agentId || origin !== workbenchOrigin()) throw new Error();
      } catch { throw new RequestError(403, '企微授权已变化', { code: 'FORBIDDEN' }); }
      return reply(200, result);
    } catch (error) {
      const status = error.status ?? (error instanceof TypeError ? 400 : 502);
      return reply(status, { error: error instanceof RequestError ? error.message : status === 400 ? '签名地址无效' : '企微签名请求失败',
        code: error.code ?? (status === 400 ? 'INVALID_ARGUMENT' : 'WECOM_UPSTREAM_ERROR') });
    }
  }
  return [[start, oauthRoute], [callback, oauthRoute], [verify, confirm], [sign, signature]];
}
