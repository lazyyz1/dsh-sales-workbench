/** Read permission-scoped business data for HR conversations. */
import { abnormal, cellsBetween, labels } from './attendance.mjs'
import { readCalendar } from './calendar.mjs'
import { accountView, getAccount, ledger } from './cash.mjs'
import { canReadDocument } from './documents.mjs'
import { dateRange, dateStamp, dayMs, employed, fail, int, offsetDay, ok, onRoll, onRollStatuses, people, today, validDay } from './shared.mjs'

const core = '/?panel=hr-workbench'
const cap = 20
const notAllowed = () => fail(403, '当前人事角色没有查询该数据的权限')
export const redactHrText = value => String(value ?? '').replace(/(?<!\d)(?:\d{15,20}[Xx]?|1[3-9]\d{9})(?!\d)|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '〔已脱敏〕')
const pageOf = (rows, page = 1, size = 25) => ({ total: rows.length, rows: rows.slice((page - 1) * size, page * size),
  page, next_page: page * size < rows.length ? page + 1 : null })
const sourceTime = () => ({ read_at: new Date().toISOString() })
const isContract = category => /合同|协议/.test(category ?? '')

function matchEmployee(db, query, feishu, source, archived = false) {
  const sql = 'SELECT e.id,e.number,e.profile,e.revision,l.synced_at FROM employees e ' +
    'LEFT JOIN roster_links l ON e.id=l.employee_id AND l.source_key IS ? WHERE e.voided_at IS ' + (archived ? 'NOT NULL' : 'NULL')
  if (feishu) return source ? db.prepare(sql + ' AND l.source_user_id=? ORDER BY e.number LIMIT 2').all(source, feishu) : []
  const exact = db.prepare(sql + ' AND e.number=? COLLATE NOCASE').all(source ?? null, query)
  return exact.length ? exact : db.prepare(sql + " AND json_extract(e.profile,'$.name')=? ORDER BY e.number LIMIT 2").all(source ?? null, query)
}

function summary(row, archived = false) {
  const { name, department, job, status, hire_date, last_day, employment_type, work_location, manager } = JSON.parse(row.profile)
  return { number: row.number, name, department, job, status, hire_date, last_day, employment_type, work_location, manager,
    synced_at: row.synced_at, href: archived ? '/hr-archive/api/employees/' + row.id + '/archive-impact' : core + '&employee=' + row.id }
}

async function employeeSearch(db, identity, args, options) {
  const archived = args.kind === 'archived_employee', contracts = args.kind === 'contract'
  if (archived && !identity.actor.review_employee_imports || contracts && !identity.actor.view_sensitive) return notAllowed()
  if (Boolean(args.query) === Boolean(args.feishu_id)) return fail(422, '请输入一个工号、准确姓名或已关联的飞书身份')
  const found = matchEmployee(db, args.query, args.feishu_id, options.source, archived)
  const rows = found.map(row => summary(row, archived))
  const result = { source: '员工档案', ...sourceTime(), total: rows.length, rows }
  if (found.length !== 1) return ok({ ...result, ambiguity: found.length ? '同名，请使用员工工号' : '未找到员工' })
  if (!contracts) return ok(result)
  const [employee] = found
  const facts = JSON.parse(db.prepare('SELECT hr_decrypt(details) AS details FROM employees WHERE id=?').get(employee.id).details)
  rows[0].contract = { company: facts.contract_company ?? null, type: facts.contract_type ?? null, start: facts.contract_start ?? null,
    end: facts.contract_end ?? null, sign_count: facts.contract_sign_count ?? null }
  const originals = () => db.prepare('SELECT id,category,sensitive,saved_at FROM documents WHERE employee_id=? AND voided_at IS NULL ORDER BY saved_at DESC,id')
    .all(employee.id).filter(row => isContract(row.category) && canReadDocument(identity, row.category, row.sensitive))
    .map(row => ({ title: '工作台合同原件', saved_at: row.saved_at, href: '/hr-archive/api/employees/' + employee.id + '/materials/' + row.id + '/file' }))
  const remote = await options.attachments?.(identity, employee.id, null, new URLSearchParams())
  if (!identity.active() || !db.prepare('SELECT 1 FROM employees WHERE id=? AND revision=? AND voided_at IS NULL').get(employee.id, employee.revision)) {
    return fail(409, '登录或员工档案已变化，请重新查询')
  }
  const documents = originals()
  if (remote?.status === 200) documents.push(...remote.body.items.filter(item => isContract(item.category))
    .map(item => ({ title: '飞书人事合同原件', href: '/hr-archive' + item.file_url })))
  const incomplete = remote && (remote.status !== 200 || remote.body.incomplete)
  return ok({ ...result, documents: documents.slice(0, cap), document_total: documents.length,
    complete: documents.length <= cap && !incomplete, ...(incomplete && { warning: '飞书附件读取不完整，本次仅展示已确认原件' }) })
}

