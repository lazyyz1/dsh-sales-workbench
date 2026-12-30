import { assertBindingAvailable, supersedeClaims } from './core/wecom-claim-orders.mjs';
import { endReservations, supersedeReassignments } from './wecom-takeovers.mjs';
import { createRevocationService } from './core/revocation.mjs';
import { enqueueDeparture } from './core/external-grants.mjs';
import { revokeMobilePerson } from './modules/auth/mobile-sessions.mjs';
import { createEmployeeAccounts, ensureEmployeeAccounts, publicAccount } from './employee-wecom-accounts.mjs';
import { receptionProtected } from './single-reception.mjs';
import { randomUUID } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';
import { weComOwnerId } from './sales-wecom-login.mjs';
import { roleBindings } from './platform/authorization.mjs';
import { createSalesRoleService, migrateSalesStatus } from './sales-role.mjs';
import { ensureFeishuKeys, feishuKeys, feishuOpenTable, feishuProvider, lookupFeishu, writeFeishuKey } from './platform/identity.mjs';

export const newPersonId = () => 'P-' + randomUUID();
export const legacyPersonId = /^(?:feishu-[a-f0-9]{32}|wecom-[a-f0-9]{24})$/;
export const peopleMigration = 'people-v1';

export function ensurePeopleSchema(db) {
  const peopleTable = `CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY CHECK (id GLOB 'P-*'), name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'sales', 'manager')),
    status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'pending-login')),
    feishu_tenant TEXT, feishu_app_id TEXT, feishu_open_id TEXT, feishu_union_id TEXT, feishu_user_id TEXT,
    wecom_corp_id TEXT, wecom_user_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    wecom_binding_status TEXT CHECK (wecom_binding_status IN ('pending-verify', 'verified', 'mismatch')),
    UNIQUE (wecom_corp_id, wecom_user_id),
    CHECK ((wecom_corp_id IS NULL) = (wecom_user_id IS NULL)),
    CHECK ((feishu_tenant IS NULL) = (feishu_open_id IS NULL)),
    CHECK ((feishu_app_id IS NULL) = (feishu_open_id IS NULL))
  )`;
  db.exec(`${peopleTable};
  CREATE TABLE IF NOT EXISTS people_aliases (
    legacy_id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id)
  );
  CREATE INDEX IF NOT EXISTS people_alias_person ON people_aliases (person_id);
  ${feishuOpenTable.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS')};
  CREATE TABLE IF NOT EXISTS people_events (
    id INTEGER PRIMARY KEY, person_id TEXT NOT NULL, actor_id TEXT,
    type TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL CHECK (json_valid(detail))
  );`);
  const columns = new Set(db.prepare('PRAGMA table_info(people)').all().map(row => row.name));
  for (const field of ['feishu_union_id', 'feishu_user_id']) {
    if (!columns.has(field)) db.exec('ALTER TABLE people ADD COLUMN ' + field + ' TEXT');
  }
  if (!columns.has('wecom_binding_status')) db.exec(`ALTER TABLE people ADD COLUMN wecom_binding_status TEXT
    CHECK (wecom_binding_status IN ('pending-verify', 'verified', 'mismatch'))`);
  ensureFeishuKeys(db, peopleTable);
  if (!columns.has('roster_dismissed')) db.exec(`ALTER TABLE people ADD COLUMN roster_dismissed
    INTEGER NOT NULL DEFAULT 0 CHECK (roster_dismissed IN (0, 1))`);
  db.exec(`CREATE TABLE IF NOT EXISTS people_access (
    person_id TEXT PRIMARY KEY REFERENCES people(id), roles TEXT NOT NULL CHECK (json_valid(roles)),
    teams TEXT NOT NULL CHECK (json_valid(teams))
  )`);
  ensureEmployeeAccounts(db);
  migrateSalesStatus(db);
}

export const wecomMismatchMessage = '你选的企微账号和电脑上登录的不一致';
export const wecomBindingStatus = person => person?.wecom_user_id ? person.wecom_binding_status || 'verified' : 'todo';

export function auditPerson(db, personId, actorId, type, at, detail = {}) {
  db.prepare('INSERT INTO people_events (person_id, actor_id, type, at, detail) VALUES (?, ?, ?, ?, ?)')
    .run(personId, actorId, type, at, JSON.stringify(detail));
}

export function hasFeishuMigration(db, personId, { appId, tenantKey, openId }) {
  return Boolean(db.prepare(`SELECT 1 FROM people_events WHERE person_id = ? AND type = 'feishu-app-migrate'
    AND json_extract(detail, '$.appId') = ? AND json_extract(detail, '$.tenantKey') = ?
    AND json_extract(detail, '$.openId') = ?`).get(personId, appId, tenantKey, openId));
}

