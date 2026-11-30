/** Petty cash accounts, integer-cent ledgers, reimbursement and month closing. */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { fileResult, mime } from './files.mjs'
import { audit, fail, ok, today, transaction, validDay } from './shared.mjs'

export const cashCategories = ['通讯费', '饮用水', '药品', '办公用品', '员工福利', '快递物流', '交通', '其他']
export const cashColumns = ['日期', '单据编号', '摘要', '收支类别', '收入（元）', '支出（元）', '账户余额（元）', '经手人', '备注']
export const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/
const directions = { expense: 'debit', topup: 'credit', reimburse: 'credit' }
const invoiceStatuses = ['', 'issued', 'pending', 'none']
const invoiceLabels = { issued: '已开票', pending: '待开票', none: '未开票' }
const amountPattern = /^\d{1,9}(?:\.\d{1,2})?$/
const entryIdPattern = /^[a-f0-9]{32}$/
const text = (value, max, empty = true) => typeof value === 'string' && value.trim().length <= max && (empty || value.trim().length)
export const centsOf = value => {
  if (typeof value !== 'string' || !amountPattern.test(value)) return null
  const [whole, decimal = ''] = value.split('.')
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
}
export const monthOf = day => day.slice(0, 7)
export const makeId = () => randomUUID().replaceAll('-', '')
const signed = row => row.direction === 'credit' ? row.cents : -row.cents
const reviewer = identity => identity.actor.review_employee_imports === true

export function getAccount(db, id, identity) {
  const row = db.prepare('SELECT * FROM cash_accounts WHERE id=?').get(id)
  return row && (row.owner_id === identity.actor.id || reviewer(identity)) ? row : null
}
export const accountMissing = () => fail(404, '未找到可访问的备用金账户')

export function cashRows(db, id) {
  return db.prepare('SELECT * FROM cash_entries WHERE account_id=? ORDER BY occurred_on,recorded_at,id').all(id)
}

const closedThrough = (db, id) => db.prepare('SELECT max(month) AS month FROM cash_closings WHERE account_id=?').get(id).month
export function accountView(db, row) {
  const summary = db.prepare("SELECT count(*) AS has_entries,COALESCE(SUM(cents) FILTER(WHERE voided_at IS NULL AND direction='credit'),0) AS income_cents," +
    "COALESCE(SUM(cents) FILTER(WHERE voided_at IS NULL AND direction='debit'),0) AS spent_cents," +
    "COALESCE(SUM(cents) FILTER(WHERE voided_at IS NULL AND kind='expense' AND reimbursed_by IS NULL),0) AS pending_cents " +
    'FROM cash_entries WHERE account_id=?').get(row.id)
  const balance_cents = row.opening_cents + summary.income_cents - summary.spent_cents
  return { ...row, ...summary, has_entries: Boolean(summary.has_entries), balance_cents, low: balance_cents < row.threshold_cents,
    closed_through: closedThrough(db, row.id) }
}

export function checkOpen(db, account, day) {
  if (!validDay(day) || day > today()) return fail(422, '请选择截至今日的记账日期')
  if (account.opened_on && day < account.opened_on) return fail(422, '记账日期不能早于期初日期 ' + account.opened_on)
  const closed = closedThrough(db, account.id)
  if (closed && monthOf(day) <= closed) return fail(409, '已月结至 ' + closed + '，该月及之前的流水不能再改动')
  return null
}

