import { createHash, randomBytes } from 'node:crypto';

const stateLife = 5 * 60 * 1000;
const memberIdPattern = /^[A-Za-z0-9_.@-]{1,128}$/;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export function weComOwnerId(corpId, userId) {
  return 'wecom-' + createHash('sha256').update(corpId + ':' + userId).digest('hex').slice(0, 24);
}

export function readWeComLoginConfig(settings, worker) {
  let redirectUrl;
  try {
    const url = new URL(settings?.redirectUrl);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        url.hostname.includes('.') && /[a-z]/i.test(url.hostname) && url.hostname !== 'localhost' &&
        url.pathname === '/sales/wecom-return' && !url.search && !url.hash) redirectUrl = url.href;
  } catch { /* callback configuration is optional until enabled */ }
  return {
    enabled: Boolean(redirectUrl && /^\d{5,20}$/.test(String(settings?.agentId ?? '')) &&
      /^ww[A-Za-z0-9]+$/.test(worker?.corpId || '') && worker?.secret?.length >= 20),
    required: settings?.required === true,
    redirectUrl, agentId: settings?.agentId, corpId: worker?.corpId, secret: worker?.secret,
  };
}

export function createWeComLogin({ accounts, getConfig, fetchImpl = fetch, now = Date.now }) {
  const flows = new Map();
  let cachedToken;

  function sweep() {
    for (const [id, flow] of flows) if (flow.expiresAt <= now()) flows.delete(id);
  }

  async function api(path, params) {
    const url = new URL(path, 'https://qyapi.weixin.qq.com/cgi-bin/');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
    if (!response.ok) throw new Error('WeCom request failed');
    return response.json();
  }

  async function accessToken(cfg) {
    if (cachedToken?.corpId === cfg.corpId && cachedToken?.secret === cfg.secret && cachedToken.until > now()) {
      return cachedToken.token;
    }
    const result = await api('gettoken', { corpid: cfg.corpId, corpsecret: cfg.secret });
    if (result.errcode !== 0 || !result.access_token) throw new Error('WeCom credential rejected');
    cachedToken = {
      corpId: cfg.corpId, secret: cfg.secret, token: result.access_token,
      until: now() + Math.max(0, (Number(result.expires_in) - 120) * 1000),
    };
    return cachedToken.token;
  }

  function status(session) {
    sweep();
    const cfg = getConfig();
    const linked = session.account.wecom;
    const flow = Array.from(flows.values()).find(item => item.sessionKey === session.key);
    const profile = flow?.profile;
    return {
      enabled: cfg.enabled, required: cfg.required, hasFeishu: session.method === 'feishu',
      feishuName: session.person.name,
      linked: Boolean(linked?.corpId && linked.corpId === cfg.corpId),
      wecomName: linked?.corpId === cfg.corpId ? linked?.name : undefined,
      verifiedName: profile?.name, expiresAt: flow?.expiresAt, error: flow?.error,
    };
  }

  async function checkConnection(session) {
    const cfg = getConfig();
    if (!/^ww[A-Za-z0-9]+$/.test(cfg.corpId || '') || !cfg.secret?.length) {
      return reply({ error: '公司企微客户同步还没配置。' }, 503);
    }
    try {
      const token = await accessToken(cfg);
      const follow = await api('externalcontact/get_follow_user_list', { access_token: token });
      if (follow.errcode !== 0 || !Array.isArray(follow.follow_user)) {
        return reply({ error: '暂时读不到企微客户联系的授权成员。' }, 502);
      }
      const person = accounts.salesPerson(session, status(session).linked);
      const memberId = follow.follow_user.find(id => typeof id === 'string' && weComOwnerId(cfg.corpId, id) === person.id);
      if (!memberId) return reply({ connected: true, memberReady: false });
      const list = await api('externalcontact/list', { access_token: token, userid: memberId });
      if (list.errcode !== 0 || !Array.isArray(list.external_userid)) {
        return reply({ error: '企微已连通，暂时读不到当前销售名下的客户。' }, 502);
      }
      return reply({ connected: true, memberReady: true, contactCount: new Set(list.external_userid).size });
    } catch {
      return reply({ error: '暂时连不上公司企微客户接口，请稍后再试。' }, 502);
    }
  }

  function begin(session) {
    sweep();
    const cfg = getConfig();
    if (session.method !== 'feishu') return reply({ error: '请先使用公司飞书扫码登录' }, 401);
    if (!cfg.enabled) return reply({ error: '企业微信应用还未配置网页登录回调域' }, 503);
    if (session.account.wecom?.corpId === cfg.corpId) return reply(status(session));
    for (const [id, flow] of flows) if (flow.sessionKey === session.key) flows.delete(id);
    if (flows.size >= 128) return reply({ error: '企微扫码请求较多，请稍后试' }, 429);
    const state = randomBytes(24).toString('hex');
    const expiresAt = now() + stateLife;
    flows.set(state, { sessionKey: session.key, corpId: cfg.corpId, agentId: cfg.agentId,
      redirectUrl: cfg.redirectUrl, expiresAt });
    const url = new URL('https://open.work.weixin.qq.com/wwopen/sso/qrConnect');
    url.search = new URLSearchParams({
      appid: cfg.corpId, agentid: String(cfg.agentId), redirect_uri: cfg.redirectUrl,
      state, lang: 'zh',
    }).toString();
    return reply({ url: url.href, expiresAt });
  }

  async function complete(callback) {
    sweep();
    const states = callback.searchParams.getAll('state');
    const codes = callback.searchParams.getAll('code');
    if (states.length !== 1 || codes.length !== 1 || !/^[A-Za-z0-9_-]{1,512}$/.test(codes[0])) return false;
    const flow = flows.get(states[0]);
    const cfg = getConfig();
    if (!flow || flow.used || !cfg.enabled || cfg.corpId !== flow.corpId ||
        cfg.agentId !== flow.agentId || cfg.redirectUrl !== flow.redirectUrl) return false;
    flow.used = true;
    try {
      const token = await accessToken(cfg);
      const identity = await api('auth/getuserinfo', { access_token: token, code: codes[0] });
      if (identity.errcode !== 0 || !memberIdPattern.test(identity.userid || '')) {
        flow.error = '请在企业微信里切换到本公司成员身份，再重新扫码。';
        return false;
      }
      const profile = await api('user/get', { access_token: token, userid: identity.userid });
      if (profile.errcode !== 0 || profile.userid !== identity.userid || (profile.status != null && profile.status !== 1)) {
        flow.error = '这位成员暂未开通应用访问权限，请核对企微应用可见范围。';
        return false;
      }
      if (flow.expiresAt <= now() || flows.get(states[0]) !== flow) return false;
      flow.profile = {
        corpId: cfg.corpId, ownerId: weComOwnerId(cfg.corpId, identity.userid), userId: identity.userid,
        name: String(profile.name || '企业微信成员').trim().slice(0, 100) || '企业微信成员',
      };
      return true;
    } catch {
      flow.error = '企业微信身份暂未验证成功，请重新扫码。';
      return false;
    }
  }

  function confirm(session) {
    sweep();
    if (session.method !== 'feishu') return reply({ error: '请先使用公司飞书扫码登录' }, 401);
    const [id, flow] = Array.from(flows.entries()).find(([, item]) => item.sessionKey === session.key) || [];
    const cfg = getConfig();
    if (!flow?.profile || !cfg.enabled || flow.corpId !== cfg.corpId ||
        flow.agentId !== cfg.agentId || flow.redirectUrl !== cfg.redirectUrl) {
      return reply({ error: '请先完成本次企业微信扫码' }, 409);
    }
    if (!accounts.linkWeCom(session, flow.profile)) {
      flows.delete(id);
      return reply({ error: '这个企微身份已关联其他账号，或与当前客资负责人不同。请核对两个账号。' }, 409);
    }
    flows.delete(id);
    return reply({ ok: true });
  }

  return { status, checkConnection, begin, complete, confirm };
}
