/** Own Feishu OAuth for the HR panel and exchange verified identities for sidecar-owned sessions. */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { buildAuthorizeUrl, exchangeUserInfo, FeishuAccessDenied } from './feishu-oauth-provider.mjs'

const mount = '/hr-archive'
const authPath = mount + '/api/workbench/auth/feishu'
const loginPath = authPath + '/login'
const callbackPath = authPath + '/callback'
const sessionEndpoint = '/internal/workbench/feishu/session'
const stateCookie = 'hr_workbench_oauth_state'
const sessionCookie = 'hr_workbench_feishu'
const statePattern = /^[A-Za-z0-9_-]{43}$/
const openIdPattern = /^ou_[A-Za-z0-9_-]{1,117}$/
const configId = /^[A-Za-z0-9_-]{1,120}$/
const loopback = new Set(['127.0.0.1', 'localhost'])
const stateLifetime = 300
const maxPending = 256

/** Name of the workbench OAuth plugin in the archive overlay. */
export const name = 'hr-feishu-auth'
/** Use the Web profile's normal route admission for both OAuth routes. */
export const inject = ['webServer']

function setup(config) {
  const upstream = new URL(config.serviceOrigin)
  if (upstream.protocol !== 'http:' || !loopback.has(upstream.hostname)
    || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash) {
    throw new Error('hr-feishu-auth: use a loopback HTTP origin for the private workbench session exchange')
  }
  const redirectUri = config.redirectUri?.trim()
  const redirect = new URL(redirectUri)
  const secure = redirect.protocol === 'https:'
  if (redirect.pathname !== callbackPath || redirect.username || redirect.password || /[?#]/.test(redirectUri)
    || (!secure && (redirect.protocol !== 'http:' || !loopback.has(redirect.hostname)))) {
    throw new Error('hr-feishu-auth: HR_FEISHU_REDIRECT_URI must be the mounted callback over HTTPS or loopback HTTP')
  }
  const appSecret = process.env.HR_FEISHU_APP_SECRET?.trim()
  if (!configId.test(config.appId?.trim() ?? '') || !configId.test(config.tenantKey?.trim() ?? '')
    || !appSecret || !['v2', 'v3'].includes(config.tokenVersion)) {
    throw new Error('hr-feishu-auth: check HR_FEISHU_APP_ID, HR_FEISHU_APP_SECRET, HR_FEISHU_TENANT_KEY and HR_FEISHU_OAUTH_TOKEN_VERSION')
  }
  return { appId: config.appId.trim(), appSecret, tenantKey: config.tenantKey.trim(),
    redirectUri, redirect, secure, tokenVersion: config.tokenVersion, rootFeishuSession: config.rootFeishuSession,
    documentScopes: config.documentScopes,
    sessionUrl: new URL(sessionEndpoint, upstream) }
}

function readCookie(request, name) {
  const prefix = name + '='
  return request.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(prefix))?.slice(prefix.length) ?? ''
}