function saveAccount(db, identity, form, id) {
  if (!reviewer(identity)) return fail(403, '仅审核人事可以维护备用金账户')
  const account = id ? getAccount(db, id, identity) : null
  if (id && !account) return accountMissing()
  const { name, owner_id, opened_on = today() } = form
  const opening = centsOf(form.opening), threshold = centsOf(form.threshold), quota = centsOf(form.quota ?? form.opening)
  if (!text(name, 100, false) || !text(owner_id, 100, false) || !validDay(opened_on) || opened_on > today() ||
      [opening, threshold, quota].includes(null) || !db.prepare('SELECT 1 FROM access_accounts WHERE actor_id=? AND enabled=1').get(owner_id)) {
    return fail(422, '请核对备用金账户名称、保管人、期初和金额')
  }
  if (db.prepare('SELECT 1 FROM cash_accounts WHERE name=? AND id<>?').get(name.trim(), id ?? '')) return fail(409, '已存在同名备用金账户')
  if (account && (account.opening_cents !== opening || account.opened_on !== opened_on) && accountView(db, account).has_entries) {
    return fail(409, '账户已有流水，请通过调整流水修改期初金额')
  }
  const changes = { name: name.trim(), owner_id, opening_cents: opening, threshold_cents: threshold, opened_on, quota_cents: quota }
  const accountId = id ?? makeId()
  if (!account) db.prepare('INSERT INTO cash_accounts VALUES (?,?,?,?,?,?,?)')
    .run(accountId, changes.name, owner_id, opening, threshold, opened_on, quota)
  else if (Object.keys(changes).some(key => changes[key] !== account[key])) {
    db.prepare('UPDATE cash_accounts SET name=?,owner_id=?,opening_cents=?,threshold_cents=?,opened_on=?,quota_cents=? WHERE id=?')
      .run(changes.name, owner_id, opening, threshold, opened_on, quota, accountId)
  } else return ok(accountView(db, account))
  audit(db, identity, account ? 'cash.account.edit' : 'cash.account', accountId, account ? '修改备用金账户' : '设立备用金账户', changes)
  return ok(accountView(db, getAccount(db, accountId, identity)), account ? 200 : 201)
}

export function entryValues(form, identity) {
  const { account_id, amount, occurred_on, category, summary = '', counterparty = '', handler = '', memo = '', invoice = '', invoice_status = '' } = form
  const kind = form.kind || (form.direction === 'debit' ? 'expense' : form.direction === 'credit' ? 'topup' : '')
  const direction = form.direction || directions[kind]
  const cents = centsOf(amount)
  if (!text(account_id, 100, false) || !validDay(occurred_on) || !['credit', 'debit'].includes(direction) || !cents ||
      !(kind === 'adjust' || Object.hasOwn(directions, kind) && direction === directions[kind]) ||
      !text(category, 100, false) || !text(summary, 240) || !text(counterparty, 100) || !text(handler, 100) ||
      !text(memo, 240) || !text(invoice, 64) || !invoiceStatuses.includes(invoice_status)) return null
  return { account_id, direction, kind, cents, occurred_on, category: category.trim(), summary: summary.trim() || memo.trim() || category.trim(),
    counterparty: counterparty.trim(), memo: memo.trim(), invoice: invoice.trim(),
    invoice_status: kind !== 'expense' ? '' : invoice.trim() ? 'issued' : invoice_status === 'pending' ? 'pending' : 'none',
    actor_id: identity.actor.id, actor_name: handler.trim() || identity.actor.name }
}

function serialFor(db, account, day) {
  const prefix = 'BYJ-' + day.slice(0, 7).replace('-', '') + '-'
  const row = db.prepare('SELECT max(CAST(substr(serial,?) AS INTEGER)) AS n FROM cash_entries WHERE account_id=? AND serial LIKE ?')
    .get(prefix.length + 1, account, prefix + '%')
  return prefix + String((row.n ?? 0) + 1).padStart(3, '0')
}

export function insertCashEntry(db, id, values, serial) {
  db.prepare('INSERT INTO cash_entries(id,account_id,direction,kind,cents,occurred_on,category,summary,counterparty,memo,invoice,invoice_status,' +
    'actor_id,actor_name,recorded_at,serial) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, values.account_id, values.direction, values.kind, values.cents, values.occurred_on, values.category, values.summary,
      values.counterparty, values.memo, values.invoice, values.invoice_status, values.actor_id, values.actor_name,
      new Date().toISOString(), serial || serialFor(db, values.account_id, values.occurred_on))
}

