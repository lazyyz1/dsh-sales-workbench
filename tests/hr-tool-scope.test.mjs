import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { resolveOfficeIdentity } from '../plugins/dsh-hr-workbench/identity.mjs'
import { ensureHrOfficeSchema } from '../plugins/dsh-hr-workbench/office-accounts.mjs'
import { createReviewTools } from '../plugins/dsh-hr-workbench/review-tools.mjs'

test('人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hr-tool-scope-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hr = join(root, '人事 AI')
  mkdirSync(hr)
  // 工具注册接口与 0.2.1-rc.2 一致，故意忽略 register 的第二个参数。
  const fixture = join(root, 'runtime.mjs')
  writeFileSync(fixture, `export const defineTool = tool => tool
    export class HarnessError extends Error {}
    export const z = { record() {}, string() {}, number() {}, object() {} }`)
  const imports = new Set(['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-llm', 'zod'])
  const hooks = registerHooks({ resolve(name, context, next) {
    return imports.has(name) ? { shortCircuit: true, url: pathToFileURL(fixture).href } : next(name, context)
  } })
  t.after(() => hooks.deregister())

  const sessions = new Map(), listeners = new Map(), effects = []
  const globalTools = new Map()
  const scope = {
    sessions, tools: { register(tool) {
      globalTools.set(tool.name, tool)
      return () => globalTools.delete(tool.name)
    } }, workspaceRegistry: { create: async () => ({ id: 'hr' }) },
    sessionProjections: { register: () => () => {} },
    inject: (_services, setup) => setup(scope),
    effect: setup => effects.push(setup()),
    on(event, handler) {
      const handlers = listeners.get(event) ?? new Set()
      listeners.set(event, handlers)
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    systemPrompt: { assemble(context) {
      const visible = context.agent.ctx.tools.schemas().map(tool => tool.name)
      const assembly = context.ptc ? { tools: ['run_code'], sdk: visible } : { tools: visible }
      const handlers = [...listeners.get('system-prompt/assemble') ?? []]
      const next = () => handlers.length ? handlers.shift()(assembly, context, next) : assembly
      return next()
    } },
  }
  scope.tools.register({ name: 'general_chat' })
  function agent(cwd) {
    const id = 'session-' + randomUUID()
    const session = { header: { cwd } }
    sessions.set(id, session)
    const denials = []
    const tools = {
      schemas: () => [...globalTools.values()].filter(tool => denials.every(deny => !deny.includes(tool.name))),
      restrict({ deny }) {
        denials.push(deny)
        return () => denials.splice(denials.indexOf(deny), 1)
      },
    }
    const agent = { id, session, ctx: { tools } }
    for (const created of listeners.get('agent/created') ?? []) created({ agent })
    return agent
  }
  const names = async (agent, ptc = false) => {
    const assembly = await scope.systemPrompt.assemble({ agent, scope: agent, ptc })
    return ptc ? assembly.sdk : assembly.tools
  }

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE access_accounts (actor_id UNIQUE, name, open_id, role, revision, enabled);
    INSERT INTO access_accounts VALUES ('a', '人事', 'ou_hr', 'reviewer', 1, 1);
    CREATE TABLE auth_sessions (token_hash, open_id, expires_at);
    CREATE TABLE workbench_settings (key PRIMARY KEY, value);
    CREATE TABLE hr_ai_reviews (session_id, actor_id);
    CREATE TABLE audit (action, entity_id, title, actor_id, actor_name, at, details);`)
  const policy = { tenantId: 'tenant', accessOwners: null, hrBusinessActors: new Set() }
  ensureHrOfficeSchema(db)
  db.exec("INSERT INTO office_hr_identities VALUES ('tenant','uid','P-test','a','now','directory')")
  const claims = { tenant: 'tenant', userId: 'uid', employeeId: 'P-test', name: '人事', role: 'reviewer', loginHash: 'office-session' }
  let current = { tenantId: 'tenant', feishuUserId: 'uid', personId: 'P-test', pluginRoles: { hr: 'reviewer' } }
  const identity = resolveOfficeIdentity(db, policy, claims, () => current)
  const review = createReviewTools(scope, db, {}, hr, { query: () => assert.fail('不应执行查询') })
  const cleanup = await Promise.all(effects)
  t.after(async () => { for (const dispose of cleanup) await dispose() })

  const ordinary = agent(root), bound = agent(hr), unbound = agent(hr)
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const enter = agent => review.bind(identity, peer, {
    session_id: agent.id, action: 'enter', lease_id: randomUUID(),
  })
  assert.equal(enter(ordinary).status, 403)
  assert.deepEqual(await names(ordinary), ['general_chat'])
  assert.deepEqual(await names(bound), ['general_chat'])
  bound.ctx.tools.restrict({ deny: ['hr_save_document'] })
  assert.equal(enter(bound).status, 200)
  const visible = await names(bound, true)
  assert.ok(visible.includes('hr_query') && visible.includes('hr_preview_change'))
  assert.ok(!visible.includes('hr_save_document'))
  assert.deepEqual(await names(bound), visible)
  assert.deepEqual(await names(ordinary), ['general_chat'])
  assert.deepEqual(await names(unbound), ['general_chat'])

  // 保留同一会话对象和有效登录，单独验证每次组装都核对实际工作目录。
  bound.session.header.cwd = root
  assert.deepEqual(await names(bound), ['general_chat'])
  bound.session.header.cwd = hr
  assert.deepEqual(await names(bound), visible)
  db.exec('UPDATE access_accounts SET enabled=0')
  assert.deepEqual(await names(bound, true), ['general_chat'])
  assert.deepEqual(await names(bound), ['general_chat'])
  db.exec('UPDATE access_accounts SET enabled=1')
  const [step] = listeners.get('agent/pre-step')
  await step({ agent: bound, turn: 1, messages: [{ source: { kind: 'user' } }] }, () => {})
  current = null
  await assert.rejects(globalTools.get('hr_query').execute({}, { agent: bound, signal: peer.signal }), /已失效/)
  assert.deepEqual(await names(bound), ['general_chat'])
})
