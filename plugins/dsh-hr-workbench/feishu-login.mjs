/** Exchange a Feishu device authorization for an independent HR session. */
import { randomBytes } from 'node:crypto'
import { feishuQrData } from './feishu-qr.mjs'
import { issueHrSession, readCookie, sessionCookie } from './identity.mjs'
import { fail } from './shared.mjs'

const accountsOrigin = 'https://accounts.feishu.cn'
const api = 'https://open.feishu.cn/open-apis'
const cookie = 'hr_feishu_scan'
const path = '/hr-archive/api/workbench/auth/feishu'
const flowLimit = 64
const scope = 'contact:user.employee_id:readonly'
const invalidProvider = () => fail(502, '飞书未确认本次登录，请重试')
const expired = () => fail(410, '飞书二维码已过期')

function seconds(value, fallback, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, Number(value) || fallback))
}

/** Create the Feishu scan and polling routes for one HR plugin instance. */
export function createFeishuLogin(db, policy, secret, shutdown) {
  if (secret !== undefined && (!/^[!-~]{12,350}$/.test(secret))) throw new Error('人事飞书登录密钥格式无效')
  const flows = new Map()
  let starting = 0

  async function request(url, form, authorization) {
    const response = await fetch(url, {
      method: form ? 'POST' : 'GET',
      headers: { ...(form && { 'content-type': 'application/x-www-form-urlencoded' }),
        ...(authorization && { authorization }) },
      ...(form && { body: new URLSearchParams(form) }),
      redirect: 'error', signal: AbortSignal.any([shutdown, AbortSignal.timeout(14_000)]),
    })
    if (response.status >= 500) throw new Error('Feishu unavailable')
    return await response.json()
  }

  function pending(flow, headers) {
    return { body: { phase: 'scan', qr: flow.qr, url: flow.url, interval: flow.interval }, headers }
  }

  function finish(key, secure, result, login) {
    flows.delete(key)
    const headers = [sessionCookie(cookie, '', path, 0, secure)]
    if (login) headers.push(login)
    return { ...result, headers: { 'Set-Cookie': headers } }
  }

  async function start(secure, current) {
    if (current) return pending(current)
    if (flows.size + starting >= flowLimit) return fail(429, '扫码请求较多，请稍后重试')
    starting++
    try {
      const response = await request(accountsOrigin + '/oauth/v1/device_authorization', { client_id: policy.appId, scope },
        'Basic ' + Buffer.from(policy.appId + ':' + secret).toString('base64'))
      const url = typeof response?.verification_uri_complete === 'string' && URL.parse(response.verification_uri_complete)
      if (!url || ![accountsOrigin, 'https://open.feishu.cn'].includes(url.origin) || url.username || url.password ||
          typeof response.device_code !== 'string' || !response.device_code) return invalidProvider()
      const lifetime = seconds(response.expires_in ?? response.expire_in, 300, 30, 900)
      const interval = seconds(response.interval, 5, 5, 60)
      const key = randomBytes(32).toString('base64url')
      const now = Date.now()
      const flow = { code: response.device_code, url: url.href, qr: feishuQrData(url.href), interval,
        until: now + lifetime * 1000, next: now + interval * 1000, busy: false }
      flows.set(key, flow)
      return pending(flow, { 'Set-Cookie': sessionCookie(cookie, key, path, lifetime, secure) })
    } catch (error) {
      if (shutdown.aborted) return fail(503, '人事登录服务正在重启')
      return invalidProvider()
    } finally {
      starting--
    }
  }

  async function poll(key, flow, headers, secure) {
    if (!flow) return finish(key, secure, expired())
    if (flow.busy || flow.next > Date.now()) return pending(flow)
    flow.busy = true
    flow.next = Date.now() + flow.interval * 1000
    try {
      if (!flow.token) {
        const token = await request(api + '/authen/v2/oauth/token', {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: flow.code,
          client_id: policy.appId, client_secret: secret,
        })
        if (token?.error === 'slow_down') {
          flow.interval = Math.min(60, flow.interval + 5)
          flow.next = Date.now() + flow.interval * 1000
        }
        if (['authorization_pending', 'slow_down'].includes(token?.error)) return pending(flow)
        if (['expired_token', 'invalid_grant'].includes(token?.error)) return finish(key, secure, expired())
        if (token?.error === 'access_denied') return finish(key, secure, fail(403, '飞书未批准此次登录'))
        if (typeof token?.access_token !== 'string' || !token.access_token || (token.code ?? 0) !== 0 ||
            String(token.token_type ?? 'bearer').toLowerCase() !== 'bearer') return finish(key, secure, invalidProvider())
        flow.token = token.access_token
      }
      const profile = await request(api + '/authen/v1/user_info', undefined, 'Bearer ' + flow.token)
      if (flow.until <= Date.now() || shutdown.aborted) return finish(key, secure, expired())
      if (profile?.code !== 0 || !profile.data) return finish(key, secure, invalidProvider())
      // 人事隔离实例只接受与公司会话同一租户、同一员工的扫码结果。
      const tenant = process.env.DSH_OFFICE_HR_TENANT, user = process.env.DSH_OFFICE_HR_USER
      if ((tenant || user) && (!tenant || !user || profile.data.tenant_key !== tenant || profile.data.user_id !== user)) {
        return finish(key, secure, fail(403, '请使用登录公司工作台的同一个飞书账号扫码', { code: 'HR_EMPLOYEE_MISMATCH' }))
      }
      const login = issueHrSession(db, policy, profile.data, headers, secure)
      if (!login) return finish(key, secure, fail(403, '该飞书账号没有人事工作台权限', { code: 'HR_ACCOUNT_DENIED' }))
      return finish(key, secure, { body: { phase: 'signed-in' } }, login)
    } catch (error) {
      if (shutdown.aborted) return fail(503, '人事登录服务正在重启')
      return finish(key, secure, invalidProvider())
    } finally {
      flow.busy = false
    }
  }

  return { configured: Boolean(secret), async route(action, headers, secure) {
    if (!secret) return fail(503, '人事飞书应用尚未配置')
    for (const [key, flow] of flows) if (flow.until <= Date.now() && !flow.busy) flows.delete(key)
    const key = readCookie(headers, cookie)
    const flow = flows.get(key)
    return action === 'start' ? start(secure, flow) : poll(key, flow, headers, secure)
  } }
}