export function invoiceExists(db, invoice, other = '') {
  return Boolean(invoice && db.prepare('SELECT 1 FROM cash_entries WHERE invoice=? AND voided_at IS NULL AND id<>?').get(invoice, other))
}

function recordCash(db, identity, account, values, id) {
  if (!entryIdPattern.test(id ?? '') || values.kind === 'reimburse') return fail(422, '报销回款请选择对应待报销支出')
  const previous = db.prepare('SELECT * FROM cash_entries WHERE id=?').get(id)
  if (previous) return previous.voided_at || Object.keys(values).some(key => values[key] !== previous[key])
    ? fail(409, '流水已变化，请重新录入') : ok(accountView(db, account))
  const invalid = checkOpen(db, account, values.occurred_on)
  if (invalid) return invalid
  if (invoiceExists(db, values.invoice)) return fail(409, '此发票号已入账')
  if (values.direction === 'debit' && accountView(db, account).balance_cents < values.cents) return fail(422, '备用金余额不足')
  insertCashEntry(db, id, values)
  audit(db, identity, 'cash.record', id, '登记备用金流水', { kind: values.kind, cents: values.cents, occurred_on: values.occurred_on })
  return ok(accountView(db, account))
}

/** Compute one accessible account's statement with its opening and running balances. */
export function ledger(db, account, query, range) {
  const rows = cashRows(db, account.id)
  const month = query.get('month') ?? '', handler = query.get('handler') ?? '', category = query.get('category') ?? ''
  const status = query.get('status') ?? '', invoice = query.get('invoice_status') ?? '', show = query.get('show_voided') === 'true'
  if (month && !monthPattern.test(month) || handler.length > 100 || category.length > 100 ||
      !['', 'pending', 'reimbursed'].includes(status) || !invoiceStatuses.includes(invoice)) return fail(422, '请核对备用金筛选条件')
  const links = new Map()
  for (const row of rows) if (row.reimbursed_by && !row.voided_at) {
    const [count, amount] = links.get(row.reimbursed_by) ?? [0, 0]
    links.set(row.reimbursed_by, [count + 1, amount + row.cents])
  }
  let balance = account.opening_cents, carry = null
  for (const row of rows) {
    if (carry === null && (month && monthOf(row.occurred_on) >= month || range && row.occurred_on >= range.start)) carry = balance
    if (!row.voided_at) balance += signed(row)
    row.running_balance_cents = balance
    row.status = row.kind === 'expense' ? row.reimbursed_by ? 'reimbursed' : 'pending' : ''
    if (row.kind === 'reimburse') [row.linked_count, row.linked_cents] = links.get(row.id) ?? [0, 0]
  }
  const scoped = rows.filter(row => (!month || monthOf(row.occurred_on) === month) &&
    (!range || row.occurred_on >= range.start && row.occurred_on <= range.end))
  const active = scoped.filter(row => !row.voided_at)
  const visible = scoped.filter(row => (show || !row.voided_at) && (!category || row.category === category) &&
    (!handler || row.actor_name === handler) && (!status || row.status === status) && (!invoice || row.invoice_status === invoice))
  const invoice_counts = { issued: 0, pending: 0, none: 0 }, byCategory = new Map()
  let income_cents = 0, spent_cents = 0
  for (const row of active) {
    if (row.direction === 'credit') income_cents += row.cents
    else spent_cents += row.cents
    if (row.kind === 'expense') {
      byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + row.cents)
      if (Object.hasOwn(invoice_counts, row.invoice_status)) invoice_counts[row.invoice_status]++
    }
  }
  const closed_through = closedThrough(db, account.id)
  const opening_cents = month || range ? carry ?? balance : account.opening_cents
  return ok({ invoice_counts, items: visible.slice(-1000), total: visible.length, month,
    months: [...new Set([monthOf(today()), ...rows.filter(row => !row.voided_at).map(row => monthOf(row.occurred_on))])].sort().reverse(),
    opening_cents, closing_cents: month || range ? opening_cents + income_cents - spent_cents : balance, income_cents, spent_cents,
    by_category: [...byCategory].sort((a, b) => b[1] - a[1]).map(([category, cents]) => ({ category, cents })),
    handlers: [...new Set(rows.filter(row => !row.voided_at).map(row => row.actor_name))].sort(),
    categories: [...new Set([...cashCategories, ...rows.map(row => row.category)])],
    closed: Boolean(month && closed_through && month <= closed_through), closed_through })
}

