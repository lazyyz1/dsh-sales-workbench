/** Preview and archive version-bound employment and departure certificates. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { archiveFile } from './documents.mjs'
import { fileResult, mime } from './files.mjs'
import { fail, int, ok, onRollStatuses, today, transaction, validDay } from './shared.mjs'
import { readTemplate } from './templates.mjs'
import { blankProof, fillWord, requiredProof } from './word.mjs'

const labels = { employment: '在职证明', departure: '离职证明' }
function calendarText(value) {
  if (!validDay(value)) return ''
  const [year, month, day] = value.split('-').map(Number)
  return year + '年' + month + '月' + day + '日'
}

function record(db, employeeId, kind, company, day) {
  const employee = db.prepare('SELECT id,profile,revision FROM employees WHERE id=? AND voided_at IS NULL').get(employeeId)
  if (!employee) return fail(404, '未找到对应员工档案')
  const p = JSON.parse(employee.profile), label = labels[kind]
  if (kind === 'employment' ? !onRollStatuses.has(p.status) : p.status !== '离职') return fail(409, '当前员工状态无法开具' + label)
  const hired = calendarText(p.hire_date), left = calendarText(p.last_day)
  if (kind === 'departure' && (!hired || !left || !p.job?.trim() || p.hire_date > p.last_day || p.last_day > day)) {
    return fail(422, '请先核对岗位、入职日期和离职日期')
  }
  const template = readTemplate(db, kind, null, true)
  if (!template || template.extension !== 'docx') return fail(409, '请先在空白模板添加' + label + '自动填充模板')
  const clauses = [hired && '于' + hired + '入职', p.department && '现任职于' + p.department, p.job && '岗位为' + p.job].filter(Boolean)
  const values = { 姓名: p.name, 工号: p.number, 部门: p.department, 岗位: p.job, 入职日期: hired,
    任职说明: clauses.length ? clauses.join('，') + '。' : '', 出具单位: company, 出具日期: calendarText(day),
    ...(kind === 'departure' && { 离职日期: left }) }
  return { template, employee, values, name: p.name }
}

export function createProofs(db) {
  const key = randomBytes(32)
  const sign = fields => createHmac('sha256', key).update(JSON.stringify(fields)).digest()
  return (identity, method, path, form) => {
    const sample = /^\/workbench\/(employment|departure)-proof\/template$/.exec(path)
    if (sample && method === 'GET') return fileResult(blankProof(sample[1]), labels[sample[1]] + '自动填充模板.docx', mime('docx'))
    const route = /^\/employees\/([\w-]{1,128})\/(employment|departure)-proof\/(preview|confirm)$/.exec(path)
    if (!route || method !== 'POST') return fail(404, '找不到此操作')
    const [, employeeId, kind, action] = route
    const company = typeof form.company === 'string' ? form.company.trim() : ''
    if (!company || company.length > 100 || /[\u0000-\u001f]/.test(company)) return fail(422, '请填写出具单位')
    const day = today()
    return transaction(db, () => {
      const context = record(db, employeeId, kind, company, day)
      if (context.status) return context
      const { template, employee, values, name } = context
      const binding = sign([identity.identityId, identity.actor.revision, kind, employee.id, employee.revision, template.version, company, day])
      if (action === 'confirm' && (!int(form.employee_revision, 1) || !int(form.template_version, 1) ||
          form.employee_revision !== employee.revision || form.template_version !== template.version || form.issued_on !== day ||
          !/^[0-9a-f]{64}$/.test(form.confirmation ?? '') || !timingSafeEqual(binding, Buffer.from(form.confirmation, 'hex')))) {
        return fail(409, '员工档案、模板或预览已更新，请重新预览')
      }
      let result
      try { result = fillWord(Buffer.from(template.file), values, requiredProof[kind]) } catch (error) {
        return fail(422, error instanceof Error ? error.message : '无法填写当前证明模板')
      }
      if (action === 'preview') return ok({ paragraphs: result.paragraphs, company, issued_on: day,
        employee_revision: employee.revision, template_version: template.version, confirmation: binding.toString('hex') })
      const title = name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '-') + '-' + labels[kind] + '-' + day + '.docx'
      const outcome = archiveFile(db, identity, { title, employeeId, category: labels[kind], mimeType: mime('docx'),
        file: result.file, source: '工作台生成' }, kind + '_proof.issue', { version: template.version, issued_on: day })
      return outcome.status ? outcome : ok(outcome)
    }, action === 'confirm')
  }
}
