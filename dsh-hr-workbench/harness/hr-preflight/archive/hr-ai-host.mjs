/** Admit Feishu callers to native Harness Sessions and their read-only HR lookup. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

const resolve = createRequire(new URL('../../apps/cli/package.json', import.meta.url)).resolve
const load = name => import(pathToFileURL(resolve(name)).href)
const [{ defineTool, ToolArgsError }, { HarnessError }] = await Promise.all([
  load('@deepseek-ai/dsh-tools'), load('@deepseek-ai/dsh-llm'),
])

const toolName = 'hr_query'
const cashTool = 'hr_query_cash'
const attendanceTool = 'hr_query_attendance'
const attendanceChangeTool = 'hr_preview_attendance_change'
const attendanceWeekTool = 'hr_preview_attendance_week'
const reviewTool = 'hr_preview_change'
const contractTool = 'hr_preview_onboarding'
const templateTool = 'hr_preview_contract_template'
const searchTemplatesTool = 'hr_search_templates'
const documentTool = 'hr_generate_document'
const documentBatchTool = 'hr_generate_documents'
const documentArchiveTool = 'hr_save_document'
const templateCategories = ['录用', '入职', '转正', '调岗', '离职', '日常证明', '其他']
const maintenanceTool = 'hr_preview_maintenance'
const cloudQuery = 'hr_query_feishu_table'
const cloudPreview = 'hr_preview_feishu_change'
const reviewPath = '/hr-archive/api/workbench/ai/review'
const pendingReviewsPath = '/hr-archive/api/workbench/ai/reviews/pending'
const recheckPath = '/hr-archive/api/workbench/ai/review/recheck'
const dismissRechecksPath = '/hr-archive/api/workbench/ai/reviews/dismiss'
const archivedSessionPath = '/hr-archive/api/workbench/ai/archived-session'
const workbenchWorkspaceTitle = '人事工作区'
const legacyHistoryTitle = '历史会话'
const reviewService = '/internal/workbench/ai/reviews'
const reviewMeta = z.object({ hr_review: z.string().regex(/^[a-f0-9]{32}$/) })
const originReviewMeta = reviewMeta.extend({ hr_review_turn: z.number().int().positive().optional() })
const reviewView = z.record(z.string(), z.string())
const sessionIdPattern = /^session-[0-9a-f-]{36}$/
const recordIdPattern = /^[0-9a-f]{32}$/
const reviewAddress = z.object({ session_id: z.string().regex(sessionIdPattern), id: z.string().regex(recordIdPattern) }).strict()
const recheckPageSize = 10
const dismissRechecks = z.object({ cards: z.array(reviewAddress).min(1).max(recheckPageSize) }).strict()
const pendingReviews = z.object({
  items: z.array(z.object({
    id: z.string().regex(recordIdPattern), session_id: z.string().regex(sessionIdPattern), turn: z.number().int(),
    kind: z.enum(['tasks', 'onboarding', 'contract_template', 'maintenance', 'cloud', 'document', 'word_archive', 'attendance_week']),
    operation: z.string().nullable(), group: z.string(), status: z.enum(['pending', 'expired', 'stale']),
    expires_at: z.number().int(), version: z.number().int().positive(), summary: z.string(),
    batchable: z.boolean(), can_recheck: z.boolean(), recheck_of: z.string().regex(recordIdPattern).nullable(),
  }).strict()).max(200),
  now: z.number().int(), recheck_seconds: z.number().int().nonnegative(),
}).strict()
const reviewQueue = pendingReviews.extend({ recheck: z.object({
  items: pendingReviews.shape.items.max(recheckPageSize), total: z.number().int().nonnegative(),
  page: z.number().int().positive(), page_size: z.literal(recheckPageSize),
}).strict() }).strict()
const boundKind = 'hr-workbench'
const loginKind = 'hr-sign-in'
const cookieName = 'hr_workbench_feishu'
const contextPath = '/internal/workbench/ai/context'
const queryPath = '/internal/workbench/ai/query'
const attendancePath = '/internal/workbench/ai/attendance'
const rosterPath = '/api/employees'
const rosterPageSize = 25
const cashPath = '/api/workbench/cash'
const cashPageSize = 25
const cashMonthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/u
const attendanceDayPattern = /^\d{4}-\d{2}-\d{2}$/u
const attendanceScope = ['all', 'abnormal', 'missing']
const attendanceCount = z.number().int().nonnegative()
const attendanceResult = z.object({
  start_date: z.string().regex(attendanceDayPattern), end_date: z.string().regex(attendanceDayPattern),
  scope: z.enum(attendanceScope), counts: z.object({
    employees: attendanceCount, registered: attendanceCount, abnormal: attendanceCount, missing: attendanceCount,
  }),
  total: attendanceCount, page: z.number().int().positive(), next_page: z.number().int().positive().nullable(),
  records: z.array(z.object({
    order: z.number().int().positive(), date: z.string().regex(attendanceDayPattern),
    number: z.string(), name: z.string(), department: z.string(),
    status: z.enum(['出勤', '事假', '病假', '出差', '休息', '缺勤', '未登记']),
    late: z.boolean(), early_leave: z.boolean(),
  })).max(25),
  source: z.object({ name: z.literal('人事工作台考勤表'), read_at: z.string(), timezone: z.literal('Asia/Singapore') }),
})
const archive = '/hr-archive'
const logoutPath = archive + '/api/workbench/auth/feishu/logout'
const streamPath = '/api/remote.mux'
const numberPattern = /^[\p{L}\p{N}._-]{1,40}$/u
const revisionPattern = /^[a-f0-9]{64}$/
const workbenchSource = /^\/hr-archive\/(?:|roster-sync|employees(?:\/[a-f0-9]{32}|\?status=on-roll)?|api\/employees\/[a-f0-9]{32}\/(?:archive-impact|materials\/[a-f0-9]{32}\/(?:pdf|file)|ehr-attachments\/[a-f0-9]{64}\/file)|api\/workbench\/knowledge\/open\?url=[^&#]+)$/
const employeeQueries = new Set(['employee', 'archived_employee', 'employee_contracts'])
const rosterScope = z.object({
  statuses: z.array(z.string()).nonempty(),
  source: z.object({ name: z.string(), read_at: z.string(), scope: z.string(), href: z.literal('/hr-archive/employees?status=on-roll') }),
})
const rosterSummary = z.object({
  archive_scope: z.literal('active'),
  last_synced_at: z.string().nullish(),
  employees: z.array(z.object({
    number: z.string(), name: z.string(), department: z.string().nullable(), job: z.string(),
    status: z.string(), hire_date: z.string(), employment_type: z.string(),
  })),
})
const cashTotals = {
  opening_cents: z.number().int(), income_cents: z.number().int(), spent_cents: z.number().int(),
}
const cashAccounts = z.object({
  today: z.iso.date(),
  items: z.array(z.object({
    id: z.string().regex(/^[a-f0-9]{32}$/u), name: z.string(), ...cashTotals,
    balance_cents: z.number().int(), pending_cents: z.number().int(),
  })),
})
const cashLedger = z.object({
  month: z.string(), total: z.number().int().nonnegative(), ...cashTotals,
  closing_cents: z.number().int(),
  items: z.array(z.object({
    occurred_on: z.iso.date(), summary: z.string(), category: z.string(),
    direction: z.enum(['credit', 'debit']), cents: z.number().int().nonnegative(),
    running_balance_cents: z.number().int(), status: z.enum(['', 'pending', 'reimbursed']),
  })),
})

function yuan(cents) {
  const magnitude = BigInt(Math.abs(cents))
  return `${cents < 0 ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`
}

function cashMonth(month, today) {
  if (month === '本月') return today.slice(0, 7)
  if (month !== '上月') return month ?? ''
  const [year, current] = today.split('-').map(Number)
  return current === 1 ? `${year - 1}-12` : `${year}-${String(current - 1).padStart(2, '0')}`
}

function cashPage(rows, page, total = rows.length) {
  const offset = (page - 1) * cashPageSize
  return { total, page, next_page: offset + cashPageSize < rows.length ? page + 1 : null,
    items: rows.slice(offset, offset + cashPageSize).map((row, index) => ({ order: offset + index + 1, ...row })) }
}

const globalRead = {
  name: 'hr:browser', resource: 'global',
  actions: ['workspace/follow', 'session/list', 'session/search', 'session/control', 'session/modelCatalog',
    'session/canOpenWorkspacePath', 'agentPresets/list', 'commands/list', 'llm/listProviders', 'llm/listConfigurableProviders'],
}
const signedOutRead = { ...globalRead, actions: ['workspace/follow', 'session/list', 'session/control', 'session/modelCatalog', 'agentPresets/list'] }
const hostManagement = {
  name: 'hr:host-management', resource: 'global',
  actions: ['settings/describe', 'settings/mutate', 'settings/update', 'settings/replace', 'settings/openSettingsDocument',
    'credentials/describe', 'credentials/set', 'credentials/unset', 'llm/discoverModels', 'web/listProviders',
    'pluginInventory/list', 'event:settings/document-updated', 'event:credentials/record-updated',
    'event:credentials/reference-updated', 'event:llm/adapters-updated', 'event:web/providers-changed'],
}
const workspaceRead = { name: 'hr:workspace', resource: 'workspace', actions: ['workspace/follow'] }
const sessionRole = {
  name: 'hr:session', resource: 'session',
  actions: ['session/list', 'session/search', 'workspace/follow', 'session/follow', 'session/page',
    'session/control', 'session/projections', 'session/observeProjections', 'session/observeState',
    'session/observeEvent', 'session/wait', 'session/events', 'session/rename', 'session/prompt',
    'session/cancel', 'session/updateQueue', 'commands/list', 'toolResults/watch',
    'workspace/archiveSession', 'workspace/unarchiveSession',
    'event:api-session/activity', 'event:api-session/added', 'event:api-session/error',
    'event:api-session/removed', 'event:api-session/status'],
}
const archivedSessionRole = {
  name: 'hr:archived-session', resource: 'session',
  actions: sessionRole.actions.filter(action => !['session/rename', 'session/prompt', 'session/cancel', 'session/updateQueue'].includes(action)),
}
const historicalTurnRole = {
  name: 'hr:history-turn', resource: 'session', actions: ['session/prompt', 'session/cancel', 'session/updateQueue'],
}
const workspaceCreate = { name: 'hr:create-in-workspace', resource: 'workspace', actions: ['session/create'] }
const sessionReuse = { name: 'hr:reuse-blank', resource: 'session', actions: ['session/create'] }
const createEntry = { name: 'hr:new-session-entry', resource: 'global', actions: ['session/create'] }

/** HR Web profile entry. */
export const name = 'hr-assistant'
/** Native transport, Workspace, Session-access and tool extensions. */
export const inject = ['webServer', 'webApp', 'connection', 'connection.authentication', 'remoteAccess',
  'workspaceRegistry', 'tools', 'sessionProjections']