function selectedExpenses(db, account, ids, day) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || new Set(ids).size !== ids.length || !ids.every(id => entryIdPattern.test(id))) {
    return fail(422, '请选择 1 到 200 笔不重复的待报销支出')
  }
  const rows = db.prepare("SELECT * FROM cash_entries WHERE account_id=? AND kind='expense' AND voided_at IS NULL AND reimbursed_by IS NULL " +
    'AND id IN (SELECT value FROM json_each(?)) ORDER BY occurred_on,recorded_at,id').all(account.id, JSON.stringify(ids))
  if (rows.length !== ids.length) return fail(409, '所选支出已报销或已作废')
  if (rows.some(row => row.occurred_on > day)) return fail(422, '回款日期不能早于所选支出的日期')
  return rows
}

function reimburse(db, identity, account, form) {
  const { id, occurred_on, expense_ids, handler = '', memo = '' } = form
  if (!entryIdPattern.test(id ?? '') || !text(handler, 100) || !text(memo, 240) || !validDay(occurred_on)) return fail(422, '请核对回款信息')
  const before = db.prepare('SELECT * FROM cash_entries WHERE id=?').get(id)
  if (before) {
    const saved = db.prepare('SELECT id FROM cash_entries WHERE reimbursed_by=? ORDER BY id').all(id).map(row => row.id)
    return before.account_id === account.id && before.kind === 'reimburse' && !before.voided_at && before.actor_id === identity.actor.id &&
      before.occurred_on === occurred_on && before.actor_name === (handler.trim() || identity.actor.name) && before.memo === (memo.trim() || '报销款') &&
      Array.isArray(expense_ids) && JSON.stringify(saved) === JSON.stringify([...expense_ids].sort())
      ? ok(accountView(db, account)) : fail(409, '报销回款已变化，请重新录入')
  }
  const invalid = checkOpen(db, account, occurred_on)
  if (invalid) return invalid
  const expenses = selectedExpenses(db, account, expense_ids, occurred_on)
  if (expenses.status) return expenses
  const cents = expenses.reduce((sum, row) => sum + row.cents, 0)
  const only = expenses.length === 1 ? expenses[0] : null
  insertCashEntry(db, id, { account_id: account.id, direction: 'credit', kind: 'reimburse', cents, occurred_on,
    category: only?.category ?? '报销回款', summary: only ? only.summary + '报销' : '报销回款（' + expenses.length + ' 笔）',
    counterparty: '', memo: memo.trim() || '报销款', invoice: '', invoice_status: '', actor_id: identity.actor.id,
    actor_name: handler.trim() || identity.actor.name })
  db.prepare('UPDATE cash_entries SET reimbursed_by=? WHERE id IN (SELECT value FROM json_each(?))').run(id, JSON.stringify(expense_ids))
  audit(db, identity, 'cash.reimburse', id, '登记报销回款', { cents, expenses: expense_ids })
  return ok(accountView(db, account))
}

