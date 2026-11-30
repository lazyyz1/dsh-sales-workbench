/** Read and maintain employee profiles in the existing encrypted HR archive. */
import { createHash, randomUUID } from 'node:crypto'
import { employeeCategories } from './documents.mjs'
import { detailFields, detailGroups, employeeStatuses, employmentTypes, feishuDetailFields, profileFields, sensitiveFields } from './employee-fields.mjs'
import { audit, fail, identifier, int, jsonObject, ok, transaction, validDay } from './shared.mjs'

const dates = new Set(['hire_date', 'last_day'])
const defaults = Object.fromEntries([...profileFields].map(key => [key, key === 'status' ? '在职' : '']))
const detailsSql = 'SELECT e.*,l.synced_at, l.employee_id IS NOT NULL AS linked, hr_decrypt(e.details) AS plain_details ' +
  'FROM employees e LEFT JOIN roster_links l ON l.employee_id=e.id'
const safeText = value => typeof value === 'string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(value)
const limits = { name: 100, number: 40 }
const reviewedArchive = () => fail(403, '仅授权人事可作废或恢复员工档案')

/** Business validation failure that rolls back an employee write or batch. */
export class EmployeeChangeError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

/** Translate an expected employee transaction failure into an HTTP result. */
export function employeeResult(error) {
  if (!(error instanceof EmployeeChangeError)) throw error
  return fail(error.status, error.message)
}

/** Validate the same employee fields for forms and reviewed workbooks. */
export function employeeField(key, input) {
  const definition = detailFields.get(key)
  if (input == null || typeof input === 'string' && !input.trim()) {
    if (key === 'name' || key === 'number' || key === 'status') throw new EmployeeChangeError(422, '请填写必填项')
    return definition ? null : ''
  }
  if (definition?.input === 'number') {
    const value = typeof input === 'string' && /^\d+$/.test(input.trim()) ? Number(input.trim()) : input
    if (!int(value, 0)) throw new EmployeeChangeError(422, '请输入非负整数')
    return value
  }
  if (!safeText(input)) throw new EmployeeChangeError(422, '内容须为有效文本')
  const value = input.trim()
  if ([...value].length > (limits[key] ?? definition?.max_length ?? 240)) throw new EmployeeChangeError(422, '填写内容过长')
  if (dates.has(key) || definition?.input === 'date' || key === 'identity_end' && value !== '长期') {
    if (!validDay(value)) throw new EmployeeChangeError(422, '请填写有效日期')
  }
  const options = definition?.options ?? (key === 'status' ? employeeStatuses : key === 'employment_type' ? employmentTypes : null)
  if (options && !options.includes(value)) throw new EmployeeChangeError(422, '请使用已有选项')
  return value
}

/** Read an employee's current revision, Feishu ownership and decrypted details. */
export function employeeRecord(db, key, byNumber = false) {
  const row = db.prepare(detailsSql + (byNumber ? ' WHERE e.number=? COLLATE NOCASE' : ' WHERE e.id=?')).get(key)
  return row ? unwrap(row) : null
}

function unwrap(row) {
  const { id, number, revision, synced_at, linked, voided_at, voided_by, void_reason } = row
  return { id, number, revision, synced_at, linked: Boolean(linked), voided_at, voided_by, void_reason,
    profile: { ...defaults, ...JSON.parse(row.profile), number }, details: JSON.parse(row.plain_details) }
}

/** Present only defined fields the current actor can read. */
export function employeeView(row, identity) {
  const profile = Object.fromEntries([...profileFields].map(key => [key, row.profile[key] ?? '']))
  const details = Object.fromEntries(Object.entries(row.details).filter(([key]) =>
    detailFields.has(key) && (identity.actor.view_sensitive || !sensitiveFields.has(key))))
  return { ...profile, details, id: row.id, revision: row.revision, source: row.linked ? 'feishu' : 'local', synced_at: row.synced_at,
    ...(row.voided_at && identity.actor.review_employee_imports && { voided_at: row.voided_at, voided_by: row.voided_by, void_reason: row.void_reason }) }
}

