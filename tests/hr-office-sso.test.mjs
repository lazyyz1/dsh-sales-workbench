import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs'
import { apply } from '../plugins/dsh-hr-workbench/index.js'
import { ensureHrOfficeSchema } from '../plugins/dsh-hr-workbench/office-accounts.mjs'
import { createHrSigner, createHrVerifier, hrIdentityHeader } from '../plugins/dsh-hr-workbench/office-proof.mjs'

test('部署的人事客户端只使用公司登录和注销入口', () => {
  const bundle = readFileSync(new URL('../plugins/dsh-hr-workbench/client-modules/ui-hr-shell/lib/client.js', import.meta.url), 'utf8')
  assert.match(bundle, /new URL\("\/office-login",document\.baseURI\)/)
  assert.match(bundle, /fetch\("\/office-api\/logout",\{method:"POST",credentials:"same-origin"/)
  assert.match(bundle, /location\.replace\("\/office-login"\)/)
  assert.doesNotMatch(bundle, /api\/workbench\/auth\/feishu|HrFeishuSignIn/)
})

const employee = { personId: 'P-hr', employee: { name: '崔测试' }, tenantId: 'tenant-test', feishuUserId: 'u-test', pluginRoles: { hr: 'admin' } }
const cookie = 'sales_workbench=' + randomBytes(24).toString('base64url')
const sessionPath = '/hr-archive/api/workbench/session'
const accessPath = '/hr-archive/api/workbench/tasks'

test('人事身份声明绑定实例、员工会话、请求方法与路径，只消费一次并限制时效', () => {
  let at = Date.now()
  const signer = createHrSigner(() => at)
  const verifier = id => createHrVerifier({ publicKey: signer.publicKey, tenant: employee.tenantId,
    userId: employee.feishuUserId, employeeId: id }, () => at)
  const check = verifier(employee.personId)
  const proof = signer.issue(employee, cookie, 'POST', accessPath)
  const req = (token, method = 'POST', url = accessPath, rawCookie = cookie) =>
    ({ method, url, headers: { cookie: rawCookie, [hrIdentityHeader]: token } })
  assert.equal(check(req('自称是人事管理员')), null)
  assert.equal(check(req(createHrSigner().issue(employee, cookie, 'POST', accessPath))), null)
  assert.equal(check(req(proof, 'GET')), null)
  assert.equal(check(req(proof, 'POST', sessionPath)), null)
  assert.equal(check(req(proof, 'POST', accessPath, 'sales_workbench=other')), null)
  assert.equal(verifier('P-other')(req(proof)), null)
  assert.equal(check(req(proof)).employeeId, employee.personId)
  assert.equal(check(req(proof)), null)
  const expired = signer.issue(employee, cookie, 'POST', accessPath)
  at += 30001
  assert.equal(check(req(expired)), null)
})

const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections() })

