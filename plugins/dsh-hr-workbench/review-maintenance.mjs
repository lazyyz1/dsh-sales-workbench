/** Review precise employee, document, task and attendance maintenance operations. */
import { randomUUID } from 'node:crypto'
import { labels, reviewedWrites } from './attendance.mjs'
import { canReadDocument, changeDocument } from './documents.mjs'
import { audit, fail, identifier, jsonObject, today, validDay } from './shared.mjs'
import { writeTask } from './tasks.mjs'

const employeeFields = new Set(['workplace_seat', 'extension', 'job_level'])
const taskOps = new Set(['task_add', 'task_edit', 'task_complete', 'task_reopen', 'task_delete'])
const attendanceOps = new Set(['attendance_add', 'attendance_edit', 'attendance_clear'])
const clean = (value, max = 240) => typeof value === 'string' && value.trim().length <= max && !/[\u0000-\u001f]/.test(value) ? value.trim() : null
const change = (key, before, after, edit = null) => ({ key, before, after, edit })
const staff = (db, n) => db.prepare("SELECT id,number,revision,profile,hr_decrypt(details) AS details FROM employees WHERE number=? COLLATE NOCASE AND voided_at IS NULL").get(n)
const operationError = () => fail(422, '请核对操作、目标和需要修改的字段')
const basic = (operation, title, changes, target, employee = null, category = null) =>
  ({ native: true, operation, title, changes, target, employee, category })

export function prepareMaintenance(db, identity, input) {
  const { operation, target_id, employee_number } = input
  let draft
  if (operation === 'employee_edit') {
    if (!employeeFields.has(input.field) || clean(input.value) === null || !clean(employee_number, 40)) return operationError()
    const row = staff(db, employee_number)
    if (!row) return fail(404, '未找到当前员工档案')
    const { name } = JSON.parse(row.profile)
    const before = JSON.parse(row.details)[input.field] ?? ''
    if (before === clean(input.value)) return fail(422, '字段值没有变化')
    draft = basic(operation, name, [change(input.field, before, clean(input.value), 'value')],
      { id: row.id, revision: row.revision, field: input.field, value: clean(input.value) }, name)
  } else if (operation === 'file_void' || operation === 'file_restore') {
    if (!identifier(target_id) || operation === 'file_void' && (!clean(input.reason, 160))) return operationError()
    const original = db.prepare("SELECT d.*,json_extract(e.profile,'$.name') AS employee FROM documents d LEFT JOIN employees e ON e.id=d.employee_id WHERE d.id=?").get(target_id)
    const restore = operation === 'file_restore'
    if (!original || Boolean(original.voided_at) !== restore) return fail(404, '未找到该状态的资料')
    if (!canReadDocument(identity, original.category, original.sensitive) || !original.employee_id && !identity.actor.maintain_templates) return fail(403, '无权管理此资料')
    const changes = [change('status', restore ? 'voided' : 'active', restore ? 'active' : 'voided')]
    if (!restore) changes.push(change('reason', null, clean(input.reason, 160), 'reason'))
    draft = basic(operation, original.title, changes, { id: original.id, revision: original.revision, reason: input.reason }, original.employee, original.category)
  } else if (taskOps.has(operation)) {
    const add = operation === 'task_add'
    let row
    if (!add) {
      if (identifier(target_id)) row = db.prepare("SELECT * FROM tasks WHERE id=? AND reminder_kind IS NULL AND deleted_at IS NULL").get(target_id)
      else if (clean(input.task_title, 100)) {
        const rows = db.prepare('SELECT * FROM tasks WHERE title=? AND reminder_kind IS NULL AND deleted_at IS NULL LIMIT 2').all(input.task_title.trim())
        if (rows.length === 1) row = rows[0]
      }
      if (!row) return fail(404, '未找到可唯一定位的手工待办')
      if (row.completed_at ? operation !== 'task_reopen' && operation !== 'task_delete' : operation === 'task_reopen') return fail(409, '当前待办状态不能执行此操作')
    }
    const title = input.new_title !== undefined ? clean(input.new_title, 100) : row?.title
    const due_date = input.due_date ?? row?.due_date
    const due_time = input.due_time === undefined ? row?.due_time ?? null : input.due_time || null
    if ((add || operation === 'task_edit') && (!title || !validDay(due_date) || due_time !== null && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(due_time))) return operationError()
    const owner_id = row?.owner_id ?? identity.actor.id
    const employee = employee_number ? staff(db, employee_number) : null
    if (employee_number && !employee) return fail(404, '未找到关联员工档案')
    const args = { title, owner_id, due_date, due_time, employee_id: employee?.id ?? row?.employee_id ?? null, revision: row?.revision }
    if (add) args.id = randomUUID()
    const changes = add || operation === 'task_edit' ? [
      change('title', row?.title ?? null, title, 'new_title'), change('due_date', row?.due_date ?? null, due_date, 'due_date'),
      change('due_time', row?.due_time ?? null, due_time, 'due_time'),
    ] : [change('status', row.completed_at ? 'completed' : 'pending', operation === 'task_complete' ? 'completed' : operation === 'task_reopen' ? 'pending' : 'deleted')]
    draft = basic(operation, title ?? row.title, changes, { id: row?.id ?? null, args })
  } else if (attendanceOps.has(operation)) {
    if (!identity.actor.manage_attendance || !clean(employee_number, 40) || !validDay(input.work_date) || input.work_date > today() ||
        operation !== 'attendance_clear' && !Object.hasOwn(labels, input.status)) return operationError()
    const row = staff(db, employee_number)
    if (!row) return fail(404, '未找到员工档案')
    const current = db.prepare('SELECT status,late,early_leave,revision FROM attendance_records WHERE employee_id=? AND work_date=?').get(row.id, input.work_date)
    if (operation === 'attendance_add' ? current?.status : !current?.status) return fail(409, '考勤登记状态已变化')
    const next = operation === 'attendance_clear' ? null : input.status
    const args = { employee_id: row.id, work_date: input.work_date, expected_revision: current?.revision ?? 0, status: next,
      late: next === 'present' && input.late === true, early_leave: next === 'present' && input.early_leave === true }
    const { name } = JSON.parse(row.profile)
    draft = basic(operation, name + ' ' + input.work_date, [change('status', current?.status ?? 'unregistered', next ?? 'unregistered'),
      change('attendance_late', current?.late ? 'yes' : 'no', args.late ? 'yes' : 'no'),
      change('attendance_early', current?.early_leave ? 'yes' : 'no', args.early_leave ? 'yes' : 'no')], { args }, name)
  } else return operationError()
  return { draft, origin: input }
}

