import { createHash, randomBytes } from 'node:crypto';
import { reply } from './http.mjs';
import { companyLoginScope } from '../sales-feishu-login.mjs';

export const feishuCallbackPath = '/sales/feishu-return';
const authorize = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize';
const api = 'https://open.feishu.cn/open-apis/authen/';
const lifetime = 300;
const interval = 3;
const cookieName = 'sales_feishu_flow';
const nonce = () => randomBytes(24).toString('base64url');
const json = (value, status = 200) => reply(status, value);

export function feishuAuthorization(appId, redirect, scope = companyLoginScope) {
  const verifier = randomBytes(32).toString('base64url');
  const state = nonce();
  const login = new URL(authorize);
  login.search = new URLSearchParams({
    client_id: appId, response_type: 'code', redirect_uri: redirect.href, scope,
    state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { appId, state, verifier, url: login.href };
}

export async function feishuUserInfo(fetchImpl, app, redirect, verifier, code) {
  async function ask(path, options) {
    const response = await fetchImpl(api + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(14000) });
    if (!response.ok) throw new Error('飞书网页授权请求失败');
    const data = await response.json();
    if (data.code !== 0) throw new Error('飞书拒绝了网页授权请求');
    return data;
  }
  const token = await ask('v2/oauth/token', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ grant_type: 'authorization_code', client_id: app.id, client_secret: app.secret,
      code, redirect_uri: redirect.href, code_verifier: verifier }),
  });
  if (typeof token.access_token !== 'string' || !token.access_token ||
      String(token.token_type || 'bearer').toLowerCase() !== 'bearer') throw new Error('飞书未返回有效令牌');
  const { data } = await ask('v1/user_info', { headers: { authorization: 'Bearer ' + token.access_token } });
  return { token, data };
}

export function validateFeishuOAuth(raw) {
  if (!raw || !/^cli_[A-Za-z0-9]{8,64}$/.test(raw.appId || '') ||
      typeof raw.appSecret !== 'string' || !/^[!-~]{12,350}$/.test(raw.appSecret)) {
    throw new Error('请填写飞书网页授权应用的 App ID 和 App Secret');
  }
  const redirect = URL.parse(raw.redirectUrl || '');
  if (redirect?.protocol !== 'https:' || redirect.pathname !== feishuCallbackPath ||
      redirect.search || redirect.hash || redirect.username || redirect.password) {
    throw new Error('飞书网页授权须使用 HTTPS 的 /sales/feishu-return 回调地址');
  }
  return redirect;
}

