/** Signed historical attachment and petty cash imports against reviewed database state. */
import { accountMissing, accountView, cashColumns, cashRows, checkOpen, createConfirmation, entryValues,
  getAccount, insertCashEntry, invoiceExists, linkReimbursements, makeId } from './cash.mjs'
import { archiveFile, canReadDocument, employeeCategories } from './documents.mjs'
import { archives, digest, fileLimit, mime, uploadOf, validFile } from './files.mjs'
import { audit, fail, offsetDay, ok, today, transaction, validDay } from './shared.mjs'

const normalizeHeader = text => String(text ?? '').replace(/[\s]/g, '').replaceAll('（', '(').replaceAll('）', ')')
const cells = cashColumns.map(normalizeHeader)
function dateOf(value, workbook) {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 2_958_465) {
    return offsetDay(workbook.Workbook?.WBProps?.date1904 ? '1904-01-01' : value < 60 ? '1899-12-31' : '1899-12-30', value)
  }
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(String(value ?? '').trim())
  return match ? match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0') : ''
}

const string = value => String(value ?? '').trim()
const sumAmount = value => {
  const input = string(value).replace(/[,，]/g, '')
  return /^\d{1,9}(?:\.\d{1,2})?$/.test(input) ? Number(input) : input === '' ? 0 : NaN
}
const summaryCategory = summary => [['通讯费', /话费|流量|宽带|电话/], ['饮用水', /桶装水|水票|饮用水|矿泉水/], ['药品', /药/],
  ['办公用品', /碎纸机|打印|纸|墨盒|文具|办公/], ['员工福利', /蛋糕|生日|福利|团建|下午茶|水果/],
  ['快递物流', /运费|快递|物流|寄/], ['交通', /打车|交通|停车|油费|车费/]].find(([, pattern]) => pattern.test(summary))?.[0] ?? '其他'

async function parseLedger(file, account, identity) {
  const { read, utils } = await import('./vendor/xlsx.mjs')
  let workbook
  try { workbook = read(file, { type: 'buffer', dense: true, cellDates: true, sheetRows: 5031 }) }
  catch (error) { return fail(422, '无法读取 Excel 台账，请用 Excel 另存后重试') }
  const candidates = []
  for (const name of workbook.SheetNames) {
    const rows = utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null, blankrows: true, raw: true })
    for (const [index, row] of rows.slice(0, 30).entries()) {
      for (let start = 0; start <= row.length - cells.length; start++) if (cells.every((label, i) => normalizeHeader(row[start + i]) === label)) {
        candidates.push({ rows, index, start })
      }
    }
  }
  if (candidates.length !== 1) return fail(422, '请保留一张含日期、单据编号、摘要及收支余额等九列表头的备用金台账')
  const { rows, index, start } = candidates[0]
  if (rows.length > index + 5001) return fail(422, '单次最多支持 5000 行')
  let opening = null
  for (const row of rows.slice(0, index)) for (const [i, value] of row.entries()) {
    if (!/^期初余额(?:\(元\))?$/.test(normalizeHeader(value)) || !string(row[i + 1])) continue
    if (opening !== null || !Number.isFinite(sumAmount(row[i + 1]))) return fail(422, '请核对期初余额')
    opening = Math.round(sumAmount(row[i + 1]) * 100)
  }
  const expanded = normalizeHeader(rows[index][start + 9]) === '费用类别'
  const imports = [], invoices = new Set()
  for (let i = index + 1; i < rows.length; i++) {
    const source = rows[i].slice(start, start + 13)
    if (!(source.some((value, pos) => pos !== 6 && string(value)))) continue
    const [date, serial, summary, kind, income, spent, balance, handler, memo, tagged, , , invoiceState] = source
    const incoming = sumAmount(income), outgoing = sumAmount(spent)
    if (string(summary) === '期初余额' && !incoming && !outgoing && Number.isFinite(sumAmount(balance))) {
      if (opening !== null) return fail(422, '请保留一个期初余额')
      opening = Math.round(sumAmount(balance) * 100)
      continue
    }
    const occurred_on = dateOf(date, workbook), invoice = string(serial)
    const invalid = message => fail(422, '第 ' + (i + 1) + ' 行 · ' + message)
    if (!Number.isFinite(incoming) || !Number.isFinite(outgoing) || Boolean(incoming) === Boolean(outgoing)) return invalid('收入、支出只填一列正金额')
    if (typeof serial === 'number' && (!Number.isSafeInteger(serial) || Math.abs(serial) >= 1e15)) return invalid('单据编号请使用文本')
    if (invoice && invoices.has(invoice)) return invalid('单据编号在文件内重复')
    if (!validDay(occurred_on) || occurred_on > today() || !string(summary)) return invalid('请核对日期及摘要')
    if (invoice) invoices.add(invoice)
    const classification = string(kind), words = string(expanded ? invoiceState : '') + string(memo)
    const values = entryValues({ account_id: account, occurred_on, invoice, summary: string(summary), handler: string(handler), memo: string(memo),
      kind: classification === '调整' ? 'adjust' : outgoing ? 'expense' : /报销/.test(string(summary) + string(memo)) ? 'reimburse' : 'topup',
      direction: outgoing ? 'debit' : 'credit', amount: (incoming || outgoing).toFixed(2),
      invoice_status: words.includes('待开票') ? 'pending' : words.includes('已开票') ? 'issued' : words.includes('未开票') ? 'none' : '',
      category: string(expanded ? tagged : '') || (/^(收|支|收入|支出|补充|报销回款|调整)$/.test(classification)
        ? summaryCategory(string(summary)) : classification), }, identity)
    if (!values) return invalid('请核对收支类别、金额和字段长度')
    imports.push({ line: i + 1, values, handler: string(handler) })
  }
  return opening === null && !imports.length ? fail(422, '台账没有可导入的内容') : { imports, opening }
}

