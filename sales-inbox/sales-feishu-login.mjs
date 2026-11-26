import { staffQrData } from './core/staff-qr.mjs';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const accountsUrl = 'https://accounts.feishu.cn';
const api = 'https://open.feishu.cn/open-apis';
const scope = 'auth:user.id:read';
const teamAppRecord = 'dsh-sales-inbox/team-feishu-login';
const cookieName = 'sales_feishu_flow';
const headers = { 'cache-control': 'no-store' };
const json = (body, status = 200) => Response.json(body, { headers, status });
const seconds = (value, fallback, min, max) => Math.max(min, Math.min(max, Number(value) || fallback));

function flowCookie(token, age, secure) {
  return cookieName + '=' + token + '; Path=/sales; HttpOnly; SameSite=Strict; Max-Age=' + age + (secure ? '; Secure' : '');
}

function verifiedUrl(value) {
  const link = new URL(value);
  if (![accountsUrl, 'https://open.feishu.cn'].includes(link.origin) || link.username || link.password) throw new Error();
  return link.href;
}

export function createHarnessSalesFeishuLogin({ ctx, accounts, profileHome, companyIdentity, getApp, settings, fetchImpl, now }) {
  const require = createRequire(import.meta.url);
  const pluginPackage = () => require.resolve('dsh-feishu/package.json');
  const credentials = () => ctx.get('credentials');
  async function getTeamApp() {
    const configured = getApp?.();
    if (configured) return configured;
    const record = await credentials()?.readRecord?.(teamAppRecord);
    return record?.payload?.appId && record.payload.secret
      ? { id: record.payload.appId, secret: record.payload.secret } : null;
  }
  async function getPersonalApp() {
    if (!profileHome) return null;
    const pluginPath = dirname(pluginPackage());
    const { readEntryFile } = await import(pathToFileURL(join(pluginPath, 'lib', 'entry-config.js')).href);
    const entry = readEntryFile(join(profileHome, 'profiles', 'web', 'cordis.patch.yml'));
    const { appId, appSecretRef, brand } = entry.values || {};
    if (entry.ok !== true || !/^cli_[A-Za-z0-9]+$/.test(appId || '') ||
        typeof appSecretRef !== 'string' || (brand && brand !== 'feishu')) return null;
    const resolved = await credentials()?.resolve(appSecretRef);
    return typeof resolved?.value === 'string' && resolved.value ? { id: appId, secret: resolved.value } : null;
  }
  const login = createSalesFeishuLogin({
    accounts, companyIdentity, getApp: getTeamApp, fetchImpl, now,
    renderQr: staffQrData,
  });
  return {
    ...login,
    async teamAppId() { return (await getTeamApp())?.id || null; },
    async configureTeamApp(rawId, rawSecret) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      const secret = typeof rawSecret === 'string' ? rawSecret.trim() : '';
      if (!/^cli_[A-Za-z0-9]{8,64}$/.test(id) || !/^[!-~]{12,350}$/.test(secret)) {
        throw new Error('请填写企业自建应用的 App ID 和 App Secret。');
      }
      const personal = await getPersonalApp().catch(() => null);
      if (id === personal?.id) throw new Error('请填写面向同事的企业自建应用。当前应用是原个人 CLI 应用。');
      const store = credentials();
      if (!settings && !store?.modifyRecord) throw new Error('凭据存储尚未就绪，请在主机上重试。');
      try {
        await login.checkApp({ id, secret });
      } catch {
        throw new Error('团队应用凭据未通过验证。请核对应用已发布、已开启用户身份权限，以及 App ID 和 App Secret 对应。');
      }
      try {
        if (settings) settings.setMany({ loginFeishu: { id, secret } });
        else await store.modifyRecord(teamAppRecord, () => ({ kind: 'grant', payload: { appId: id, secret } }));
      } catch {
        throw new Error('团队应用凭据未能保存，请检查 Harness 凭据存储后重试。');
      }
      login.reset();
    },
  };
}

