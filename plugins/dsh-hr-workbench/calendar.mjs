/** Business-day rules shared by attendance, the morning report and the Boss Board. */
import { audit, dateStamp, dayMs, fail, int, offsetDay, ok, saveSetting, setting, validDay, weekday } from './shared.mjs'

const key = 'attendance_calendar'
const defaultDays = [1, 2, 3, 4, 5]

export function parseWeekdays(value) {
  if (typeof value !== 'string' || !/^\s*[1-7](?:\s*-\s*[1-7])?(?:\s*,\s*[1-7](?:\s*-\s*[1-7])?)*\s*$/.test(value)) return null
  const ranges = value.replace(/\s/g, '').split(',').map(part => part.split('-').map(Number))
  if (ranges.some(([a, b = a]) => b < a)) return null
  return [...new Set(ranges.flatMap(([a, b = a]) => Array.from({ length: b - a + 1 }, (_, i) => a + i)))].sort()
}

export function readCalendar(db, defaultWeekdays = defaultDays) {
  const saved = setting(db, key) ?? { revision: 0, rules: [], overrides: {} }
  const ruleOn = day => saved.rules.findLast(rule => rule.effective_from <= day)
  const working = day => {
    if (Object.hasOwn(saved.overrides, day)) return saved.overrides[day]
    const rule = ruleOn(day)
    const dow = weekday(day)
    if (!rule) return defaultWeekdays.includes(dow)
    return dow <= 5 || (dow === 6 && Boolean(rule.working_saturday) &&
      (dateStamp(day) - dateStamp(rule.working_saturday)) % (14 * dayMs) === 0)
  }
  return { saved, ruleOn, working, defaultWeekdays }
}

export function previousWorkday(calendar, day) {
  for (let candidate = offsetDay(day, -1); ; candidate = offsetDay(candidate, -1)) {
    if (calendar.working(candidate)) return candidate
  }
}

function view(calendar, current) {
  const rule = calendar.ruleOn(current)
  const saturday = offsetDay(current, (13 - weekday(current)) % 7)
  return { revision: calendar.saved.revision, today: current,
    mode: rule?.mode ?? (calendar.defaultWeekdays.join() === defaultDays.join() ? 'double_weekend' : null),
    working_saturday: rule?.working_saturday ?? null, effective_from: rule?.effective_from ?? null,
    overrides: Object.entries(calendar.saved.overrides).sort(([left], [right]) => left.localeCompare(right))
      .map(([date, working]) => ({ date, working })),
    saturdays: Array.from({ length: 4 }, (_, i) => offsetDay(saturday, i * 7))
      .map(date => ({ date, working: calendar.working(date), adjusted: Object.hasOwn(calendar.saved.overrides, date) })),
  }
}

export function calendarRoute(db, defaults, current, identity, method, suffix, form) {
  const calendar = readCalendar(db, defaults)
  if (method === 'GET' && suffix === '/calendar') return ok(view(calendar, current))
  if (method !== 'POST' || !['/calendar', '/calendar/override'].includes(suffix)) return fail(404, '找不到此操作')
  if (!int(form.revision, 0)) return fail(422, '考勤设置版本无效')
  const { saved } = calendar
  if (form.revision !== saved.revision) return fail(409, '考勤设置已被修改，请重新读取后再保存')
  let action, title, changes
  if (suffix === '/calendar/override') {
    const { day, working } = form
    if (!validDay(day) || !(working === null || typeof working === 'boolean')) return fail(422, '请核对单日调整')
    if ((saved.overrides[day] ?? null) === working) return ok(view(calendar, current))
    if (working === null) delete saved.overrides[day]
    else saved.overrides[day] = working
    action = 'attendance.calendar.override'
    title = '更新考勤单日调整'
    changes = { date: day, working }
  } else {
    const { mode, working_saturday = null } = form
    if (!(mode === 'double_weekend' && working_saturday === null || mode === 'alternating_saturday' &&
        validDay(working_saturday) && weekday(working_saturday) === 6)) return fail(422, '请核对考勤工作日和上班周六')
    const prior = calendar.ruleOn(current)
    if (prior?.mode === mode && prior.working_saturday === working_saturday) return ok(view(calendar, current))
    changes = { mode, working_saturday, effective_from: current }
    saved.rules = [...saved.rules.filter(rule => rule.effective_from < current), changes]
    action = 'attendance.calendar'
    title = '更新考勤工作日设置'
  }
  saved.revision++
  saveSetting(db, key, saved)
  audit(db, identity, action, 'attendance', title, changes)
  return ok(view(readCalendar(db, defaults), current))
}
