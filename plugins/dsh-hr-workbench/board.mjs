/** Produce the Boss Board v1.1 HR department snapshot directly from local SQLite. */
import { cellsBetween, leave, stats } from './attendance.mjs'
import { readCalendar } from './calendar.mjs'
import { syncProblems } from './morning.mjs'
import { dateRange, dateStamp, dayMs, offsetDay, onRoll, people, today, transaction, validDay } from './shared.mjs'

const handleKey = Symbol.for('dsh.boss-board.plugin')
const mappedStatus = { present: 'present', business_trip: 'present', personal_leave: 'leave', sick_leave: 'leave', rest: 'off-duty', absent: 'absent' }
const departmentOf = person => person.department?.trim() || '未分部门'
const reminderKinds = new Set(['contract', 'probation'])
const dayKeys = ['present', 'late', 'trip', 'leave', 'absent', 'offDuty', 'unregistered']
const totals = keys => Object.fromEntries(keys.map(key => [key, 0]))
const metric = (metricId, value, label, unit, definition, sampleSize, tone = 'neutral') => ({ metricId, value, label, unit, definition, sampleSize, tone })
const rateTone = value => value === null ? 'neutral' : value < 90 ? 'warning' : 'good'
const alertTone = value => value ? 'warning' : 'neutral'
const dangerTone = value => value ? 'danger' : 'neutral'

function banksRound(value) {
  const whole = Math.floor(value)
  return value - whole === 0.5 && whole % 2 === 0 ? whole : Math.round(value)
}

function daily(staff, cells, day, working) {
  const counts = totals(dayKeys)
  for (const person of staff) {
    if (!onRoll(person, day)) continue
    const cell = cells.get(person.id)?.[day]
    const status = cell?.status
    if (status === 'present') counts[cell.late ? 'late' : 'present']++
    else if (status === 'business_trip') counts.trip++
    else if (leave(status)) counts.leave++
    else if (status === 'absent') counts.absent++
    else if (status === 'rest' || !working(day)) counts.offDuty++
    else counts.unregistered++
  }
  return counts
}

function goodExpected(row) {
  const good = row.present + row.late + row.trip
  return [good, good + row.absent + row.unregistered]
}

function attendanceState(person, cell, day, working) {
  if (!person) return 'unknown'
  if (!onRoll(person, day)) return 'off-duty'
  if (cell?.status === 'present' && cell.late) return 'late'
  return cell?.status ? mappedStatus[cell.status] : working(day) ? 'unknown' : 'off-duty'
}

function departments(staff, cells, day, current, working) {
  const groups = new Map()
  for (const person of staff) {
    if (!onRoll(person, day)) continue
    const department = departmentOf(person)
    if (!groups.has(department)) groups.set(department, { department, ...totals(['headcount', 'present', 'late', 'leave', 'absent', 'unregistered']) })
    const row = groups.get(department)
    const cell = cells.get(person.id)?.[day]
    row.headcount++
    row.present += Number(['present', 'business_trip'].includes(cell?.status))
    row.late += Number(Boolean(cell?.late))
    row.leave += Number(leave(cell?.status))
    row.absent += Number(cell?.status === 'absent')
    row.unregistered += Number(!cell?.status && current >= day && working(day))
  }
  return [...groups.values()].sort((a, b) => b.headcount - a.headcount || a.department.localeCompare(b.department)).slice(0, 200)
}

function moments(staff, tasks, byId, end, horizon) {
  const out = []
  const add = (person, date, kind, page) => {
    if (date && end <= date && date <= horizon) out.push({ kind, name: person.name, department: departmentOf(person), date, page })
  }
  for (const person of staff) {
    add(person, person.hire_date, 'hire', 'roster')
    add(person, person.last_day, 'departure', 'roster')
  }
  for (const task of tasks) {
    const person = byId.get(task.employee_id)
    if (person && reminderKinds.has(task.reminder_kind)) add(person, task.due_date, task.reminder_kind, 'tasks')
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)).slice(0, 50)
}

