/** Monthly attendance, weekly exceptions, revision-checked writes and spreadsheet export. */
import { calendarRoute, readCalendar } from './calendar.mjs'
import { audit, dateRange, dateStamp, dayMs, employed, fail, identifier, int, jsonObject, offsetDay,
  officeTime, ok, onRollStatuses, people, today, transaction, validDay, weekday } from './shared.mjs'

export const labels = { present: '出勤', personal_leave: '事假', sick_leave: '病假', business_trip: '出差', rest: '休息', absent: '缺勤' }
const symbols = { present: '✓', personal_leave: '事', sick_leave: '病', business_trip: '出', rest: '休', absent: '缺' }
const countKeys = ['registered', 'present', 'leave', 'personal_leave', 'sick_leave', 'trip', 'rest', 'absent', 'late', 'early', 'abnormal', 'missing']
const cellColumns = 'status,late,early_leave,revision,updated_by_name,updated_at'
export const leave = status => status === 'personal_leave' || status === 'sick_leave'
export const abnormal = cell => cell?.status === 'absent' || Boolean(cell?.status === 'present' && (cell.late || cell.early_leave))
const sortPeople = (a, b) => (a.department ?? '').localeCompare(b.department ?? '') || a.number.localeCompare(b.number)

function cellView(row) {
  return row ? { status: row.status, late: Boolean(row.late), early_leave: Boolean(row.early_leave), revision: row.revision,
    updated_by: row.updated_by_name, updated_at: row.updated_at } : null
}

export function cellsBetween(db, start, end) {
  const values = new Map()
  const rows = db.prepare('SELECT employee_id,work_date,' + cellColumns + ' FROM attendance_records WHERE work_date BETWEEN ? AND ?').all(start, end)
  for (const row of rows) {
    if (!values.has(row.employee_id)) values.set(row.employee_id, Object.create(null))
    values.get(row.employee_id)[row.work_date] = cellView(row)
  }
  return values
}

export function stats(person, cells, days, through, working) {
  const total = Object.fromEntries(countKeys.map(key => [key, 0]))
  for (const day of days) {
    const cell = cells[day]
    const status = cell?.status
    if (!status) {
      if (day <= through && working(day) && employed(person, day)) total.missing++
      continue
    }
    total.registered++
    total.present += Number(status === 'present')
    total.leave += Number(leave(status))
    total.personal_leave += Number(status === 'personal_leave')
    total.sick_leave += Number(status === 'sick_leave')
    total.trip += Number(status === 'business_trip')
    total.rest += Number(status === 'rest')
    total.absent += Number(status === 'absent')
    total.late += Number(cell.late)
    total.early += Number(cell.early_leave)
    total.abnormal += Number(abnormal(cell))
  }
  return total
}

function departmentsOf(list) {
  return [...new Set(list.map(person => person.department).filter(Boolean))].sort()
}

function monthData(db, weekdays, current, params) {
  const month = params.get('month')
  const q = (params.get('q') ?? '').trim()
  const department = params.get('department') ?? ''
  const scope = params.get('scope') ?? 'all'
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month ?? '') || month.startsWith('0000') ||
      q.length > 50 || department.length > 50 || !['all', 'abnormal', 'missing'].includes(scope)) return null
  const start = month + '-01'
  const end = month + '-' + new Date(Date.UTC(Number(month.slice(0, 4)) + 400, Number(month.slice(5)), 0)).getUTCDate()
  const days = dateRange(start, end)
  const until = current < end ? current : end
  const calendar = readCalendar(db, weekdays)
  const cells = cellsBetween(db, start, end)
  const staff = people(db)
  const query = q.toLowerCase()
  const items = staff.filter(person => (!department || person.department === department) &&
    (!query || person.name.toLowerCase().includes(query) || person.number.toLowerCase().includes(query)) &&
    (cells.has(person.id) || (!person.hire_date || person.hire_date <= end) && (!person.last_day || person.last_day >= start)))
    .sort(sortPeople).map(person => {
      const own = cells.get(person.id) ?? {}
      const { id, name, number, department, status, hire_date, last_day } = person
      return { id, name, number, department, status, hire_date, last_day,
        dates_missing: !hire_date || Boolean(status && !onRollStatuses.has(status) && !last_day),
        cells: own, stats: stats(person, own, days, until, calendar.working) }
    }).filter(item => scope === 'all' || item.stats[scope])
  return { items, month, start, days, until, work_dates: days.filter(calendar.working), departments: departmentsOf(staff), q, department, scope }
}

