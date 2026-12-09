import { createHash, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { workbenchFor } from './store/index.mjs';
import { auditPerson, createPeople, wecomBindingStatus, wecomMismatchMessage } from './people.mjs';
import { isR4Endpoint } from './core/r4-routes.mjs';
import { RequestError } from './core/request-error.mjs';
import { reply } from './core/http.mjs';
import { actorContext, can, canReadOwner, canWriteOwner, withBrowserWrite } from './core/authorization.mjs';
import { bossBoardPath, bossSalesPath } from './platform/boss-board.mjs';
import { customerTransfers } from './customer-transfers.mjs';
import { configuredOfficeRoles, pluginRolesFor } from './plugins-registry.mjs';
import { salesRosterStatus } from './sales-role.mjs';
import { revokeMobilePerson, revokePcMobileSessions } from './modules/auth/mobile-sessions.mjs';
import { jsonBody } from './modules/mobile-api/shared.mjs';

const cookieName = 'sales_workbench';
const sessionSeconds = 8 * 60 * 60;
const maxSessionSeconds = 7 * 24 * 60 * 60;
const sessionTouchInterval = 5 * 60 * 1000;
const activeSession = (session, at, limits) => session.until > at && (limits?.[session.key] ?? session.until) > at;
const hash = value => createHash('sha256').update(value).digest('hex');
const noCache = { 'cache-control': 'no-store' };
const publicPerson = ({ id, name }) => ({ id, name });

export function createSalesAccounts({ file, storage = workbenchFor(dirname(file)), now = Date.now, office = false, publish }) {
  const directory = storage.readOnly ? null : createPeople(storage, now, office, publish);
  const records = storage.doc('sales-accounts');
  const sessionLimits = storage.doc('sales-session-limits');
  const memberNames = storage.doc('collector-member-names');
  const memberName = row => row.wecomAccounts?.find(account => account.primary)?.name ||
    memberNames.get(JSON.stringify([row.id, row.wecom_corp_id, row.wecom_user_id]));
  const members = options => directory?.list(options) ?? [];
  function accessFor(person) {
    const access = directory.access(person.id);
    const configured = configuredOfficeRoles(person, office);
    if (!Object.hasOwn(configured, 'sales')) return access;
    const salesRoles = ['super_admin', 'admin', 'owner', 'manager', 'sales', 'sales_manager', 'sales_rep'];
    const roles = (access.roles ?? [person.role]).filter(role => !salesRoles.includes(role));
    if (['admin', 'manager', 'sales'].includes(configured.sales)) roles.push(configured.sales);
    return { ...access, roles };
  }
  const rolesFor = person => person ? accessFor(person).roles ?? [person.role] : [];
  const officeRolesFor = (person, config = office, hrRole) => pluginRolesFor(person,
    person && (directory.access(person.id).roles ?? [person.role]), config, hrRole);
  function boardRolesFor(person) {
    if (office && !officeRolesFor(person).boss) return [];
    const configured = configuredOfficeRoles(person, office).boss;
    return configured ? [configured === 'hr' ? 'hr_admin' : 'boss'] : rolesFor(person);
  }
  const list = ({ includeCustomers = true, includeDismissed = false, tenantId } = {}) => {
    const counts = includeCustomers ? Map.groupBy(storage.listCustomers(), row => row.owner_id) : null;
    return members({ includeDismissed }).filter(row => tenantId === undefined || row.feishu_tenant === tenantId)
      .map(row => ({ ...publicPerson(row), role: row.role, ...directory.access(row.id), status: salesRosterStatus(row),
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
        revokeMobilePerson(storage, id);
        auditPerson(db, id, id, 'role', time, { from: person.role, to: 'admin', bootstrap: true });
      });
      if (wecomBindingStatus(person) !== 'verified') directory.setBindingStatus(id, id, 'verified', { manual: true, teamOwner: true });
      return true;
    });
  }

  function cookie(token, maxAge, secure) {
    return cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  }

  function issueSession(id, identity, secure, issuedAtEpoch) {
    return transaction(() => {
      const token = randomBytes(24).toString('base64url');
      const key = hash(token);
      const at = now();
      const limits = sessionLimits.get(id);
      const account = records.get(id);
      const existing = (account?.sessions ?? []).filter(item => activeSession(item, at, limits)).slice(-7);
      sessionLimits.set(id, { ...Object.fromEntries(existing.filter(item => limits?.[item.key])
        .map(item => [item.key, limits[item.key]])), [key]: at + maxSessionSeconds * 1000 });
      const revokedDuringLogin = issuedAtEpoch != null && storage.read(db => db.prepare(
        "SELECT 1 FROM people_events WHERE person_id=? AND type='sales-disable' AND id>? LIMIT 1").get(id, issuedAtEpoch));
      const salesEpoch = revokedDuringLogin ? -1 : directory.get(id).sales_epoch;
      records.set(id, { ...account, sessions: [...existing, { key, identity, ...(salesEpoch && { salesEpoch }), until: at + sessionSeconds * 1000,
        method: 'feishu' }] });
      return cookie(token, maxSessionSeconds, secure);
    });
  }

  // Read-only so mobile verification can check its parent in the same SQLite snapshot.
  function activeTeamLogin(id, key) {
    const account = records.get(id);
    const session = account?.sessions?.find(item => item.key === key && item.method === 'feishu');
    const identity = session?.identity;
    if (!identity?.appId || !identity.tenantKey) return null;
    const at = now();
    const limits = sessionLimits.get(id);
    if (!activeSession(session, at, limits)) return null;
    const person = directory.resolvePerson({ feishuOpenId: identity.openId, feishuAppId: identity.appId,
      feishuTenant: identity.tenantKey, feishuUserId: identity.userId });
    return person?.id === id && person.status === 'active' ? { account, session, person, at, limits } : null;
  }

  function teamSession(rawCookie, appId, tenantKey) {
    const token = (rawCookie || '').split(';').map(value => value.trim())
      .findLast(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!directory || !appId || !tenantKey || !/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const key = hash(token);
    const ids = storage.read(db => db.prepare('SELECT person_id FROM sales_session_index WHERE session_key = ?').all(key));
    for (const { person_id: id } of ids) {
      const login = activeTeamLogin(id, key);
      if (!login) continue;
      const { account, session, person, at, limits } = login;
      const { identity } = session;
      if (identity.appId !== appId || identity.tenantKey !== tenantKey) continue;
      if (limits?.[key] > session.until && at + sessionSeconds * 1000 - session.until >= sessionTouchInterval) {
        records.update(id, row => {
          const current = row?.sessions?.find(item => item.key === key);
          const currentLimits = sessionLimits.get(id);
          if (!current || !activeSession(current, at, currentLimits) ||
              at + sessionSeconds * 1000 - current.until < sessionTouchInterval) return;
          const until = Math.min(currentLimits?.[key] ?? current.until, at + sessionSeconds * 1000);
          if (until <= current.until) return;
          return { ...row, sessions: row.sessions.map(item => item.key === key ? { ...item, until } : item) };
        });
      }
      const salesRevoked = Boolean(person.sales_removed || (session.salesEpoch ?? 0) !== person.sales_epoch);
      const pluginRoles = office && officeRolesFor(person);
      if (pluginRoles && salesRevoked) delete pluginRoles.sales;
      return { person: publicPerson(person), key, method: session.method, identity, role: person.role,
        salesEpoch: session.salesEpoch ?? 0, salesRevoked,
        ...accessFor(person), ...(office && { pluginRoles,
          configuredBoardRole: configuredOfficeRoles(person, office).boss }),
        ...(session.salesView === true && { salesView: true }),
        account: { ...account, wecom: person.wecom_user_id ? {
          corpId: person.wecom_corp_id, userId: person.wecom_user_id, name: memberName(person) || person.name,
          bindingStatus: wecomBindingStatus(person),
        } : null } };
    }
    return null;
  }

  function identifyCompanyFeishu(identity, company, issuedAtEpoch, { unassigned = office, mobile = false } = {}) {
    if (!directory || !company?.tenantKey || identity.tenantKey !== company.tenantKey ||
        !identity.openId || !identity.appId) return null;
    const providerId = company.feishuProviders?.[identity.appId] ?? company.providerId;
    if ((unassigned || mobile) && !/^[A-Za-z0-9_.@-]{1,128}$/.test(identity.userId || '')) {
      const linked = directory.resolvePerson({ feishuOpenId: identity.openId, feishuAppId: identity.appId, feishuTenant: identity.tenantKey });
      if (!linked?.feishu_user_id) return Response.json({ error: '未取得飞书员工 ID，请联系管理员检查应用权限', code: 'FEISHU_USER_ID_REQUIRED' },
        { status: 403, headers: noCache });
    }
    const person = directory.login({ ...identity, providerId, name: String(identity.name || '').trim().slice(0, 100) || '飞书用户' },
      company.legacyIdentity, { unassigned, existingOnly: mobile });
    if (!person || (issuedAtEpoch != null && credentialEpoch(person.id, { mobile }) > issuedAtEpoch)) return null;
    if (mobile && issuedAtEpoch != null && storage.read(db => db.prepare(
      "SELECT 1 FROM people_events WHERE person_id=? AND type='sales-disable' AND id>? LIMIT 1").get(person.id, issuedAtEpoch))) return null;
    return person;
  }

  function loginCompanyFeishu(identity, company, secure, issuedAtEpoch, authorize, prepare) {
    if (!directory || !company?.tenantKey || identity.tenantKey !== company.tenantKey || !identity.openId || !identity.appId) return null;
    const identify = () => identifyCompanyFeishu(identity, company, issuedAtEpoch, { unassigned: office || Boolean(authorize) });
    const finish = () => transaction(() => {
      const person = identify();
      if (!person || person instanceof Response) return person;
      const denied = authorize?.(person);
      if (denied) return denied;
      const { appId, tenantKey, openId, userId } = identity;
      const sessionCookie = issueSession(person.id, { appId, tenantKey, openId, userId }, secure, issuedAtEpoch);
      return Response.json({ person: publicPerson(person) }, {
        headers: { ...noCache, 'set-cookie': sessionCookie },
      });
    });
    if (!prepare) return finish();
    // 通讯录查询在 SQLite 事务外进行。签发会话前再核对同一员工的当前任职和岗位。
    const person = transaction(identify);
    if (!person || person instanceof Response) return person;
    return Promise.resolve(prepare(person, identity)).then(rejection => rejection || finish());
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
      const id = currentSalesSession(session);
      const current = directory.get(id);
      const binding = wecomBindingStatus(current);
      if (bindingStatus === 'pending-verify' && !['todo', 'mismatch'].includes(binding)) {
        throw new RequestError(409, '此账号已有企微绑定，请联系管理员');
      }
      if (binding === 'mismatch' && (current.wecom_user_id !== identity.userId || current.wecom_corp_id !== identity.corpId)) {
        directory.releaseUnverifiedBinding(current, memberName(current));
      }
      directory.bind(id, identity, { bindingStatus });
      if (identity.name) memberNames.set(JSON.stringify([id, identity.corpId, identity.userId]), identity.name);
      return true;
    });
  }

  function requireAdmin(session) {
    return requirePermission(session, 'roles:manage');
  }

  function currentSalesSession(session) {
    const id = currentSession(session);
    const person = directory.get(id);
    if (person.sales_removed || (session.salesEpoch ?? 0) !== person.sales_epoch) {
      throw new RequestError(403, '销售岗位授权已撤销，请联系管理员或重新登录', { code: 'SALES_ACCESS_REVOKED' });
    }
    return id;
  }

  function requirePermission(session, permission) {
    const actor = permission === 'hr:people:read' ? currentSession(session) : currentSalesSession(session);
    const admin = directory.get(actor);
    const roles = accessFor(admin).roles;
    if (!can(actorContext(actor, roles ?? admin.role), permission) || (!roles && !['todo', 'verified'].includes(wecomBindingStatus(admin)))) {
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
      const actor = requirePermission(session, ['access', 'role', 'dismiss', 'restore'].includes(action) ? 'roles:manage' : 'people:manage');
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
      revokePcMobileSessions(storage, id, session.key);
      records.update(id, row => row?.sessions && ({ ...row, sessions: row.sessions.filter(item => item.key !== session.key) }));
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
    return members().filter(person => person.status === 'active' && !person.sales_removed && person.feishu_tenant === tenant).flatMap(person => {
      const roles = rolesFor(person);
      if (!roles.some(role => ['sales_rep', 'admin', 'sales', 'manager'].includes(role))) return [];
      const verified = directory.wecomAccounts(person.id).filter(account => account.corpId === corpId && account.bindingStatus === 'verified');
      if (!verified.length) return [];
      return [{ employeeId: person.id, ownerId: person.id, name: person.name, memberId: verified[0].userId,
        memberIds: verified.map(account => account.userId),
        role: roles.includes('admin') ? 'owner' : roles.includes('sales_rep') ? 'sales' : person.role }];
    });
  }

  function credentialEpoch(id, { mobile = false } = {}) {
    if (!directory) return null;
    return storage.read(db => db.prepare(`SELECT coalesce((SELECT max(id) FROM people_events
      WHERE person_id = p.id AND json_extract(detail, '$.credentialsRevoked') = 1
        AND (? = 0 OR json_extract(detail, '$.mobileBindingOnly') IS NOT 1)), 0) AS epoch
      FROM people p WHERE p.id = ? AND p.status = 'active'`).get(Number(mobile), id)?.epoch ?? null);
  }
  const loginWatermark = () => directory && storage.read(db =>
    db.prepare('SELECT coalesce(max(id), 0) AS epoch FROM people_events').get().epoch);

  return { list, members, rolesFor, officeRolesFor, boardRolesFor, setTeamOwner, teamSession, activeTeamLogin, loginCompanyFeishu, identifyCompanyFeishu, linkWeCom, manage,
    salesPerson: session => session.person, mappedMembers: () => members().map(publicPerson), memberName,
    collectionMembers, logout, directory, requireAdmin, requirePermission, currentSession, currentSalesSession, credentialEpoch, loginWatermark, setSalesView };
}

