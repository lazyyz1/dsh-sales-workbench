/** Review and apply employee XLSX batches using the legacy encrypted plan format. */
import { randomUUID } from 'node:crypto'
import { employeeField, employeeRecord, EmployeeChangeError, employeeResult, insertEmployee, updateEmployee } from './employees.mjs'
import { detailFields, feishuDetailFields, profileFields, rosterColumns, rosterLabels, sensitiveFields } from './employee-fields.mjs'
import { blankRosterWorkbook, parseRosterWorkbook, rosterCell, rosterMime, writeRosterWorkbook } from './employee-workbook.mjs'
import { fileResult, uploadOf } from './files.mjs'
import { audit, fail, identifier, int, ok, transaction } from './shared.mjs'

const summaryFields = 'id,filename,status,submitted_by,submitted_at,reviewed_by,reviewed_at,review_note,counts'
const labelKeys = new Map(rosterColumns)
const actions = ['create', 'update', 'unchanged', 'invalid']
const pageSize = 20
const isoNow = () => new Date().toISOString()
const keyOf = value => String(value ?? '').trim().replace(/[A-Z]/g, ch => ch.toLowerCase())
const sameMatch = (item, person) => (item.employee_id ?? null) === (person?.id ?? null) && (item.revision ?? null) === (person?.revision ?? null)
const needReview = () => fail(403, '当前人事账号没有员工导入审核权限')
const summary = row => {
  const { plan, ...rest } = row
  return { ...rest, counts: JSON.parse(row.counts) }
}
const revisionOf = (plan, id) => plan[0]?.review_revision ?? id

function batchCounts(plan) {
  const counts = { create: 0, update: 0, unchanged: 0, invalid: 0 }
  for (const item of plan) counts[item.action]++
  return counts
}

function findBatch(db, id) {
  const row = db.prepare('SELECT ' + summaryFields + ',hr_decrypt(plan) AS plan FROM employee_imports WHERE id=? AND deleted_at IS NULL').get(id)
  if (!row) throw new EmployeeChangeError(404, '未找到员工导入批次')
  return row
}

function planRow(draft, current, duplicate) {
  const issues = { ...draft.cell_issues }
  const input = draft.values
  const number = String(input.number ?? '').trim(), name = String(input.name ?? current?.profile.name ?? '').trim()
  const before = current ? { ...current.profile, ...current.details } : {}
  const row = { line: draft.line, number: current?.number ?? number, name, employee_id: current?.id ?? null, revision: current?.revision ?? null }
  if (duplicate !== undefined) issues.number = '工号与第 ' + duplicate + ' 行重复'
  else if (current?.voided_at) issues.number = '该工号已有已作废档案，请先恢复或更正工号'
  if (!number && !issues.number) issues.number = '请填写工号'
  if (!name && !issues.name) issues.name = '请填写姓名'
  const values = {}
  for (const [field, raw] of Object.entries(input)) {
    if (!rosterLabels.has(field) || Object.hasOwn(issues, field)) continue
    try {
      values[field] = employeeField(field, raw)
      if (current?.linked && field !== 'number' && (profileFields.has(field) || feishuDetailFields.has(field)) &&
          values[field] !== (before[field] ?? '')) issues[field] = '此字段由飞书维护，请留空保留原值'
    } catch (error) {
      if (!(error instanceof EmployeeChangeError)) throw error
      issues[field] = error.message
    }
  }
  if (Object.keys(issues).length) return { ...row, action: 'invalid', changes: [], ...draft, issues }
  if (current) delete values.number
  const changed = rosterColumns.filter(([, field]) => Object.hasOwn(values, field) && values[field] !== (before[field] ?? ''))
  const changes = changed.map(([label, field]) => ({ label, before: before[field] ?? '', after: values[field] }))
  const keys = current ? changed.map(([, field]) => field) : Object.keys(values)
  const fields = Object.fromEntries(keys.filter(field => profileFields.has(field)).map(field => [field, values[field]]))
  const details = Object.fromEntries(keys.filter(field => !profileFields.has(field)).map(field => [field, values[field]]))
  return { ...row, action: current ? changed.length ? 'update' : 'unchanged' : 'create', fields, details, changes }
}

