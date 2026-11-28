/**
 * Feishu authorization-code transport adapted from @jianghuifr/dsh-feishu-auth 0.2.1.
 * See feishu-oauth-MIT.txt for the source and license.
 */
import { createHash } from 'node:crypto'

const authorizeEndpoint = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize'
const tokenEndpoints = {
  v2: 'https://open.feishu.cn/open-apis/authen/v2/oauth/token',
  v3: 'https://accounts.feishu.cn/oauth/v3/token',
}
const userInfoEndpoint = 'https://open.feishu.cn/open-apis/authen/v1/user_info'
const responseLimit = 64 * 1024

/** Feishu denied the user's use of the configured app. */
export class FeishuAccessDenied extends Error {}

/**
 * Construct the Feishu authorization URL using the same verifier as the token exchange.
 * @param {{ appId: string, redirectUri: string, documentScopes?: string }} config - Application, callback and optional read scopes.
 * @param {string} state - The browser-bound one-time state.
 * @param {string} verifier - The PKCE verifier kept by the host.
 * @param {boolean} explicitConsent - Request Feishu's authorization confirmation page.
 * @returns {string} The provider URL.
 */
export function buildAuthorizeUrl(config, state, verifier, explicitConsent) {
  const url = new URL(authorizeEndpoint)
  url.search = new URLSearchParams({
    client_id: config.appId,
    response_type: 'code',
    redirect_uri: config.redirectUri,
    state,
    code_challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  if (explicitConsent) url.searchParams.set('prompt', 'consent')
  if (config.documentScopes) url.searchParams.set('scope', config.documentScopes)
  return url.href
}

async function readJson(url, init, fetchImpl, signal) {
  const response = await fetchImpl(new URL(url), {
    ...init,
    headers: { accept: 'application/json', ...init.headers },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  if (!response.ok && response.status !== 400) {
    await response.body?.cancel()
    throw new Error('Feishu rejected the OAuth request')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > responseLimit) throw new Error('Feishu OAuth response exceeds the size limit')
    chunks.push(chunk)
  }
  const json = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (json?.code === 20010) throw new FeishuAccessDenied('Feishu app is unavailable to the user')
  if (!response.ok || json === null || typeof json !== 'object' || Array.isArray(json) || json.code !== 0) {
    throw new Error('Feishu rejected the OAuth exchange')
  }
  return json.data && typeof json.data === 'object' ? { ...json, ...json.data } : json
}

async function exchangeCode(config, code, verifier, fetchImpl, signal) {
  const fields = {
    grant_type: 'authorization_code',
    client_id: config.appId,
    client_secret: config.appSecret,
    code,
    redirect_uri: config.redirectUri,
    code_verifier: verifier,
  }
  const json = config.tokenVersion === 'v2'
  const token = await readJson(tokenEndpoints[config.tokenVersion], {
    method: 'POST',
    headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
    body: json ? JSON.stringify(fields) : new URLSearchParams(fields),
  }, fetchImpl, signal)
  if (typeof token.access_token !== 'string' || !/^[!-~]+$/.test(token.access_token)) {
    throw new Error('Feishu did not return a valid user access token')
  }
  return token
}

async function fetchUserInfo(accessToken, fetchImpl, signal) {
  return readJson(userInfoEndpoint, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  }, fetchImpl, signal)
}

/**
 * Read the authenticated identity and the optional user grant for the private workbench exchange.
 * @param {{ appId: string, appSecret: string, redirectUri: string, tokenVersion: 'v2' | 'v3',
 *   documentScopes?: string }} config - OAuth application and optional read permissions.
 * @param {string} code - The callback code.
 * @param {string} verifier - The verifier associated with the consumed state.
 * @param {typeof fetch} fetchImpl - The provider transport.
 * @param {AbortSignal} signal - The sign-in request lifetime.
 * @returns {Promise<{open_id: unknown, name: unknown, tenant_key: unknown, documentToken?: string,
 *   documentExpiresIn?: number, documentRefreshToken?: string, documentRefreshExpiresIn?: number}>} Feishu identity and server-only credentials.
 */
export async function exchangeUserInfo(config, code, verifier, fetchImpl, signal) {
  const token = await exchangeCode(config, code, verifier, fetchImpl, signal)
  const { open_id, name, tenant_key } = await fetchUserInfo(token.access_token, fetchImpl, signal)
  if (config.documentScopes && token.access_token.length <= 8192 && Number.isSafeInteger(token.expires_in) && token.expires_in > 0) {
    const refreshExpiry = token.refresh_token_expires_in ?? token.refresh_expires_in
    const renewable = config.documentScopes.split(/\s+/u).includes('offline_access')
      && typeof token.refresh_token === 'string' && /^[!-~]{1,8192}$/u.test(token.refresh_token)
      && Number.isSafeInteger(refreshExpiry) && refreshExpiry > 0
    return { open_id, name, tenant_key, documentToken: token.access_token, documentExpiresIn: token.expires_in,
      ...renewable ? { documentRefreshToken: token.refresh_token, documentRefreshExpiresIn: refreshExpiry } : {} }
  }
  return { open_id, name, tenant_key }
}