export function createSalesTeam({ accounts, issuePcSession, leadsFor, ownedLeadsFor = leadsFor, customerById, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity,
  wecomLogin, masterConfigured = false, aiTableOnly = () => false, secure = false, notificationStatus, collectionStatus, transcriptionAvailable,
  readOnlyResponse, transferCustomer, firstResponse, followupResponse, firstResponseToday, notifySettings, businessLines, collectorRoutes, r4,
  enableSalesView = false, followup, knowledge, recordings, bossBoard, timezone, collectionFor }) {
  const json = (value, status = 200) => reply(status, value);
  return async request => {
    const url = new URL(request.url);
    const endpoint = url.pathname.split('/').at(-1);
    const detailRequest = endpoint === 'customers' && request.method === 'GET' && url.searchParams.has('id');
    const missingCustomer = () => json({ error: '在当前账号下找不到这张客户卡' }, 404);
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
    const appId = await feishuLogin?.teamAppId?.();
    const signedIn = accounts.teamSession(request.headers.get('cookie'), appId, companyIdentity?.()?.tenantKey);
    if (endpoint === 'logout' && request.method === 'POST') return accounts.logout(signedIn, secure);
    if (!signedIn) return json({ error: '请用公司的飞书账号扫码登录',
      ...((endpoint === 'pc-mobile-session' || r4 && isR4Endpoint(endpoint)) && { code: 'LOGIN_REQUIRED' }) }, 401);
    if (endpoint === 'pc-mobile-session') {
      if (request.method !== 'POST') return json({ error: '操作方式不支持' }, 405);
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return json({ error: '提交格式有误' }, 415);
      }
      if (Object.keys(await jsonBody(request, 8192)).length) {
        return json({ error: '请提交空 JSON 对象' }, 400);
      }
      return json(issuePcSession(signedIn));
    }
    const canSwitchView = enableSalesView && !signedIn.roles && signedIn.role === 'admin';
    const salesView = canSwitchView && signedIn.salesView === true;
    const session = salesView ? { ...signedIn, role: 'sales' } : signedIn;
    const actor = actorContext(session.person.id, salesView ? 'sales' : session.roles ?? session.role,
      () => accounts.currentSession?.(signedIn), {
        teamIds: session.teamIds, teamsFor: id => accounts.directory?.access(id).teamIds ?? [],
        tenantId: session.identity?.tenantKey,
      });
    if (bossBoard && ([bossBoardPath, bossSalesPath].includes(url.pathname) ||
        ['boss-board', 'boss-board-sales'].includes(endpoint))) {
      if (session.pluginRoles && !session.pluginRoles.boss) return json({ error: '你没有老板看板岗位权限，请联系管理员' }, 403);
      const boardActor = session.configuredBoardRole ? actorContext(actor.realActorId,
        session.configuredBoardRole === 'hr' ? 'hr_admin' : 'boss', actor.assertCurrent, { tenantId: actor.tenantId }) : actor;
      return bossBoard(request, boardActor);
    }
    if (endpoint === 'hr-people-map') {
      if (request.method !== 'GET') return json({ error: '操作方式不支持' }, 405);
      const permission = can(actor, 'hr:people:read') ? 'hr:people:read' : can(actor, 'people:manage') ? 'people:manage' : null;
      if (!permission) return json({ error: '无权查看人员映射' }, 403);
      accounts.requirePermission(session, permission);
      const tenant = actor.tenantId || companyIdentity?.()?.tenantKey;
      if (!tenant) return json({ error: '公司租户尚未初始化' }, 503);
      const people = (accounts.members?.() || [])
        .filter(row => row.status === 'active' && row.feishu_tenant === tenant)
        .map(row => ({
          personId: row.id,
          feishuUserId: row.feishu_user_id || null,
          feishuUnionId: row.feishu_union_id || null,
          status: row.status,
        }));
      return json({ tenantId: tenant, people });
    }
    if (signedIn.salesRevoked) return json({ error: '销售岗位授权已撤销，请联系管理员或重新登录', code: 'SALES_ACCESS_REVOKED' }, 403);
    const setup = wecomLogin?.status(session);
    if (session.pluginRoles && !session.pluginRoles.sales) {
      // 旧入口仍允许公司管理员与老板执行其既有的后台操作，客资读取始终受销售岗位控制。
      const management = ['people', 'notify-settings', 'notification-status', 'setup', 'team-login', 'session-info'];
      if (!(management.includes(endpoint) && (session.pluginRoles.company === 'admin' || session.pluginRoles.boss))) {
        return json({ error: '你没有销售岗位权限，请联系管理员', code: 'PLUGIN_DENIED' }, 403);
      }
    }
    if (session.pluginRoles?.sales && setup?.bindingStatus !== 'verified' &&
        !endpoint.startsWith('wecom-') && !['onboarding', 'session-info'].includes(endpoint)) {
      return json({ error: '请先扫码绑定企业微信', code: 'WECOM_BINDING_REQUIRED' }, 409);
    }
    const assertCurrent = () => {
      if (accounts.currentSalesSession) accounts.currentSalesSession(signedIn);
      else actor.assertCurrent();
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
        ...(can(actor, 'boss:board') && { bossBoard: true }),
        wecomOptional: actor.dataScope !== 'SELF' });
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
    if (!session.roles && accounts.directory && !setup?.linked && actor.dataScope === 'SELF' &&
        ['people', 'notify-settings', 'followup-settings'].includes(endpoint)) return bindingRequired();
    if (endpoint === 'people') {
      if (request.method === 'GET' && !can(actor, 'people:manage') && can(actor, 'hr:people:read') && actor.tenantId) {
        accounts.requirePermission(session, 'hr:people:read');
        return json({ people: accounts.list({ includeCustomers: false, tenantId: actor.tenantId }), rolesEditable: false });
      }
      if (!can(actor, 'people:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      accounts.requirePermission(session, 'people:manage');
      const includeCustomers = actor.dataScope === 'ALL';
      // 业务线（B 端 / C 端）决定新客提醒和日报发到哪个群，只有超级管理员能改
      const linesEditable = Boolean(businessLines) && can(actor, 'settings:manage');
      const peopleView = () => ({ people: accounts.list({ includeCustomers, includeDismissed: can(actor, 'roles:manage') })
        .map(person => businessLines ? { ...person, businessLine: businessLines.lineOf(person.id) } : person),
      rolesEditable: can(actor, 'roles:manage'), linesEditable });
      if (request.method === 'GET') return json(peopleView());
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      const body = await request.json();
      if (body.action === 'transfer' || body.action === 'transfer-all') {
        if (!includeCustomers) return json({ error: '无权转交客户' }, 403);
        transferCustomer(session, body);
      } else if (body.action === 'business-line') {
        if (!linesEditable) return json({ error: '只有超级管理员能设置业务线' }, 403);
        accounts.requirePermission(session, 'settings:manage');
        if (!accounts.list({ includeCustomers: false }).some(person => person.id === body.id)) return json({ error: '找不到这位人员' }, 404);
        businessLines.setLine(body.id, body.line ?? '');
      } else {
        const value = body.action === 'rebind' ? await wecomLogin.verifyMember(body.userId) :
          body.action === 'access' ? { roles: body.roles, teamIds: body.teamIds } : body.role;
        accounts.manage(session, body.id, body.action, value);
      }
      return json(peopleView());
    }
    if (endpoint === 'notify-settings' && notifySettings) {
      const settingsPermission = can(actor, 'settings:manage') ? 'settings:manage' : 'bot:mute:global';
      const canManage = can(actor, settingsPermission);
      if (request.method === 'GET') {
        if (!canManage) return json({ error: '请使用管理员账号操作' }, 403);
        accounts.requirePermission(session, settingsPermission);
        return json(url.searchParams.get('view') === 'groups' ? { groups: await notifySettings.groups() } : notifySettings.view());
      }
      if (!canManage && !can(actor, 'bot:mute:scoped')) return json({ error: '请使用管理员账号操作' }, 403);
      const body = await request.json();
      if (body?.action === 'unmute') {
        const permission = can(actor, 'bot:mute:global') ? 'bot:mute:global' : 'bot:mute:scoped';
        accounts.requirePermission(session, permission);
        return readOnlyResponse?.(request) || json(await business(() => notifySettings.handle(body, session.person.id)));
      }
      if (!canManage) return json({ error: '请使用管理员账号操作' }, 403);
      accounts.requirePermission(session, settingsPermission);
      if (Object.keys(body || {}).some(key => ['botMode', 'botAiMode', 'botOpenId', 'botAllowDm', 'botRequireGlobalConfirmation'].includes(key))) {
        accounts.requirePermission(session, 'bot:mute:global');
      }
      return readOnlyResponse?.(request) || json(await notifySettings.handle(body, session.person.id));
    }
    if (endpoint === 'followup-settings' && followup) {
      if (!can(actor, 'settings:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      accounts.requirePermission(session, 'settings:manage');
      return readOnlyResponse?.(request) || business(() => followup.configuration(request, actor));
    }
    if (endpoint === 'customers' && request.method === 'GET' && !detailRequest && url.searchParams.get('view') === 'bootstrap') {
      const hasBoard = can(actor, 'boss:board');
      const manager = actor.dataScope !== 'SELF';
      const wecomMismatch = setup?.bindingStatus === 'mismatch';
      const wecomOptional = Boolean(manager && !wecomMismatch);
      const wecomRequired = Boolean(accounts.directory && setup && ((!setup.linked && !manager) || wecomMismatch));
      const boardOnly = hasBoard && (!can(actor, 'customers:read') || wecomRequired);
      const salesAccess = can(actor, 'customers:read') && !boardOnly;
      const usable = salesAccess && (!accounts.directory || wecomOptional ||
        (setup?.linked && !wecomMismatch && setup.bindingStatus === 'verified'));
      const uploadDaily = Boolean(usable && canWriteOwner(actor, session.person.id));
      const collection = uploadDaily ? collectionFor?.(session.person.id, session.identity?.tenantKey) : null;
      const settingsAdmin = can(actor, 'settings:manage');
      const role = usable ? manager ? 'owner' : session.role : settingsAdmin ? 'admin' : session.role;
      return json({ ...r4?.sessionInfo(role), bootstrap: true, boardOnly, wecomOptional, wecomSetup: setup,
        wecomBindingStatus: setup?.bindingStatus, wecomMessage: setup?.message,
        person: { ...session.person, role, feishuBound: true, capabilities: { viewTeam: Boolean(usable && manager), uploadDaily } },
        ...(canSwitchView && { viewMode: salesView ? 'sales' : 'admin' }),
        ...(session.roles && { role: usable ? manager ? 'manager' : 'sales' : role }),
        salesAccess, settingsAdmin, peopleAdmin: can(actor, 'people:manage'), bossBoard: hasBoard,
        qualityReview: can(actor, 'quality:review'), businessTimezone: timezone?.(),
        collection: collection ? { paired: collection.paired, lastHeartbeatAt: collection.lastHeartbeatAt,
          lastSyncAt: collection.lastSuccessAt, outcome: collection.outcome, reviewRequired: collection.reviewRequired } : null,
        transcriptionAvailable, customerMaster: { aiTableOnly: usable && aiTableOnly(), configured: Boolean(usable &&
          (typeof masterConfigured === 'function' ? masterConfigured() : masterConfigured)) } });
    }
    const boardOnly = !detailRequest && url.searchParams.get('view') === 'board' && can(actor, 'boss:board');
    if (endpoint === 'customers' && request.method === 'GET' && (boardOnly || session.roles && !can(actor, 'customers:read'))) {
      if (detailRequest) return missingCustomer();
      const role = can(actor, 'settings:manage') ? 'admin' : session.role;
      return json({ ...r4?.sessionInfo(role), person: { ...session.person, role, feishuBound: true,
        capabilities: { viewTeam: false, uploadDaily: false } }, peopleAdmin: can(actor, 'people:manage'),
        settingsAdmin: can(actor, 'settings:manage'), salesAccess: false, businessTimezone: timezone?.(),
        ...(can(actor, 'boss:board') && { bossBoard: true }),
        ...(can(actor, 'quality:review') && { qualityReview: true }),
        leads: [], pendingClaims: 0, customerMaster: { configured: false } });
    }
    if (endpoint === 'collector' && collectorRoutes) {
      const isAdmin = can(actor, 'people:manage') || can(actor, 'settings:manage');
      if (!isAdmin) {
        if (!can(actor, 'customers:read')) return json({ error: '当前账号没有客资权限' }, 403);
        if (session.roles && !canWriteOwner(actor, actor.realActorId)) return json({ error: '该角色无需配置采集设备' }, 403);
      }
      return business(() => collectorRoutes.browserRoute(request, accounts.directory.get(session.person.id), session.key, assertCurrent,
        isAdmin, accounts.directory && !setup?.linked ? bindingRequired : undefined));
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
    const manager = actor.dataScope !== 'SELF';
    if (accounts.directory && !setup?.linked && !manager) return detailRequest ? missingCustomer() : bindingRequired();
    if (setup?.linked && (setup.bindingStatus === 'mismatch' || (!manager && setup.bindingStatus !== 'verified'))) {
      if (detailRequest) return missingCustomer();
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
      return business(() => knowledge(businessActor));
    }
    if (endpoint === 'followup-response' && request.method === 'POST' && followupResponse) {
      if (!canWriteOwner(actor, person.id)) return json({ error: '请由负责销售确认跟进回复' }, 403);
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      const { customerId, roundId } = await request.json();
      if (typeof customerId !== 'string' || typeof roundId !== 'string' || !roundId || roundId.length > 256) {
        throw new RequestError(400, '请选择有效的客户与跟进轮次');
      }
      return business(() => json({ followupResponse: followupResponse.confirm(customerId, person.id, roundId) }));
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
      if (detailRequest) {
        const id = url.searchParams.get('id');
        const lead = customerById ? customerById(id, actor) : leadsFor(actor).find(item => item.id === id);
        return lead && canReadOwner(actor, lead.owner?.id) ? json({ lead }) : missingCustomer();
      }
      // 被老板移交走的客户：原来的销售还能看到转给了谁、以前聊到哪
      const transferredAwayFrom = id => (ownedLeadsFor?.('manager') || []).flatMap(lead => {
        if (!id || lead.owner?.id === id) return [];
        const last = customerTransfers(lead).filter(row => row.from?.id === id).at(-1);
        if (!last) return [];
        let messages = [];
        try {
          messages = localWeCom?.summary?.({ ...lead, owner: last.from }, true, 6, false, last.at)?.messages || [];
        } catch { messages = []; }
        return [{ id: lead.id, name: lead.name, at: last.at, to: last.to?.name || '', via: last.via,
          messages: messages.filter(row => Date.parse(row.at) <= Date.parse(last.at))
            .map(row => ({ direction: row.direction, text: String(row.text || '').slice(0, 140), at: row.at })) }];
      }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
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
        leads: url.searchParams.get('view') === 'list' ? leadsFor(actor, { compact: true }) : leadsFor(actor),
        transferredAway: manager ? [] : transferredAwayFrom(person.id), firstResponseToday: responseReport?.rows, firstResponseTodayTotals: responseReport?.total,
        pendingClaims: localWeCom?.pendingClaimCount?.(session.identity?.tenantKey, actor) ?? 0,
        transcriptionAvailable, customerMaster: { aiTableOnly: aiTableOnly(), configured: typeof masterConfigured === 'function' ? masterConfigured() : masterConfigured } });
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
      return business(() => recordings.handle(request, businessActor, companyIdentity?.()?.tenantKey,
        endpoint === 'recordings-upload' ? 'upload' : endpoint === 'recording-media' ? 'media' : 'details'));
    }
    if (endpoint === 'local-wecom' && request.method === 'POST' && localWeCom) {
      if (session.roles && !canWriteOwner(actor, person.id)) return json({ error: '只有负责销售可以上报会话' }, 403);
      return localWeCom.receive(request, collectionActor, ownedLeadsFor);
    }
    if (endpoint === 'local-wecom-onboarding' && localWeCom) {
      if (session.roles && !canWriteOwner(actor, person.id)) return json({ error: '只有负责销售可以配置采集' }, 403);
      if (request.method === 'GET') {
        const blocked = collectorRoutes?.legacyReadRejection(collectionActor.tenant, url.searchParams.get('collectorPolicyVersion'));
        if (blocked) return blocked;
      }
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