function makeAlerts(staff, cells, tasks, byId, linked, query, working, current, horizon, sync) {
  const { from, to, range, personIds } = query
  const alerts = [], missing = []
  const labelFor = person => person.name + ' · ' + departmentOf(person)
  const add = (person, alert) => {
    const personId = linked.get(person.id)
    alerts.push({ ...alert, label: [...alert.label].slice(0, 160).join(''), ...(personId && { personId }) })
  }
  for (const person of staff) {
    const own = cells.get(person.id) ?? {}
    const cell = own[to]
    if (to <= current && onRoll(person, to)) {
      if (cell?.status === 'absent') add(person, { id: 'absent:' + person.id + ':' + to, category: 'attendance', code: 'attendance.absent',
        severity: 'danger', at: to, label: labelFor(person) + ' · ' + to + ' 缺勤', drilldown: { target: 'hr.attendance', ref: to } })
      if (!cell?.status && working(to)) missing.push(person)
    }
    if (range !== 'today') {
      const count = Object.values(own).filter(row => row.late).length
      if (count >= 3) add(person, { id: 'late:' + person.id + ':' + from, category: 'attendance', code: 'attendance.late_repeat',
        severity: 'warning', count, label: labelFor(person) + ' · 本期迟到 ' + count + ' 次', drilldown: { target: 'hr.attendance' } })
    }
  }
  if (missing.length) alerts.push({ id: 'unregistered:' + to, category: 'attendance', code: 'attendance.unregistered', severity: 'warning',
    count: missing.length, at: to, label: (to + ' 有 ' + missing.length + ' 人未登记考勤（' + missing.slice(0, 3).map(row => row.name).join('、') +
      (missing.length > 3 ? '等' : '') + '）').slice(0, 160), drilldown: { target: 'hr.attendance', ref: to } })
  let overdue = 0
  for (const task of tasks) {
    const person = byId.get(task.employee_id), kind = task.reminder_kind
    if (!reminderKinds.has(kind)) { overdue += Number(task.due_date < to); continue }
    if (!person || !validDay(task.due_date) || task.due_date > horizon) continue
    const gap = Math.round((dateStamp(task.due_date) - dateStamp(to)) / dayMs)
    const text = gap < 0 ? '已逾期 ' + -gap + ' 天' : gap === 0 ? '今天到期' : gap + ' 天后'
    add(person, { id: kind + ':' + person.id + ':' + task.due_date, category: kind, code: 'tasks.' + kind, at: task.due_date,
      severity: kind === 'contract' && gap <= 7 ? 'danger' : 'warning', label: labelFor(person) + ' · ' +
        (kind === 'contract' ? '劳动合同 ' : '试用期 ') + task.due_date + ' 到期（' + text + '）' })
  }
  if (overdue) alerts.push({ id: 'tasks-overdue:' + to, category: 'tasks', code: 'tasks.overdue', severity: 'warning',
    count: overdue, label: '有 ' + overdue + ' 项人事待办已逾期' })
  for (const item of sync) alerts.push({ id: 'sync:' + item.key, category: 'sync', code: 'sync.' + item.key, severity: 'warning',
    count: item.count, label: item.label + (item.count > 1 ? ' ' + item.count + ' 项' : '') })
  if (personIds.length && 100 * linked.size < 80 * personIds.length) alerts.push({
    id: 'mapping:coverage', category: 'mapping', code: 'mapping.coverage', severity: 'info', count: personIds.length - linked.size,
    label: '人员映射覆盖 ' + linked.size + '/' + personIds.length + '，未关联人员的考勤显示未知',
  })
  const order = { danger: 0, warning: 1, info: 2 }
  return alerts.sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 200)
}