test('公司会话经网关直进真实人事插件，旧 cookie 和未验签的写请求无效', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'hr-office-sso-'))
  const database = join(folder, 'workbench.sqlite3')
  const keyFile = join(folder, 'encrypt.key')
  writeFileSync(keyFile, randomBytes(32).toString('base64url') + '=')
  const db = new DatabaseSync(database)
  for (let version = 1; version <= 36; version++) {
    const file = 'local_schema' + (version === 1 ? '' : '_v' + version) + '.sql'
    db.exec(readFileSync(new URL('../dsh-hr-workbench/harness/hr-preflight/archive/' + file, import.meta.url), 'utf8'))
  }
  db.exec(`PRAGMA user_version=36;
    DELETE FROM workbench_settings WHERE key='auth_binding';
    INSERT INTO access_accounts(open_id,actor_id,name,role,enabled,revision) VALUES ('ou_old','hr-maintainer','原账号','admin',1,1);`)
  ensureHrOfficeSchema(db)
  db.prepare('INSERT INTO office_hr_identities(tenant,user_id,employee_id,actor_id,bound_at,bound_by) VALUES(?,?,?,?,?,?)')
    .run(employee.tenantId, employee.feishuUserId, employee.personId, 'hr-maintainer', new Date().toISOString(), 'directory')
  const api = new Map()
  const hr = http.createServer((req, res) => api.get('/hr-archive/api')(req, res))
  const port = await listen(hr)
  let revokeDuringWrite = false, invalid = false, checks = 0, unavailable = false
  const roles = { ...employee.pluginRoles }
  const core = http.createServer((req, res) => {
    assert.equal(req.url, '/internal/office-session')
    assert.equal(req.headers.authorization, 'Bearer core-token')
    const signed = req.headers.cookie === cookie && !invalid
    checks++
    if (revokeDuringWrite) invalid = true
    res.writeHead(unavailable ? 503 : signed ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify(signed ? { ...employee, pluginRoles:roles } : {}))
  })
  const coreUrl = 'http://127.0.0.1:' + await listen(core)
  const env = { DSH_SALES_CORE_URL: coreUrl, DSH_SALES_CORE_PROXY_TOKEN: 'core-token',
    DSH_OFFICE_HR_TENANT: employee.tenantId, DSH_OFFICE_HR_USER: employee.feishuUserId, DSH_OFFICE_HR_EMPLOYEE: employee.personId }
  const envKeys = [...Object.keys(env), 'DSH_OFFICE_HR_PUBLIC_KEY', 'DSH_OFFICE_HR_BOARD_ONLY', 'HR_LOGIN_FEISHU_APP_SECRET']
  const original = new Map(envKeys.map(key => [key, process.env[key]]))
  delete process.env.DSH_OFFICE_HR_BOARD_ONLY
  delete process.env.HR_LOGIN_FEISHU_APP_SECRET
  Object.assign(process.env, env)
  let cleanup
  const gateway = createOfficeGateway({ coreUrl, coreProxyToken: 'core-token', publicHost: 'office.example',
    pool: { ensure: async profile => {
      assert.equal(profile.personId, 'hr-P-hr')
      if (!cleanup) {
        process.env.DSH_OFFICE_HR_PUBLIC_KEY = profile.feishuIdentity.publicKey
        apply({ effect: start => { cleanup = start() }, webServer: { protocol: 'http:', register: entry => {
          api.set(entry.path, entry.handler); return () => api.delete(entry.path)
        } } }, { database, keyFile, publicOrigin: 'https://office.example', cloudUseHrLoginApp: true, ehrUseHrLoginApp: true })
      }
      return { port, authCookie: 'dsh-auth-test=test' }
    } } })
  const gate = 'http://127.0.0.1:' + await listen(gateway)
  t.after(async () => {
    await close(gateway)
    await cleanup?.()
    await Promise.all([close(hr), close(core)])
    db.close()
    for (const [key, value] of original) if (value === undefined) delete process.env[key]; else process.env[key] = value
    rmSync(folder, { recursive: true, force: true })
  })
  const headers = { cookie, origin: 'https://office.example', 'content-type': 'application/json' }
  const profile = await fetch(gate + sessionPath, { headers: { ...headers, [hrIdentityHeader]: 'forged' } })
  assert.equal(profile.status, 200)
  assert.equal((await profile.json()).actor.id, 'hr-maintainer')
  const local = 'http://127.0.0.1:' + port
  const forged = { ...headers, cookie: cookie + '; hr_harness_session=' + 'x'.repeat(43), [hrIdentityHeader]: 'invalid' }
  assert.equal((await fetch(local + sessionPath, { headers: forged })).status, 401)
  const post = (base, path, hdr = headers) => fetch(base + path, { headers: hdr, method: 'POST', body: '{}' })
  assert.equal((await post(local, accessPath, forged)).status, 401)
  assert.equal((await post(gate, '/hr-archive/api/workbench/auth/feishu/start')).status, 410)
  assert.equal((await post(gate, '/hr-archive/api/workbench/access')).status, 403)
  const sensitive = () => fetch(gate + '/hr-archive/api/employees/excel/export-sensitive', {
    headers, method:'POST', body:JSON.stringify({confirmed:true,purpose:'合成导出验收'})
  })
  // Prime the old gateway cache via a non-HR route and then interrupt Core.
  await (await fetch(gate + '/office-admin', {headers})).arrayBuffer()
  unavailable = true
  assert.equal((await fetch(gate + sessionPath,{headers})).status,503)
  assert.equal((await sensitive()).status,503)
  unavailable = false
  assert.equal((await post(gate, '/hr-archive/api/employees/excel/export-sensitive')).status,422)
  const sheet = await sensitive()
  assert.equal(sheet.status,200)
  assert.equal(Buffer.from(await sheet.arrayBuffer()).subarray(0,2).toString(),'PK')
  db.exec("UPDATE access_accounts SET role='staff', revision=revision+1 WHERE actor_id='hr-maintainer'")
  assert.equal((await sensitive()).status,403)
  roles.hr = 'staff'
  assert.equal((await sensitive()).status,403)
  delete roles.hr
  assert.equal((await sensitive()).status,403)
  roles.hr = 'staff'
  const checked = checks
  revokeDuringWrite = true
  assert.equal((await post(gate, accessPath)).status, 401)
  assert.equal(checks, checked + 2)
})
