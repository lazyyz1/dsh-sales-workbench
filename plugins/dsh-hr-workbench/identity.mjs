/** Resolve independent, tenant-bound HR sessions against the current HR access accounts. */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { audit, transaction } from './shared.mjs'
import { getHrOfficeAccount } from './office-accounts.mjs'

const cookieName = 'hr_harness_session'
const cookiePath = '/hr-archive/api'
const lifetime = 8 * 60 * 60

/** Extract a random token issued by this plugin from a browser cookie header. */
export function readCookie(header, name) {
  const matches = String(header ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(name + '='))
  const token = matches.length === 1 ? matches[0].slice(name.length + 1) : ''
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : ''
}

/** Serialize a narrowly scoped, browser-managed login cookie. */
export function sessionCookie(name, token, path, age, secure) {
  return name + '=' + token + '; Path=' + path + '; HttpOnly; SameSite=Strict; Max-Age=' + age + (secure ? '; Secure' : '')
}

/** Resolve the bound Feishu app and any explicit legacy role overrides. */
export function readIdentityPolicy(db, file, officeTenant) {
  const binding = db.prepare("SELECT value FROM workbench_settings WHERE key='auth_binding'").get()?.value
  const parts = /^([A-Za-z0-9_-]+):(cli_[A-Za-z0-9]+)$/.exec(binding ?? '')
  if (officeTenant) {
    if (parts && parts[1] !== officeTenant) throw new Error('公司网关与原人事库所属飞书租户不一致')
    return { tenantId: officeTenant, accessOwners: null, hrBusinessActors: new Set() }
  }
  if (!parts) throw new Error('人事数据库缺少原飞书租户和应用绑定')
  if (file && !isAbsolute(file)) throw new Error('请提供人事角色配置的绝对路径')
  const policy = file ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {}
  if (policy.tenantId !== undefined && policy.tenantId !== parts[1]) throw new Error('人事角色配置与数据库租户不一致')
  const find = db.prepare('SELECT 1 FROM access_accounts WHERE actor_id=?')
  for (const ids of [policy.accessOwners ?? [], policy.hrBusinessActors ?? []]) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !find.get(id))) {
      throw new Error('人事角色配置必须关联现有账号')
    }
  }
  const mode = db.prepare("SELECT value FROM workbench_settings WHERE key='access_policy'").get()?.value
  if (['department', 'feishu_owners'].includes(mode) && !policy.accessOwners?.length) {
    throw new Error('现有数据库要求配置原有访问管理员')
  }
  return { tenantId: parts[1], appId: parts[2], accessOwners: policy.accessOwners === undefined ? null : new Set(policy.accessOwners),
    hrBusinessActors: new Set(policy.hrBusinessActors ?? []) }
}

function accountPermissions(account, policy) {
  const full = policy.hrBusinessActors.has(account.id)
  const privileged = full || ['admin', 'reviewer'].includes(account.role)
  return { view_sensitive: privileged, maintain_templates: privileged, review_employee_imports: privileged, export_sensitive: privileged,
    manage_access: policy.accessOwners === null ? account.role === 'admin' : policy.accessOwners.has(account.id),
    manage_sync: full || account.role === 'admin', view_attendance: privileged, manage_attendance: privileged }
}

function hash(token) {
  return createHash('sha256').update('harness-hr:' + token).digest('hex')
}

