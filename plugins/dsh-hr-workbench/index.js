/** Mount native HR workbench routes on the existing Harness Web listener. */
import { dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createAccessManagement } from './access.mjs'
import { attendanceRoute } from './attendance.mjs'
import { createBoardProvider, mountBoard } from './board.mjs'
import { parseWeekdays } from './calendar.mjs'
import { createCash } from './cash.mjs'
import { createCloudAi } from './cloud-ai.mjs'
import { createCloudGrant } from './cloud-grant.mjs'
import { createCloudLinks } from './cloud-links.mjs'
import { createCloudService } from './cloud-service.mjs'
import { createCloudTransport } from './cloud-transport.mjs'
import { documentsRoute } from './documents.mjs'
import { createEmployeeImports } from './employee-imports.mjs'
import { createEmployeeIntake } from './employee-intake.mjs'
import { employeeMutation, readEmployees } from './employees.mjs'
import { createEhrAttachments } from './ehr-attachments.mjs'
import { readMultipart } from './files.mjs'
import { loadDirectory } from './feishu-directory.mjs'
import { createFeishuLogin } from './feishu-login.mjs'
import { createHrQuery } from './hr-query.mjs'
import { createCloudQuery } from './hr-cloud-query.mjs'
import { searchDocumentTemplates } from './review-document.mjs'
import { logoutHrSession, readIdentityPolicy, resolveIdentity } from './identity.mjs'
import { createCashImport, createMaterialImport } from './imports.mjs'
import { createMorning } from './morning.mjs'
import { createOnboarding } from './onboarding.mjs'
import { createOnboardingFeishu } from './onboarding-feishu.mjs'
import { createProofs } from './proofs.mjs'
import { createReminders } from './reminders.mjs'
import { createReviews } from './reviews.mjs'
import { createReviewTools } from './review-tools.mjs'
import { createScanner } from './scans.mjs'
import { createRoster } from './roster.mjs'
import { installCipher } from './sealed-fields.mjs'
import { fail, identifier, int, ok, transaction } from './shared.mjs'
import { readWorkbench, writeTask } from './tasks.mjs'
import { templatesRoute } from './templates.mjs'
import { createTemplateReview } from './template-review.mjs'
import { createWordDrafts } from './word-drafts.mjs'

export const name = 'hr-workbench-native'
export const inject = ['webServer']

const root = '/hr-archive/api'
const api = root + '/workbench'
const session = `${api}/session`
const tasks = `${api}/tasks`

function redirect(location, status = 303) {
  return { status, headers: { Location: location } }
}

function reply(response, { status = 200, body, file, headers }) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
    ...headers,
  })
  response.end(file ?? (body === undefined ? undefined : JSON.stringify(body)))
}

