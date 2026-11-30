/** Build and commit an individually reviewed Word document. */
import { randomUUID } from 'node:crypto'
import { archiveFile, canReadDocument, employeeCategories } from './documents.mjs'
import { detailFields, sensitiveFields } from './employee-fields.mjs'
import { digest, fileLimit, fileResult, mime } from './files.mjs'
import { audit, fail, identifier, jsonObject, ok, validDay } from './shared.mjs'
import { readTemplate } from './templates.mjs'
import { fillWord, inspectWord, refillLegacyWord, withoutImages } from './word.mjs'

const employmentFacts = { 姓名: 'name', 工号: 'number', 部门: 'department', 岗位: 'job', 入职日期: 'hire_date',
  最后工作日: 'last_day', 离职日期: 'last_day', 在职状态: 'status' }
const sources = { 入职: '入职材料', 离职: '离职交接', 日常证明: '在职材料', 合同协议: '合同与协议' }
const safeTitle = value => value.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, '-').slice(0, 125)
const formats = ['text', 'date', 'amount']
const wordFacts = { ...Object.fromEntries([...detailFields.values()].map(field => [field.label, field.key])), ...employmentFacts,
  '姓名（中文）': 'name', 签约主体: 'contract_company', 合同开始日期: 'contract_start', 合同到期日期: 'contract_end',
  通讯地址: 'home_address', 报到时间: 'hire_date', 直属汇报人: 'manager', 试用期: 'probation_months' }

function lookupEmployee(db, number) {
  return db.prepare('SELECT id,number,revision,profile FROM employees WHERE number=? COLLATE NOCASE AND voided_at IS NULL').get(number)
}

function sanitize(values, fields) {
  if (!jsonObject(values) || Object.keys(values).length > 100) return null
  for (const [key, value] of Object.entries(values)) {
    const field = fields.find(field => field.key === key)
    if (!field || field.locked || typeof value !== 'string' || value.length > 1000 || /[\u0000-\u001f]/.test(value)) return null
    if (value.trim() && (field.format === 'date' && !validDay(value.trim()) || field.format === 'amount' && !/^\d{1,12}(?:\.\d{1,2})?$/.test(value.trim()))) return null
  }
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]))
}

function current(db, draft) {
  const row = readTemplate(db, draft.template_id, null, true)
  if (!row || row.version !== draft.template_version || digest(row.file) !== draft.templateDigest) return null
  if (draft.employee_id && !db.prepare('SELECT 1 FROM employees WHERE id=? AND revision=? AND voided_at IS NULL')
    .get(draft.employee_id, draft.employee_revision)) return null
  return row
}

function rendered(row, draft) {
  const fills = Object.fromEntries(draft.fields.map(field => [field.key, field.value]))
  if (!Object.hasOwn(fills, '姓名') && draft.subject_name) fills.姓名 = draft.subject_name
  const result = fillWord(Buffer.from(row.file), fills, draft.fields.map(field => field.key))
  if (result.file.length > fileLimit) throw new Error('Word 文档超过大小限制')
  return result
}

export function prepareDocument(db, identity, input) {
  const { template_id, employee_number, subject_name, values = {}, category } = input
  if (!identifier(template_id) || employee_number !== undefined && (typeof employee_number !== 'string' || !employee_number.trim() || employee_number.length > 40) ||
      subject_name !== undefined && (typeof subject_name !== 'string' || subject_name.length > 120 || /[\u0000-\u001f]/.test(subject_name))) {
    return fail(422, '请核对模板、员工工号和文档姓名')
  }
  const template = readTemplate(db, template_id, null, true)
  const spec = template && db.prepare('SELECT fields,has_images FROM template_field_sets WHERE template_id=? AND version=?').get(template.id, template.version)
  if (!template || !spec || template.extension !== 'docx') return fail(409, '请先审核并发布可填充的 Word 模板')
  const employee = employee_number ? lookupEmployee(db, employee_number.trim()) : null
  if (employee_number && !employee) return fail(404, '未找到对应员工档案')
  const landing = category ?? sources[template.category] ?? '在职材料'
  if (!employeeCategories.includes(landing)) return fail(422, '请选择员工材料分类')
  const sensitive = landing.includes('合同') || JSON.parse(spec.fields).some(field => field.sensitive === true)
  if (!canReadDocument(identity, landing, sensitive)) return fail(403, '当前账号无权处理此类文档')
  const person = employee ? JSON.parse(employee.profile) : null
  const fields = JSON.parse(spec.fields).map(field => {
    const fact = employmentFacts[field.key]
    const value = person && fact ? String(person[fact] ?? '') : field.key === '姓名' ? subject_name?.trim() ?? '' : ''
    return { key: field.key, label: field.label ?? field.key, required: field.required !== false, sensitive: field.sensitive === true,
      format: formats.includes(field.format) ? field.format : 'text', locked: Boolean(person && fact && value),
      value, value_source: person && fact && value ? 'archive' : 'manual' }
  })
  const submitted = sanitize(values, fields)
  if (!submitted) return fail(422, '只可填写经审核的非锁定字段')
  for (const field of fields) if (Object.hasOwn(submitted, field.key)) {
    field.value = submitted[field.key]
    field.value_source = 'conversation'
  }
  const draft = { native: true, template_id, template_version: template.version, templateDigest: digest(template.file),
    title: template.title, category: landing, employee_id: employee?.id ?? null, employee_revision: employee?.revision ?? null,
    employee_name: person?.name ?? null, subject_name: person?.name ?? fields.find(field => field.key === '姓名')?.value ?? subject_name?.trim() ?? '',
    fields, has_images: Boolean(spec.has_images), include_images: Boolean(spec.has_images), sensitive }
  try { rendered(template, draft) } catch (error) { return fail(422, '模板字段与已审核清单不一致，请重新审核模板') }
  return { draft, origin: { ...input } }
}

