/** Feishu roster previews, employment changes and durable field reviews. */
import { randomUUID } from 'node:crypto'
import { openId, pilotValid } from './feishu-directory.mjs'
import { audit, fail, identifier, int, jsonObject, officeTime, ok, onRollStatuses, today, transaction, validDay } from './shared.mjs'

const labels = { name: '姓名', number: '工号', department: '部门', job: '岗位', status: '在职状态', hire_date: '入职日期',
  last_day: '离职日期', manager: '直属上级', employment_type: '用工类型', work_location: '工作地点', email: '工作邮箱', mobile: '手机号码' }
const editable = new Set(Object.keys(labels).filter(field => field !== 'number' && field !== 'name'))
const statuses = new Set(['待入职', '试用期', '在职', '待离职', '离职', '取消入职'])
const employment = new Set(['', '正式', '全职', '兼职', '实习', '外包', '劳务', '顾问', '承包商', '其他'])
const offboarding = new Set(['待离职', '离职'])
const actions = ['create', 'link', 'update', 'unchanged']
const id = () => randomUUID().replaceAll('-', '')
const timestamp = () => new Date().toISOString()
const system = { identityId: 'roster-scheduler', actor: { name: '飞书定时同步', review_employee_imports: true, view_sensitive: true } }
const summaryFields = 'id,status,kind,created_at,finished_at,config_revision,message'
const byNumber = value => value.replace(/[A-Z]/g, letter => letter.toLowerCase())
const employeeRecord = row => ({ ...row, profile: JSON.parse(row.profile), details: JSON.parse(row.details) })
const readEmployee = (db, value) => {
  const row = db.prepare('SELECT id,number,profile,revision,voided_at,hr_decrypt(details) AS details FROM employees WHERE id=?').get(value)
  return row ? employeeRecord(row) : null
}

function settings(db) {
  const { pilot, schedule_enabled, ...stored } = db.prepare('SELECT * FROM roster_settings WHERE id=1').get()
  return { ...stored, pilot_employees: JSON.parse(pilot), schedule_enabled: Boolean(schedule_enabled) }
}

function fileFields(profile, details) {
  return typeof profile.name === 'string' && profile.name.length > 0 && [...profile.name].length <= 100 &&
    typeof profile.number === 'string' && profile.number.length > 0 && [...profile.number].length <= 40 &&
    statuses.has(profile.status) && employment.has(profile.employment_type ?? '') &&
    [...editable].every(field => {
      const value = field === 'mobile' ? details.mobile : profile[field]
      if (value === '' || value === undefined || value === null) return true
      return ['hire_date', 'last_day'].includes(field) ? validDay(value) : typeof value === 'string' && [...value].length <= 240
    })
}

function valueOf(employee, field) {
  const value = field === 'mobile' ? employee?.details.mobile : employee?.profile[field]
  return typeof value === 'string' ? value.trim() : ''
}

function comparable(field, value) {
  if (field === 'number' || field === 'email') return value.toLowerCase()
  if (field === 'mobile') return value.replace(/[+()\s-]/g, '').replace(/^86(?=\d{11}$)/, '')
  return value
}

function baseline(db, source, user, values) {
  const insert = db.prepare('INSERT INTO roster_field_baselines VALUES (?,?,?,hr_encrypt(?)) ON CONFLICT(source_key,source_user_id,field) ' +
    'DO UPDATE SET confirmed_value=excluded.confirmed_value')
  for (const [field, value] of Object.entries(values)) insert.run(source, user, field, JSON.stringify(value))
}

function pairEquals(a, b) { return a?.local === b?.local && a?.feishu === b?.feishu }

function observe(db, source, user, employee, conflicts, only) {
  const active = new Map(db.prepare('SELECT id,field,status,hr_decrypt(values_json) AS decoded FROM roster_field_reviews ' +
    "WHERE source_key=? AND source_user_id=? AND (status='pending' OR reusable=1) ORDER BY observed_at,id")
    .all(source, user).map(row => [row.field, row]))
  for (const field of only ? [only] : new Set([...active.keys(), ...Object.keys(conflicts)])) {
    const pair = conflicts[field], prior = active.get(field)
    if (prior) {
      if (pair && pairEquals(pair, JSON.parse(prior.decoded))) continue
      db.prepare("UPDATE roster_field_reviews SET status=CASE WHEN status='pending' THEN 'superseded' ELSE status END,reusable=0 WHERE id=?").run(prior.id)
    }
    if (pair) {
      const saved = db.prepare('SELECT hr_decrypt(confirmed_value) AS value FROM roster_field_baselines WHERE source_key=? AND source_user_id=? AND field=?')
        .get(source, user, field)
      db.prepare('INSERT INTO roster_field_reviews(id,employee_id,source_key,source_user_id,field,values_json,status,observed_at) ' +
        "VALUES (?,?,?,?,?,hr_encrypt(?),'pending',?)")
        .run(id(), employee, source, user, field, JSON.stringify({ ...pair, baseline: saved ? JSON.parse(saved.value) : null }), timestamp())
    }
  }
}

