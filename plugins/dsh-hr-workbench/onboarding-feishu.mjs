/** Prepare and reconcile the approved Feishu new-employee import workbook. */
import { posix } from 'node:path'
import { DOMParser, XMLSerializer } from './vendor/xmldom/lib/index.js'
import { archives, fileResult, mime, pack, uploadOf } from './files.mjs'
import { openId } from './feishu-directory.mjs'
import { audit, fail, identifier, int, ok, transaction } from './shared.mjs'

const fields = { 姓名: 'name', '姓名(中文)': 'name', 员工姓名: 'name', 工号: 'number', 员工工号: 'number', 员工编号: 'number',
  手机号码: 'mobile', 手机号: 'mobile', 手机: 'mobile', 部门: 'department', 所属部门: 'department', '部门(全路径)': 'department',
  岗位: 'job', 职务: 'job', 职位: 'job', 入职日期: 'hire_date', 入职时间: 'hire_date', 雇员类型: 'employment_type',
  人员类型: 'employment_type', 员工类型: 'employment_type', 工作邮箱: 'email', 企业邮箱: 'email', 邮箱: 'email', 工作地点: 'work_location', 办公地点: 'work_location' }
const profileFields = [...new Set(Object.values(fields))]
const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const phone = value => String(value ?? '').replace(/[\s()+-]/g, '').replace(/^86(?=\d{11}$)/, '')
const normalized = value => String(value ?? '').trim().normalize('NFKC').replace(/\s/g, '')
const denied = () => fail(403, '仅有权限的人事可准备飞书入职导入')

function person(db, id) {
  const row = db.prepare('SELECT id,number,revision,profile,hr_decrypt(details) AS details FROM employees WHERE id=? AND voided_at IS NULL').get(id)
  return row ? { ...row, values: { ...JSON.parse(row.profile), mobile: JSON.parse(row.details).mobile ?? '' } } : null
}
function settings(db) { return db.prepare('SELECT * FROM roster_settings WHERE id=1').get() }
function plan(db, directory, row, source = null) {
  const linked = db.prepare('SELECT source_key FROM roster_links WHERE employee_id=?').get(row.id)
  const exported = db.prepare('SELECT 1 FROM feishu_roster_exports WHERE employee_id=? AND source_key=? AND employee_revision=?')
    .get(row.id, directory.sourceKey, row.revision)
  const item = { id: row.id, revision: row.revision, name: row.values.name, number: row.number,
    status: exported ? 'awaiting_check' : 'unchecked', reason: '', differences: [] }
  if (linked) return { item: { ...item, status: linked.source_key === directory.sourceKey ? 'linked' : 'issue',
    reason: linked.source_key === directory.sourceKey ? '' : 'other_source' } }
  if (!source) return { item }
  const result = source.filter(person => String(person.values.number).toLowerCase() === row.number.toLowerCase())
  const mobile = phone(row.values.mobile)
  const byPhone = mobile ? source.filter(person => phone(person.values.mobile) === mobile) : []
  if (result.length > 1 || result[0] && (!openId(result[0].id) || result[0].values.name !== row.values.name ||
      db.prepare('SELECT 1 FROM roster_links WHERE source_key=? AND source_user_id=?').get(directory.sourceKey, result[0].id))) {
    return { item: { ...item, status: 'issue', reason: 'identity' } }
  }
  if (byPhone.some(row => row !== result[0])) return { item: { ...item, status: 'issue', reason: 'phone' } }
  if (!result.length) return { item: { ...item, status: exported ? 'awaiting_check' : 'new' } }
  const remote = result[0], differences = profileFields.filter(key => !['name', 'number'].includes(key) && row.values[key] &&
    (key === 'mobile' ? phone(row.values[key]) !== phone(remote.values[key]) :
      key === 'email' ? String(row.values[key]).toLowerCase() !== String(remote.values[key] ?? '').toLowerCase() :
        String(row.values[key]) !== String(remote.values[key] ?? '')))
  return differences.length ? { item: { ...item, status: 'issue', reason: 'differences', differences } }
    : { item: { ...item, status: 'match' }, match: remote.id }
}

function xml(file) {
  if (!file) throw new Error('飞书工作簿缺少必要部分')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(file)
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('工作簿包含不受支持的 XML')
  const error = () => { throw new Error('工作簿 XML 无法核对') }
  return new DOMParser({ errorHandler: { warning: error, error, fatalError: error } }).parseFromString(text, 'application/xml')
}