/** Find published Word templates usable by the current actor. */
export function searchDocumentTemplates(db, identity, input) {
  const keyword = input.keyword?.trim().toLowerCase() ?? ''
  if (keyword.length > 100 || input.category?.length > 40) return fail(422, '请核对模板搜索条件')
  const rows = db.prepare('SELECT t.id,t.title,t.usage,t.category,f.fields,v.version FROM templates t JOIN template_versions v ' +
    'ON v.template_id=t.id LEFT JOIN template_field_sets f ON f.template_id=t.id AND f.version=v.version ' +
    "WHERE t.extension='docx' AND v.version=(SELECT MAX(n.version) FROM template_versions n WHERE n.template_id=t.id) ORDER BY t.title,t.id").all()
    .filter(row => (!input.category || input.category === row.category) && (!keyword || [row.title, row.usage].some(value => value?.toLowerCase().includes(keyword))) &&
      canReadDocument(identity, /合同|协议/u.test(row.title) ? '合同与协议' : sources[row.category] ?? row.category,
        Boolean(row.fields && JSON.parse(row.fields).some(field => field.sensitive))))
  return ok({ items: rows.slice(0, 20).map(({ fields, ...row }) => row), total: rows.length,
    href: '/?panel=hr-workbench&templates=1' })
}

/** Render an editable draft using the same published fields as a document review. */
export function renderDocumentDraft(db, identity, input, source) {
  let employeeNumber = input.employee_number
  if (input.subject_name !== undefined && (typeof input.subject_name !== 'string' || input.subject_name.length > 120 ||
      /[\u0000-\u001f]/u.test(input.subject_name))) return fail(422, '请核对文档姓名')
  if ([input.employee_name, employeeNumber, input.feishu_id].filter(Boolean).length > 1) return fail(422, '请只填写一个员工标识')
  if (input.feishu_id) {
    employeeNumber = source && db.prepare('SELECT e.number FROM employees e JOIN roster_links l ON l.employee_id=e.id ' +
      'WHERE l.source_key=? AND l.source_user_id=? AND e.voided_at IS NULL').get(source, input.feishu_id)?.number
    if (!employeeNumber) return fail(404, '未找到飞书身份对应的员工档案')
  }
  if (input.employee_name) {
    const rows = db.prepare("SELECT number FROM employees WHERE voided_at IS NULL AND json_extract(profile,'$.name')=? LIMIT 2")
      .all(input.employee_name)
    if (rows.length !== 1) return fail(rows.length ? 409 : 404, rows.length ? '同名，请使用员工工号' : '未找到对应员工档案')
    employeeNumber = rows[0].number
  }
  if (!identifier(input.template_id)) return fail(422, '请选择已发布的 Word 模板')
  const defaultTemplate = readTemplate(db, input.template_id, null, true)
  if (!defaultTemplate || defaultTemplate.extension !== 'docx') return fail(404, '未找到已发布的 Word 模板')
  const definition = db.prepare('SELECT fields FROM template_field_sets WHERE template_id=? AND version=?')
    .get(defaultTemplate.id, defaultTemplate.version)
  const provided = input.values ?? {}
  if (!jsonObject(provided)) return fail(422, '请核对草稿字段')
  if (definition && JSON.parse(definition.fields).some(field => field.sensitive && Object.hasOwn(provided, field.key))) {
    return fail(422, '敏感字段请通过工作台核对')
  }
  if (!definition) return renderLegacyDraft(db, identity, defaultTemplate, { ...input, employee_number: employeeNumber, values: provided })
  const prepared = prepareDocument(db, identity, { ...input, employee_number: employeeNumber })
  if (prepared.status) return prepared
  const { draft } = prepared
  const template = current(db, draft)
  if (!template) return fail(409, '模板或档案已变化，请重新生成')
  try {
    const renderedFile = rendered(template, draft).file
    const file = input.include_images === false && draft.has_images ? withoutImages(renderedFile) : renderedFile
    if (input.include_images === false) draft.include_images = false
    return { draft, file }
  } catch (error) {
    return fail(422, '无法生成当前 Word 草稿')
  }
}