function plan(db, source, snapshot) {
  const all = db.prepare('SELECT id,number,profile,revision,voided_at,hr_decrypt(details) AS details FROM employees').all().map(employeeRecord)
  const employees = new Map(all.map(row => [row.id, row]))
  const numbers = new Map(all.map(row => [byNumber(row.number), row]))
  const links = db.prepare('SELECT * FROM roster_links').all()
  const sourceLinks = new Map(links.filter(link => link.source_key === source).map(link => [link.source_user_id, link]))
  const byEmployee = new Map(links.map(link => [link.employee_id, link]))
  const rows = [], issues = [], seen = new Set()
  const warnings = { ...snapshot.warnings }
  const warn = key => { warnings[key] = (warnings[key] ?? 0) + 1 }
  if (!snapshot.entries.length) issues.push({ number: '', reason: '没有读取到员工，请核对授权范围；现有档案保持不变' })
  for (const entry of snapshot.entries) {
    const { id: user, values: sourceValues } = entry
    const { name, number } = sourceValues
    const problem = reason => issues.push({ number, reason })
    if (!openId(user)) { problem('缺少有效的飞书 Open ID'); continue }
    seen.add(user)
    const link = sourceLinks.get(user) ?? null
    const occupied = numbers.get(byNumber(number))
    const employee = link ? employees.get(link.employee_id) : occupied
    if (employee?.voided_at) { problem('该员工档案已作废，请先核对档案'); continue }
    if (occupied && employee && occupied.id !== employee.id) { problem('工号已被另一份档案使用'); continue }
    if (employee && !link && (byEmployee.has(employee.id) || employee.profile.name !== name)) {
      problem('已有档案身份或飞书应用不一致，请核对关联后再同步')
      continue
    }
    const incoming = { ...sourceValues }
    const wasLeaving = offboarding.has(employee?.profile.status)
    const isLeaving = offboarding.has(incoming.status)
    if (!incoming.status) warn('employee_status_unavailable')
    if (isLeaving) {
      if (!incoming.last_day) warn('offboarding_last_day_unavailable')
    } else if (incoming.last_day) {
      warn('last_day_without_offboarding_status')
      delete incoming.last_day
      if (wasLeaving) delete incoming.status
    } else if (incoming.status && wasLeaving && employee.profile.last_day) {
      if (entry.hasLastDay) incoming.last_day = ''
      else { warn('offboarding_last_day_unavailable'); delete incoming.status }
    }
    const { mobile, ...profile } = incoming
    if (!fileFields({ ...employee?.profile, ...profile }, { mobile })) { problem('员工字段格式或状态无效，请在飞书核对'); continue }
    const conflicts = {}, values = {}, details = {}, changes = []
    for (const [field, remote] of Object.entries(incoming)) {
      const local = valueOf(employee, field)
      const employmentPair = (isLeaving || wasLeaving && incoming.status) && ['status', 'last_day'].includes(field)
      if (local && !employmentPair && comparable(field, local) !== comparable(field, remote)) {
        conflicts[field] = { local, feishu: remote }
        continue
      }
      const value = local && comparable(field, local) === comparable(field, remote) ? local : remote
      if (field === 'mobile') details.mobile = value
      else values[field] = value
      if (local !== value) changes.push({ field, label: labels[field], before: local, after: value })
    }
    const retained = new Map(db.prepare('SELECT field,hr_decrypt(values_json) AS decoded FROM roster_field_reviews ' +
      'WHERE source_key=? AND source_user_id=? AND reusable=1').all(source, user).map(row => [row.field, JSON.parse(row.decoded)]))
    const review_fields = Object.keys(conflicts).filter(field => !pairEquals(conflicts[field], retained.get(field)))
    rows.push({ action: !employee ? 'create' : !link ? 'link' : changes.length ? 'update' : 'unchanged',
      source_user_id: user, employee_id: employee?.id ?? null, revision: employee?.revision ?? null, number, name,
      values, details, changes, expected_link: link, conflicts, review_fields })
  }
  const missing = [...sourceLinks.values()].filter(link => !seen.has(link.source_user_id)).map(link => employees.get(link.employee_id)?.number).filter(Boolean)
  return { rows, issues, warnings, missing, counts: counts(rows), source_key: source, employment_fields_checked: true }
}

