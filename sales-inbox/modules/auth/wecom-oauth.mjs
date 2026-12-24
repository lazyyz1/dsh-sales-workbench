import { DEFAULT_LIMITS, MOBILE_BASE_PATH, normalizeBindingId, validWeComId } from '../shared/contracts.mjs';

const mobilePath = path => path === MOBILE_BASE_PATH || path.startsWith(MOBILE_BASE_PATH + '/');

export function isMobilePageUrl(url) {
  return url?.protocol === 'https:' && !url.username && !url.password && mobilePath(url.pathname) &&
    !/%(?:2f|5c)/i.test(url.pathname);
}

function mobileNext(value) {
  const base = 'https://mobile.invalid';
  const target = typeof value === 'string' && URL.parse(value, base);
  if (!value?.startsWith('/') || value.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(value) ||
      !isMobilePageUrl(target) || target.origin !== base) throw new TypeError('Invalid mobile return path');
  return target;
}

// Each registered app owns its own token, tickets and pending refreshes.
export function createWeComCredentials({ getCorpConfig, fetchImpl, now }) {
  const apps = new Map();

  async function api(path, params) {
    const url = new URL(path, 'https://qyapi.weixin.qq.com/cgi-bin/');
    url.search = new URLSearchParams(params);
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error('WeCom request failed');
    const data = await response.json();
    if (!data || (data.errcode !== undefined && data.errcode !== 0)) throw new Error('WeCom request rejected');
    return data;
  }

  function app(corpId) {
    if (typeof corpId !== 'string' || !/^ww[A-Za-z0-9]{1,126}$/.test(corpId)) throw new TypeError('Invalid WeCom corpId');
    const config = getCorpConfig(corpId);
    const agentId = config?.agentId;
    const secret = config?.agentSecret ?? config?.corpSecret ?? config?.secret;
    if (!config || (config.corpId !== undefined && config.corpId !== corpId) ||
        !/^[1-9]\d{0,19}$/.test(String(agentId)) || typeof secret !== 'string' || !secret.trim()) {
      throw new Error('Unregistered WeCom app');
    }
    const existing = apps.get(corpId);
    if (existing?.secret === secret && existing.agentId === agentId) return existing;
    const cache = new Map();

    function credential(key, field, load) {
      const entry = cache.get(key);
      if (entry?.pending) return entry.pending;
      if (entry?.until > now()) return entry.value;
      const started = now();
      const pending = load().then(data => {
        const value = data[field];
        if (typeof value !== 'string' || !value.length) throw new Error('Missing WeCom credential');
        const ttl = Math.min(Number(data.expires_in ?? 7200), 7200);
        cache.set(key, { value, until: started + Math.max(0, ttl - 300) * 1000 });
        return value;
      }).catch(error => {
        cache.delete(key);
        throw error;
      });
      cache.set(key, { pending });
      return pending;
    }

    const accessToken = () => credential('access_token', 'access_token',
      () => api('gettoken', { corpid: corpId, corpsecret: secret }));
    const ticket = agent => credential(agent ? 'agent_jsapi_ticket' : 'jsapi_ticket', 'ticket', async () => {
      const params = { access_token: await accessToken() };
      return agent ? api('ticket/get', { ...params, type: 'agent_config' }) : api('get_jsapi_ticket', params);
    });
    const registered = { agentId, secret, accessToken, ticket };
    apps.set(corpId, registered);
    return registered;
  }
  return { app, api };
}

