import { createHash, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { workbenchFor } from './store/index.mjs';
import { createPeople, wecomBindingStatus, wecomMismatchMessage } from './people.mjs';
import { isR4Endpoint } from './core/r4-routes.mjs';
import { RequestError } from './core/request-error.mjs';
import { reply } from './core/http.mjs';
import { actorContext, can, hasAllScope, withBrowserWrite } from './core/authorization.mjs';

const cookieName = 'sales_workbench';
const sessionSeconds = 8 * 60 * 60;
const hash = value => createHash('sha256').update(value).digest('hex');
const noCache = { 'cache-control': 'no-store' };
const publicPerson = ({ id, name }) => ({ id, name });

export function createSalesAccounts({ file, storage = workbenchFor(dirname(file)), now = Date.now }) {
  const directory = storage.readOnly ? null : createPeople(storage, now);
  const records = storage.doc('sales-accounts');
  const memberNames = storage.doc('collector-member-names');
  const memberName = row => memberNames.get(JSON.stringify([row.id, row.wecom_corp_id, row.wecom_user_id]));
  const members = () => directory?.list() ?? [];
  const list = () => {
    const counts = Map.groupBy(storage.listCustomers(), row => row.owner_id);
    return members().map(row => ({ ...publicPerson(row), role: row.role, status: row.status,
      feishuBound: Boolean(row.feishu_open_id), wecomBound: Boolean(row.wecom_user_id),
      wecomUserId: row.wecom_user_id, wecomName: memberName(row), wecomBindingStatus: wecomBindingStatus(row),
      ...(wecomBindingStatus(row) === 'mismatch' && { wecomMessage: wecomMismatchMessage }),
      customerCount: counts.get(row.id)?.length ?? 0 }));
  };
  const transaction = storage.transaction;

  function setTeamOwner(id, appId, tenantKey) {
    if (!directory || !appId || !tenantKey || !id) return false;
    return transaction(() => {
      if (members().some(person => person.role === 'admin')) return false;
      const person = directory.get(id);
      if (!person?.wecom_user_id || person.status !== 'active' ||
          !storage.read(db => db.prepare('SELECT 1 FROM people_feishu WHERE person_id = ? AND app_id = ? AND tenant = ?')
            .get(id, appId, tenantKey))) return false;
      directory.manage(id, id, 'role', 'admin');
      if (wecomBindingStatus(person) !== 'verified') directory.setBindingStatus(id, id, 'verified', { manual: true, teamOwner: true });
      return true;
    });
  }

  function cookie(token, maxAge, secure) {
    return cookieName + '=' + token + '; Path=/sales; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  }

  function teamSession(rawCookie, appId, tenantKey) {
    const token = (rawCookie || '').split(';').map(value => value.trim())
      .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!directory || !appId || !tenantKey || !/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const key = hash(token);
    for (const [id, account] of records.entries()) {
      const session = account.sessions?.find(item => item.key === key && item.until > now());
      const identity = session?.identity;
      if (session?.method !== 'feishu' || identity?.appId !== appId || identity?.tenantKey !== tenantKey) continue;
      const person = directory.resolvePerson({ feishuOpenId: identity.openId, feishuAppId: appId, feishuTenant: tenantKey });
      if (person?.id !== id || person.status !== 'active') return null;
      return { person: publicPerson(person), key, method: session.method, identity, role: person.role,
        ...(session.salesView === true && { salesView: true }),
        account: { ...account, wecom: person.wecom_user_id ? {
          corpId: person.wecom_corp_id, userId: person.wecom_user_id, name: memberName(person) || person.name,
          bindingStatus: wecomBindingStatus(person),
        } : null } };
    }
    return null;
  }

  // ── 仅测试实例：按人员已有的飞书身份直接登录（会话带 sandbox 标记，正式实例不开放这个入口） ──
  function sandboxPeople() {
    if (!directory) return [];
    return storage.read(db => db.prepare(`SELECT p.id, p.name, p.role FROM people p WHERE p.status = 'active'
      AND EXISTS (SELECT 1 FROM people_feishu f WHERE f.person_id = p.id) ORDER BY p.rowid`).all())
      .map(row => ({ id: row.id, name: row.name, role: row.role }));
  }

  function sandboxLogin(id, secure) {
    if (!directory || typeof id !== 'string') return null;
    const person = directory.get(id);
    const feishu = storage.read(db => db.prepare('SELECT app_id, tenant, open_id FROM people_feishu WHERE person_id = ? LIMIT 1').get(id));
    if (person?.status !== 'active' || !feishu) return null;
    const token = randomBytes(24).toString('base64url');
    const at = now();
    records.update(person.id, row => ({
      sessions: [...(row?.sessions || []).filter(session => session.until > at).slice(-7),
        { key: hash(token), until: at + sessionSeconds * 1000, method: 'feishu', sandbox: true,
          identity: { appId: feishu.app_id, tenantKey: feishu.tenant, openId: feishu.open_id } }],
    }));
    return Response.json({ person: publicPerson(person) }, { headers: { ...noCache, 'set-cookie': cookie(token, sessionSeconds, secure) } });
  }

  function sandboxScope(rawCookie) {
    const token = (rawCookie || '').split(';').map(value => value.trim())
      .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const key = hash(token);
    for (const [, account] of records.entries()) {
      const session = account.sessions?.find(item => item.key === key && item.until > now() && item.sandbox === true);
      if (session) return { appId: session.identity.appId, tenantKey: session.identity.tenantKey };
    }
    return null;
  }

  function loginCompanyFeishu(identity, company, secure, issuedAtEpoch) {
    if (!directory || !company?.tenantKey || identity.tenantKey !== company.tenantKey ||
        !identity.openId || !identity.appId) return null;
    return transaction(() => {
      const person = directory.login({ ...identity, name: String(identity.name || '').trim().slice(0, 100) || '飞书用户' },
        company.legacyIdentity);
      if (!person || (issuedAtEpoch != null && credentialEpoch(person.id) > issuedAtEpoch)) return null;
      const token = randomBytes(24).toString('base64url');
      const at = now();
      records.update(person.id, row => ({
        sessions: [...(row?.sessions || []).filter(session => session.until > at).slice(-7),
          { key: hash(token), until: at + sessionSeconds * 1000, method: 'feishu',
            identity: { appId: identity.appId, tenantKey: identity.tenantKey, openId: identity.openId } }],
      }));
      return Response.json({ person: publicPerson(person) }, {
        headers: { ...noCache, 'set-cookie': cookie(token, sessionSeconds, secure) },
      });
    });
  }

  function currentSession(session) {
    const id = session.person.id;
    const person = directory.get(id);
    if (person?.status !== 'active' || person.role !== session.role || !records.get(id)?.sessions?.some(item =>
      item.key === session.key && item.method === 'feishu' && item.until > now() &&
      Boolean(item.salesView) === Boolean(session.salesView))) {
      throw new RequestError(401, '请重新登录工作台');
    }
    return id;
  }

  function linkWeCom(session, identity, bindingStatus = 'verified') {
    return transaction(() => {
      const id = currentSession(session);
      const current = directory.get(id);
      const binding = wecomBindingStatus(current);
      if (bindingStatus === 'pending-verify' && !['todo', 'mismatch'].includes(binding)) {
        throw new RequestError(409, '此账号已有企微绑定，请联系管理员');
      }
      const changed = current.wecom_user_id && (current.wecom_user_id !== identity.userId || current.wecom_corp_id !== identity.corpId);
      const base = binding === 'mismatch' && changed ? directory.releaseUnverifiedBinding(current, memberName(current)) : id;
      const target = directory.bind(base, identity, { bindingStatus });
      if (identity.name) memberNames.set(JSON.stringify([target, identity.corpId, identity.userId]), identity.name);
      if (target !== id && binding !== 'mismatch') {
        records.set(target, records.get(id));
        records.delete(id);
      }
      return true;
    });
  }

  function requireAdmin(session) {
    if (session.role !== 'admin') throw new RequestError(403, '请使用管理员账号操作');
    const actor = currentSession(session);
    const admin = directory.get(actor);
    if (wecomBindingStatus(admin) !== 'verified') {
      throw new RequestError(403, '请使用管理员账号操作');
    }
    return actor;
  }

  function setSalesView(session, enabled) {
    return transaction(() => {
      const id = requireAdmin(session);
      records.update(id, row => ({ ...row, sessions: row.sessions.map(item =>
        item.key === session.key ? { ...item, salesView: enabled } : item) }));
    });
  }

  function manage(session, id, action, value) {
    return transaction(() => {
      const actor = requireAdmin(session);
      if (action === 'rebind') directory.bind(id, value, { actorId: actor, admin: true });
      else if (action === 'confirm-wecom') {
        if (directory.get(id)?.status !== 'active') throw new RequestError(409, '人员尚未开通或已停用');
        directory.setBindingStatus(id, actor, 'verified', { manual: true });
      }
      else directory.manage(id, actor, action, value);
      if (action === 'rebind' && value.name) memberNames.set(JSON.stringify([id, value.corpId, value.userId]), value.name);
    });
  }

  function logout(session, secure) {
    if (session) records.update(session.person.id, row => row && ({ ...row, sessions: row.sessions.filter(item => item.key !== session.key) }));
    return Response.json({ ok: true }, { headers: { ...noCache, 'set-cookie': cookie('', 0, secure) } });
  }

  function collectionMembers(tenant, corpId) {
    return members().filter(person => person.status === 'active' && person.feishu_tenant === tenant && wecomBindingStatus(person) === 'verified' &&
      person.wecom_corp_id === corpId && person.wecom_user_id).map(person => ({
      employeeId: person.id, ownerId: person.id, name: person.name, memberId: person.wecom_user_id,
      role: person.role === 'admin' ? 'owner' : person.role,
    }));
  }

  function credentialEpoch(id) {
    if (!directory) return null;
    return storage.read(db => db.prepare(`SELECT coalesce((SELECT max(id) FROM people_events
      WHERE person_id = p.id AND json_extract(detail, '$.credentialsRevoked') = 1), 0) AS epoch
      FROM people p WHERE p.id = ? AND p.status = 'active'`).get(id)?.epoch ?? null);
  }
  const loginWatermark = () => directory && storage.read(db =>
    db.prepare('SELECT coalesce(max(id), 0) AS epoch FROM people_events').get().epoch);

  return { list, members, setTeamOwner, teamSession, loginCompanyFeishu, sandboxPeople, sandboxLogin, sandboxScope, linkWeCom, manage,
    salesPerson: session => session.person, mappedMembers: () => members().map(publicPerson),
    collectionMembers, logout, directory, requireAdmin, currentSession, credentialEpoch, loginWatermark, setSalesView };
}

export function createSalesTeam({ accounts, leadsFor, ownedLeadsFor = leadsFor, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity,
  wecomLogin, masterConfigured = false, secure = false, notificationStatus, collectionStatus, transcriptionAvailable,
  readOnlyResponse, transferCustomer, firstResponse, firstResponseToday, notifySettings, collectorRoutes, r4, sandboxLogin = false,
  enableSalesView = false, followup, knowledge }) {
  const json = (value, status = 200) => reply(status, value);
  return async request => {
    const url = new URL(request.url);
    const endpoint = url.pathname.split('/').at(-1);
    const host = request.headers.get('host') || url.host;
    const origin = request.headers.get('origin');
    if (host !== url.host || (origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return json({ error: '请在当前工作台内操作', ...(r4 && isR4Endpoint(endpoint) && { code: 'ORIGIN_DENIED' }) }, 403);
    }
    if (endpoint === 'collector-device' && collectorRoutes) return collectorRoutes.deviceRoute(request);
    if (['feishu-start', 'feishu-poll'].includes(endpoint) && request.method === 'POST') {
      if (!feishuLogin) return json({ error: '飞书扫码登录尚未配置' }, 503);
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '登录格式有误' }, 415);
      return feishuLogin.web(request, endpoint, secure);
    }
    if (endpoint === 'sandbox-login' && sandboxLogin) {
      if (request.method === 'GET') return json({ people: accounts.sandboxPeople() });
      if (request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        return accounts.sandboxLogin(body?.personId, secure) || json({ error: '这位人员还没有飞书身份，换一位试试' }, 404);
      }
    }
    const scope = sandboxLogin ? accounts.sandboxScope(request.headers.get('cookie')) : null;
    const appId = scope?.appId ?? await feishuLogin?.teamAppId?.();
    const signedIn = accounts.teamSession(request.headers.get('cookie'), appId, scope?.tenantKey ?? companyIdentity?.()?.tenantKey);
    if (endpoint === 'logout' && request.method === 'POST') return accounts.logout(signedIn, secure);
    if (!signedIn) return json({ error: '请用公司的飞书账号扫码登录',
      ...(r4 && isR4Endpoint(endpoint) && { code: 'LOGIN_REQUIRED' }) }, 401);
    const canSwitchView = enableSalesView && signedIn.role === 'admin';
    const salesView = canSwitchView && signedIn.salesView === true;
    const session = salesView ? { ...signedIn, role: 'sales' } : signedIn;
    const actor = actorContext(session.person.id, session.role, () => accounts.currentSession?.(signedIn));
    const setup = wecomLogin?.status(session);
    const assertCurrent = () => {
      actor.assertCurrent();
      if (accounts.directory && wecomBindingStatus(accounts.directory.get(actor.realActorId)) !== setup?.bindingStatus) {
        throw new RequestError(403, '企微绑定状态已更新，请重新打开工作台');
      }
    };
    const businessActor = Object.freeze({ ...actor, assertCurrent });
    const business = async operation => {
      assertCurrent();
      const result = await withBrowserWrite(businessActor, operation);
      assertCurrent();
      return result;
    };
    if (endpoint === 'view-mode') {
      if (!enableSalesView) return json({ error: '销售视角未开放' }, 404);
      if (request.method !== 'POST') return json({ error: '操作方式不支持' }, 405);
      if (origin !== url.protocol + '//' + host || !canSwitchView) return json({ error: '仅管理员可在当前工作台切换视角' }, 403);
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '提交格式有误' }, 415);
      const body = await request.json();
      if (!body || Object.keys(body).length !== 1 || !['admin', 'sales'].includes(body.mode)) {
        return json({ error: '请选择管理员视角或自己的销售视角' }, 400);
      }
      accounts.setSalesView(signedIn, body.mode === 'sales');
      return json({ viewMode: body.mode });
    }
    if (r4 && isR4Endpoint(endpoint)) {
      return r4.handle(endpoint, request, { ...session, actor: businessActor, wecomSetup: setup });
    }
    if (endpoint === 'wecom-status' && request.method === 'GET' && setup) return json(setup);
    if (endpoint === 'wecom-members' && request.method === 'GET' && wecomLogin) return wecomLogin.members(session);
    if (endpoint === 'wecom-connection' && request.method === 'GET' && wecomLogin && (!accounts.directory || setup?.bindingStatus === 'verified')) {
      return wecomLogin.checkConnection(session);
    }
    if (request.method === 'POST' && wecomLogin) {
      if (endpoint === 'wecom-start') return wecomLogin.begin(session);
      if (endpoint === 'wecom-confirm') return wecomLogin.confirm(session);
      if (endpoint === 'wecom-select') return wecomLogin.select(session, (await request.json())?.userId);
    }
    if (accounts.directory && !setup?.linked) return json({
      ...(endpoint === 'customers' && r4?.sessionInfo(session.role === 'owner' ? 'admin' : session.role)),
      error: '请先绑定企业微信', code: 'WECOM_BINDING_REQUIRED',
    }, 409);
    const manager = hasAllScope(actor);
    if (endpoint === 'collector' && collectorRoutes) {
      return business(() => collectorRoutes.browserRoute(request, accounts.directory.get(session.person.id), session.key, assertCurrent));
    }
    if (setup?.linked && setup.bindingStatus !== 'verified') {
      const state = { wecomBindingStatus: setup.bindingStatus, wecomMessage: setup.message };
      if (endpoint === 'customers' && request.method === 'GET') return json({
        ...r4?.sessionInfo(session.role), person: { ...session.person, role: session.role, feishuBound: true,
          capabilities: { viewTeam: false, uploadDaily: false } }, leads: [], pendingClaims: 0,
        customerMaster: { configured: false }, ...state,
      });
      return json({ error: setup.message, code: 'WECOM_VERIFICATION_REQUIRED', ...state }, 403);
    }
    if (endpoint === 'notify-settings' && notifySettings) {
      accounts.requireAdmin(session);
      if (request.method === 'GET') {
        return json(url.searchParams.get('view') === 'groups' ? { groups: await notifySettings.groups() } : notifySettings.view());
      }
      const body = await request.json();
      accounts.requireAdmin(session);
      return json(notifySettings.save(body));
    }
    if (endpoint === 'followup-settings' && followup) {
      accounts.requireAdmin(session);
      return readOnlyResponse?.(request) || business(() => followup.configuration(request));
    }
    if (endpoint === 'people') {
      if (!can(actor, 'people:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      if (request.method === 'GET') return json({ people: accounts.list() });
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      const body = await request.json();
      if (body.action === 'transfer') transferCustomer(session, body);
      else {
        const value = body.action === 'rebind' ? await wecomLogin.verifyMember(body.userId) : body.role;
        accounts.manage(session, body.id, body.action, value);
      }
      return json({ people: accounts.list() });
    }
    const person = accounts.salesPerson(session, setup?.linked);
    if (session.role === 'sales' && person.id === 'manager') return json({ error: '销售账号身份无效' }, 403);
    const collectionActor = { ...businessActor, tenant: session.identity?.tenantKey, employee: actor.realActorId,
      owner: actor.realActorId, name: person.name };
    if (endpoint === 'knowledge' && knowledge) {
      if (request.method !== 'GET') return json({ error: '操作方式不支持' }, 405);
      if (!can(actor, 'knowledge:read')) return json({ error: '当前账号没有知识库权限' }, 403);
      return business(knowledge);
    }
    if (endpoint === 'first-response' && request.method === 'POST' && firstResponse) {
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      const { customerId, conversationId, repliedAt, evidence } = await request.json();
      if (typeof customerId !== 'string' || (conversationId != null && typeof conversationId !== 'string')) {
        throw new RequestError(400, '请选择客户或会话');
      }
      return business(() => json({ firstResponse: conversationId ? firstResponse.confirmLegacyMatch(customerId, person.id, conversationId)
        : firstResponse.confirm(customerId, person.id, { repliedAt, evidence, realActorId: actor.realActorId }) }));
    }
    if (endpoint === 'customers' && request.method === 'GET') {
      const capabilities = { viewTeam: manager, uploadDaily: session.role === 'sales' };
      const responseReport = firstResponseToday?.(actor);
      return json({ ...r4?.sessionInfo(session.role === 'owner' ? 'admin' : session.role),
        ...(setup?.linked && { wecomBindingStatus: setup.bindingStatus }),
        ...(canSwitchView && { viewMode: salesView ? 'sales' : 'admin' }),
        person: { ...person, role: manager ? 'owner' : session.role, feishuBound: true, capabilities },
        ...(session.role === 'admin' ? { peopleAdmin: true } : {}),
        leads: leadsFor(actor), firstResponseToday: responseReport?.rows, firstResponseTodayTotals: responseReport?.total,
        pendingClaims: localWeCom?.pendingClaimCount?.(session.identity?.tenantKey, actor) ?? 0,
        transcriptionAvailable, customerMaster: { configured: typeof masterConfigured === 'function' ? masterConfigured() : masterConfigured } });
    }
    if (endpoint === 'daily') return business(() => daily(request, businessActor));
    if (endpoint === 'chat') return business(() => chatWorkspace(request, businessActor));
    if (endpoint === 'followup' && followup) {
      return readOnlyResponse?.(request) || business(() => followup.handle(request, businessActor));
    }
    if (endpoint === 'local-wecom' && request.method === 'POST' && localWeCom) {
      return localWeCom.receive(request, collectionActor, ownedLeadsFor);
    }
    if (endpoint === 'local-wecom-onboarding' && localWeCom) {
      return localWeCom.onboard(request, collectionActor, ownedLeadsFor);
    }
    if (endpoint === 'customer-claims' && localWeCom) {
      return localWeCom.claims(request, collectionActor, ownedLeadsFor);
    }
    if (endpoint === 'notification-status' && request.method === 'GET' && notificationStatus) {
      return can(actor, 'notifications:read') ? business(async () => json(await notificationStatus()))
        : json({ error: '请使用老板账号查看通知台账' }, 403);
    }
    if (endpoint === 'collection-status' && collectionStatus) {
      return collectionStatus.receive(request, collectionActor);
    }
    return json({ error: '找不到此操作' }, 404);
  };
}