async function fillWorkbook(input, records) {
  const members = archives(input, 64 * 1024 * 1024)
  const { read, utils } = await import('./vendor/xlsx.mjs')
  const book = read(input, { type: 'buffer', sheetRows: 5200 })
  const candidates = []
  for (const [index, name] of book.SheetNames.entries()) {
    if (book.Workbook?.Sheets?.[index]?.Hidden) continue
    const sheet = book.Sheets[name], rows = utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true })
    const start = utils.decode_range(sheet['!ref'] ?? 'A1').s
    for (const [row, line] of rows.slice(0, 20).entries()) {
      const cols = [], required = new Set(['name', 'number']), unknown = []
      for (const [index, raw] of line.entries()) {
        const old = normalized(raw), label = old.replace(/[*(]?必填[)]?/g, '').replace(/^\*|\*$/g, '')
        if (Object.hasOwn(fields, label)) {
          cols.push({ index: index + start.c, key: fields[label], label })
          if (old !== label) required.add(fields[label])
        } else if (old !== label) unknown.push(label)
      }
      const keys = new Set(cols.map(col => col.key))
      if (!keys.has('name') || !keys.has('number')) continue
      if (unknown.length || keys.size !== cols.length) return fail(422, '模板含未知必填或重复人员字段')
      if (rows.slice(row + 1).some(line => line.some(value => value !== '' && value !== null))) return fail(422, '请选择飞书下载的空白模板')
      candidates.push({ name, row: start.r + row + 2, cols, required })
    }
  }
  if (candidates.length !== 1) return fail(422, '请上传含姓名和工号的飞书批量添加人员空白模板')
  const selected = candidates[0]
  const absent = [...selected.required].filter(key => records.some(values => !values[key]))
  if (absent.length) return fail(422, '员工档案缺少飞书必填字段：' + absent.map(key => selected.cols.find(col => col.key === key)?.label ?? key).join('、'))
  const workbook = xml(members['xl/workbook.xml'])
  const sheet = Array.from(workbook.getElementsByTagNameNS(ns, 'sheet')).find(sheet => sheet.getAttribute('name') === selected.name)
  const relation = sheet?.getAttributeNS(relNs, 'id')
  const rels = xml(members['xl/_rels/workbook.xml.rels'])
  const target = Array.from(rels.getElementsByTagName('Relationship')).find(row => row.getAttribute('Id') === relation)
  const path = target?.getAttribute('Target')
  if (!path || target.getAttribute('TargetMode') === 'External') return fail(422, '导入工作表路径无效')
  const key = path.startsWith('/') ? posix.normalize(path).slice(1) : posix.normalize('xl/' + path)
  if (!/^xl\/worksheets\/[\w.-]+\.xml$/.test(key)) return fail(422, '导入工作表路径无效')
  const document = xml(members[key]), data = document.getElementsByTagNameNS(ns, 'sheetData').item(0)
  if (!data) return fail(422, '导入工作表没有数据区')
  const all = Array.from(data.getElementsByTagNameNS(ns, 'row'))
  for (const row of all.filter(item => Number(item.getAttribute('r')) >= selected.row)) {
    if (Array.from(row.getElementsByTagNameNS(ns, 'c')).some(cell => ['f', 'v', 'is'].some(tag => cell.getElementsByTagNameNS(ns, tag).length))) {
      return fail(422, '导入工作表不是空白模板')
    }
  }
  const byLine = new Map(all.map(row => [Number(row.getAttribute('r')), row]))
  for (const [offset, values] of records.entries()) {
    const line = selected.row + offset
    const row = byLine.get(line) ?? document.createElementNS(ns, 'row')
    row.setAttribute('r', String(line))
    const cells = new Map(Array.from(row.getElementsByTagNameNS(ns, 'c')).map(cell => [cell.getAttribute('r'), cell]))
    for (const { index, key } of selected.cols) {
      const value = String(values[key] ?? '')
      if (!value) continue
      if (/[\u0000-\u001f]/.test(value)) return fail(422, '员工档案含有 Excel 无法填写的控制字符')
      const coordinate = utils.encode_col(index) + line
      const cell = cells.get(coordinate) ?? document.createElementNS(ns, 'c')
      cell.setAttribute('r', coordinate)
      cell.setAttribute('t', 'inlineStr')
      const inline = document.createElementNS(ns, 'is'), text = document.createElementNS(ns, 't')
      text.textContent = value
      inline.appendChild(text)
      cell.appendChild(inline)
      cells.set(coordinate, cell)
    }
    for (const [coordinate, cell] of [...cells].sort(([a], [b]) =>
      utils.decode_cell(a).c - utils.decode_cell(b).c)) row.appendChild(cell)
    if (!byLine.has(line)) data.insertBefore(row, all.find(candidate => Number(candidate.getAttribute('r')) > line) ?? null)
  }
  const extent = document.getElementsByTagNameNS(ns, 'dimension').item(0)
  if (extent?.getAttribute('ref')) {
    const range = utils.decode_range(extent.getAttribute('ref'))
    range.e.r = Math.max(range.e.r, selected.row + records.length - 2)
    extent.setAttribute('ref', utils.encode_range(range))
  }
  members[key] = Buffer.from(new XMLSerializer().serializeToString(document))
  return pack(members)
}

function scopeRows(db, kind, id) {
  if (kind === 'employee') {
    const row = person(db, id)
    return row ? [row] : null
  }
  const batch = db.prepare("SELECT hr_decrypt(plan) AS plan FROM employee_imports WHERE id=? AND status='approved' AND deleted_at IS NULL").get(id)
  if (!batch) return null
  const ids = [...new Set(JSON.parse(batch.plan).map(item => item.created_employee_id).filter(identifier))]
  return ids.map(id => person(db, id)).filter(Boolean)
}

