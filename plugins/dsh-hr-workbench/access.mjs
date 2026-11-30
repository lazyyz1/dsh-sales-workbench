/** Manage HR roles and revoke affected sessions in the same transaction. */
import { randomUUID } from 'node:crypto'
import { pages } from './cloud-content.mjs'
import { audit, fail, int, jsonObject, ok, transaction } from './shared.mjs'

const openId = /^ou_[A-Za-z0-9_-]{1,117}$/
const roles = new Set(['staff', 'reviewer', 'admin'])
const memberPath = '/open-apis/contact/v3/users/find_by_department'
const accountFields = 'open_id,actor_id,name,role,enabled,revision'
const roleDenied = () => fail(403, '仅管理员可以管理人事角色')

/** Guard access management with current HR authorization and an optional approved department scope. */
export function createAccessManagement(db, policy, directorySource, departmentConfig) {
  const departments = departmentConfig ? JSON.parse(departmentConfig) : {}
  if (!jsonObject(departments) || Object.keys(departments).length > 20 || Object.entries(departments).some(([id, name]) =>
    !/^od[-_][A-Za-z0-9_-]{1,117}$/.test(id) || typeof name !== 'string' || !name.trim() || name.length > 100)) {
    throw new Error('人事通讯录范围须是部门 Open ID 和部门名称的 JSON 对象')
  }
  if (Object.keys(departments).length && !directorySource) throw new Error('人事通讯录搜索需要同一个登录应用的凭据')
  const separate = policy.accessOwners !== null
  const configured = Object.keys(departments).length > 0
  const isManager = row => separate ? policy.accessOwners.has(row.actor_id) : row.role === 'admin'

  function list() {
    const rows = db.prepare('SELECT ' + accountFields + ' FROM access_accounts ORDER BY enabled DESC,name,actor_id').all()
    return ok({ items: rows.map(row => ({ ...row, enabled: Boolean(row.enabled), owner: isManager(row),
      department_hr: policy.hrBusinessActors.has(row.actor_id) })),
    directory_configured: configured, directory_search_only: true, separate_role_managers: separate, can_set_enabled: true })
  }

  async function candidates(identity, query) {
    const needle = (query.get('q') ?? '').trim()
    if (!needle || needle.length > 80) return fail(422, '请输入要搜索的姓名')
    if (!configured) return fail(503, '尚未配置可搜索的人事部门，可手动填写飞书 Open ID')
    const seen = new Map()
    for (const [department_id, departmentName] of Object.entries(departments)) {
      const items = await pages(directorySource, 'GET', memberPath, { pageSize: 50, limit: 5000,
        query: { department_id, department_id_type: 'open_department_id', user_id_type: 'open_id' } })
      for (const row of items) {
        const { open_id, name, status } = row
        if (typeof name !== 'string' || !name.trim() || name.length > 100 || !openId.test(open_id ?? '') ||
            status?.is_resigned === true || status?.is_frozen === true || status?.is_activated === false ||
            !name.toLowerCase().includes(needle.toLowerCase())) continue
        const candidate = seen.get(open_id) ?? { open_id, name: name.trim(), departments: [] }
        candidate.departments.push(departmentName)
        seen.set(open_id, candidate)
      }
    }
    if (!identity.active()) return roleDenied()
    return ok({ items: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).slice(0, 50) })
  }

  function save(identity, body) {
    const { open_id, revision, name, role, enabled = true } = body
    if (typeof open_id !== 'string' || !openId.test(open_id) || typeof name !== 'string' || !name.trim() ||
        name.trim().length > 100 || /[\u0000-\u001f\u007f]/.test(name) || !roles.has(role) || !int(revision, 0) ||
        typeof enabled !== 'boolean') return fail(422, '请核对飞书姓名、Open ID 和角色')
    return transaction(db, () => {
      if (!identity.active()) return roleDenied()
      const old = db.prepare('SELECT ' + accountFields + ' FROM access_accounts WHERE open_id=?').get(open_id)
      if (revision !== (old?.revision ?? 0)) return fail(409, '账号权限已变更，请刷新后重试')
      if (!old && !enabled) return fail(422, '新账号须先启用')
      if (old?.enabled && isManager(old) && (!enabled || !separate && role !== 'admin')) {
        const others = db.prepare('SELECT actor_id,role FROM access_accounts WHERE enabled=1 AND actor_id<>?').all(old.actor_id)
        if (!others.some(isManager)) return fail(409, '至少保留一名启用的人事权限管理员')
      }
      if (old?.role === role && Boolean(old.enabled) === enabled && old.name === name.trim()) return ok({ saved: true })
      const id = old?.actor_id ?? 'hr-' + randomUUID().replaceAll('-', '')
      db.prepare('INSERT INTO access_accounts(open_id,actor_id,name,role,enabled,revision) VALUES(?,?,?,?,?,?) ' +
        'ON CONFLICT(open_id) DO UPDATE SET name=excluded.name,role=excluded.role,enabled=excluded.enabled,revision=excluded.revision')
        .run(open_id, id, name.trim(), role, Number(enabled), revision + 1)
      db.prepare('DELETE FROM auth_sessions WHERE open_id=?').run(open_id)
      audit(db, identity, 'access.update', id, '更改人事权限', { role, enabled })
      return ok({ saved: true })
    }, true)
  }

  return async function route(identity, method, suffix, query, body) {
    if (!identity.actor.manage_access || !identity.active()) return roleDenied()
    if (method === 'GET' && !suffix) return transaction(db, list)
    if (method === 'POST' && !suffix) return save(identity, body)
    if (method === 'GET' && suffix === '/candidates') {
      try { return await candidates(identity, query) }
      catch (error) { return fail(502, '飞书通讯录查询失败，请核对应用权限与人事部门范围') }
    }
    return fail(404, '找不到人事权限操作')
  }
}