const reimbursementKey = summary => summary.trim().replace(/报销(款)?$/, '').replace(/[\s，,。.、:：;；()（）\-_/]+/g, '')
export function linkReimbursements(db, account, loose = false) {
  const rows = cashRows(db, account.id).filter(row => !row.voided_at)
  const already = new Set(rows.map(row => row.reimbursed_by).filter(Boolean)), update = db.prepare('UPDATE cash_entries SET reimbursed_by=? WHERE id=?')
  let count = 0
  for (const credit of rows) {
    if (credit.kind !== 'reimburse' || already.has(credit.id) || checkOpen(db, account, credit.occurred_on)) continue
    const pending = rows.filter(row => row.kind === 'expense' && !row.reimbursed_by && row.cents === credit.cents && row.occurred_on <= credit.occurred_on)
    const strict = credit.summary.replace(/报销(款)?$/, '').trim()
    const wording = reimbursementKey(credit.summary)
    const match = pending.find(row => [strict, credit.summary].includes(row.summary)) ?? (loose && (
      pending.find(row => wording && reimbursementKey(row.summary) &&
        (wording.includes(reimbursementKey(row.summary)) || reimbursementKey(row.summary).includes(wording))) ?? (pending.length === 1 ? pending[0] : null)))
    if (!match) continue
    update.run(credit.id, match.id)
    match.reimbursed_by = credit.id
    count++
  }
  return count
}

function modifyEntry(db, identity, account, row, action, form) {
  if (action === 'void' && row.voided_at) return ok(accountView(db, account))
  if (action !== 'link' && row.actor_id !== identity.actor.id && !reviewer(identity)) return fail(403, '只能修改自己登记的流水')
  if (row.voided_at) return fail(409, '该流水已作废')
  const invalid = checkOpen(db, account, row.occurred_on)
  if (invalid) return invalid
  if (action === 'invoice') {
    if (row.kind !== 'expense') return fail(409, '只有未作废的支出可以登记开票')
    const invoice = form.invoice ?? row.invoice, status = form.status ?? ''
    if (!text(invoice, 64) || !invoiceStatuses.includes(status)) return fail(422, '请核对发票号和状态')
    if (invoiceExists(db, invoice.trim(), row.id)) return fail(409, '此发票号已入账')
    const next = invoice.trim() ? 'issued' : status === 'pending' ? 'pending' : 'none'
    if (invoice.trim() !== row.invoice || next !== row.invoice_status) {
      db.prepare('UPDATE cash_entries SET invoice=?,invoice_status=? WHERE id=?').run(invoice.trim(), next, row.id)
      audit(db, identity, 'cash.invoice', row.id, '更新备用金开票状态', { before: row.invoice_status, after: next, invoice: invoice.trim() })
    }
  } else if (action === 'link') {
    if (row.kind !== 'reimburse' || db.prepare('SELECT 1 FROM cash_entries WHERE reimbursed_by=?').get(row.id)) return fail(409, '仅未对应的回款可关联支出')
    const expenses = selectedExpenses(db, account, form.expense_ids, row.occurred_on)
    if (expenses.status) return expenses
    const total = expenses.reduce((sum, item) => sum + item.cents, 0)
    if (total !== row.cents) return fail(422, '所选支出合计与回款金额不一致')
    db.prepare('UPDATE cash_entries SET reimbursed_by=? WHERE id IN (SELECT value FROM json_each(?))').run(row.id, JSON.stringify(form.expense_ids))
    audit(db, identity, 'cash.link', row.id, '对应报销回款与支出', { cents: total, expenses: form.expense_ids })
  } else {
    if (!text(form.reason, 100, false)) return fail(422, '请填写作废原因')
    if (row.kind === 'expense' && row.reimbursed_by) return fail(409, '这笔支出已回款，请先作废对应回款')
    db.prepare('UPDATE cash_entries SET voided_at=?,void_reason=? WHERE id=?').run(new Date().toISOString(), form.reason.trim(), row.id)
    if (row.kind === 'reimburse') db.prepare('UPDATE cash_entries SET reimbursed_by=NULL WHERE reimbursed_by=?').run(row.id)
    audit(db, identity, 'cash.void', row.id, '作废备用金流水', { reason: form.reason.trim(), cents: row.cents, summary: row.summary })
  }
  return ok(accountView(db, account))
}

