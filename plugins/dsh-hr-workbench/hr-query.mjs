/** Read scoped workbench data for explicitly authorized HR conversations. */
import { abnormal, cellsBetween, labels } from './attendance.mjs'
import { readCalendar } from './calendar.mjs'
import { accountView, getAccount } from './cash.mjs'
import { dateRange, dateStamp, dayMs, employed, fail, offsetDay, ok, onRoll, people, today, transaction, validDay } from './shared.mjs'

const core = '/?panel=hr-workbench'
const cap = 20
const attendanceLink = core + '&attendance=week'
const notAllowed = () => fail(403, '当前人事角色没有查询该数据的权限')
const bounded = rows => ({ total: rows.length, rows: rows.slice(0, cap) })

function employeeSearch(db, args, contracts) {
  if (!args.query) return fail(422, '请输入工号或准确姓名')
  const roster = db.prepare("SELECT id,number,json_extract(profile,'$.name') AS name,json_extract(profile,'$.department') AS department," +
    "json_extract(profile,'$.job') AS job,json_extract(profile,'$.status') AS status FROM employees WHERE voided_at IS NULL " +
    "AND (number=? COLLATE NOCASE OR json_extract(profile,'$.name')=?) ORDER BY number COLLATE NOCASE")
    .all(args.query, args.query)
  const exact = roster.filter(row => row.number.toLowerCase() === args.query.toLowerCase())
  const found = exact.length ? exact : roster
  if (contracts && found.length !== 1) return ok({ source: '员工档案', ...bounded(found.map(({ id, ...row }) => ({ ...row, href: core + '&employee=' + id }))),
    ambiguity: found.length > 1 ? '同名，请使用员工工号' : '未找到员工' })
  const rows = found.map(({ id, ...row }) => {
    const href = core + '&employee=' + id
    if (!contracts) return { ...row, href }
    const facts = JSON.parse(db.prepare('SELECT hr_decrypt(details) AS details FROM employees WHERE id=?').get(id).details)
    return { ...row, href, contract: {
      company: facts.contract_company ?? null, type: facts.contract_type ?? null, start: facts.contract_start ?? null,
      end: facts.contract_end ?? null, sign_count: facts.contract_sign_count ?? null,
    } }
  })
  return ok({ source: '员工档案', ...bounded(rows) })
}

function attendance(db, identity, weekdays, args, day) {
  if (!identity.actor.view_attendance) return notAllowed()
  const end = args.end ?? day
  if (!validDay(end)) return fail(422, '请选择有效截止日')
  const start = args.start ?? offsetDay(end, -6)
  if (!validDay(start) || !validDay(end) || end > day || start > end || dateStamp(end) - dateStamp(start) >= 31 * dayMs) {
    return fail(422, '请选择有效日期，最多查询最近区间内连续 31 天')
  }
  if (args.status && args.status !== 'issues') return fail(422, 'status 仅支持 issues')
  const calendar = readCalendar(db, weekdays), days = dateRange(start, end), cells = cellsBetween(db, start, end)
  const roster = people(db).filter(person => !args.query || [person.number, person.department, person.name].includes(args.query))
  const tally = { registered: 0, abnormal: 0, missing: 0 }, rows = []
  for (const person of roster) for (const date of days) {
    if (!employed(person, date)) continue
    const cell = cells.get(person.id)?.[date]
    const issue = abnormal(cell), missing = !cell?.status && calendar.working(date)
    if (cell?.status) tally.registered++
    if (issue) tally.abnormal++
    if (missing) tally.missing++
    if (args.status === 'issues' && (issue || missing)) rows.push({
      number: person.number, name: person.name, date, status: missing ? '未登记' : labels[cell.status],
      ...(cell?.late && { late: true }), ...(cell?.early_leave && { early_leave: true }),
    })
  }
  return ok({ source: '人事考勤表', href: attendanceLink, start, end, employees: roster.length, counts: tally,
    ...(args.status === 'issues' && { ...bounded(rows) }) })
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
  if (args.status === 'entries') {
    if (candidates.length !== 1) return fail(422, '请使用准确的备用金账户名')
    const end = args.end ?? today(), start = args.start ?? offsetDay(today(), -6)
    if (!validDay(start) || !validDay(end) || start > end || end > today() || dateStamp(end) - dateStamp(start) >= 31 * dayMs) {
      return fail(422, '请指定截至今天、最多 31 天的流水区间')
    }
    const id = candidates[0].id
    const where = ' FROM cash_entries WHERE account_id=? AND voided_at IS NULL AND occurred_on BETWEEN ? AND ?'
    const total = db.prepare('SELECT count(*) AS n' + where).get(id, start, end).n
    const rows = db.prepare('SELECT occurred_on,direction,kind,cents' + where +
      ' ORDER BY occurred_on DESC,recorded_at DESC,id DESC LIMIT ?').all(id, start, end, cap)
    return ok({ source: '备用金台账', href: core + '&cash=1', account: allowed[0], start, end, rows, total })
  }
  return ok({ source: '备用金台账', href: core + '&cash=1', ...bounded(allowed) })
}