/** Read the active or archived roster using the existing forms' field descriptions. */
export function readEmployees(db, identity, directory, archived) {
  if (archived && !identity.actor.review_employee_imports) return reviewedArchive()
  return transaction(db, () => {
    const rows = db.prepare(detailsSql + (archived ? ' WHERE e.voided_at IS NOT NULL' : ' WHERE e.voided_at IS NULL') +
      ' ORDER BY e.number COLLATE NOCASE').all()
    const groups = detailGroups.map(group => ({ ...group, fields: group.fields.filter(field =>
      identity.actor.view_sensitive || !sensitiveFields.has(field.key)) })).filter(group => group.fields.length)
    const last = db.prepare("SELECT value FROM workbench_settings WHERE key='last_synced_at'").get()
    return ok({ employees: rows.map(row => employeeView(unwrap(row), identity)), mode: 'local',
      archive_scope: archived ? 'voided' : 'active', directory_source: directory.configured ? 'feishu' : 'disabled',
      last_synced_at: last?.value ?? null, categories: employeeCategories,
      employee_options: { statuses: employeeStatuses, employment_types: employmentTypes,
        feishu_detail_fields: [...feishuDetailFields], detail_groups: groups } })
  })
}

function normalize(identity, fields, details) {
  if (!jsonObject(fields) || !jsonObject(details)) throw new EmployeeChangeError(422, '员工信息格式有误')
  const core = Object.fromEntries(Object.entries(fields).map(([key, value]) => {
    if (!profileFields.has(key)) throw new EmployeeChangeError(422, '请核对员工字段')
    return [key, employeeField(key, value)]
  }))
  const simple = Object.fromEntries(Object.entries(details).map(([key, value]) => {
    if (!detailFields.has(key)) throw new EmployeeChangeError(422, '请核对补充资料字段')
    if (sensitiveFields.has(key) && !identity.actor.view_sensitive) throw new EmployeeChangeError(403, '当前账号不能直接修改受限字段，请提交 Excel 审核')
    return [key, employeeField(key, value)]
  }))
  return { core, simple }
}

/** Insert one validated local employee. Call inside the business transaction. */
export function insertEmployee(db, identity, fields, details) {
  const { core, simple } = normalize(identity, fields, details)
  if (!core.name || !core.number) throw new EmployeeChangeError(422, '请填写姓名和工号')
  const found = db.prepare('SELECT voided_at FROM employees WHERE number=? COLLATE NOCASE').get(core.number)
  if (found) throw new EmployeeChangeError(409, found.voided_at ? '该工号有已作废档案，请先核对并恢复原档案' : '该工号已存在，请在员工档案中查找')
  const id = randomUUID().replaceAll('-', '')
  const profile = { ...defaults, ...core }
  const extra = Object.fromEntries(Object.entries(simple).filter(([, value]) => value !== null))
  db.prepare('INSERT INTO employees(id,number,profile,details,managed_locally) VALUES(?,?,?,hr_encrypt(?),1)')
    .run(id, core.number, JSON.stringify(profile), JSON.stringify(extra))
  audit(db, identity, 'employee.add', id, core.name, { number: core.number, department: profile.department, job: profile.job, status: profile.status })
  return employeeRecord(db, id)
}

/** Update an existing local employee without overwriting Feishu-owned fields. */
export function updateEmployee(db, identity, id, revision, fields, details) {
  const { core, simple } = normalize(identity, fields, details)
  const current = employeeRecord(db, id)
  if (!current) throw new EmployeeChangeError(404, '未找到员工档案')
  if (current.voided_at) throw new EmployeeChangeError(409, '请先恢复这份员工档案，再修改资料')
  if (revision !== current.revision) throw new EmployeeChangeError(409, '员工档案已更新，请刷新后重试')
  if (Object.hasOwn(core, 'number') && core.number !== current.number) throw new EmployeeChangeError(409, '工号用于匹配已有档案')
  const changed = Object.entries(core).filter(([key, value]) => value !== (current.profile[key] ?? ''))
  const extras = Object.entries(simple).filter(([key, value]) => (current.details[key] ?? null) !== value)
  if (current.linked && (changed.length || extras.some(([key]) => feishuDetailFields.has(key)))) {
    throw new EmployeeChangeError(409, '此员工基本信息由飞书维护，请在飞书修改后同步。可继续修改工作台补充资料')
  }
  if (!changed.length && !extras.length) return current
  const profile = { ...current.profile, ...Object.fromEntries(changed) }, extra = { ...current.details }
  for (const [key, value] of extras) {
    if (value === null) delete extra[key]
    else extra[key] = value
  }
  db.prepare('UPDATE employees SET profile=?,details=hr_encrypt(?),revision=revision+1,managed_locally=1 WHERE id=?')
    .run(JSON.stringify(profile), JSON.stringify(extra), id)
  const changes = Object.fromEntries(changed.map(([key, value]) => [key, { before: current.profile[key], after: value }]))
  audit(db, identity, 'employee.edit', id, profile.name, { number: current.number, ...changes, ...(extras.length && { details: '已更新' }) })
  return employeeRecord(db, id)
}