function allowsWrite(request, protocol, publicOrigin) {
  const origin = URL.parse(request.headers.origin ?? '')
  return origin && (origin.origin === publicOrigin || origin.protocol === protocol && origin.host === request.headers.host) &&
    !['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])
}

async function readJson(request, maximum = 524_288) {
  if (!request.headers['content-type'] && Number(request.headers['content-length'] ?? '0') === 0 && !request.headers['transfer-encoding']) return {}
  if (request.headers['content-type']?.split(';', 1)[0].toLowerCase() !== 'application/json') return undefined
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maximum) {
      request.resume()
      return undefined
    }
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : undefined
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function publicActor({ id, name, manage_access, manage_sync, review_employee_imports, maintain_templates, export_sensitive, view_sensitive, view_attendance, manage_attendance }, ai) {
  return { id, name, manage_access, manage_sync, review_employee_imports, view_sensitive, view_attendance, manage_attendance,
    maintain_templates, export_sensitive, workbench_capabilities: 'native_phase_two', native_cloud: true, native_employee_admin: true,
    ...(ai && review_employee_imports && { native_ai: true }) }
}

async function sessionResponse(db, identity, services) {
  const workspaceId = await services.reviewTools.workspaceIdentity()
  const workspace = workspaceId ? { hr_ai_workspace_id: workspaceId } : {}
  if (identity.status !== 200 || !identity.active()) return { body: { available: true, auth_mode: 'feishu', feishu_login_provider: 'hr',
    feishu_login_configured: services.login.configured, accounts: [], actor: null, ...workspace } }
  const accounts = db.prepare('SELECT actor_id AS id, name FROM access_accounts WHERE enabled=1 ORDER BY actor_id').all()
  return { body: { available: true, auth_mode: 'feishu', accounts, actor: publicActor(identity.actor, Boolean(workspaceId)), access_check_seconds: 30, ...workspace } }
}

function auditHistory(db, identity, params) {
  const q = (params.get('q') ?? '').trim()
  const page = Number(params.get('page') ?? '1'), page_size = Number(params.get('page_size') ?? '20')
  if (q.length > 150 || !int(page, 1, 10_000) || !int(page_size, 1, 100)) return fail(422, '请核对操作记录筛选条件')
  const privileged = identity.actor.view_sensitive
  const where = ' WHERE (instr(lower(title),lower(?))>0 OR instr(lower(actor_name),lower(?))>0)' +
    (privileged ? '' : ' AND actor_id=?')
  const args = privileged ? [q, q] : [q, q, identity.identityId]
  return transaction(db, () => {
    const total = db.prepare('SELECT count(*) AS n FROM audit' + where).get(...args).n
    const items = db.prepare('SELECT id,action,entity_id,title,actor_name,at,details FROM audit' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...args, page_size, (page - 1) * page_size).map(item => ({ ...item, details: privileged ? JSON.parse(item.details) : {} }))
    return ok({ page, page_size, total, items })
  })
}

function employeeHistory(db, identity, employee) {
  if (!identifier(employee)) return fail(404, '未找到对应员工档案')
  return transaction(db, () => {
    const person = db.prepare('SELECT voided_at FROM employees WHERE id=?').get(employee)
    if (!person || person.voided_at && !identity.actor.review_employee_imports) return fail(404, '未找到对应员工档案')
    const tasks = db.prepare('SELECT id,title,due_date,completed_at FROM tasks WHERE employee_id=? AND deleted_at IS NULL ORDER BY due_date,id').all(employee)
    const allowed = identity.actor.view_sensitive ? '' : ' AND actor_id=?'
    const events = db.prepare("SELECT id,title,actor_name,at FROM audit WHERE (entity_id=? OR json_extract(details,'$.employee_id')=? OR " +
      "json_extract(details,'$.employee_id.before')=? OR json_extract(details,'$.employee_id.after')=? OR " +
      'entity_id IN (SELECT id FROM tasks WHERE employee_id=?))' + allowed + ' ORDER BY id DESC LIMIT 200')
      .all(employee, employee, employee, employee, employee, ...(allowed ? [identity.identityId] : []))
    return ok({ tasks, events })
  })
}

async function handle(db, mapping, services, protocol, request, peer) {
  const url = new URL(request.url, 'http://localhost')
  const { pathname, searchParams } = url
  if (request.method === 'GET' && pathname === '/hr-workbench') return redirect('/?panel=hr-workbench')
  if (request.method === 'GET' && pathname === `${api}/auth/feishu/login`) return redirect('/hr-workbench')
  if (request.method === 'GET' && pathname === root + '/hr-documents/authorize/callback' && services.cloudGrant.enabled) {
    return services.cloudGrant.page(searchParams)
  }
  if (request.method === 'POST' && !allowsWrite(request, protocol, services.publicOrigin)) return fail(403, '请从工作台页面发起操作')
  if (request.method === 'POST') {
    const secure = protocol === 'https:' || Boolean(services.publicOrigin)
    const cookie = request.headers.cookie ?? ''
    if (pathname === `${api}/auth/feishu/start`) return services.login.route('start', cookie, secure)
    if (pathname === `${api}/auth/feishu/poll`) return services.login.route('poll', cookie, secure)
    if (pathname === `${api}/auth/feishu/logout`) return {
      status: 204, headers: { 'Set-Cookie': logoutHrSession(db, mapping, cookie, secure) },
    }
  }
  const identity = resolveIdentity(request.headers.cookie ?? '', db, mapping)
  if (request.method === 'GET' && pathname === session) return sessionResponse(db, identity, services)
  if (identity.status !== 200) return { status: identity.status, body: { detail: identity.detail } }
  if (request.method === 'GET' && pathname === `${api}/data`) return { body: readWorkbench(db) }
  if (request.method === 'GET' && pathname === api + '/audit') return auditHistory(db, identity, searchParams)
  if (request.method === 'GET' && pathname === root + '/employees') {
    return readEmployees(db, identity, services.directory, searchParams.get('archived') === 'true')
  }
  const remoteAttachments = /^\/hr-archive\/api\/employees\/([A-Za-z0-9_-]{1,128})\/ehr-attachments(?:\/([a-f0-9]{64})\/file)?$/.exec(pathname)
  if (request.method === 'GET' && remoteAttachments) {
    return services.ehrAttachments(identity, remoteAttachments[1], remoteAttachments[2], searchParams)
  }
  const employee = /^\/hr-archive\/api\/employees\/([A-Za-z0-9_-]+)\/history$/.exec(pathname)
  if (request.method === 'GET' && employee) return employeeHistory(db, identity, employee[1])
  if (request.method === 'POST' && pathname === `${api}/auth/feishu/activity`) return { status: 204 }
  const isPath = prefix => pathname === prefix || pathname.startsWith(prefix + '/')
  const path = pathname.slice(root.length)
  const accessPath = api + '/access', employees = root + '/employees'
  if (isPath(accessPath)) {
    const body = request.method === 'POST' ? await readJson(request) : {}
    if (!body) return fail(422, '请提交有效的角色信息')
    return services.access(identity, request.method, pathname.slice(accessPath.length), searchParams, body)
  }
  if (isPath(employees)) {
    const suffix = pathname.slice(employees.length)
    const intake = /^\/onboarding\/(preview|confirm)$/.exec(suffix)
    const workbook = /^\/(?:excel|imports)(?:\/|$)/.test(suffix)
    const mutation = !suffix || /^\/[^/]+\/(?:edit|archive-impact|void|restore)$/.test(suffix)
    if (intake || workbook || mutation) {
      const body = request.method === 'POST' ? intake || suffix === '/imports' ? await readMultipart(request) : await readJson(request) : {}
      if (!body) return fail(422, '请核对提交的档案或文件')
      if (!identity.active()) return fail(401, '请重新登录')
      if (intake && request.method === 'POST') return services.employeeIntake(identity, intake[1], body)
      if (workbook) return services.employeeImports(identity, request.method, suffix, searchParams, body)
      return employeeMutation(db, identity, services.reminders, request.method, suffix, body)
    }
  }
  const rosterImport = root + '/feishu-roster-import'
  if (isPath(rosterImport)) {
    const body = request.method === 'POST' ? path.endsWith('/file') ? await readMultipart(request, 512 * 1024) : await readJson(request) : {}
    if (!body) return fail(422, '请核对飞书导入材料')
    if (!identity.active()) return fail(401, '请重新登录')
    return services.onboardingFeishu(identity, request.method, pathname.slice(rosterImport.length), body)
  }
  const cloudPrefix = root + '/hr-documents'
  if (isPath(cloudPrefix)) {
    const body = request.method === 'POST' ? await readJson(request) : {}
    if (!body) return fail(422, '请提交有效的云文档操作')
    if (!identity.active()) return fail(401, '请重新登录')
    if (services.cloudGrant.enabled && pathname === cloudPrefix + '/authorize' && request.method === 'GET') return services.cloudGrant.start(identity)
    if (services.cloudGrant.enabled && pathname === cloudPrefix + '/authorize/finish' && request.method === 'POST') return services.cloudGrant.finish(identity, body)
    return services.cloudLinks(identity, request.method, pathname.slice(cloudPrefix.length), searchParams, body)
  }
  const ai = api + '/ai'
  if (isPath(ai)) {
    const body = request.method === 'POST' ? await readJson(request, pathname === ai + '/review' && identity.actor.view_sensitive
      ? 14 * 1024 * 1024 : undefined) : {}
    if (!body) return fail(422, '请提交有效的审核信息')
    if (!identity.active()) return fail(401, '请重新登录')
    if (pathname === ai + '/bind' && request.method === 'POST') {
      // Published 0.2.2-rc.3 admits HTTP peers through the connection service.
      const admission = peer === undefined ? services.getConnection()?.admit?.(request) : null
      if (!peer && !admission?.peer) return fail(admission?.rejection ?? 401, '请先登录 Harness')
      return services.reviewTools.bind(identity, peer ?? admission.peer, request.headers.cookie ?? '', body)
    }
    if (pathname === ai + '/review' && request.method === 'POST' && identifier(body.id) &&
        db.prepare("SELECT 1 FROM hr_ai_reviews WHERE id=? AND kind='contract_template'").get(body.id)) {
      return services.templateReview(identity, request.method, '/recognition/act', body)
    }
    return services.reviews.route(identity, request.method, pathname.slice(ai.length), searchParams, body)
  }
  const wordDrafts = api + '/word-drafts'
  if (isPath(wordDrafts)) {
    const start = path.endsWith('/archive/start')
    const body = request.method === 'POST' && !start ? await readMultipart(request) : {}
    if (!body) return fail(422, '请核对补录资料')
    if (!identity.active()) return fail(401, '请重新登录')
    const result = await services.wordDrafts.route(identity, request.method, pathname.slice(wordDrafts.length), searchParams, body, services.reviews.startWord)
    return start && result.status === 200 && request.headers.accept?.includes('text/html') ? redirect('/?panel=hr-workbench&confirmations=1') : result
  }
  const cash = api + '/cash', templates = api + '/templates', library = api + '/library'
  const material = /^\/employees\/[\w-]{1,128}\/materials(?:\/|$)/.test(path)
  const proof = /^(?:\/employees\/[\w-]{1,128}|\/workbench)\/(?:employment|departure)-proof(?:\/|$)/.test(path)
  const importRoute = /^\/workbench\/(cash\/import|migration)\/(preview|confirm)$/.exec(path)
  if (isPath(cash) || isPath(templates) || isPath(library) || material || proof || importRoute) {
    const multipart = request.method === 'POST' && (importRoute || pathname === library + '/office' || path === '/workbench/cash/scan' ||
      material && (path.endsWith('/materials') || path.endsWith('/validate')) ||
      isPath(templates) && (pathname === templates || path.endsWith('/replace')))
    const body = request.method === 'POST' ? multipart ? await readMultipart(request) : await readJson(request) : {}
    if (!body) return fail(422, multipart ? '请选择格式正确且不超过 10 MB 的上传文件' : '提交内容必须为有效的 JSON 对象')
    if (!identity.active()) return fail(401, '请重新登录')
    if (request.method === 'POST' && path === '/workbench/cash/scan') return services.scanner.read(identity, body, 'invoice')
    if (importRoute && request.method === 'POST') return (importRoute[1] === 'cash/import' ? services.cashImport : services.materialImport)(identity, importRoute[2], body)
    if (isPath(cash)) return services.cash(identity, request.method, pathname.slice(cash.length), searchParams, body)
    if (isPath(templates) && /\/recognition(?:\/act)?$/.test(path)) {
      return services.templateReview(identity, request.method, pathname.slice(templates.length), body)
    }
    if (isPath(templates)) return templatesRoute(db, identity, request.method, pathname.slice(templates.length),
      searchParams, body, services.getOfficeKit(), services.shutdown)
    if (proof) return services.proofs(identity, request.method, path, body)
    if (isPath(library) || material) return documentsRoute(db, identity, request.method, path, searchParams, body)
  }
  if (request.method === 'GET' && pathname === api + '/operations') return ok({ simulated: false })
  const roster = root + '/roster', attendance = api + '/attendance', morning = api + '/morning-report'
  if (isPath(roster) || isPath(attendance) || isPath(morning) || isPath(tasks) || pathname === api + '/materials/gaps') {
    const body = request.method === 'POST' ? await readJson(request) : {}
    if (!body) return fail(422, '提交内容必须为有效的 JSON 对象')
    if (!identity.active()) return fail(401, '请重新登录')
    if (isPath(roster)) return services.roster.route(identity, request.method, pathname.slice(roster.length), searchParams, body)
    if (isPath(attendance)) return attendanceRoute(db, services.weekdays, identity, request.method, pathname.slice(attendance.length), searchParams, body)
    if (isPath(morning) || pathname === api + '/materials/gaps') {
      return services.morning.route(identity, request.method, isPath(morning) ? pathname.slice(morning.length) : '/materials/gaps', body)
    }
    if (request.method === 'POST' && isPath(tasks)) return writeTask(db, pathname.slice(tasks.length), body, identity)
  }
  return { status: 404, body: { detail: '找不到此操作' } }
}

/**
 * Load the existing workbench database and register reversible Web routes.
 * @param ctx - Cordis context with the Web server service.
 * @param config - Workbench database and optional HR role policy.
 */
export function apply(ctx, config) {
  ctx.effect(() => {
    if (typeof config?.database !== 'string' || !isAbsolute(config.database)) throw new Error('请提供现有人事 SQLite 的绝对路径')
    const weekdays = parseWeekdays(config.weekdays ?? '1-5')
    if (!weekdays) throw new Error('请核对考勤默认工作日设置')
    // 老板实例只装载部门快照，保留原看板的租户和范围检查。
    if (process.env.DSH_OFFICE_HR_BOARD_ONLY === '1') {
      const boardDb = new DatabaseSync(config.database, { readOnly: true })
      try {
        const policy = readIdentityPolicy(boardDb, config.identityFile)
        const unmount = mountBoard(createBoardProvider(boardDb, weekdays, policy.tenantId))
        return () => { unmount(); boardDb.close() }
      } catch (error) { boardDb.close(); throw error }
    }
    const publicOrigin = config.publicOrigin && URL.parse(config.publicOrigin)
    if (config.publicOrigin && (!publicOrigin || publicOrigin.protocol !== 'https:' || publicOrigin.href !== publicOrigin.origin + '/')) {
      throw new Error('请填写不含路径的工作台 HTTPS 来源')
    }
    if (config.ehrConfig && !isAbsolute(config.ehrConfig) || config.morningConfig && !isAbsolute(config.morningConfig)) {
      throw new Error('请提供飞书人事和晨报配置文件的绝对路径')
    }
    const db = new DatabaseSync(config.database, { open: false, timeout: 5_000 })
    const existing = new DatabaseSync(config.database, { readOnly: true })
    let mapping
    try {
      if (existing.prepare('PRAGMA user_version').get().user_version !== 36) throw new Error('当前人事插件需要版本为 36 的工作台数据库')
      mapping = readIdentityPolicy(existing, config.identityFile)
    } finally {
      existing.close()
    }
    const hrLoginSecret = process.env[config.loginSecretEnvironment ?? 'HR_LOGIN_FEISHU_APP_SECRET']
    const hrApp = hrLoginSecret ? { tenantId: mapping.tenantId, appId: mapping.appId, appSecret: hrLoginSecret } : null
    const directory = loadDirectory(config, mapping.tenantId, fetch, hrApp)
    db.open()
    const shutdown = new AbortController()
    const protocol = ctx.webServer.protocol || 'http:'
    const active = new Map()
    let services
    let stopBoard
    let timer
    const scheduled = new Map()
    const handler = (request, response, peer) => {
      const job = handle(db, mapping, services, protocol, request, peer).then(result => {
        if (!response.destroyed) reply(response, result)
      }).catch(error => {
        if (response.destroyed) return
        console.error('[hr-workbench-native]', error.code ?? error.name)
        if (!response.headersSent) reply(response, { status: 500, body: { detail: '人事工作台暂时无法处理请求' } })
      })
      active.set(request, job)
      return job.finally(() => active.delete(request))
    }
    const disposers = []
    try {
      installCipher(db, config.keyFile)
      const login = createFeishuLogin(db, mapping, hrLoginSecret, shutdown.signal)
      const reminders = createReminders(db, config, mapping)
      const roster = createRoster(db, directory, mapping.tenantId, shutdown.signal, reminders)
      const morning = createMorning(db, config.morningConfig ?? join(dirname(config.database), 'morning-report.json'), weekdays, shutdown.signal)
      const wordDrafts = createWordDrafts(db, directory.sourceKey)
      const onboarding = createOnboarding(db, config, reminders, directory.sourceKey)
      if (config.cloudSyncFile && !isAbsolute(config.cloudSyncFile)) throw new Error('请提供云文档同步配置的绝对路径')
      const cloudSyncFile = config.cloudSyncFile ?? join(dirname(config.database), 'cloud-sync.json')
      const cloudSource = config.cloudConfig ?? (config.cloudUseHrLoginApp
        ? { appId: mapping.appId, tenantId: mapping.tenantId, appSecret: hrLoginSecret }
        : config.ehrConfig)
      const cloudTransport = createCloudTransport(cloudSource, mapping.tenantId, shutdown.signal)
      const accessDirectory = config.accessDepartments && hrLoginSecret ? createCloudTransport({
        appId: mapping.appId, tenantId: mapping.tenantId, appSecret: hrLoginSecret,
      }, mapping.tenantId, shutdown.signal) : null
      const access = createAccessManagement(db, mapping, accessDirectory, config.accessDepartments)
      const cloud = createCloudService(db, cloudTransport, { cloudSyncFile }, shutdown.signal)
      const cloudGrant = createCloudGrant(db, cloudTransport, config)
      const cloudLinks = createCloudLinks(db, cloud, cloudSyncFile, cloudGrant.enabled)
      const cloudAi = createCloudAi(db, cloud, cloudSyncFile, config.cloudDocumentScopes, shutdown.signal)
      const recruitmentLink = config.recruitmentLink?.trim() || undefined
      if (recruitmentLink !== undefined && !identifier(recruitmentLink)) throw new Error('请核对人事 AI 招聘表关联标识')
      const cloudQuery = createCloudQuery(db, cloudTransport, config.cloudDocumentScopes, recruitmentLink, config.companyProfileUrl)
      const ehrAttachments = createEhrAttachments(db, directory, config.ehrRemoteAttachments, shutdown.signal)
      const templateReview = createTemplateReview(db)
      const reviews = createReviews(db, weekdays, config, { onboarding, wordDrafts, cloudAi })
      const reviewTools = createReviewTools(ctx, db, mapping, reviews, config.aiWorkspace, {
        onboarding: onboarding.configured, cloud: cloudAi.configured,
        query: createHrQuery(db, weekdays, cloudTransport, config.cloudDocumentScopes, {
          source: directory.sourceKey, attachments: config.ehrRemoteAttachments ? ehrAttachments : undefined,
          rosterCount: roster.queryCount, knowledge: cloudQuery.knowledge,
        }),
        tableQuery: cloudQuery.rows, recruitmentLink, searchTemplates: (identity, args) => searchDocumentTemplates(db, identity, args),
        generateWord: wordDrafts.generate, templateReview: templateReview.startConversation,
      })
      const scanner = createScanner(config, shutdown.signal)
      services = { directory, roster, morning, weekdays, login, access, reminders, publicOrigin: publicOrigin?.origin, cash: createCash(db),
        ehrAttachments,
        employeeIntake: createEmployeeIntake(db, reminders, scanner), employeeImports: createEmployeeImports(db, reminders, directory),
        cashImport: createCashImport(db), materialImport: createMaterialImport(db), proofs: createProofs(db),
        reviews, reviewTools, wordDrafts, cloudLinks, cloudGrant, onboardingFeishu: createOnboardingFeishu(db, directory, shutdown.signal),
        templateReview, scanner,
        getOfficeKit: () => ctx.get?.('officeKit'), getConnection: () => ctx.get?.('connection'), shutdown: shutdown.signal }
      disposers.push(ctx.webServer.register({ kind: 'exact', path: '/hr-workbench', auth: 'anonymous', handler }))
      disposers.push(ctx.webServer.register({ kind: 'exact', path: api + '/ai/bind', auth: 'required', handler }))
      disposers.push(ctx.webServer.register({ kind: 'prefix', path: root, auth: 'anonymous', handler }))
      stopBoard = mountBoard(createBoardProvider(db, weekdays, mapping.tenantId))
      const tick = () => {
        if (shutdown.signal.aborted) return
        for (const [name, service] of [['reminders', reminders], ['roster', roster], ['morning-report', morning],
          ['cloud-recovery', cloud], ['cloud-sync', cloudAi], ['word-drafts', wordDrafts], ['template-review', templateReview]]) {
          if (scheduled.has(name)) continue
          scheduled.set(name, service.tick().catch(error => {
            console.error('[hr-workbench-native] 定时任务失败', name, error?.code ?? error?.name)
          }).finally(() => scheduled.delete(name)))
        }
      }
      timer = setInterval(tick, 30_000)
      timer.unref()
      tick()
    } catch (error) {
      for (const dispose of disposers) dispose()
      stopBoard?.()
      db.close()
      throw error
    }
    return async () => {
      for (const dispose of disposers) dispose()
      stopBoard()
      clearInterval(timer)
      shutdown.abort()
      for (const request of active.keys()) request.destroy()
      await Promise.allSettled([...active.values(), ...scheduled.values()])
      db.close()
    }
  }, 'hr-workbench-native: workbench routes')
}
