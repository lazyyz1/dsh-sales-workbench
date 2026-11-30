import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { previewTemplate, serveDocumentPdf, templatePrintFailure } from './template-print.mjs'

const mountPath = '/hr-archive'
const prefix = `${mountPath}/`
const identifier = '[A-Za-z0-9_-]+'
const employeePage = new RegExp(`^/employees/${identifier}$`)
const materials = new RegExp(`^/api/employees/${identifier}/materials$`)
const materialValidation = new RegExp(`^/api/employees/${identifier}/materials/validate$`)
const materialFile = new RegExp(`^/api/employees/${identifier}/materials/${identifier}/(?:pdf|file)$`)
const ehrAttachments = new RegExp(`^/api/employees/${identifier}/ehr-attachments(?:/[a-f0-9]{64}/file)?$`)
const taskCompletion = new RegExp(`^/api/workbench/tasks/${identifier}/complete$`)
const taskEdit = new RegExp(`^/api/workbench/tasks/${identifier}/edit$`)
const taskDelete = new RegExp(`^/api/workbench/tasks/${identifier}/delete$`)
const employeeEdit = new RegExp(`^/api/employees/${identifier}/edit$`)
const employeeHistory = new RegExp(`^/api/employees/${identifier}/history$`)
const archiveImpact = new RegExp(`^/api/employees/${identifier}/archive-impact$`)
const archiveChange = new RegExp(`^/api/employees/${identifier}/(?:void|restore)$`)
const rosterReview = /^\/api\/roster\/reviews\/[a-f0-9]{32}\/decision$/
const rosterRun = new RegExp(`^/api/roster/runs/${identifier}$`)
const rosterConfirm = new RegExp(`^/api/roster/runs/${identifier}/confirm$`)
const rosterCancel = new RegExp(`^/api/roster/runs/${identifier}/(?:cancel|delete)$`)
const rosterCorrect = new RegExp(`^/api/roster/runs/${identifier}/rows/${identifier}$`)
const rosterReads = new Set(['/api/roster/settings', '/api/roster/me', '/api/roster/runs', '/api/roster/reviews'])
const rosterCommands = new Set(['/api/roster/check', '/api/roster/previews'])
const importUpload = '/api/employees/imports'
const importBatch = new RegExp(`^${importUpload}/${identifier}$`)
const importReview = new RegExp(`^${importUpload}/${identifier}/review$`)
const importRowEdit = new RegExp(`^${importUpload}/${identifier}/rows/[0-9]+/edit$`)
const feishuImport = /^\/api\/feishu-roster-import\/(?:employee|batch)\/[a-f0-9]{32}$/
const feishuImportCheck = /^\/api\/feishu-roster-import\/(?:employee|batch)\/[a-f0-9]{32}\/check$/
const feishuImportFile = /^\/api\/feishu-roster-import\/(?:employee|batch)\/[a-f0-9]{32}\/file$/
const templateFile = new RegExp(`^/api/workbench/templates/${identifier}/file$`)
const templatePrint = new RegExp(`^/api/workbench/templates/${identifier}/print(?:\\.pdf)?$`)
const templateVersions = new RegExp(`^/api/workbench/templates/${identifier}/versions$`)
const templateReplace =new RegExp(`^/api/workbench/templates/${identifier}/replace$`)
const templateCollection = '/api/workbench/templates'
const templateBatchDownload = `${templateCollection}/batch-download`
const templateRecognition = new RegExp(`^${templateCollection}/${identifier}/recognition$`)
const templateRecognitionAction = `${templateCollection}/recognition/act`
const generatedDocumentFile = /^\/api\/workbench\/(?:generated-documents|word-drafts)\/[a-f0-9]{32}$/
const wordDraftArchive = /^\/api\/workbench\/word-drafts\/[a-f0-9]{32}\/archive$/
const wordDraftPreview = /^\/api\/workbench\/word-drafts\/[a-f0-9]{32}(?:\/archive\/[a-f0-9]{32})?\/preview$/
const officeUpload = '/api/workbench/library/office'
const officeFile = new RegExp(`^${officeUpload}/${identifier}/file$`)
const documentEdit = new RegExp(`^/api/workbench/library/documents/${identifier}/(?:category|void|restore|delete)$`)
const proofAction = new RegExp(`^/api/employees/${identifier}/(?:employment-proof|departure-proof)/(?:preview|confirm)$`)
const intakeAction = /^\/api\/employees\/onboarding\/(?:preview|confirm)$/
const migrationAction = /^\/api\/workbench\/migration\/(?:preview|confirm)$/
const cashLedger = new RegExp(`^/api/workbench/cash/accounts/${identifier}/(?:entries|export)$`)
const cashVoid = new RegExp(`^/api/workbench/cash/entries/${identifier}/void$`)
const cashAccountWrite = new RegExp(`^/api/workbench/cash/accounts/${identifier}(?:/closings)?$`)
const cashImport = /^\/api\/workbench\/cash\/import\/(?:preview|confirm)$/
const outboundFile = new RegExp(`^/api/workbench/assistant/outbound/${identifier}/file$`)
const outboundSimulate = new RegExp(`^/api/workbench/assistant/outbound/${identifier}/simulate$`)
const simulateNotice = new RegExp(`^/api/workbench/notices/${identifier}/simulate$`)
const accessPath = '/api/workbench/access'
const accessCandidatesPath = `${accessPath}/candidates`
const documentKey = '(?:employee-ledger|recruitment|[0-9a-f]{32})'
const cloudRecords = new RegExp(`^/api/hr-documents/${documentKey}/records$`)
const cloudLinkChange = new RegExp(`^/api/hr-documents/links/${documentKey}/(?:edit|remove|refresh)$`)
const cloudReviewRead = new RegExp(`^/api/hr-documents/${documentKey}/(?:units|workspace|remote-status|fields|notification-status)$`)
const cloudBatch = new RegExp(`^/api/hr-documents/${documentKey}/batches/[0-9a-f-]{36}$`)
const cloudBatchCommit = new RegExp(`^/api/hr-documents/${documentKey}/commit-batch$`)
const cloudReviewWrite = new RegExp(`^/api/hr-documents/${documentKey}/(?:compare|decision|sync|lock|unlock|commit|commit-batch|delete-preview)$`)
const cloudReviewSync = new RegExp(`^/api/hr-documents/${documentKey}/sync$`)
const taskReopen = new RegExp(`^/api/workbench/tasks/${identifier}/reopen$`)
const recruitmentLink = new RegExp(`^/api/hr-documents/recruitment/records/${identifier}/link$`)
const sessionPath = '/api/workbench/session'
const attendanceRows = '/api/workbench/attendance/rows'
const authPrefix = '/api/workbench/auth/feishu'
const loginPath = `${authPrefix}/login`
const callbackPath = `${authPrefix}/callback`
const logoutPath = `${authPrefix}/logout`
const authActivityPath = `${authPrefix}/activity`
const knowledgeOriginal = '/api/workbench/knowledge/open'
const authRedirects = new Set([loginPath, callbackPath])
const resumeCallback = 'location.replace(location.pathname + location.search)'
const callbackScriptHash = createHash('sha256').update(resumeCallback).digest('base64')
const callbackDocument = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>正在返回人事工作台</title>
<p>正在返回人事工作台…</p><noscript>请刷新当前页面以继续登录。</noscript><script>${resumeCallback}</script></html>`
const demoCookie = 'hr_workbench_demo='
// Cookies the service may set or receive through this mount: the mock session, the Feishu session, and the one-time OAuth state.
const sessionCookies = [demoCookie, 'hr_workbench_feishu=', 'hr_workbench_oauth_state=']
// Query parameters forwarded per route; everything else is dropped so the proxy never relays unreviewed input.
const queryAllowed = new Map([
  [loginPath, ['mode', 'remember', 'reauthorize']],
  [knowledgeOriginal, ['url']],
  ['/api/employees', ['archived']],
  ['/api/roster/reviews', ['pending', 'page', 'size', 'q', 'fields']],
  [callbackPath, ['state', 'code', 'error']],
  [accessCandidatesPath, ['q']],
  ['/api/workbench/audit', ['q', 'page', 'page_size']],
  ['/api/workbench/library', ['q', 'category', 'employee_id', 'section', 'page', 'archived']],
  ['/api/hr-documents/recruitment/employee', ['number']],
  ['/api/hr-documents/catalog', ['q', 'search', 'page_token', 'scan', 'folder_url']],
  ['/api/roster/runs', ['page', 'size']],
  ['/api/workbench/attendance', ['month', 'q', 'department', 'scope', 'page', 'page_size']],
  ['/api/workbench/attendance/export', ['month', 'q', 'department', 'scope']],
  ['/api/workbench/attendance/record', ['employee_id', 'work_date']],
  ['/api/workbench/attendance/week', ['start', 'end', 'department']],
])
const queryFor = path => importBatch.test(path) ? ['page'] : templateFile.test(path) ? ['version']
  : cloudReviewSync.test(path) ? ['force'] : cloudReviewRead.test(path) ? ['unit'] : cloudRecords.test(path) ? ['cursor', 'view_id'] : cashLedger.test(path) ? ['month', 'handler', 'category', 'status', 'show_voided'] : queryAllowed.get(path) ?? []
// Where a finished sign-in lands: the Harness page with this panel selected.
const landingPanel = 'hr-workbench'
const files = new Set([
  '/vue.js', '/assets/archive.js', '/assets/archive.css', '/assets/workbench.js', '/assets/library.js',
  '/assets/employee-imports.js', '/assets/employment-proof.js',
  '/assets/access.js', '/assets/roster-sync.js',
])
const getPaths = new Set([
  knowledgeOriginal,
  templateCollection,
  '/api/employees', '/api/workbench/data', '/api/workbench/library', '/api/workbench/audit', sessionPath, loginPath, callbackPath,
  importUpload, '/api/employees/excel/template', '/api/employees/excel/sample', '/api/employees/excel/export',
  '/api/workbench/employment-proof/template', '/api/workbench/departure-proof/template', '/api/hr-documents', accessPath, accessCandidatesPath,
  '/api/hr-documents/recruitment/employee', '/api/hr-documents/catalog',
  '/api/workbench/operations', '/api/workbench/cash', '/api/workbench/assistant/outbound', '/api/workbench/notices',
  '/api/workbench/attendance', '/api/workbench/attendance/record', '/api/workbench/attendance/export',
  '/api/workbench/attendance/week', '/api/workbench/attendance/calendar', '/api/hr-documents/reviews/pending',
  '/api/workbench/morning-report', '/api/workbench/morning-report/preview', '/api/workbench/materials/gaps',
])
const jsonPosts = new Set([
  templateBatchDownload,
  templateRecognitionAction,
  '/api/employees/imports/delete',
  '/api/hr-documents/inspect', '/api/hr-documents/links',
  '/api/workbench/tasks', '/api/workbench/tasks/complete', '/api/employees', '/api/roster/settings', '/api/employees/excel/export-sensitive',
  '/api/hr-documents/employee-ledger/prepare-import', sessionPath, accessPath,
  '/api/workbench/cash/accounts', '/api/workbench/cash/preview', '/api/workbench/cash/confirm', '/api/workbench/cash/entries',
  '/api/workbench/cash/reimburse',
  '/api/workbench/assistant/ask', '/api/workbench/assistant/confirm',
  '/api/workbench/attendance/save', '/api/workbench/attendance/batch', '/api/workbench/attendance/calendar', attendanceRows,
  '/api/workbench/attendance/calendar/override',
  '/api/workbench/morning-report/send', '/api/workbench/morning-report/schedule', '/api/workbench/morning-report/history/delete',
])
const maxMultipartBytes = 11 * 1024 * 1024
const maxJsonBytes = 16 * 1024
// A weekly attendance save carries up to 300 reviewed rows.
const maxAttendanceRowsBytes = 128 * 1024
const maxCloudBatchBytes = 256 * 1024
const contentHeaders = ['content-type', 'content-length', 'content-disposition', 'content-range', 'accept-ranges']

/** Carries the archive page and API on the authenticated Harness origin. */
export const name = 'hr-employee-archive'

/** The Web profile supplies authentication and HTTP route registration. */
export const inject = ['webServer', 'webApp']

/**
 * Mount the employee archive and its workbench shortcut for the lifetime of this profile entry.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Harness host context.
 * @param {{ serviceOrigin: string, rootFeishuSession?: boolean }} config - Local service and browser authentication scope.
 */
export function apply(ctx, config) {
  const upstream = new URL(config.serviceOrigin)
  if (upstream.protocol !== 'http:' || upstream.username || upstream.password
    || upstream.pathname !== '/' || upstream.search || upstream.hash
    || !['127.0.0.1', 'localhost', 'host.docker.internal'].includes(upstream.hostname)) {
    throw new Error('hr-employee-archive: serviceOrigin must name a local HTTP service')
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/hr-workbench', auth: 'required',
    handler(incoming, outgoing) {
      outgoing.setHeader('Cache-Control', 'no-store')
      if (incoming.method !== 'GET' && incoming.method !== 'HEAD') return empty(outgoing, 405, 'GET, HEAD')
      outgoing.writeHead(303, { Location: landing('/') }).end()
    },
  }), 'employee archive: workbench shortcut')

  // Commit a same-origin document before processing Feishu's cross-site return.
  // The second navigation still goes through Harness admission and OAuth state validation.
  ctx.on('webserver/request', async (incoming, outgoing, next) => {
    if (incoming.method !== 'GET'
      || incoming.url?.split('?', 1)[0] !== mountPath + callbackPath
      || incoming.headers['sec-fetch-site'] !== 'cross-site'
      || incoming.headers['sec-fetch-mode'] !== 'navigate'
      || incoming.headers['sec-fetch-dest'] !== 'document') {
      await next()
      return
    }
    outgoing.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${callbackScriptHash}'; frame-ancestors 'none'; base-uri 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    }).end(callbackDocument)
  })

  ctx.effect(async () => {
    const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
    const page = html.replace('<base href="/">', `<base href="${prefix}">`)
    if (page === html) throw new Error('hr-employee-archive: missing base element')
    return ctx.webServer.register({
      kind: 'prefix', path: mountPath, auth: 'required',
      handler: (incoming, outgoing) => serve(incoming, outgoing, {
        page, upstream, logger: ctx.logger, rootFeishuSession: config.rootFeishuSession,
        advertisedUrl: () => ctx.webApp.getAdvertisedUrl(),
        getOfficeKit: () => ctx.get('officeKit'),
      }),
    })
  }, 'employee archive: authenticated routes')
}

/** Route the archive's pages, assets and API to the local service. */
async function serve(incoming, outgoing, { page, upstream, logger, rootFeishuSession, advertisedUrl, getOfficeKit }) {
  const { pathname, searchParams } = new URL(incoming.url, 'http://localhost')
  const route = pathname === mountPath ? '/' : pathname.slice(mountPath.length)
  outgoing.setHeader('Cache-Control', 'no-store')
  outgoing.setHeader('X-Content-Type-Options', 'nosniff')
  outgoing.setHeader('X-Frame-Options', 'SAMEORIGIN')

  const printing = templatePrint.test(route)
  const libraryPreview = searchParams.get('preview') === 'pdf' && (materialFile.test(route) || officeFile.test(route))
  const version = searchParams.get('version')
  const printLanguage = searchParams.get('lang')
  if (printing || libraryPreview) {
    if (incoming.method !== 'GET') return empty(outgoing, 405, 'GET')
    if (incoming.headers['sec-fetch-site'] === 'cross-site') return empty(outgoing, 403)
  }
  if (printing && (!version || !/^[1-9]\d{0,14}$/.test(version))) return templatePrintFailure(outgoing, 422, printLanguage)
  const path = printing ? route.replace(/\/print(?:\.pdf)?$/, '/file') : route

  if (['/', '/employees', '/templates', '/library', '/activity', '/access', '/roster-sync', '/employee-imports'].includes(path) || employeePage.test(path)) {
    if (!['GET', 'HEAD'].includes(incoming.method)) return empty(outgoing, 405, 'GET, HEAD')
    outgoing.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    outgoing.end(incoming.method === 'HEAD' ? undefined : page)
    return
  }

  const method = incoming.method
  const materialPath = materials.test(path)
  const multipart = materialPath || materialValidation.test(path) || templateReplace.test(path) || path === templateCollection || path === officeUpload || path === importUpload
    || intakeAction.test(path) || migrationAction.test(path) || cashImport.test(path) || path === '/api/workbench/cash/scan' || feishuImportFile.test(path)
    || wordDraftArchive.test(path)
  const json = jsonPosts.has(path) || taskEdit.test(path) || taskDelete.test(path) || employeeEdit.test(path) || importReview.test(path) || importRowEdit.test(path)
    || rosterConfirm.test(path) || rosterCorrect.test(path) || documentEdit.test(path) || proofAction.test(path) || recruitmentLink.test(path)
    || cashVoid.test(path) || cashAccountWrite.test(path) || outboundSimulate.test(path) || cloudLinkChange.test(path) || taskReopen.test(path) || cloudReviewWrite.test(path)
    || feishuImportCheck.test(path) || archiveChange.test(path) || rosterReview.test(path)
  const downloadable = materialFile.test(path) || ehrAttachments.test(path) || officeFile.test(path) || generatedDocumentFile.test(path)
  const readable = materialPath || files.has(path) || getPaths.has(path) || downloadable || templateFile.test(path) || templateVersions.test(path) || importBatch.test(path)
    || rosterReads.has(path) || rosterRun.test(path) || employeeHistory.test(path) || cloudRecords.test(path) || cloudReviewRead.test(path)
    || cashLedger.test(path) || outboundFile.test(path) || feishuImport.test(path) || archiveImpact.test(path) || cloudBatch.test(path)
    || wordDraftArchive.test(path) || wordDraftPreview.test(path)
  const writable = multipart || json || path === '/api/roster/sync' || rosterCommands.has(path) || rosterCancel.test(path)
    || taskCompletion.test(path) || path === logoutPath || path === authActivityPath
    || simulateNotice.test(path) || path === '/api/workbench/notices/refresh' || templateRecognition.test(path)
  if (!readable && !writable) return empty(outgoing, 404)
  const hasBody = method === 'POST' && (multipart || json)
  if (method === 'POST' && writable) {
    const origin = incoming.headers.origin
    const host = incoming.headers.host
    if (incoming.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) {
      return problem(outgoing, 403, '请从人事工作台提交操作')
    }
    if (hasBody) {
      const bytes = incoming.headers['content-length']
      const kind = (incoming.headers['content-type'] ?? '').split(';', 1)[0]
      if (bytes === undefined) return problem(outgoing, 411, '请从人事工作台重新提交')
      const limit = multipart ? maxMultipartBytes : cloudBatchCommit.test(path) || path === templateRecognitionAction ? maxCloudBatchBytes
        : path === attendanceRows ? maxAttendanceRowsBytes : maxJsonBytes
      if (Number(bytes) > limit) {
        return problem(outgoing, 413, multipart ? '文件最大支持 10 MB' : '提交内容过长，请缩短后重试')
      }
      if (kind !== (multipart ? 'multipart/form-data' : 'application/json')) {
        return problem(outgoing, 415, '请从人事工作台重新提交')
      }
    }
  } else if (!readable || (method !== 'GET' && method !== 'HEAD')) {
    return empty(outgoing, 405, [readable && 'GET, HEAD', writable && 'POST'].filter(Boolean).join(', '))
  }

  const disconnect = new AbortController()
  const abort = () => disconnect.abort()
  outgoing.once('close', abort)
  try {
    const response = await new Promise((resolve, reject) => {
      // The sign-in start compares the Host it sees with the registered redirect address, so it gets the browser's own.
      const headers = { host: path === loginPath && incoming.headers.host ? incoming.headers.host : '127.0.0.1' }
      if (cloudBatchCommit.test(path)) headers['x-hr-workbench-origin'] = new URL(advertisedUrl()).origin
      const cookies = incoming.headers.cookie?.split(';').map(value => value.trim())
        .filter(value => sessionCookies.some(name => value.startsWith(name))) ?? []
      if (cookies.length) headers.cookie = cookies.join('; ')
      for (const key of hasBody ? ['content-type', 'content-length'] : printing || libraryPreview ? [] : ['range']) {
        if (incoming.headers[key] !== undefined) headers[key] = incoming.headers[key]
      }
      const target = new URL(path, upstream)
      if (libraryPreview) target.searchParams.set('preview_image', 'true')
      else if ((downloadable || wordDraftPreview.test(path)) && searchParams.get('download') === '1') target.searchParams.set('download', '1')
      for (const key of queryFor(path)) {
        const value = searchParams.get(key)
        if (value !== null) target.searchParams.set(key, value)
      }
      const forward = request(target, {
        method,
        headers,
        signal: AbortSignal.any([disconnect.signal, AbortSignal.timeout(120_000)]),
      }, resolve)
      forward.once('error', reject)
      if (hasBody) incoming.pipe(forward)
      else forward.end()
    })
    if (printing || libraryPreview) {
      try {
        if (response.statusCode === 200 && printing && !route.endsWith('.pdf')) {
          return previewTemplate(outgoing, response, version, printLanguage)
        }
        const failure = response.statusCode === 200
          ? await serveDocumentPdf(outgoing, response, getOfficeKit(), version ?? 'original', disconnect.signal)
          : response.statusCode ?? 502
        if (failure !== undefined) {
          if (printing) return templatePrintFailure(outgoing, failure, printLanguage, response.statusCode === 200 ? version : undefined)
          return problem(outgoing, failure, '无法加载资料预览，请重试或下载原件')
        }
        return
      } finally {
        response.destroy()
      }
    }
    for (const key of contentHeaders) {
      if (response.headers[key] !== undefined) outgoing.setHeader(key, response.headers[key])
    }
    if (feishuImport.test(path) || feishuImportCheck.test(path) || feishuImportFile.test(path) || path === '/api/roster/reviews'
      || archiveImpact.test(path) || rosterReview.test(path) || path === '/api/employees' || path === templateBatchDownload
      || templateRecognition.test(path) || path === templateRecognitionAction || generatedDocumentFile.test(path)
      || wordDraftArchive.test(path) || wordDraftPreview.test(path)) {
      outgoing.setHeader('Cache-Control', 'no-store')
    }
    const setsCookie = path === sessionPath || authRedirects.has(path) || path === logoutPath
    if (setsCookie && response.headers['set-cookie']) {
      outgoing.setHeader('Set-Cookie', response.headers['set-cookie']
        .filter(value => sessionCookies.some(name => value.startsWith(name)))
        .map(value => rootFeishuSession && value.startsWith('hr_workbench_feishu=') ? value : movePath(value)))
    }
    if (authRedirects.has(path) && response.headers.location) {
      outgoing.setHeader('Location', landing(response.headers.location))
      if (response.headers['referrer-policy']) outgoing.setHeader('Referrer-Policy', response.headers['referrer-policy'])
    }
    if (path === knowledgeOriginal && response.statusCode === 303 && response.headers.location) {
      const original = new URL(response.headers.location)
      if (original.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*feishu\.cn$/i.test(original.host)
        || original.username || original.password) throw new Error('Invalid knowledge original redirect')
      outgoing.setHeader('Location', original.href)
      outgoing.setHeader('Referrer-Policy', 'no-referrer')
    }
    outgoing.writeHead(response.statusCode)
    await pipeline(response, outgoing)
  } catch (error) {
    if (disconnect.signal.aborted) return
    logger.warn('employee archive: local service request failed', error)
    if (outgoing.headersSent) outgoing.destroy()
    else if (printing) templatePrintFailure(outgoing, 502, printLanguage, version)
    else if (libraryPreview) problem(outgoing, 502, '无法加载资料预览，请重试或下载原件')
    else problem(outgoing, 502, '归档服务暂时不可用，请稍后重试')
  } finally {
    outgoing.off('close', abort)
  }
}

/**
 * Scope a service cookie to this mount so the browser sends it only here and a delete line still matches it.
 * @param {string} cookie - one Set-Cookie value from the service.
 * @returns {string} the same cookie with its Path moved under the mount.
 */
function movePath(cookie) {
  return cookie.replace(/; Path=([^;]*)/i, (_whole, path) => `; Path=${path === '/' ? mountPath : mountPath + path}`)
}

/**
 * Turn a redirect the service issued into one the browser can follow. The service's own root is the Harness page
 * with this panel selected; an absolute address (Feishu's authorization page) is kept; any other service path stays under the mount.
 * @param {string} location - the Location value from the service.
 * @returns {string} the Location to send to the browser.
 */
function landing(location) {
  if (!location.startsWith('/')) return location
  const target = new URL(location, 'http://service.invalid')
  if (target.pathname !== '/') return mountPath + target.pathname + target.search
  target.searchParams.set('panel', landingPanel)
  return `/${target.search}`
}

function empty(response, status, allow) {
  if (allow !== undefined) response.setHeader('Allow', allow)
  response.writeHead(status).end()
}

function problem(response, status, detail) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify({ detail }))
}
