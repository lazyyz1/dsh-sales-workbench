/** Employee materials and office archives on the existing encrypted SQLite database. */
import { createHash, randomUUID } from 'node:crypto'
import { fileKind, fileResult, safeInline, uploadOf } from './files.mjs'
import { imagePdf } from './image-pdf.mjs'
import { audit, fail, int, ok, people, transaction } from './shared.mjs'

export const officeCategories = ['制度与流程', '办公指南', '办公表单', '参考资料']
export const employeeCategories = ['签收回执', '入职材料', '在职材料', '离职交接', '其他', '合同与协议',
  '个人填写资料', '个人附件', '在职证明', '离职证明', '受限入职材料']
const columns = 'id,employee_id,title,category,source,mime_type,saved_by,saved_at,revision,voided_at,sensitive'
const sizeQuery = 'SELECT length(hr_decrypt(contents)) AS size FROM documents WHERE id=?'
const active = (db, id) => db.prepare('SELECT 1 FROM employees WHERE id=? AND voided_at IS NULL').get(id)

export function canReadDocument(identity, category, sensitive) {
  return Boolean(identity.actor.view_sensitive || !sensitive && !category.includes('合同') && category !== '受限入职材料')
}

function visible(identity, row) {
  return canReadDocument(identity, row.category, row.sensitive) && (!row.voided_at ||
    identity.actor.review_employee_imports && (row.employee_id || identity.actor.maintain_templates))
}

function view(row, size) {
  const pdf = row.mime_type === 'application/pdf'
  const file_url = row.employee_id ? '/api/employees/' + row.employee_id + '/materials/' + row.id + (pdf ? '/pdf' : '/file')
    : '/api/workbench/library/office/' + row.id + '/file'
  const { id, title, category, source, saved_at, saved_by, revision } = row
  return { id, title, category, source, saved_at, saved_by, revision, size, file_url, pdf_url: pdf && row.employee_id ? file_url : null,
    kind: fileKind(row.mime_type), previewable: safeInline.has(row.mime_type) }
}

export function archiveFile(db, identity, draft, action = 'file.upload', details = {}) {
  const { title, category, mimeType, file, employeeId = null, source = '办公资料', sensitive = false } = draft
  if (employeeId && !active(db, employeeId)) return fail(404, '未找到对应员工档案')
  if (!canReadDocument(identity, category, sensitive)) return fail(403, '当前账号无权管理该分类资料')
  const scope = (employeeId ? 'employee\0' + employeeId : 'office\0' + title) + (sensitive ? '\0sensitive' : '')
  const key = createHash('sha256').update(scope + '\0').update(file).digest('hex')
  const existing = db.prepare('SELECT ' + columns + ' FROM documents WHERE dedupe_key=? AND voided_at IS NULL').get(key)
  if (existing) return visible(identity, existing) ? { document: view(existing, file.byteLength), duplicate: true }
    : fail(403, '当前账号无权管理原有资料')
  const id = randomUUID().replaceAll('-', ''), now = new Date().toISOString()
  db.prepare('INSERT INTO documents(id,employee_id,dedupe_key,title,category,source,mime_type,saved_by,saved_at,contents,sensitive) ' +
    'VALUES(?,?,?,?,?,?,?,?,?,hr_encrypt(?),?)').run(id, employeeId, key, title, category, source, mimeType, identity.actor.name, now, file, Number(sensitive))
  audit(db, identity, action, id, title, { category, employee_id: employeeId, ...details })
  return { document: view({ id, employee_id: employeeId, title, category, source, mime_type: mimeType,
    saved_by: identity.actor.name, saved_at: now, revision: 1 }, file.byteLength), duplicate: false }
}