function attendance(db, identity, weekdays, args, day) {
  if (!identity.actor.view_attendance) return notAllowed()
  const relative = value => value === 'today' ? day : value === 'yesterday' ? offsetDay(day, -1) : value
  const end = relative(args.end ?? args.start) ?? day
  if (!validDay(end)) return fail(422, '请选择有效截止日')
  const start = relative(args.start) ?? end
  if (!validDay(start) || end > day || start > end || dateStamp(end) - dateStamp(start) >= 31 * dayMs) {
    return fail(422, '请选择有效日期，最多查询连续 31 天')
  }
  const scope = args.status === 'issues' ? 'issues' : args.scope ?? 'all'
  if (!['all', 'abnormal', 'missing', 'issues'].includes(scope)) return fail(422, '请选择考勤明细范围')
  const calendar = readCalendar(db, weekdays), days = dateRange(start, end), cells = cellsBetween(db, start, end)
  const roster = people(db).filter(person => (!args.query || [person.number, person.department, person.name].includes(args.query)) &&
    (!args.employee || person.number?.toLowerCase() === args.employee.toLowerCase() || person.name === args.employee) &&
    (!args.department || person.department === args.department))
  const tally = { registered: 0, abnormal: 0, missing: 0 }, rows = []
  for (const person of roster) for (const date of days) {
    if (!employed(person, date)) continue
    const cell = cells.get(person.id)?.[date]
    const issue = abnormal(cell), missing = !cell?.status && calendar.working(date)
    if (cell?.status) tally.registered++
    if (issue) tally.abnormal++
    if (missing) tally.missing++
    if ((scope === 'all' && (cell?.status || missing)) || (scope === 'abnormal' && issue) ||
        (scope === 'missing' && missing) || (scope === 'issues' && (issue || missing))) rows.push({
      number: person.number, name: person.name, department: person.department, date, status: missing ? '未登记' : labels[cell?.status],
      ...(cell?.late && { late: true }), ...(cell?.early_leave && { early_leave: true }),
    })
  }
  return ok({ source: '人事考勤表', href: core + '&attendance=week', ...sourceTime(), timezone: 'Asia/Singapore',
    start, end, scope, employees: roster.length, counts: tally, ...pageOf(rows, args.page) })
}

function cash(db, identity, args) {
  const candidates = db.prepare('SELECT id,name FROM cash_accounts ORDER BY name,id').all()
    .filter(row => !args.query || row.id === args.query || row.name === args.query)
    .map(row => getAccount(db, row.id, identity)).filter(Boolean)
  const allowed = candidates.map(row => {
    const account = accountView(db, row)
    return { name: row.name, balance_cents: account.balance_cents, pending_cents: account.pending_cents,
      income_cents: account.income_cents, spent_cents: account.spent_cents }
  })
  const source = { source: '备用金台账', href: core + '&cash=1', ...sourceTime() }
  if (args.status !== 'entries') return ok({ ...source, ...pageOf(allowed, args.page) })
  if (candidates.length !== 1) return ok({ ...source, accounts: allowed, ambiguity: '请使用准确的备用金账户名' })
  const day = today()
  const month = args.month === '本月' ? day.slice(0, 7) : args.month === '上月' ?
    offsetDay(day.slice(0, 7) + '-01', -1).slice(0, 7) : args.month
  let end = args.end, start = args.start
  if (month !== undefined) {
    if (!validDay(month + '-01') || start !== undefined || end !== undefined) return fail(422, '请选择一个有效月份或一个日期区间')
    start = month + '-01'
    end = new Date(dateStamp(start))
    end.setUTCMonth(end.getUTCMonth() + 1, 0)
    end = end.toISOString().slice(0, 10)
  }
  const filtered = start !== undefined || end !== undefined
  if (filtered) {
    end ??= day
    if (!validDay(end)) return fail(422, '请选择有效的截止日期')
    start ??= offsetDay(end, -6)
    if (!validDay(start) || !validDay(end) || start > end || dateStamp(end) - dateStamp(start) >= 31 * dayMs) {
      return fail(422, '请选择有效月份或最多 31 天的流水区间')
    }
  }
  const result = ledger(db, candidates[0], new URLSearchParams(month ? { month } : {}), month || !filtered ? undefined : { start, end })
  if (result.status !== 200) return result
  const { items, total, opening_cents, closing_cents, income_cents, spent_cents } = result.body
  const rows = items.toReversed().map(row => ({ occurred_on: row.occurred_on, direction: row.direction, kind: row.kind, cents: row.cents,
    summary: redactHrText(row.summary).slice(0, 100), category: row.category, running_balance_cents: row.running_balance_cents, reimbursement: row.status }))
  return ok({ ...source, account: allowed[0], start, end, month, opening_cents, closing_cents, income_cents, spent_cents,
    ...pageOf(rows, args.page), total, complete: items.length === total })
}