/** Prepare a scoped Feishu workbook or link exact matches without changing Feishu data. */
export function createOnboardingFeishu(db, directory, shutdown) {
  return async function execute(identity, method, path, body) {
    if (!identity.actor.review_employee_imports) return denied()
    if (!directory.configured) return fail(409, '请先配置飞书人事连接')
    const match = /^\/(employee|batch)\/([a-f0-9]{32})(?:\/(check|file))?$/.exec(path)
    if (!match) return fail(404, '请选择员工档案或已通过的批次')
    const [, kind, id, action] = match
    const before = scopeRows(db, kind, id)
    if (!before) return fail(404, '员工或导入批次不存在')
    if (method === 'GET' && !action) return ok({ rows: before.map(row => plan(db, directory, row).item) })
    if (method !== 'POST' || !['check', 'file'].includes(action)) return fail(404, '找不到导入操作')
    if (action === 'file' && !identity.actor.export_sensitive) return denied()
    if (!before.length) return ok({ rows: [] })
    const config = settings(db)
    if (config?.scope !== 'all') return fail(409, '请先在飞书同步设置中确认应用获权范围内的全部员工')
    let source
    try { source = await directory.read({ ...config, pilot_employees: {} }, shutdown) }
    catch (error) { return fail(502, '无法读取完整飞书花名册，请核对应用权限或网络') }
    if (Object.keys(source.warnings).some(key => ['missing_work_number', 'missing_name', 'employee_not_returned'].includes(key))) {
      return fail(409, '飞书存在无法识别的员工，请先核对原始花名册')
    }
    const sourceNumbers = source.entries.map(row => String(row.values.number).toLowerCase())
    const sourceIds = source.entries.map(row => row.id)
    if (new Set(sourceNumbers).size !== sourceNumbers.length || new Set(sourceIds).size !== sourceIds.length ||
        sourceIds.some(id => !openId(id))) return fail(409, '飞书存在重复工号或无效人员，请核对原始花名册')
    const phones = new Map()
    for (const row of before) {
      const key = phone(row.values.mobile)
      if (key) phones.set(key, (phones.get(key) ?? 0) + 1)
    }
    const byId = new Map(before.map(row => [row.id, row]))
    let file, selected
    if (action === 'file') {
      const upload = await uploadOf(body, 'file', ['xlsx'])
      if (upload.status) return upload
      try { selected = JSON.parse(body.get('selection') ?? '') } catch (error) { return fail(422, '请选择已核对的员工档案') }
      if (!Array.isArray(selected) || !int(selected.length, 1, 5000) ||
          selected.some(item => !int(item?.revision, 1) || byId.get(item.id)?.revision !== item.revision) ||
          new Set(selected.map(item => item.id)).size !== selected.length) return fail(409, '所选员工档案已更新或重复')
      try { file = await fillWorkbook(upload.file, selected.map(item => byId.get(item.id).values)) }
      catch (error) { return fail(422, '请使用飞书原始空白模板') }
      if (file.status) return file
    }
    return transaction(db, () => {
      const current = scopeRows(db, kind, id)
      if (!identity.active() || shutdown.aborted || current?.length !== before.length ||
          current.some(row => byId.get(row.id)?.revision !== row.revision) || settings(db)?.revision !== config.revision) {
        return fail(409, '登录、员工档案或飞书读取范围已变化')
      }
      const checks = new Map(current.map(row => {
        const check = plan(db, directory, row, source.entries)
        if ((phones.get(phone(row.values.mobile)) ?? 0) > 1 && check.item.status !== 'linked') {
          return [row.id, { item: { ...check.item, status: 'issue', reason: 'phone' } }]
        }
        return [row.id, check]
      }))
      if (action === 'check') {
        for (const [id, check] of checks) {
          if (body.reconcile === true && check.match) {
            db.prepare('INSERT INTO roster_links VALUES(?,?,?,?)').run(id, directory.sourceKey, check.match, new Date().toISOString())
            audit(db, identity, 'employee.feishu_link', id, '关联飞书人事档案', { number: check.item.number })
            check.item.status = 'linked'
          }
        }
        return ok({ rows: [...checks.values()].map(check => check.item) })
      }
      if (selected.some(({ id }) => !['new', 'awaiting_check'].includes(checks.get(id)?.item.status))) {
        return fail(409, '飞书中已存在匹配或冲突，请先核对')
      }
      const exported = db.prepare('INSERT INTO feishu_roster_exports VALUES(?,?,?,?) ON CONFLICT(employee_id,source_key) DO UPDATE SET ' +
        'employee_revision=excluded.employee_revision,exported_at=excluded.exported_at')
      const now = new Date().toISOString()
      for (const item of selected) exported.run(item.id, directory.sourceKey, item.revision, now)
      audit(db, identity, 'employee.feishu_export', id, '生成飞书新增人员导入文件', { rows: selected.length })
      return fileResult(file, '飞书-批量添加人员.xlsx', mime('xlsx'))
    }, action === 'file' || body.reconcile === true)
  }
}