export function createFeishuOAuth({ accounts, companyIdentity, settings, getApp, gatewayConfig, fetchImpl = fetch, now = Date.now }) {
  const redirect = validateFeishuOAuth(settings);
  const credentials = () => getApp?.() || { id: settings.appId, secret: settings.appSecret };
  const flows = new Map();
  const byState = new Map();
  const followupTokens = new Map();
  const followupScope = 'docs:permission.member:auth';

  function discard(key) {
    const flow = flows.get(key);
    if (flow) byState.delete(flow.state);
    flows.delete(key);
  }

  function sweep() {
    for (const [key, flow] of flows) if (flow.until <= now()) discard(key);
    for (const [id, credential] of followupTokens) if (credential.until <= now()) followupTokens.delete(id);
  }

  function setFlow(response, key, age, secure) {
    response.headers.append('set-cookie', cookieName + '=' + key + '; Path=/sales; HttpOnly; SameSite=Strict; Max-Age=' +
      age + (secure ? '; Secure' : ''));
    return response;
  }

  function pending(flow) {
    return json({ phase: 'oauth', url: flow.url, interval, expiresAt: flow.until });
  }

  function start(secure) {
    if (flows.size >= 64) return json({ error: '飞书授权请求较多，请稍后重试' }, 429);
    if (!companyIdentity()?.tenantKey || gatewayConfig()?.origin.origin !== redirect.origin) {
      return json({ error: '请先配置公司飞书身份和与回调地址一致的团队 HTTPS 入口' }, 503);
    }
    const key = nonce();
    const { id: appId } = credentials();
    const scope = companyLoginScope + (settings.followupAccessProbe === true ? ' ' + followupScope : '');
    const flow = { ...feishuAuthorization(appId, redirect, scope), until: now() + lifetime * 1000,
      issuedAtEpoch: accounts.loginWatermark?.() };
    byState.set(flow.state, key);
    flows.set(key, flow);
    return setFlow(pending(flow), key, lifetime, secure);
  }

  function callbackPage(status, message) {
    const result = reply(status, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>飞书网页登录</title><p>' +
      message + '</p></html>', 'text/html; charset=utf-8');
    result.headers.set('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    return result;
  }

  return {
    followupAccessToken(id) {
      const saved = followupTokens.get(id);
      if (saved?.until > now() && saved.tenant === companyIdentity()?.tenantKey && saved.appId === credentials().id) {
        try { if ((accounts.currentSalesSession ?? accounts.currentSession)(saved.session) === id) return saved.token; }
        catch { /* Revoked sessions cannot supply an access probe. */ }
      }
      followupTokens.delete(id);
    },
    async teamAppId() { return credentials().id; },
    async configureTeamApp() { throw new Error('请在独立服务配置文件中修改飞书网页授权应用'); },
    async web(request, endpoint, secure, authorize, prepare) {
      sweep();
      const key = (request.headers.get('cookie') || '').split(';').map(value => value.trim())
        .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
      const flow = flows.get(key);
      if (endpoint === 'feishu-start') return flow ? pending(flow) : start(secure);
      if (!flow) return json({ error: '飞书授权已过期，请重新登录' }, 410);
      if (!flow.identity && !flow.error) return pending(flow);
      discard(key);
      const session = flow.identity && await accounts.loginCompanyFeishu(flow.identity, companyIdentity(), secure, flow.issuedAtEpoch, authorize, prepare);
      if (session?.ok && flow.followupCredential) {
        const { appId, tenantKey } = flow.identity;
        const signedIn = accounts.teamSession(session.headers.get('set-cookie'), appId, tenantKey);
        if (signedIn) followupTokens.set(signedIn.person.id, { ...flow.followupCredential, appId, tenant: tenantKey, session: signedIn });
      }
      return setFlow(session || json({ error: flow.error || '请在飞书切换到本公司的组织身份，再重新登录' }, 403),
        '', 0, secure);
    },
    async callback(request) {
      if (request.method !== 'GET') return json({ error: '操作方式不支持' }, 405);
      sweep();
      const url = new URL(request.url);
      const state = url.searchParams.get('state');
      const key = byState.get(state);
      const flow = flows.get(key);
      if (url.origin !== redirect.origin || url.pathname !== redirect.pathname ||
          !flow || url.searchParams.getAll('state').length !== 1) {
        return callbackPage(400, '授权请求无效或已过期。请返回工作台重新登录。');
      }
      byState.delete(state);
      const code = url.searchParams.get('code');
      if (url.searchParams.has('error') || !/^[A-Za-z0-9_-]{1,512}$/.test(code || '') || url.searchParams.getAll('code').length !== 1) {
        flow.error = '飞书授权未完成，请重新登录';
        return callbackPage(400, flow.error);
      }
      try {
        const app = credentials();
        const appId = app.id;
        if (flow.appId !== appId) throw new Error('飞书登录应用已更改');
        const { token, data } = await feishuUserInfo(fetchImpl, app, redirect, flow.verifier, code);
        if (!/^ou_[A-Za-z0-9_-]+$/.test(data?.open_id || '') || data.tenant_key !== companyIdentity()?.tenantKey) {
          flow.error = '请在飞书切换到本公司的组织身份，再重新登录';
          return callbackPage(403, flow.error);
        }
        if (now() >= flow.until || flows.get(key) !== flow) return callbackPage(410, '飞书授权已过期。请返回工作台重新登录。');
        flow.identity = { appId, openId: data.open_id, tenantKey: data.tenant_key, unionId: data.union_id,
          userId: data.user_id, name: data.name };
        if (settings.followupAccessProbe === true && typeof token.scope === 'string' &&
            token.scope.split(/\s+/).includes(followupScope) && token.expires_in > 0) {
          flow.followupCredential = { token: token.access_token, until: now() + Math.min(token.expires_in, 7200) * 1000 };
        }
        return callbackPage(200, '飞书身份已核验。请返回发起登录的工作台窗口。');
      } catch {
        flow.error = '无法完成飞书网页授权，请稍后重试';
        return callbackPage(502, flow.error);
      }
    },
  };
}
