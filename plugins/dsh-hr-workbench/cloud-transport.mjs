/** Fixed-origin Feishu document requests for the configured company application. */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

const api = 'https://open.feishu.cn'
const maxResponse = 12 * 1024 * 1024
export class FeishuRejected extends Error {
  constructor(code, status) {
    super('飞书明确拒绝了该操作')
    this.feishuCode = String(code)
    this.status = status
  }
}

/** Connect using a configuration file or an application credential already held by the host. */
export function createCloudTransport(source, company, shutdown, request = fetch) {
  if (!source) return null
  if (typeof source === 'string' && !isAbsolute(source)) throw new Error('请提供飞书云文档应用配置的绝对路径')
  const config = typeof source === 'string' ? JSON.parse(readFileSync(source, 'utf8').replace(/^\uFEFF/, '')) : source
  const { appId, appSecret, tenantId } = config
  if (tenantId !== company || !/^cli_[A-Za-z0-9]{8,64}$/.test(appId ?? '') ||
      typeof appSecret !== 'string' || !appSecret.trim()) throw new Error('飞书云文档应用须属于当前登录租户')
  let token, expires = 0, flight
  async function json(path, method, data, query, authorization) {
    if (typeof path !== 'string' || !path.startsWith('/open-apis/') || path.includes('..') || /[?#\\]/.test(path)) {
      throw new Error('飞书请求路径无效')
    }
    const url = new URL(path, api)
    if (query) url.search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))
    const reply = await request(url, { method, redirect: 'error', signal: AbortSignal.any([shutdown, AbortSignal.timeout(25_000)]),
      headers: { ...(authorization && { Authorization: 'Bearer ' + authorization }), ...(data !== undefined && { 'Content-Type': 'application/json' }) },
      ...(data !== undefined && { body: JSON.stringify(data) }) })
    const frames = [], stream = reply.body?.getReader()
    let size = 0
    try {
      if (stream) for (;;) {
        const { value, done } = await stream.read()
        if (done) break
        size += value.length
        if (size > maxResponse) { await stream.cancel(); throw new Error('飞书响应超出核对容量') }
        frames.push(value)
      }
    } finally { stream?.releaseLock() }
    const body = JSON.parse(Buffer.concat(frames, size).toString('utf8'))
    if (Number.isInteger(body?.code) && body.code !== 0 && reply.status < 500) throw new FeishuRejected(body.code, reply.status)
    if (!reply.ok || body?.code !== 0) throw new Error('飞书未返回可核对的结果')
    return body
  }
  async function credential() {
    if (token && Date.now() < expires) return token
    if (!flight) flight = json('/open-apis/auth/v3/tenant_access_token/internal', 'POST', { app_id: appId, app_secret: appSecret })
      .then(body => {
        if (typeof body.tenant_access_token !== 'string' || !body.tenant_access_token) throw new Error('飞书应用鉴权未完成')
        token = body.tenant_access_token
        expires = Date.now() + Math.max(0, Number(body.expire ?? 1800) - 60) * 1000
        return token
      }).finally(() => { flight = undefined })
    return flight
  }
  const renewals = new Map()
  const hash = value => createHash('sha256').update(value).digest('hex')
  const bearerValid = value => typeof value === 'string' && /^[!-~]{1,8192}$/.test(value)
  const userApi = token => ({ async request(method, path, data, query) {
    return (await json(path, method, data, query, token)).data ?? {}
  } })
  return { appId, tenantId: company, async request(method, path, data, query) {
    const result = await json(path, method, data, query, await credential())
    return result.data ?? {}
  }, async authorizeDocument(redirect, code, verifier, openId, scopes) {
    const reply = await request('https://accounts.feishu.cn/oauth/v3/token', { method: 'POST', redirect: 'error',
      signal: AbortSignal.any([shutdown, AbortSignal.timeout(10_000)]), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: appId, client_secret: appSecret, redirect_uri: redirect }),
    })
    const res = await reply.json()
    const granted = typeof res?.scope === 'string' ? res.scope.split(/\s+/) : []
    const refresh = res?.refresh_token_expires_in ?? res?.refresh_expires_in
    if (!reply.ok || res?.code !== 0 || !bearerValid(res.access_token) || !bearerValid(res.refresh_token) ||
        !Number.isInteger(res.expires_in) || res.expires_in <= 0 || !Number.isInteger(refresh) || refresh <= 0 ||
        !scopes.every(scope => granted.includes(scope))) return null
    const person = await json('/open-apis/authen/v1/user_info', 'GET', undefined, undefined, res.access_token)
    if (person.data?.tenant_key !== company || person.data?.open_id !== openId) return null
    const at = Date.now() / 1000
    return { access: res.access_token, refresh: res.refresh_token, access_until: at + res.expires_in,
      refresh_until: at + refresh, epoch: randomUUID().replaceAll('-', ''), scope_key: hash(scopes.join(' ')) }
  }, async delegated(db, identity, scopes) {
    if (!scopes || !identity.actor.open_id) return null
    const key = hash(company + ':' + appId + ':' + identity.actor.open_id), scopeKey = hash([...new Set(scopes.split(/\s+/).filter(Boolean))].sort().join(' '))
    const existing = db.prepare('SELECT hr_decrypt(credentials) AS data,version FROM feishu_document_grants WHERE identity_key=?').get(key)
    if (!existing) return null
    const entry = JSON.parse(existing.data), now = Date.now() / 1000
    if (entry.scope_key !== scopeKey) return null
    if (bearerValid(entry.access) && entry.access_until > now) return userApi(entry.access)
    if (!bearerValid(entry.refresh) || entry.refresh_until <= now) return null
    let pending = renewals.get(key)
    if (!pending) {
      pending = (async () => {
        const response = await request('https://accounts.feishu.cn/oauth/v3/token', {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([shutdown, AbortSignal.timeout(10_000)]),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', client_id: appId, client_secret: appSecret, refresh_token: entry.refresh }),
        })
        const body = await response.json()
        const renewFor = body.refresh_token_expires_in ?? body.refresh_expires_in
        if (!response.ok || body.code !== 0 || !bearerValid(body.access_token) || !bearerValid(body.refresh_token) ||
            !Number.isInteger(renewFor) || renewFor <= 0 || !Number.isInteger(body.expires_in) || body.expires_in <= 0) return null
        const at = Date.now() / 1000
        const rotated = { ...entry, access: body.access_token, refresh: body.refresh_token,
          access_until: at + body.expires_in, refresh_until: at + renewFor }
        const result = db.prepare('UPDATE feishu_document_grants SET credentials=hr_encrypt(?),version=? WHERE identity_key=? AND version=?')
          .run(JSON.stringify(rotated), randomUUID().replaceAll('-', ''), key, existing.version)
        return result.changes ? body.access_token : null
      })().finally(() => renewals.delete(key))
      renewals.set(key, pending)
    }
    const rotated = await pending
    return rotated ? userApi(rotated) : null
  } }
}
