/** Morning report preview, scheduling and once-only dispatch claims in the HR SQLite database. */
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { abnormal, cellsBetween } from './attendance.mjs'
import { parseWeekdays, previousWorkday, readCalendar } from './calendar.mjs'
import { audit, employed, fail, int, jsonObject, offsetDay, officeTime, ok, people, saveSetting, setting,
  today, transaction, validDay, weekday } from './shared.mjs'

const scheduleKey = 'morning_report_schedule'
const time = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
const privateText = /(?<!\d)\d{15,20}[Xx]?(?!\d)|(?<!\d)1[3-9]\d{9}(?!\d)|[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/g
const reportStates = { sent: '', failed: '飞书拒绝了消息，请检查机器人地址、签名密钥和安全设置',
  unknown: '未能确认飞书是否收到，请先在群内核对' }

function loadConfig(file, weekdays) {
  if (!file) return { config: null, reason: '未配置' }
  let raw
  try { raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch (error) { return { config: null, reason: error.code === 'ENOENT' ? '未配置' : '配置文件不是有效的 JSON 对象' } }
  if (!jsonObject(raw)) return { config: null, reason: '配置文件不是有效的 JSON 对象' }
  const { webhook, secret = '', send_at = '09:00', latest_at = '11:00', detail = 'names', max_names = 5, enabled = true,
    required_materials = {} } = raw
  const url = typeof raw.workbench_url === 'string' ? URL.parse(raw.workbench_url) : null
  const days = raw.weekdays === undefined ? weekdays : parseWeekdays(raw.weekdays)
  if (typeof webhook !== 'string' || !/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{1,128}$/.test(webhook) ||
      typeof secret !== 'string' || secret.length > 512) return { config: null, reason: '机器人地址或签名密钥无效' }
  if (!url || url.search || url.hash || url.username || url.password ||
      !(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) {
    return { config: null, reason: 'workbench_url 须为有效的工作台 HTTPS 地址' }
  }
  if (!time(send_at) || !time(latest_at) || latest_at <= send_at || !days || !['names', 'counts'].includes(detail) ||
      !int(max_names, 1, 20) || typeof enabled !== 'boolean' || !jsonObject(required_materials) ||
      Object.values(required_materials).some(categories => !Array.isArray(categories) || !categories.length ||
        categories.some(cat => typeof cat !== 'string' || !cat.trim() || cat.length > 100))) {
    return { config: null, reason: '晨报时间、星期、明细或材料设置无效' }
  }
  return { config: { webhook, secret, workbench_url: url.href.replace(/\/+$/, '') + '/', send_at, latest_at, detail,
    max_names, enabled, weekdays: days, required_materials: Object.fromEntries(Object.entries(required_materials)
      .map(([status, categories]) => [status, [...new Set(categories)]])) }, reason: '' }
}

function scheduleFor(db, config) {
  return setting(db, scheduleKey) ?? { revision: 0, automatic: true, days_mode: 'fixed',
    send_at: config.send_at, latest_at: config.latest_at, weekdays: config.weekdays }
}
const scheduleView = (schedule, config) => ({ ...schedule, detail: config.detail, max_names: config.max_names })

export function syncProblems(db, day) {
  const latest = db.prepare("SELECT status FROM roster_runs WHERE kind<>'check' ORDER BY created_at DESC,rowid DESC LIMIT 1").get()
  const scheduled = db.prepare("SELECT count(*) AS n FROM roster_runs WHERE kind='scheduled' AND status='preview'").get().n
  const fields = db.prepare("SELECT count(*) AS n FROM roster_field_reviews WHERE status='pending'").get().n
  const uncertain = db.prepare("SELECT count(*) AS n FROM cloud_reviews WHERE status='uncertain'").get().n
  const notices = db.prepare("SELECT count(*) AS n FROM cloud_reviews WHERE notification IN ('failed','unknown') AND created_at>=?").get(offsetDay(day, -7)).n
  return [
    ['roster_failed', '花名册最近一次读取失败', Number(latest?.status === 'failed'), 'sync'],
    ['roster_preview', '花名册定时同步待确认', scheduled, 'sync'],
    ['roster_fields', '花名册字段待审核', fields, 'confirmations'],
    ['cloud_uncertain', '云文档写入结果待核对', uncertain, 'confirmations'],
    ['cloud_notice', '近 7 天云文档写入通知未送达', notices, 'confirmations'],
  ].filter(([, , count]) => count).map(([key, label, count, page]) => ({ key, label, count, page }))
}

function materialGaps(db, staff, rules) {
  const held = new Set(db.prepare('SELECT employee_id,category FROM documents WHERE voided_at IS NULL AND employee_id IS NOT NULL')
    .all().map(row => row.employee_id + ':' + row.category))
  const result = [], categories = Object.create(null)
  for (const { id, number, name, department, status } of staff) {
    const missing = (Object.hasOwn(rules, status) ? rules[status] : []).filter(category => !held.has(id + ':' + category))
    if (!missing.length) continue
    for (const category of missing) categories[category] = (categories[category] ?? 0) + 1
    result.push({ employee_id: id, number, name, department, status, missing })
  }
  result.sort((a, b) => b.missing.length - a.missing.length || (a.department ?? '').localeCompare(b.department ?? '') || a.number.localeCompare(b.number))
  return { categories, employees: result, rules, configured: Object.keys(rules).length > 0 }
}

export function openTasks(db) {
  return db.prepare('SELECT employee_id,due_date,due_time,reminder_kind,title,owner_id FROM tasks ' +
    'WHERE deleted_at IS NULL AND completed_at IS NULL AND NOT EXISTS (SELECT 1 FROM employees WHERE id=tasks.employee_id AND voided_at IS NOT NULL) ' +
    'ORDER BY due_date,due_time,id').all()
}

const personName = row => row.name + '（' + row.number + '）'

function build(db, config, weekdays, day) {
  return transaction(db, () => {
    const staff = people(db)
    const byId = new Map(staff.map(person => [person.id, person]))
    const names = new Map(db.prepare('SELECT actor_id,name FROM access_accounts').all().map(row => [row.actor_id, row.name]))
    const tasks = openTasks(db)
    const overdue = tasks.filter(row => row.due_date < day), due = tasks.filter(row => row.due_date === day)
    const contracts = tasks.filter(row => row.reminder_kind === 'contract' && byId.has(row.employee_id))
    const probation = tasks.filter(row => row.reminder_kind === 'probation' && byId.has(row.employee_id))
    const calendar = readCalendar(db, weekdays)
    const custom = calendar.saved.rules.length || Object.keys(calendar.saved.overrides).length
    const attendanceDay = previousWorkday(custom ? calendar : readCalendar(db, config.weekdays), day)
    const cells = cellsBetween(db, attendanceDay, attendanceDay)
    const attendanceAbnormal = [], attendanceMissing = []
    for (const person of staff) {
      const cell = cells.get(person.id)?.[attendanceDay]
      if (abnormal(cell)) attendanceAbnormal.push(person)
      if (!cell?.status && calendar.working(attendanceDay) && employed(person, attendanceDay)) attendanceMissing.push(person)
    }
    const cash = db.prepare('SELECT a.name FROM cash_accounts a WHERE a.opening_cents + COALESCE((' +
      "SELECT SUM(CASE WHEN direction='credit' THEN cents ELSE -cents END) FROM cash_entries e WHERE e.account_id=a.id AND e.voided_at IS NULL),0) " +
      '< a.threshold_cents ORDER BY a.name').all()
    const sync = syncProblems(db, day)
    const materials = materialGaps(db, staff, config.required_materials)
    const summary = { overdue: overdue.length, today: due.length, contracts: contracts.length, probation: probation.length,
      attendance_abnormal: attendanceAbnormal.length, attendance_missing: attendanceMissing.length, cash: cash.length,
      sync: sync.reduce((sum, item) => sum + item.count, 0), materials: materials.employees.length }
    const addDetail = (items, render) => config.detail === 'counts' ? [] : items.slice(0, config.max_names).map(render)
      .concat(items.length > config.max_names ? ['等 ' + items.length + ' 条'] : [])
    const elements = []
    function section(title, lines, action, query) {
      elements.push({ tag: 'div', text: { tag: 'plain_text', content: '【' + title + '】\n' + (lines.length ? lines.join('\n') : '无') } })
      if (action) elements.push({ tag: 'action', actions: [{ tag: 'button', text: { tag: 'plain_text', content: action },
        type: 'default', url: config.workbench_url + '?panel=hr-workbench&' + query }] })
      elements.push({ tag: 'hr' })
    }
    const taskLine = row => {
      const title = row.title.replace(privateText, '〔已脱敏〕')
      const person = byId.get(row.employee_id)
      return [row.due_date < day ? '逾期' : '今日', [...title].length > 30 ? [...title].slice(0, 29).join('') + '…' : title,
        person && personName(person), names.get(row.owner_id), row.due_date].filter(Boolean).join(' · ')
    }
    section('待办', ['已逾期 ' + overdue.length + ' 项，今日到期 ' + due.length + ' 项', ...addDetail([...overdue, ...due], taskLine)],
      '打开今日工作', 'tasks=all')
    section('合同与转正', ['合同到期 ' + contracts.length + ' 人',
      ...addDetail(contracts, row => personName(byId.get(row.employee_id)) + ' ' + row.due_date + ' 到期'),
      '转正 ' + probation.length + ' 人', ...addDetail(probation, row => personName(byId.get(row.employee_id)) + ' ' + row.due_date + ' 转正')],
    '查看提醒', 'tasks=all')
    section('考勤 · ' + attendanceDay, ['异常 ' + attendanceAbnormal.length + ' 人', ...addDetail(attendanceAbnormal, personName),
      '未登记 ' + attendanceMissing.length + ' 人', ...addDetail(attendanceMissing, personName)], '周异常核对', 'attendance=week')
    section('备用金', cash.length ? [cash.length + ' 个账户低于提醒线', ...addDetail(cash, row => row.name)] : [])
    section('飞书同步', sync.map(item => item.label + ' ' + item.count + ' 项'), '打开同步设置', 'sync=1')
    section('材料缺项', [...Object.entries(materials.categories).map(([category, count]) => category + '缺 ' + count + ' 人'),
      ...addDetail(materials.employees, item => personName(item) + '缺' + item.missing.join('、')),
      ...(materials.configured ? [] : ['尚未配置必备材料类别'])])
    elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: '生成于 ' + today() + ' ' + officeTime() + '，数据截至生成时' }] })
    const title = '人事晨报 · ' + day + (Object.values(summary).every(n => n === 0) ? ' · 今日无待处理事项' : '')
    return { summary, card: { config: { wide_screen_mode: true }, header: { title: { tag: 'plain_text', content: title },
      template: overdue.length || sync.length ? 'orange' : 'blue' }, elements } }
  })
}