function draftsToPlan(db, drafts) {
  const byNumber = new Map(), existing = new Map()
  for (const draft of drafts) {
    const key = keyOf(draft.values.number)
    if (!key) continue
    const lines = byNumber.get(key) ?? []
    lines.push(draft.line)
    byNumber.set(key, lines)
  }
  return drafts.map(draft => {
    const key = keyOf(draft.values.number)
    if (key && !existing.has(key)) existing.set(key, employeeRecord(db, draft.values.number, true))
    return planRow(draft, existing.get(key), byNumber.get(key)?.find(line => line !== draft.line))
  })
}

const download = (file, name) => fileResult(file, name, rosterMime)

function exportRoster(db, identity, protectedFields, purpose) {
  return transaction(db, () => {
    const rows = db.prepare('SELECT number,profile,hr_decrypt(details) AS details FROM employees WHERE voided_at IS NULL ORDER BY number COLLATE NOCASE').all()
    const values = rows.map(row => {
      const fields = { ...JSON.parse(row.details), ...JSON.parse(row.profile), number: row.number }
      return Object.fromEntries(rosterColumns.filter(([, key]) => protectedFields || !sensitiveFields.has(key)).map(([, key]) => [key, fields[key]]))
    })
    let workbook
    try { workbook = writeRosterWorkbook(values) }
    catch (error) { return fail(422, '无法生成员工工作簿，请检查现有字段和导出行数') }
    audit(db, identity, protectedFields ? 'employee.export_sensitive' : 'employee.export', 'employee-roster', '员工档案导出',
      { classification: protectedFields ? '含敏感字段' : '已隐藏敏感字段', rows: values.length, ...(purpose && { purpose }) })
    return download(workbook, protectedFields ? '员工档案导出-含敏感字段.xlsx' : '员工档案导出.xlsx')
  }, true)
}

const sampleValues = {
  name: '模拟员工甲', number: 'SAMPLE-HR-01', gender: '保密', mobile: '00000000001', department: '演示部门', job: '模拟岗位',
  manager: '模拟主管', employment_type: '正式', education_level: '本科', degree: '学士', emergency_relation: '朋友',
  conversion_status: '已转正', contract_type: '固定期限劳动合同', bank_number: '000000000000001', identity_number: 'SAMPLE-ID-01',
}
const sample = () => Object.fromEntries(rosterColumns.map(([, key]) => [key, sampleValues[key] ??
  (/(?:^|_)(?:date|start|end)$/.test(key) ? '2024-03-18' : /months|sign_count/.test(key) ? 1 : '模拟资料')]))

function visibleRow(item, identity) {
  const readable = field => identity.actor.view_sensitive || !sensitiveFields.has(field)
  const all = item.changes ?? []
  const changes = all.flatMap(change => {
    const field = labelKeys.get(change.label)
    return field && readable(field) ? [{ ...change, field }] : []
  })
  const issueEntries = Object.entries(item.issues ?? {})
  const issues = issueEntries.flatMap(([field, reason]) => rosterLabels.has(field) && readable(field)
    ? [{ field, label: rosterLabels.get(field), reason, value: String(item.invalid_values?.[field] ?? item.values?.[field] ?? '').slice(0, 1000) }] : [])
  return { line: item.line, number: item.number, name: item.name, action: item.action, changes, issues,
    restricted_changes: all.length + issueEntries.length - changes.length - issues.length }
}

