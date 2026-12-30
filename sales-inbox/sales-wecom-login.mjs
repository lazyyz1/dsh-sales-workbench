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
    for (const [id, flow] of flows) if (flow.expiresAt + (flow.officeOrigin ? stateLife : 0) <= now()) flows.delete(id);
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
  const subject = session => ({ id: session.person.id, feishu_tenant: session.identity?.tenantKey });
  const pilot = session => accounts.singleReception?.(subject(session));
  const protectedSession = session => accounts.protectedReception?.(subject(session));
  const canSelect = session => session.method === 'feishu' && ['todo', 'mismatch'].includes(status(session).bindingStatus);

  function status(session) {
    sweep();
    const cfg = getConfig();
    const linked = session.account.wecom;
    const flow = Array.from(flows.values()).find(item => item.sessionKey === session.key);
    const profile = flow?.profile;
    const isLinked = Boolean(linked?.userId && (!cfg.corpId || linked.corpId === cfg.corpId));
    const bindingStatus = isLinked ? linked.bindingStatus || 'verified' : 'todo';
    const locked = protectedSession(session);
    return {
      enabled: cfg.enabled, required: !locked, hasFeishu: session.method === 'feishu',
      feishuName: session.person.name,
      linked: isLinked, bindingStatus, selectionEnabled: !locked && selectionConfigured(cfg),
      wecomName: isLinked ? linked.name : undefined,
      message: bindingStatus === 'mismatch' ? wecomMismatchMessage : bindingStatus === 'pending-verify'
        ? '已绑定，待管理员核验。' : '',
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
      const linked = accounts.directory?.wecomAccounts(session.person.id) || [session.account.wecom].filter(Boolean);
      const members = linked.filter(row => row.corpId === cfg.corpId && row.bindingStatus === 'verified' &&
        follow.follow_user.includes(row.userId));
      if (!members.length) return reply({ connected: true, memberReady: false });
      const contacts = new Set();
      for (const member of members) {
        const list = await api('externalcontact/list', { access_token: token, userid: member.userId });
        if (list.errcode !== 0 || !Array.isArray(list.external_userid)) {
          return reply({ error: '企微已连通，暂时读不到当前销售名下的客户。' }, 502);
        }
        for (const id of list.external_userid) contacts.add(id);
      }
      return reply({ connected: true, memberReady: true, contactCount: contacts.size });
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
    if (protectedSession(session)) throw new RequestError(403, '请从工作台使用本人企业微信核验接待号');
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
    if (protectedSession(session)) throw new RequestError(403, '请从工作台使用本人企业微信核验接待号');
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

  function begin(session, officeOrigin, takeover, claim, reassign) {
    sweep();
    const cfg = getConfig();
    if (session.method !== 'feishu') return reply({ error: '请先使用公司飞书扫码登录' }, 401);
    const single = pilot(session);
    if (protectedSession(session) && (!single || !officeOrigin)) return reply({ error: '当前入口不能调整接待号' }, 403);
    if (single) accounts.currentSalesSession(session);
    if (!cfg.enabled) return reply({ error: '企业微信应用还未配置网页登录回调域' }, 503);
    if (!officeOrigin && session.account.wecom?.corpId === cfg.corpId && status(session).bindingStatus !== 'mismatch') return reply(status(session));
    for (const [id, flow] of flows) if (flow.sessionKey === session.key) flows.delete(id);
    if (flows.size >= 128) return reply({ error: '企微扫码请求较多，请稍后试' }, 429);
    const state = randomBytes(24).toString('hex');
    const expiresAt = now() + stateLife;
    const browserKey = officeOrigin && randomBytes(24).toString('base64url');
    flows.set(state, { sessionKey: session.key, corpId: cfg.corpId, agentId: cfg.agentId,
      ...(single && { receptionRevision: accounts.directory.receptionRevision(session.person.id) }),
      ...(officeOrigin && { officeOrigin, session, browserKey, takeover, claim, reassign }),
      redirectUrl: cfg.redirectUrl, expiresAt });
    const url = new URL('https://open.work.weixin.qq.com/wwopen/sso/qrConnect');
    url.search = new URLSearchParams({
      appid: cfg.corpId, agentid: String(cfg.agentId), redirect_uri: cfg.redirectUrl,
      state, lang: 'zh',
    }).toString();
    const response = reply(officeOrigin ? { url: url.href } : { url: url.href, expiresAt });
    if (officeOrigin) response.headers.set('set-cookie', finishCookie(browserKey, stateLife / 1000, officeOrigin));
    return response;
  }

  // 企微回调域可能与办公域不同。回到发起扫码的浏览器后再核验一次，避免扫错链接即绑定。
  const finishCookie = (value, seconds, origin) => 'office_wecom_browser=' + value +
    '; Path=/office-api/wecom/finish; HttpOnly; SameSite=Lax; Max-Age=' + seconds + (origin.startsWith('https:') ? '; Secure' : '');
  const officeResult = (origin, reason, claimId, seat) => {
    const target = new URL('/office-login', origin);
    target.search = new URLSearchParams({ step: 'wecom', result: reason ? 'error' : 'ok', ...(reason && { reason }), ...(claimId && { claim:claimId }),
      ...(seat && {reassign:seat.id,result:seat.status==='completed'?'ok':'error'}) });
    return new Response(null, { status: 303, headers: { location: target.href, 'cache-control': 'no-store',
      'referrer-policy': 'no-referrer' } });
  };

  async function officeCallback(callback) {
    sweep();
    const state = callback.searchParams.get('state');
    const flow = flows.get(state);
    if (!flow?.officeOrigin) return null;
    if (flow.completed && flow.expiresAt > now()) return officeResult(flow.officeOrigin,null,flow.claim?.id,flow.seat);
    if (flow.used || flow.expiresAt <= now() || !await complete(callback)) {
      return officeResult(flow.officeOrigin, flow.error || '企微扫码已失效，请重新扫码');
    }
    flow.ticket = randomBytes(24).toString('base64url');
    const finish = new URL('/office-api/wecom/finish', flow.officeOrigin);
    finish.searchParams.set('ticket', flow.ticket);
    return new Response(null, { status: 303, headers: { location: finish.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  }

  async function officeFinish(request, sessionAllowed, resolveSession, verifyAccount, claims, seats) {
    sweep();
    const url = new URL(request.url);
    const ticket = url.searchParams.get('ticket');
    const proof = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith('office_wecom_browser='))?.split('=')[1];
    const entry = ticket && [...flows].find(([, row]) => row.ticket === ticket);
    const flow = entry?.[1];
    if (!flow || flow.officeOrigin !== url.origin || flow.browserKey !== proof || flow.expiresAt <= now()) {
      return officeResult(url.origin, '请在发起扫码的浏览器重新绑定');
    }
    if (flow.completed) return officeResult(url.origin,null,flow.claim?.id,flow.seat);
    flows.delete(entry[0]);
    let error, claimId, seat;
    try {
      const cookies = request.headers.get('cookie') || '';
      if (/(?:^|;\s*)sales_workbench=/.test(cookies) && (await resolveSession(cookies))?.key !== flow.sessionKey) {
        throw new RequestError(403, '登录员工已变更，请重新发起绑定');
      }
      // On a cross-site return the Strict login cookie can be absent. The one-use
      // browser proof and the original live Feishu session must both still match.
      if (flow.receptionRevision !== undefined || protectedSession(flow.session)) {
        const config = getConfig();
        const personId = accounts.currentSalesSession(flow.session);
        if (!pilot(flow.session) || flow.receptionRevision !== accounts.directory.receptionRevision(personId) ||
            now() >= flow.expiresAt || !config.enabled || flow.corpId !== config.corpId ||
            flow.agentId !== config.agentId || flow.redirectUrl !== config.redirectUrl)
          throw new RequestError(409, '接待号、登录或公司配置已变化，请重新核验');
      }
      if (!sessionAllowed(flow.session.person.id)) throw new RequestError(403, '你没有销售岗位权限，请联系管理员');
      if (flow.claim || flow.reassign) {
        const cfg = getConfig();
        if (flow.expiresAt <= now() || !cfg.enabled || cfg.corpId !== flow.corpId ||
            cfg.agentId !== flow.agentId || cfg.redirectUrl !== flow.redirectUrl)
          throw new RequestError(409,'登录或公司配置已变化，请重新核验');
        const pending = flow.reassign ? seats.complete(flow.session,flow.reassign,flow.profile)
          : claims.bind(flow.session,flow.claim,flow.profile);
        if (flow.reassign) seat = {id:pending.id,status:pending.status};
        else claimId = pending.id;
        // Keep only a short-lived redirect for duplicate callbacks. No second bind or execution.
        flows.set(entry[0],{completed:true,claim:flow.claim,seat,officeOrigin:url.origin,expiresAt:flow.expiresAt,
          ticket, browserKey:proof,used:true});
        if (flow.claim) await claims.execute(pending);
      } else if (flow.takeover) verifyAccount(accounts.currentSalesSession(flow.session),flow.takeover,flow.profile);
      else accounts.linkWeCom(flow.session, flow.profile);
    } catch (cause) {
      if (cause instanceof RequestError && cause.seat) seat = cause.seat;
      else error = cause instanceof RequestError ? cause.message : '绑定未完成，请联系管理员核对账号';
    }
    const response = officeResult(url.origin, claimId ? null : error, claimId, seat);
    response.headers.set('set-cookie', finishCookie('', 0, url.origin));
    return response;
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
    if (protectedSession(session)) return reply({ error: '当前入口不能调整接待号' }, 403);
    const [id, flow] = Array.from(flows.entries()).find(([, item]) => !item.officeOrigin && item.sessionKey === session.key) || [];
    const cfg = getConfig();
    if (!flow?.profile || !cfg.enabled || flow.corpId !== cfg.corpId ||
        flow.agentId !== cfg.agentId || flow.redirectUrl !== cfg.redirectUrl) {
      return reply({ error: '请先完成本次企业微信扫码', code: 'WECOM_BINDING_REQUIRED' }, 409);
    }
    flows.delete(id);
    accounts.linkWeCom(session, flow.profile);
    return reply({ ok: true });
  }

  return { status, checkConnection, begin, complete, confirm, verifyMember, members, select, officeCallback, officeFinish,
    clearOfficeCookie: origin => finishCookie('', 0, origin) };
}
