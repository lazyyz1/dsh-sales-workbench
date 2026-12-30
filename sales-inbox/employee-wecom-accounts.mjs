import { claimEvidence } from './modules/intake-master/claim-evidence.mjs';
import { singleReception, receptionState, receptionPilot, receptionProtected, receptionProtectedTenant } from './single-reception.mjs';
import { followupPool } from './followup-pool.mjs';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { weComCustomerId, validWeComId } from './wecom-leads.mjs';
import { RequestError } from './core/request-error.mjs';
import { transferCustomerBatch } from './core/customer-handoff.mjs';
import { pendingTakeover, requireFreeAccount } from './wecom-takeovers.mjs';
import { accountHistory, syncAccountName } from './wecom-account-history.mjs';
import { revokeMobilePerson } from './modules/auth/mobile-sessions.mjs';

const queueOwner = (corpId, userId) => 'unclaimed-' + createHash('sha256').update(JSON.stringify([corpId, userId])).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
const previewSecret = randomBytes(32);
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

export function createEmployeeAccounts({ storage, now, get, audit, legacyOwner, tenantKey, canReceive, claimDatabase, office, isSalesAdmin }) {
  const timestamp = () => new Date(now()).toISOString();
  const write = fn => storage.transaction(() => storage.read(fn));
  const legacyOperation = () => new RequestError(403, '仅支持本人核验接待号，换号请联系销售管理员');
  function receptionRevision(id) {
    if (!singleReception(office, get(id))) return undefined;
    return storage.read(db => db.prepare(`SELECT coalesce(max(id),0) AS revision FROM people_events
      WHERE person_id=? AND type IN ('bind','unbind','rebind','wecom-unbind','wecom-directory-unbind',
        'wecom-verified','wecom-mismatch','wecom-reselect','wecom-primary','reception-retire',
        'sales-authorization','sales-manager','sales-disable','sales-enable','offboarding-revoke','enable')`).get(id).revision);
  }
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
      const slot = queued(db,corpId,userId);
      const tenant = tenantKey?.() || owner?.feishu_tenant || slot?.tenant_key;
      if (tenant && (owner && owner.feishu_tenant !== tenant || slot?.tenant_key && slot.tenant_key !== tenant))
        throw new RequestError(409, '企微账号所属公司不一致');
      name = String(name || '').trim().slice(0,200);
      const previous = owner?.wecomAccounts.find(a => a.corpId === corpId && a.userId === userId)?.name || slot?.name;
      syncAccountName(storage,tenant,corpId,userId,previous,name,timestamp());
      if (slot || !owner) discover(db, corpId, userId, name);
      if (!owner) return;
      if (name && name !== userId) {
        db.prepare(`UPDATE employee_wecom_accounts SET name = ? WHERE corp_id = ? AND user_id = ?
          AND status = 'active' AND name <> ?`).run(name, corpId, userId, name);
      }
      return owner;
    });
  }

  function leadOwner(corpId, userId, name, { defer = false } = {}) {
    return write(db => {
      const owner = bindingOwner(corpId, userId);
      const account = owner?.wecomAccounts.find(row => row.corpId === corpId && row.userId === userId);
      const tenant = tenantKey?.();
      if (owner && tenant && owner.feishu_tenant !== tenant) throw new RequestError(409,'企微接待人不属于当前公司');
      const verified = account?.bindingStatus === 'verified';
      if (verified && canReceive(owner) && !defer) return owner;
      const pending = pendingTakeover(storage,corpId,userId);
      if (pending && tenant && pending.tenant !== tenant) throw new RequestError(409,'工作号公司不一致');
      const queuedOwner = discover(db, corpId, userId, account?.name || name);
      if (pending) queuedOwner.takeoverId = pending.takeoverId;
      if (verified && tenant && !defer) {
        const binding = db.prepare("SELECT id FROM employee_wecom_accounts WHERE corp_id=? AND user_id=? AND status='active'").get(corpId,userId);
        queuedOwner.pausedBindingId = binding.id;
      }
      return queuedOwner;
    });
  }

  function clearEmptyQueue(db, corpId, userId) {
    db.prepare(`DELETE FROM unclaimed_wecom_accounts WHERE corp_id=? AND user_id=?
      AND NOT EXISTS (SELECT 1 FROM customers WHERE owner_id=unclaimed_wecom_accounts.owner_key)`).run(corpId, userId);
  }

  function add(id, { corpId, userId, name }, { actorId = id, admin = false, bindingStatus = 'verified' } = {}) {
    return write(db => {
      const employee = get(id);
      if (employee?.status !== 'active' || employee.sales_removed) throw new RequestError(409, '人员已停用或已移出销售岗位');
      if (!validId(corpId) || !validId(userId)) throw new RequestError(400, '企微账号标识无效');
      const single = singleReception(office, employee);
      if (!single && receptionProtected(office, employee)) throw legacyOperation();
      if (single) {
        if (admin || actorId !== id || bindingStatus !== 'verified') throw legacyOperation();
        if (!canReceive(employee) || (tenantKey && tenantKey() !== employee.feishu_tenant))
          throw new RequestError(403, '销售资格或公司已变化，请重新登录');
        if (employee.wecomAccounts.length &&
            (receptionState(office, employee) !== 'ready' ||
             employee.wecom_corp_id !== corpId || employee.wecom_user_id !== userId))
          throw new RequestError(409, '已有接待号或历史关系待核实，请联系销售管理员');
      }
      requireFreeAccount(storage,corpId,userId);
      const linked = bindingOwner(corpId, userId);
      const history = db.prepare('SELECT 1 FROM employee_wecom_accounts WHERE corp_id = ? AND user_id = ? LIMIT 1').get(corpId, userId);
      const previous = !history && legacyOwner(corpId, userId);
      const reserved = linked || (previous?.status === 'active' && previous);
      if (reserved && reserved.id !== id) throw new RequestError(409, single || receptionProtected(office, reserved)
        ? '该接待号已被使用，请联系销售管理员' : '此企微账号已被' + reserved.name + '绑定，请联系管理员');

      const slot = queued(db, corpId, userId);
      if (slot ? slot.ignored : previous?.roster_dismissed) throw new RequestError(409, '此企微账号已忽略，请联系管理员恢复');
      if (slot?.tenant_key && slot.tenant_key !== employee.feishu_tenant)
        throw new RequestError(409, '此企微账号的公司归属不一致');
      if (single && linked) return id;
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
        if (!single && !employee.wecomAccounts.some(row => row.primary && row.bindingStatus === 'verified')) {
          primaryWecom(id, userId, corpId);
        }
        if (!slot && previous?.placeholder) discover(db, corpId, userId, name);
        clearEmptyQueue(db, corpId, userId);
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
      if (receptionProtected(office, get(id))) throw legacyOperation();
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
    return released?.id;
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

  function retireBinding(db, id, account, actorId, reason) {
    if (release(db, id, account, reason) !== account.bindingId) throw new RequestError(409, '工作号已变化，请重新预览');
    replaceReleasedPrimary(db, id, account);
    audit(db, id, actorId, 'wecom-unbind', timestamp(), { corpId:account.corpId, userId:account.userId, reason });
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
      if (receptionProtected(office, get(id))) throw legacyOperation();
      const account = choose(id, userId, corpId);
      if (wecomAccounts(id).length === 1) throw new RequestError(409, '最后一个企微账号不能解绑');
      release(db, id, account, '员工自行解绑');
      replaceReleasedPrimary(db, id, account);
      audit(db, id, id, 'wecom-unbind', timestamp(), { corpId: account.corpId, userId });
    });
  }

  // A migration may retire confirmed old bindings, never assign an unverified new one.
  // The preview is read-only. Rebuild its entire scope under the write transaction.
  function receptionScope(db, id, actorId, corpId, keepUserId, expiresAt) {
    if (!validId(corpId) || (keepUserId !== null && !validId(keepUserId)))
      throw new RequestError(400, '请明确选择保留的接待号或暂停全部接待');
    const employee = get(id), actor = get(actorId);
    const tenant = tenantKey?.() || actor?.feishu_tenant;
    if (!tenant || actorId === id || actor?.feishu_tenant !== tenant || employee?.feishu_tenant !== tenant ||
        !singleReception(office, employee) || !isSalesAdmin(actor) || !canReceive(employee))
      throw new RequestError(403, '仅销售超级管理员可处理本公司其他试点销售的接待号');
    const accounts = db.prepare(`SELECT id,corp_id,user_id,name,binding_status,method,is_primary,bound_at
      FROM employee_wecom_accounts WHERE employee_id=? AND status='active' ORDER BY id`).all(id);
    const keep = accounts.find(row => row.user_id === keepUserId);
    const retire = accounts.filter(row => row !== keep);
    if (!retire.length || accounts.some(row => row.corp_id !== corpId || pendingTakeover(storage, corpId, row.user_id)) ||
        (keepUserId !== null && (keep?.binding_status !== 'verified' || keep.method !== 'scan')))
      throw new RequestError(409, '工作号范围已变化或存在交接，请核对本人扫码记录');
    const refs = db.prepare(`SELECT id,version FROM customers WHERE owner_id=?
      AND (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=?)
      AND body->>'$.wecom.corpId'=? AND body->>'$.wecom.memberId' IN (SELECT value FROM json_each(?))
      ORDER BY id`).all(id, tenant, corpId, JSON.stringify(retire.map(row => row.user_id)));
    const archives = db.prepare(`SELECT key,version FROM documents WHERE namespace='customer-followup-bindings'
      AND substr(key,1,instr(key,'|')-1) IN (SELECT value FROM json_each(?)) ORDER BY key`)
      .all(JSON.stringify(refs.map(row => row.id)));
    const bindingIds = JSON.stringify(retire.map(row => String(row.id)));
    const count = (table, condition, ...args) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
      ? db.prepare(`SELECT count(*) n FROM ${table} WHERE person_id=?
          AND CAST(binding_id AS TEXT) IN (SELECT value FROM json_each(?)) AND ${condition}`).get(id, bindingIds, ...args).n : 0;
    const coachTurns = count('coach_chat_turns', '1');
    const pendingScreenshots = count('screenshot_jobs', "state!='failed'") +
      count('pending_screenshot_batches', 'confirmed_at IS NULL AND expires_at>?', now());
    const view = { expiresAt, keepName: keep?.name || '', retireCount: retire.length, customers: refs.length,
      archives: archives.length, coachTurns, pendingScreenshots, blocked: Boolean(coachTurns || pendingScreenshots) };
    const signature = createHmac('sha256', previewSecret).update(JSON.stringify([
      'reception', tenant, actorId, actor.sales_epoch, id, employee.sales_epoch, receptionRevision(id),
      corpId, keepUserId, accounts, refs, archives, view,
    ])).digest('hex');
    return { retire, keep, view: { ...view, preview: expiresAt + '.' + signature } };
  }

  function previewReception(id, actorId, corpId, keepUserId) {
    return storage.read(db => receptionScope(db, id, actorId, corpId, keepUserId, now() + 300000).view);
  }

  function confirmReception(id, actorId, corpId, keepUserId, preview, reason) {
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 200)
      throw new RequestError(400, '请填写核实原因，最多 200 字');
    return write(db => {
      if (typeof preview !== 'string' || !/^\d+\.[a-f0-9]{64}$/.test(preview) || now() >= Number(preview.split('.')[0]))
        throw new RequestError(409, '请重新预览接待号调整范围');
      const { retire, keep, view } = receptionScope(db, id, actorId, corpId, keepUserId, Number(preview.split('.')[0]));
      if (view.preview !== preview || now() >= view.expiresAt) throw new RequestError(409, '接待号或影响范围已变化，请重新预览');
      // release() also revokes access to the old account and would clear its coach turns.
      if (view.blocked) throw new RequestError(409, '旧号有军师记录或未完成的截图，请先核实，未调整接待号');
      for (const row of retire) release(db, id, { corpId, userId: row.user_id }, '接待号调整');
      if (keep) db.prepare("UPDATE employee_wecom_accounts SET is_primary=1 WHERE id=? AND status='active'").run(keep.id);
      audit(db, id, actorId, 'reception-retire', timestamp(), { corpId, keepUserId, reason: reason.trim(),
        retiredIds: retire.map(row => row.id), customers: view.customers, archives: view.archives });
      return { ok: true, retired: retire.length, customers: view.customers, archives: view.archives };
    });
  }

  function pausedQueue(slot, tenant, binding) {
    if (!tenant || binding?.binding_status !== 'verified') return false;
    const linked = get(binding.employee_id);
    if (linked?.feishu_tenant !== tenant || canReceive(linked)) return false;
    return storage.read(db => Boolean(db.prepare(`SELECT 1 FROM customers WHERE owner_id=? AND
      body->>'$.wecom.pausedBindingId'=? AND body->>'$.wecom.corpId'=? AND body->>'$.wecom.memberId'=?
      AND NOT coalesce(body->>'$.wecom.backfill',0) AND (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=?) LIMIT 1`)
      .get(slot.owner_key,binding.id,slot.corp_id,slot.user_id,tenant)));
  }

  function unclaimed(corpId, { includeIgnored = false, tenant = tenantKey?.() ?? null } = {}) {
    return storage.read(db => db.prepare(`SELECT u.*,b.employee_id,b.id,b.binding_status,
      (SELECT count(*) FROM customers c WHERE c.owner_id = u.owner_key AND
        ($tenant IS NULL OR c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=$tenant)) AS customerCount
      FROM unclaimed_wecom_accounts u LEFT JOIN employee_wecom_accounts b ON b.corp_id=u.corp_id AND b.user_id=u.user_id AND b.status='active'
      LEFT JOIN people p ON p.id=b.employee_id
      WHERE u.corp_id=$corp AND (u.ignored=0 OR $ignored)
        AND ($tenant IS NULL OR ((u.tenant_key IS NULL OR u.tenant_key=$tenant) AND (b.id IS NULL OR p.feishu_tenant=$tenant)))
      ORDER BY u.discovered_at,u.user_id`)
      .all({corp:corpId, ignored:Number(includeIgnored), tenant})
      .filter(row=>!pendingTakeover(storage,row.corp_id,row.user_id)).map(row => ({
        corpId: row.corp_id, userId: row.user_id, name: row.name, discoveredAt: row.discovered_at,
        ...accountHistory(storage,tenant,row.corp_id,row.user_id),
        ...(row.employee_id && { boundEmployeeId: row.employee_id, verified: row.binding_status === 'verified' }),
        ...(pausedQueue(row,tenant,row) && {customerOnly:true}),
        customerCount: row.customerCount, ignored: Boolean(row.ignored),
      })));
  }

  function claimScope(db, corpId, userId, id, actorId, until, selective, details) {
    requireFreeAccount(storage,corpId,userId);
    const slot = queued(db, corpId, userId);
    const employee = get(id), actor = get(actorId);
    const tenant = tenantKey?.() || actor?.feishu_tenant;
    if (!tenant || !slot || actor?.feishu_tenant !== tenant || employee?.feishu_tenant !== tenant ||
        slot.tenant_key && slot.tenant_key !== tenant) throw new RequestError(404, '找不到本公司的待认领工作号');
    if (slot.ignored || employee.status !== 'active' || employee.sales_removed || actor.status !== 'active')
      throw new RequestError(409, '员工或企微号状态已变化');
    const pilot = receptionPilot(office, tenant);
    if (receptionProtectedTenant(office, tenant) && (!pilot || !isSalesAdmin(actor)))
      throw new RequestError(403, '请由销售超级管理员在接待号试点期间处理待分配客户');
    if (pilot && !selective && !details?.pending) throw new RequestError(400, '请逐户预览并勾选待分配客户');
    const binding = db.prepare(`SELECT id,employee_id,binding_status FROM employee_wecom_accounts
      WHERE corp_id=? AND user_id=? AND status='active'`).get(corpId, userId);
    const customerOnly = pausedQueue(slot,tenant,binding);
    if (customerOnly && !canReceive(employee)) throw new RequestError(409, '请选择本公司有销售资格的接手人');
    if (!customerOnly && (!binding || binding.employee_id !== id || binding.binding_status !== 'verified'))
      throw new RequestError(409, '请先由本人核验并绑定此企微工作号，再预览认领');
    if (pilot && (!canReceive(employee) || (!customerOnly && receptionState(office, employee) === 'conflict')))
      throw new RequestError(409, '请核实接待号与销售资格后再分配客户');
    const candidates = storage.listCustomers({ ownerId: slot.owner_key }).filter(({body}) => body.tenantKey == null || body.tenantKey === tenant);
    if (db.prepare(`SELECT 1 FROM people WHERE id=? AND (placeholder=0 OR feishu_tenant IS NOT NULL)`).get(slot.owner_key))
      throw new RequestError(409, '队列与真实员工身份冲突，请先核对');
    const eligible = candidates.filter(({ body: card }) => !card.feishuPilot && !card.wecom?.local && card.owner?.id === slot.owner_key &&
      (!card.tenantKey || card.tenantKey === tenant) && card.wecom?.corpId === corpId &&
      card.wecom.memberId === userId && validWeComId(card.wecom.externalId) &&
      !card.wecom.removed && !card.wecom.transferReview && !card.wecom.pendingInheritance &&
      !(card.wecom.relations || []).some(r=>r.conflict || r.memberId !== userId) &&
      (!customerOnly || card.wecom.pausedBindingId === binding.id && !card.wecom.backfill) &&
      card.id === weComCustomerId(corpId, card.wecom.externalId) &&
      (!card.wecomOwnerId || card.wecomOwnerId === slot.owner_key));
    const proof = eligible.length ? claimEvidence(claimDatabase, corpId, userId, now(), details) : new Map();
    if (details?.pending) {
      const allowed = new Set(eligible.map(r => r.body.wecom.externalId));
      for (const external of details.pending.keys()) if (!allowed.has(external)) details.pending.delete(external);
      return;
    }
    const rows = eligible.filter(({body}) => proof.has(body.wecom.externalId));
    const assigned = db.prepare(`SELECT id,version FROM customers WHERE owner_id<>? AND body->>'$.wecom.corpId'=?
      AND body->>'$.wecom.memberId'=? AND (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=?) ORDER BY id`)
      .all(slot.owner_key, corpId, userId, tenant);
    const customerIds = JSON.stringify(rows.map(r => r.body.id));
    const tasks = db.prepare(`SELECT key,body->>'$.state' state FROM documents WHERE namespace='customer-followup-tasks'
      AND body->>'$.customerId' IN (SELECT value FROM json_each(?))
      AND body->>'$.state' NOT IN ('done','cancelled','superseded','failed') ORDER BY key`).all(customerIds);
    const dossiers = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_dossier_jobs'").get() ?
      db.prepare('SELECT lead,generation FROM customer_dossier_jobs WHERE lead IN (SELECT value FROM json_each(?)) ORDER BY lead')
        .all(customerIds) : [];
    const inPool = selective && pilot && followupPool(storage);
    const version = createHmac('sha256', previewSecret).update(JSON.stringify([tenant,corpId,userId,id,actorId,until,selective,
      employee.sales_epoch,slot,binding,customerOnly,rows.map(r => proof.get(r.body.wecom.externalId)).sort(),
      candidates.map(r => [r.body.id,r.version]).sort(),assigned,tasks,dossiers,
      ...(inPool ? [rows.filter(r => !inPool(r.body)).map(r => r.body.id).sort()] : [])])).digest('hex');
    const choices = selective ? rows.map(({body}) => ({
      key:createHmac('sha256',previewSecret).update(version + ':' + body.id).digest('hex').slice(0,24),
      suffix:body.id.slice(-8),
      ...(pilot && { enteredAt: body.enteredAt ?? null, inPool: inPool(body), restricted: Boolean(body.crmV2?.contactRestricted) }),
    })) : undefined;
    return { slot, rows, proof, actor, employee, linkedId:binding.employee_id, view: { corpId, userId, name: slot.name, employeeId: id, employeeName: employee.name,
      ...(selective && {choices}),
      ...(customerOnly && {customerOnly:true}), eligible: rows.length, excluded: candidates.length - rows.length, assigned: assigned.length,
      tasks: tasks.length, dossiers: dossiers.length, expiresAt: until, preview: until + '.' + version } };
  }
  function pendingClaimChecks(corpId, userId, id, actorId, preview) {
    const pending = new Map();
    if (preview !== undefined) {
      const key = JSON.stringify([actorId,corpId,userId,id,preview]);
      if (storage.doc('wecom-claim-receipts').get(key)) return pending;
      if (typeof preview !== 'string' || !/^\d+\.[a-f0-9]{64}$/.test(preview) || now() >= Number(preview.split('.')[0]))
        throw new RequestError(409, '请重新预览认领范围');
    }
    storage.read(db => claimScope(db, corpId, userId, id, actorId, 0, false, { pending }));
    return pending;
  }
  function previewClaim(corpId, userId, id, actorId, selective = false, verified) {
    return storage.read(db => claimScope(db, corpId, userId, id, actorId, now() + 300000, selective, { verified }).view);
  }
  function assignUnclaimed(corpId, userId, id, actorId, preview, selected, verified) {
    return write(db => {
      if (typeof preview !== 'string' || !/^\d+\.[a-f0-9]{64}$/.test(preview))
        throw new RequestError(409, '请先预览认领范围');
      const receipts = storage.doc('wecom-claim-receipts');
      const selective = selected !== undefined;
      if (!selective && receptionProtectedTenant(office, tenantKey?.() || get(actorId)?.feishu_tenant))
        throw new RequestError(400, '请逐户勾选待分配客户');
      if (selective && (!Array.isArray(selected) || !selected.length || selected.length > 100 ||
          selected.some(x => typeof x!=='string' || !/^[a-f0-9]{24}$/.test(x)) || new Set(selected).size!==selected.length))
        throw new RequestError(400,'请选择 1 至 100 位不同客户');
      const selection = selective ? [...selected].sort().join(',') : undefined;
      const key = JSON.stringify([actorId,corpId,userId,id,preview]);
      const receipt = receipts.get(key);
      if (receipt) {
        if (selection!==receipt.selection) throw new RequestError(409,'本次预览已提交，请重新核对');
        const {selection:unused,...saved}=receipt;
        return saved;
      }
      const until = Number(preview.split('.')[0]);
      if (now() >= until) throw new RequestError(409, '预览已过期，请重新核对');
      const { slot, rows: eligible, proof, actor, employee, linkedId, view } = claimScope(db, corpId, userId, id, actorId, until, selective, { verified });
      if (view.preview !== preview) throw new RequestError(409, '客户或绑定范围已变化，请重新预览');
      const rows = selective ? eligible.filter((_,i)=>selected.includes(view.choices[i].key)) : eligible;
      if (selective && rows.length!==selected.length) throw new RequestError(409,'所选客户不在本次预览中');
      if (!rows.length && view.excluded) throw new RequestError(409, '客户归属存在冲突，请先核实');
      const reason = view.customerOnly ? '停用期间新客分配' : '企微号认领';
      transferCustomerBatch({ storage, rows, person: employee, actor, reason, now, claimOwnerKey: slot.owner_key,
        ...(view.customerOnly && {project: lead => ({...lead,wecomOwnerId:linkedId})}) });
      clearEmptyQueue(db, corpId, userId);
      audit(db, id, actorId, 'wecom-claim', timestamp(), { corpId, userId, previousOwner: slot.owner_key,
        customers: rows.length, excluded: view.excluded, reason });
      const result = { ok: true, transferred: rows.length, excluded: view.excluded };
      // A large batch can straddle a callback. Abort the workbench transaction
      // if the independent intake ledger changed while the cards were written.
      if (rows.length) {
        const latest = claimEvidence(claimDatabase, corpId, userId, now(), { verified });
        if (now() >= until || rows.some(({body}) => latest.get(body.wecom.externalId) !== proof.get(body.wecom.externalId)))
          throw new RequestError(409, '接待关系或核验时效已变化，请重新预览');
      }
      receipts.set(key, selective ? {...result,selection} : result);
      return result;
    });
  }

  function setIgnored(corpId, userId, actorId, ignored) {
    requireFreeAccount(storage,corpId,userId);
    return write(db => {
      const slot = queued(db, corpId, userId);
      if (!slot) throw new RequestError(404, '找不到未认领企微账号');
      if (slot.tenant_key && slot.tenant_key !== get(actorId)?.feishu_tenant) throw new RequestError(404, '找不到本公司工作号');
      if (ignored && bindingOwner(corpId, userId)) throw new RequestError(409, '已绑定账号不可忽略');
      if (Boolean(slot.ignored) === ignored) return;
      db.prepare('UPDATE unclaimed_wecom_accounts SET ignored = ? WHERE corp_id = ? AND user_id = ?').run(Number(ignored), corpId, userId);
      audit(db, actorId, actorId, ignored ? 'wecom-ignore' : 'wecom-restore', timestamp(), { corpId, userId });
    });
  }

  return {
    wecomAccounts, bindingOwner, forWeCom, leadOwner, retireBinding, add, releaseAll, releasePrimary, releaseUnverified, removeDirectoryAccount, clearEmptyQueue, pendingClaimChecks, previewClaim,
    receptionRevision, previewReception, confirmReception,
    primaryWecom, unbindWecom, unclaimed, assignUnclaimed,
    ignoreUnclaimed: (corp, user, actor) => setIgnored(corp, user, actor, true),
    restoreUnclaimed: (corp, user, actor) => setIgnored(corp, user, actor, false),
  };
}