function detailBatch(db, identity, id, page) {
  if (!int(page, 1, 5000)) return fail(422, '请核对页码')
  const row = findBatch(db, id), plan = JSON.parse(row.plan)
  const visible = [...plan].sort((a, b) => Number(b.action === 'invalid') - Number(a.action === 'invalid'))
  const offset = (page - 1) * pageSize
  const editable = row.status === 'pending' && identity.actor.review_employee_imports
    ? rosterColumns.filter(([, key]) => key !== 'number' && (identity.actor.view_sensitive || !sensitiveFields.has(key))) : []
  return ok({ ...summary(row), rows: visible.slice(offset, offset + pageSize).map(item => visibleRow(item, identity)),
    total: plan.length, page_size: pageSize, revision: revisionOf(plan, id), editable_fields: editable.map(([label, key]) => ({ key, label })),
    feishu_count: plan.filter(item => item.created_employee_id).length })
}

function validState(plan, row, requested) {
  if (row.status !== 'pending' || requested !== revisionOf(plan, row.id)) throw new EmployeeChangeError(409, '审核单已更新，请重新核对')
}

function draftOf(entry) {
  const values = entry.action === 'invalid' ? entry.values :
    Object.fromEntries(Object.entries({ ...entry.fields, ...entry.details, number: entry.number }).filter(([key, value]) =>
      rosterLabels.has(key) && value != null && value !== ''))
  return { line: entry.line, values: { ...values }, cell_issues: { ...entry.cell_issues }, invalid_values: { ...entry.invalid_values } }
}

function reviseBatch(db, identity, id, line, form) {
  if (!rosterLabels.has(form.field) || typeof form.value !== 'string' || form.value.length > 1000) return fail(422, '请核对要修正的字段')
  if (sensitiveFields.has(form.field) && !identity.actor.view_sensitive) return needReview()
  return transaction(db, () => {
    const row = findBatch(db, id), plan = JSON.parse(row.plan)
    validState(plan, row, form.revision)
    const position = plan.findIndex(item => item.line === line)
    if (position < 0) return fail(404, '未找到导入行')
    const current = plan[position]
    if (form.field === 'number' && !current.issues?.number) return fail(422, '已核对的工号用于匹配，不能在这里变更')
    const source = draftOf(current)
    try {
      if (form.value.trim()) source.values[form.field] = rosterCell(form.field, form.value)
      else delete source.values[form.field]
    } catch (error) { return fail(422, error.message) }
    delete source.cell_issues[form.field]
    delete source.invalid_values[form.field]
    const prior = keyOf(current.number), next = keyOf(source.values.number), numberChanged = prior !== next
    const affected = plan.map((entry, index) => ({ entry, index })).filter(({ entry, index }) =>
      index === position || numberChanged && [prior, next].filter(Boolean).includes(keyOf(entry.number)))
    const replacements = draftsToPlan(db, affected.map(({ entry, index }) => index === position ? source : draftOf(entry)))
    for (const [{ entry, index }, replacement] of affected.map((entry, offset) => [entry, replacements[offset]])) {
      if ((index !== position || !numberChanged) && (entry.employee_id !== replacement.employee_id || entry.revision !== replacement.revision)) {
        return fail(409, '员工档案已变化，请重新上传生成审核单')
      }
      if (index === position && replacement.action === 'invalid' && (replacement.issues[form.field] || current.action !== 'invalid')) {
        return fail(422, replacement.issues[form.field] ?? '该行仍有无效字段')
      }
    }
    for (const [offset, item] of affected.entries()) plan[item.index] = replacements[offset]
    plan[0].review_revision = randomUUID().replaceAll('-', '')
    db.prepare('UPDATE employee_imports SET counts=?,plan=hr_encrypt(?) WHERE id=?')
      .run(JSON.stringify(batchCounts(plan)), JSON.stringify(plan), id)
    audit(db, identity, 'employee_import.edit', id, '修正员工导入记录', { line, field: form.field })
    return ok({ saved: true })
  }, true)
}

