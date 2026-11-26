import { createRevocationService } from './core/revocation.mjs';
import { randomUUID } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';
import { weComOwnerId } from './sales-wecom-login.mjs';

export const newPersonId = () => 'P-' + randomUUID();
export const legacyPersonId = /^(?:feishu-[a-f0-9]{32}|wecom-[a-f0-9]{24})$/;
export const peopleMigration = 'people-v1';

export function ensurePeopleSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY CHECK (id GLOB 'P-*'), name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'sales', 'manager')),
    status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'pending-login')),
    feishu_tenant TEXT, feishu_app_id TEXT, feishu_open_id TEXT UNIQUE, feishu_union_id TEXT, feishu_user_id TEXT,
    wecom_corp_id TEXT, wecom_user_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (wecom_corp_id, wecom_user_id),
    CHECK ((wecom_corp_id IS NULL) = (wecom_user_id IS NULL)),
    CHECK ((feishu_tenant IS NULL) = (feishu_open_id IS NULL)),
    CHECK ((feishu_app_id IS NULL) = (feishu_open_id IS NULL))
  );
  CREATE TABLE IF NOT EXISTS people_aliases (
    legacy_id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id)
  );
  CREATE INDEX IF NOT EXISTS people_alias_person ON people_aliases (person_id);
  CREATE TABLE IF NOT EXISTS people_feishu (
    open_id TEXT PRIMARY KEY, tenant TEXT NOT NULL, app_id TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id), UNIQUE (person_id, app_id)
  );
  CREATE TABLE IF NOT EXISTS people_events (
    id INTEGER PRIMARY KEY, person_id TEXT NOT NULL, actor_id TEXT,
    type TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL CHECK (json_valid(detail))
  );`);
  const columns = new Set(db.prepare('PRAGMA table_info(people)').all().map(row => row.name));
  for (const field of ['feishu_union_id', 'feishu_user_id']) {
    if (!columns.has(field)) db.exec('ALTER TABLE people ADD COLUMN ' + field + ' TEXT');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS people_${field} ON people (feishu_tenant, ${field})`);
  }
  if (!columns.has('wecom_binding_status')) db.exec(`ALTER TABLE people ADD COLUMN wecom_binding_status TEXT
    CHECK (wecom_binding_status IN ('pending-verify', 'verified', 'mismatch'))`);
}

export const wecomMismatchMessage = '你选的企微账号和电脑上登录的不一致';
export const wecomBindingStatus = person => person?.wecom_user_id ? person.wecom_binding_status || 'verified' : 'todo';

export function auditPerson(db, personId, actorId, type, at, detail = {}) {
  db.prepare('INSERT INTO people_events (person_id, actor_id, type, at, detail) VALUES (?, ?, ?, ?, ?)')
    .run(personId, actorId, type, at, JSON.stringify(detail));
}

function keepFeishuIdentifiers(db, id, { unionId, userId }, at) {
  const union = /^on_[A-Za-z0-9_-]{1,125}$/.test(unionId || '') ? unionId : null;
  const user = /^[A-Za-z0-9_.@-]{1,128}$/.test(userId || '') ? userId : null;
  if (union || user) db.prepare(`UPDATE people SET feishu_union_id = coalesce(feishu_union_id, ?),
    feishu_user_id = coalesce(feishu_user_id, ?), updated_at = ? WHERE id = ?`).run(union, user, at, id);
}

export function attachFeishu(db, id, identity, at) {
  const { openId, appId, tenantKey } = identity;
  db.prepare('INSERT INTO people_feishu VALUES (?, ?, ?, ?)').run(openId, tenantKey, appId, id);
  db.prepare(`UPDATE people SET feishu_tenant = coalesce(feishu_tenant, ?), feishu_app_id = coalesce(feishu_app_id, ?),
    feishu_open_id = coalesce(feishu_open_id, ?), updated_at = ? WHERE id = ?`).run(tenantKey, appId, openId, at, id);
  keepFeishuIdentifiers(db, id, identity, at);
}