function snapshot(db, weekdays, query) {
  const { from, to, asOf, range, personIds, tenantId } = query
  const current = today(new Date(asOf))
  const until = current < to ? current : to
  const working = readCalendar(db, weekdays).working
  const staff = people(db), byId = new Map(staff.map(person => [person.id, person]))
  const cells = cellsBetween(db, from, to)
  const links = new Map(db.prepare('SELECT employee_id,person_id FROM boss_board_person_links WHERE tenant_id=?')
    .all(tenantId).map(row => [row.person_id, row.employee_id]))
  const linked = new Map(personIds.filter(person => byId.has(links.get(person))).map(person => [links.get(person), person]))
  const members = personIds.map(personId => {
    const person = byId.get(links.get(personId))
    return { personId, attendance: to <= current ? attendanceState(person, cells.get(person?.id)?.[to], to, working) : 'unknown',
      ...(person && { attributes: { department: departmentOf(person) } }) }
  })
  const days = dateRange(from, to)
  const elapsed = days.filter(day => day <= until)
  const dailyRows = elapsed.map(date => ({ date, ...daily(staff, cells, date, working) }))
  const last = daily(staff, cells, to, working)
  const totalsRange = totals(['leave', 'late', 'absent', 'missing'])
  const counted = staff.filter(person => days.some(day => onRoll(person, day)))
  for (const person of counted) {
    const count = stats(person, cells.get(person.id) ?? {}, days, until, working)
    for (const key of Object.keys(totalsRange)) totalsRange[key] += count[key]
  }
  const size = staff.filter(person => onRoll(person, to)).length
  const early = staff.filter(person => onRoll(person, to) && cells.get(person.id)?.[to]?.early_leave).length
  const [dayGood, dayExpected] = goodExpected(last)
  let rangeGood = 0, rangeExpected = 0
  for (const row of dailyRows) if (working(row.date)) {
    const [good, expected] = goodExpected(row)
    rangeGood += good
    rangeExpected += expected
  }
  const dayRate = dayExpected && to <= current && working(to) ? banksRound(100 * dayGood / dayExpected) : null
  const rangeRate = rangeExpected ? banksRound(100 * rangeGood / rangeExpected) : null
  const dayUnregistered = to <= current ? last.unregistered : 0
  const tasks = db.prepare('SELECT employee_id,due_date,reminder_kind FROM tasks WHERE deleted_at IS NULL AND completed_at IS NULL ' +
    'AND NOT EXISTS (SELECT 1 FROM employees WHERE id=tasks.employee_id AND voided_at IS NOT NULL) ORDER BY due_date,id').all()
  const due = tasks.filter(row => row.due_date <= to).length, overdue = tasks.filter(row => row.due_date < to).length
  const horizon = offsetDay(to, 30)
  const hires = staff.filter(person => person.hire_date && from <= person.hire_date && person.hire_date <= to).length
  const departures = staff.filter(person => person.last_day && from <= person.last_day && person.last_day <= to).length
  const contracts = tasks.filter(row => row.reminder_kind === 'contract' && row.due_date <= horizon).length
  const probations = tasks.filter(row => row.reminder_kind === 'probation' && row.due_date <= horizon).length
  const period = { today: '当天', week: '本周', month: '本月' }[range]
  const metrics = [
    metric('hr.headcount', size, '在职人数', '人', to + ' 在册且在任职期内的员工', size),
    metric('hr.day.attendance_rate', dayRate, '今日出勤率', '%', '出勤加出差除以应出勤人数，未登记按未到计', size, rateTone(dayRate)),
    metric('hr.range.attendance_rate', rangeRate, period + '平均出勤率', '%', '已过工作日的出勤人天除以应出勤人天', size, rateTone(rangeRate)),
    metric('hr.day.absent', last.absent, '缺勤', '人', to + ' 登记缺勤的人数', size, dangerTone(last.absent)),
    { ...metric('hr.tasks.open_due', due, '人事待办', '项', to + ' 及之前到期的未完成事项', tasks.length, alertTone(overdue)),
      note: '逾期 ' + overdue + ' · 今日到期 ' + (due - overdue) },
    metric('hr.day.present', dayGood, '已出勤', '人', '登记为出勤或出差的人数', size, 'good'),
    metric('hr.day.late', last.late, '迟到', '人', '出勤且标记迟到的人数', size, alertTone(last.late)),
    metric('hr.day.early_leave', early, '早退', '人', '出勤且标记早退的人数', size, alertTone(early)),
    metric('hr.day.leave', last.leave, '请假', '人', '登记事假或病假的人数', size),
    metric('hr.day.business_trip', last.trip, '出差', '人', '登记出差的人数', size),
    metric('hr.day.unregistered', dayUnregistered, '未登记', '人', '工作日尚未登记考勤的人数', size, alertTone(dayUnregistered)),
    metric('hr.range.leave_days', totalsRange.leave, period + '请假', '人次', '事假与病假登记数', counted.length),
    metric('hr.range.late', totalsRange.late, period + '迟到', '人次', '迟到登记数', counted.length, alertTone(totalsRange.late)),
    metric('hr.range.absent_days', totalsRange.absent, period + '缺勤', '人次', '缺勤登记数', counted.length, dangerTone(totalsRange.absent)),
    metric('hr.range.unregistered', totalsRange.missing, period + '待补登记', '人次', '已过工作日中尚未登记的人天', counted.length, alertTone(totalsRange.missing)),
    metric('hr.range.hires', hires, period + '入职', '人', '入职日期在统计期间的人数', staff.length),
    metric('hr.range.departures', departures, period + '离职', '人', '最后工作日落在统计期间的人数', staff.length, alertTone(departures && departures >= hires)),
    metric('hr.upcoming.contract_expiring', contracts, '30 天内合同到期', '人', '未处理且在 ' + horizon + ' 前到期的合同提醒', tasks.length, alertTone(contracts)),
    metric('hr.upcoming.probation_due', probations, '30 天内转正', '人', '未处理且在 ' + horizon + ' 前到期的转正提醒', tasks.length),
  ]
  if (personIds.length) {
    const coverage = banksRound(100 * linked.size / personIds.length)
    metrics.push(metric('hr.mapping.coverage', coverage, '人员映射覆盖', '%', '请求的销售人员中已对应到人事员工的比例', personIds.length, alertTone(coverage < 80)))
  }
  const kpi = ['hr.headcount', range === 'today' ? 'hr.day.attendance_rate' : 'hr.range.attendance_rate', 'hr.day.absent', 'hr.tasks.open_due']
  const ordered = [...kpi.map(id => metrics.find(row => row.metricId === id)), ...metrics.filter(row => !kpi.includes(row.metricId))]
  const reference = elapsed.findLast(working) ?? to
  const sections = [
    { sectionId: 'hr.kpi', type: 'metricGroup', title: '人事核心指标', metricIds: kpi },
    { sectionId: 'hr.attendance.daily', type: 'distribution', title: '出勤分布', subtitle: '按登记状态，每天一行',
      rowType: 'hr.attendance-day.v1', rows: dailyRows },
    { sectionId: 'hr.departments', type: 'records', title: '部门出勤明细', subtitle: reference + ' 按部门汇总' + (reference !== to ? '（最近一个工作日）' : ''),
      rowType: 'hr.department.v1', rows: departments(staff, cells, reference, current, working) },
    { sectionId: 'hr.milestones', type: 'records', title: '人员节点 · 未来 30 天', rowType: 'hr.milestone.v1', rows: moments(staff, tasks, byId, to, horizon) },
  ]
  const latest = db.prepare('SELECT max(julianday(updated_at)) AS latest FROM attendance_records WHERE work_date BETWEEN ? AND ?').get(from, to).latest
  const watermark = latest === null ? null : new Date(Math.min(Date.parse(asOf), Math.round((latest - 2440587.5) * dayMs))).toISOString()
  return { schemaVersion: 1, schemaRevision: '1.1', department: 'hr', label: '人事', status: 'ok', watermark,
    coverage: { sampleSize: size, linkedPeople: linked.size }, metrics: ordered, members, sections,
    alerts: makeAlerts(staff, cells, tasks, byId, linked, query, working, current, horizon, syncProblems(db, current)) }
}