function finishBatch(db, identity, reminders, id, form) {
  if (!['approved', 'rejected'].includes(form.decision) || typeof (form.note ?? '') !== 'string' ||
      (form.note ?? '').length > 160 || form.skip_invalid !== undefined && typeof form.skip_invalid !== 'boolean') return fail(422, '请核对审核意见')
  return transaction(db, () => {
    const row = findBatch(db, id)
    if (row.status === form.decision) return ok(summary(row))
    const plan = JSON.parse(row.plan)
    validState(plan, row, form.revision)
    if (form.decision === 'approved') {
      const invalid = plan.filter(item => item.action === 'invalid').length
      if (!plan.length || invalid === plan.length) return fail(422, '没有通过校验的行')
      if (invalid && form.skip_invalid !== true) return fail(422, '请先修正或明确选择跳过错误行')
      for (const item of plan) {
        if (item.action === 'invalid' || item.action === 'unchanged') continue
        if (!actions.includes(item.action)) throw new EmployeeChangeError(409, '请重新上传此旧批次')
        if (!item.fields || !item.details) throw new EmployeeChangeError(409, '此旧批次资料不足，请重新上传')
        const current = employeeRecord(db, item.number, true)
        if (!sameMatch(item, current)) throw new EmployeeChangeError(409, '第 ' + item.line + ' 行员工档案已变化，请重新上传')
        try {
          if (item.action === 'create') item.created_employee_id = insertEmployee(db, identity, item.fields, item.details).id
          else updateEmployee(db, identity, item.employee_id, item.revision, item.fields, item.details)
        } catch (error) {
          if (!(error instanceof EmployeeChangeError)) throw error
          throw new EmployeeChangeError(error.status === 403 ? 403 : 409, '第 ' + item.line + ' 行：' + error.message)
        }
      }
      reminders.reconcile()
    }
    const note = (form.note ?? '').trim()
    db.prepare('UPDATE employee_imports SET status=?,reviewed_by=?,reviewed_at=?,review_note=?,plan=hr_encrypt(?) WHERE id=?')
      .run(form.decision, identity.actor.name, isoNow(), note, JSON.stringify(plan), id)
    audit(db, identity, 'employee_import.' + form.decision, id, '审核员工导入', { ...batchCounts(plan), ...(note && { reason: note }) })
    return ok(summary(findBatch(db, id)))
  }, true)
}

async function stage(db, identity, form) {
  const uploaded = await uploadOf(form, 'file', ['xlsx'])
  if (uploaded.status) return uploaded
  let drafts
  try { drafts = parseRosterWorkbook(uploaded.file) }
  catch (error) { return fail(422, '无法读取员工 Excel：' + error.message) }
  if (!identity.active()) return fail(401, '请重新登录')
  return transaction(db, () => ok(savePlan(db, identity, uploaded.title, draftsToPlan(db, drafts)), 201), true)
}

function savePlan(db, identity, title, plan) {
  const id = randomUUID().replaceAll('-', ''), counts = batchCounts(plan)
  db.prepare("INSERT INTO employee_imports(id,filename,status,submitted_by,submitted_at,counts,plan) VALUES(?,?,'pending',?,?,?,hr_encrypt(?))")
    .run(id, title, identity.actor.name, isoNow(), JSON.stringify(counts), JSON.stringify(plan))
  audit(db, identity, 'employee_import.submit', id, '提交员工导入', counts)
  return summary(findBatch(db, id))
}