export function weekData(db, weekdays, current, params, manager) {
  const monday = offsetDay(current, 1 - weekday(current))
  const requestedStart = params.get('start')
  const start = requestedStart ?? (monday === current ? offsetDay(monday, -7) : monday)
  if (!validDay(start)) return fail(422, '请选择有效日期')
  const last = offsetDay(start, 6)
  const end = params.get('end') ?? (last < current ? last : current)
  const department = params.get('department') ?? ''
  if (!validDay(end) || end > current || start > end || dateStamp(end) - dateStamp(start) >= 14 * dayMs || department.length > 50) {
    return fail(422, '请选择有效的过去日期，每次最多 14 天')
  }
  const calendar = readCalendar(db, weekdays)
  const days = dateRange(start, end)
  const cells = cellsBetween(db, start, end)
  const noted = new Set(db.prepare('SELECT employee_id,work_date FROM attendance_records WHERE work_date BETWEEN ? AND ? AND length(hr_decrypt(note))>0')
    .all(start, end).map(row => row.employee_id + ':' + row.work_date))
  const staff = people(db)
  const missing = [], exceptions = [], covered = new Set()
  for (const person of staff.filter(person => !department || person.department === department).sort(sortPeople)) {
    const base = { employee_id: person.id, name: person.name, number: person.number, department: person.department }
    for (const day of days) {
      const cell = cells.get(person.id)?.[day]
      if (abnormal(cell)) {
        covered.add(person.id)
        exceptions.push({ ...base, date: day, ...cell, has_note: noted.has(person.id + ':' + day) })
      } else if (!cell?.status && employed(person, day) && calendar.working(day)) {
        covered.add(person.id)
        missing.push({ ...base, date: day, revision: cell?.revision ?? 0 })
      }
    }
  }
  const varying = calendar.saved.rules.length || Object.keys(calendar.saved.overrides).length
  return ok({ start, end, today: current, workdays: varying ? [...new Set(days.filter(calendar.working).map(weekday))].sort() : weekdays,
    abnormal: exceptions, missing, departments: departmentsOf(staff), can_manage: manager,
    counts: { employees: covered.size, abnormal: exceptions.length, missing: missing.length } })
}

function currentCell(db, id, day, notes = false) {
  return db.prepare('SELECT ' + cellColumns + (notes ? ',hr_decrypt(note) AS note' : '') +
    ' FROM attendance_records WHERE employee_id=? AND work_date=?').get(id, day)
}

function normalizedCell(form, weekly = false) {
  if (!jsonObject(form)) return null
  const { employee_id, work_date, status, expected_revision, late = false, early_leave = false, note = weekly ? null : '' } = form
  if (!identifier(employee_id) || employee_id.length > 64 || !validDay(work_date) ||
      !(status === null || Object.hasOwn(labels, status)) || !int(expected_revision, 0) ||
      typeof late !== 'boolean' || typeof early_leave !== 'boolean' ||
      !(weekly && note === null || typeof note === 'string' && [...note.trim()].length <= 240) ||
      weekly && status !== 'present' && (late || early_leave)) return null
  return { employee_id, work_date, status, expected_revision, late: status === 'present' && late,
    early_leave: status === 'present' && early_leave, note: note?.trim() ?? null }
}

function checkCell(person, change, current) {
  if (!person) return fail(404, '未找到对应员工档案')
  if (change.work_date > current) return fail(422, '未来日期不能登记考勤')
  if (!employed(person, change.work_date)) return fail(422, '这一天不在员工在职期间')
  return null
}

function writeCell(db, identity, data, row) {
  const { employee_id, work_date, status, late, early_leave } = data
  const note = status === null ? '' : data.note
  const who = [identity.identityId, identity.actor.name, new Date().toISOString()]
  if (!row) {
    db.prepare('INSERT INTO attendance_records(employee_id,work_date,status,late,early_leave,note,updated_by,updated_by_name,updated_at,revision) ' +
      'VALUES (?,?,?,?,?,hr_encrypt(?),?,?,?,1)').run(employee_id, work_date, status, Number(late), Number(early_leave), note ?? '', ...who)
  } else {
    db.prepare('UPDATE attendance_records SET status=?,late=?,early_leave=?,updated_by=?,updated_by_name=?,updated_at=?,revision=revision+1, ' +
      'note=CASE WHEN ? IS NULL THEN note ELSE hr_encrypt(?) END WHERE employee_id=? AND work_date=?')
      .run(status, Number(late), Number(early_leave), ...who, note, note, employee_id, work_date)
  }
}