const cashShown = row => ({ occurred_on: row.occurred_on, invoice: row.invoice, summary: row.summary, category: row.category,
  income: row.direction === 'credit' ? row.cents : null, spent: row.direction === 'debit' ? row.cents : null,
  handler: row.actor_name, memo: row.memo, invoice_status: row.invoice_status })

function cashDiff(db, account, imported) {
  const all = cashRows(db, account.id), live = all.filter(row => !row.voided_at)
  const changes = [], updates = [], used = new Set()
  let unchanged = 0
  const earliest = imported.imports.map(row => row.values.occurred_on).sort()[0]
  const opened_on = !all.length && earliest && earliest < account.opened_on ? { before: account.opened_on, after: earliest } : null
  const adjusted = opened_on ? { ...account, opened_on: opened_on.after } : account
  const byInvoice = new Map(live.filter(row => row.invoice).map(row => [row.invoice, row]))
  for (const { line, values: initial, handler } of imported.imports) {
    const values = { ...initial }
    let match = values.invoice ? byInvoice.get(values.invoice) : null
    if (values.invoice && !match && invoiceExists(db, values.invoice)) return fail(409, '第 ' + line + ' 行单据编号已用于其他账户')
    if (!values.invoice) {
      const candidates = live.filter(row => !row.invoice && !used.has(row.id) && row.occurred_on === values.occurred_on &&
        row.summary === values.summary && (!handler || row.actor_name === handler))
      match = candidates.find(row => JSON.stringify(cashShown(row)) === JSON.stringify(cashShown(values))) ?? (candidates.length === 1 ? candidates[0] : null)
      if (!match && candidates.length > 1) return fail(409, '第 ' + line + ' 行匹配到多笔流水，请补单据编号')
    }
    if (match) {
      used.add(match.id)
      if (!handler) values.actor_name = match.actor_name
    }
    const before = match ? cashShown(match) : null, after = cashShown(values)
    if (before && JSON.stringify(before) === JSON.stringify(after)) { unchanged++; continue }
    const invalid = checkOpen(db, adjusted, values.occurred_on) ?? (match && checkOpen(db, adjusted, match.occurred_on))
    if (invalid) return fail(invalid.status, '第 ' + line + ' 行 · ' + invalid.body.detail)
    if (match && (match.reimbursed_by || db.prepare('SELECT 1 FROM cash_entries WHERE reimbursed_by=?').get(match.id)) &&
        (match.cents !== values.cents || match.kind !== values.kind || match.occurred_on !== values.occurred_on)) {
      return fail(409, '第 ' + line + ' 行已关联报销，请先处理原报销关系')
    }
    changes.push({ line, action: match ? 'update' : 'add', before, after })
    updates.push({ old: match, values })
  }
  const opening = imported.opening !== null && account.opening_cents !== imported.opening
    ? { before: account.opening_cents, after: imported.opening, applied: !all.length } : null
  const state = digest(JSON.stringify([account, all, db.prepare('SELECT * FROM cash_closings WHERE account_id=? ORDER BY month').all(account.id)]))
  return { view: { changes, unchanged, opening, opened_on }, updates, state }
}