async function documents(db, cloud, scopes, identity, args, signal) {
  if (args.kind === 'knowledge') {
    if (!identity.actor.view_sensitive) return notAllowed()
    if (!args.query) return fail(422, '请输入飞书知识库搜索词')
    const grant = await cloud?.delegated(db, identity, scopes)
    if (!grant) return fail(503, '请先在工作台授权当前账号的飞书文档搜索权限')
    signal?.throwIfAborted()
    const result = await grant.request('POST', '/open-apis/search/v2/doc_wiki/search', { query: args.query, page_size: cap })
    if (!Array.isArray(result.res_units)) return fail(502, '飞书没有返回可核对的搜索结果')
    if (!identity.active()) return fail(401, '请重新登录')
    const rows = result.res_units.flatMap(item => {
      const target = URL.parse(item.result_meta?.url ?? '')
      if (target?.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*feishu\.cn$/i.test(target.host) || target.username || target.password) return []
      return [{ title: String(item.title_highlighted ?? '').replace(/<[^>]+>/g, '').slice(0, 140), href: target.href }]
    })
    return ok({ source: '当前账号可搜索的飞书文档', ...bounded(rows), has_more: result.has_more === true })
  }
  return transaction(db, () => {
    const rows = db.prepare('SELECT id,label,source_type FROM feishu_document_links WHERE removed=0 ORDER BY label,id').all()
      .filter(row => (identity.actor.view_sensitive || row.source_type === 'bitable') &&
        (!args.query || row.label.includes(args.query))).map(({ id, label, source_type }) => ({
        title: label, type: source_type, href: core + '&cloud=' + encodeURIComponent(id),
      }))
    return ok({ source: '人事工作台已关联文档', ...bounded(rows) })
  })
}

/** Query one business area with the same active identity and data limits as the workbench. */
export function createHrQuery(db, weekdays, cloud, scopes) {
  return async function query(identity, input, signal) {
    const args = { ...input, query: typeof input.query === 'string' ? input.query.trim() : '' }
    if (!identity.active()) return fail(401, '请重新登录')
    if (args.query.length > 100) return fail(422, '查询条件过长')
    if (args.kind === 'knowledge' || args.kind === 'documents') return documents(db, cloud, scopes, identity, args, signal)
    const day = today()
    return transaction(db, () => {
      switch (args.kind) {
        case 'headcount': {
          const active = people(db).filter(person => onRoll(person, day) && (!args.query || person.department === args.query))
          return ok({ source: '当前花名册', href: core, date: day, headcount: active.length })
        }
        case 'employee': return employeeSearch(db, args, false)
        case 'contract': return identity.actor.view_sensitive ? employeeSearch(db, args, true) : notAllowed()
        case 'attendance': return attendance(db, identity, weekdays, args, day)
        case 'cash': return cash(db, identity, args)
        case 'tasks': {
          const where = " FROM tasks t WHERE t.deleted_at IS NULL AND t.completed_at IS NULL " +
            "AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=t.employee_id AND e.voided_at IS NOT NULL) " +
            "AND instr(t.title,?)>0"
          const rows = db.prepare('SELECT t.title,t.due_date,t.due_time' + where + ' ORDER BY t.due_date,t.due_time,t.id LIMIT ?').all(args.query, cap)
          return ok({ source: '今日工作待办', href: core + '&tasks=all', rows,
            total: db.prepare('SELECT count(*) AS n' + where).get(args.query).n })
        }
        default: return fail(422, '请选择支持的人事查询类型')
      }
    })
  }
}