async function deliver(config, card, shutdown, fetcher) {
  let message = { msg_type: 'interactive', card }
  if (config.secret) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const sign = createHmac('sha256', timestamp + '\n' + config.secret).digest('base64')
    message = { ...message, timestamp, sign }
  }
  try {
    const response = await fetcher(config.webhook, { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(message),
      signal: AbortSignal.any([shutdown, AbortSignal.timeout(5000)]) })
    if (response.status >= 400) {
      await response.body?.cancel()
      return response.status < 500 ? 'failed' : 'unknown'
    }
    if (!response.body) return 'unknown'
    const reader = response.body.getReader()
    const chunks = []
    let length = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        if (length > 8192) { await reader.cancel(); return 'unknown' }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const code = body?.code ?? body?.StatusCode
    return !Number.isInteger(code) ? 'unknown' : code === 0 ? 'sent' : 'failed'
  } catch (error) {
    // A timeout or malformed receipt cannot establish whether Feishu accepted the POST.
    console.warn('[hr-morning-report]', error.code ?? error.name)
    return 'unknown'
  }
}

function expireSending(db, now) {
  db.prepare("UPDATE hr_morning_reports SET status='unknown',error='发送过程中断，请确认群内是否已收到' " +
    "WHERE status='sending' AND julianday(created_at)<julianday(?)").run(new Date(+now - 300_000).toISOString())
}