/** A company-scoped provider for the Sales Boss Board registry. */
export function createBoardProvider(db, weekdays, company) {
  return { id: 'hr', name: '人事', order: 20, permission: 'hr:board:read', transport: 'bridge', revision: '1.1',
    read(query, signal) {
      if (signal?.aborted) return { status: 'delayed' }
      if (query.tenantId !== company || query.scope !== 'ALL') return { status: 'forbidden' }
      if (!validDay(query.from) || !validDay(query.to) || query.from > query.to ||
          dateStamp(query.to) - dateStamp(query.from) >= 31 * dayMs || !Number.isFinite(Date.parse(query.asOf)) ||
          !['Asia/Shanghai', 'Asia/Singapore'].includes(query.timezone) || !['today', 'week', 'month'].includes(query.range) ||
          !Array.isArray(query.personIds)) return { status: 'unconfigured' }
      return transaction(db, () => snapshot(db, weekdays, query))
    } }
}

/** Follow Boss Board plugin replacement and remove this registration on shutdown. */
export function mountBoard(provider) {
  let current, dispose
  const refresh = () => {
    const next = globalThis[handleKey]?.registry
    if (next === current) return
    dispose?.()
    dispose = undefined
    current = next
    if (!current) return
    if (current.departmentMeta('hr').configured) {
      console.error('[hr-workbench-native] 人事看板已有数据提供方，请移除旧的 HR HTTP 快照配置后重新启动')
      return
    }
    dispose = current.register(provider)
  }
  refresh()
  const timer = setInterval(refresh, 1000)
  timer.unref()
  return () => { clearInterval(timer); dispose?.() }
}