function counts(rows) {
  return Object.fromEntries(actions.map(action => [action, rows.filter(row => row.action === action).length]))
}

function readRun(db, runId) {
  const row = db.prepare('SELECT ' + summaryFields + ',hr_decrypt(payload) AS decoded FROM roster_runs WHERE id=?').get(runId)
  if (!row) return null
  const { decoded, ...head } = row
  return { ...head, ...JSON.parse(decoded) }
}

function publicRun(run, identity) {
  const { rows, source_key, employment_fields_checked, review_count, ...head } = run
  if (!identity.actor.review_employee_imports || !rows) return head
  const sensitive = identity.actor.view_sensitive
  return { ...head, review_count: rows.reduce((sum, row) => sum + (row.review_fields ?? []).filter(field => sensitive || field !== 'mobile').length, 0),
    rows: rows.map(({ conflicts, review_fields, expected_link, details, changes, ...row }) => ({ ...row,
      changes: (changes ?? []).filter(change => sensitive || change.field !== 'mobile'), ...(sensitive && { details }) })) }
}

function expired(db, timeout, now = Date.now()) {
  const at = new Date(now).toISOString()
  db.prepare("UPDATE roster_runs SET status='failed',message='读取中断或超时，请重新发起',finished_at=? " +
    "WHERE status='reading' AND julianday(created_at)<julianday(?)").run(at, new Date(now - timeout - 30_000).toISOString())
  db.prepare("UPDATE roster_runs SET status='expired',message='预览已超过 15 分钟，请重新读取最新数据' " +
    "WHERE status='preview' AND julianday(finished_at)<=julianday(?)").run(new Date(now - 900_000).toISOString())
}

function pending(run) {
  if (!run) return fail(404, '同步记录不存在')
  if (run.status !== 'preview' || Date.now() - Date.parse(run.finished_at) >= 900_000) {
    return fail(409, run.message || '同步预览已失效或已处理，请重新读取')
  }
  if (!run.employment_fields_checked) return fail(409, '请重新读取飞书差异，在同一次同步中确认在职状态和最后工作日')
  return null
}

function saveProfile(db, employee, values, details, identity) {
  const employeeId = employee?.id ?? id()
  const profile = { department: '', job: '', status: '', hire_date: '', last_day: '', manager: '', employment_type: '', work_location: '', email: '',
    ...employee?.profile, ...values }
  const combined = Object.fromEntries(Object.entries({ ...employee?.details, ...details }).filter(([, value]) => value !== null && value !== ''))
  if (employee) {
    db.prepare('UPDATE employees SET number=?,profile=?,details=hr_encrypt(?),revision=revision+1 WHERE id=?')
      .run(profile.number, JSON.stringify(profile), JSON.stringify(combined), employeeId)
  } else {
    db.prepare('INSERT INTO employees(id,number,profile,details,managed_locally) VALUES (?,?,?,hr_encrypt(?),1)')
      .run(employeeId, profile.number, JSON.stringify(profile), JSON.stringify(combined))
    const { number, department, job, status } = profile
    audit(db, identity, 'employee.add', employeeId, profile.name, { number, department, job, status })
  }
  return employeeId
}

function sameLink(current, expected) {
  return !current && !expected || Boolean(current && expected && ['employee_id', 'source_key', 'source_user_id', 'synced_at']
    .every(key => current[key] === expected[key]))
}