export function insertPerson(db, { id = newPersonId(), name, status = 'active', role = 'sales', corpId = null, userId = null }, at) {
  db.prepare(`INSERT INTO people (id, name, role, status, wecom_corp_id, wecom_user_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, name, role, status, corpId, userId, at, at);
  return id;
}

export function createPeople(storage, now = Date.now) {
  const revocation = createRevocationService(storage, now, auditPerson);
  const at = () => new Date(now()).toISOString();
  const get = id => storage.read(db => db.prepare('SELECT * FROM people WHERE id = ?').get(id));
  const list = () => storage.read(db => db.prepare('SELECT * FROM people ORDER BY rowid').all());
  const resolvePerson = ({ feishuOpenId, feishuUnionId, feishuUserId, feishuAppId, feishuTenant, wecomUserId, wecomCorpId, legacyOwnerId }) =>
    storage.read(db => {
      if (feishuOpenId) return db.prepare(`SELECT p.* FROM people p JOIN people_feishu f ON f.person_id = p.id
        WHERE f.open_id = ? AND (? IS NULL OR f.app_id = ?) AND (? IS NULL OR f.tenant = ?)`)
        .get(feishuOpenId, feishuAppId ?? null, feishuAppId ?? null, feishuTenant ?? null, feishuTenant ?? null);
      if (feishuTenant && feishuUnionId) return db.prepare('SELECT * FROM people WHERE feishu_tenant = ? AND feishu_union_id = ?')
        .get(feishuTenant, feishuUnionId);
      if (feishuTenant && feishuUserId) return db.prepare('SELECT * FROM people WHERE feishu_tenant = ? AND feishu_user_id = ?')
        .get(feishuTenant, feishuUserId);
      if (wecomUserId) {
        const rows = db.prepare('SELECT * FROM people WHERE wecom_user_id = ? AND (? IS NULL OR wecom_corp_id = ?)')
          .all(wecomUserId, wecomCorpId ?? null, wecomCorpId ?? null);
        return rows.length === 1 ? rows[0] : undefined;
      }
      if (legacyOwnerId) return db.prepare(`SELECT p.* FROM people p LEFT JOIN people_aliases a ON a.person_id = p.id
        WHERE p.id = ? OR a.legacy_id = ? LIMIT 1`).get(legacyOwnerId, legacyOwnerId);
    });

  function feishuOpenIdFor(id, app, tenant) {
    return storage.read(db => db.prepare('SELECT open_id FROM people_feishu WHERE person_id = ? AND app_id = ? AND tenant = ?')
      .get(id, app, tenant)?.open_id);
  }

  function unresolvedLegacyBinding(db, corpId, userId) {
    const person = resolvePerson({ legacyOwnerId: weComOwnerId(corpId, userId) });
    if (!person?.id || person.wecom_user_id) return;
    if (!db.prepare("SELECT 1 FROM people_events WHERE person_id = ? AND type IN ('bind', 'unbind', 'rebind')")
      .get(person.id)) return person;
  }
  const bindingOwner = (corpId, userId) => resolvePerson({ wecomCorpId: corpId, wecomUserId: userId }) ||
    storage.read(db => unresolvedLegacyBinding(db, corpId, userId));

  function forWeCom(corpId, userId, name) {
    return storage.transaction(() => {
      const existing = resolvePerson({ wecomCorpId: corpId, wecomUserId: userId });
      if (existing) return existing;
      return storage.read(db => {
        const time = at();
        const prior = unresolvedLegacyBinding(db, corpId, userId);
        if (prior) {
          // A sync observation can resolve ownership; only a scan authorizes a login binding.
          if (prior.status !== 'pending-login') return prior;
          db.prepare('UPDATE people SET wecom_corp_id = ?, wecom_user_id = ?, updated_at = ? WHERE id = ?')
            .run(corpId, userId, time, prior.id);
          auditPerson(db, prior.id, null, 'discover', time, { corpId, userId });
          return get(prior.id);
        }
        const id = insertPerson(db, { name, corpId, userId, status: 'pending-login' }, time);
        auditPerson(db, id, null, 'discover', time, { corpId, userId });
        return get(id);
      });
    });
  }

  function login(identity, legacyIdentity) {
    return storage.read(db => {
      const time = at();
      const prior = resolvePerson({ feishuOpenId: identity.openId });
      if (prior) {
        const verified = prior.status === 'active' && resolvePerson({ feishuOpenId: identity.openId,
          feishuAppId: identity.appId, feishuTenant: identity.tenantKey });
        if (!verified) return null;
        keepFeishuIdentifiers(db, verified.id, identity, time);
        return get(verified.id);
      }
      const linked = resolvePerson({ feishuTenant: identity.tenantKey, feishuUnionId: identity.unionId }) ||
        resolvePerson({ feishuTenant: identity.tenantKey, feishuUserId: identity.userId });
      const legacy = linked || (identity.unionId && identity.unionId === legacyIdentity?.unionId &&
        resolvePerson({ feishuOpenId: legacyIdentity.openId, feishuTenant: identity.tenantKey }));
      if (legacy && (legacy.status !== 'active' || db.prepare('SELECT 1 FROM people_feishu WHERE person_id = ? AND app_id = ?')
        .get(legacy.id, identity.appId))) return null;
      const id = legacy?.id || insertPerson(db, { name: identity.name }, time);
      attachFeishu(db, id, identity, time);
      auditPerson(db, id, id, legacy ? 'feishu-link' : 'open', time);
      return get(id);
    });
  }

  function bind(id, identity, { actorId = id, admin = false, bindingStatus = 'verified' } = {}) {
    return storage.transaction(() => storage.read(db => {
      const current = get(id);
      if (!current || current.status !== 'active') throw new RequestError(409, '人员状态已变更，请重新登录');
      const { corpId, userId } = identity;
      const canonical = resolvePerson({ wecomCorpId: corpId, wecomUserId: userId });
      const linked = canonical ?? unresolvedLegacyBinding(db, corpId, userId);
      if (canonical?.id === id) {
        if (admin || wecomBindingStatus(current) === 'mismatch') {
          revocation.revoke(current, actorId, 'rebind', { corpId, userId }, () => setBindingStatus(id, actorId, bindingStatus));
        } else if (wecomBindingStatus(current) !== bindingStatus) setBindingStatus(id, actorId, bindingStatus);
        return id;
      }
      if (current.wecom_user_id && !admin) throw new RequestError(409, '请联系管理员换绑企业微信');
      if (linked && linked.id !== id && (linked.status !== 'pending-login' || linked.feishu_open_id || admin || db.prepare(
        "SELECT 1 FROM people_events WHERE person_id = ? AND type IN ('bind', 'unbind', 'rebind', 'migrate')").get(id))) {
        throw new RequestError(409, '此企微账号已被' + linked.name + '绑定，请联系管理员');
      }
      const time = at();
      if (linked && linked.id !== id) {
        db.prepare(`UPDATE people SET feishu_tenant = NULL, feishu_app_id = NULL, feishu_open_id = NULL,
          feishu_union_id = NULL, feishu_user_id = NULL WHERE id = ?`).run(id);
        db.prepare('UPDATE people_feishu SET person_id = ? WHERE person_id = ?').run(linked.id, id);
        db.prepare('UPDATE people_aliases SET person_id = ? WHERE person_id = ?').run(linked.id, id);
        db.prepare('INSERT INTO people_aliases VALUES (?, ?)').run(id, linked.id);
        db.prepare(`UPDATE people SET name = ?, role = ?, status = 'active', feishu_tenant = ?, feishu_app_id = ?,
          feishu_open_id = ?, feishu_union_id = ?, feishu_user_id = ?, wecom_corp_id = ?, wecom_user_id = ?,
          wecom_binding_status = ?, updated_at = ? WHERE id = ?`)
          .run(current.name, current.role, current.feishu_tenant, current.feishu_app_id, current.feishu_open_id,
            current.feishu_union_id, current.feishu_user_id, corpId, userId, bindingStatus, time, linked.id);
        db.prepare('DELETE FROM people WHERE id = ?').run(id);
        auditPerson(db, linked.id, linked.id, 'bind', time, { corpId, userId, merged: id, bindingStatus });
        return linked.id;
      }
      const change = () => db.prepare('UPDATE people SET wecom_corp_id = ?, wecom_user_id = ?, wecom_binding_status = ?, updated_at = ? WHERE id = ?')
        .run(corpId, userId, bindingStatus, time, id);
      const detail = {
        previousCorpId: current.wecom_corp_id, previousUserId: current.wecom_user_id, corpId, userId, bindingStatus,
      };
      if (admin || current.wecom_user_id) revocation.revoke(current, actorId, 'rebind', detail, change);
      else {
        change();
        auditPerson(db, id, actorId, 'bind', time, detail);
      }
      return id;
    }));
  }

  function setBindingStatus(id, actorId, status, detail = {}) {
    const time = at();
    storage.read(db => {
      const person = get(id);
      if (!person?.wecom_user_id) throw new RequestError(409, '请先绑定企业微信');
      if (wecomBindingStatus(person) === status) return;
      db.prepare('UPDATE people SET wecom_binding_status = ?, updated_at = ? WHERE id = ?').run(status, time, id);
      auditPerson(db, id, actorId, 'wecom-' + status, time, { previous: wecomBindingStatus(person), ...detail });
    });
  }

  function releaseUnverifiedBinding(person, memberName) {
    let id;
    revocation.revoke(person, person.id, 'wecom-reselect', { corpId: person.wecom_corp_id, userId: person.wecom_user_id }, (db, time) => {
      id = insertPerson(db, { name: person.name, role: person.role }, time);
      db.prepare(`UPDATE people SET name = ?, role = 'sales', status = 'pending-login', feishu_tenant = NULL,
        feishu_app_id = NULL, feishu_open_id = NULL, feishu_union_id = NULL, feishu_user_id = NULL,
        wecom_binding_status = NULL, updated_at = ? WHERE id = ?`).run(memberName || person.name, time, person.id);
      db.prepare('UPDATE people_feishu SET person_id = ? WHERE person_id = ?').run(id, person.id);
      db.prepare(`UPDATE people SET feishu_tenant = ?, feishu_app_id = ?, feishu_open_id = ?,
        feishu_union_id = ?, feishu_user_id = ? WHERE id = ?`).run(person.feishu_tenant, person.feishu_app_id,
        person.feishu_open_id, person.feishu_union_id, person.feishu_user_id, id);
      db.prepare("UPDATE people_aliases SET person_id = ? WHERE person_id = ? AND legacy_id GLOB 'feishu-*'").run(id, person.id);
    });
    return id;
  }

  function offboard(id, actorId, type = 'disable', detail = {}) {
    return storage.transaction(() => {
      const person = get(id);
      if (!person) throw new RequestError(404, '找不到该人员');
      revocation.revoke(person, actorId, type, detail, (db, time) => {
        db.prepare("UPDATE people SET status = 'disabled', updated_at = ? WHERE id = ?").run(time, id);
      });
    });
  }

  function manage(id, actorId, action, value) {
    if (action === 'disable') return offboard(id, actorId);
    return storage.transaction(() => storage.read(db => {
      const current = get(id);
      if (!current) throw new RequestError(404, '找不到该人员');
      const time = at();
      if (action === 'role' && ['sales', 'manager', 'admin'].includes(value)) {
        if (value !== 'admin') revocation.protectAdmin(db, current);
        if (!current.feishu_open_id) throw new RequestError(409, '请等待该人员完成首次登录');
        db.prepare('UPDATE people SET role = ?, updated_at = ? WHERE id = ?').run(value, time, id);
        auditPerson(db, id, actorId, 'role', time, { from: current.role, to: value });
      } else if (action === 'enable') {
        if (current.status !== 'disabled' || !current.feishu_open_id) throw new RequestError(409, '仅可恢复已开通飞书身份的停用人员');
        revocation.revoke(current, actorId, 'enable', {}, () => {
          db.prepare("UPDATE people SET status = 'active', updated_at = ? WHERE id = ?").run(time, id);
        });
      } else if (action === 'unbind') {
        revocation.revoke(current, actorId, 'unbind', { corpId: current.wecom_corp_id, userId: current.wecom_user_id }, () => {
          db.prepare('UPDATE people SET wecom_corp_id = NULL, wecom_user_id = NULL, wecom_binding_status = NULL, updated_at = ? WHERE id = ?')
            .run(time, id);
        });
      } else throw new RequestError(400, '人员操作有误');
    }));
  }
  return { get, list, resolvePerson, bindingOwner, feishuOpenIdFor, forWeCom, login, bind, manage, offboard, setBindingStatus, releaseUnverifiedBinding };
}