function saveSchedule(db, config, identity, form) {
  const { revision, automatic, days_mode, send_at, latest_at, weekdays } = form
  if (!int(revision, 0) || typeof automatic !== 'boolean' || !['fixed', 'attendance'].includes(days_mode) ||
      !time(send_at) || !time(latest_at) || latest_at <= send_at || !Array.isArray(weekdays) ||
      weekdays.length > 7 || weekdays.some(day => !int(day, 1, 7)) || days_mode === 'fixed' && !weekdays.length) {
    return fail(422, '请核对晨报的发送时间、最晚补发时间和发送日')
  }
  const before = scheduleFor(db, config)
  if (revision !== before.revision) return fail(409, '定时设置已被修改，请刷新后再保存')
  const updated = { revision, automatic, days_mode, send_at, latest_at, weekdays: [...new Set(weekdays)].sort() }
  if (Object.keys(updated).every(key => JSON.stringify(updated[key]) === JSON.stringify(before[key]))) return ok(scheduleView(before, config))
  updated.revision++
  saveSetting(db, scheduleKey, updated)
  audit(db, identity, 'morning_report.schedule', 'morning-report', '更新晨报定时设置', { before, after: updated })
  return ok(scheduleView(updated, config))
}

/** Create the report routes and the scheduler tick for the Harness host. */
export function createMorning(db, file, weekdays, shutdown, fetcher = fetch) {
  async function send(day, started, config) {
    let summary = null, outcome = 'failed', error = '晨报生成失败，请查看工作台日志'
    try {
      const report = build(db, config, weekdays, day)
      summary = report.summary
      outcome = await deliver(config, report.card, shutdown, fetcher)
      error = reportStates[outcome]
    } catch (cause) {
      console.error('[hr-morning-report]', cause.code ?? cause.name)
    }
    transaction(db, () => db.prepare('UPDATE hr_morning_reports SET status=?,error=?,sent_at=?, ' +
      'summary=CASE WHEN ? IS NULL THEN summary ELSE hr_encrypt(?) END WHERE day=? AND created_at=?')
      .run(outcome, error, outcome === 'sent' ? new Date().toISOString() : null, summary && JSON.stringify(summary),
        summary && JSON.stringify(summary), day, started), true)
    return ok({ day, status: outcome, error })
  }

  return {
    async tick(now = new Date()) {
      if (shutdown.aborted) return
      const { config } = loadConfig(file, weekdays)
      const day = today(now), clock = officeTime(now), started = now.toISOString()
      const claim = transaction(db, () => {
        expireSending(db, now)
        if (!config?.enabled) return null
        const schedule = scheduleFor(db, config)
        const due = schedule.days_mode === 'attendance' ? readCalendar(db, weekdays).working(day) : schedule.weekdays.includes(weekday(day))
        if (!schedule.automatic || !due || clock < schedule.send_at) return null
        const state = clock >= schedule.latest_at ? 'missed' : 'sending'
        const result = db.prepare("INSERT OR IGNORE INTO hr_morning_reports(day,status,trigger,created_at,error) VALUES (?,?,'schedule',?,?)")
          .run(day, state, started, state === 'missed' ? '超过最晚发送时间，未自动发送' : '')
        return result.changes ? state : null
      }, true)
      if (claim === 'sending') return send(day, started, config)
      return claim ? ok({ day, status: claim }) : null
    },
    route(identity, method, suffix, form) {
      const { config, reason } = loadConfig(file, weekdays)
      if (suffix === '/materials/gaps' && method === 'GET') return identity.actor.review_employee_imports
        ? ok(transaction(db, () => materialGaps(db, people(db), config?.required_materials ?? {}))) : fail(403, '当前账号无权查看员工材料缺项')
      if (!identity.actor.manage_access) return fail(403, '仅访问管理员可查看人事晨报')
      const now = new Date(), day = today(now)
      if (method === 'GET' && suffix === '/preview') {
        return ok(build(db, config ?? { weekdays, workbench_url: '/', detail: 'names', max_names: 5, required_materials: {} }, weekdays, day))
      }
      if (method === 'GET' && suffix === '') return transaction(db, () => {
        const target = db.prepare('SELECT status FROM hr_morning_reports WHERE day=?').get(day)
        const history = db.prepare('SELECT day,status,trigger,created_at,sent_at,error,' +
          'CASE WHEN summary IS NOT NULL THEN hr_decrypt(summary) END AS counts FROM hr_morning_reports WHERE history_hidden=0 ORDER BY day DESC LIMIT 14')
          .all().map(({ counts, ...row }) => ({ ...row, summary: counts ? JSON.parse(counts) : null }))
        return ok({ state: config ? (config.enabled ? 'ready' : 'disabled') : reason === '未配置' ? 'unconfigured' : 'invalid',
          reason, today: day, today_status: target?.status ?? null, schedule: config ? scheduleView(scheduleFor(db, config), config) : null, history })
      })
      if (method !== 'POST') return fail(404, '找不到此操作')
      if (suffix === '/history/delete') return transaction(db, () => {
        if (!validDay(form.day) || typeof form.created_at !== 'string') return fail(422, '请核对发送记录日期')
        const row = db.prepare('SELECT status,created_at,history_hidden FROM hr_morning_reports WHERE day=?').get(form.day)
        if (!row) return fail(404, '找不到该晨报发送记录')
        if (row.created_at !== form.created_at || row.status === 'sending') return fail(409, '发送记录已更新或正在发送')
        if (!row.history_hidden) {
          db.prepare('UPDATE hr_morning_reports SET history_hidden=1 WHERE day=?').run(form.day)
          audit(db, identity, 'morning_report.history.delete', form.day, '删除 ' + form.day + ' 的晨报发送记录',
            { status: row.status, created_at: row.created_at })
        }
        return ok({ deleted: true })
      }, true)
      if (!config) return fail(409, '晨报尚未配置：' + reason)
      if (suffix === '/schedule') return transaction(db, () => saveSchedule(db, config, identity, form), true)
      if (suffix !== '/send') return fail(404, '找不到此操作')
      if (form.day !== day || !(form.confirm_resend === undefined || typeof form.confirm_resend === 'boolean')) return fail(422, '只能手动发送今天的晨报')
      if (shutdown.aborted) return fail(503, '工作台正在停止')
      const started = now.toISOString()
      const claim = transaction(db, () => {
        expireSending(db, now)
        const row = db.prepare('SELECT status FROM hr_morning_reports WHERE day=?').get(day)
        if (['sent', 'sending'].includes(row?.status)) return fail(409, '今天的晨报已发送或正在发送')
        if (row?.status === 'unknown' && !form.confirm_resend) return fail(409, '请先在群内核对，再确认重发')
        db.prepare("INSERT INTO hr_morning_reports(day,status,trigger,created_at) VALUES (?,'sending','manual',?) " +
          "ON CONFLICT(day) DO UPDATE SET status='sending',trigger='manual',created_at=excluded.created_at,error='',history_hidden=0").run(day, started)
        audit(db, identity, 'morning_report.send', day, '手动发送 ' + day + ' 人事晨报', { previous: row?.status ?? null })
        return null
      }, true)
      return claim ?? send(day, started, config)
    },
  }
}
