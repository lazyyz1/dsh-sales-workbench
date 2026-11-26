import { createHash, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { workbenchFor } from './store/index.mjs';
import { auditPerson, createPeople, wecomBindingStatus, wecomMismatchMessage } from './people.mjs';
import { isR4Endpoint } from './core/r4-routes.mjs';
import { RequestError } from './core/request-error.mjs';
import { reply } from './core/http.mjs';
import { actorContext, can, canWriteOwner, withBrowserWrite } from './core/authorization.mjs';
import { bossBoardPath, bossSalesPath } from './platform/boss-board.mjs';

const cookieName = 'sales_workbench';
const sessionSeconds = 8 * 60 * 60;
const maxSessionSeconds = 7 * 24 * 60 * 60;
const activeSession = (session, at, limits) => session.until > at && (limits?.[session.key] ?? session.until) > at;
const hash = value => createHash('sha256').update(value).digest('hex');
const noCache = { 'cache-control': 'no-store' };
const publicPerson = ({ id, name }) => ({ id, name });

export function createSalesAccounts({ file, storage = workbenchFor(dirname(file)), now = Date.now }) {
  const directory = storage.readOnly ? null : createPeople(storage, now);
  const records = storage.doc('sales-accounts');
  const sessionLimits = storage.doc('sales-session-limits');
  const memberNames = storage.doc('collector-member-names');
  const memberName = row => memberNames.get(JSON.stringify([row.id, row.wecom_corp_id, row.wecom_user_id]));
  const members = () => directory?.list() ?? [];
  const rolesFor = person => person ? directory.access(person.id).roles ?? [person.role] : [];
  const list = ({ includeCustomers = true } = {}) => {
    const counts = includeCustomers ? Map.groupBy(storage.listCustomers(), row => row.owner_id) : null;
    return members().map(row => ({ ...publicPerson(row), role: row.role, ...directory.access(row.id), status: row.status,
      feishuBound: Boolean(row.feishu_open_id), wecomBound: Boolean(row.wecom_user_id),
      wecomUserId: row.wecom_user_id, wecomName: memberName(row), wecomBindingStatus: wecomBindingStatus(row),
      ...(wecomBindingStatus(row) === 'mismatch' && { wecomMessage: wecomMismatchMessage }),
      ...(counts && { customerCount: counts.get(row.id)?.length ?? 0 }) }));
  };
  const transaction = storage.transaction;

  function setTeamOwner(id, appId, tenantKey) {
    if (!directory || !appId || !tenantKey || !id) return false;
    return transaction(() => {
      if (members().some(person => rolesFor(person).some(role => ['admin', 'boss'].includes(role)))) return false;
      const person = directory.get(id);
      if (!person?.wecom_user_id || person.status !== 'active' ||
          !storage.read(db => db.prepare('SELECT 1 FROM people_feishu WHERE person_id = ? AND app_id = ? AND tenant = ?')
            .get(id, appId, tenantKey))) return false;
      storage.read(db => {
        const time = new Date(now()).toISOString();
        db.prepare("UPDATE people SET role = 'admin', updated_at = ? WHERE id = ?").run(time, id);
        db.prepare('DELETE FROM people_access WHERE person_id = ?').run(id);
        auditPerson(db, id, id, 'role', time, { from: person.role, to: 'admin', bootstrap: true });
      });
      if (wecomBindingStatus(person) !== 'verified') directory.setBindingStatus(id, id, 'verified', { manual: true, teamOwner: true });
      return true;
    });
  }

  function cookie(token, maxAge, secure) {
    return cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  }

  function issueSession(id, identity, secure, sandbox = false) {
    return transaction(() => {
      const token = randomBytes(24).toString('base64url');
      const key = hash(token);
      const at = now();
      const limits = sessionLimits.get(id);
      const existing = (records.get(id)?.sessions ?? []).filter(item => activeSession(item, at, limits)).slice(-7);
      sessionLimits.set(id, { ...Object.fromEntries(existing.filter(item => limits?.[item.key])
        .map(item => [item.key, limits[item.key]])), [key]: at + maxSessionSeconds * 1000 });
      records.set(id, { sessions: [...existing, { key, identity, until: at + sessionSeconds * 1000,
        method: 'feishu', ...(sandbox && { sandbox: true }) }] });
      return cookie(token, maxSessionSeconds, secure);
    });
  }

  function teamSession(rawCookie, appId, tenantKey) {
    const token = (rawCookie || '').split(';').map(value => value.trim())
      .findLast(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!directory || !appId || !tenantKey || !/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const key = hash(token);
    const at = now();
    for (const [id, account] of records.entries()) {
      const session = account.sessions?.find(item => item.key === key && item.until > at);
      const identity = session?.identity;
      if (session?.method !== 'feishu' || identity?.appId !== appId || identity?.tenantKey !== tenantKey) continue;
      const person = directory.resolvePerson({ feishuOpenId: identity.openId, feishuAppId: appId, feishuTenant: tenantKey });
      if (person?.id !== id || person.status !== 'active') return null;
      const limits = sessionLimits.get(id);
      if (!activeSession(session, at, limits)) return null;
      const until = Math.min(limits?.[key] ?? session.until, at + sessionSeconds * 1000);
      if (until > session.until) records.update(id, row => ({ ...row, sessions: row.sessions.map(item =>
        item.key === key ? { ...item, until } : item) }));
      return { person: publicPerson(person), key, method: session.method, identity, role: person.role,
        ...directory.access(id),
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
    const sessionCookie = issueSession(person.id, { appId: feishu.app_id, tenantKey: feishu.tenant, openId: feishu.open_id }, secure, true);
    return Response.json({ person: publicPerson(person) }, { headers: { ...noCache, 'set-cookie': sessionCookie } });
  }

  function sandboxScope(rawCookie) {
    const token = (rawCookie || '').split(';').map(value => value.trim())
      .findLast(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const key = hash(token);
    for (const [id, account] of records.entries()) {
      const session = account.sessions?.find(item => item.key === key && item.until > now() && item.sandbox === true);
      if (session && activeSession(session, now(), sessionLimits.get(id))) return { appId: session.identity.appId, tenantKey: session.identity.tenantKey };
    }
    return null;
  }

  function loginCompanyFeishu(identity, company, secure, issuedAtEpoch) {
    if (!directory || !company?.tenantKey || identity.tenantKey !== company.tenantKey ||
        !identity.openId || !identity.appId) return null;
    return transaction(() => {
      const providerId = company.feishuProviders?.[identity.appId] ?? company.providerId;
      const person = directory.login({ ...identity, providerId, name: String(identity.name || '').trim().slice(0, 100) || '飞书用户' },
        company.legacyIdentity);
      if (!person || (issuedAtEpoch != null && credentialEpoch(person.id) > issuedAtEpoch)) return null;
      const { appId, tenantKey, openId } = identity;
      const sessionCookie = issueSession(person.id, { appId, tenantKey, openId }, secure);
      return Response.json({ person: publicPerson(person) }, {
        headers: { ...noCache, 'set-cookie': sessionCookie },
      });
    });
  }

  function currentSession(session) {
    if (!session) throw new RequestError(401, '请重新登录工作台');
    const id = session.person.id;
    const person = directory.get(id);
    const limits = sessionLimits.get(id);
    if (person?.status !== 'active' || person.role !== session.role || !records.get(id)?.sessions?.some(item =>
      item.key === session.key && item.method === 'feishu' && activeSession(item, now(), limits) &&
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
        const limits = sessionLimits.get(id);
        if (limits) sessionLimits.set(target, limits);
        sessionLimits.delete(id);
      }
      return true;
    });
  }

  function requireAdmin(session) {
    return requirePermission(session, 'roles:manage');
  }

  function requirePermission(session, permission) {
    const actor = currentSession(session);
    const admin = directory.get(actor);
    const roles = directory.access(actor).roles;
    if (!can(actorContext(actor, roles ?? admin.role), permission) || (!roles && wecomBindingStatus(admin) !== 'verified')) {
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
      const actor = requirePermission(session, ['access', 'role'].includes(action) ? 'roles:manage' : 'people:manage');
      const target = directory.get(id);
      const elevated = rolesFor(target).some(role =>
        ['boss', 'platform_admin', 'hr_admin', 'admin'].includes(role));
      if (elevated) requirePermission(session, 'roles:manage');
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
    if (session) transaction(() => {
      const id = session.person.id;
      records.update(id, row => row && ({ ...row, sessions: row.sessions.filter(item => item.key !== session.key) }));
      sessionLimits.update(id, row => {
        if (!row) return;
        delete row[session.key];
        return row;
      });
    });
    const headers = new Headers({ ...noCache, 'set-cookie': cookie('', 0, secure) });
    headers.append('set-cookie', cookie('', 0, secure).replace('Path=/;', 'Path=/sales;'));
    return Response.json({ ok: true }, { headers });
  }

  function collectionMembers(tenant, corpId) {
    return members().filter(person => person.status === 'active' && person.feishu_tenant === tenant && wecomBindingStatus(person) === 'verified' &&
      person.wecom_corp_id === corpId && person.wecom_user_id).flatMap(person => {
      const roles = rolesFor(person);
      if (!roles.some(role => ['sales_rep', 'admin', 'sales', 'manager'].includes(role))) return [];
      return [{ employeeId: person.id, ownerId: person.id, name: person.name, memberId: person.wecom_user_id,
        role: roles.includes('admin') ? 'owner' : roles.includes('sales_rep') ? 'sales' : person.role }];
    });
  }

  function credentialEpoch(id) {
    if (!directory) return null;
    return storage.read(db => db.prepare(`SELECT coalesce((SELECT max(id) FROM people_events
      WHERE person_id = p.id AND json_extract(detail, '$.credentialsRevoked') = 1), 0) AS epoch
      FROM people p WHERE p.id = ? AND p.status = 'active'`).get(id)?.epoch ?? null);
  }
  const loginWatermark = () => directory && storage.read(db =>
    db.prepare('SELECT coalesce(max(id), 0) AS epoch FROM people_events').get().epoch);

  return { list, members, rolesFor, setTeamOwner, teamSession, loginCompanyFeishu, sandboxPeople, sandboxLogin, sandboxScope, linkWeCom, manage,
    salesPerson: session => session.person, mappedMembers: () => members().map(publicPerson),
    collectionMembers, logout, directory, requireAdmin, requirePermission, currentSession, credentialEpoch, loginWatermark, setSalesView };
}

export function createSalesTeam({ accounts, leadsFor, ownedLeadsFor = leadsFor, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity,
  wecomLogin, masterConfigured = false, secure = false, notificationStatus, collectionStatus, transcriptionAvailable,
  readOnlyResponse, transferCustomer, firstResponse, firstResponseToday, notifySettings, collectorRoutes, r4, sandboxLogin = false,
  enableSalesView = false, followup, knowledge, recordings, bossBoard, timezone }) {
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
    const canSwitchView = enableSalesView && !signedIn.roles && signedIn.role === 'admin';
    const salesView = canSwitchView && signedIn.salesView === true;
    const session = salesView ? { ...signedIn, role: 'sales' } : signedIn;
    const actor = actorContext(session.person.id, salesView ? 'sales' : session.roles ?? session.role,
      () => accounts.currentSession?.(signedIn), {
        teamIds: session.teamIds, teamsFor: id => accounts.directory?.access(id).teamIds ?? [],
      });
    if (bossBoard && ([bossBoardPath, bossSalesPath].includes(url.pathname) ||
        ['boss-board', 'boss-board-sales'].includes(endpoint))) return bossBoard(request, actor);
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
    if (endpoint === 'wecom-status' && request.method === 'GET' && setup) {
      return json({ ...setup, ...(session.roles && { salesAccess: can(actor, 'customers:read') }),
        ...(can(actor, 'boss:board') && { bossBoard: true }) });
    }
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
      const role = session.roles && can(actor, 'settings:manage') ? 'admin' : session.role;
      return r4.handle(endpoint, request, { ...session, role, actor: businessActor, wecomSetup: setup });
    }
    const bindingRequired = () => json({
      ...(endpoint === 'customers' && r4?.sessionInfo(session.role === 'owner' ? 'admin' : session.role)),
      error: '请先绑定企业微信', code: 'WECOM_BINDING_REQUIRED',
    }, 409);
    if (!session.roles && accounts.directory && !setup?.linked &&
        ['people', 'notify-settings', 'followup-settings'].includes(endpoint)) return bindingRequired();
    if (endpoint === 'people') {
      if (!can(actor, 'people:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      accounts.requirePermission(session, 'people:manage');
      const includeCustomers = actor.dataScope === 'ALL';
      if (request.method === 'GET') return json({ people: accounts.list({ includeCustomers }), rolesEditable: can(actor, 'roles:manage') });
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      const body = await request.json();
      if (body.action === 'transfer') {
        if (!includeCustomers) return json({ error: '无权转交客户' }, 403);
        transferCustomer(session, body);
      } else {
        const value = body.action === 'rebind' ? await wecomLogin.verifyMember(body.userId) :
          body.action === 'access' ? { roles: body.roles, teamIds: body.teamIds } : body.role;
        accounts.manage(session, body.id, body.action, value);
      }
      return json({ people: accounts.list({ includeCustomers }), rolesEditable: can(actor, 'roles:manage') });
    }
    if (endpoint === 'notify-settings' && notifySettings) {
      if (!can(actor, 'settings:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      const authorize = () => accounts.requirePermission(session, 'settings:manage');
      authorize();
      if (request.method === 'GET') {
        return json(url.searchParams.get('view') === 'groups' ? { groups: await notifySettings.groups() } : notifySettings.view());
      }
      const body = await request.json();
      authorize();
      return json(notifySettings.save(body));
    }
    if (endpoint === 'followup-settings' && followup) {
      if (!can(actor, 'settings:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      accounts.requirePermission(session, 'settings:manage');
      return readOnlyResponse?.(request) || business(() => followup.configuration(request, actor));
    }
    const boardOnly = url.searchParams.get('view') === 'board' && can(actor, 'boss:board');
    if (endpoint === 'customers' && request.method === 'GET' && (boardOnly || session.roles && !can(actor, 'customers:read'))) {
      const role = can(actor, 'settings:manage') ? 'admin' : session.role;
      return json({ ...r4?.sessionInfo(role), person: { ...session.person, role, feishuBound: true,
        capabilities: { viewTeam: false, uploadDaily: false } }, peopleAdmin: can(actor, 'people:manage'),
        settingsAdmin: can(actor, 'settings:manage'), salesAccess: false, businessTimezone: timezone?.(),
        ...(can(actor, 'boss:board') && { bossBoard: true }),
        ...(can(actor, 'quality:review') && { qualityReview: true }),
        leads: [], pendingClaims: 0, customerMaster: { configured: false } });
    }
    if (!can(actor, 'customers:read')) return json({ error: '当前账号没有客资权限' }, 403);
    if (endpoint === 'wecom-members' && request.method === 'GET' && wecomLogin) return wecomLogin.members(session);
    if (endpoint === 'wecom-connection' && request.method === 'GET' && wecomLogin && (!accounts.directory || setup?.bindingStatus === 'verified')) {
      return wecomLogin.checkConnection(session);
    }
    if (request.method === 'POST' && wecomLogin) {
      if (endpoint === 'wecom-start') return wecomLogin.begin(session);
      if (endpoint === 'wecom-confirm') return wecomLogin.confirm(session);
      if (endpoint === 'wecom-select') return wecomLogin.select(session, (await request.json())?.userId);
    }
    if (accounts.directory && !setup?.linked) return bindingRequired();
    const manager = actor.dataScope !== 'SELF';
    if (endpoint === 'collector' && collectorRoutes) {
      if (session.roles && !canWriteOwner(actor, actor.realActorId)) return json({ error: '该角色无需配置采集设备' }, 403);
      return business(() => collectorRoutes.browserRoute(request, accounts.directory.get(session.person.id), session.key, assertCurrent));
    }
    if (setup?.linked && (setup.bindingStatus === 'mismatch' || (!manager && setup.bindingStatus !== 'verified'))) {
      const state = { wecomBindingStatus: setup.bindingStatus, wecomMessage: setup.message };
      if (endpoint === 'customers' && request.method === 'GET') return json({
        ...r4?.sessionInfo(session.role), person: { ...session.person, role: session.role, feishuBound: true,
          capabilities: { viewTeam: false, uploadDaily: false } }, leads: [], pendingClaims: 0,
          customerMaster: { configured: false }, ...state, businessTimezone: timezone?.(),
          ...(can(actor, 'boss:board') && { bossBoard: true }),
      });
      return json({ error: setup.message, code: 'WECOM_VERIFICATION_REQUIRED', ...state }, 403);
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
      if (!canWriteOwner(actor, person.id)) return json({ error: '请由负责销售确认首响' }, 403);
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
      const capabilities = { viewTeam: manager, uploadDaily: canWriteOwner(actor, person.id) };
      const responseReport = firstResponseToday?.(actor);
      return json({ ...r4?.sessionInfo(session.role === 'owner' ? 'admin' : session.role),
        ...(setup?.linked && { wecomBindingStatus: setup.bindingStatus }),
        ...(canSwitchView && { viewMode: salesView ? 'sales' : 'admin' }),
        person: { ...person, role: manager ? 'owner' : session.role, feishuBound: true, capabilities },
        businessTimezone: timezone?.(),
        ...(can(actor, 'people:manage') ? { peopleAdmin: true } : {}),
        ...(can(actor, 'boss:board') && { bossBoard: true }),
        ...(can(actor, 'quality:review') && { qualityReview: true }),
        ...(session.roles && { role: manager ? 'manager' : 'sales', settingsAdmin: can(actor, 'settings:manage'), salesAccess: true }),
        leads: leadsFor(actor), firstResponseToday: responseReport?.rows, firstResponseTodayTotals: responseReport?.total,
        pendingClaims: localWeCom?.pendingClaimCount?.(session.identity?.tenantKey, actor) ?? 0,
        transcriptionAvailable, customerMaster: { configured: typeof masterConfigured === 'function' ? masterConfigured() : masterConfigured } });
    }
    if (endpoint === 'daily') return business(() => daily(request, businessActor));
    if (endpoint === 'chat') return business(() => chatWorkspace(request, businessActor));
    if (endpoint === 'followup' && followup) {
      return readOnlyResponse?.(request) || business(() => followup.handle(request, businessActor));
    }
    if (endpoint === 'followup-location' && followup) {
      return (request.method === 'POST' ? readOnlyResponse?.(request) : null) ||
        business(() => followup.location(request, businessActor));
    }
    if (recordings && ['recordings', 'recordings-upload', 'recording-media'].includes(endpoint)) {
      if (request.method === 'POST' && origin !== url.origin) return json({ error: '请在当前工作台内操作' }, 403);
      return business(() => recordings.handle(request, businessActor, scope?.tenantKey ?? companyIdentity?.()?.tenantKey,
        endpoint === 'recordings-upload' ? 'upload' : endpoint === 'recording-media' ? 'media' : 'details'));
    }
    if (endpoint === 'local-wecom' && request.method === 'POST' && localWeCom) {
      if (session.roles && !canWriteOwner(actor, person.id)) return json({ error: '只有负责销售可以上报会话' }, 403);
      return localWeCom.receive(request, collectionActor, ownedLeadsFor);
    }
    if (endpoint === 'local-wecom-onboarding' && localWeCom) {
      if (session.roles && !canWriteOwner(actor, person.id)) return json({ error: '只有负责销售可以配置采集' }, 403);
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
      if (session.roles && !canWriteOwner(actor, person.id)) return json({ error: '只有负责销售可以上报采集状态' }, 403);
      return collectionStatus.receive(request, collectionActor);
    }
    return json({ error: '找不到此操作' }, 404);
  };
}
