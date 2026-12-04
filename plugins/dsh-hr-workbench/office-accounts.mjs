import { randomUUID } from 'node:crypto'
import { audit, transaction } from './shared.mjs'

// 历史 open_id 仍是人事业务账号内部的键，统一登录只查询这张绑定表。
export function ensureHrOfficeSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS office_hr_identities (
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, employee_id TEXT NOT NULL UNIQUE,
    actor_id TEXT NOT NULL UNIQUE REFERENCES access_accounts(actor_id),
    bound_at TEXT NOT NULL, bound_by TEXT NOT NULL,
    PRIMARY KEY(tenant, user_id)
  )`)
}

const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  !/[\s\x00-\x1f\x7f]/.test(value)
const validIdentity = identity => identity && identifier(identity.tenant) && identifier(identity.userId) &&
  typeof identity.employeeId === 'string' && /^P-[A-Za-z0-9_-]{1,120}$/.test(identity.employeeId)
const fields = 'a.actor_id AS id, a.open_id, a.name, a.role, a.revision, a.enabled'
const hrRoles = ['admin', 'reviewer', 'staff']

function conflict(message) {
  return Object.assign(new Error(message), { status: 409, code: 'HR_IDENTITY_CONFLICT' })
}

function binding(db, identity) {
  if (!validIdentity(identity)) return undefined
  return db.prepare(`SELECT ${fields} FROM office_hr_identities b JOIN access_accounts a USING(actor_id)
    WHERE b.tenant=? AND b.user_id=? AND b.employee_id=?`).get(identity.tenant, identity.userId, identity.employeeId)
}

export function getHrOfficeAccount(db, identity) {
  const row = binding(db, identity)
  return row?.enabled === 1 ? row : undefined
}

export function listUnboundHrAccounts(db, name) {
  const base = `SELECT a.actor_id AS actorId, a.name, a.role, a.enabled FROM access_accounts a
    LEFT JOIN office_hr_identities b USING(actor_id) WHERE b.actor_id IS NULL`
  return name === undefined ? db.prepare(base + ' ORDER BY a.name,a.actor_id').all()
    : db.prepare(base + ' AND trim(a.name)=? ORDER BY a.actor_id').all(name.trim())
}

function writeBinding(db, identity, actorId, by) {
  if (db.prepare(`SELECT 1 FROM office_hr_identities WHERE employee_id=? OR (tenant=? AND user_id=?) OR actor_id=?`)
    .get(identity.employeeId, identity.tenant, identity.userId, actorId)) throw conflict('该员工或人事账号已有关联，请刷新核对')
  db.prepare('INSERT INTO office_hr_identities(tenant,user_id,employee_id,actor_id,bound_at,bound_by) VALUES(?,?,?,?,?,?)')
    .run(identity.tenant, identity.userId, identity.employeeId, actorId, new Date().toISOString(), by)
}

function record(db, actor, action, id, title, employee, details) {
  audit(db, { actor: { name: actor.name }, identityId: actor.employeeId }, action, id, title, {
    tenant: employee.tenant, userId: employee.userId, employeeId: employee.employeeId, ...details,
  })
}

export function bindUniqueHrAccount(db, identity, expected) {
  return transaction(db, () => {
    const previous = binding(db, identity)
    if (previous) return previous.enabled ? previous.role : null
    const candidates = listUnboundHrAccounts(db, identity.name)
    if (candidates.length !== 1 || !candidates[0].enabled || candidates[0].actorId !== expected) return null
    const candidate = candidates[0]
    writeBinding(db, identity, candidate.actorId, 'directory')
    const account = binding(db, identity)
    db.prepare('DELETE FROM auth_sessions WHERE open_id=?').run(account.open_id)
    db.prepare('UPDATE access_accounts SET revision=revision+1 WHERE actor_id=?').run(candidate.actorId)
    record(db, identity, 'office.hr.bind', candidate.actorId, '公司通讯录核验唯一同名员工，关联原人事账号', identity, { role: candidate.role })
    return candidate.role
  }, true)
}

export function assignHrAccount(db, identity, { role, actorId }, administrator) {
  if (!validIdentity(identity) || !validIdentity(administrator) || identity.tenant !== administrator.tenant ||
      role !== null && !hrRoles.includes(role) || actorId !== undefined && !identifier(actorId)) {
    throw Object.assign(new Error('员工、原人事账号或角色无效'), { status: 400, code: 'INVALID_HR_ROLE' })
  }
  return transaction(db, () => {
    let account = binding(db, identity)
    if (actorId && account && account.id !== actorId) throw conflict('员工已关联其他人事账号，请核对原账号')
    const result = (id, role) => ({ employeeId: identity.employeeId, plugin: 'hr', role, actorId: id })
    if (!account && role === null) {
      if (actorId) throw conflict('该员工尚未绑定这条人事账号')
      return result(null, null)
    }
    let createdBinding = false
    let newAccount = false
    let oldRole = account?.enabled ? account.role : null
    if (!account) {
      const candidates = listUnboundHrAccounts(db, identity.name)
      if (!actorId && candidates.length > 1) throw conflict('有多个人事账号同名，请选择原人事账号')
      const prior = actorId
        ? db.prepare('SELECT actor_id AS actorId,enabled,role FROM access_accounts WHERE actor_id=?').get(actorId)
        : candidates[0]
      if (actorId && !prior) throw conflict('找不到指定的原人事账号')
      const target = prior?.actorId || 'hr-' + randomUUID().replaceAll('-', '')
      oldRole = prior?.enabled ? prior.role : null
      if (!prior) {
        // 新账号无需飞书应用 open_id。内部占位键永远不能用于扫码鉴权。
        db.prepare('INSERT INTO access_accounts(open_id,actor_id,name,role,enabled,revision) VALUES(?,?,?,?,1,1)')
          .run('office:' + target, target, identity.name, role)
        newAccount = true
      }
      writeBinding(db, identity, target, administrator.employeeId)
      account = binding(db, identity)
      createdBinding = true
    }
    const enabled = role === null ? 0 : 1
    if (!createdBinding && account.enabled === enabled && (!enabled || account.role === role)) return result(account.id, role)
    if (!newAccount) db.prepare('UPDATE access_accounts SET role=?,enabled=?,revision=revision+1 WHERE actor_id=?')
      .run(role || account.role, enabled, account.id)
    db.prepare('DELETE FROM auth_sessions WHERE open_id=?').run(account.open_id)
    record(db, administrator, 'office.hr.role', account.id, '公司管理员设置人事角色', identity, { previousRole: oldRole, role, createdBinding })
    return result(account.id, role)
  }, true)
}