function tasks(db, options, args) {
  const employee = args.employee || args.feishu_id
  if (args.employee && args.feishu_id) return fail(422, '请只提供一个员工标识')
  const matches = employee ? matchEmployee(db, args.employee, args.feishu_id, options.source) : []
  const source = { source: '今日工作待办', href: core + '&tasks=all', ...sourceTime() }
  if (employee && matches.length !== 1) return ok({ ...source, rows: [], total: 0,
    ambiguity: matches.length ? '同名，请使用员工工号' : '未找到员工' })
  const where = ' FROM tasks t WHERE t.deleted_at IS NULL AND t.completed_at IS NULL ' +
    'AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=t.employee_id AND e.voided_at IS NOT NULL) ' +
    'AND instr(t.title,?)>0' + (employee ? ' AND t.employee_id=?' : '')
  const params = employee ? [args.query, matches[0].id] : [args.query]
  const rows = db.prepare('SELECT t.title,t.due_date,t.due_time' + where +
    ' ORDER BY t.due_date,t.due_time,t.id LIMIT ?').all(...params, cap)
  const total = db.prepare('SELECT count(*) AS n' + where).get(...params).n
  return ok({ ...source, rows: rows.map(row => ({ ...row, title: redactHrText(row.title).slice(0, 100) })), total, complete: total <= cap })
}

/** Query a business area using the current session identity. */
export function createHrQuery(db, weekdays, cloud, scopes, options = {}) {
  return async function query(identity, input, signal) {
    const args = { ...input, query: typeof input.query === 'string' ? input.query.trim() : '' }
    signal?.throwIfAborted()
    if (!identity.active()) return fail(401, '请重新登录')
    if (args.query.length > 100 || args.page !== undefined && !int(args.page, 1, 10_000)) return fail(422, '请核对查询条件或页码')
    const day = today()
    switch (args.kind) {
      case 'employee':
      case 'archived_employee':
      case 'contract': return employeeSearch(db, identity, args, options)
      case 'attendance': return attendance(db, identity, weekdays, args, day)
      case 'cash': return cash(db, identity, args)
      case 'tasks': return tasks(db, options, args)
      case 'headcount':
      case 'on_roll_list': {
        const active = people(db).filter(person => onRoll(person, day) && (!args.query || person.department === args.query))
        const source = { source: '当前花名册', href: core, date: day, statuses: [...onRollStatuses], ...sourceTime() }
        if (args.kind === 'headcount') return ok({ ...source, headcount: active.length })
        const ids = new Set(active.map(row => row.id))
        const profiles = db.prepare('SELECT id,number,profile FROM employees WHERE voided_at IS NULL ORDER BY number COLLATE NOCASE').all()
        return ok({ ...source, ...pageOf(profiles.filter(row => ids.has(row.id)).map(row => summary(row)), args.page) })
      }
      case 'current_user': return ok({ name: identity.actor.name, source: '当前飞书登录', ...sourceTime() })
      case 'feishu_count':
      case 'synced_count': return options.rosterCount?.(identity, args.kind === 'feishu_count', signal) ?? fail(503, '飞书人事未配置')
      case 'documents': {
        const rows = db.prepare('SELECT id,label,source_type FROM feishu_document_links WHERE removed=0 ORDER BY label,id').all()
          .filter(row => (identity.actor.view_sensitive || row.source_type === 'bitable') && (!args.query || row.label.includes(args.query)))
          .map(({ id, label, source_type }) => ({ title: label, type: source_type, href: core + '&cloud=' + encodeURIComponent(id) }))
        return ok({ source: '人事工作台已关联文档', ...pageOf(rows, args.page, cap) })
      }
      case 'knowledge': {
        if (options.knowledge) return options.knowledge(identity, args, signal)
        if (!identity.actor.view_sensitive) return notAllowed()
        if (!args.query) return fail(422, '请输入飞书知识库搜索词')
        const grant = await cloud?.delegated(db, identity, scopes)
        if (!grant) return fail(503, '请先在工作台授权当前账号的飞书文档搜索权限')
        const result = await grant.request('POST', '/open-apis/search/v2/doc_wiki/search', { query: args.query, page_size: cap })
        if (!Array.isArray(result.res_units)) return fail(502, '飞书没有返回可核对的搜索结果')
        if (!identity.active()) return fail(401, '请重新登录')
        const rows = result.res_units.flatMap(item => {
          const target = URL.parse(item.result_meta?.url ?? '')
          if (target?.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*feishu\.cn$/i.test(target.host) || target.username || target.password) return []
          return [{ title: String(item.title_highlighted ?? '').replace(/<[^>]+>/g, '').slice(0, 140), href: target.href }]
        })
        return ok({ source: '当前账号可搜索的飞书文档', ...pageOf(rows, 1, cap), has_more: result.has_more === true })
      }
      default: return fail(422, '请选择支持的人事查询类型')
    }
  }
}