class HrAiError extends HarnessError {
  constructor(code, message, cause) {
    super(message, { cause })
    this.name = 'HrAiError'
    this.code = code
  }
}

const accessErrors = {
  401: ['HR_AI_SIGNIN_REQUIRED', '请重新登录人事工作台'],
  403: ['HR_AI_ACCESS_DENIED', '当前账号没有权限执行此查询'],
  404: ['HR_AI_NOT_FOUND', '未找到当前会话的记录'],
  409: ['HR_AI_ACCESS_CHANGED', '人事权限已变化，请重新打开会话'],
  422: ['HR_AI_QUERY_INVALID', '请核对员工标识、搜索关键词或飞书链接'],
  428: ['HR_AI_DOCUMENT_AUTH_REQUIRED', '请在当前页面重新授权飞书，然后继续查询'],
  503: ['HR_AI_SOURCE_UNAVAILABLE', '当前数据来源暂不可用，请核对工作台配置'],
}

const missingSources = {
  HR_AI_COMPANY_PROFILE_NOT_CONFIGURED: '工作台还未关联指定的飞书公司简介，请配置权威的飞书原文链接',
  HR_AI_KNOWLEDGE_NOT_CONFIGURED: '飞书知识库尚未启用，请在应用开通用户文档读取权限并配置工作台',
  HR_AI_KNOWLEDGE_APP_UNAVAILABLE: '工作台应用无法读取指定公司知识库，请检查应用的知识库和原文读取授权',
  HR_AI_KNOWLEDGE_ACCESS_DENIED: '当前飞书账号无权执行此知识库检索或读取指定来源',
  HR_AI_KNOWLEDGE_CLI_UNAVAILABLE: '飞书知识库暂无法查询，请稍后重试或联系工作台管理员',
  HR_AI_PERSONAL_KNOWLEDGE_UNAVAILABLE: '此工作台需要启用飞书用户身份检索，才能查询本人的文档归属和分工',
}

function workbenchCookie(headers) {
  const matches = headers.cookie?.split(';').map(part => part.trim())
    .filter(part => part.startsWith(cookieName + '=')) ?? []
  return matches.length === 1 && /^[a-zA-Z0-9_-]{43}$/.test(matches[0].slice(cookieName.length + 1))
    ? matches[0]
    : undefined
}

async function workbench(origin, timeoutMs, endpoint, cookie, signal, extra = {}) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  try {
    const reply = await fetch(new URL(endpoint, origin), {
      method: extra.body ? 'POST' : 'GET', redirect: 'error', signal: requestSignal,
      headers: { cookie, ...extra.headers }, body: extra.body,
    })
    if (!reply.ok) {
      if (extra.review && [409, 413, 415, 422].includes(reply.status)) {
        const body = await reply.json()
        const error = new HrAiError('HR_AI_REVIEW_INVALID', typeof body.detail === 'string' ? body.detail : '请核对审核字段')
        error.httpStatus = reply.status
        throw error
      }
      if ([403, 503].includes(reply.status) && endpoint === queryPath && reply.headers.get('content-type')?.startsWith('application/json')) {
        const body = await reply.json()
        const code = body?.detail?.code
        if (typeof code === 'string' && Object.hasOwn(missingSources, code)) {
          throw new HrAiError(code, missingSources[code])
        }
        throw new HrAiError(...accessErrors[reply.status])
      }
      await reply.body?.cancel()
      if (endpoint === attendancePath && reply.status === 403) {
        throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号没有查看工作台考勤的权限')
      }
      if (endpoint === attendancePath && reply.status === 422) {
        throw new HrAiError('HR_AI_ATTENDANCE_INVALID', '请核对员工、部门和日期。考勤日期须为今天或过去，范围最多 31 天')
      }
      const denial = accessErrors[reply.status]
      if (denial) throw new HrAiError(...denial)
      throw new HrAiError('HR_AI_SOURCE_UNAVAILABLE', '暂时无法查询人事工作台，请稍后重试')
    }
    if (extra.word) {
      if (reply.headers.get('content-type') !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
        await reply.body?.cancel()
        throw new HrAiError('HR_AI_INVALID_REVIEW', '暂时无法读取 Word 预览')
      }
      return Buffer.from(await reply.arrayBuffer())
    }
    return await reply.json()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof HrAiError) throw error
    throw new HrAiError('HR_AI_SOURCE_UNAVAILABLE', '暂时无法连接人事工作台，请稍后重试', error)
  }
}

function createAllowed({ args }, workspaceId) {
  if (args === undefined) return { kind: 'allow' }
  const request = args?.request
  return request?.workspaceId === workspaceId && request.cwd === undefined
    && (request.agentPreset === undefined || request.agentPreset === 'standard')
    ? { kind: 'allow' }
    : { kind: 'deny', reason: 'hr-workspace-required' }
}

function isBrowserRoute(pathname, method) {
  if (pathname === '/api' || pathname.startsWith('/api/')) return true
  if (pathname === archive || pathname.startsWith(archive + '/')) return true
  return ['GET', 'HEAD'].includes(method) && (
    pathname === '/' || pathname === '/index.html' || pathname === '/favicon.ico'
    || pathname.startsWith('/assets/') || pathname.startsWith('/plugins/'))
}

/**
 * Read a small review queue action from the browser.
 * @param request - Incoming browser request.
 * @param schema - The allowed fields for the action.
 * @returns The validated input, or undefined when the body is invalid or too large.
 */
async function queueActionRequest(request, schema) {
  if (request.method !== 'POST' || request.headers['content-type']?.split(';')[0] !== 'application/json') return undefined
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 2048) return undefined
    chunks.push(chunk)
  }
  const parsed = schema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  return parsed.success ? parsed.data : undefined
}

async function reviewRequest(request, onboarding, templates, maintenance, cloud, documents) {
  if (request.method !== 'POST' || request.headers['content-type']?.split(';')[0] !== 'application/json') {
    return undefined
  }
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > (onboarding || templates ? 14 * 1024 * 1024 : documents || maintenance ? 256 * 1024 : 8192)) return undefined
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const attachment = z.object({ name: z.string().min(1).max(150), data: z.string() }).strict()
  const parsed = z.object({
    session_id: z.string().regex(/^session-[0-9a-f-]{36}$/),
    id: z.string().regex(/^[0-9a-f]{32}$/),
    verb: z.enum(['read', 'confirm', 'cancel', 'revise', 'word', 'document_form', 'retry_notification', 'select_word']),
    ...(documents ? { word_draft_id: z.string().regex(/^[a-f0-9]{32}$/).optional() } : {}),
    version: z.number().int().positive().optional(),
    selection: z.array(z.string().regex(/^[0-9a-f]{32}$/)).min(1).max(10).optional(),
    ...(onboarding ? { contract: z.object({
      fields: z.record(z.string(), z.string().max(120)),
      files: z.array(attachment).max(3).optional(),
    }).strict().optional() } : {}),
    ...(templates ? { template_form: z.object({ title: z.string().min(1).max(120), usage: z.string().max(200),
      file: attachment.optional(), source_ref: z.string().max(400).optional(), category: z.string().max(40).optional(),
    }).strict().optional(), template_decisions: z.object({
      choices: z.array(z.object({ id: z.number().int().nonnegative(), mode: z.enum(['field', 'fixed', 'remove']),
        field: z.string().max(80).optional(), required: z.boolean().optional(), sensitive: z.boolean().optional() }).strict()).max(200),
      manual: z.array(z.object({ paragraph: z.number().int().nonnegative(), text: z.string().max(120), field: z.string().max(80),
        required: z.boolean().optional(), sensitive: z.boolean().optional() }).strict()).max(80).optional(),
      approve_images: z.boolean().optional(),
    }).strict().optional() } : {}),
    ...(documents ? { document_form: z.object({ values: z.record(z.string().max(80), z.string().max(1000)),
      include_images: z.boolean(), subject_name: z.string().max(120).optional(), index: z.number().int().min(0).max(9).optional(),
    }).strict().optional(), word_index: z.number().int().min(0).max(9).optional() } : {}),
    ...(templates || maintenance || cloud ? { acknowledged: z.boolean().optional() } : {}),
    ...(maintenance ? { maintenance_form: z.object({ changes: z.record(z.string(), z.string().max(240)) }).strict().optional(),
      week_form: z.object({ rows: z.array(z.object({
        key: z.string().regex(/^[A-Za-z0-9_-]{1,64}:\d{4}-\d{2}-\d{2}$/),
        status: z.enum(['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent']).nullable(),
        late: z.boolean().optional(), early_leave: z.boolean().optional(), selected: z.boolean(),
      }).strict()).max(2000) }).strict().optional() } : {}),
  }).strict().safeParse(body)
  return parsed.success ? parsed.data : undefined
}

function replyJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

/**
 * Bind verified Feishu sessions to native Workspaces and enable audited review when configured.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Dedicated HR composition of the Web profile.
 * @param {{ serviceOrigin: string, workspaceRoot: string, sidecarTimeoutMs: number, queryTimeoutMs: number, refreshMs: number,
 *   leaseMs: number, maxPeers: number, reviewEnabled?: boolean, onboardingEnabled?: boolean,
 *   templateReviewEnabled?: boolean, maintenanceEnabled?: boolean, cloudEnabled?: boolean, documentsEnabled?: boolean, documentManagementEnabled?: boolean,
 *   recruitmentLink?: string, recruitmentDelete?: boolean }} config - Sidecar, Peer lifetimes and review opt-ins.
 */