function library(db, identity, query) {
  const text = (query.get('q') ?? '').trim().toLowerCase(), category = query.get('category') ?? ''
  const employee = query.get('employee_id') ?? '', section = query.get('section')
  const archived = query.get('archived') === 'true'
  const page = query.has('page') ? Number(query.get('page')) : null
  if (text.length > 150 || category.length > 150 || employee.length > 100 || section && !['employee', 'office'].includes(section) ||
      page !== null && !int(page, 1)) return fail(422, '请核对资料筛选条件')
  if (archived && !identity.actor.review_employee_imports) return fail(403, '当前账号无权查看已作废资料')
  const staff = people(db), byId = new Map(staff.map(row => [row.id, row]))
  const rows = db.prepare('SELECT ' + columns + ' FROM documents d WHERE d.employee_id IS NULL OR EXISTS (' +
    'SELECT 1 FROM employees e WHERE e.id=d.employee_id AND e.voided_at IS NULL) ORDER BY saved_at DESC,id DESC').all()
    .filter(row => visible(identity, row))
  const isEmployee = row => Boolean(row.employee_id)
  const tab_counts = { employee: 0, office: 0, archived: 0 }
  for (const row of rows) tab_counts[row.voided_at ? 'archived' : isEmployee(row) ? 'employee' : 'office']++
  const scoped = rows.filter(row => Boolean(row.voided_at) === archived)
  const counts = { employee: scoped.filter(isEmployee).length, office: scoped.filter(row => !isEmployee(row)).length }
  const selected = scoped.filter(row => !section || isEmployee(row) === (section === 'employee'))
  const categories = [...new Set(selected.map(row => row.category))].sort()
  const matching = selected.filter(row => (!category || row.category === category) && (!employee || row.employee_id === employee) &&
    (!text || [row.title, row.category, byId.get(row.employee_id)?.name, byId.get(row.employee_id)?.number]
      .some(value => value?.toLowerCase().includes(text))))
  const pages = Math.max(1, Math.ceil(matching.length / 20)), current = Math.min(page ?? 1, pages)
  const length = db.prepare(sizeQuery)
  const items = (page === null ? matching : matching.slice((current - 1) * 20, current * 20)).map(row => {
    const owner = byId.get(row.employee_id)
    return { ...view(row, length.get(row.id).size), can_manage: Boolean(owner || identity.actor.maintain_templates),
      ...(owner && { employee_id: owner.id, employee_name: owner.name, employee_number: owner.number }) }
  })
  return ok({ items, office_categories: officeCategories, incomplete: false, counts, tab_counts,
    ...(page !== null && { total: matching.length, categories, page: current, pages, employee_categories: employeeCategories,
      employees: staff.map(({ id, name, number }) => ({ id, name, number })) }) })
}

function readFile(db, identity, employee, id, suffix, params) {
  if (employee && !active(db, employee)) return fail(404, '未找到对应员工档案')
  const row = db.prepare('SELECT ' + columns + ' FROM documents WHERE id=? AND employee_id IS ? AND voided_at IS NULL').get(id, employee)
  if (!row || !visible(identity, row) || suffix === 'pdf' && row.mime_type !== 'application/pdf') return fail(404, '找不到相应资料')
  const file = Buffer.from(db.prepare('SELECT hr_decrypt(contents) AS data FROM documents WHERE id=?').get(id).data)
  if (params.get('preview_image') === 'true' && ['image/png', 'image/jpeg'].includes(row.mime_type)) {
    return imagePdf(file, row.mime_type, row.title)
  }
  const inline = safeInline.has(row.mime_type) && params.get('download') !== 'true'
  return fileResult(file, row.title, row.mime_type, inline)
}

