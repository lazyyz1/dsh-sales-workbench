/** Preview and commit the dedicated onboarding contract with the approved template and archive. */
import { randomUUID } from 'node:crypto'
import { archiveFile } from './documents.mjs'
import { archives, digest, fileLimit, fileResult, mime, uploadOf } from './files.mjs'
import { audit, fail, identifier, int, jsonObject, validDay } from './shared.mjs'
import { readTemplate } from './templates.mjs'
import { fillWord, inspectWord } from './word.mjs'

const labels = { name: '姓名', number: '工号', company: '签约主体', department: '部门', job: '岗位', hire_date: '入职日期',
  contract_start: '合同开始日期', contract_end: '合同到期日期', salary: '薪资', identity_number: '证件号',
  mobile: '手机号码', home_address: '通讯地址', personal_email: '个人邮箱' }
const core = ['department', 'job', 'hire_date']
const common = ['number', 'name', 'company', ...core, 'contract_start', 'contract_end', 'salary']
const privateFields = ['identity_number', 'mobile', 'home_address', 'personal_email']
const required = common.filter(field => field !== 'department')
const contractCategory = '合同与协议', materialCategory = '受限入职材料'
const stamp = () => new Date().toISOString()
const safe = value => value.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '-').slice(0, 125)
const clean = (value, size) => typeof value === 'string' && value.trim().length <= size && !/[\u0000-\u001f]/.test(value)

function employeeFor(db, by, value) {
  const predicate = by === 'number' ? 'number=? COLLATE NOCASE' : by === 'name' ? "json_extract(profile,'$.name')=?" :
    'id IN (SELECT employee_id FROM roster_links WHERE source_user_id=?)'
  const rows = db.prepare('SELECT id,number,profile,revision,voided_at,hr_decrypt(details) AS details FROM employees WHERE ' + predicate + ' LIMIT 2')
    .all(value)
  if (rows.length > 1) return fail(422, '员工标识对应多个档案，请提供准确工号')
  const row = rows[0]
  if (row?.voided_at) return fail(422, '员工档案已作废，请核对或恢复')
  if (!row && by !== 'number') return fail(404, '未找到员工，请核对工号或飞书关联')
  return row ? { ...row, profile: JSON.parse(row.profile), details: JSON.parse(row.details) } : null
}

function linkFor(db, id) {
  const row = id && db.prepare('SELECT source_key,source_user_id,synced_at FROM roster_links WHERE employee_id=?').get(id)
  return row ? [row.source_key, row.source_user_id] : null
}

function createPolicy(config) {
  const templateId = config.contractTemplateId?.trim(), templateVersion = config.contractTemplateVersion,
    company = config.contractCompany?.trim()
  const files = (config.contractRequiredFiles ?? '').split('|').map(name => name.trim()).filter(Boolean)
  if (!templateId && templateVersion === undefined && !company && !files.length) return null
  if (!identifier(templateId) || !int(templateVersion, 1) || !company || !clean(company, 120) || files.length > 3 ||
      new Set(files).size !== files.length || files.some(name => name.length > 150 || safe(name) !== name)) {
    throw new Error('请配置获批的入职合同模板 ID、版本、签约主体和配套文件')
  }
  return { templateId, templateVersion, company, files }
}

