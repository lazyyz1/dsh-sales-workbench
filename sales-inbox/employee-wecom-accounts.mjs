import { createHash } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';
import { transferCustomerBatch } from './core/customer-handoff.mjs';
import { revokeMobilePerson } from './modules/auth/mobile-sessions.mjs';

const queueOwner = (corpId, userId) => 'unclaimed-' + createHash('sha256').update(JSON.stringify([corpId, userId])).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
export const publicAccount = row => ({ corpId: row.corp_id, userId: row.user_id, name: row.name, primary: Boolean(row.is_primary),
  status: row.status, method: row.method, bindingStatus: row.binding_status, boundAt: row.bound_at,
  unboundAt: row.unbound_at, reason: row.unbind_reason });

export function ensureEmployeeAccounts(db) {
  db.exec('SAVEPOINT employee_accounts_migration');
  try {
    if (!db.prepare('PRAGMA table_info(people)').all().some(col => col.name === 'placeholder')) {
      db.exec('ALTER TABLE people ADD COLUMN placeholder INTEGER NOT NULL DEFAULT 0 CHECK (placeholder IN (0,1))');
    }
    const hasDocuments = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='documents'").get();
    const migratedName = hasDocuments ? `coalesce(
      (SELECT json_extract(d.body, '$') FROM documents d WHERE d.namespace='collector-member-names'
        AND d.key=json_array(p.id,p.wecom_corp_id,p.wecom_user_id) AND json_type(d.body)='text'),
      (SELECT json_extract(d.body, '$') FROM documents d WHERE d.namespace='wecom-member-names'
        AND d.key=p.wecom_user_id AND json_type(d.body)='text'), p.name)` : 'p.name';
    db.exec(`CREATE TABLE IF NOT EXISTS employee_wecom_accounts (
      id INTEGER PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES people(id), corp_id TEXT NOT NULL, user_id TEXT NOT NULL,
      name TEXT NOT NULL, is_primary INTEGER NOT NULL CHECK (is_primary IN (0,1)),
      method TEXT NOT NULL CHECK (method IN ('scan','admin','migrated')), status TEXT NOT NULL CHECK (status IN ('active','unbound')),
      binding_status TEXT NOT NULL CHECK (binding_status IN ('verified','pending-verify','mismatch')),
      bound_at TEXT NOT NULL, unbound_at TEXT, unbind_reason TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_wecom_account ON employee_wecom_accounts(corp_id,user_id) WHERE status='active';
    CREATE UNIQUE INDEX IF NOT EXISTS employee_primary_wecom ON employee_wecom_accounts(employee_id) WHERE status='active' AND is_primary=1;
    CREATE INDEX IF NOT EXISTS employee_account_history ON employee_wecom_accounts(employee_id,status);
    CREATE TABLE IF NOT EXISTS wecom_account_profiles (
      corp_id TEXT NOT NULL, user_id TEXT NOT NULL, display_name TEXT,
      deputy_id TEXT REFERENCES people(id), deputy_until TEXT,
      updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES people(id),
      PRIMARY KEY(corp_id,user_id), CHECK ((deputy_id IS NULL) = (deputy_until IS NULL))
    );
    CREATE TABLE IF NOT EXISTS unclaimed_wecom_accounts (
      corp_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, discovered_at TEXT NOT NULL,
      owner_key TEXT NOT NULL, ignored INTEGER NOT NULL DEFAULT 0 CHECK (ignored IN (0,1)),
      PRIMARY KEY(corp_id,user_id)
    );
    UPDATE people SET placeholder=1 WHERE placeholder=0 AND status='pending-login' AND feishu_open_id IS NULL
      AND feishu_user_id IS NULL AND feishu_union_id IS NULL AND NOT EXISTS (SELECT 1 FROM people_feishu WHERE person_id=people.id);
    INSERT INTO unclaimed_wecom_accounts(corp_id,user_id,name,discovered_at,owner_key,ignored)
      SELECT wecom_corp_id,wecom_user_id,name,created_at,id,roster_dismissed FROM people WHERE placeholder=1 AND wecom_user_id IS NOT NULL;
    INSERT INTO employee_wecom_accounts(employee_id,corp_id,user_id,name,is_primary,method,status,binding_status,bound_at,unbound_at,unbind_reason)
      SELECT id,wecom_corp_id,wecom_user_id,${migratedName},1,'migrated',CASE WHEN status='disabled' THEN 'unbound' ELSE 'active' END,
        coalesce(wecom_binding_status,'verified'),created_at,CASE WHEN status='disabled' THEN updated_at END,
        CASE WHEN status='disabled' THEN '员工离职' END FROM people p WHERE placeholder=0 AND wecom_user_id IS NOT NULL;
    UPDATE people SET wecom_corp_id=NULL,wecom_user_id=NULL,wecom_binding_status=NULL WHERE wecom_user_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS person_feishu_user_in_tenant ON people_feishu_user(tenant,person_id);
    UPDATE people AS p SET feishu_user_id=(SELECT f.user_id FROM people_feishu_user f WHERE f.person_id=p.id AND f.tenant=p.feishu_tenant)
      WHERE p.feishu_user_id IS NULL AND EXISTS(SELECT 1 FROM people_feishu_user f WHERE f.person_id=p.id AND f.tenant=p.feishu_tenant);
    CREATE UNIQUE INDEX IF NOT EXISTS employee_feishu_user ON people(feishu_tenant,feishu_user_id) WHERE feishu_user_id IS NOT NULL;
    INSERT INTO people_feishu_user(tenant,user_id,person_id)
      SELECT feishu_tenant,feishu_user_id,id FROM people p WHERE feishu_tenant IS NOT NULL AND feishu_user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM people_feishu_user f WHERE f.tenant=p.feishu_tenant AND f.user_id=p.feishu_user_id AND f.person_id=p.id)`);
    if (!db.prepare('PRAGMA table_info(unclaimed_wecom_accounts)').all().some(col => col.name === 'tenant_key')) {
      db.exec('ALTER TABLE unclaimed_wecom_accounts ADD COLUMN tenant_key TEXT');
    }
    db.exec('RELEASE employee_accounts_migration');
  } catch (error) {
    db.exec('ROLLBACK TO employee_accounts_migration; RELEASE employee_accounts_migration');
    throw error;
  }
}