const label = cell => (labels[cell?.status] ?? '未登记') + (cell?.status === 'present' && (cell.late || cell.early_leave)
  ? '（' + [cell.late && '迟到', cell.early_leave && '早退'].filter(Boolean).join('、') + '）' : '')

function writeReviewed(db, identity, item, row, person) {
  writeCell(db, identity, item, row)
  audit(db, identity, item.status === null ? 'attendance.clear' : 'attendance.save', person.id, person.name + ' ' + item.work_date + ' 考勤',
    { employee_id: person.id, number: person.number, date: item.work_date,
      status: { before: labels[row?.status] ?? '未登记', after: labels[item.status] ?? '未登记' },
      ...(item.late && { late: true }), ...(item.early_leave && { early_leave: true }) })
}

export function reviewedWrites(db, current, identity, form, weekly) {
  const inputs = weekly ? form.rows : [form]
  const source = form.source ?? 'week'
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 300 || weekly && !['week', 'review'].includes(source)) {
    return fail(422, '请核对提交的考勤记录')
  }
  const changes = inputs.map(input => normalizedCell(input, weekly))
  if (changes.some(change => !change) ||
      new Set(changes.map(change => change.employee_id + ':' + change.work_date)).size !== changes.length) return fail(422, '请核对提交的考勤记录')
  const staff = new Map(people(db).map(person => [person.id, person]))
  const checked = [], conflicts = []
  for (const change of changes) {
    const person = staff.get(change.employee_id)
    const invalid = checkCell(person, change, current)
    if (invalid) return invalid
    const row = currentCell(db, change.employee_id, change.work_date)
    if ((row?.revision ?? 0) !== change.expected_revision) {
      conflicts.push({ employee_id: change.employee_id, work_date: change.work_date, current: cellView(row) })
      continue
    }
    const unchanged = (row?.status ?? null) === change.status &&
      Boolean(row?.late) === change.late && Boolean(row?.early_leave) === change.early_leave
    if (change.status === null && !row?.status || weekly && unchanged && change.note === null) return fail(422, '考勤没有变化')
    checked.push({ change, row, person })
  }
  if (conflicts.length) return fail(409, '考勤记录已被修改，本次未保存', weekly ? { conflicts } : undefined)
  const transitions = {}
  for (const { change, row, person } of checked) {
    writeReviewed(db, identity, change, row, person)
    const transition = label(row) + '→' + label(change)
    transitions[transition] = (transitions[transition] ?? 0) + 1
  }
  if (!weekly) {
    const { employee_id, work_date } = changes[0]
    return ok({ record: cellView(currentCell(db, employee_id, work_date)) })
  }
  const dates = changes.map(row => row.work_date).sort()
  audit(db, identity, 'attendance.rows', 'attendance', dates[0] + '–' + dates.at(-1) + ' 考勤核对 ' + changes.length + ' 条',
    { source, saved: changes.length, changes: transitions })
  return ok({ saved: changes.length, changes: transitions })
}

function batch(db, current, identity, form) {
  const { work_date, status, overwrite = false, targets } = form
  if (!validDay(work_date) || work_date > current || !Object.hasOwn(labels, status) || typeof overwrite !== 'boolean' ||
      !Array.isArray(targets) || !targets.length || targets.length > 50 || targets.some(target => !jsonObject(target) ||
        !identifier(target.employee_id) || !int(target.expected_revision, 0))) return fail(422, '请核对批量登记考勤')
  const staff = new Map(people(db).map(person => [person.id, person]))
  const rows = []
  const result = { saved: 0, skipped: 0, invalid: 0, overwritten: 0 }
  for (const [id, target] of new Map(targets.map(target => [target.employee_id, target]))) {
    const person = staff.get(id)
    if (!person) return fail(404, '未找到对应员工档案')
    if (!employed(person, work_date)) { result.invalid++; continue }
    const row = currentCell(db, id, work_date)
    if ((row?.revision ?? 0) !== target.expected_revision) return fail(409, '考勤记录已被修改，本次未保存')
    if (!overwrite && row?.status) { result.skipped++; continue }
    rows.push([id, row])
  }
  for (const [employee_id, row] of rows) {
    writeCell(db, identity, { employee_id, work_date, status, late: false, early_leave: false, note: null }, row)
    result.saved++
    result.overwritten += Number(Boolean(row?.status))
  }
  audit(db, identity, 'attendance.batch', 'attendance', work_date + ' 批量登记考勤',
    { date: work_date, status: labels[status], ...result })
  return ok(result)
}