function getImpact(db, id) {
  const row = db.prepare("SELECT revision,voided_at,number,json_extract(profile,'$.name') AS name FROM employees WHERE id=?").get(id)
  if (!row) throw new EmployeeChangeError(404, '未找到员工档案')
  const linked = Boolean(db.prepare('SELECT 1 FROM roster_links WHERE employee_id=?').get(id))
  const attendance = db.prepare('SELECT work_date,revision FROM attendance_records WHERE employee_id=? AND status IS NOT NULL ORDER BY work_date').all(id)
  const tasks = db.prepare('SELECT id,revision FROM tasks WHERE employee_id=? AND deleted_at IS NULL ORDER BY id').all(id)
  const documents = db.prepare('SELECT id,revision,category FROM documents WHERE employee_id=? AND voided_at IS NULL ORDER BY id').all(id)
  const proofs = documents.filter(doc => ['在职证明', '离职证明'].includes(doc.category)).length
  const impact = createHash('sha256').update(JSON.stringify([row, linked, attendance, tasks, documents])).digest('hex')
  return { ...row, source: linked ? 'feishu' : 'local', impact, counts: { attendance: attendance.length, tasks: tasks.length,
    documents: documents.length - proofs, proofs } }
}

/** Route manual edits and archive decisions with a matching preview and revision. */
export function employeeMutation(db, identity, reminders, method, suffix, body) {
  try {
    if (method === 'POST' && !suffix) {
      const { details = {}, ...fields } = body
      return transaction(db, () => {
        const result = insertEmployee(db, identity, fields, details ?? {})
        reminders.reconcile()
        return ok(employeeView(result, identity), 201)
      }, true)
    }
    const operation = /^\/([^/]+)\/(edit|archive-impact|void|restore)$/.exec(suffix)
    if (!operation || !identifier(operation[1])) return fail(404, '找不到员工档案操作')
    const [, id, kind] = operation
    if (kind === 'edit' && method === 'POST') return transaction(db, () => {
      const { revision, details = {}, ...fields } = body
      if (!int(revision, 1)) return fail(422, '员工档案版本无效')
      const result = updateEmployee(db, identity, id, revision, fields, details ?? {})
      if (result.revision !== revision) reminders.reconcile()
      return ok(employeeView(result, identity))
    }, true)
    if (!identity.actor.review_employee_imports) return reviewedArchive()
    if (kind === 'archive-impact' && method === 'GET') return transaction(db, () => ok(getImpact(db, id)))
    if (method !== 'POST' || !['void', 'restore'].includes(kind)) return fail(404, '找不到员工档案操作')
    if (!int(body.revision, 1) || !/^[a-f0-9]{64}$/.test(body.impact ?? '') ||
        !safeText(body.reason ?? '') || (body.reason?.trim().length ?? 0) > 160) return fail(422, '请核对档案版本和作废原因')
    const restore = kind === 'restore', reason = body.reason?.trim() ?? ''
    if (!restore && !reason) return fail(422, '请填写作废原因')
    return transaction(db, () => {
      const current = getImpact(db, id)
      if (current.revision !== body.revision || current.impact !== body.impact || Boolean(current.voided_at) !== restore) {
        return fail(409, '档案或关联记录已变化，请重新打开确认')
      }
      db.prepare('UPDATE employees SET voided_at=?,voided_by=?,void_reason=?,revision=revision+1 WHERE id=?')
        .run(...(restore ? [null, null, null] : [new Date().toISOString(), identity.actor.name, reason]), id)
      audit(db, identity, restore ? 'employee.restore' : 'employee.void', id, current.name, {
        number: current.number, ...(!restore && { reason }),
      })
      reminders.reconcile()
      return ok({ saved: true })
    }, true)
  } catch (error) { return employeeResult(error) }
}