function keepFeishuIdentifiers(db, id, { unionId, userId }, at) {
  const union = /^on_[A-Za-z0-9_-]{1,125}$/.test(unionId || '') ? unionId : null;
  const user = /^[A-Za-z0-9_.@-]{1,128}$/.test(userId || '') ? userId : null;
  if (union || user) db.prepare(`UPDATE people SET feishu_union_id = coalesce(feishu_union_id, ?),
    feishu_user_id = coalesce(feishu_user_id, ?), updated_at = ? WHERE id = ?`).run(union, user, at, id);
}

export function attachFeishu(db, id, identity, at) {
  const { openId, appId, tenantKey } = identity;
  for (const key of feishuKeys(identity)) writeFeishuKey(db, key, id);
  db.prepare(`UPDATE people SET feishu_tenant = coalesce(feishu_tenant, ?), feishu_app_id = coalesce(feishu_app_id, ?),
    feishu_open_id = coalesce(feishu_open_id, ?), updated_at = ? WHERE id = ?`).run(tenantKey, appId, openId, at, id);
  keepFeishuIdentifiers(db, id, identity, at);
}

export function insertPerson(db, { id = newPersonId(), name, status = 'active', role = 'sales', corpId = null, userId = null }, at) {
  db.prepare(`INSERT INTO people (id, name, role, status, wecom_corp_id, wecom_user_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, name, role, status, corpId, userId, at, at);
  return id;
}

export function createPeople(storage, now = Date.now, office, publish, tenantKey, claimDatabase) {
  const revocation = createRevocationService(storage, now, auditPerson);
  const at = () => new Date(now()).toISOString();
  // 名单状态与任职状态独立。移出期间收到的企微离职事件，在恢复名单时仍然有效。
  const accounts = createEmployeeAccounts({ storage, now, get, tenantKey, claimDatabase, office, audit: auditPerson,
    canReceive: person => Boolean(salesRole.activeRole(person)),
    isSalesAdmin: person => salesRole.activeRole(person) === 'admin',
    legacyOwner: (corpId, userId) => resolvePerson({ legacyOwnerId: weComOwnerId(corpId, userId) }) });
  function rosterPerson(row, groupedAccounts) {
    if (!row) return row;
    const wecomAccounts = groupedAccounts ? (groupedAccounts.get(row.id) || []).map(publicAccount) : accounts.wecomAccounts(row.id);
    const primary = wecomAccounts[0];
    return { ...row, status: row.placeholder ? 'placeholder' : row.roster_dismissed ? 'dismissed' : row.status,
      salesStatus: row.sales_removed ? 'removed' : 'active', wecomAccounts,
      wecom_corp_id: primary?.corpId ?? null, wecom_user_id: primary?.userId ?? null,
      wecom_binding_status: primary?.bindingStatus ?? null };
  }
  function get(id) { return storage.read(db => rosterPerson(db.prepare('SELECT * FROM people WHERE id = ?').get(id))); }
  const list = ({ includeDismissed = false, includePlaceholders = false } = {}) => storage.read(db => {
    const grouped = Map.groupBy(db.prepare("SELECT * FROM employee_wecom_accounts WHERE status='active' ORDER BY is_primary DESC,id DESC")
      .all(), account => account.employee_id);
    return db.prepare('SELECT * FROM people WHERE (placeholder=0 OR ?) AND (roster_dismissed=0 OR ?) ORDER BY rowid')
      .all(Number(includePlaceholders), Number(includeDismissed)).map(row => rosterPerson(row, grouped));
  });
  const access = id => storage.read(db => {
    const row = db.prepare('SELECT roles, teams FROM people_access WHERE person_id = ?').get(id);
    return row ? { roles: JSON.parse(row.roles), teamIds: JSON.parse(row.teams) } : { roles: null, teamIds: [] };
  });
  const salesRole = createSalesRoleService({ storage, now, accounts, directory: { get, list, access }, office, audit: auditPerson, publish });
  const resolvePerson = ({ feishuOpenId, feishuUnionId, feishuUserId, feishuAppId, feishuTenant, providerId, wecomUserId, wecomCorpId, legacyOwnerId }) =>
    rosterPerson(storage.read(db => {
      if (feishuTenant && feishuUserId) return db.prepare(`SELECT p.* FROM people p JOIN people_feishu_user f ON f.person_id=p.id
        WHERE f.tenant=? AND f.user_id=?`).get(feishuTenant, feishuUserId);
      if (feishuOpenId) {
        const rows = db.prepare(`SELECT p.* FROM people p JOIN people_feishu f ON f.person_id = p.id
          WHERE f.open_id = ? AND (? IS NULL OR f.app_id = ?) AND (? IS NULL OR f.tenant = ?)`)
          .all(feishuOpenId, feishuAppId ?? null, feishuAppId ?? null, feishuTenant ?? null, feishuTenant ?? null);
        return rows.length === 1 ? rows[0] : undefined;
      }
      if ((providerId || feishuTenant) && feishuUnionId) return get(lookupFeishu(db,
        ['people_feishu_union', ['provider_id', 'union_id'], [feishuProvider(feishuTenant, providerId), feishuUnionId]]) ?? '');
      if (wecomUserId) {
        const rows = db.prepare(`SELECT p.* FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
          WHERE a.user_id=? AND (? IS NULL OR a.corp_id=?) AND a.status='active' AND p.status='active'`)
          .all(wecomUserId, wecomCorpId ?? null, wecomCorpId ?? null);
        return rows.length === 1 ? rows[0] : undefined;
      }
      if (legacyOwnerId) return db.prepare(`SELECT p.* FROM people p LEFT JOIN people_aliases a ON a.person_id = p.id
        WHERE p.id = ? OR a.legacy_id = ? LIMIT 1`).get(legacyOwnerId, legacyOwnerId);
    }));

  function feishuOpenIdFor(id, app, tenant) {
    return storage.read(db => db.prepare('SELECT open_id FROM people_feishu WHERE person_id = ? AND app_id = ? AND tenant = ?')
      .get(id, app, tenant)?.open_id);
  }
  function feishuUnionIdFor(id, tenant, providerId) {
    return storage.read(db => db.prepare('SELECT union_id FROM people_feishu_union WHERE person_id = ? AND provider_id = ? ORDER BY rowid LIMIT 1')
      .get(id, feishuProvider(tenant, providerId))?.union_id);
  }

  function login(identity, legacyIdentity, { unassigned = false, existingOnly = false } = {}) {
    return storage.transaction(() => storage.read(db => {
      const time = at();
      const keys = feishuKeys(identity);
      const open = lookupFeishu(db, keys[0]);
      const candidates = new Set(keys.map(key => lookupFeishu(db, key)).filter(Boolean));
      if (!identity.providerId && identity.unionId && identity.unionId === legacyIdentity?.unionId) {
        const prior = resolvePerson({ feishuOpenId: legacyIdentity.openId, feishuAppId: legacyIdentity.appId, feishuTenant: identity.tenantKey });
        if (prior) candidates.add(prior.id);
      }
      if (candidates.size > 1) return null;
      const linked = [...candidates][0];
      if (existingOnly && !linked) return null;
      const legacy = linked && get(linked);
      const activate = open && legacy?.status === 'pending-login' && hasFeishuMigration(db, legacy.id, identity);
      const changedUser = identity.userId && legacy?.feishu_user_id && identity.userId !== legacy.feishu_user_id;
      if (legacy && (changedUser || (legacy.status !== 'active' && !activate) || legacy.feishu_tenant !== identity.tenantKey ||
          (!open && feishuOpenIdFor(legacy.id, identity.appId, identity.tenantKey)))) return null;
      const id = legacy?.id || insertPerson(db, { name: identity.name }, time);
      if (!legacy && unassigned) db.prepare("INSERT INTO people_access VALUES (?, '[]', '[]')").run(id);
      attachFeishu(db, id, identity, time);
      if (activate) db.prepare("UPDATE people SET status = 'active' WHERE id = ?").run(id);
      if (activate || !open) auditPerson(db, id, id, legacy ? 'feishu-link' : 'open', time);
      return get(id);
    }));
  }

  function requireLegacyBinding(person) {
    if (receptionProtected(office, person)) throw new RequestError(403, '请由员工本人核验接待号，旧版操作已停用');
  }

  function bind(id, identity, { actorId = id, admin = false, bindingStatus = 'verified' } = {}) {
    if (!admin) return accounts.add(id, identity, { actorId, bindingStatus });
    // 旧人员管理的换绑会替换主账号，新版指派则保留其他账号。
    return storage.transaction(() => {
      const current = get(id);
      if (current?.status !== 'active') throw new RequestError(409, '人员已停用或不在名单');
      requireLegacyBinding(current);
      storage.read(db => assertBindingAvailable(db,id,identity,now()));
      revocation.revoke(current, actorId, 'rebind', identity, db => {
        accounts.releasePrimary(db, id, '管理员换绑');
        accounts.add(id, identity, { admin: true, actorId, bindingStatus });
        accounts.primaryWecom(id, identity.userId, identity.corpId);
      }, current.wecomAccounts[0]);
      return id;
    });
  }

  function setBindingStatus(id, actorId, status, detail = {}) {
    const time = at();
    storage.transaction(() => storage.read(db => {
      const person = get(id);
      if (status === 'verified') requireLegacyBinding(person);
      const account = detail.userId ? person?.wecomAccounts.find(row => row.userId === detail.userId && row.corpId === detail.corpId) : person?.wecomAccounts[0];
      if (!account) throw new RequestError(409, '请先绑定企业微信');
      if (account.bindingStatus === status) return;
      const changed = db.prepare("UPDATE employee_wecom_accounts SET binding_status = ? WHERE employee_id = ? AND corp_id = ? AND user_id = ? AND status = 'active' RETURNING id")
        .get(status, id, account.corpId, account.userId);
      if (status !== 'verified') revokeMobilePerson(storage, id, { bindingId: changed.id });
      if (status === 'verified') {
        if (!person.wecomAccounts.some(row => row.primary && row.bindingStatus === 'verified')) {
          accounts.primaryWecom(id, account.userId, account.corpId);
        }
        accounts.clearEmptyQueue(db, account.corpId, account.userId);
      }
      auditPerson(db, id, actorId, 'wecom-' + status, time, { previous: account.bindingStatus, ...detail });
    }));
  }

  function releaseUnverifiedBinding(person) {
    return storage.transaction(() => storage.read(db => {
      requireLegacyBinding(get(person.id));
      const detail = { corpId: person.wecom_corp_id, userId: person.wecom_user_id };
      const release = () => accounts.releaseUnverified(db, person.id, detail.corpId, detail.userId);
      if (accounts.wecomAccounts(person.id).length === 1) {
        revocation.revoke(person, person.id, 'wecom-reselect', detail, release);
      } else {
        release();
        auditPerson(db, person.id, person.id, 'wecom-reselect', at(), detail);
      }
      return person.id;
    }));
  }

  function offboard(id, actorId, type, detail = {}) {
    return storage.transaction(() => {
      const person = get(id);
      if (!person) throw new RequestError(404, '找不到该人员');
      if (type !== 'offboarding-revoke' || !['feishu-event', 'feishu-reconcile'].includes(detail.source)) {
        throw new RequestError(403, '公司离职需经飞书通讯录确认');
      }
      revocation.revoke(person, actorId, type, detail, (db, time) => {
        storage.doc('office-sales-managers').delete(id);
        storage.doc('office-sales-grants').delete(id);
        supersedeClaims(storage,now(),order => order.employeeId === id || order.authorizedBy === id);
        supersedeReassignments(storage,now(),o => [o.fromEmployeeId,o.toEmployeeId,o.authorizedBy].includes(id));
        accounts.releaseAll(db, id, '员工离职');
        enqueueDeparture(db, person, time);
        db.prepare("UPDATE people SET status = 'disabled', company_departure_source=?, updated_at = ? WHERE id = ?").run(detail.source, time, id);
      });
    });
  }

  function manage(id, actorId, action, value) {
    return storage.transaction(() => storage.read(db => {
      const current = get(id);
      if (!current) throw new RequestError(404, '找不到该人员');
      const time = at();
      if (current.status === 'dismissed' && action !== 'restore') throw new RequestError(409, '请先恢复该人员的销售名单资格');
      if (action === 'disable') {
        if (current.status === 'disabled') return;
        supersedeReassignments(storage,now(),o => [o.fromEmployeeId,o.toEmployeeId,o.authorizedBy].includes(id));
        return salesRole.remove(db, current, actorId, time);
      }
      if (action === 'dismiss' || action === 'restore') {
        const dismiss = action === 'dismiss';
        if (dismiss && (current.feishu_open_id || current.status !== 'pending-login')) {
          throw new RequestError(409, '仅可移出从未登录的待开通人员');
        }
        if (!dismiss && current.status !== 'dismissed') throw new RequestError(409, '仅可恢复已移出的人员');
        db.prepare('UPDATE people SET roster_dismissed = ?, updated_at = ? WHERE id = ?').run(Number(dismiss), time, id);
        auditPerson(db, id, actorId, action, time, { corpId: current.wecom_corp_id, userId: current.wecom_user_id });
        return;
      }
      // 权限只分三种：超级管理员（可以有多位，由现任超级管理员指定）、主管、销售；最后一位超级管理员不能被降级
      if (action === 'access') throw new RequestError(400, '角色只分超级管理员、主管、销售，请直接选主管或销售');
      if (action === 'role' && ['sales', 'manager', 'admin'].includes(value)) {
        if (value !== 'admin') revocation.protectAdmin(db, current);
        if (!current.feishu_open_id) throw new RequestError(409, '请等待该人员完成首次登录');
        const change = () => {
          db.prepare('DELETE FROM people_access WHERE person_id = ?').run(id);
          db.prepare('UPDATE people SET role = ?, updated_at = ? WHERE id = ?').run(value, time, id);
        };
        const detail = { from: current.role, to: value };
        if (access(id).roles) revocation.revoke(current, actorId, 'role', detail, change);
        else {
          change();
          if (current.role !== value) revokeMobilePerson(storage, id);
          auditPerson(db, id, actorId, 'role', time, detail);
        }
      } else if (action === 'access') {
        const { roles, teamIds } = value ?? {};
        if (!Array.isArray(roles) || !roles.length || roles.some(role => !Object.hasOwn(roleBindings, role)) ||
            !Array.isArray(teamIds) || teamIds.length > 100 || teamIds.some(team => typeof team !== 'string' || !/^[\w-]{1,64}$/.test(team))) {
          throw new RequestError(400, '请选择有效角色和团队');
        }
        if (!current.feishu_open_id) throw new RequestError(409, '请等待该人员首次登录飞书');
        revocation.protectAdmin(db, current, roles);
        revocation.revoke(current, actorId, 'access', { previous: access(id), roles, teamIds }, () => {
          db.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)')
            .run(id, JSON.stringify([...new Set(roles)]), JSON.stringify([...new Set(teamIds)]));
        });
      } else if (action === 'enable') {
        if (current.status === 'disabled') throw new RequestError(409, '飞书已确认员工离职，不能通过销售岗位恢复公司身份');
        if (!current.sales_removed || !current.feishu_open_id) throw new RequestError(409, '仅可恢复已移出销售岗位的员工');
        db.prepare('UPDATE people SET sales_removed=0, sales_epoch=sales_epoch+1, updated_at=? WHERE id=?').run(time, id);
        storage.doc('sales-role-handoffs').delete(id);
        auditPerson(db, id, actorId, 'sales-enable', time);
      } else if (action === 'unbind') {
        requireLegacyBinding(current);
        revocation.revoke(current, actorId, 'unbind', { corpId: current.wecom_corp_id, userId: current.wecom_user_id }, () => {
          accounts.releasePrimary(db, id, '管理员解绑');
        }, current.wecomAccounts[0]);
      } else throw new RequestError(400, '人员操作有误');
    }));
  }
  const { wecomAccounts, bindingOwner, forWeCom, leadOwner, primaryWecom, unbindWecom, unclaimed, assignUnclaimed,
    ignoreUnclaimed, restoreUnclaimed, removeDirectoryAccount } = accounts;
  function restoreEmployment(id, source) {
    if (!['feishu-event','feishu-reconcile'].includes(source)) throw new RequestError(403, '公司复职需经飞书确认');
    return storage.transaction(() => storage.read(db => {
      const person = get(id);
      if (person?.status !== 'disabled' || !person.company_departure_source) return;
      endReservations(storage,id);
      storage.doc('office-sales-grants').delete(id);
      if (storage.doc('office-sales-exceptions').get(id)?.action === 'grant')
        storage.doc('office-sales-exceptions').delete(id);
      db.prepare("UPDATE people SET status='active', company_departure_source=NULL, updated_at=? WHERE id=?").run(at(), id);
      auditPerson(db, id, null, 'enable', at(), { source });
    }));
  }
  return { get, list, access, resolvePerson, bindingOwner, feishuOpenIdFor, feishuUnionIdFor, leadOwner,
    forWeCom, login, bind, manage, offboard, restoreEmployment, retrySalesHandoffs: salesRole.retry, removeDirectoryAccount, setBindingStatus, releaseUnverifiedBinding, wecomAccounts,
    receptionRevision: accounts.receptionRevision, previewReception: accounts.previewReception,
    confirmReception: accounts.confirmReception, retireBinding: accounts.retireBinding, reassignBinding: accounts.reassignBinding,
    primaryWecom, unbindWecom, unclaimed, pendingClaimChecks: accounts.pendingClaimChecks, previewClaim: accounts.previewClaim, assignUnclaimed, ignoreUnclaimed, restoreUnclaimed };
}