export function createOnboarding(db, config, reminders, rosterSource) {
  const policy = createPolicy(config)
  function pick(title) {
    if (!policy) return fail(503, '尚未配置专用入职合同')
    let id = policy.templateId
    if (title) {
      const candidate = db.prepare("SELECT t.id FROM templates t JOIN hr_ai_template_publications p ON p.template_id=t.id WHERE t.category='入职' " +
        "AND t.title=? COLLATE NOCASE AND p.template_version=(SELECT max(version) FROM template_versions WHERE template_id=t.id)").all(title)
      if (candidate.length !== 1) return fail(422, '未找到该名称的已审核合同模板')
      id = candidate[0].id
    }
    const row = readTemplate(db, id, null, true)
    if (!row || row.extension !== 'docx' || !title && row.version !== policy.templateVersion) return fail(409, '请重新核对并批准最新的合同模板')
    return row
  }
  function target(draft) {
    const template = pick(draft.requested_template)
    if (template.status || template.id !== draft.template.id || template.version !== draft.template.version ||
        digest(template.file) !== draft.template.hash || draft.fields.company !== policy?.company ||
        JSON.stringify(draft.required_materials) !== JSON.stringify(policy?.files)) return { stale: 'template' }
    const employee = employeeFor(db, 'number', draft.fields.number)
    if (employee?.status || (employee?.id ?? null) !== draft.employee_id || (employee?.revision ?? null) !== draft.employee_revision ||
        JSON.stringify(linkFor(db, employee?.id)) !== JSON.stringify(draft.link)) return { stale: 'target' }
    return { employee, template }
  }
  function locked(draft) {
    return new Set(['number', 'company', ...(draft.employee_id ? ['name', ...privateFields.filter(key => draft.before[key])] : []),
      ...(draft.link ? core : [])])
  }
  function preview(draft, template, form) {
    const fields = { ...draft.fields }
    if (!jsonObject(form?.fields) || Object.entries(form.fields).some(([k, v]) => !Object.hasOwn(fields, k) || !clean(v, 120))) {
      return fail(422, '合同仅接受当前获批模板所列字段')
    }
    const protectedKeys = locked(draft)
    for (const [key, value] of Object.entries(form.fields)) {
      if (protectedKeys.has(key) && draft.before[key] !== value.trim()) return fail(422, labels[key] + '与已有档案或政策不一致')
      fields[key] = value.trim()
    }
    const allRequired = [...required, ...privateFields.filter(key => Object.hasOwn(fields, key))]
    const missing = allRequired.filter(key => !fields[key])
    if (missing.length) return fail(422, '请填写：' + missing.map(key => labels[key]).join('、'))
    if (!['hire_date', 'contract_start', 'contract_end'].every(key => validDay(fields[key])) || fields.contract_end < fields.contract_start) {
      return fail(422, '请核对入职日期和合同期限')
    }
    return { fields, allRequired, template }
  }
  async function prepareFiles(items) {
    if (!Array.isArray(items) || items.length > 3) return fail(422, '最多上传三份材料')
    const files = [], names = new Set()
    let total = 0
    for (const item of items) {
      if (!jsonObject(item) || typeof item.name !== 'string' || typeof item.data !== 'string' ||
          item.data.length > Math.ceil(fileLimit / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.data)) return fail(422, '入职材料格式无效')
      const data = Buffer.from(item.data, 'base64')
      if (data.toString('base64') !== item.data || (total += data.length) > fileLimit) return fail(413, '入职资料合计最多 10 MB')
      const form = new FormData()
      form.set('file', new File([data], item.name))
      const uploaded = await uploadOf(form, 'file')
      if (uploaded.status) return uploaded
      if (names.has(uploaded.title)) return fail(422, '入职材料名称不可重复')
      names.add(uploaded.title)
      files.push({ name: uploaded.title, mime: uploaded.mimeType, data: item.data })
    }
    return files
  }
  function commit(row, identity, draft, { employee }) {
    if (!draft.word) return fail(422, '请先生成并核对 Word 预览')
    const word = Buffer.from(draft.word, 'base64'), { fields } = draft
    if (digest(word) !== draft.sha256 || word.length > fileLimit) return fail(409, '合同预览内容已变化')
    const id = employee?.id ?? randomUUID().replaceAll('-', '')
    const dedupe = (file, sensitive = false) => digest(Buffer.concat([Buffer.from('employee\0' + id + (sensitive ? '\0sensitive' : '') + '\0'), file]))
    const duplicates = db.prepare('SELECT category FROM documents WHERE dedupe_key=? AND voided_at IS NULL')
    if (duplicates.get(dedupe(word)) || duplicates.get(dedupe(word, true))) return fail(409, '该员工已有相同合同')
    if (draft.files.some(file => {
      const bytes = Buffer.from(file.data, 'base64')
      const same = duplicates.get(dedupe(bytes, true)) ?? duplicates.get(dedupe(bytes))
      return same && same.category !== materialCategory
    })) return fail(409, '相同材料已归档到其他分类，请先核对权限')
    const profile = { job: '', last_day: '', manager: '', employment_type: '', work_location: '', email: '',
      status: '待入职', ...employee?.profile, name: fields.name, number: fields.number }
    for (const key of core) profile[key] = fields[key]
    const details = { ...employee?.details, contract_company: fields.company, contract_start: fields.contract_start, contract_end: fields.contract_end }
    if (employee) db.prepare('UPDATE employees SET profile=?,details=hr_encrypt(?),managed_locally=1,revision=revision+1 WHERE id=?')
      .run(JSON.stringify(profile), JSON.stringify(details), id)
    else db.prepare('INSERT INTO employees(id,number,profile,details,managed_locally) VALUES(?,?,?,hr_encrypt(?),1)')
      .run(id, fields.number, JSON.stringify(profile), JSON.stringify(details))
    const insert = (file, title, type, category, action, sensitive) => {
      const result = archiveFile(db, identity, { employeeId: id, file, title, category, mimeType: type, sensitive, source: '会话确认归档' },
        action, { review_id: row.id, template_version: draft.template.version })
      if (result.status) throw new Error('入职合同事务中的归档权限已变化')
      return result.document
    }
    const contract = insert(word, safe(fields.name) + '劳动合同.docx', mime('docx'), contractCategory, 'contract.onboarding.archive', false)
    const docs = draft.files.map(file => insert(Buffer.from(file.data, 'base64'), file.name, file.mime, materialCategory, 'contract.onboarding.material', true))
    db.prepare("INSERT INTO hr_ai_onboarding_contracts VALUES(?,?,?,?,?,'pending_signature',?)")
      .run(row.id, id, contract.id, draft.template.id, draft.template.version, stamp())
    reminders?.reconcile()
    audit(db, identity, 'hr.onboarding.applied', row.id, '入职合同审核 ' + row.id,
      { employee_id: id, document_id: contract.id, material_ids: docs.map(item => item.id), signature: 'pending_signature', sha256: draft.sha256 })
    return { completed: { count: 1, employee_id: id, signature: 'pending_signature',
      workbench_href: '/?panel=hr-workbench&employee=' + id, documents: [contract, ...docs].map(doc => ({ name: doc.title, href: '/hr-archive' + doc.file_url })) } }
  }

  return { configured: Boolean(policy), prepare(identity, body) {
    if (!identity.actor.view_sensitive) return fail(403, '当前账号无权处理入职合同')
    const { by, identifier: value, template_title } = body
    if (!['number', 'feishu', 'name'].includes(by) || !clean(value, by === 'number' ? 40 : 120) || !value.trim() ||
        template_title !== undefined && !clean(template_title, 120)) return fail(422, '请选择查找方式并提供员工标识')
    const employee = employeeFor(db, by, value.trim())
    if (employee?.status) return employee
    const template = pick(template_title)
    if (template.status) return template
    let fieldsInWord
    try {
      fieldsInWord = inspectWord(Buffer.from(template.file)).candidates.map(field => field.field)
    } catch (error) { return fail(422, '无法读取获批合同模板') }
    const marker = new Set(fieldsInWord)
    if (required.some(key => !marker.has(labels[key])) || [...marker].some(name => !Object.values(labels).includes(name))) {
      return fail(422, '获批合同模板的字段不完整或存在未知占位符')
    }
    const fields = Object.fromEntries([...common, ...privateFields.filter(key => marker.has(labels[key]))].map(key => [
      key, key === 'company' ? policy.company : key === 'number' ? employee?.number ?? value.trim() :
        String(employee?.profile?.[key] ?? employee?.details?.[key] ?? ''),
    ]))
    fields.salary = ''
    const sources = Object.fromEntries(Object.keys(fields).filter(key => fields[key]).map(key => [key,
      key === 'company' ? 'policy' : key === 'number' && !employee ? 'request' : 'archive']))
    const draft = { native: true, fields, before: { ...fields }, sources, employee_id: employee?.id ?? null,
      employee_revision: employee?.revision ?? null, link: linkFor(db, employee?.id), files: [], required_materials: policy.files,
      requested_template: template_title ?? null, template: { id: template.id, title: template.title, version: template.version, hash: digest(template.file) } }
    return { draft, origin: body }
  }, async stageFiles(form) {
    return form?.files === undefined || form.files === null ? null : prepareFiles(form.files)
  }, view(draft) {
    const keys = locked(draft)
    return { existing: Boolean(draft.employee_id), template: { id: draft.template.id, title: draft.template.title, version: draft.template.version },
      fields: Object.keys(draft.fields).map(key => ({ key, value: draft.fields[key], before: draft.before[key],
        source: draft.sources[key] ?? 'reviewer', locked: keys.has(key), required: required.includes(key) || privateFields.includes(key) })),
      files: draft.files.map(file => file.name), required_files: draft.required_materials, ready: Boolean(draft.word) }
  }, apply(row, identity, draft, body, stagedFiles) {
    if (!draft.native || !identity.actor.view_sensitive) return fail(403, '当前账号无权处理此合同')
    const context = target(draft)
    if (context.stale) return context
    if (body.verb === 'word') return draft.word ? fileResult(Buffer.from(draft.word, 'base64'), '入职合同预览.docx', mime('docx'))
      : fail(422, '请先生成 Word 预览')
    if (body.verb === 'revise') {
      const source = preview(draft, context.template, body.contract)
      if (source.status) return source
      if (stagedFiles?.status) return stagedFiles
      const files = stagedFiles ?? draft.files
      if (draft.required_materials.some(name => !files.some(file => file.name === name))) return fail(422, '请补齐指定的入职材料')
      let word
      try {
        const values = Object.fromEntries(Object.entries(source.fields).map(([key, text]) => [labels[key], text]))
        word = fillWord(Buffer.from(source.template.file), values, source.allRequired.map(key => labels[key])).file
        const parts = archives(word, 40 * 1024 * 1024)
        if (Object.entries(parts).some(([name, data]) => name.startsWith('word/') && name.endsWith('.xml') &&
            Buffer.from(data).toString('utf8').includes('{{'))) return fail(422, '合同中仍有未填的占位符')
      } catch (error) { return fail(422, '无法填写已批准的合同模板，请核对字段') }
      if (word.length > fileLimit) return fail(413, '合同预览超过 10 MB')
      const sources = { ...draft.sources }
      for (const key of Object.keys(body.contract.fields)) if (draft.before[key] !== source.fields[key]) sources[key] = 'reviewer'
      return { updated: { ...draft, fields: source.fields, files, sources, word: word.toString('base64'), sha256: digest(word) } }
    }
    if (body.verb !== 'confirm') return fail(422, '请核对合同审核操作')
    return commit(row, identity, draft, context)
  }, progress(id) {
    if (!rosterSource) return { status: 'unconfigured' }
    const linked = linkFor(db, id)
    if (linked) return { status: linked[0] === rosterSource ? 'linked' : 'other_source' }
    const checked = db.prepare('SELECT 1 FROM feishu_roster_exports x JOIN employees e ON e.id=x.employee_id ' +
      'WHERE x.employee_id=? AND x.source_key=? AND x.employee_revision=e.revision').get(id, rosterSource)
    return { status: checked ? 'awaiting_check' : 'manual_upload', import_href: '/?panel=hr-workbench&feishu-employee=' + id }
  } }
}