async function exportMonth(db, data, identity, current) {
  const { utils, write } = await import('./vendor/xlsx.mjs')
  const headers = ['姓名', '工号', '部门']
  const totals = ['present', 'personal_leave', 'sick_leave', 'trip', 'rest', 'absent', 'late', 'early', 'abnormal', 'missing']
  const month = [headers.concat(data.days.map(day => Number(day.slice(-2)) + '日 周' + '一二三四五六日'[weekday(day) - 1] +
    (data.work_dates.includes(day) ? '' : '（休息日）')))]
  const summary = [headers.concat(['出勤', '事假', '病假', '出差', '休息', '缺勤', '迟到', '早退', '异常', '未登记'])]
  for (const item of data.items) {
    const identityColumns = [item.name, item.number, item.department]
    month.push(identityColumns.concat(data.days.map(day => {
      const cell = item.cells[day]
      return cell?.status === 'present' && (cell.late || cell.early_leave)
        ? (cell.late ? '迟' : '') + (cell.early_leave ? '早' : '') : symbols[cell?.status] ?? ''
    })))
    summary.push(identityColumns.concat(totals.map(key => item.stats[key])))
  }
  summary.push([], ['未登记只计 ' + data.until + ' 及以前在职期间内的空白工作日；备注不导出。'],
    ['导出时间：' + current + ' ' + officeTime() + '（UTC+8）；导出人：' + identity.actor.name])
  const book = utils.book_new()
  for (const [name, rows] of [['月度考勤', month], ['汇总', summary]]) utils.book_append_sheet(book, utils.aoa_to_sheet(rows), name)
  const file = write(book, { type: 'buffer', bookType: 'xlsx', compression: true })
  transaction(db, () => audit(db, identity, 'attendance.export', 'attendance', '导出 ' + data.month + ' 考勤',
    { month: data.month, rows: data.items.length, department: data.department, scope: data.scope, ...(data.q && { q: data.q }) }), true)
  return { status: 200, file, headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(data.month + ' 考勤.xlsx') } }
}

export function attendanceRoute(db, weekdays, identity, method, suffix, params, form) {
  const manager = identity.actor.manage_attendance
  if (!identity.actor.view_attendance || (method === 'POST' || ['/export', '/calendar'].includes(suffix)) && !manager) {
    return fail(403, '当前账号没有相应的考勤权限')
  }
  const current = today()
  if (suffix.startsWith('/calendar')) return transaction(db, () => calendarRoute(db, weekdays, current, identity, method, suffix, form), method === 'POST')
  if (method === 'GET') {
    if (suffix === '/week') return transaction(db, () => weekData(db, weekdays, current, params, manager))
    if (suffix === '/record') {
      const id = params.get('employee_id'), day = params.get('work_date')
      if (!identifier(id) || !validDay(day)) return fail(422, '请核对员工和日期')
      if (!db.prepare('SELECT 1 FROM employees WHERE id=? AND voided_at IS NULL').get(id)) return fail(404, '未找到对应员工档案')
      const row = currentCell(db, id, day, true)
      return ok({ record: row ? { ...cellView(row), note: row.note } : null })
    }
    if (!['', '/export'].includes(suffix)) return fail(404, '找不到此操作')
    const data = transaction(db, () => monthData(db, weekdays, current, params))
    if (!data) return fail(422, '请核对考勤月份或筛选条件')
    if (suffix === '/export') return exportMonth(db, data, identity, current)
    const size = Number(params.get('page_size') ?? '20')
    const requested = Number(params.get('page') ?? '1')
    if (!int(size, 1, 50) || !int(requested, 1)) return fail(422, '请核对分页')
    const page_count = Math.max(1, Math.ceil(data.items.length / size))
    const page = Math.min(requested, page_count)
    const summary = { employees: data.items.length }
    for (const key of ['registered', 'leave', 'abnormal', 'missing']) summary[key] = data.items.reduce((sum, item) => sum + item.stats[key], 0)
    return ok({ month: data.month, today: current, days: data.days.length, start: data.start, departments: data.departments,
      work_dates: data.work_dates, summary, total: data.items.length, page, page_size: size, page_count, can_manage: manager,
      items: data.items.slice((page - 1) * size, page * size) })
  }
  if (method !== 'POST') return fail(404, '找不到此操作')
  if (suffix === '/batch') return transaction(db, () => batch(db, current, identity, form), true)
  if (suffix === '/save' || suffix === '/rows') return transaction(db, () => reviewedWrites(db, current, identity, form, suffix === '/rows'), true)
  return fail(404, '找不到此操作')
}