function renderLegacyDraft(db, identity, template, input) {
  const employee = input.employee_number ? lookupEmployee(db, input.employee_number.trim()) : null
  if (input.employee_number && !employee) return fail(404, '未找到对应员工档案')
  const category = /合同|协议/u.test(template.title) ? '合同与协议' : sources[template.category] ?? '在职材料'
  if (!canReadDocument(identity, category, false)) return fail(403, '当前账号无权处理此类文档')
  const profile = employee ? JSON.parse(employee.profile) : {}
  const details = employee ? JSON.parse(db.prepare('SELECT hr_decrypt(details) AS details FROM employees WHERE id=?').get(employee.id).details) : {}
  try {
    const info = inspectWord(template.file)
    if (info.paragraphs.some(row => /^\s*(?:姓名|乙方姓名|乙方|身份证号码|证件号|手机号码|个人邮箱|家庭住址|住址|银行卡号)\s*[：:]\s*[^_＿﹏\s{}]/u.test(row.text) ||
      /(?<!\d)(?:1[3-9]\d{9}|\d{15,20}[Xx]?)(?!\d)|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/u.test(row.text))) {
      return fail(422, '旧模板含已填写的个人信息，请先通过模板审核脱敏')
    }
    const labels = new Set([...Object.keys(wordFacts), ...info.candidates.map(candidate => candidate.field), '姓名'])
    const fields = [...labels].map(key => {
      const fact = wordFacts[key]
      return { key, label: key, format: /日期/u.test(key) ? 'date' : /工资|薪资|金额/u.test(key) ? 'amount' : 'text',
        sensitive: sensitiveFields.has(fact) || /证件|身份|手机|电话|邮箱|住址|银行|薪资|工资/u.test(key), locked: false }
    })
    const provided = sanitize(input.values, fields.filter(field => !field.sensitive))
    if (!provided) return fail(422, '只可填写旧模板中的非敏感字段')
    for (const field of fields) {
      const fact = wordFacts[field.key]
      const value = profile[fact] ?? details[fact]
      field.value = field.sensitive && !identity.actor.view_sensitive ? '' :
        String(value ?? provided[field.key] ?? (field.key === '姓名' ? input.subject_name ?? '' : ''))
      field.locked = Boolean(value)
    }
    const keepImages = input.include_images !== false
    const result = refillLegacyWord(Buffer.from(template.file), Object.fromEntries(fields.map(field => [field.key, field.value])), keepImages)
    if (result.file.length > fileLimit) return fail(413, 'Word 草稿超过 10 MB')
    const included = fields.filter(field => result.recognized.has(field.key) || info.candidates.some(candidate => candidate.field === field.key))
    return { file: result.file, draft: { title: template.title, template_id: template.id, template_version: template.version,
      employee_id: employee?.id ?? null, sensitive: category === '合同与协议' || included.some(field => field.sensitive && field.value),
      fields: included, has_images: Boolean(info.image_count), include_images: keepImages } }
  } catch (error) {
    return fail(422, '无法识别旧 Word 模板，请先在模板页核对')
  }
}