export function createEmployeeAccounts({ storage, now, get, audit, legacyOwner, tenantKey }) {
  const timestamp = () => new Date(now()).toISOString();
  const write = fn => storage.transaction(() => storage.read(fn));
  function wecomAccounts(id, { includeUnbound = false } = {}) {
    return storage.read(db => db.prepare(`SELECT * FROM employee_wecom_accounts WHERE employee_id=? AND (status='active' OR ?)
      ORDER BY (status='active') DESC,is_primary DESC,id DESC`).all(id, Number(includeUnbound)).map(publicAccount));
  }
  function queued(db, corpId, userId) {
    return db.prepare('SELECT * FROM unclaimed_wecom_accounts WHERE corp_id = ? AND user_id = ?').get(corpId, userId);
  }

  function bindingOwner(corpId, userId) {
    const row = storage.read(db => db.prepare(`SELECT employee_id FROM employee_wecom_accounts
      WHERE corp_id = ? AND user_id = ? AND status = 'active'`).get(corpId, userId));
    return row && get(row.employee_id);
  }

  function discover(db, corpId, userId, name) {
    if (!validId(corpId) || !validId(userId)) throw new RequestError(400, '企微账号标识无效');
    const prior = queued(db, corpId, userId);
    const legacy = !prior && legacyOwner(corpId, userId);
    const ownerKey = prior?.owner_key || (legacy?.placeholder && legacy.id) || queueOwner(corpId, userId);
    const label = String(name || userId).trim().slice(0, 200);
    db.prepare(`INSERT INTO unclaimed_wecom_accounts (corp_id, user_id, name, discovered_at, owner_key, ignored, tenant_key)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(corp_id, user_id) DO UPDATE SET
        name = CASE WHEN excluded.name <> excluded.user_id THEN excluded.name ELSE name END,
        tenant_key = coalesce(tenant_key,excluded.tenant_key)
      WHERE (excluded.name <> excluded.user_id AND excluded.name <> name)
        OR (tenant_key IS NULL AND excluded.tenant_key IS NOT NULL)`).run(corpId, userId, label, timestamp(), ownerKey,
        Number(Boolean(legacy?.roster_dismissed)), tenantKey?.() ?? null);
    return { id: ownerKey, name: label === userId ? prior?.name || label : label, status: 'unclaimed' };
  }

  function forWeCom(corpId, userId, name) {
    if (!validId(corpId) || !validId(userId)) throw new RequestError(400, '企微账号标识无效');
    return write(db => {
      const owner = bindingOwner(corpId, userId);
      if (!owner) {
        discover(db, corpId, userId, name);
        return;
      }
      if (name && name !== userId) {
        db.prepare(`UPDATE employee_wecom_accounts SET name = ? WHERE corp_id = ? AND user_id = ?
          AND status = 'active' AND name <> ?`).run(name, corpId, userId, name);
      }
      return owner;
    });
  }

  function leadOwner(corpId, userId, name) {
    return write(db => {
      const owner = bindingOwner(corpId, userId);
      const account = owner?.wecomAccounts.find(row => row.corpId === corpId && row.userId === userId);
      return account?.bindingStatus === 'verified' ? owner : discover(db, corpId, userId, name);
    });
  }

  function finishClaim(db, employee, corpId, userId, actorId) {
    const slot = queued(db, corpId, userId);
    if (!slot) return;
    const rows = storage.listCustomers({ ownerId: slot.owner_key });
    const reason = '企微号认领';
    transferCustomerBatch({
      storage, rows, person: employee, actor: get(actorId) || { id: actorId, name: '管理员' },
      reason, now, claimOwnerKey: slot.owner_key,
    });
    db.prepare('DELETE FROM unclaimed_wecom_accounts WHERE corp_id = ? AND user_id = ?').run(corpId, userId);
    audit(db, employee.id, actorId, 'wecom-claim', timestamp(), {
      corpId, userId, previousOwner: slot.owner_key, customers: rows.length, reason,
    });
  }

  function add(id, { corpId, userId, name }, { actorId = id, admin = false, bindingStatus = 'verified' } = {}) {
    return write(db => {
      const employee = get(id);
      if (employee?.status !== 'active' || employee.sales_removed) throw new RequestError(409, '人员已停用或已移出销售岗位');
      if (!validId(corpId) || !validId(userId)) throw new RequestError(400, '企微账号标识无效');
      const linked = bindingOwner(corpId, userId);
      const history = db.prepare('SELECT 1 FROM employee_wecom_accounts WHERE corp_id = ? AND user_id = ? LIMIT 1').get(corpId, userId);
      const previous = !history && legacyOwner(corpId, userId);
      const reserved = linked || (previous?.status === 'active' && previous);
      if (reserved && reserved.id !== id) throw new RequestError(409, '此企微账号已被' + reserved.name + '绑定，请联系管理员');

      const slot = queued(db, corpId, userId);
      if (slot ? slot.ignored : previous?.roster_dismissed) throw new RequestError(409, '此企微账号已忽略，请联系管理员恢复');
      const historicalOwner = slot?.owner_key.startsWith('P-') ? slot.owner_key : previous?.placeholder && previous.id;
      if (!admin && historicalOwner && db.prepare('SELECT 1 FROM customers WHERE owner_id = ? LIMIT 1').get(historicalOwner)) {
        throw new RequestError(409, '此企微账号名下有历史客户，请联系管理员认领并交接客户');
      }
      if (!linked) {
        const label = name || slot?.name || userId;
        const primary = Number(employee.wecomAccounts.length === 0);
        db.prepare(`INSERT INTO employee_wecom_accounts (employee_id, corp_id, user_id, name, is_primary, method, status, binding_status, bound_at)
          VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`).run(id, corpId, userId, label, primary, admin ? 'admin' : 'scan', bindingStatus, timestamp());
        audit(db, id, actorId, 'bind', timestamp(), { corpId, userId, bindingStatus });
      } else if (bindingStatus === 'verified') {
        db.prepare(`UPDATE employee_wecom_accounts SET binding_status = 'verified' WHERE corp_id = ? AND user_id = ? AND status = 'active'`)
          .run(corpId, userId);
      }
      if (bindingStatus === 'verified') {
        if (!employee.wecomAccounts.some(row => row.primary && row.bindingStatus === 'verified')) {
          primaryWecom(id, userId, corpId);
        }
        if (!slot && previous?.placeholder) discover(db, corpId, userId, name);
        finishClaim(db, employee, corpId, userId, actorId);
      }
      return id;
    });
  }

  function choose(id, userId, corpId) {
    const matches = wecomAccounts(id).filter(row => row.userId === userId && (!corpId || corpId === row.corpId));
    if (matches.length !== 1) throw new RequestError(404, '找不到自己名下的这个企微账号');
    return matches[0];
  }

  function primaryWecom(id, userId, corpId) {
    return write(db => {
      const account = choose(id, userId, corpId);
      if (account.primary) return;
      if (account.bindingStatus !== 'verified') throw new RequestError(409, '请先验证企微账号');
      db.prepare("UPDATE employee_wecom_accounts SET is_primary = 0 WHERE employee_id = ? AND status = 'active'").run(id);
      db.prepare("UPDATE employee_wecom_accounts SET is_primary = 1 WHERE corp_id = ? AND user_id = ? AND status = 'active'").run(account.corpId, userId);
      audit(db, id, id, 'wecom-primary', timestamp(), { corpId: account.corpId, userId });
    });
  }

  function release(db, id, account, reason) {
    const released = db.prepare(`UPDATE employee_wecom_accounts SET status = 'unbound', unbound_at = ?, unbind_reason = ?
      WHERE employee_id = ? AND corp_id = ? AND user_id = ? AND status = 'active' RETURNING id`).get(timestamp(), reason, id, account.corpId, account.userId);
    if (released) revokeMobilePerson(storage, id, { bindingId: released.id });
  }

  function releaseAll(db, id, reason) {
    for (const account of wecomAccounts(id)) release(db, id, account, reason);
  }

  function replaceReleasedPrimary(db, id, account) {
    if (!account.primary) return;
    const remaining = wecomAccounts(id);
    const successor = remaining.find(row => row.bindingStatus === 'verified') ?? remaining[0];
    if (successor) db.prepare("UPDATE employee_wecom_accounts SET is_primary=1 WHERE employee_id=? AND corp_id=? AND user_id=? AND status='active'")
      .run(id, successor.corpId, successor.userId);
  }

  function releaseUnverified(db, id, corpId, userId) {
    const account = choose(id, userId, corpId);
    if (account.bindingStatus === 'verified') throw new RequestError(409, '只能重新选择未验证的企微账号');
    release(db, id, account, '重新选择未验证账号');
    replaceReleasedPrimary(db, id, account);
  }

  function releasePrimary(db, id, reason) {
    const account = wecomAccounts(id).find(row => row.primary);
    if (!account) return;
    release(db, id, account, reason);
    replaceReleasedPrimary(db, id, account);
  }

  function removeDirectoryAccount(id, corpId, userId, eventId) {
    return write(db => {
      const account = wecomAccounts(id).find(row => row.corpId === corpId && row.userId === userId);
      if (!account) return;
      release(db, id, account, '企微通讯录删除成员');
      replaceReleasedPrimary(db, id, account);
      audit(db, id, null, 'wecom-directory-unbind', timestamp(), { corpId, userId, eventId });
    });
  }

  function unbindWecom(id, userId, corpId) {
    return write(db => {
      const account = choose(id, userId, corpId);
      if (wecomAccounts(id).length === 1) throw new RequestError(409, '最后一个企微账号不能解绑');
      release(db, id, account, '员工自行解绑');
      replaceReleasedPrimary(db, id, account);
      audit(db, id, id, 'wecom-unbind', timestamp(), { corpId: account.corpId, userId });
    });
  }

  function unclaimed(corpId, { includeIgnored = false } = {}) {
    return storage.read(db => db.prepare(`SELECT u.*, (SELECT count(*) FROM customers c WHERE c.owner_id = u.owner_key) AS customerCount
      FROM unclaimed_wecom_accounts u WHERE u.corp_id = ? AND (u.ignored = 0 OR ?) ORDER BY u.discovered_at, u.user_id`)
      .all(corpId, Number(includeIgnored)).map(row => ({
        corpId: row.corp_id, userId: row.user_id, name: row.name, discoveredAt: row.discovered_at,
        customerCount: row.customerCount, ignored: Boolean(row.ignored),
      })));
  }

  function assignUnclaimed(corpId, userId, id, actorId) {
    return write(db => {
      const slot = queued(db, corpId, userId);
      if (!slot) {
        if (bindingOwner(corpId, userId)?.id === id) return;
        throw new RequestError(404, '找不到未认领企微账号');
      }
      if (slot.ignored) throw new RequestError(409, '请先恢复已忽略的企微账号');
      return add(id, { corpId, userId, name: slot.name }, { admin: true, actorId });
    });
  }

  function setIgnored(corpId, userId, actorId, ignored) {
    return write(db => {
      const slot = queued(db, corpId, userId);
      if (!slot) throw new RequestError(404, '找不到未认领企微账号');
      if (Boolean(slot.ignored) === ignored) return;
      db.prepare('UPDATE unclaimed_wecom_accounts SET ignored = ? WHERE corp_id = ? AND user_id = ?').run(Number(ignored), corpId, userId);
      audit(db, actorId, actorId, ignored ? 'wecom-ignore' : 'wecom-restore', timestamp(), { corpId, userId });
    });
  }

  return {
    wecomAccounts, bindingOwner, forWeCom, leadOwner, add, releaseAll, releasePrimary, releaseUnverified, removeDirectoryAccount, finishClaim,
    primaryWecom, unbindWecom, unclaimed, assignUnclaimed,
    ignoreUnclaimed: (corp, user, actor) => setIgnored(corp, user, actor, true),
    restoreUnclaimed: (corp, user, actor) => setIgnored(corp, user, actor, false),
  };
}
