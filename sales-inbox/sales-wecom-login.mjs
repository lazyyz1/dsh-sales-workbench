import { createHash, randomBytes } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';
import { wecomMismatchMessage } from './people.mjs';

const stateLife = 5 * 60 * 1000;
const memberCacheLife = 10 * 60 * 1000;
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
      /^ww[A-Za-z0-9]+$/.test(worker?.corpId || '') && (settings?.agentSecret || worker?.secret)?.length >= 20),
    required: settings?.required === true,
    redirectUrl, agentId: settings?.agentId, corpId: worker?.corpId, secret: worker?.secret, agentSecret: settings?.agentSecret,
  };
}

export function createWeComLogin({ accounts, getConfig, fetchImpl = fetch, now = Date.now }) {
  const flows = new Map();
  const tokens = new Map();
  let memberCache;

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
    const cachedToken = tokens.get(cfg.secret);
    if (cachedToken?.corpId === cfg.corpId && cachedToken.until > now()) {
      return cachedToken.token;
    }
    const result = await api('gettoken', { corpid: cfg.corpId, corpsecret: cfg.secret });
    if (result.errcode !== 0 || !result.access_token) throw new Error('WeCom credential rejected');
    if (tokens.size >= 4) tokens.clear();
    tokens.set(cfg.secret, {
      corpId: cfg.corpId, token: result.access_token,
      until: now() + Math.max(0, (Number(result.expires_in) - 120) * 1000),
    });
    return result.access_token;
  }

  const selectionConfigured = cfg => /^ww[A-Za-z0-9]+$/.test(cfg.corpId || '') && Boolean(cfg.secret);
  const canSelect = session => session.method === 'feishu' && ['todo', 'mismatch'].includes(status(session).bindingStatus);

  function status(session) {
    sweep();
    const cfg = getConfig();
    const linked = session.account.wecom;
    const flow = Array.from(flows.values()).find(item => item.sessionKey === session.key);
    const profile = flow?.profile;
    const isLinked = Boolean(linked?.userId && (!cfg.corpId || linked.corpId === cfg.corpId));
    const bindingStatus = isLinked ? linked.bindingStatus || 'verified' : 'todo';
    return {
      enabled: cfg.enabled, required: true, hasFeishu: session.method === 'feishu',
      feishuName: session.person.name,
      linked: isLinked, bindingStatus, selectionEnabled: selectionConfigured(cfg),
      wecomName: isLinked ? linked.name : undefined,
      message: bindingStatus === 'mismatch' ? wecomMismatchMessage : bindingStatus === 'pending-verify'
        ? '待核验。请在这台电脑登录企业微信并完成一次采集。' : '',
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
      const memberId = follow.follow_user.includes(session.account.wecom?.userId) ? session.account.wecom.userId : '';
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

  async function verifyMember(userId, cfg = getConfig(), token) {
    if (!cfg.corpId || !cfg.secret || !memberIdPattern.test(userId || '')) throw new RequestError(400, '企微成员标识或公司配置有误');
    const profile = await api('user/get', { access_token: token || await accessToken({ ...cfg, secret: cfg.agentSecret || cfg.secret }), userid: userId });
    if (profile.errcode !== 0 || profile.userid !== userId || (profile.status != null && profile.status !== 1)) {
      throw new RequestError(409, '这位成员暂未开通应用访问权限，请核对企微应用可见范围。');
    }
    return { corpId: cfg.corpId, userId, name: String(profile.name || '企业微信成员').trim().slice(0, 100) || '企业微信成员' };
  }

  function memberProfiles(cfg) {
    const key = JSON.stringify([cfg.corpId, cfg.secret, cfg.agentSecret]);
    if (memberCache?.key === key && memberCache.until > now()) return memberCache.job;
    const cache = { key, until: Infinity };
    cache.job = (async () => {
      const token = await accessToken(cfg);
      const follow = await api('externalcontact/get_follow_user_list', { access_token: token });
      if (follow.errcode !== 0 || !Array.isArray(follow.follow_user)) throw new Error('WeCom member list rejected');
      const ids = [...new Set(follow.follow_user.filter(id => typeof id === 'string' && memberIdPattern.test(id)))];
      const profileToken = ids.length && await accessToken({ ...cfg, secret: cfg.agentSecret || cfg.secret });
      const profiles = [];
      for (let i = 0; i < ids.length; i += 6) {
        const group = await Promise.all(ids.slice(i, i + 6).map(id => verifyMember(id, cfg, profileToken).catch(error => {
          if (!(error instanceof RequestError) || error.status !== 409) throw error;
          return null;
        })));
        profiles.push(...group.filter(Boolean));
      }
      cache.until = now() + memberCacheLife;
      return profiles.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.userId.localeCompare(b.userId));
    })().catch(error => {
      if (memberCache === cache) memberCache = undefined;
      throw error;
    });
    memberCache = cache;
    return cache.job;
  }

  async function selectionProfiles(session) {
    if (!canSelect(session)) throw new RequestError(409, '此账号已有企微绑定，请联系管理员');
    const cfg = getConfig();
    if (!selectionConfigured(cfg)) throw new RequestError(503, '请联系管理员配置企微客户联系');
    let profiles;
    try { profiles = await memberProfiles(cfg); }
    catch (error) { throw new RequestError(502, '暂时读不到企微成员，请联系管理员检查客户联系权限和可信 IP', { cause: error }); }
    const current = getConfig();
    if (cfg.corpId !== current.corpId || cfg.secret !== current.secret || cfg.agentSecret !== current.agentSecret) {
      throw new RequestError(409, '企微配置已更新，请重新选择');
    }
    return profiles;
  }

  async function members(session) {
    const profiles = await selectionProfiles(session);
    return reply({ members: profiles.flatMap(({ corpId, userId, name }) => {
      const bound = accounts.directory?.bindingOwner(corpId, userId);
      if (bound?.status === 'dismissed') return [];
      return [{ userId, name, selectable: !bound || bound.id === session.person.id ||
        bound.status === 'pending-login' && !bound.feishu_open_id }];
    }) });
  }

  async function select(session, userId) {
    if (typeof userId !== 'string' || !memberIdPattern.test(userId)) throw new RequestError(400, '请选择企微成员');
    const profile = (await selectionProfiles(session)).find(item => item.userId === userId);
    if (!profile) throw new RequestError(409, '这位成员不在企微客户联系授权范围内');
    accounts.linkWeCom(session, profile, 'pending-verify');
    for (const [id, flow] of flows) if (flow.sessionKey === session.key) flows.delete(id);
    return reply({ ok: true, bindingStatus: 'pending-verify' });
  }

  function begin(session) {
    sweep();
    const cfg = getConfig();
    if (session.method !== 'feishu') return reply({ error: '请先使用公司飞书扫码登录' }, 401);
    if (!cfg.enabled) return reply({ error: '企业微信应用还未配置网页登录回调域' }, 503);
    if (session.account.wecom?.corpId === cfg.corpId && status(session).bindingStatus !== 'mismatch') return reply(status(session));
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
        cfg.agentId !== flow.agentId || cfg.redirectUrl !== flow.redirectUrl ||
        callback.origin + callback.pathname !== flow.redirectUrl) return false;
    flow.used = true;
    try {
      const token = await accessToken({ ...cfg, secret: cfg.agentSecret || cfg.secret });
      const identity = await api('auth/getuserinfo', { access_token: token, code: codes[0] });
      if (identity.errcode !== 0 || !memberIdPattern.test(identity.userid || '')) {
        flow.error = '请在企业微信里切换到本公司成员身份，再重新扫码。';
        return false;
      }
      const profile = await verifyMember(identity.userid, cfg);
      if (flow.expiresAt <= now() || flows.get(states[0]) !== flow) return false;
      flow.profile = profile;
      return true;
    } catch (error) {
      flow.error = error instanceof RequestError ? error.message : '企业微信身份暂未验证成功，请重新扫码。';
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
    flows.delete(id);
    accounts.linkWeCom(session, flow.profile);
    return reply({ ok: true });
  }

  return { status, checkConnection, begin, complete, confirm, verifyMember, members, select };
}