export function documentView(db, draft) {
  const template = current(db, draft)
  const output = template ? rendered(template, draft) : { paragraphs: [], file: Buffer.alloc(0) }
  const values = draft.fields.filter(row => row.value && row.sensitive)
  const preview = output.paragraphs.slice(0, 40).map(row => values.reduce((text, field) => text.replaceAll(field.value, '〔已脱敏〕'), row))
  const missing = draft.fields.filter(row => row.required && !row.value).map(row => row.key)
  if (!draft.subject_name && !draft.fields.some(row => row.key === '姓名')) missing.push('姓名')
  const { title, template_version, employee_name, subject_name, has_images, include_images } = draft
  return { title, template_version, employee_name, subject_name, has_images, include_images, subject: draft.employee_id ? 'employee' : 'candidate',
    fields: draft.fields.map(row => ({ ...row, filled: Boolean(row.value), value: row.sensitive ? '' : row.value })),
    preview, missing, sha256: digest(output.file) }
}

export function actDocument(db, row, identity, draft, body) {
  if (!draft.native || !canReadDocument(identity, draft.category, draft.sensitive)) return fail(403, '当前账号无权处理此文档')
  const template = current(db, draft)
  if (!template) return { stale: true }
  if (body.verb === 'document_form' || body.verb === 'revise') {
    const { values = {}, include_images, subject_name } = body.document_form ?? {}
    const edits = sanitize(values, draft.fields)
    if (!edits || draft.has_images && include_images === false ||
        subject_name !== undefined && (draft.employee_id || typeof subject_name !== 'string' || subject_name.length > 120 || /[\u0000-\u001f]/.test(subject_name))) {
      return fail(422, '请核对字段格式和模板内的固定图片')
    }
    const fields = draft.fields.map(field => Object.hasOwn(edits, field.key) ? { ...field, value: edits[field.key], value_source: 'manual' } : field)
    const updated = { ...draft, fields, subject_name: draft.employee_name ?? fields.find(field => field.key === '姓名')?.value ?? subject_name?.trim() ?? draft.subject_name }
    try { rendered(template, updated) } catch (error) { return fail(422, '无法生成当前文档') }
    return { updated }
  }
  let result
  try { result = rendered(template, draft) } catch (error) { return fail(422, '无法生成当前文档') }
  const title = safeTitle(draft.subject_name + '-' + template.title) + '.docx'
  if (body.verb === 'word') return fileResult(result.file, title, mime('docx'))
  if (draft.fields.some(field => field.required && !field.value) || !draft.subject_name) return fail(422, '请先填写必填字段并预览文档')
  const hash = digest(result.file), id = randomUUID().replaceAll('-', ''), at = new Date().toISOString()
  let href
  if (draft.employee_id) {
    const saved = archiveFile(db, identity, { title, category: draft.category, mimeType: mime('docx'), file: result.file,
      employeeId: draft.employee_id, source: '工作台生成', sensitive: draft.sensitive }, 'hr.document.archive', { review_id: row.id })
    if (saved.status) return saved
    db.prepare('INSERT INTO hr_generated_documents(id,review_id,template_id,template_version,employee_id,archive_document_id,sha256,sensitive,created_by,created_at) ' +
      'VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, row.id, template.id, template.version, draft.employee_id, saved.document.id, hash, Number(draft.sensitive), identity.actor.id, at)
    href = '/hr-archive' + saved.document.file_url
  } else {
    db.prepare('INSERT INTO hr_generated_documents(id,review_id,template_id,template_version,subject_name,contents,sha256,sensitive,created_by,created_at,expires_at) ' +
      'VALUES(?,?,?,?,hr_encrypt(?),hr_encrypt(?),?,?,?,?,?)')
      .run(id, row.id, template.id, template.version, draft.subject_name, result.file, hash, Number(draft.sensitive), identity.actor.id, at, Math.floor(Date.now() / 1000) + 86400)
    href = '/hr-archive/api/workbench/ai/documents/' + id
    audit(db, identity, 'hr.document.generated', id, '生成已核对的 Word 文档', { review_id: row.id })
  }
  return { completed: { count: 1, documents: [{ name: title, href }] } }
}

export function downloadGeneratedDocument(db, identity, id) {
  const row = db.prepare('SELECT d.sha256,d.sensitive,hr_decrypt(d.contents) AS contents,hr_decrypt(d.subject_name) AS subject,t.title ' +
    'FROM hr_generated_documents d JOIN templates t ON t.id=d.template_id WHERE d.id=? AND d.created_by=? AND d.expires_at>?')
    .get(id, identity.actor.id, Math.floor(Date.now() / 1000))
  if (!row || row.sensitive && !identity.actor.view_sensitive || digest(row.contents) !== row.sha256) return fail(404, 'Word 文档不存在或已过期')
  return fileResult(row.contents, safeTitle(row.subject + '-' + row.title) + '.docx', mime('docx'))
}