export function createCashImport(db) {
  const signing = createConfirmation()
  return async (identity, action, form) => {
    if (!identity.actor.review_employee_imports) return fail(403, '仅审核人事可以导入备用金台账')
    const accountId = form?.get('account_id')
    if (typeof accountId !== 'string' || !getAccount(db, accountId, identity)) return accountMissing()
    const file = await uploadOf(form, 'file', ['xlsx'])
    if (file.status) return file
    const imported = await parseLedger(file.file, accountId, identity)
    if (imported.status) return imported
    if (!identity.active()) return fail(401, '请重新登录')
    return transaction(db, () => {
      const account = getAccount(db, accountId, identity)
      if (!account) return accountMissing()
      const plan = cashDiff(db, account, imported)
      if (plan.status) return plan
      const reviewed = [accountId, digest(file.file), plan.state]
      if (action === 'preview') return ok({ ...plan.view, ...signing.issue(identity, 'cash-import', reviewed) })
      if (!signing.matches(identity, 'cash-import', reviewed, Number(form.get('expires')), form.get('signature'))) {
        return fail(409, '台账或文件已变化，请重新预览')
      }
      if (plan.view.opening?.applied) db.prepare('UPDATE cash_accounts SET opening_cents=? WHERE id=?').run(imported.opening, accountId)
      if (plan.view.opened_on) db.prepare('UPDATE cash_accounts SET opened_on=? WHERE id=?').run(plan.view.opened_on.after, accountId)
      const now = new Date().toISOString()
      for (const { old, values } of plan.updates) {
        const id = makeId()
        if (old) db.prepare("UPDATE cash_entries SET voided_at=?,void_reason='Excel 导入更新' WHERE id=?").run(now, old.id)
        insertCashEntry(db, id, values, old?.serial)
        if (old) {
          if (old.reimbursed_by) db.prepare('UPDATE cash_entries SET reimbursed_by=? WHERE id=?').run(old.reimbursed_by, id)
          db.prepare('UPDATE cash_entries SET reimbursed_by=? WHERE reimbursed_by=?').run(id, old.id)
          audit(db, identity, 'cash.import.replace', id, '导入更新备用金流水', { replaces: old.id })
        }
      }
      const linked = linkReimbursements(db, getAccount(db, accountId, identity), true)
      if (plan.updates.length || plan.view.opened_on || plan.view.opening?.applied || linked) {
        audit(db, identity, 'cash.import', accountId, '确认导入备用金台账',
          { changed: plan.updates.length, lines: plan.view.changes.map(row => row.line), linked })
      }
      return ok({ changed: plan.updates.length, account: accountView(db, getAccount(db, accountId, identity)) })
    }, action === 'confirm')
  }
}

export function createMaterialImport(db) {
  const signing = createConfirmation()
  return async (identity, action, form) => {
    const file = form?.get('file')
    if (!(file instanceof File) || !/\.zip$/i.test(file.name) || !file.size || file.size > fileLimit) return fail(422, '请选择不超过 10 MB 的资料 ZIP')
    const data = Buffer.from(await file.arrayBuffer())
    let entries
    try { entries = Object.entries(archives(data, 30 * 1024 * 1024)).filter(([path]) => !path.endsWith('/')) }
    catch (error) { return fail(422, 'ZIP 内容或解压尺寸无效') }
    if (!entries.length || entries.length > 100) return fail(422, '每批支持 1 到 100 份资料')
    if (!identity.active()) return fail(401, '请重新登录')
    return transaction(db, () => {
      const drafts = [], items = [], found = new Set()
      for (const [path, original] of entries) {
        const [number, category, title, ...extra] = path.split('/')
        const extension = /\.([a-z0-9]+)$/i.exec(title ?? '')?.[1]?.toLowerCase()
        const file = Buffer.from(original)
        if (!number || !employeeCategories.includes(category) || !title || title.length > 150 || extra.length ||
            file.length > fileLimit || !validFile(file, extension)) return fail(422, '请使用 工号/材料分类/文件名 三层目录并核对文件格式')
        if (!canReadDocument(identity, category, false)) return fail(403, '当前账号无权归档该分类')
        const employee = db.prepare("SELECT id,number,json_extract(profile,'$.name') AS name FROM employees WHERE voided_at IS NULL AND number=? COLLATE NOCASE")
          .get(number.trim())
        if (!employee) return fail(422, '未匹配员工工号：' + number.slice(0, 40))
        const key = digest(Buffer.concat([Buffer.from('employee\0' + employee.id + '\0'), file]))
        const existing = db.prepare('SELECT category,sensitive FROM documents WHERE dedupe_key=? AND voided_at IS NULL').get(key)
        if (existing && !canReadDocument(identity, existing.category, existing.sensitive)) return fail(403, '当前账号无权管理原有资料')
        items.push({ employee_id: employee.id, number: employee.number, name: employee.name, title, category, duplicate: Boolean(existing || found.has(key)) })
        found.add(key)
        drafts.push({ file, title, category, mimeType: mime(extension), employeeId: employee.id, source: '历史资料迁移' })
      }
      const reviewed = [digest(data), items.map(row => row.employee_id)]
      if (action === 'preview') return ok({ entries: items, ...signing.issue(identity, 'history-zip', reviewed) })
      if (!signing.matches(identity, 'history-zip', reviewed, Number(form.get('expires')), form.get('signature'))) return fail(409, '资料预览已变化，请重新核对')
      let duplicates = 0
      for (const draft of drafts) {
        const result = archiveFile(db, identity, draft)
        if (result.status) throw new Error('Document permissions changed during import transaction')
        duplicates += Number(result.duplicate)
      }
      const archived = drafts.length - duplicates
      if (archived) audit(db, identity, 'migration.apply', reviewed[0], '批量归档历史资料', { count: archived })
      return ok({ archived, duplicates })
    }, action === 'confirm')
  }
}