export function reviseMaintenance(db, identity, draft, origin, form) {
  const fields = form?.changes
  if (!jsonObject(fields) || Object.keys(fields).some(field => !draft.changes.some(item => item.edit === field))) return operationError()
  const check = prepareMaintenance(db, identity, { ...origin, ...fields })
  if (check.status) return check
  if (draft.target.revision !== check.draft.target.revision || draft.target.id !== check.draft.target.id ||
      draft.target.args?.revision !== check.draft.target.args?.revision) return fail(409, '审核对象已变化')
  return { updated: check.draft }
}

export function applyMaintenance(db, identity, draft, body) {
  if (body.acknowledged !== true) return fail(422, '请先核对并确认人事变更')
  const { operation, target } = draft
  let result
  if (operation === 'employee_edit') {
    const row = db.prepare('SELECT revision,hr_decrypt(details) AS details FROM employees WHERE id=? AND voided_at IS NULL').get(target.id)
    if (!row || row.revision !== target.revision) return fail(409, '员工档案已更新')
    const details = JSON.parse(row.details)
    if (target.value) details[target.field] = target.value
    else delete details[target.field]
    db.prepare('UPDATE employees SET details=hr_encrypt(?),revision=revision+1,managed_locally=1 WHERE id=?').run(JSON.stringify(details), target.id)
    audit(db, identity, 'employee.edit', target.id, draft.title, { fields: [target.field] })
  } else if (operation.startsWith('file_')) {
    result = changeDocument(db, identity, target.id, operation.slice(5), target)
  } else if (taskOps.has(operation)) {
    if (target.id && db.prepare('SELECT revision FROM tasks WHERE id=? AND deleted_at IS NULL').get(target.id)?.revision !== target.args.revision) {
      return fail(409, '待办记录已更新')
    }
    result = writeTask(db, operation === 'task_add' ? '' : '/' + target.id + '/' + operation.slice(5), target.args, identity)
  } else {
    result = reviewedWrites(db, today(), identity, { source: 'review', rows: [target.args] }, true)
  }
  if (result?.status >= 400) return result
  return { completed: { count: 1, maintenance: { operation, title: draft.title, href: '/hr-workbench' } } }
}