function oauthCookie(value, age, secure) {
  return `${stateCookie}=${value}; Path=${authPath}; Max-Age=${age}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
}

function finish(response, secure, result, issuedCookie) {
  const cookies = [oauthCookie('', 0, secure)]
  if (issuedCookie) {
    if (/; Path=\/(?=;|$)/i.test(issuedCookie)) {
      cookies.push(`${sessionCookie}=; Path=${mount}; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`)
    }
    cookies.push(issuedCookie)
  }
  const target = new URLSearchParams({ panel: 'hr-workbench' })
  if (result) target.set('login', result)
  response.writeHead(303, { Location: '/?' + target, 'Set-Cookie': cookies }).end()
}

async function issueSession(settings, credential, user, request, entry, signal) {
  const headers = { authorization: credential, 'content-type': 'application/json' }
  const previous = readCookie(request, sessionCookie)
  if (statePattern.test(previous)) headers.cookie = sessionCookie + '=' + previous
  const response = await fetch(settings.sessionUrl, {
    method: 'POST', headers, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    body: JSON.stringify({ app_id: settings.appId, tenant_key: user.tenant_key, open_id: user.open_id,
      name: typeof user.name === 'string' ? [...user.name.trim()].slice(0, 100).join('') : '',
      document_token: user.documentToken, document_expires_in: user.documentExpiresIn,
      document_refresh_token: user.documentRefreshToken, document_refresh_expires_in: user.documentRefreshExpiresIn,
      remember: entry.remember, reauthorize: entry.reauthorize }),
  })
  await response.body?.cancel()
  if (response.status === 403) return null
  const cookies = response.headers.getSetCookie()
  const cookie = cookies.find(value => value.startsWith(sessionCookie + '=') && /; Path=\/(?=;|$)/i.test(value))
  if (response.status !== 204 || cookies.length !== 1 || !cookie) throw new Error('Workbench session exchange failed')
  return settings.rootFeishuSession ? cookie : cookie.replace(/; Path=\/(?=;|$)/i, '; Path=' + mount)
}

/**
 * Register exact OAuth routes without changing DSH's own browser authentication.
 * @param {import('@deepseek-ai/cordis').Context} ctx - The workbench's Web host context.
 * @param {{serviceOrigin: string, hostKeyFile: string, appId: string,
 *          tenantKey: string, redirectUri: string, tokenVersion: 'v2' | 'v3',
 *          rootFeishuSession?: boolean, documentScopes?: string}} config - OAuth and sidecar settings.
 * @returns {void}
 */
export function apply(ctx, config) {
  const settings = setup(config)
  ctx.effect(async () => {
    const key = await readFile(config.hostKeyFile)
    if (key.length !== 32) throw new Error('hr-feishu-auth: HR_FEISHU_HOST_KEY_FILE must contain exactly 32 random bytes')
    const credential = 'Bearer ' + key.toString('hex')
    const pending = new Map()
    const unload = new AbortController()
    const active = new Set()

    function login(request, response) {
      const params = new URL(request.url, settings.redirect).searchParams
      const reauthorize = params.get('reauthorize') === '1'
      const remember = params.get('remember') === '1'
      const explicitConsent = reauthorize || params.get('mode') === 'scan'
      if (request.headers.host?.toLowerCase() !== settings.redirect.host.toLowerCase()) {
        const redirect = new URL(loginPath, settings.redirect)
        if (explicitConsent) redirect.searchParams.set('mode', 'scan')
        if (remember) redirect.searchParams.set('remember', '1')
        if (reauthorize) redirect.searchParams.set('reauthorize', '1')
        response.writeHead(303, { Location: redirect.href }).end()
        return
      }
      const now = performance.now()
      for (const [state, entry] of pending) if (entry.expires <= now) pending.delete(state)
      pending.delete(readCookie(request, stateCookie))
      if (pending.size >= maxPending) {
        response.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify({ detail: '登录请求较多，请稍后重试' }))
        return
      }
      const state = randomBytes(32).toString('base64url')
      const verifier = randomBytes(48).toString('base64url')
      pending.set(state, { verifier, expires: now + stateLifetime * 1000, remember, reauthorize })
      response.writeHead(303, {
        Location: buildAuthorizeUrl(settings, state, verifier, explicitConsent),
        'Set-Cookie': oauthCookie(state, stateLifetime, settings.secure),
      }).end()
    }

    async function callback(request, response) {
      const params = new URL(request.url, settings.redirect).searchParams
      const state = params.get('state') ?? ''
      const cookie = readCookie(request, stateCookie)
      if (!statePattern.test(state) || !statePattern.test(cookie) || !timingSafeEqual(Buffer.from(state), Buffer.from(cookie))) {
        finish(response, settings.secure, 'state')
        return
      }
      const entry = pending.get(state)
      pending.delete(state)
      if (!entry || entry.expires <= performance.now()) {
        finish(response, settings.secure, 'state')
        return
      }
      const code = params.get('code')
      if (params.has('error') || !code || code.length > 1024) {
        finish(response, settings.secure, 'cancelled')
        return
      }
      const disconnect = new AbortController()
      const onClose = () => disconnect.abort()
      response.once('close', onClose)
      const signal = AbortSignal.any([unload.signal, disconnect.signal])
      try {
        const user = await exchangeUserInfo(settings, code, entry.verifier, fetch, signal)
        if (signal.aborted) return
        if (user.tenant_key !== settings.tenantKey || typeof user.open_id !== 'string' || !openIdPattern.test(user.open_id)) {
          finish(response, settings.secure, 'denied')
          return
        }
        const issued = await issueSession(settings, credential, user, request, entry, signal)
        if (!signal.aborted) finish(response, settings.secure, issued ? null : 'denied', issued)
      } catch (error) {
        // The callback code is single-use, including after a provider or sidecar timeout.
        if (!signal.aborted) finish(response, settings.secure, error instanceof FeishuAccessDenied ? 'denied' : 'provider')
      } finally {
        response.off('close', onClose)
      }
    }

    const get = handler => (request, response) => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Referrer-Policy', 'no-referrer')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end()
        return
      }
      return handler(request, response)
    }
    const removeLogin = ctx.webServer.register({ kind: 'exact', path: loginPath, auth: 'required', handler: get(login) })
    let removeCallback
    try {
      removeCallback = ctx.webServer.register({ kind: 'exact', path: callbackPath, auth: 'required', handler: get((request, response) => {
        const operation = callback(request, response)
        active.add(operation)
        return operation.finally(() => active.delete(operation))
      }) })
    } catch (error) {
      removeLogin()
      throw error
    }
    return async () => {
      removeCallback()
      removeLogin()
      unload.abort()
      pending.clear()
      await Promise.allSettled(active)
    }
  }, 'workbench Feishu OAuth routes')
}