export function createWeComMobileOAuth({ getCorpConfig, fetchImpl = fetch, lookupBinding, issueBindTicket, issueReceptionTicket, consumeFlow,
  issueExchangeCode, publicOrigin, callbackPath = '/sales/m-api/auth/wecom/callback', now = Date.now } = {}) {
  if (typeof consumeFlow !== 'function') throw new TypeError('consumeFlow is required');
  const origin = URL.parse(publicOrigin);
  if (!origin || origin.protocol !== 'https:' || origin.origin !== publicOrigin ||
      !/^\/(?!\/)[A-Za-z0-9/_-]+$/.test(callbackPath)) throw new TypeError('Invalid WeCom callback configuration');
  const callbackUrl = origin.origin + callbackPath;
  const { app, api } = createWeComCredentials({ getCorpConfig, fetchImpl, now });

  function buildAuthorizeUrl({ corpId, redirectUri, state }) {
    const { agentId } = app(corpId);
    if ((redirectUri !== undefined && redirectUri !== callbackUrl) ||
        typeof state !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(state)) throw new TypeError('Invalid WeCom authorization request');
    const url = new URL('https://open.weixin.qq.com/connect/oauth2/authorize');
    url.search = new URLSearchParams({ appid: corpId, agentid: agentId, redirect_uri: callbackUrl,
      response_type: 'code', scope: 'snsapi_base', state });
    url.hash = 'wechat_redirect';
    return url.href;
  }

  async function handleCallback({ corpId: requestedCorp, code, state, flowCookie, next }) {
    if (typeof flowCookie !== 'string' || !flowCookie.trim() || typeof state !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(state)) throw new TypeError('Invalid WeCom OAuth flow');
    const flow = await consumeFlow({ state, flowCookie });
    const corpId = flow?.corpId;
    if (typeof flow?.flowId !== 'string' || !flow.flowId.trim() || !validWeComId(flow.corpId) ||
        (requestedCorp !== undefined && requestedCorp !== corpId) ||
        state !== flow.state || (next !== undefined && next !== flow.next)) {
      throw new TypeError('Invalid WeCom OAuth flow');
    }
    const target = mobileNext(flow.next);
    if (typeof code !== 'string' || !code.trim() || code.length > 1024) throw new TypeError('Invalid WeCom OAuth code');
    const identity = await api('auth/getuserinfo', { access_token: await app(corpId).accessToken(), code });
    const wecomUserId = identity.userid ?? identity.UserId;
    if (!validWeComId(wecomUserId)) throw new Error('Missing WeCom member identity');
    const binding = await lookupBinding(corpId, wecomUserId);
    const claims = { corpId, wecomUserId, next: target.pathname + target.search + target.hash };
    if (flow.reception) {
      // Never exchange another employee's verified WeCom login on a verification request.
      const profile = await api('user/get', { access_token: await app(corpId).accessToken(), userid: wecomUserId });
      if (profile.userid !== wecomUserId || profile.status !== 1) throw new Error('Inactive WeCom member');
      const ticket = await issueReceptionTicket({ ...claims, binding, name: String(profile.name || '').trim().slice(0, 100) });
      return { matched: false, redirectTo: MOBILE_BASE_PATH + '/bind-feishu?verify=' + encodeURIComponent(ticket) };
    }
    if (binding?.status === 'active' && binding.binding_status === 'verified') {
      const personId = binding.personId ?? binding.employee_id;
      const bindingId = normalizeBindingId(binding.bindingId ?? binding.id);
      if (!personId || !bindingId) throw new Error('Incomplete verified binding');
      const exchangeCode = await issueExchangeCode({ ...claims, personId, bindingId, ttlMs: DEFAULT_LIMITS.exchangeCodeTtlMs });
      if (typeof exchangeCode !== 'string' || !exchangeCode) throw new Error('Missing exchange code');
      target.searchParams.set('code', exchangeCode);
      return { matched: true, code: exchangeCode, personId, bindingId, redirectTo: target.pathname + target.search + target.hash };
    }
    const bindTicket = await issueBindTicket({ ...claims, flowId: flow.flowId, ttlMs: DEFAULT_LIMITS.bindTicketTtlMs });
    if (typeof bindTicket !== 'string' || !bindTicket) throw new Error('Missing bind ticket');
    return { matched: false, bindTicket, redirectTo: MOBILE_BASE_PATH + '/bind-feishu?ticket=' + encodeURIComponent(bindTicket) };
  }
  return { buildAuthorizeUrl, handleCallback };
}