function closing(db, identity, account, form) {
  const { month, action } = form
  if (!monthPattern.test(month ?? '') || !['close', 'reopen'].includes(action)) return fail(422, '请核对月结操作')
  const closed = closedThrough(db, account.id)
  if (action === 'reopen') {
    if (!reviewer(identity)) return fail(403, '仅审核人事可以取消月结')
    if (month !== closed) return fail(409, '只能取消最近一次月结')
    db.prepare('DELETE FROM cash_closings WHERE account_id=? AND month=?').run(account.id, month)
    audit(db, identity, 'cash.reopen', account.id, '取消备用金月结', { month })
  } else {
    if (month > monthOf(today()) || month < monthOf(account.opened_on)) return fail(422, '只能月结期初日期至本月')
    if (closed && month <= closed) return fail(409, '已月结至 ' + closed)
    const balance = cashRows(db, account.id).filter(row => !row.voided_at && monthOf(row.occurred_on) <= month)
      .reduce((sum, row) => sum + signed(row), account.opening_cents)
    db.prepare('INSERT INTO cash_closings VALUES(?,?,?,?,?)').run(account.id, month, balance, identity.actor.id, new Date().toISOString())
    audit(db, identity, 'cash.close', account.id, '备用金月结', { month, balance_cents: balance })
  }
  return ok(accountView(db, account))
}

async function exportLedger(db, account) {
  const { utils, write } = await import('./vendor/xlsx.mjs')
  const { rows, closed } = transaction(db, () => ({ rows: cashRows(db, account.id).filter(row => !row.voided_at),
    closed: new Set(db.prepare('SELECT month FROM cash_closings WHERE account_id=?').all(account.id).map(row => row.month)) }))
  const data = [['备用金收支台账', account.name], [...cashColumns, '费用类别', '流水号', '报销状态', '开票状态'],
    [account.opened_on, '', '期初余额', '', null, null, account.opening_cents / 100, '', '']]
  const monthly = new Map()
  let balance = account.opening_cents
  for (const row of rows) {
    const month = monthOf(row.occurred_on)
    if (!monthly.has(month)) monthly.set(month, { opening: balance, spent: 0, income: 0, closing: balance })
    const totals = monthly.get(month)
    const income = row.direction === 'credit' ? row.cents : 0, spent = row.direction === 'debit' ? row.cents : 0
    balance += income - spent
    totals.income += income
    totals.spent += spent
    totals.closing = balance
    data.push([row.occurred_on, row.invoice, row.summary, ({ expense: '支出', topup: '补充', reimburse: '报销回款', adjust: '调整' })[row.kind],
      income ? income / 100 : null, spent ? spent / 100 : null, balance / 100, row.actor_name, row.memo,
      row.category, row.serial, row.kind === 'expense' ? row.reimbursed_by ? '已报销' : '待报销' : '', invoiceLabels[row.invoice_status] ?? ''])
  }
  const summary = [['月份', '期初余额（元）', '收入（元）', '支出（元）', '期末余额（元）', '状态'],
    ...[...monthly].map(([month, row]) => [month, row.opening / 100, row.income / 100, row.spent / 100, row.closing / 100, closed.has(month) ? '已月结' : '未月结'])]
  const book = utils.book_new(), sheet = utils.aoa_to_sheet(data)
  for (let row = 4; row <= data.length; row++) sheet['G' + row].f = 'ROUND(G' + (row - 1) + '+N(E' + row + ')-N(F' + row + '),2)'
  utils.book_append_sheet(book, sheet, '备用金收支台账')
  utils.book_append_sheet(book, utils.aoa_to_sheet(summary), '月度汇总')
  return fileResult(write(book, { type: 'buffer', bookType: 'xlsx', compression: true }), '备用金收支台账.xlsx', mime('xlsx'))
}