export function changeDocument(db, identity, id, action, body) {
  if (!int(body.revision, 1)) return fail(422, '资料版本无效')
  const archived = action === 'restore' || action === 'delete'
  const row = db.prepare('SELECT ' + columns + ',dedupe_key FROM documents WHERE id=? AND (voided_at IS NOT NULL)=?').get(id, Number(archived))
  if (!row || row.employee_id && !active(db, row.employee_id)) return fail(404, '找不到相应资料')
  if (!visible(identity, row) || !row.employee_id && !identity.actor.maintain_templates) return fail(403, '当前账号无权管理该资料')
  if (row.revision !== body.revision) return fail(409, '这份资料已更新，请刷新资料库后重试')
  const details = { employee_id: row.employee_id, category: row.category }
  if (action === 'category') {
    if (!(row.employee_id ? employeeCategories : officeCategories).includes(body.category)) return fail(422, '请选择有效资料分类')
    if (!canReadDocument(identity, body.category, row.sensitive)) return fail(403, '当前账号不能归档此类资料')
    if (row.category === body.category) return { status: 204 }
    db.prepare('UPDATE documents SET category=?,revision=revision+1 WHERE id=?').run(body.category, id)
    details.category = { before: row.category, after: body.category }
  } else if (action === 'void') {
    if (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 160)) return fail(422, '作废原因过长')
    db.prepare('UPDATE documents SET voided_at=?,revision=revision+1 WHERE id=?').run(new Date().toISOString(), id)
    details.status = { before: '有效', after: '已作废' }
    if (body.reason?.trim()) details.reason = body.reason.trim()
  } else if (action === 'restore') {
    if (db.prepare('SELECT 1 FROM documents WHERE dedupe_key=? AND voided_at IS NULL').get(row.dedupe_key)) return fail(409, '已有同一份有效原件')
    db.prepare('UPDATE documents SET voided_at=NULL,revision=revision+1 WHERE id=?').run(id)
    details.status = { before: '已作废', after: '有效' }
  } else {
    db.prepare('DELETE FROM documents WHERE id=?').run(id)
    details.status = { before: '已作废', after: '已删除' }
  }
  audit(db, identity, 'file.' + action, id, row.title, details)
  return { status: 204 }
}

export async function documentsRoute(db, identity, method, path, query, body) {
  if (method === 'GET' && path === '/workbench/library') return transaction(db, () => library(db, identity, query))
  const change = /^\/workbench\/library\/documents\/([\w-]{1,128})\/(category|void|restore|delete)$/.exec(path)
  if (method === 'POST' && change) return transaction(db, () => changeDocument(db, identity, change[1], change[2], body), true)
  const office = /^\/workbench\/library\/office\/([\w-]{1,128})\/file$/.exec(path)
  if (method === 'GET' && office) return readFile(db, identity, null, office[1], 'file', query)
  const employee = /^\/employees\/([\w-]{1,128})\/materials(?:\/(validate|([\w-]{1,128})\/(file|pdf)))?$/.exec(path)
  if (employee && !active(db, employee[1])) return fail(404, '未找到对应员工档案')
  if (method === 'GET' && employee?.[3]) return readFile(db, identity, employee[1], employee[3], employee[4], query)
  if (method === 'GET' && employee && !employee[2]) return transaction(db, () => {
    const length = db.prepare(sizeQuery)
    const rows = db.prepare('SELECT ' + columns + " FROM documents WHERE employee_id=? AND voided_at IS NULL AND source<>'档案原件' ORDER BY saved_at DESC,id DESC")
      .all(employee[1]).filter(row => visible(identity, row))
    return ok(rows.map(row => view(row, length.get(row.id).size)))
  })
  const officeUpload = path === '/workbench/library/office'
  if (method !== 'POST' || !officeUpload && !employee || employee?.[3]) return fail(404, '找不到此操作')
  if (officeUpload && !identity.actor.maintain_templates) return fail(403, '仅资料维护人可上传办公资料')
  const uploaded = await uploadOf(body, employee ? 'pdf' : 'file')
  if (uploaded.status) return uploaded
  if (!identity.active()) return fail(401, '请重新登录')
  if (employee?.[2] === 'validate') return ok({ valid: true })
  const category = body.get('category')
  if (!(employee ? employeeCategories : officeCategories).includes(category)) return fail(422, '请选择有效的资料分类')
  return transaction(db, () => {
    const result = archiveFile(db, identity, { ...uploaded, category, employeeId: employee?.[1] ?? null,
      ...(employee && { source: '补充归档' }) })
    if (result.status) return result
    return ok({ [employee ? 'material' : 'item']: result.document, duplicate: result.duplicate }, result.duplicate && employee ? 200 : 201)
  }, true)
}