export function createSalesFeishuLogin({ accounts, getApp, companyIdentity, renderQr, fetchImpl = fetch, now = Date.now }) {
  const flows = new Map();

  async function request(url, fields, authorization) {
    const response = await fetchImpl(url, {
      method: fields ? 'POST' : 'GET',
      headers: { ...(fields ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(authorization ? { authorization } : {}) },
      body: fields ? new URLSearchParams(fields) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(14000),
    });
    if (response.status >= 500) throw new Error();
    return response.json();
  }

  function expirySweep() {
    for (const [token, flow] of flows) if (flow.expiresAt <= now()) flows.delete(token);
  }

  function stateResponse(flow, token, secure) {
    const extras = token ? { 'set-cookie': flowCookie(token, flow.cookieAge, secure) } : {};
    return Response.json({ phase: 'scan', qr: flow.qr, url: flow.url, interval: flow.interval,
      expiresAt: flow.expiresAt }, { headers: { ...headers, ...extras } });
  }

  function finish(token, response, secure) {
    flows.delete(token);
    response.headers.append('set-cookie', flowCookie('', 0, secure));
    return response;
  }

  async function requestDeviceCode(app) {
    const data = await request(accountsUrl + '/oauth/v1/device_authorization', {
      client_id: app.id, scope,
    }, 'Basic ' + Buffer.from(app.id + ':' + app.secret).toString('base64'));
    if (typeof data.device_code !== 'string' || !data.device_code) throw new Error('飞书未发放登录二维码');
    return { data, url: verifiedUrl(data.verification_uri_complete) };
  }

  async function start(token, active, secure) {
    if (active) return stateResponse(active, null, secure);
    if (flows.size >= 64) return json({ error: '扫码请求较多，请稍后重试' }, 429);
    const issuedAtEpoch = accounts.loginWatermark?.();
    const app = await getApp();
    if (!app) return json({ error: '工作台尚未配置飞书登录应用' }, 503);
    if (!companyIdentity()?.tenantKey) return json({ error: '工作台尚未配置公司飞书身份' }, 503);
    const { data, url } = await requestDeviceCode(app);
    const lifetime = seconds(data.expires_in ?? data.expire_in, 300, 30, 900);
    const interval = seconds(data.interval, 5, 5, 60);
    const flow = {
      appId: app.id, qr: await renderQr(url), url, interval,
      code: data.device_code, expiresAt: now() + lifetime * 1000, nextPoll: now() + interval * 1000,
      cookieAge: lifetime, issuedAtEpoch,
    };
    const key = randomBytes(24).toString('base64url');
    flows.set(key, flow);
    return stateResponse(flow, key, secure);
  }

  async function poll(token, flow, secure) {
    if (!flow) return json({ error: '扫码已超时，请重新获取二维码' }, 410);
    if (flow.busy || flow.nextPoll > now()) return json({ phase: 'scan', interval: flow.interval });
    flow.busy = true;
    flow.nextPoll = now() + flow.interval * 1000;
    try {
      const app = await getApp();
      if (!app || app.id !== flow.appId) return finish(token, json({ error: '飞书登录应用已变化，请重新扫码' }, 410), secure);
      const company = companyIdentity();
      if (!company?.tenantKey) return finish(token, json({ error: '工作台尚未配置公司飞书身份' }, 503), secure);
      const result = flow.token ? { access_token: flow.token } : await request(api + '/authen/v2/oauth/token', {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: flow.code,
        client_id: app.id, client_secret: app.secret,
      });
      if (result.error === 'slow_down') {
        flow.interval = seconds(flow.interval + 5, 5, 5, 60);
        flow.nextPoll = now() + flow.interval * 1000;
      }
      if (['authorization_pending', 'slow_down'].includes(result.error)) return json({ phase: 'scan', interval: flow.interval });
      if (['expired_token', 'invalid_grant'].includes(result.error)) {
        return finish(token, json({ error: '飞书二维码已过期，请重新获取' }, 410), secure);
      }
      if (result.error === 'access_denied') {
        return finish(token, json({ error: '飞书未批准授权，请切换到公司的飞书身份后重试' }, 403), secure);
      }
      if (!result.access_token || (result.code ?? 0) !== 0 || String(result.token_type || 'bearer').toLowerCase() !== 'bearer') {
        return finish(token, json({ error: '飞书未确认本次登录，请核对应用可用范围后重试' }, 502), secure);
      }
      flow.token = result.access_token;
      const profile = await request(api + '/authen/v1/user_info', undefined, 'Bearer ' + result.access_token);
      if (profile.code !== 0 || !/^ou_[A-Za-z0-9_-]+$/.test(profile.data?.open_id || '')) {
        return finish(token, json({ error: '飞书没有返回可验证的用户身份' }, 502), secure);
      }
      const identity = {
        appId: app.id, openId: profile.data.open_id, tenantKey: profile.data.tenant_key,
        unionId: profile.data.union_id, userId: profile.data.user_id, name: profile.data.name,
      };
      const loggedIn = accounts.loginCompanyFeishu(identity, company, secure, flow.issuedAtEpoch);
      return finish(token, loggedIn || json({ error: '请在飞书切换到本公司的组织身份，再重新扫码' }, 403), secure);
    } catch {
      return json({ phase: 'scan', interval: flow.interval });
    } finally {
      flow.busy = false;
    }
  }

  return {
    async checkApp(app) { await requestDeviceCode(app); },
    reset() { flows.clear(); },
    async web(req, endpoint, secure) {
      expirySweep();
      const entry = (req.headers.get('cookie') || '').split(';').map(v => v.trim())
        .find(v => v.startsWith(cookieName + '='));
      const key = entry?.slice(cookieName.length + 1);
      const active = flows.get(key);
      try {
        return endpoint === 'feishu-start' ? await start(key, active, secure) : await poll(key, active, secure);
      } catch {
        return json({ error: '暂时无法连接飞书扫码服务，请稍后重试' }, 502);
      }
    },
  };
}
