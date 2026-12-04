import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'

export const hrIdentityHeader = 'x-office-hr-identity'
const lifetime = 30_000
const employeeId = /^P-[\w-]{1,77}$/
const userId = /^[\w.@-]{1,128}$/
const tenantId = /^[\w-]{1,128}$/

function sessionKey(cookie) {
  const values = String(cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith('sales_workbench='))
  const token = values.length === 1 && values[0].slice('sales_workbench='.length)
  return token && createHash('sha256').update(token).digest('hex')
}

// 私钥只在当前网关进程内使用，员工实例仅持有公钥。重启网关后旧声明自然失效。
export function createHrSigner(now = Date.now) {
  const keys = generateKeyPairSync('ed25519')
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  function issue(session, cookie, method, path) {
    const claims = { employeeId: session.personId, name: session.employee?.name, tenant: session.tenantId,
      userId: session.feishuUserId, role: session.pluginRoles?.hr, loginHash: sessionKey(cookie),
      method, path, issued: now(), nonce: randomUUID() }
    if (!valid(claims)) throw new Error('核心返回的人事员工身份不完整')
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
    return payload + '.' + sign(null, Buffer.from(payload), keys.privateKey).toString('base64url')
  }
  return { publicKey, issue }
}

function valid(row) {
  return typeof row.employeeId === 'string' && employeeId.test(row.employeeId) &&
    typeof row.userId === 'string' && userId.test(row.userId) && typeof row.tenant === 'string' && tenantId.test(row.tenant) &&
    typeof row.name === 'string' && row.name.trim().length > 0 && row.name.length <= 256 &&
    ['admin', 'reviewer', 'staff'].includes(row.role) && /^[a-f0-9]{64}$/.test(row.loginHash)
}

export function createHrVerifier({ publicKey, employeeId, tenant, userId }, now = Date.now) {
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), type: 'spki', format: 'der' })
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('公司网关公钥格式有误')
  const seen = new Map()
  return request => {
    const token = request.headers[hrIdentityHeader]
    if (typeof token !== 'string' || token.length > 16384) return null
    const match = /^([\w-]+)\.([\w-]{86})$/.exec(token)
    if (!match || !verify(null, Buffer.from(match[1]), key, Buffer.from(match[2], 'base64url'))) return null
    let claims
    try { claims = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) } catch { return null }
    const at = now()
    if (!claims || !valid(claims) || claims.employeeId !== employeeId || claims.tenant !== tenant || claims.userId !== userId ||
        claims.method !== request.method || claims.path !== request.url || claims.loginHash !== sessionKey(request.headers.cookie) ||
        !Number.isSafeInteger(claims.issued) || claims.issued > at + 2000 || claims.issued + lifetime <= at ||
        typeof claims.nonce !== 'string' || !/^[a-f\d-]{36}$/.test(claims.nonce)) return null
    for (const [nonce, until] of seen) if (until <= at) seen.delete(nonce)
    if (seen.has(claims.nonce)) return null
    seen.set(claims.nonce, claims.issued + lifetime)
    return claims
  }
}
