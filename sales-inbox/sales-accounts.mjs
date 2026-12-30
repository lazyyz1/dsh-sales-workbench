import { createHash, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { workbenchFor } from './store/index.mjs';
import { auditPerson, createPeople, wecomBindingStatus, wecomMismatchMessage } from './people.mjs';
import { isR4Endpoint, salesCapabilities } from './core/r4-routes.mjs';
import { RequestError } from './core/request-error.mjs';
import { reply } from './core/http.mjs';
import { actorContext, can, canReadOwner, canWriteOwner, withBrowserWrite } from './core/authorization.mjs';
import { bossBoardPath, bossSalesPath } from './platform/boss-board.mjs';
import { customerTransfers } from './customer-transfers.mjs';
import { createSalesPolicy, governedSales } from './sales-access-policy.mjs';
import { singleReception, receptionState, receptionProtected, protectedReceptionState } from './single-reception.mjs';
import { salesRosterStatus } from './sales-role.mjs';
import { revokeMobilePerson, revokePcMobileSessions } from './modules/auth/mobile-sessions.mjs';
import { customerFlags } from './modules/mobile-api/customer-access.mjs';
import { jsonBody } from './modules/mobile-api/shared.mjs';

const cookieName = 'sales_workbench';
const sessionSeconds = 8 * 60 * 60;
const maxSessionSeconds = 7 * 24 * 60 * 60;
const sessionTouchInterval = 5 * 60 * 1000;
const activeSession = (session, at, limits) => session.until > at && (limits?.[session.key] ?? session.until) > at;
const hash = value => createHash('sha256').update(value).digest('hex');
const noCache = { 'cache-control': 'no-store' };
function teamToken(rawCookie, unique = false) {
  const matches = (rawCookie || '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(cookieName + '='));
  if (unique && matches.length !== 1) return undefined;
  return matches.at(-1)?.slice(cookieName.length + 1);
}
// Mobile verification already checks the live parent. Also bind a desktop
// request to the cookie currently in the browser, without touching the session.
export function matchesDesktopLogin(rawCookie, session) {
  const token = teamToken(rawCookie);
  return session.origin === 'pc' && /^[A-Za-z0-9_-]{32}$/.test(token || '') && hash(token) === session.pcSessionKey;
}

const publicPerson = ({ id, name }) => ({ id, name });

export function createSalesAccounts({ file, storage = workbenchFor(dirname(file)), now = Date.now, office = false, publish, tenantKey, claimDatabase }) {
  const directory = storage.readOnly ? null : createPeople(storage, now, office, publish, tenantKey, claimDatabase);
  const salesPolicy = createSalesPolicy({ storage, directory, office, now,
    mobileCredentialEpoch: id => credentialEpoch(id, { mobile: true }) });
  const records = storage.doc('sales-accounts');
  const sessionLimits = storage.doc('sales-session-limits');
  const memberNames = storage.doc('collector-member-names');
  const memberName = row => row.wecomAccounts?.find(account => account.primary)?.name ||
    memberNames.get(JSON.stringify([row.id, row.wecom_corp_id, row.wecom_user_id]));
  const members = options => directory?.list(options) ?? [];
  function activeSalesMembers(tenant) {
    const people = members().filter(p => p.feishu_tenant === tenant && p.status === 'active' && !p.sales_removed);
    if (!people.length) return [];
    const assigned = storage.read(db => new Map(db.prepare(`SELECT a.person_id,a.roles FROM people_access a
      JOIN people p ON p.id=a.person_id WHERE p.feishu_tenant=?`).all(tenant)
      .map(row => [row.person_id,JSON.parse(row.roles)])));
    return people.filter(p => salesPolicy.resolve(p,assigned.get(p.id)).plugins.sales);
  }
  function accessFor(person) {
    const access = directory.access(person.id);
    return { ...access, roles: salesPolicy.resolve(person, access.roles).roles };
  }
  const rolesFor = person => person ? accessFor(person).roles ?? [person.role] : [];
  const officeRolesFor = (person, config = office, hrRole) => person ?
    salesPolicy.resolve(person, directory.access(person.id).roles, config, hrRole).plugins : {};
  function boardRolesFor(person) {
    const role = officeRolesFor(person).boss;
    return role === 'boss' ? ['boss'] : role === 'hr' ? ['hr_admin'] : [];
  }
  function boardSummaryOnly(person) {
    return Boolean(person?.status === 'active' && person.sales_removed && !person.placeholder && !person.roster_dismissed &&
      person.feishu_tenant && (!tenantKey || tenantKey() === person.feishu_tenant) &&
      (!office?.salesGovernance || governedSales(office, person.feishu_tenant)) &&
      Object.hasOwn(office?.employeeRoles ?? {}, person.id) && office.employeeRoles[person.id]?.boss === 'boss');
  }
  function boardActorFor(session) {
    const role = !session.salesView && session.configuredBoardRole;
    if (role !== 'boss' && role !== 'hr') return null;
    const id = session.person.id;
    const permission = role === 'hr' ? 'hr_admin' : 'boss';
    const person = directory.get(id);
    const summary = role === 'boss' && boardSummaryOnly(person);
    if (!person || person.status !== 'active' || person.feishu_tenant !== session.identity.tenantKey ||
        !boardRolesFor(person).includes(permission)) return null;
    if (role === 'boss' && (person.sales_removed && !summary || session.boardReauthRequired ||
        (session.salesEpoch ?? 0) !== person.sales_epoch)) return null;
    const actor = actorContext(id, permission, () => {
      currentSession(session);
      const current = directory.get(id);
      if (!boardRolesFor(current).includes(permission) || current.feishu_tenant !== session.identity.tenantKey ||
          (role === 'boss' && (person.sales_epoch !== current.sales_epoch || summary !== boardSummaryOnly(current)))) {
        throw new RequestError(403, '看板权限已撤销', { code: 'PLUGIN_DENIED' });
      }
      return id;
    }, { tenantId: session.identity.tenantKey });
    if (!summary) return actor;
    const permissions = Object.freeze(['boss:board', 'sales:board:read']);
    return Object.freeze({ ...actor, boardSummaryOnly: true, permissions,
      scopeOf: permission => permissions.includes(permission) ? actor.scopeOf(permission) : undefined });
  }
  // Keep legacy, never-logged-in roster rows only in an unambiguous single-company installation.
  const localPending = (row, tenant) => !row?.feishu_tenant && !row?.feishu_open_id &&
    (row?.status === 'pending-login' || row?.status === 'dismissed') &&
    !governedSales(office, tenant) && !storage.read(db => db.prepare(
      'SELECT 1 FROM people WHERE feishu_tenant IS NOT NULL AND feishu_tenant<>? LIMIT 1').get(tenant));
  const list = ({ includeCustomers = true, includeDismissed = false, tenantId, includeLegacy = false } = {}) => {
    const counts = includeCustomers ? Map.groupBy(storage.listCustomers().filter(row => tenantId === undefined ||
      row.body.tenantKey == null || row.body.tenantKey === tenantId), row => row.owner_id) : null;
    return members({ includeDismissed }).filter(row => tenantId === undefined || row.feishu_tenant === tenantId ||
      (includeLegacy && localPending(row, tenantId)))
      .map(row => ({ ...publicPerson(row), role: row.role, ...directory.access(row.id), status: salesRosterStatus(row),
      ...(singleReception(office, row) && { receptionState: receptionState(office, row) }),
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

  function readTeamSession(rawCookie, appId, tenantKey) {
    return teamSession(rawCookie, appId, tenantKey, { touch:false });
  }

  function teamSession(rawCookie, appId, tenantKey, { touch = true } = {}) {
    const token = teamToken(rawCookie, !touch);
    if (!directory || !appId || !tenantKey || !/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const key = hash(token);
    const ids = storage.read(db => db.prepare('SELECT person_id FROM sales_session_index WHERE session_key = ?').all(key));
    for (const { person_id: id } of ids) {
      const login = activeTeamLogin(id, key);
      if (!login) continue;
      const { account, session, person, at, limits } = login;
      const { identity } = session;
      if (identity.appId !== appId || identity.tenantKey !== tenantKey) continue;
      if (touch && limits?.[key] > session.until && at + sessionSeconds * 1000 - session.until >= sessionTouchInterval) {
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
      const boardReauthRequired = pluginRoles?.boss === 'boss' &&
        ((session.salesEpoch ?? 0) !== person.sales_epoch || person.sales_removed && !boardSummaryOnly(person));
      if (pluginRoles && salesRevoked) {
        delete pluginRoles.sales;
        if (boardReauthRequired) delete pluginRoles.boss;
        if (['sales_admin','sales_delegate'].includes(pluginRoles.company)) delete pluginRoles.company;
      }
      return { person: publicPerson(person), key, method: session.method, identity, role: person.role,
        salesEpoch: session.salesEpoch ?? 0, salesRevoked,
        ...(boardReauthRequired && { boardReauthRequired: true }),
        ...accessFor(salesRevoked && governedSales(office,tenantKey) ? { ...person, sales_removed:1 } : person), ...(office && { pluginRoles,
          configuredBoardRole: pluginRoles.boss }),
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
    if (!can(actorContext(actor, roles ?? admin.role), permission)) {
      throw new RequestError(403, '请使用管理员账号操作');
    }
    return actor;
  }

  function setSalesView(session, enabled) {
    return transaction(() => {
      const id = requireAdmin(session);
      if (Boolean(session.salesView) === enabled) return;
      revokePcMobileSessions(storage, id, session.key, 'MOBILE_SESSION_VIEW_CHANGED');
      records.update(id, row => ({ ...row, sessions: row.sessions.map(item =>
        item.key === session.key ? { ...item, salesView: enabled } : item) }));
    });
  }

  function manage(session, id, action, value) {
    return transaction(() => {
      const actor = requirePermission(session, ['access', 'role', 'dismiss', 'restore'].includes(action) ? 'roles:manage' : 'people:manage');
      const target = directory.get(id);
      const tenant = directory.get(actor).feishu_tenant;
      if (!target || !tenant || (target.feishu_tenant !== tenant &&
          !(['dismiss','restore'].includes(action) && localPending(target, tenant)))) {
        throw new RequestError(404, '找不到本公司员工');
      }
      if (receptionProtected(office, target) && ['rebind', 'confirm-wecom', 'unbind'].includes(action))
        throw new RequestError(409, '请由本人核验接待号，换号请在员工与权限中处理');
      if (governedSales(office, tenant)) {
        if (['access','role'].includes(action))
          throw new RequestError(403, '请在员工与权限中管理销售资格，不能从销售入口修改跨岗位权限');
      }
      const elevated = rolesFor(target).some(role =>
        ['boss', 'platform_admin', 'hr_admin', 'admin'].includes(role));
      if (elevated) requirePermission(session, 'roles:manage');
      if (action === 'rebind') directory.bind(id, value, { actorId: actor, admin: true });
      else if (action === 'confirm-wecom') {
        if (directory.get(id)?.status !== 'active') throw new RequestError(409, '人员尚未开通或已停用');
        directory.setBindingStatus(id, actor, 'verified', { manual: true });
      }
      else directory.manage(id, actor, action, value);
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

  function credentialEpoch(id, { mobile = false } = {}) {
    if (!directory) return null;
    return storage.read(db => db.prepare(`SELECT coalesce((SELECT max(id) FROM people_events
      WHERE person_id = p.id AND json_extract(detail, '$.credentialsRevoked') = 1
        AND (? = 0 OR json_extract(detail, '$.mobileBindingOnly') IS NOT 1)), 0) AS epoch
      FROM people p WHERE p.id = ? AND p.status = 'active'`).get(Number(mobile), id)?.epoch ?? null);
  }
  const loginWatermark = () => directory && storage.read(db =>
    db.prepare('SELECT coalesce(max(id), 0) AS epoch FROM people_events').get().epoch);

  return { claimDatabase, list, members, localPending, activeSalesMembers, rolesFor, officeRolesFor, boardRolesFor, boardActorFor, boardSummaryOnly, setTeamOwner, teamSession, readTeamSession, activeTeamLogin, loginCompanyFeishu, identifyCompanyFeishu, linkWeCom, manage,
    singleReception: person => singleReception(office, person), receptionState: person => receptionState(office, person),
    protectedReception: person => receptionProtected(office, person),
    protectedReceptionState: person => protectedReceptionState(office, person),
    salesPolicy, governed: tenant => governedSales(office, tenant), salesPerson: session => session.person, mappedMembers: () => members().map(publicPerson), memberName,
    logout, directory, requireAdmin, requirePermission, currentSession, currentSalesSession, credentialEpoch, loginWatermark, setSalesView };
}

export function createSalesTeam({ accounts, issuePcSession, customersFor, leadsFor, ownedLeadsFor = leadsFor, customerById, daily, chatWorkspace, feishuLogin, companyIdentity,
  wecomLogin, masterConfigured = false, aiTableOnly = () => false, secure = false, notificationStatus, transcriptionAvailable,
  readOnlyResponse, transferCustomer, notifySettings, businessLines, r4,
  enableSalesView = false, followup, knowledge, recordings, bossBoard, timezone }) {
  const json = (value, status = 200) => reply(status, value);
  return async request => {
    const url = new URL(request.url);
    const endpoint = url.pathname.split('/').at(-1);
    const detailRequest = endpoint === 'customers' && request.method === 'GET' && url.searchParams.has('id');
    const missingCustomer = () => json({ error: '找不到该客户', code: 'CUSTOMER_NOT_FOUND' }, 404);
    const host = request.headers.get('host') || url.host;
    const origin = request.headers.get('origin');
    if (host !== url.host || (origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return json({ error: '请在当前工作台内操作', ...(r4 && isR4Endpoint(endpoint) && { code: 'ORIGIN_DENIED' }) }, 403);
    }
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
      return json(issuePcSession(signedIn, teamToken(request.headers.get('cookie'))));
    }
    const canSwitchView = enableSalesView && (signedIn.roles ?? [signedIn.role]).includes('admin');
    const salesView = canSwitchView && signedIn.salesView === true;
    const session = salesView ? { ...signedIn, role: 'sales', ...(signedIn.roles && { roles: ['sales'] }), configuredBoardRole: null } : signedIn;
    const actor = actorContext(session.person.id, salesView ? 'sales' : session.roles ?? session.role,
      () => accounts.currentSession?.(signedIn), {
        teamIds: session.teamIds, teamsFor: id => accounts.directory?.access(id).teamIds ?? [],
        tenantId: session.identity?.tenantKey,
      });
    const boardActor = accounts.boardActorFor?.(session);
    const hasBoard = Boolean(boardActor);
    if (bossBoard && ([bossBoardPath, bossSalesPath].includes(url.pathname) ||
        ['boss-board', 'boss-board-sales'].includes(endpoint))) {
      if (!hasBoard || ([bossSalesPath, '/sales/team-api/boss-board-sales'].includes(url.pathname) &&
          !can(boardActor, 'sales:board:read'))) return json({ error: '没有看板权限', code: 'PLUGIN_DENIED' }, 403);
      return bossBoard(request, boardActor);
    }
    if (endpoint === 'boss-radar' && r4) {
      if (boardActor?.boardSummaryOnly || !can(boardActor, 'sales:board:read')) return json({ error: '需要老板看板权限', code: 'BOSS_BOARD_REQUIRED' }, 403);
      return r4.handle(endpoint, request, { ...session, actor: boardActor });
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
    const reception = accounts.receptionState?.(accounts.directory.get(session.person.id));
    if (session.pluginRoles && !session.pluginRoles.sales) {
      // 旧入口仍允许公司管理员与老板执行其既有的后台操作，客资读取始终受销售岗位控制。
      const management = ['people', 'notify-settings', 'notification-status', 'setup', 'team-login', 'session-info'];
      if (!(endpoint === 'people' && can(actor, 'hr:people:read')) && !(management.includes(endpoint) && (session.pluginRoles.company === 'admin' || session.pluginRoles.boss))) {
        return json({ error: '你没有销售岗位权限，请联系管理员', code: 'PLUGIN_DENIED' }, 403);
      }
    }
    const assertCurrent = () => {
      return accounts.currentSalesSession ? accounts.currentSalesSession(signedIn) : actor.assertCurrent();
    };
    const customers = customersFor?.(actor);
    const businessActor = Object.freeze({ ...actor, assertCurrent, ...(customers && { customers }) });
    const business = async operation => {
      assertCurrent();
      const result = await withBrowserWrite(businessActor, operation);
      assertCurrent();
      return result;
    };
    if (endpoint === 'wecom-status' && request.method === 'GET' && setup) {
      return json({ ...setup, ...(session.roles && { salesAccess: can(actor, 'customers:read') }),
        ...(hasBoard && { bossBoard: true }),
        wecomOptional: true });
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
      const peopleView = () => ({ people: accounts.list({ includeCustomers, tenantId: actor.tenantId,
        includeDismissed: can(actor, 'roles:manage'), includeLegacy: true })
        .map(person => businessLines ? { ...person, businessLine: businessLines.lineOf(person.id) } : person),
      rolesEditable: can(actor, 'roles:manage') && !accounts.governed?.(actor.tenantId), linesEditable });
      if (request.method === 'GET') return json(peopleView());
      const rejected = readOnlyResponse?.(request);
      if (rejected) return rejected;
      const body = await request.json();
      if (body.action === 'transfer' || body.action === 'transfer-all') {
        if (!includeCustomers) return json({ error: '无权转交客户' }, 403);
        transferCustomer({ ...session, customers }, body);
      } else if (body.action === 'business-line') {
        if (!linesEditable) return json({ error: '只有超级管理员能设置业务线' }, 403);
        accounts.requirePermission(session, 'settings:manage');
        if (!accounts.list({ includeCustomers: false, tenantId: actor.tenantId }).some(person => person.id === body.id)) return json({ error: '找不到这位人员' }, 404);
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
      if (!canManage) return json({ error: '请使用管理员账号操作' }, 403);
      const body = await request.json();
      accounts.requirePermission(session, settingsPermission);
      if (Object.keys(body || {}).some(key => ['botMode', 'botAiMode', 'botOpenId', 'botAllowDm', 'botRequireGlobalConfirmation'].includes(key))) {
        accounts.requirePermission(session, 'bot:mute:global');
      }
      return readOnlyResponse?.(request) || json(await notifySettings.handle(body, session.person.id));
    }
    if (endpoint === 'followup-settings' && followup) {
      if (!can(actor, 'settings:manage')) return json({ error: '请使用管理员账号操作' }, 403);
      accounts.requirePermission(session, 'settings:manage');
      return readOnlyResponse?.(request) || business(() => followup.configuration(request, businessActor));
    }
    if (endpoint === 'customers' && request.method === 'GET' && !detailRequest && url.searchParams.get('view') === 'bootstrap') {
      const manager = actor.dataScope !== 'SELF';
      const salesAccess = can(actor, 'customers:read');
      const boardOnly = hasBoard && !salesAccess;
      const uploadDaily = Boolean(salesAccess && canWriteOwner(actor, session.person.id));
      const settingsAdmin = can(actor, 'settings:manage');
      const role = salesAccess ? manager ? 'owner' : session.role : settingsAdmin ? 'admin' : session.role;
      return json({ ...r4?.sessionInfo(role), capabilities: salesCapabilities(actor, session.pluginRoles),
        ...(salesAccess && reception && reception !== 'disabled' && { receptionState: reception }),
        bootstrap: true, boardOnly, wecomOptional: true, wecomSetup: setup,
        wecomBindingStatus: setup?.bindingStatus, wecomMessage: setup?.message,
        person: { ...session.person, role, feishuBound: true, capabilities: { viewTeam: Boolean(salesAccess && manager), uploadDaily } },
        ...(canSwitchView && { viewMode: salesView ? 'sales' : 'admin' }),
        ...(session.roles && { role: salesAccess ? manager ? 'manager' : 'sales' : role }),
        salesAccess, settingsAdmin, peopleAdmin: can(actor, 'people:manage'), bossBoard: hasBoard,
        qualityReview: can(actor, 'quality:review'), businessTimezone: timezone?.(),
        transcriptionAvailable, customerMaster: { aiTableOnly: salesAccess && aiTableOnly(), configured: Boolean(salesAccess &&
          (typeof masterConfigured === 'function' ? masterConfigured() : masterConfigured)) } });
    }
    const boardOnly = endpoint === 'customers' && !detailRequest && url.searchParams.get('view') === 'board';
    if (boardOnly && !hasBoard) return json({ error: '没有看板权限', code: 'PLUGIN_DENIED' }, 403);
    if (endpoint === 'customers' && request.method === 'GET' && (boardOnly || session.roles && !can(actor, 'customers:read'))) {
      if (detailRequest) return missingCustomer();
      const role = can(actor, 'settings:manage') ? 'admin' : session.role;
      return json({ ...r4?.sessionInfo(role), capabilities: salesCapabilities(actor, session.pluginRoles),
        person: { ...session.person, role, feishuBound: true,
        capabilities: { viewTeam: false, uploadDaily: false } }, peopleAdmin: can(actor, 'people:manage'),
        settingsAdmin: can(actor, 'settings:manage'), salesAccess: false, businessTimezone: timezone?.(),
        ...(hasBoard && { bossBoard: true }),
        ...(can(actor, 'quality:review') && { qualityReview: true }),
        leads: [], customerMaster: { configured: false } });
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
    if (accounts.directory && setup?.bindingStatus !== 'verified' && endpoint === 'wecom-connection') {
      return setup?.bindingStatus === 'mismatch'
        ? json({ error: setup.message, code: 'WECOM_VERIFICATION_REQUIRED' }, 403) : bindingRequired();
    }
    const person = accounts.salesPerson(session, setup?.linked);
    if (session.role === 'sales' && person.id === 'manager') return json({ error: '销售账号身份无效' }, 403);
    if (endpoint === 'knowledge' && knowledge) {
      if (request.method !== 'GET') return json({ error: '操作方式不支持' }, 405);
      if (!can(actor, 'knowledge:read')) return json({ error: '当前账号没有知识库权限' }, 403);
      return business(() => knowledge(businessActor));
    }
    if (endpoint === 'customers' && request.method === 'GET') {
      if (detailRequest) {
        const id = url.searchParams.get('id');
        const lead = customerById ? customerById(id, businessActor) : leadsFor(businessActor).find(item => item.id === id);
        if (!lead || (!customers && !canReadOwner(actor, lead.owner?.id))) return missingCustomer();
        return json({ lead: customers ? { ...lead, ...customers.audit(lead) } : lead });
      }
      // 被老板移交走的客户：原来的销售还能看到转给了谁、以前聊到哪
      const transferredAwayFrom = id => (ownedLeadsFor?.(businessActor) || []).flatMap(lead => {
        if (!id || lead.owner?.id === id || (customers && !customers.access(lead))) return [];
        const last = customerTransfers(lead).filter(row => row.from?.id === id).at(-1);
        if (!last) return [];
        let messages = [];
        try {
          // 交接后上传的截图即使标注了更早的时间，也不能向原负责人展示。
          const cutoff = Date.parse(last.at);
          messages = (chatWorkspace?.readMessages?.(lead, undefined, false, cutoff) || [])
            .filter(row => !row.observedAt || Date.parse(row.observedAt) <= cutoff).slice(-6);
        } catch { messages = []; }
        return [{ id: lead.id, name: lead.name, at: last.at, to: last.to?.name || '', via: last.via,
          messages: messages.filter(row => Date.parse(row.at) <= Date.parse(last.at))
            .map(row => ({ direction: row.direction, text: String(row.text || '').slice(0, 140), at: row.at })) }];
      }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const leads = url.searchParams.get('view') === 'list' ? leadsFor(businessActor, { compact: true }) : leadsFor(businessActor);
      const capabilities = { viewTeam: manager, uploadDaily: canWriteOwner(actor, person.id) };
      return json({ ...r4?.sessionInfo(session.role === 'owner' ? 'admin' : session.role),
        capabilities: salesCapabilities(actor, session.pluginRoles),
        ...(setup?.linked && { wecomBindingStatus: setup.bindingStatus }),
        ...(reception && reception !== 'disabled' && { receptionState: reception }),
        ...(canSwitchView && { viewMode: salesView ? 'sales' : 'admin' }),
        person: { ...person, role: manager ? 'owner' : session.role, feishuBound: true, capabilities },
        businessTimezone: timezone?.(),
        ...(can(actor, 'people:manage') ? { peopleAdmin: true } : {}),
        ...(hasBoard && { bossBoard: true }),
        ...(can(actor, 'quality:review') && { qualityReview: true }),
        ...(session.roles && { role: manager ? 'manager' : 'sales', settingsAdmin: can(actor, 'settings:manage'), salesAccess: true }),
        leads: customers ? leads.map(lead => ({ ...lead, ...customerFlags(customers.requireCustomer(lead)) })) : leads,
        transferredAway: manager ? [] : transferredAwayFrom(person.id),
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
    if (endpoint === 'notification-status' && request.method === 'GET' && notificationStatus) {
      return can(actor, 'notifications:read') ? business(async () => json(await notificationStatus()))
        : json({ error: '请使用老板账号查看通知台账' }, 403);
    }
    return json({ error: '找不到此操作' }, 404);
  };
}