export async function apply(ctx, config) {
  const origin = new URL(config.serviceOrigin)
  if (process.env.HR_AI_WEB !== '1' || origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname)
    || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
    || !isAbsolute(config.workspaceRoot)
    || ![config.sidecarTimeoutMs, config.queryTimeoutMs, config.refreshMs, config.leaseMs, config.maxPeers].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('hr-assistant: set HR_AI_WEB=1, a loopback origin and a private HR Workspace directory')
  }
  const browserRequests = new WeakMap()
  const credentials = new Map()
  const bindings = new Map()
  const resolving = new Map()
  const turns = new Map()
  const historicalWriters = new Map()
  const closingBindings = new Map()
  const stopping = new AbortController()
  const signedOut = ctx.connection.createPeer({ principal: { kind: loginKind } })

  const historyWorkspaces = (binding) => {
    const live = new Set([...bindings.values()].map(peer => peer.workspaceId))
    return binding.archiveIds.flatMap(id => {
      const writer = historicalWriters.get(id)?.binding
      const workspace = live.has(id) || (writer && writer !== binding) ? undefined : ctx.workspaceRegistry.get(id)
      return workspace ? [workspace] : []
    })
  }
  const workspaceRevision = workspace => relative(config.workspaceRoot, workspace.path)
  const canContinue = (binding, workspace) => binding.continuableHistory.includes(workspaceRevision(workspace))
  const historicalWorkspaceOf = (binding, id) =>
    historyWorkspaces(binding).find(item => item.sessionIds.includes(id) && canContinue(binding, item))
  const ownsSession = (binding, id) => ctx.workspaceRegistry.get(binding.workspaceId)?.sessionIds.includes(id) === true
    || historicalWorkspaceOf(binding, id) !== undefined
  const historicalHeaders = revision => revision === undefined ? {} : { 'x-hr-ai-history': revision }
  if (config.reviewEnabled) {
    const stateSchema = z.object({ inherited: z.number(), refs: reviewView })
    await ctx.sessionProjections.register({
      key: 'hrReview', stateVersion: 2, stateSchema,
      init: (_header, inherited) => ({ inherited, refs: {} }),
      apply(state, event) {
        if (event.seq < state.inherited || event.type !== 'tool/result' || event.data.message.isError) return state
        const parsed = originReviewMeta.safeParse(event.data.meta)
        if (!parsed.success) return state
        const original = parsed.data.hr_review_turn
        if (original === undefined) {
          if (Object.hasOwn(state.refs, event.data.turn)) return state
          return { ...state, refs: { ...state.refs, [event.data.turn]: parsed.data.hr_review } }
        }
        if (original > event.data.turn) return state
        const refs = Object.fromEntries(Object.entries(state.refs).filter(([, id]) => id !== parsed.data.hr_review))
        return { ...state, refs: { ...refs, [original]: parsed.data.hr_review, [`${original}:update`]: String(event.seq) } }
      },
      wire: { summary: false, viewSchema: reviewView, view: state => state.refs },
    })
  }

  function revoke(binding) {
    if (credentials.get(binding.key) !== binding) return closingBindings.get(binding) ?? Promise.resolve(true)
    credentials.delete(binding.key)
    bindings.delete(binding.id)
    invalidateArchives(binding.workspaceId)
    const closed = binding.peer.dispose().then(() => {
      closingBindings.delete(binding)
      for (const [workspaceId, writer] of historicalWriters) {
        if (writer.binding !== binding) continue
        historicalWriters.delete(workspaceId)
        invalidateArchives(workspaceId)
      }
      return true
    }, () => {
      ctx.logger.warn('HR permission scope failed to close')
      return false
    })
    closingBindings.set(binding, closed)
    return closed
  }

  function invalidateArchives(workspaceId) {
    for (const binding of bindings.values()) {
      if (binding.archiveIds.includes(workspaceId)) ctx.remoteAccess.invalidate(binding.peer.principal)
    }
  }

  function releaseHistoricalWriter(workspaceId, binding, sessionId) {
    const writer = historicalWriters.get(workspaceId)
    if (writer?.binding !== binding) return
    writer.sessions.delete(sessionId)
    if (writer.sessions.size > 0) return
    historicalWriters.delete(workspaceId)
    invalidateArchives(workspaceId)
  }

  async function acquireHistoricalWriter(workspaceId, binding, sessionId) {
    let writer = historicalWriters.get(workspaceId)
    if (writer && writer.binding !== binding) return false
    if (!writer) {
      writer = { binding, sessions: new Set(), ready: undefined }
      historicalWriters.set(workspaceId, writer)
      // Close other logins' streams before a continued turn can expose new data.
      const peers = [...bindings.values(), ...closingBindings.keys()]
      writer.ready = Promise.all(peers.filter(peer => peer !== binding && peer.archiveIds.includes(workspaceId)).map(revoke))
    }
    writer.sessions.add(sessionId)
    const closed = await writer.ready
    if (closed.every(Boolean) && historicalWriters.get(workspaceId) === writer && !binding.peer.signal.aborted) return true
    releaseHistoricalWriter(workspaceId, binding, sessionId)
    return false
  }

  async function currentAccess(cookie, signal, historyRevision) {
    const current = await workbench(origin, config.sidecarTimeoutMs, contextPath, cookie, signal, { headers: historicalHeaders(historyRevision) })
    if (typeof current.revision !== 'string' || !revisionPattern.test(current.revision)) {
      throw new HrAiError('HR_AI_INVALID_CONTEXT', '暂时无法验证工作台权限')
    }
    return { revision: current.revision, canReview: current.can_review === true, canOnboard: current.can_onboard === true,
      canViewAttendance: current.can_view_attendance === true,
      canManageAttendance: current.can_manage_attendance === true,
      historyRevisions: Array.isArray(current.history_revisions)
        ? current.history_revisions.filter(revision => typeof revision === 'string' && revisionPattern.test(revision)).join(',') : '',
      continuableHistory: Array.isArray(current.continuable_history_revisions)
        ? current.continuable_history_revisions.filter(revision => typeof revision === 'string' && revisionPattern.test(revision)) : [],
      canReviewCloud: current.can_review_cloud === true,
      canManageHost: current.can_manage_host === true,
      canPublishTemplate: current.can_publish_template === true }
  }

  const sameHistory = (first, second) => first.historyRevisions === second.historyRevisions
    && first.continuableHistory.join(',') === second.continuableHistory.join(',')

  async function refresh(binding, signal, historyRevision) {
    try {
      const authority = await currentAccess(binding.cookie, signal, historyRevision)
      if (authority.revision !== binding.revision || authority.canManageHost !== binding.canManageHost
        || !sameHistory(authority, binding)) {
        throw new HrAiError('HR_AI_ACCESS_CHANGED', '人事权限已变化，请重新打开会话')
      }
      signal.throwIfAborted()
    } catch (error) {
      if (!signal.aborted) revoke(binding)
      throw error
    }
  }

  function resolveBinding(cookie) {
    const key = createHash('sha256').update(cookie).digest('hex')
    const existing = resolving.get(key)
    if (existing) return existing
    const task = (async () => {
      const previous = credentials.get(key)
      let authority
      try {
        authority = await currentAccess(cookie, stopping.signal)
      } catch (error) {
        if (previous) revoke(previous)
        if (error instanceof HrAiError) return undefined
        throw error
      }
      if (previous && previous.revision === authority.revision && previous.canManageHost === authority.canManageHost
        && sameHistory(previous, authority)
        && !previous.peer.signal.aborted) {
        previous.lastSeen = performance.now()
        return previous
      }
      if (previous) revoke(previous)
      if (credentials.size >= config.maxPeers) return undefined
      const path = join(config.workspaceRoot, authority.revision)
      await mkdir(path, { recursive: true, mode: 0o700 })
      const workspace = await ctx.workspaceRegistry.create(path, workbenchWorkspaceTitle)
      const revisions = new Set(authority.historyRevisions.split(','))
      const archived = ctx.workspaceRegistry.list().filter(item => item.id !== workspace.id && item.sessionIds.length > 0
        && revisions.has(relative(config.workspaceRoot, item.path)))
      stopping.signal.throwIfAborted()
      if (credentials.size >= config.maxPeers) return undefined
      // The persisted message principal carries an opaque binding ID and no credential.
      const id = randomUUID()
      const peer = ctx.connection.createPeer({ principal: { kind: boundKind, bindingId: id } })
      const binding = { id, key, peer, cookie, ...authority, workspaceId: workspace.id,
        archiveIds: archived.map(item => item.id), lastSeen: performance.now() }
      credentials.set(key, binding)
      bindings.set(id, binding)
      invalidateArchives(workspace.id)
      return binding
    })().finally(() => { resolving.delete(key) })
    resolving.set(key, task)
    return task
  }

  ctx.effect(() => ctx.connection.authentication.register({
    authenticate(request) {
      if (request.transport !== 'upgrade' || new URL(request.url).pathname !== streamPath) {
        return browserRequests.get(request.headers)
      }
      const cookie = workbenchCookie(request.headers)
      const binding = cookie && credentials.get(createHash('sha256').update(cookie).digest('hex'))
      return binding?.peer ?? signedOut
    },
  }), 'HR Feishu browser admission')

  ctx.effect(() => ctx.remoteAccess.registerPolicy(loginKind, {
    bindings: () => [{ role: signedOutRead, resource: { kind: 'global' } }],
  }), 'HR sign-in access')

  ctx.effect(() => ctx.remoteAccess.registerPolicy(boundKind, {
    bindings(principal) {
      const binding = bindings.get(principal.bindingId)
      const workspace = binding && ctx.workspaceRegistry.get(binding.workspaceId)
      if (!workspace) return []
      const resource = { kind: 'workspace', id: workspace.id }
      const condition = request => createAllowed(request, workspace.id)
      const archived = historyWorkspaces(binding).flatMap(old => [
        { role: workspaceRead, resource: { kind: 'workspace', id: old.id } },
        ...old.sessionIds.flatMap(session => {
          const resource = { kind: 'session', id: session }
          return [
            { role: archivedSessionRole, resource },
            ...(canContinue(binding, old) ? [{ role: historicalTurnRole, resource }] : []),
          ]
        }),
      ])
      return [
        { role: globalRead, resource: { kind: 'global' } },
        ...(binding.canManageHost ? [{ role: hostManagement, resource: { kind: 'global' } }] : []),
        // The global grant draws the native entry. Concrete creation always names the user's Workspace.
        {
          role: createEntry, resource: { kind: 'global' },
          condition: ({ args }) => args === undefined
            ? { kind: 'allow' }
            : { kind: 'deny', reason: 'hr-workspace-required' },
        },
        { role: workspaceRead, resource },
        { role: workspaceCreate, resource, condition },
        ...workspace.sessionIds.flatMap(id => [
          { role: sessionRole, resource: { kind: 'session', id } },
          { role: sessionReuse, resource: { kind: 'session', id }, condition },
        ]),
        ...archived,
      ]
    },
  }), 'HR Workspace and Session access')

  function invalidateWorkspaceAccess(workspaceId) {
    for (const binding of bindings.values()) {
      if (binding.workspaceId === workspaceId || binding.archiveIds.includes(workspaceId)) ctx.remoteAccess.invalidate(binding.peer.principal)
    }
  }

  ctx.on('domain/changed', change => {
    if (change.domain === 'workspace' && change.table === 'workspaces') invalidateWorkspaceAccess(change.key)
  })

  ctx.on('webserver/index-inject', (table, peer) => {
    if (peer.principal.kind !== boundKind) return
    table.push({ kind: 'global', name: '__DSH_HR_SESSION_REMOVAL__', value: true })
    const binding = bindings.get(peer.principal.bindingId)
    const current = binding && ctx.workspaceRegistry.get(binding.workspaceId)
    if (!current || ![workbenchWorkspaceTitle, legacyHistoryTitle].includes(current.title)) return
    const aliases = historyWorkspaces(binding).filter(workspace =>
      workspace.title === workbenchWorkspaceTitle || workspace.title === legacyHistoryTitle)
    table.push({ kind: 'global', name: '__DSH_WORKSPACE_SIDEBAR_GROUP__', value: {
      primary: current.id, title: workbenchWorkspaceTitle, members: aliases.map(workspace => workspace.id),
    } })
  })

  ctx.on('webserver/request', async (request, response, next) => {
    const pathname = new URL(request.url ?? '/', 'http://local.invalid').pathname
    const isMarket = pathname.startsWith('/dsh-market/')
    if (!isMarket && !isBrowserRoute(pathname, request.method)) {
      response.writeHead(404).end()
      return
    }
    const cookie = workbenchCookie(request.headers)
    const isNative = pathname === '/' || pathname === '/index.html' || pathname === '/api' || pathname.startsWith('/api/')
      || pathname === archivedSessionPath
      || (config.reviewEnabled && [reviewPath, pendingReviewsPath, recheckPath, dismissRechecksPath].includes(pathname))
    const binding = cookie && (isNative || isMarket || pathname === logoutPath) ? await resolveBinding(cookie) : undefined
    if (response.destroyed) return
    if (isMarket && !binding?.canManageHost) {
      response.writeHead(binding ? 403 : 401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify({ error: binding ? '插件市场仅供工作台访问管理员使用' : '请先通过飞书登录人事工作台' }))
      return
    }
    browserRequests.set(request.headers, binding?.peer ?? signedOut)
    if (pathname === logoutPath && binding) {
      response.once('finish', () => { if (response.statusCode === 204) revoke(binding) })
    }
    try {
      await next()
    } finally {
      browserRequests.delete(request.headers)
    }
  })

  ctx.on('webserver/entry-url', (url, entries) => {
    entries.push({ label: 'dsh web', url: String(url), open: true })
  })

  ctx.on('webserver/upgrade', async (request, socket, _head, peer, next) => {
    if (new URL(request.url ?? '/', 'http://local.invalid').pathname !== streamPath) {
      socket.destroy()
      return
    }
    const binding = peer?.principal.kind === boundKind ? bindings.get(peer.principal.bindingId) : undefined
    if (binding) {
      try {
        await refresh(binding, stopping.signal)
      } catch (error) {
        socket.destroy()
        if (!stopping.signal.aborted && !(error instanceof HrAiError)) throw error
        return
      }
    }
    await next()
  })

  ctx.effect(() => {
    let checking = false
    const sweep = setInterval(() => {
      if (checking) return
      checking = true
      const now = performance.now()
      void Promise.allSettled([...credentials.values()].map(binding => {
        if (now - binding.lastSeen > config.leaseMs) return revoke(binding)
        return refresh(binding, stopping.signal)
      })).finally(() => { checking = false })
    }, config.refreshMs)
    return async () => {
      clearInterval(sweep)
      stopping.abort()
      await Promise.allSettled([...resolving.values()])
      await Promise.allSettled([signedOut, ...[...bindings.values()].map(binding => binding.peer)].map(peer => peer.dispose()))
      await Promise.allSettled(closingBindings.values())
      credentials.clear()
      bindings.clear()
      historicalWriters.clear()
      closingBindings.clear()
    }
  }, 'HR Peer lifetime')

  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const sources = decision.messages.filter(message => ['user', 'retry'].includes(message.source.kind))
    const principal = sources[0]?.source.principal
    const existing = turns.get(agent.id)
    const binding = sources.length === 0
      ? (existing?.turn === turn ? existing.binding : undefined)
      : (principal?.kind === boundKind && sources.every(message => message.source.principal?.bindingId === principal.bindingId)
        ? bindings.get(principal.bindingId) : undefined)
    if (!binding || binding.peer.signal.aborted || !ownsSession(binding, agent.id)) return { kind: 'reject' }
    const historicalWorkspace = historicalWorkspaceOf(binding, agent.id)
    const historyRevision = historicalWorkspace && workspaceRevision(historicalWorkspace)
    if (historyRevision && ctx.workspaceRegistry.archivedSessionIds.includes(agent.id)) return { kind: 'reject' }
    try {
      await refresh(binding, signal, sources.length > 0 ? historyRevision : undefined)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof HrAiError)) throw error
      return { kind: 'reject' }
    }
    if (historicalWorkspace) {
      if (!await acquireHistoricalWriter(historicalWorkspace.id, binding, agent.id)) return { kind: 'reject' }
      if (signal.aborted) {
        releaseHistoricalWriter(historicalWorkspace.id, binding, agent.id)
        signal.throwIfAborted()
      }
    }
    turns.set(agent.id, { turn, binding, historyRevision, historicalWorkspaceId: historicalWorkspace?.id })
    return decision
  })
  function finishTurn(agent) {
    const turn = turns.get(agent.id)
    turns.delete(agent.id)
    if (turn?.historicalWorkspaceId) releaseHistoricalWriter(turn.historicalWorkspaceId, turn.binding, agent.id)
  }
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') finishTurn(agent) })
  ctx.on('agent/disposed', ({ agent }) => { finishTurn(agent) })

  const canReviewCloud = binding => config.cloudEnabled && (binding?.canReview || binding?.canReviewCloud)
  const canReviewAttendance = binding => binding?.canReview && binding.canManageAttendance

  ctx.effect(() => ctx.tools.guard(exec => {
    const binding = turns.get(exec.agent?.id)?.binding
    if (binding && (exec.name === toolName || exec.name === cashTool || (exec.name === attendanceTool && binding.canViewAttendance)
      || (config.reviewEnabled && exec.name === reviewTool && binding.canReview)
      || (config.onboardingEnabled && exec.name === contractTool && binding.canOnboard)
      || (config.templateReviewEnabled && !config.documentsEnabled && exec.name === templateTool && binding.canPublishTemplate)
      || (config.documentsEnabled && [searchTemplatesTool, documentTool, documentArchiveTool].includes(exec.name))
      || (config.documentManagementEnabled && exec.name === documentBatchTool)
      || (config.maintenanceEnabled && ((exec.name === maintenanceTool && binding.canReview)
        || ([attendanceChangeTool, attendanceWeekTool].includes(exec.name) && canReviewAttendance(binding))))
      || ([cloudQuery, cloudPreview].includes(exec.name) && canReviewCloud(binding)))) {
      return undefined
    }
    return { reason: '此会话只允许在验证飞书身份后使用人事查询工具',
      info: { name: 'HrAiError', code: 'HR_AI_TOOL_DENIED' } }
  }), 'HR read-only tool policy')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: archivedSessionPath, auth: 'required',
    async handler(request, response, peer) {
      if (request.method !== 'DELETE') {
        response.writeHead(405, { Allow: 'DELETE' }).end()
        return
      }
      const binding = peer?.principal.kind === boundKind ? bindings.get(peer.principal.bindingId) : undefined
      if (!binding) {
        replyJson(response, 403, { code: 'HR_AI_ACCESS_DENIED' })
        return
      }
      const ids = new URL(request.url ?? '/', 'http://local.invalid').searchParams.getAll('sessionId')
      const sessionId = ids.length === 1 ? ids[0] : undefined
      if (!sessionId || !/^session-[0-9a-f-]{36}$/u.test(sessionId)) {
        replyJson(response, 400, { code: 'HR_AI_INVALID_SESSION' })
        return
      }
      try {
        await refresh(binding, binding.peer.signal)
        const workspace = [ctx.workspaceRegistry.get(binding.workspaceId), ...historyWorkspaces(binding)]
          .find(item => item?.sessionIds.includes(sessionId))
        if (!workspace) {
          replyJson(response, 403, { code: 'HR_AI_ACCESS_DENIED' })
          return
        }
        const result = await ctx.workspaceRegistry.removeArchivedSession(workspace.id, sessionId)
        if (result === 'not-archived') {
          replyJson(response, 409, { code: 'HR_AI_SESSION_NOT_ARCHIVED' })
          return
        }
        if (result === 'not-found') {
          replyJson(response, 404, { code: 'HR_AI_NOT_FOUND' })
          return
        }
        invalidateWorkspaceAccess(workspace.id)
        response.writeHead(204, { 'Cache-Control': 'no-store' }).end()
      } catch (error) {
        if (response.destroyed) return
        if (binding.peer.signal.aborted || (error instanceof HrAiError
          && ['HR_AI_SIGNIN_REQUIRED', 'HR_AI_ACCESS_DENIED', 'HR_AI_ACCESS_CHANGED'].includes(error.code))) {
          replyJson(response, 403, { code: 'HR_AI_ACCESS_DENIED' })
        } else {
          ctx.logger.warn('HR archived Session removal failed: %s', error)
          replyJson(response, 503, { code: 'HR_AI_SESSION_REMOVAL_FAILED' })
        }
      }
    },
  }), 'HR archived Session removal')

  if (config.reviewEnabled) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path: reviewPath, auth: 'required',
      async handler(request, response, peer) {
        const binding = peer?.principal.kind === boundKind ? bindings.get(peer.principal.bindingId) : undefined
        if (!binding || (!config.documentsEnabled && !binding.canReview && !canReviewCloud(binding))) {
          replyJson(response, 403, { detail: '当前账号无法审核该会话' })
          return
        }
        let input
        try {
          input = await reviewRequest(request, config.onboardingEnabled && binding.canOnboard,
            config.templateReviewEnabled && binding.canPublishTemplate, config.maintenanceEnabled && binding.canReview,
            canReviewCloud(binding), config.documentsEnabled)
        } catch (error) {
          if (response.destroyed) return
          if (!(error instanceof SyntaxError)) throw error
        }
        if (!input || !ownsSession(binding, input.session_id)) {
          replyJson(response, input ? 403 : 422, { detail: '无法读取该会话的审核单' })
          return
        }
        try {
          await refresh(binding, binding.peer.signal)
          const word = input.verb === 'word'
          const result = await workbench(origin, config.queryTimeoutMs, reviewService + '/act', binding.cookie, binding.peer.signal, {
            headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision },
            body: JSON.stringify(input), review: true, word,
          })
          if (word) {
            response.writeHead(200, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
              'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'Content-Disposition': 'attachment; filename="review-preview.docx"' })
            response.end(result)
          } else {
            replyJson(response, 200, result)
          }
        } catch (error) {
          if (response.destroyed) return
          if (error instanceof HrAiError && error.code === 'HR_AI_REVIEW_INVALID') {
            replyJson(response, error.httpStatus, { detail: error.message })
            return
          }
          const status = error instanceof HrAiError && error.code === 'HR_AI_NOT_FOUND' ? 404
            : binding.peer.signal.aborted || (error instanceof HrAiError && ['HR_AI_SIGNIN_REQUIRED', 'HR_AI_ACCESS_DENIED'].includes(error.code))
              ? 403 : 502
          replyJson(response, status, { detail: '无法确认审核状态，请重新核对' })
        }
      },
    }), 'HR review actions')

    const reviewFailure = (response, binding, error) => {
      if (response.destroyed) return
      if (error instanceof HrAiError && error.code === 'HR_AI_REVIEW_INVALID') {
        replyJson(response, error.httpStatus, { detail: error.message })
        return
      }
      const status = error instanceof HrAiError && error.code === 'HR_AI_NOT_FOUND' ? 404
        : binding.peer.signal.aborted || (error instanceof HrAiError && ['HR_AI_SIGNIN_REQUIRED', 'HR_AI_ACCESS_DENIED', 'HR_AI_ACCESS_CHANGED'].includes(error.code))
          ? 403 : 502
      replyJson(response, status, { detail: '无法读取审核状态，请重新登录后重试' })
    }

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path: pendingReviewsPath, auth: 'required',
      async handler(request, response, peer) {
        const binding = peer?.principal.kind === boundKind ? bindings.get(peer.principal.bindingId) : undefined
        if (!binding) {
          replyJson(response, 403, { detail: '当前账号无法读取审核卡' })
          return
        }
        if (request.method !== 'GET') {
          replyJson(response, 405, { detail: '仅支持读取待确认审核卡' })
          return
        }
        try {
          await refresh(binding, binding.peer.signal)
          const page = new URL(request.url, origin).searchParams.get('recheck_page')
          if (page !== null) {
            const parsedPage = z.coerce.number().int().positive().safeParse(page)
            if (!parsedPage.success) {
              replyJson(response, 422, { detail: '请选择有效的审核页码' })
              return
            }
            const workspace = ctx.workspaceRegistry.get(binding.workspaceId)
            const sessionIds = [...(workspace?.sessionIds ?? []),
              ...historyWorkspaces(binding).filter(item => canContinue(binding, item)).flatMap(item => item.sessionIds)]
            const result = reviewQueue.parse(await workbench(origin, config.queryTimeoutMs, reviewService + '/queue', binding.cookie,
              binding.peer.signal, { headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision },
                body: JSON.stringify({ session_ids: sessionIds, page: parsedPage.data }) }))
            replyJson(response, 200, result)
            return
          }
          const result = pendingReviews.parse(await workbench(origin, config.queryTimeoutMs, reviewService + '/pending', binding.cookie,
            binding.peer.signal, { headers: { 'x-hr-ai-access': binding.revision } }))
          replyJson(response, 200, { ...result, items: result.items.filter(item => ownsSession(binding, item.session_id)) })
        } catch (error) {
          reviewFailure(response, binding, error)
        }
      },
    }), 'HR pending reviews')

    for (const action of [
      { path: recheckPath, endpoint: '/recheck', schema: reviewAddress, cards: input => [input],
        result: (value, input) => z.object({ id: z.string().regex(recordIdPattern), session_id: z.literal(input.session_id) }).strict().parse(value) },
      { path: dismissRechecksPath, endpoint: '/dismiss', schema: dismissRechecks, cards: input => input.cards,
        result: value => z.object({ dismissed: z.array(z.string().regex(recordIdPattern)).min(1).max(recheckPageSize) }).strict().parse(value) },
    ]) ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path: action.path, auth: 'required',
      async handler(request, response, peer) {
        const binding = peer?.principal.kind === boundKind ? bindings.get(peer.principal.bindingId) : undefined
        if (!binding) {
          replyJson(response, 403, { detail: '当前账号无法处理审核卡' })
          return
        }
        let input
        try {
          input = await queueActionRequest(request, action.schema)
        } catch (error) {
          if (response.destroyed) return
          if (!(error instanceof SyntaxError)) throw error
        }
        if (!input || !action.cards(input).every(card => ownsSession(binding, card.session_id))) {
          replyJson(response, input ? 403 : 422, { detail: '无法读取该会话的审核单' })
          return
        }
        try {
          await refresh(binding, binding.peer.signal)
          const result = await workbench(origin, config.queryTimeoutMs, reviewService + action.endpoint, binding.cookie, binding.peer.signal, {
            headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision },
            body: JSON.stringify(input), review: true,
          })
          replyJson(response, 200, action.result(result, input))
        } catch (error) {
          reviewFailure(response, binding, error)
        }
      },
    }), 'HR review queue action ' + action.endpoint)

    ctx.effect(() => ctx.tools.register(defineTool({
      name: reviewTool,
      description: '为一至十条未完成手动待办生成完成审核卡。待办名称须与工作台一致。',
      parameters: { task_titles: { type: 'array', required: true, items: { type: 'string' } } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: `已生成 ${JSON.parse(value).count} 条待办的审核卡。请用户核对卡片。\n` }],
        presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).id }),
      },
      async execute({ task_titles }, exec) {
        const turn = exec.agent && turns.get(exec.agent.id)
        if (!turn?.binding.canReview || !ownsSession(turn.binding, exec.agent.id)) {
          throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号无权发起这类人事变更')
        }
        if (task_titles.length < 1 || task_titles.length > 10
          || task_titles.some(title => !title.trim() || title.trim().length > 100)) {
          throw new ToolArgsError('请提供一至十条手动待办的准确名称')
        }
        const { binding } = turn
        const signal = AbortSignal.any([exec.signal, binding.peer.signal])
        const result = await workbench(origin, config.queryTimeoutMs, reviewService + '/preview', binding.cookie, signal, {
          headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision },
          body: JSON.stringify({ session_id: exec.agent.id, turn: turn.turn, task_titles }),
        })
        if (!reviewMeta.safeParse({ hr_review: result.id }).success
          || !Number.isSafeInteger(result.count) || result.count < 1 || result.count > 10) {
          throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认审核单是否已生成')
        }
        return JSON.stringify(result)
      },
    }), { when: ({ agent }) => [...bindings.values()].some(binding => binding.canReview && ownsSession(binding, agent.id)) }),
    'HR review preview tool')

    if (config.onboardingEnabled) {
      ctx.effect(() => ctx.tools.register(defineTool({
        name: contractTool,
        description: '为一位员工打开入职合同审核卡。请用户在卡片填写合同字段、上传资料、核对 Word 并确认。',
        parameters: {
          by: { type: 'string', required: true, enum: ['number', 'feishu', 'name'], description: '按工号、飞书关联标识或完整姓名查找。新建档案须用工号。' },
          identifier: { type: 'string', required: true, description: '所选类型的准确员工标识。' },
          ...(config.templateReviewEnabled ? { template_title: { type: 'string',
            description: '用户明确选用的已审核发布模板的完整名称。省略则使用默认模板。' } } : {}),
        },
        output: {
          schema: { type: 'string' },
          render: () => [{ type: 'text', text: '已打开入职合同审核卡。请在卡片补齐资料并核对 Word 预览。\n' }],
          presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).id }),
        },
        async execute({ by, identifier, template_title }, exec) {
          const turn = exec.agent && turns.get(exec.agent.id)
          if (!turn?.binding.canOnboard || !ownsSession(turn.binding, exec.agent.id)) {
            throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号无权发起入职合同审核')
          }
          if (!identifier.trim() || identifier.trim().length > 100) {
            throw new ToolArgsError('请提供准确的工号、飞书关联标识或完整姓名')
          }
          if (template_title !== undefined && (!template_title.trim() || template_title.trim().length > 120)) {
            throw new ToolArgsError('请提供已审核发布模板的完整名称')
          }
          const { binding } = turn
          const signal = AbortSignal.any([exec.signal, binding.peer.signal])
          const result = await workbench(origin, config.queryTimeoutMs, reviewService + '/onboarding', binding.cookie, signal, {
            headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision }, review: true,
            body: JSON.stringify({ session_id: exec.agent.id, turn: turn.turn, by, identifier, template_title }),
          })
          if (!reviewMeta.safeParse({ hr_review: result.id }).success) {
            throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认审核单是否已生成')
          }
          return JSON.stringify({ id: result.id })
        },
      }), { when: ({ agent }) => [...bindings.values()].some(binding => binding.canOnboard && ownsSession(binding, agent.id)) }),
      'HR onboarding preview tool')
    }
    if (config.templateReviewEnabled && !config.documentsEnabled) {
      ctx.effect(() => ctx.tools.register(defineTool({
        name: templateTool,
        description: '打开旧合同转空白模板的审核卡。请用户在卡片选择可编辑 Word 原件、预览脱敏结果并确认发布。',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: () => [{ type: 'text', text: '已打开合同模板审核卡。请在卡片选择旧合同并核对 Word 草稿。\n' }],
          presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).id }),
        },
        async execute(_args, exec) {
          const turn = exec.agent && turns.get(exec.agent.id)
          if (!turn?.binding.canPublishTemplate || !ownsSession(turn.binding, exec.agent.id)) {
            throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号无权发起合同模板审核')
          }
          const { binding } = turn
          const signal = AbortSignal.any([exec.signal, binding.peer.signal])
          const result = await workbench(origin, config.queryTimeoutMs, reviewService + '/template', binding.cookie, signal, {
            headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision }, review: true,
            body: JSON.stringify({ session_id: exec.agent.id, turn: turn.turn }),
          })
          if (!reviewMeta.safeParse({ hr_review: result.id }).success) {
            throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认模板审核单是否已生成')
          }
          return JSON.stringify({ id: result.id })
        },
      }), { when: ({ agent }) => [...bindings.values()].some(binding => binding.canPublishTemplate && ownsSession(binding, agent.id)) }),
      'HR contract template review tool')
    }
    if (config.documentsEnabled) {
      const ownsBoundSession = ({ agent }) => [...bindings.values()].some(binding => ownsSession(binding, agent.id))
      const personParameters = {
        subject: { type: 'string', required: true, enum: ['employee', 'candidate'], description: '已有档案用 employee，明确为未入职人员时用 candidate。' },
        by: { type: 'string', enum: ['number', 'feishu', 'name'], description: '仅为已有员工填写的查找方式。' },
        identifier: { type: 'string', description: '仅为已有员工填写的工号、飞书标识或姓名。' },
        provided_fields: { type: 'object', additionalProperties: true,
          description: '用户在对话里提供的非敏感字段，例如姓名、岗位和报到日期。' },
      }
      const includeImages = { type: 'boolean', description: '用户明确要求带图时，使用模板中已核验的图片。默认生成无图 Word。' }
      async function documentRequest(exec, endpoint, data, key) {
        const turn = exec.agent && turns.get(exec.agent.id)
        if (!turn || !ownsSession(turn.binding, exec.agent.id)) {
          throw new HrAiError('HR_AI_ACCESS_DENIED', '请在有权访问的人事会话中使用模板')
        }
        const { binding } = turn
        const signal = AbortSignal.any([exec.signal, binding.peer.signal])
        return workbench(origin, config.queryTimeoutMs, reviewService + endpoint, binding.cookie, signal, {
          headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision }, review: true,
          body: JSON.stringify(key
            ? { session_id: exec.agent.id, turn: turn.turn, ...(key === 'archive' ? data : { [key]: data }) } : data),
        })
      }
      const generatedCard = z.object({ review_id: z.string().regex(/^[0-9a-f]{32}$/) })
      function draftResult(result) {
        const parsed = generatedCard.safeParse(result)
        if (!parsed.success) {
          throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认 Word 文档卡片')
        }
        return JSON.stringify(parsed.data)
      }
      const draftOutput = {
        schema: { type: 'string' },
        render: () => [{ type: 'text', text: 'Word 草稿已生成。缺失字段已留空，可下载补填。\n\n请在下方文档卡查看和操作。' }],
        presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).review_id }),
      }
      ctx.effect(() => ctx.tools.register(defineTool({
        name: searchTemplatesTool,
        description: '检索模板库里的 Word 文件。生成时使用匹配项的 ID，存在多个同类匹配才请用户选择。',
        parameters: {
          keyword: { type: 'string', description: '按名称或用途检索。' },
          category: { type: 'string', enum: templateCategories, description: '限制模板分类。' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          return JSON.stringify(await documentRequest(exec, '/templates/draft-search', args))
        },
      }), { when: ownsBoundSession }), 'HR approved template search tool')
      ctx.effect(() => ctx.tools.register(defineTool({
        name: documentTool,
        description: '直接生成可下载的 Word 草稿。已知字段自动填写，缺失字段留空。',
        parameters: {
          template_id: { type: 'string', required: true, description: '检索得到的模板 ID。' },
          ...personParameters,
          include_images: includeImages,
        },
        output: draftOutput,
        async execute(args, exec) {
          return draftResult(await documentRequest(exec, '/document/generate', args, 'document'))
        },
      }), { when: ownsBoundSession }), 'HR Word generation review tool')
      ctx.effect(() => ctx.tools.register(defineTool({
        name: documentArchiveTool,
        description: '为当前会话的 Word 草稿打开保存审核卡。用户可以点开文档查看，并决定是否保存到员工资料库。',
        parameters: {
          draft_id: { type: 'string', description: '用户选中的草稿 ID。同一批有多份时，取下载链接末尾的 ID。单份时可省略。' },
        },
        output: {
          schema: { type: 'string' },
          render: () => [{ type: 'text', text: '已在原文档回复下打开保存审核卡。点击文档查看内容，再决定是否保存。\n' }],
          presentationMeta: (_args, value) => {
            const card = JSON.parse(value)
            return { hr_review: card.id, hr_review_turn: card.turn }
          },
        },
        async execute(args, exec) {
          const result = await documentRequest(exec, '/document/archive', args, 'archive')
          if (!originReviewMeta.safeParse({ hr_review: result.id, hr_review_turn: result.turn }).success || result.turn === undefined) {
            throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认保存审核卡')
          }
          return JSON.stringify({ id: result.id, turn: result.turn })
        },
      }), { when: ownsBoundSession }), 'HR archive Word draft tool')
      if (config.documentManagementEnabled) {
        ctx.effect(() => ctx.tools.register(defineTool({
          name: documentBatchTool,
          description: '用同一份模板直接为两至十人生成可下载的 Word 草稿。',
          parameters: {
            template_id: { type: 'string', required: true, description: '检索得到并经用户选定的模板 ID。' },
            people: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: personParameters },
              description: '按用户指定的顺序提供人员。' },
            include_images: includeImages,
          },
          output: draftOutput,
          async execute(args, exec) {
            return draftResult(await documentRequest(exec, '/document/generate-batch', args, 'batch'))
          },
        }), { when: ownsBoundSession }), 'HR batch Word draft tool')
      }
    }
    if (config.maintenanceEnabled) {
      async function previewMaintenance(command, exec, canReview) {
        const turn = exec.agent && turns.get(exec.agent.id)
        if (!turn || !canReview(turn.binding) || !ownsSession(turn.binding, exec.agent.id)) {
          throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号无权发起这类工作台维护审核')
        }
        const { binding } = turn
        const signal = AbortSignal.any([exec.signal, binding.peer.signal])
        const result = await workbench(origin, config.queryTimeoutMs, reviewService + '/maintenance', binding.cookie, signal, {
          headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision }, review: true,
          body: JSON.stringify({ session_id: exec.agent.id, turn: turn.turn, command }),
        })
        if (!reviewMeta.safeParse({ hr_review: result.id }).success) {
          throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认维护审核单是否已生成')
        }
        return JSON.stringify({ id: result.id })
      }
      const maintenanceOutput = {
        schema: { type: 'string' },
        render: () => [{ type: 'text', text: '已生成工作台变更审核卡。请用户打开卡片核对并确认。\n' }],
        presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).id }),
      }
      ctx.effect(() => ctx.tools.register(defineTool({
        name: maintenanceTool,
        description: '预览一次工作台档案修改、资料作废或恢复、手动待办维护。用户在会话卡片核对后确认执行。',
        parameters: {
          operation: { type: 'string', required: true, enum: ['employee_edit', 'file_void', 'file_restore', 'task_add', 'task_edit',
            'task_complete', 'task_reopen', 'task_delete'] },
          employee_number: { type: 'string', description: '准确工号。改档必填，员工资料需提供，待办可用来消歧或关联员工。' },
          title: { type: 'string', description: '资料原件完整名称或现有待办准确名称。新建待办使用 new_title。' },
          field: { type: 'string', enum: ['workplace_seat', 'extension', 'job_level'], description: '改档字段，依次为工位、分机号和职级。' },
          value: { type: 'string', description: '改档的新值，空字符串清空。' },
          reason: { type: 'string', description: '作废资料的原因。' },
          new_title: { type: 'string', description: '新增或修改后的手动待办名称。' },
          due_date: { type: 'string', description: '待办截止日期 YYYY-MM-DD。新增待办必填。' },
          due_time: { type: 'string', description: '待办截止时间 HH:MM（新加坡时间）。空字符串清空。' },
        },
        output: maintenanceOutput,
        execute: (command, exec) => previewMaintenance(command, exec, binding => binding.canReview),
      }), { when: ({ agent }) => [...bindings.values()].some(binding => binding.canReview && ownsSession(binding, agent.id)) }),
      'HR workbench maintenance preview tool')
      ctx.effect(() => ctx.tools.register(defineTool({
        name: attendanceChangeTool,
        description: '为一位员工的一天新增、修改或清除工作台考勤，生成审核卡，用户确认后才执行。',
        parameters: {
          operation: { type: 'string', required: true, enum: ['attendance_add', 'attendance_edit', 'attendance_clear'],
            description: 'attendance_add 登记空白考勤，attendance_edit 修改现有考勤，attendance_clear 清除现有考勤。状态不明时先查考勤。' },
          employee_number: { type: 'string', required: true, description: '准确工号。只有姓名时先核对工号，同名请用户确认。' },
          work_date: { type: 'string', required: true, description: '考勤日期 YYYY-MM-DD，或 today、yesterday，按新加坡时间。' },
          status: { type: 'string', enum: ['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent'],
            description: '依次为出勤、事假、病假、出差、休息、缺勤。新增必填，修改省略时保留，清除时不填。' },
          late: { type: 'boolean', description: '出勤的迟到标记。只在用户指定时填写，清除考勤时不填。' },
          early_leave: { type: 'boolean', description: '出勤的早退标记。只在用户指定时填写，清除考勤时不填。' },
        },
        output: maintenanceOutput,
        execute: (command, exec) => previewMaintenance(command, exec, canReviewAttendance),
      }), { when: ({ agent }) => [...bindings.values()].some(binding => canReviewAttendance(binding) && ownsSession(binding, agent.id)) }),
      'HR attendance change preview tool')
      ctx.effect(() => ctx.tools.register(defineTool({
        name: attendanceWeekTool,
        description: '整理一段时间（默认本周，周一为上周）的考勤异常和未登记工作日，生成一张周核对审核卡，用户逐行核对并确认后才写入。'
          + '整理结果以工作台为准；changes 只填用户明确说出的处理方式，不要推断。',
        parameters: {
          start_date: { type: 'string', description: '开始日期 YYYY-MM-DD，或 today、yesterday；省略时用本周一（周一为上周一）。' },
          end_date: { type: 'string', description: '结束日期 YYYY-MM-DD，或 today、yesterday；不晚于今天，跨度最多 14 天。' },
          department: { type: 'string', description: '只核对这个部门。' },
          changes: { type: 'array', description: '用户明确说出的处理方式，最多 300 条。', items: { type: 'object', additionalProperties: false, properties: {
            employee_number: { type: 'string', required: true, description: '准确工号。' },
            work_date: { type: 'string', required: true, description: '日期 YYYY-MM-DD，或 today、yesterday。' },
            status: { type: 'string', required: true, enum: ['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent'],
              description: '依次为出勤、事假、病假、出差、休息、缺勤。' },
            late: { type: 'boolean', description: '出勤的迟到标记。' },
            early_leave: { type: 'boolean', description: '出勤的早退标记。' },
          } } },
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => {
            const { counts, ignored } = JSON.parse(value)
            return [{ type: 'text', text: `已生成考勤周核对卡：异常 ${counts.abnormal} 条，未登记 ${counts.missing} 条`
              + (ignored ? `，${ignored} 条指令未采用，原因见卡片` : '') + '。请用户打开卡片逐行核对并确认。\n' }]
          },
          presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).id }),
        },
        async execute(command, exec) {
          const turn = exec.agent && turns.get(exec.agent.id)
          if (!turn || !canReviewAttendance(turn.binding) || !ownsSession(turn.binding, exec.agent.id)) {
            throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号无权发起考勤周核对')
          }
          const { binding } = turn
          const signal = AbortSignal.any([exec.signal, binding.peer.signal])
          const result = await workbench(origin, config.queryTimeoutMs, reviewService + '/attendance-week', binding.cookie, signal, {
            headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision }, review: true,
            body: JSON.stringify({ session_id: exec.agent.id, turn: turn.turn, command }),
          })
          if (!reviewMeta.safeParse({ hr_review: result.id }).success) {
            throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认考勤周核对卡是否已生成')
          }
          return JSON.stringify({ id: result.id, counts: result.counts, ignored: result.ignored })
        },
      }), { when: ({ agent }) => [...bindings.values()].some(binding => canReviewAttendance(binding) && ownsSession(binding, agent.id)) }),
      'HR attendance week review tool')
    }

    if (config.cloudEnabled) {
      const allow = ({ agent }) => [...bindings.values()].some(binding => canReviewCloud(binding) && ownsSession(binding, agent.id))
      const target = { type: 'string', required: true, description: '工作台关联名称或带数据表和视图的飞书多维表格 HTTPS 链接。' }
      const recruitment = config.recruitmentLink
      const recruitmentDelete = recruitment && config.recruitmentDelete
      async function callCloud(exec, endpoint, command, review) {
        const turn = exec.agent && turns.get(exec.agent.id)
        if (!canReviewCloud(turn?.binding) || !ownsSession(turn.binding, exec.agent.id)) {
          throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号无权在会话访问飞书关联表')
        }
        const { binding } = turn
        const signal = AbortSignal.any([exec.signal, binding.peer.signal])
        return workbench(origin, config.queryTimeoutMs, reviewService + '/cloud/' + endpoint, binding.cookie, signal, {
          headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision,
            ...(!review ? historicalHeaders(turn.historyRevision) : {}) }, review: true,
          body: JSON.stringify(review ? { session_id: exec.agent.id, turn: turn.turn, command } : command),
        })
      }
      ctx.effect(() => ctx.tools.register(defineTool({
        name: cloudQuery,
        description: '按当前飞书账号权限分页读取多维表格记录或电子表格，返回实际列名、行和来源。',
        parameters: {
          target: { type: 'string', ...(!recruitment ? { required: true } : {}),
            description: '工作台关联名称、飞书多维表格或电子表格链接。' + (recruitment ? ' 省略时使用当前招聘邀约表。' : '') },
          fields: { type: 'array', items: { type: 'string' }, description: '可选的准确字段名或标识，最多八项。省略时用获权默认列。' },
          keyword: { type: 'string', description: '可选过滤条件。招聘邀约表按准确候选人姓名过滤；省略时列出当前视图的记录。' },
          page: { type: 'integer', description: '从 1 开始，默认第 1 页，每页 20 条。按 next_page 继续。' },
          worksheet: { type: 'string', description: '电子表格的工作表名称或标识，仅电子表格使用。' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(command, exec) {
          const query = { ...command, target: command.target ?? recruitment }
          if (!query.target) throw new ToolArgsError(['请提供工作台关联名称或飞书视图链接'])
          if (query.target === recruitment && command.keyword && command.fields === undefined) {
            query.fields = ['候选人姓名', '应聘岗位']
          }
          return JSON.stringify(await callCloud(exec, 'query', query, false))
        },
      }), { when: allow }), 'HR delegated Base query tool')
      ctx.effect(() => ctx.tools.register(defineTool({
        name: cloudPreview,
        description: recruitment ? '生成招聘候选人变更审核卡。用户在卡上确认后才执行。' : '为已关联且获准写回的多维表格生成变更审核卡。用户核对并确认后才写回飞书、同步工作台和通知。',
        parameters: {
          ...(recruitment ? { candidate: { type: 'string', description: '修改或删除时提供查到的候选人原姓名。' } } : { target }),
          op: { type: 'string', required: true, enum: recruitment && !recruitmentDelete ? ['add', 'edit'] : ['add', 'edit', 'delete'] },
          record: { type: 'string', description: recruitment ? '修改或删除时提供查到的唯一招聘记录标识。' : '修改或删除时提供查询所得的准确记录标识。' },
          changes_json: { type: 'string', description: recruitment
            ? '字段名到值的 JSON 对象。新增填写「候选人姓名」和「应聘岗位」。修改填写一个字段。整行删除省略。'
            : '新建或修改时填写字段名到值的 JSON 对象，修改仅一个字段，删除省略。' },
        },
        output: {
          schema: { type: 'string' },
          render: () => [{ type: 'text', text: '已生成飞书双向同步审核卡。请打开卡片核对并确认。\n' }],
          presentationMeta: (_args, value) => ({ hr_review: JSON.parse(value).id }),
        },
        async execute({ changes_json, ...values }, exec) {
          let fields
          try { fields = changes_json === undefined ? {} : JSON.parse(changes_json) } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
            throw new ToolArgsError('变更值需为字段到标量值的 JSON 对象')
          }
          const command = recruitment ? { ...values, target: recruitment, fields } : { ...values, fields }
          const result = await callCloud(exec, 'preview', command, true)
          if (!reviewMeta.safeParse({ hr_review: result.id }).success) {
            throw new HrAiError('HR_AI_INVALID_REVIEW', '无法确认飞书审核单是否已生成')
          }
          return JSON.stringify({ id: result.id })
        },
      }), { when: allow }), 'HR Base write preview tool')
    }
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: cashTool,
    description: '查询当前账号可查看的备用金账户余额或收支流水。金额以元返回，流水省略已作废记录。',
    parameters: {
      view: { type: 'string', required: true, enum: ['accounts', 'ledger'], description: 'accounts 查各账户余额总览，ledger 查单个账户的流水。' },
      account: { type: 'string', description: '仅 ledger 使用，填写准确账户名称。只可查看一个账户时可省略。' },
      month: { type: 'string', description: '仅 ledger 使用，接受 YYYY-MM、本月或上月。省略时查询全部月份。' },
      page: { type: 'integer', description: '从 1 开始，默认第 1 页，每页最多 25 条。按 next_page 继续。' },
    },
    output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
    async execute({ view, account, month, page = 1 }, exec) {
      const binding = exec.agent && turns.get(exec.agent.id)?.binding
      if (!binding || binding.peer.signal.aborted || !ownsSession(binding, exec.agent.id)) {
        throw new HrAiError('HR_AI_SIGNIN_REQUIRED', '请使用已登录的飞书账号继续会话')
      }
      if (!Number.isSafeInteger(page) || page < 1 || (view === 'accounts' && (account !== undefined || month !== undefined))
        || (account !== undefined && (!account.trim() || account.trim().length > 100))
        || (month !== undefined && month !== '本月' && month !== '上月' && !cashMonthPattern.test(month))) {
        throw new ToolArgsError(['核对页码、账户名称和月份。查流水时可指定月份 YYYY-MM、本月或上月'])
      }

      const signal = AbortSignal.any([exec.signal, binding.peer.signal])
      const read = endpoint => workbench(origin, config.queryTimeoutMs, endpoint, binding.cookie, signal)
      const accounts = cashAccounts.safeParse(await read(cashPath))
      if (!accounts.success) throw new HrAiError('HR_AI_SOURCE_UNAVAILABLE', '暂时无法核对工作台备用金账户')
      const available = accounts.data.items
      const selected = account === undefined ? (available.length === 1 ? available[0] : undefined)
        : available.find(item => item.name === account.trim())
      const source = { name: '人事工作台备用金', href: new URL('/?panel=hr-workbench', ctx.webApp.getAdvertisedUrl()).href }
      if (view === 'accounts' || selected === undefined) {
        await refresh(binding, signal)
        const rows = available.map(item => ({ account: item.name, opening_yuan: yuan(item.opening_cents),
          income_yuan: yuan(item.income_cents), spent_yuan: yuan(item.spent_cents),
          pending_yuan: yuan(item.pending_cents), balance_yuan: yuan(item.balance_cents) }))
        return JSON.stringify({ view: 'accounts', ...(view === 'ledger' ? { select_account: true } : {}), ...cashPage(rows, page), source })
      }

      const period = cashMonth(month, accounts.data.today)
      const path = `${cashPath}/accounts/${selected.id}/entries?${new URLSearchParams({ month: period })}`
      const ledger = cashLedger.safeParse(await read(path))
      if (!ledger.success || ledger.data.month !== period || ledger.data.total < ledger.data.items.length) {
        throw new HrAiError('HR_AI_SOURCE_UNAVAILABLE', '暂时无法核对工作台备用金流水')
      }
      await refresh(binding, signal)
      const data = ledger.data
      const rows = data.items.toReversed().map(item => ({ date: item.occurred_on, summary: item.summary, category: item.category,
        income_yuan: item.direction === 'credit' ? yuan(item.cents) : null,
        spent_yuan: item.direction === 'debit' ? yuan(item.cents) : null,
        balance_yuan: yuan(item.running_balance_cents), reimbursement: { pending: '待报销', reimbursed: '已报销', '': null }[item.status],
      }))
      return JSON.stringify({ view, account: selected.name, month: period || null,
        opening_yuan: yuan(data.opening_cents), income_yuan: yuan(data.income_cents), spent_yuan: yuan(data.spent_cents),
        closing_yuan: yuan(data.closing_cents), available: rows.length, ...cashPage(rows, page, data.total), source })
    },
  })), 'HR petty cash query tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: attendanceTool,
    description: '查询人事工作台实际登记的考勤，适用于查出勤、请假、迟到、早退、缺勤、考勤异常或「考勤不过关的人」。结果分别统计已登记、异常和未登记的人天，并提供工作台来源。登记尚不完整时，回答须注明未登记人数或人天。',
    parameters: {
      start_date: { type: 'string', description: '查询日期或范围开始日。接受 YYYY-MM-DD、today（默认）或 yesterday，按新加坡时间。' },
      end_date: { type: 'string', description: '范围结束日，格式同 start_date。省略时只查一天。含首尾最多 31 天，最晚为今天。' },
      scope: { type: 'string', enum: attendanceScope, description: 'all（默认）查全部；abnormal 查缺勤、迟到或早退；missing 查未登记。问考勤不过关的人时用 abnormal。' },
      employee: { type: 'string', description: '可选的准确姓名或工号。同名时返回匹配员工，可用工号区分。' },
      department: { type: 'string', description: '可选的准确部门名称。' },
      page: { type: 'integer', description: '从 1 开始，每页最多 25 条。按 next_page 继续。' },
    },
    output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
    async execute(query, exec) {
      const turn = exec.agent && turns.get(exec.agent.id)
      const binding = turn?.binding
      if (!binding || binding.peer.signal.aborted || !ownsSession(binding, exec.agent.id)) {
        throw new HrAiError('HR_AI_SIGNIN_REQUIRED', '请使用已登录的飞书账号继续会话')
      }
      if (!binding.canViewAttendance) throw new HrAiError('HR_AI_ACCESS_DENIED', '当前账号没有查看工作台考勤的权限')
      const signal = AbortSignal.any([exec.signal, binding.peer.signal])
      const result = attendanceResult.safeParse(await workbench(origin, config.queryTimeoutMs, attendancePath, binding.cookie, signal, {
        headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision, ...historicalHeaders(turn.historyRevision) },
        body: JSON.stringify(query),
      }))
      if (!result.success) throw new HrAiError('HR_AI_SOURCE_UNAVAILABLE', '暂时无法核对工作台考勤记录')
      signal.throwIfAborted()
      const { source, ...attendance } = result.data
      return JSON.stringify({ ...attendance, source: { ...source, href: new URL('/?panel=hr-workbench', ctx.webApp.getAdvertisedUrl()).href } })
    },
  }), { when: ({ agent }) => [...bindings.values()].some(binding => binding.canViewAttendance && ownsSession(binding, agent.id)) }),
  'HR attendance query tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: toolName,
    description: '读取人事业务、飞书文档和当前登录身份。文档查询返回正文摘录、原文链接、读取时间和覆盖范围。',
    parameters: {
      query: { type: 'string', required: true,
        description: 'on_roll_list 查工作台在册员工明细。current_user 读取当前飞书登录姓名。knowledge_search 查业务文档，knowledge_link 读指定原文，knowledge_my_documents 查归当前账号所有的文档，knowledge_my_assignments 查明确提及本人分工的资料。company_profile 查公司简介。三种人数分别是 on_roll_count 工作台在册、synced_count 已同步、feishu_count 飞书实时。',
        enum: ['employee', 'archived_employee', 'employee_contracts', 'open_tasks', 'on_roll_list', 'on_roll_count', 'synced_count',
          'feishu_count', 'current_user', 'knowledge_search', 'knowledge_link', 'company_profile', 'knowledge_my_documents', 'knowledge_my_assignments',
          'knowledge_table_search', 'knowledge_my_tables'] },
      number: { type: 'string', description: '工号。查档案或合同提供工号、姓名、关联飞书身份中的一个，查待办可省略。' },
      name: { type: 'string', description: '准确员工姓名。同名时请用户补工号。' },
      feishu_id: { type: 'string', description: '用户明确提供的已关联飞书 Open ID。' },
      keyword: { type: 'string', description: 'knowledge_search 和 knowledge_table_search 必填短业务关键词，本人归属或分工查询可用关键词限定主题。最多 30 字为宜。' },
      url: { type: 'string', description: 'knowledge_link 的飞书文档或知识库链接。' },
      page: { type: 'integer', description: '仅 on_roll_list 使用，从 1 开始，默认第 1 页，每页最多 25 人。按返回的 next_page 继续。' },
    },
    output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
    async execute({ query, number, name, feishu_id, keyword, url, page }, exec) {
      const turn = exec.agent && turns.get(exec.agent.id)
      const binding = turn?.binding
      if (!binding || binding.peer.signal.aborted || !ownsSession(binding, exec.agent.id)) {
        throw new HrAiError('HR_AI_SIGNIN_REQUIRED', '请使用已登录的飞书账号继续会话')
      }
      const input = { query, number: number?.trim(), name: name?.trim(), feishu_id: feishu_id?.trim(),
        keyword: keyword?.trim(), url: url?.trim() }
      const employees = [number, name, feishu_id].filter(value => value !== undefined).length
      const personal = ['knowledge_my_documents', 'knowledge_my_assignments', 'knowledge_my_tables'].includes(query)
      if ((number !== undefined && !numberPattern.test(input.number))
        || (employeeQueries.has(query) ? employees !== 1 : employees > (query === 'open_tasks' ? 1 : 0))
        || (!personal && (keyword !== undefined) !== ['knowledge_search', 'knowledge_table_search'].includes(query))
        || ((url !== undefined) !== (query === 'knowledge_link'))) {
        throw new ToolArgsError(['请提供查询所需的员工标识、关键词或飞书文档链接'])
      }
      if (page !== undefined && (query !== 'on_roll_list' || !Number.isSafeInteger(page) || page < 1)) {
        throw new ToolArgsError(['页码仅用于在册明细查询，且必须是正整数'])
      }
      const signal = AbortSignal.any([exec.signal, binding.peer.signal])
      const runQuery = args => workbench(origin, config.queryTimeoutMs, queryPath, binding.cookie, signal, {
        headers: { 'Content-Type': 'application/json', 'x-hr-ai-access': binding.revision, ...historicalHeaders(turn.historyRevision) },
        body: JSON.stringify(args),
      })
      let result
      if (query === 'on_roll_list') {
        const scope = rosterScope.safeParse(await runQuery({ query: 'on_roll_count' }))
        const roster = rosterSummary.safeParse(await workbench(origin, config.queryTimeoutMs, rosterPath, binding.cookie, signal))
        if (!scope.success || !roster.success) {
          throw new HrAiError('HR_AI_SOURCE_UNAVAILABLE', '暂时无法核对工作台的在册员工明细')
        }
        await refresh(binding, signal)
        const { statuses, source } = scope.data
        const { last_synced_at } = roster.data
        const inScope = roster.data.employees.filter(employee => statuses.includes(employee.status))
        const currentPage = page ?? 1
        const offset = (currentPage - 1) * rosterPageSize
        result = {
          total: inScope.length, page: currentPage,
          next_page: offset + rosterPageSize < inScope.length ? currentPage + 1 : null,
          employees: inScope.slice(offset, offset + rosterPageSize).map((employee, index) => ({ order: offset + index + 1, ...employee })),
          source: { ...source, synced_at: last_synced_at ?? null },
        }
      } else {
        result = await runQuery(input)
      }
      signal.throwIfAborted()
      const link = record => {
        if (record?.href === undefined) return
        if (typeof record.href === 'string' && workbenchSource.test(record.href)) {
          record.href = new URL(record.href, ctx.webApp.getAdvertisedUrl()).href
        } else delete record.href
      }
      link(result.source)
      for (const item of result.documents ?? []) {
        link(item)
        link(item.source)
      }
      return JSON.stringify(result)
    },
  })), 'HR native query tool')
}
