import { transferCustomerBatch } from './core/customer-handoff.mjs';
import { revokeDevice } from './core/revocation.mjs';
import { revokeMobilePerson } from './modules/auth/mobile-sessions.mjs';
import { pluginRolesFor } from './plugins-registry.mjs';
import { RequestError } from './core/request-error.mjs';

export const salesRosterStatus = person => person?.status === 'active' && person.sales_removed ? 'disabled' : person?.status;

export function migrateSalesStatus(db) {
  db.exec('SAVEPOINT employee_sales_status');
  try {
    migrateLegacyRows(db);
    db.exec('RELEASE employee_sales_status');
  } catch (error) {
    db.exec('ROLLBACK TO employee_sales_status; RELEASE employee_sales_status');
    throw error;
  }
}

function migrateLegacyRows(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(people)').all().map(row => row.name));
  if (!columns.has('sales_removed')) db.exec('ALTER TABLE people ADD COLUMN sales_removed INTEGER NOT NULL DEFAULT 0 CHECK (sales_removed IN (0,1))');
  if (!columns.has('sales_epoch')) db.exec('ALTER TABLE people ADD COLUMN sales_epoch INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('company_departure_source')) db.exec('ALTER TABLE people ADD COLUMN company_departure_source TEXT');
  const legacy = db.prepare("SELECT * FROM people WHERE status='disabled' AND company_departure_source IS NULL").all();
  const hasDocuments = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='documents'").get();
  for (const person of legacy) {
    const departures = db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM people_events
      WHERE person_id=? AND type='offboarding-revoke' AND id>coalesce(
        (SELECT max(id) FROM people_events WHERE person_id=? AND type='enable'),0) ORDER BY id DESC`).all(person.id, person.id);
    const verified = departures.find(row => ['feishu-reconcile', 'feishu-event'].includes(row.source));
    if (verified) {
      db.prepare('UPDATE people SET company_departure_source=? WHERE id=?').run(verified.source, person.id);
      continue;
    }
    db.prepare(`UPDATE people SET status=CASE WHEN feishu_open_id IS NULL THEN 'pending-login' ELSE 'active' END,
      placeholder=CASE WHEN feishu_open_id IS NULL AND feishu_user_id IS NULL AND feishu_union_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM people_feishu f WHERE f.person_id=people.id) THEN 1 ELSE placeholder END,
      sales_removed=1, sales_epoch=sales_epoch+1 WHERE id=?`).run(person.id);
    db.prepare(`UPDATE employee_wecom_accounts SET unbind_reason='销售岗位停用'
      WHERE employee_id=? AND status='unbound' AND unbind_reason='员工离职' AND unbound_at=?`).run(person.id, person.updated_at);
    const at = new Date().toISOString();
    db.prepare("INSERT INTO people_events (person_id,type,at,detail) VALUES (?,'sales-status-migrated',?,'{}')").run(person.id, at);
    // 上一版若曾因企微删除撤销工作脉搏，下次以新的任期交换会话，旧的撤权投递也随即失效。
    if (departures.some(row => row.source === 'wecom-event')) db.prepare("INSERT INTO people_events (person_id,type,at,detail) VALUES (?,'enable',?,?)")
      .run(person.id, person.updated_at, JSON.stringify({ reason: '纠正企微事件误判的公司状态' }));
    if (!hasDocuments) continue;
    // 历史停用前的旧凭据不能因此次状态纠正而重新生效，员工用公司飞书重新登录即可。
    db.prepare("DELETE FROM documents WHERE namespace='sales-session-limits' AND key=?").run(person.id);
    db.prepare(`UPDATE documents SET body=json_remove(body,'$.sessions','$.mobileSessions'),version=version+1,updated_at=?
      WHERE namespace='sales-accounts' AND key=?`).run(at, person.id);
    db.prepare("DELETE FROM documents WHERE namespace='sales-accounts' AND key=? AND body='{}'").run(person.id);
    const devices = db.prepare(`SELECT key,body FROM documents WHERE namespace='collector-devices'
      AND json_extract(body,'$.personId')=? AND json_extract(body,'$.revokedAt') IS NULL`).all(person.id);
    for (const device of devices) {
      const revised = revokeDevice(JSON.parse(device.body), Date.parse(at));
      db.prepare("UPDATE documents SET body=?, version=version+1, updated_at=? WHERE namespace='collector-devices' AND key=?")
        .run(JSON.stringify(revised), at, device.key);
    }
    const customerIds = db.prepare('SELECT id FROM customers WHERE owner_id=?').all(person.id).map(row => row.id);
    if (customerIds.length) db.prepare("INSERT OR IGNORE INTO documents VALUES ('sales-role-handoffs',?,?,1,?)")
      .run(person.id, JSON.stringify({ customerIds, actorId: null }), at);
  }
}

export function createSalesRoleService({ storage, now, directory, accounts, office, audit, publish }) {
  const handoffs = storage.doc('sales-role-handoffs');
  const devices = storage.doc('collector-devices');
  const activeRole = row => row?.status === 'active' && !row.sales_removed &&
    pluginRolesFor(row, directory.access(row.id).roles, office).sales;
  function transfer(id) {
    const pending = handoffs.get(id);
    if (!pending) return;
    const person = directory.get(id);
    if (!person?.sales_removed || person.status !== 'active') return handoffs.delete(id);
    const customers = pending.customerIds.map(key => storage.getCustomer(key)).filter(row => row?.owner_id === id);
    if (!customers.length) return handoffs.delete(id);
    const candidateRole = row => row?.feishu_tenant && row.feishu_tenant === person.feishu_tenant && activeRole(row);
    const savedLeader = storage.doc('office-directory-state').get('leader:' + id);
    const epoch = storage.read(db => db.prepare("SELECT coalesce(max(id),0) AS epoch FROM people_events WHERE person_id=? AND type='enable'")
      .get(id).epoch);
    const leaderId = (savedLeader?.epoch ?? 0) === epoch && savedLeader?.id;
    const leader = leaderId && directory.get(leaderId);
    const next = candidateRole(leader) ? leader : directory.list().find(row => candidateRole(row) === 'admin');
    if (!next) return;
    const actor = (pending.actorId && directory.get(pending.actorId)) || { id: null, name: '销售岗位交接' };
    const reason = '销售岗位移除交接';
    transferCustomerBatch({ storage, rows: customers, person: next, actor, reason, now, publish });
    storage.read(db => audit(db, id, actor.id, 'sales-role-handoff', new Date(now()).toISOString(),
      { successorId: next.id, customers: customers.map(row => row.id), reason }));
    storage.doc('sales-role-last-handoff').set(id, { epoch: person.sales_epoch, successorId: next.id, customerIds: customers.map(row => row.id) });
    handoffs.delete(id);
  }

  function remove(db, person, actorId, at) {
    if (person.sales_removed) return;
    const isAdmin = activeRole(person) === 'admin';
    const canManageRoster = row => Boolean(activeRole(row)) &&
      (activeRole(row) === 'admin' || directory.access(row.id).roles?.includes('boss'));
    if (canManageRoster(person)) {
      const another = directory.list().some(row => row.id !== person.id && row.feishu_tenant === person.feishu_tenant &&
        (isAdmin ? activeRole(row) === 'admin' : canManageRoster(row)));
      if (!another) throw new RequestError(409, '请先保留另一位能管理销售名单的在职管理员');
    }
    db.prepare('UPDATE people SET sales_removed=1, sales_epoch=sales_epoch+1, updated_at=? WHERE id=?').run(at, person.id);
    revokeMobilePerson(storage, person.id, {}, 'MOBILE_SALES_REVOKED');
    accounts.releaseAll(db, person.id, '销售岗位停用');
    for (const [key, device] of devices.entries()) {
      if (device.personId === person.id && device.revokedAt == null) devices.set(key, revokeDevice(device, now()));
    }
    const customerIds = storage.listCustomers({ ownerId: person.id }).map(row => row.id);
    audit(db, person.id, actorId, 'sales-disable', at, { customerIds, salesCredentialsRevoked: true });
    if (customerIds.length) {
      handoffs.set(person.id, { actorId, customerIds });
      transfer(person.id);
    }
  }

  function retry(tenant) {
    for (const [id] of handoffs.entries()) {
      if (directory.get(id)?.feishu_tenant === tenant) storage.transaction(() => transfer(id));
    }
  }
  return { remove, retry };
}
