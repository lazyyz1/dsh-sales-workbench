/** Preview an employee registration document and archive it with the approved record. */
import { archiveFile } from './documents.mjs'
import { EmployeeChangeError, employeeResult, employeeView, insertEmployee } from './employees.mjs'
import { uploadOf } from './files.mjs'
import { registrationHints } from './scans.mjs'
import { fail, jsonObject, ok, transaction } from './shared.mjs'
import { registrationWordLines } from './word.mjs'

/** Use the scanner only for previews. Confirmation commits the record and original together. */
export function createEmployeeIntake(db, reminders, scanner) {
  return async function intake(identity, action, form) {
    const uploaded = await uploadOf(form, 'file', ['docx', 'pdf', 'png', 'jpg', 'jpeg'])
    if (uploaded.status) return uploaded
    let word
    if (uploaded.extension === 'docx') {
      try { word = registrationHints(registrationWordLines(uploaded.file)) }
      catch (error) { return fail(422, '无法读取 Word 登记表，请另存为 .docx 后重试') }
    }
    if (!identity.active()) return fail(401, '请重新登录')
    if (action === 'preview') return word ? ok({ ...word, method: 'word' }) : scanner.read(identity, form, 'employee')
    const encoded = form.get('fields')
    if (typeof encoded !== 'string' || encoded.length > 16000) return fail(422, '请核对登记表字段')
    let input
    try { input = JSON.parse(encoded) } catch (error) { return fail(422, '请核对登记表字段') }
    if (!jsonObject(input)) return fail(422, '请核对登记表字段')
    const { details = {}, ...fields } = input
    try {
      return transaction(db, () => {
        const person = insertEmployee(db, identity, fields, details)
        const saved = archiveFile(db, identity, { employeeId: person.id, title: uploaded.title,
          file: uploaded.file, mimeType: uploaded.mimeType, category: '个人填写资料', source: '补充归档' })
        if (saved.status) throw new EmployeeChangeError(saved.status, saved.body.detail)
        reminders.reconcile()
        return ok(employeeView(person, identity), 201)
      }, true)
    } catch (error) { return employeeResult(error) }
  }
}