/** Sign a short-lived preview for a stable data and actor pair. */
export function createConfirmation() {
  const key = randomBytes(32)
  function sign(identity, kind, value, expires) {
    return createHmac('sha256', key).update(JSON.stringify([identity.identityId, identity.actor.revision, kind, value, expires])).digest()
  }
  return {
    issue(identity, kind, value) {
      const expires = Math.floor(Date.now() / 1000) + 600
      return { expires, signature: sign(identity, kind, value, expires).toString('hex') }
    },
    matches(identity, kind, value, expires, signature) {
      return Number.isSafeInteger(expires) && expires > Date.now() / 1000 && /^[a-f0-9]{64}$/.test(signature ?? '') &&
        timingSafeEqual(sign(identity, kind, value, expires), Buffer.from(signature, 'hex'))
    },
  }
}

export function createCash(db) {
  const confirmation = createConfirmation()
  return (identity, method, path, query, form) => {
    const accountPath = /^\/accounts\/([\w-]{1,128})(?:\/(entries|export|closings|auto-link))?$/.exec(path)
    const entryPath = /^\/entries\/([a-f0-9]{32})\/(void|invoice|link)$/.exec(path)
    if (method === 'GET' && path === '') return transaction(db, () => ok({ items: db.prepare('SELECT * FROM cash_accounts WHERE owner_id=? OR ? ORDER BY name')
      .all(identity.actor.id, Number(reviewer(identity))).map(row => accountView(db, row)), today: today(), categories: cashCategories }))
    if (method === 'GET' && accountPath) {
      const account = getAccount(db, accountPath[1], identity)
      if (!account) return accountMissing()
      if (accountPath[2] === 'entries') return transaction(db, () => ledger(db, account, query))
      if (accountPath[2] === 'export') return exportLedger(db, account)
    }
    if (method !== 'POST') return fail(404, '找不到此操作')
    return transaction(db, () => {
      if (path === '/accounts' || accountPath && !accountPath[2]) return saveAccount(db, identity, form, accountPath?.[1])
      if (accountPath) {
        const account = getAccount(db, accountPath[1], identity)
        if (!account) return accountMissing()
        if (accountPath[2] === 'closings') return closing(db, identity, account, form)
        if (accountPath[2] === 'auto-link') {
          if (!reviewer(identity)) return fail(403, '仅审核人事可以自动对应报销回款')
          const linked = linkReimbursements(db, account, true)
          if (linked) audit(db, identity, 'cash.auto_link', account.id, '自动对应报销回款', { linked })
          return ok({ linked, account: accountView(db, account) })
        }
      }
      if (entryPath) {
        const row = db.prepare('SELECT * FROM cash_entries WHERE id=?').get(entryPath[1])
        const account = row ? getAccount(db, row.account_id, identity) : null
        return account ? modifyEntry(db, identity, account, row, entryPath[2], form) : fail(404, '未找到可访问的备用金流水')
      }
      if (!['/entries', '/reimburse', '/preview', '/confirm'].includes(path)) return fail(404, '找不到此操作')
      const account = getAccount(db, typeof form.account_id === 'string' ? form.account_id : '', identity)
      if (!account) return accountMissing()
      if (path === '/reimburse') return reimburse(db, identity, account, form)
      const values = entryValues(form, identity)
      if (!values || path === '/entries' && !text(form.summary, 240, false)) return fail(422, '请核对流水摘要、金额和收支方向')
      const id = path === '/preview' ? makeId() : form.id
      if (path === '/preview') {
        const invalid = checkOpen(db, account, values.occurred_on)
        if (invalid) return invalid
        if (invoiceExists(db, values.invoice) || values.kind === 'reimburse') return fail(409, '请核对重复发票号或回款类型')
        return ok({ entry: { ...form, id, ...confirmation.issue(identity, 'cash-entry', [id, values]) },
          balance_cents: accountView(db, account).balance_cents + signed(values) })
      }
      if (path === '/confirm' && !confirmation.matches(identity, 'cash-entry', [id, values], form.expires, form.signature)) {
        return fail(409, '流水预览已过期或发生修改')
      }
      return recordCash(db, identity, account, values, id)
    }, method === 'POST' && path !== '/preview')
  }
}