function confirm(db, source, runId, identity, automatic, reminders) {
  const run = readRun(db, runId)
  if (run?.kind === 'check') return fail(409, '连接检查不包含可提交的同步计划')
  if (run?.status === 'applied') return ok(publicRun(run, identity))
  const invalid = pending(run)
  if (invalid) return invalid
  const cfg = settings(db)
  if (run.config_revision !== cfg.revision || run.source_key !== source) return fail(409, '同步预览或设置已失效，请重新读取')
  if (run.issues.length) return fail(409, '存在身份或字段异常，请先核对源数据后重新读取')
  if (automatic && (Object.keys(run.warnings).length || run.missing.length ||
      run.counts.create + run.counts.link + run.counts.update > cfg.max_auto_changes ||
      run.rows.some(row => row.action === 'link' || row.action !== 'create' && row.changes.some(change => change.field === 'number')))) {
    return ok(publicRun(run, identity))
  }
  const checked = []
  for (const row of run.rows) {
    const employee = row.employee_id ? readEmployee(db, row.employee_id) : null
    if (row.employee_id && (!employee || employee.voided_at || employee.revision !== row.revision)) return fail(409, '预览后员工档案已修改，请重新读取后确认')
    const current = db.prepare('SELECT * FROM roster_links WHERE employee_id=?').get(row.employee_id)
    const remote = db.prepare('SELECT * FROM roster_links WHERE source_key=? AND source_user_id=?').get(source, row.source_user_id)
    if (!sameLink(current, row.expected_link) || !sameLink(remote, row.expected_link)) return fail(409, '员工关联已变化，请重新读取')
    const number = row.values.number || employee?.number
    const occupied = db.prepare('SELECT id FROM employees WHERE number=? COLLATE NOCASE').get(number)
    if (occupied && occupied.id !== employee?.id) return fail(409, '工号已被另一份档案使用，请重新读取')
    checked.push([row, employee])
  }
  const stamp = timestamp()
  for (const [row, employee] of checked) {
    const employeeId = !employee || row.changes.length ? saveProfile(db, employee, row.values, row.details, identity) : employee.id
    db.prepare('INSERT INTO roster_links VALUES (?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET synced_at=excluded.synced_at')
      .run(employeeId, source, row.source_user_id, stamp)
    observe(db, source, row.source_user_id, employeeId, row.conflicts ?? {})
    baseline(db, source, row.source_user_id, { ...row.values, ...row.details })
  }
  db.prepare("UPDATE roster_runs SET status='applied',finished_at=? WHERE id=?").run(stamp, runId)
  db.prepare("INSERT INTO workbench_settings VALUES ('last_synced_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(stamp)
  if (!automatic && !Object.keys(run.warnings).length && !run.missing.length) db.exec('UPDATE roster_settings SET verified_revision=revision WHERE id=1')
  reminders.reconcile()
  audit(db, identity, 'roster.applied', runId, '确认飞书同步', run.counts)
  return ok(publicRun(readRun(db, runId), identity))
}

function saveSettings(db, form, identity) {
  const validScope = form.scope === 'pilot' ? pilotValid(form.pilot_employees) : form.scope === 'all' && form.confirm_all === true && pilotValid(form.pilot_employees, true)
  if (!validScope || !int(form.revision, 1) || typeof form.schedule_enabled !== 'boolean' ||
      !int(form.schedule_hour, 0, 23) || !int(form.max_auto_changes, 1, 10_000)) return fail(422, '请核对同步范围、试点名单和定时设置')
  const before = settings(db)
  if (form.revision !== before.revision) return fail(409, '同步设置已变更，请刷新后重试')
  const same = before.scope === form.scope && Object.keys(before.pilot_employees).length === Object.keys(form.pilot_employees).length &&
    Object.entries(form.pilot_employees).every(([key, value]) => before.pilot_employees[key] === value)
  const verified = same && before.verified_revision === before.revision
  if (form.schedule_enabled && !verified) return fail(409, '先完成当前范围的一次无异常人工同步，再开启定时同步')
  db.prepare('UPDATE roster_settings SET revision=?,scope=?,pilot=?,schedule_enabled=?,schedule_hour=?,max_auto_changes=?,verified_revision=? WHERE id=1')
    .run(before.revision + 1, form.scope, JSON.stringify(form.pilot_employees), Number(form.schedule_enabled), form.schedule_hour,
      form.max_auto_changes, verified ? before.revision + 1 : null)
  audit(db, identity, 'roster.settings', 'roster', '飞书同步设置', { scope: form.scope, schedule_enabled: form.schedule_enabled })
  return ok(settings(db))
}

function correct(db, run, user, form, identity) {
  const invalid = pending(run)
  if (invalid) return invalid
  if (!jsonObject(form.values) || !Object.keys(form.values).length ||
      Object.entries(form.values).some(([field, value]) => !editable.has(field) || typeof value !== 'string')) return fail(422, '请核对修改的花名册字段')
  if (Object.hasOwn(form.values, 'mobile') && !identity.actor.view_sensitive) return fail(403, '当前人事账号无权修改手机号码')
  const row = run.rows.find(item => item.source_user_id === user)
  if (!row) return fail(404, '预览中没有这位员工')
  if (row.action !== 'create') return fail(409, '现有档案的字段差异请在待审核中逐项处理')
  const patch = Object.fromEntries(Object.entries(form.values).map(([field, value]) => [field, value.trim()]))
  const { mobile, ...values } = patch
  row.values = { ...row.values, ...values }
  if (mobile !== undefined) row.details = { ...row.details, mobile }
  if (!fileFields(row.values, row.details) || row.values.last_day && !offboarding.has(row.values.status)) return fail(422, '请核对字段格式和离职状态')
  row.changes = Object.entries({ ...row.values, ...row.details }).filter(([, value]) => value)
    .map(([field, after]) => ({ field, label: labels[field], before: '', after }))
  row.edited = [...new Set([...(row.edited ?? []), ...Object.keys(patch)])].sort()
  const { id: runId, status, kind, created_at, finished_at, config_revision, message, ...payload } = run
  db.prepare('UPDATE roster_runs SET payload=hr_encrypt(?) WHERE id=?').run(JSON.stringify(payload), runId)
  audit(db, identity, 'roster.corrected', runId, '修改同步预览：' + row.name, { fields: Object.keys(patch).sort() })
  return ok(publicRun(run, identity))
}

function history(db, limit, offset = 0) {
  return db.prepare('SELECT ' + summaryFields + ' FROM roster_runs ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?').all(limit, offset)
}

function reviewPage(db, source, identity, params) {
  const pendingOnly = (params.get('pending') ?? 'true') === 'true'
  const size = Number(params.get('size') ?? '15')
  const requested = Number(params.get('page') ?? '1')
  const q = (params.get('q') ?? '').trim().toLowerCase()
  const fields = [...new Set((params.get('fields') ?? '').split(',').filter(Boolean))]
  if (!int(size, 1, 100) || !int(requested, 1) || q.length > 150 || fields.some(field => !Object.hasOwn(labels, field))) return fail(422, '请核对审核筛选条件')
  const rows = db.prepare('SELECT r.id,r.field,r.status,r.observed_at,r.decided_at,r.decided_by,r.deferred_at,r.deferred_by,e.number,' +
    "json_extract(e.profile,'$.name') AS name FROM roster_field_reviews r JOIN employees e ON r.employee_id=e.id " +
    "WHERE r.source_key=? AND (r.status='pending')=? AND (? OR r.field<>'mobile') ORDER BY " +
    "CASE WHEN r.status='pending' AND r.deferred_at IS NOT NULL THEN 1 ELSE 0 END,r.observed_at DESC,r.id DESC")
    .all(source, Number(pendingOnly), Number(identity.actor.view_sensitive))
  const filtered = rows.filter(row => (!fields.length || fields.includes(row.field)) &&
    (!q || [row.number, row.name, row.field, labels[row.field]].some(value => value?.toLowerCase().includes(q))))
  const page = Math.min(requested, Math.max(1, Math.ceil(filtered.length / size)))
  const lookup = db.prepare('SELECT hr_decrypt(values_json) AS decoded FROM roster_field_reviews WHERE id=?')
  const items = filtered.slice((page - 1) * size, page * size).map(row => ({ ...row, ...JSON.parse(lookup.get(row.id).decoded) }))
  const other = fields.length ? db.prepare("SELECT count(*) AS n FROM roster_field_reviews WHERE source_key=? AND status='pending' AND " +
    "(? OR field<>'mobile') AND field NOT IN (SELECT value FROM json_each(?))").get(source, Number(identity.actor.view_sensitive), JSON.stringify(fields)).n : undefined
  return ok({ items, total: filtered.length, page, page_size: size, ...(other !== undefined && { other_pending: other }) })
}

/** Create the scoped roster service used by the authenticated routes and scheduler. */
export function createRoster(db, directory, tenantId, signal, reminders) {
  const source = directory.sourceKey
  db.exec("INSERT OR IGNORE INTO roster_settings(id,revision,scope,pilot) VALUES (1,1,'pilot','{}')")
  const live = identity => !signal.aborted && (identity === system || identity.active())
  async function prepare(kind, identity, automaticDay) {
    if (!directory.configured) return fail(409, '飞书花名册读取尚未配置')
    const start = transaction(db, () => {
      expired(db, directory.timeout)
      const cfg = settings(db)
      if (automaticDay && (!cfg.schedule_enabled || cfg.verified_revision !== cfg.revision || cfg.schedule_day === automaticDay ||
          db.prepare("SELECT 1 FROM roster_runs WHERE status='preview'").get())) return null
      if (db.prepare("SELECT 1 FROM roster_runs WHERE status='reading'").get()) return fail(409, '已有花名册读取任务正在运行')
      if (cfg.scope === 'pilot' && !pilotValid(cfg.pilot_employees)) return fail(422, '请设置飞书试点名单')
      if (automaticDay) db.prepare('UPDATE roster_settings SET schedule_day=? WHERE id=1').run(automaticDay)
      const runId = id()
      db.prepare("INSERT INTO roster_runs(id,status,kind,actor_id,created_at,config_revision,payload) VALUES (?,'reading',?,?,?,?,hr_encrypt('{}'))")
        .run(runId, kind, identity.identityId, timestamp(), cfg.revision)
      return { runId, cfg }
    }, true)
    if (!start || start.status) return start
    const { runId, cfg } = start
    try {
      const snapshot = await directory.read(cfg, signal)
      return transaction(db, () => {
        const head = readRun(db, runId)
        if (head?.status !== 'reading') return fail(409, '同步读取已失效')
        const stillAuthorized = live(identity)
        if (!stillAuthorized || settings(db).revision !== cfg.revision) {
          db.prepare("UPDATE roster_runs SET status='failed',finished_at=?,message='登录或同步范围已更新，请重新读取' WHERE id=?").run(timestamp(), runId)
          return stillAuthorized ? fail(409, '同步范围已更新，请重新读取') : fail(401, '请重新登录')
        }
        const payload = plan(db, source, snapshot)
        const result = kind === 'check' ? { counts: payload.counts, issues: payload.issues, warnings: payload.warnings } : payload
        db.prepare('UPDATE roster_runs SET status=?,finished_at=?,payload=hr_encrypt(?) WHERE id=?')
          .run(kind === 'check' ? 'applied' : 'preview', timestamp(), JSON.stringify(result), runId)
        if (kind !== 'check') db.prepare("UPDATE roster_runs SET status='superseded',message='已有更新的差异预览' WHERE status='preview' AND id<>?").run(runId)
        audit(db, identity, 'roster.read', runId, kind === 'check' ? '检查飞书连接' : '读取飞书花名册', payload.counts)
        return ok(publicRun(readRun(db, runId), identity))
      }, true)
    } catch (error) {
      const message = '飞书读取未完成，请核对应用权限、数据范围和网络；员工档案未改变'
      return transaction(db, () => {
        const updated = db.prepare("UPDATE roster_runs SET status='failed',message=?,finished_at=? WHERE id=? AND status='reading'").run(message, timestamp(), runId)
        if (updated.changes) audit(db, identity, 'roster.failed', runId, '飞书同步读取失败', { reason: message })
        const run = readRun(db, runId)
        if (!run) return fail(409, '同步读取已失效')
        if (!signal.aborted) console.error('[hr-roster]', error.code ?? error.name)
        return ok(publicRun(run, identity))
      }, true)
    }
  }

  async function decide(reviewId, form, identity) {
    if (!['defer', 'local', 'feishu'].includes(form.decision)) return fail(422, '请选择有效的审核决定')
    const select = () => db.prepare('SELECT *,hr_decrypt(values_json) AS decoded FROM roster_field_reviews WHERE id=? AND source_key=?').get(reviewId, source)
    const review = select()
    if (!review || review.field === 'mobile' && !identity.actor.view_sensitive) return fail(404, '审核项不存在')
    if (review.status !== 'pending') return fail(409, '该字段已处理，请刷新审核列表')
    if (form.decision === 'defer') return transaction(db, () => {
      db.prepare('UPDATE roster_field_reviews SET deferred_at=?,deferred_by=? WHERE id=?').run(timestamp(), identity.actor.name, reviewId)
      audit(db, identity, 'roster.field_review', review.employee_id, '暂缓花名册字段审核', { field: review.field, decision: form.decision })
      return ok({ saved: true })
    }, true)
    if (!directory.configured) return fail(409, '飞书花名册读取尚未配置')
    const cfg = settings(db)
    let snapshot
    try { snapshot = await directory.read(cfg, signal) }
    catch (error) {
      if (!signal.aborted) console.error('[hr-roster]', error.code ?? error.name)
      return fail(502, '无法重新读取飞书花名册，请稍后再确认')
    }
    if (!live(identity)) return fail(401, '请重新登录')
    const fresh = snapshot.entries.find(entry => entry.id === review.source_user_id)
    if (!fresh) return fail(409, '本次飞书未返回这位员工，请检查同步范围')
    return transaction(db, () => {
      if (select()?.status !== 'pending' || settings(db).revision !== cfg.revision) return fail(409, '审核项或同步设置已变更')
      const employee = readEmployee(db, review.employee_id)
      if (!employee || employee.voided_at || !db.prepare('SELECT 1 FROM roster_links WHERE employee_id=? AND source_key=? AND source_user_id=?')
        .get(employee.id, source, review.source_user_id)) return fail(409, '员工关联已变化，请重新同步')
      const field = review.field, local = valueOf(employee, field), feishu = fresh.values[field]
      const before = JSON.parse(review.decoded)
      const employmentPair = field === 'last_day' || field === 'status' && [local, feishu, before.local, before.feishu].some(value => offboarding.has(value))
      if (employmentPair || before.local !== local || before.feishu !== feishu) {
        const pair = !employmentPair && local && feishu && comparable(field, local) !== comparable(field, feishu) ? { [field]: { local, feishu } } : {}
        observe(db, source, review.source_user_id, employee.id, pair, field)
        return fail(409, employmentPair ? '请重新读取飞书差异，在同一次同步中确认在职状态和最后工作日' : '字段值已变化，请核对最新差异')
      }
      const values = field === 'mobile' ? {} : { [field]: feishu }
      const details = field === 'mobile' ? { mobile: feishu } : {}
      if (!fileFields({ ...employee.profile, ...values }, details)) return fail(409, '飞书最新字段格式无效')
      if (form.decision === 'feishu') {
        if (field === 'number' && db.prepare('SELECT 1 FROM employees WHERE number=? COLLATE NOCASE AND id<>?').get(feishu, employee.id)) {
          return fail(409, '工号已被另一份档案使用')
        }
        saveProfile(db, employee, values, details, identity)
        reminders.reconcile()
      }
      baseline(db, source, review.source_user_id, { [field]: form.decision === 'feishu' ? feishu : local })
      db.prepare('UPDATE roster_field_reviews SET status=?,reusable=?,decided_at=?,decided_by=? WHERE id=?')
        .run(form.decision, Number(form.decision === 'local'), timestamp(), identity.actor.name, reviewId)
      audit(db, identity, 'roster.field_review', employee.id, employee.profile.name, { field, decision: form.decision })
      return ok({ saved: true })
    }, true)
  }

  return {
    async queryCount(identity, live, caller) {
      if (!identity.active()) return fail(401, '请重新登录')
      if (!directory.configured) return fail(503, '飞书人事未配置')
      const cfg = settings(db), scope = cfg.scope === 'pilot' ? '飞书同步试点范围' : '飞书应用获权的人员范围'
      const origin = { read_at: timestamp(), scope, href: '/?panel=hr-workbench&roster=1' }
      if (live) {
        try {
          const snapshot = await directory.read(cfg, caller ? AbortSignal.any([signal, caller]) : signal)
          if (!identity.active() || settings(db).revision !== cfg.revision) return fail(409, '登录或飞书同步范围已变化')
          const known = snapshot.entries.filter(entry => statuses.has(entry.values.status))
          return ok({ count: known.length ? known.filter(entry => onRollStatuses.has(entry.values.status)).length : null,
            covered_employees: known.length, complete: known.length === snapshot.entries.length && !Object.entries(snapshot.warnings)
              .some(([name, count]) => count && ['employee_not_returned', 'missing_work_number', 'missing_name'].includes(name)),
            source: { ...origin, name: '飞书人事实时花名册' } })
        } catch (error) {
          caller?.throwIfAborted()
          signal.throwIfAborted()
          if (!identity.active() || settings(db).revision !== cfg.revision) return fail(409, '登录或飞书同步范围已变化')
        }
      }
      const rows = db.prepare("SELECT r.source_user_id,hr_decrypt(b.confirmed_value) AS status FROM roster_links r JOIN employees e " +
        "ON e.id=r.employee_id LEFT JOIN roster_field_baselines b ON b.source_key=r.source_key AND b.source_user_id=r.source_user_id " +
        "AND b.field='status' WHERE e.voided_at IS NULL AND r.source_key=?").all(source)
        .filter(row => cfg.scope !== 'pilot' || Object.hasOwn(cfg.pilot_employees, row.source_user_id))
      const known = rows.map(row => row.status === null ? null : JSON.parse(row.status)).filter(value => statuses.has(value))
      return ok({ count: known.length ? known.filter(value => onRollStatuses.has(value)).length : null, complete: false,
        covered_employees: known.length, linked_employees: rows.length,
        ...(live && { fallback_reason: '飞书人事实时读取失败，本次使用已确认同步状态' }),
        source: { ...origin, name: '工作台已同步档案', synced_at: db.prepare("SELECT value FROM workbench_settings WHERE key='last_synced_at'").get()?.value } })
    },
    async tick() {
      if (!directory.configured || signal.aborted) return
      const current = new Date()
      const cfg = settings(db)
      const day = today(current)
      if (!cfg.schedule_enabled || cfg.verified_revision !== cfg.revision || cfg.schedule_day === day ||
          Number(officeTime(current).slice(0, 2)) < cfg.schedule_hour) return
      const result = await prepare('scheduled', system, day)
      if (result?.body?.status === 'preview' && !signal.aborted) {
        transaction(db, () => confirm(db, source, result.body.id, system, true, reminders), true)
      }
    },
    route(identity, method, suffix, params, form) {
      if (method === 'GET' && suffix === '/me') return ok({ open_id: identity.actor.open_id })
      if (method === 'GET' && suffix === '/settings') {
        const current = settings(db)
        return ok({ ...current, pilot_employees: identity.actor.manage_sync ? current.pilot_employees : {},
          source: directory.configured ? 'feishu' : 'unconfigured', configured: directory.configured,
          company: tenantId, app_id: directory.appId, history: history(db, 30) })
      }
      if (method === 'GET' && suffix === '/runs') {
        const size = Number(params.get('size') ?? '10'), page = Number(params.get('page') ?? '1')
        if (!int(size, 1, 100) || !int(page, 1, 10_000_000)) return fail(422, '请核对分页')
        return transaction(db, () => {
          expired(db, directory.timeout)
          return ok({ items: history(db, size, (page - 1) * size), total: db.prepare('SELECT count(*) AS n FROM roster_runs').get().n })
        }, true)
      }
      if (method === 'POST' && suffix === '/settings') return identity.actor.manage_sync
        ? transaction(db, () => saveSettings(db, form, identity), true) : fail(403, '当前角色无权设置飞书同步范围')
      const match = /^\/runs\/([^/]+)(?:\/(confirm|cancel|delete|rows)(?:\/([^/]+))?)?$/.exec(suffix)
      if (match && identifier(match[1]) && !match[2] && method === 'GET') return transaction(db, () => {
        expired(db, directory.timeout)
        const run = readRun(db, match[1])
        return run ? ok(publicRun(run, identity)) : fail(404, '同步记录不存在')
      }, true)
      if (!identity.actor.review_employee_imports) return fail(403, '仅管理员或审核人事可读取并确认飞书同步')
      if (method === 'GET' && suffix === '/reviews') return transaction(db, () => reviewPage(db, source, identity, params))
      if (method !== 'POST') return fail(404, '找不到此操作')
      if (suffix === '/check' || suffix === '/previews') return prepare(suffix === '/check' ? 'check' : 'manual', identity)
      const review = /^\/reviews\/([A-Za-z0-9_-]+)\/decision$/.exec(suffix)
      if (review) return decide(review[1], form, identity)
      if (!match || !identifier(match[1]) || !match[2]) return fail(404, '找不到此操作')
      const [, runId, action, employee] = match
      if (action === 'rows' ? !openId(employee) : employee !== undefined) return fail(404, '找不到此操作')
      return transaction(db, () => {
        expired(db, directory.timeout)
        const run = readRun(db, runId)
        if (!run) return fail(404, '同步记录不存在')
        if (action === 'confirm') return form.confirmed === true ? confirm(db, source, runId, identity, false, reminders) : fail(422, '请确认同步预览')
        if (action === 'rows') return correct(db, run, employee, form, identity)
        if (action === 'cancel') {
          const invalid = pending(run)
          if (invalid) return invalid
          db.prepare("UPDATE roster_runs SET status='cancelled',finished_at=? WHERE id=?").run(timestamp(), runId)
        } else {
          if (run.status === 'reading') return fail(409, '读取中的记录不能删除')
          db.prepare('DELETE FROM roster_runs WHERE id=?').run(runId)
        }
        audit(db, identity, action === 'cancel' ? 'roster.cancelled' : 'roster.deleted', runId,
          action === 'cancel' ? '取消飞书同步预览' : '删除飞书同步记录', { status: run.status })
        return { status: 204 }
      }, true)
    },
  }
}
