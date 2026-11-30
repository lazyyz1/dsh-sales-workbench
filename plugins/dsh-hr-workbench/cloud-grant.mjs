/** Obtain optional Feishu document permission for the current HR user. */
import { createHash, randomBytes } from 'node:crypto'
import { audit, fail, transaction } from './shared.mjs'

const path = '/hr-archive/api/hr-documents/authorize'
const hash = value => createHash('sha256').update(value)
const token = /^[A-Za-z0-9_-]{32,128}$/
const codePattern = /^[A-Za-z0-9_.%+~-]{1,512}$/
const permittedScopes = new Set(['offline_access', 'bitable:app', 'bitable:app:readonly', 'base:record:create',
  'base:record:update', 'base:record:delete', 'docs:permission.member:auth', 'drive:drive.metadata:readonly',
  'docx:document:readonly', 'docs:document.content:read', 'wiki:wiki:readonly', 'search:docs:read', 'sheets:spreadsheet:readonly'])

export function createCloudGrant(db, provider, config) {
  const { cloudGrantRedirect, cloudDocumentScopes } = config
  if (!cloudGrantRedirect) return { enabled: false }
  const url = URL.parse(cloudGrantRedirect)
  const scopes = [...new Set((cloudDocumentScopes ?? '').split(/\s+/).filter(Boolean))].sort()
  if (!provider || !url || url.pathname !== path + '/callback' || url.search || url.hash || url.username || url.password ||
      url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)) ||
      !scopes.includes('offline_access') || scopes.some(scope => !permittedScopes.has(scope))) {
    throw new Error('请核对飞书文档授权回调及明确列出的用户权限范围')
  }
  const grants = new Map()
  const trim = () => { for (const [id, item] of grants) if (item.until <= Date.now()) grants.delete(id) }
  return {
    enabled: true,
    start(identity) {
      if (!identity.active() || !identity.actor.review_employee_imports) return fail(403, '当前账号无权授权人事云文档')
      trim()
      if (grants.size >= 512) return fail(429, '当前有太多授权请求，请稍后重试')
      const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url')
      grants.set(state, { verifier, owner: identity.identityId, account: identity.loginHash, until: Date.now() + 300_000 })
      const dest = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize')
      dest.search = new URLSearchParams({ client_id: provider.appId, response_type: 'code', redirect_uri: url.href,
        state, code_challenge: hash(verifier).digest('base64url'), code_challenge_method: 'S256', scope: scopes.join(' ') })
      return { status: 303, headers: { Location: dest.href, 'Referrer-Policy': 'no-referrer' } }
    },
    page(params) {
      const state = params.get('state'), code = params.get('code')
      trim()
      if (!token.test(state ?? '') || !codePattern.test(code ?? '') || !grants.has(state)) return fail(409, '文档授权已失效或已取消')
      const nonce = randomBytes(24).toString('base64')
      const script = 'const payload=' + JSON.stringify({ state, code }) + ';' +
        'history.replaceState(null,"","' + path + '/callback");' +
        'fetch("' + path + '/finish",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)})' +
        '.then(async r=>{if(r.ok){location.replace("/?panel=hr-workbench");return};' +
        'document.querySelector("p").textContent=(await r.json()).detail||"授权无法完成，请重新打开工作台";})' +
        '.catch(()=>document.querySelector("p").textContent="授权无法完成，请重新打开工作台");'
      return { status: 200, file: Buffer.from('<!doctype html><meta charset="utf-8"><title>飞书文档授权</title>' +
        '<p role="status">正在核对当前人事登录和飞书文档权限…</p><script nonce="' + nonce + '">' + script + '</script>'),
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors 'none'" } }
    },
    async finish(identity, input) {
      if (!token.test(input.state ?? '') || !codePattern.test(input.code ?? '')) return fail(422, '请重新提交飞书文档授权')
      trim()
      const record = grants.get(input.state)
      if (!record || record.owner !== identity.identityId || record.account !== identity.loginHash || !identity.active() ||
          !identity.actor.review_employee_imports) return fail(403, '授权发起人与当前人事登录不一致')
      grants.delete(input.state)
      let credentials
      try {
        credentials = await provider.authorizeDocument(url.href, input.code, record.verifier, identity.actor.open_id, scopes)
      } catch (error) {
        if (error?.code) console.warn('[hr-cloud-grant]', error.code)
        return fail(502, '飞书未返回可用的文档授权')
      }
      if (!credentials) return fail(403, '飞书授权账号、租户或权限范围不匹配')
      if (!identity.active()) return fail(401, '请重新登录')
      const id = hash(provider.tenantId + ':' + provider.appId + ':' + identity.actor.open_id).digest('hex')
      return transaction(db, () => {
        db.prepare('INSERT INTO feishu_document_grants VALUES (?,hr_encrypt(?),?) ON CONFLICT(identity_key) DO UPDATE SET ' +
          'credentials=excluded.credentials,version=excluded.version')
          .run(id, JSON.stringify(credentials), randomBytes(16).toString('hex'))
        audit(db, identity, 'cloud.permission.granted', identity.actor.id, '授权飞书文档操作', {})
        return { status: 200, body: { authorized: true } }
      }, true)
    },
  }
}