// 签名只在请求进入实例时消费一次。后续复验重新读取同一员工的实际人事账号与权限版本。
export function resolveOfficeIdentity(db, policy, claims, currentSession) {
  const denied = { status: 401, detail: '请通过公司工作台登录人事岗位' }
  if (!claims || claims.tenant !== policy.tenantId) return denied
  const lookup = () => getHrOfficeAccount(db, claims)
  const account = lookup()
  if (!account || account.role !== claims.role) return { status: 403, detail: '人事权限已变更，请重新进入工作台' }
  let revoked = false
  const active = () => {
    if (revoked) return false
    const row = lookup()
    return Boolean(row && row.id === account.id && row.role === account.role && row.revision === account.revision)
  }
  return {
    status: 200, actor: { ...account, name: claims.name, ...accountPermissions(account, policy) },
    // 原审核、档案和审计仍使用这个历史所有者键，新权限匹配始终使用租户与 user_id。
    identityId: `feishu:${policy.tenantId}:${account.open_id}`, loginHash: claims.loginHash, active,
    async revalidate() {
      const session = await currentSession()
      if (session?.tenantId !== claims.tenant || session.feishuUserId !== claims.userId ||
          session.personId !== claims.employeeId || session.pluginRoles?.hr !== claims.role) revoked = true
      return active()
    },
  }
}

export function readOfficeSession(request, coreUrl, token, fetcher = fetch) {
  const cookie = String(request.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith('sales_workbench='))
  return async () => {
    if (cookie.length !== 1 || !coreUrl || !token) return null
    try {
      const answer = await fetcher(new URL('/internal/office-session', coreUrl), {
        headers: { cookie: cookie[0], authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(5000),
      })
      return answer.ok ? await answer.json() : null
    } catch { return null }
  }
}

/** Read the current HR account from a hashed, unexpired Harness HR session. */
export function resolveIdentity(cookie, db, policy) {
  const token = readCookie(cookie, cookieName)
  if (!token) return { status: 401, detail: '请登录人事飞书' }
  const loginHash = hash(token)
  const lookup = db.prepare(`SELECT a.actor_id AS id, a.name, a.open_id, a.role, a.revision
    FROM auth_sessions s JOIN access_accounts a USING(open_id)
    WHERE s.token_hash=? AND s.expires_at>? AND a.enabled=1`)
  const currentAccount = () => lookup.get(loginHash, Date.now() / 1000)
  const account = currentAccount()
  if (!account) return { status: 401, detail: '请重新登录人事飞书' }
  const active = () => {
    const current = currentAccount()
    return current?.revision === account.revision && current.id === account.id && current.role === account.role
  }
  return { status: 200, actor: { ...account, ...accountPermissions(account, policy) }, active, loginHash,
    identityId: `feishu:${policy.tenantId}:${account.open_id}` }
}

/** Issue a new session only to an enabled account bound to the verified application. */
export function issueHrSession(db, policy, profile, cookie, secure) {
  if (profile.tenant_key !== policy.tenantId || typeof profile.open_id !== 'string' ||
      !/^ou_[A-Za-z0-9_-]+$/.test(profile.open_id)) return undefined
  const token = randomBytes(32).toString('base64url')
  return transaction(db, () => {
    const account = db.prepare('SELECT actor_id AS id, name FROM access_accounts WHERE open_id=? AND enabled=1').get(profile.open_id)
    if (!account) return undefined
    const now = Date.now() / 1000
    const previous = readCookie(cookie, cookieName)
    db.prepare('DELETE FROM auth_sessions WHERE expires_at<=? OR token_hash=?').run(now, hash(previous))
    db.prepare('INSERT INTO auth_sessions(token_hash,open_id,expires_at) VALUES (?,?,?)').run(hash(token), profile.open_id, now + lifetime)
    const identity = { actor: account, identityId: `feishu:${policy.tenantId}:${profile.open_id}` }
    audit(db, identity, 'auth.login', identity.identityId, '飞书账号登录', {})
    return sessionCookie(cookieName, token, cookiePath, lifetime, secure)
  }, true)
}

/** Revoke this HR cookie without affecting sales or legacy sessions. */
export function logoutHrSession(db, policy, cookie, secure) {
  const token = readCookie(cookie, cookieName)
  if (token) transaction(db, () => {
    const identity = resolveIdentity(cookie, db, policy)
    db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(hash(token))
    if (identity.status === 200) audit(db, identity, 'auth.logout', identity.identityId, '飞书账号退出登录', {})
  }, true)
  return sessionCookie(cookieName, '', cookiePath, 0, secure)
}