/** Prepare a ledger page as updates to confirmed employee numbers in the existing review queue. */
export function stageLedger(db, identity, employeeRows, currentSource) {
  if (!identity.actor.review_employee_imports) return needReview()
  if (!identity.active()) return fail(401, '请重新登录')
  return transaction(db, () => {
    if (!currentSource()) return fail(409, '飞书台账关联已变化，请刷新后重试')
    const drafts = employeeRows.map((values, index) => {
      const normalized = {}, cell_issues = {}
      for (const [key, value] of Object.entries(values)) {
        if (value == null || value === '') continue
        try {
          const field = rosterLabels.has(key) && !sensitiveFields.has(key) &&
            (key === 'number' || !profileFields.has(key))
          if (!field || key === 'number' && typeof value !== 'string') throw new Error('字段不在台账导入范围内')
          // Base date cells carry UNIX milliseconds.
          const input = detailFields.get(key)?.input === 'date' && typeof value === 'number'
            ? new Date(value).toISOString().slice(0, 10) : value
          normalized[key] = rosterCell(key, input)
        } catch (error) { cell_issues[key] = '值或格式需要核对' }
      }
      return { line: index + 1, values: normalized, cell_issues, invalid_values: {} }
    })
    const plan = draftsToPlan(db, drafts)
    const blocked = plan.find(item => !item.employee_id || item.action === 'invalid')
    if (blocked) return fail(422, '第 ' + blocked.line + ' 行工号或补充资料需要核对')
    const changes = plan.filter(item => item.action === 'update')
    return ok({ batch_id: changes.length ? savePlan(db, identity, '飞书员工台账', changes).id : null, changes: changes.length })
  }, true)
}

/** Route workbook exports, staged imports and review decisions. */
export function createEmployeeImports(db, reminders, directory) {
  return async function handle(identity, method, suffix, query, body) {
    try {
      if (method === 'GET' && suffix === '/excel/template') return download(blankRosterWorkbook(), '批量修改员工信息.xlsx')
      if (method === 'GET' && suffix === '/excel/sample') return download(writeRosterWorkbook([sample()]), '员工档案全字段模拟样表.xlsx')
      if (method === 'GET' && suffix === '/excel/export') return exportRoster(db, identity, false, '')
      if (method === 'POST' && suffix === '/excel/export-sensitive') {
        if (!identity.actor.export_sensitive) return fail(403, '当前账号没有敏感字段导出权限')
        if (body.confirmed !== true || typeof (body.purpose ?? '') !== 'string' || (body.purpose ?? '').length > 160) {
          return fail(422, '请确认敏感导出并核对用途')
        }
        return exportRoster(db, identity, true, (body.purpose ?? '').trim())
      }
      if (method === 'GET' && suffix === '/imports') {
        const items = db.prepare('SELECT ' + summaryFields + ' FROM employee_imports WHERE deleted_at IS NULL ORDER BY submitted_at DESC,id DESC').all()
        return ok({ items: items.map(summary), feishu_available: directory.configured })
      }
      if (method === 'POST' && suffix === '/imports') return await stage(db, identity, body)
      if (method === 'POST' && suffix === '/imports/delete') {
        if (!identity.actor.review_employee_imports) return needReview()
        if (!Array.isArray(body.ids) || !int(body.ids.length, 1, 400) || !body.ids.every(identifier)) return fail(422, '请选择要移除的导入批次')
        return transaction(db, () => {
          let deleted = 0
          for (const id of new Set(body.ids)) {
            const change = db.prepare('UPDATE employee_imports SET deleted_at=? WHERE id=? AND deleted_at IS NULL').run(isoNow(), id)
            if (!change.changes) continue
            deleted++
            audit(db, identity, 'employee_import.delete', id, '移除员工导入记录', {})
          }
          return ok({ deleted })
        }, true)
      }
      const match = /^\/imports\/([A-Za-z0-9_-]{1,128})(?:\/(review|rows\/(\d+)\/edit))?$/.exec(suffix)
      if (!match) return fail(404, '找不到员工导入操作')
      const [, id, action, line] = match
      if (method === 'GET' && !action) return detailBatch(db, identity, id, Number(query.get('page') ?? 1))
      if (method !== 'POST' || !action) return fail(404, '找不到员工导入操作')
      if (!identity.actor.review_employee_imports) return needReview()
      return action === 'review' ? finishBatch(db, identity, reminders, id, body) : reviseBatch(db, identity, id, Number(line), body)
    } catch (error) { return employeeResult(error) }
  }
}
