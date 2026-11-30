/** Use the original roster workbook layout for local import and export. */
import { readFileSync } from 'node:fs'
import { read, utils } from './vendor/xlsx.mjs'
import { archives, pack } from './files.mjs'
import { detailFields, rosterColumns } from './employee-fields.mjs'
import { dayMs, validDay } from './shared.mjs'

const sheetName = '在职人员'
const templateSheet = 'xl/worksheets/sheet1.xml'
const rowsLimit = 5000
const dateBase = Date.UTC(1899, 11, 30)
const dates = new Set(['hire_date', 'identity_end', ...[...detailFields].filter(([, field]) => field.input === 'date').map(([key]) => key)])
const numeric = new Set([...detailFields].filter(([, field]) => field.input === 'number').map(([key]) => key))
const identifiers = new Set(['number', 'mobile', 'social_account', 'fund_account', 'source_user_id', 'extension', 'bank_number', 'identity_number', 'emergency_phone'])
const normalize = value => String(value ?? '').trim().normalize('NFKC').replace(/\s/g, '')
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const unsafeText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const rosterMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Read the unchanged template, including Excel validation choices. */
export function blankRosterWorkbook() {
  return readFileSync(new URL('./assets/employee-roster-template.xlsx', import.meta.url))
}

/** Interpret one import value without truncating ID text or accepting invalid dates. */
export function rosterCell(key, input, type = 's', date1904 = false) {
  let value = String(input ?? '').trim()
  if (unsafeText.test(value)) throw new Error('请移除控制字符')
  if (!value) return ''
  if (dates.has(key) && !(key === 'identity_end' && value === '长期')) {
    if (type === 'n') {
      const days = Math.floor(Number(value))
      if (!Number.isFinite(days) || days < 0 || days > 3_000_000 || !date1904 && days === 60) throw new Error('日期序号无效')
      value = new Date((date1904 ? Date.UTC(1904, 0, 1) : dateBase) +
        (days + (!date1904 && days < 60 ? 1 : 0)) * dayMs).toISOString().slice(0, 10)
    } else {
      const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日|T\d\d:.*)?$/.exec(value.normalize('NFKC'))
      if (!match) throw new Error('请填写有效日期，如 2026-11-16')
      value = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-')
    }
    if (!validDay(value)) throw new Error('请核对日期')
  }
  if (numeric.has(key)) {
    const parsed = Number(value)
    if (!/^\d+(?:\.0+)?$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 0) throw new Error('请填写非负整数')
    return parsed
  }
  if (type === 'n' && identifiers.has(key) && (!Number.isSafeInteger(input) || Math.abs(input) >= 1e15)) {
    throw new Error('编号请使用文本，避免 Excel 截断')
  }
  if (type === 'n' && (!Number.isFinite(input) || Math.abs(input) >= 1e16)) throw new Error('数值超出 Excel 精度，请使用文本')
  return value
}

/** Stage all rows with recoverable cell errors, after validating the exact header. */
export function parseRosterWorkbook(file) {
  const members = archives(file, 40 * 1024 * 1024)
  for (const [name, contents] of Object.entries(members)) {
    if (/vbaProject\.bin$/i.test(name) || /\.xml$|\.rels$/i.test(name) && /<!\s*(?:DOCTYPE|ENTITY)/i.test(decoder.decode(contents))) {
      throw new Error('Excel 含不受支持的内容')
    }
  }
  const workbook = read(file, { type: 'buffer', cellFormula: true, cellDates: false, bookVBA: false })
  const sheet = workbook.Sheets[sheetName]
  if (!sheet) throw new Error('找不到「在职人员」工作表，请使用员工信息模板')
  for (const [col, [label]] of rosterColumns.entries()) {
    const header = sheet[utils.encode_cell({ r: 0, c: col })]
    if (header?.f || header?.t === 'e' || normalize(header?.v) !== normalize(label)) {
      throw new Error('表头与员工信息模板不一致，请保留原有 64 列及顺序')
    }
  }
  const rows = new Map()
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith('!') || (!cell?.f && cell?.t !== 'e' && !String(cell?.v ?? '').trim())) continue
    if (!/^[A-Z]{1,3}[1-9]\d{0,7}$/.test(address)) throw new Error('Excel 单元格地址无效')
    const { c, r } = utils.decode_cell(address)
    if (c >= rosterColumns.length) throw new Error('含模板之外的列')
    if (r === 0) continue
    if (r > rowsLimit) throw new Error('每批最多导入 5000 行')
    const item = rows.get(r) ?? { line: r + 1, values: {}, cell_issues: {}, invalid_values: {} }
    rows.set(r, item)
    const [, key] = rosterColumns[c]
    try {
      if (cell.f || cell.t === 'e' || !['n', 's', 'str', 'b'].includes(cell.t)) throw new Error('公式或错误单元格请填写实际值')
      const value = rosterCell(key, cell.v, cell.t, Boolean(workbook.Workbook?.WBProps?.date1904))
      if (value !== '') item.values[key] = value
    } catch (error) {
      item.cell_issues[key] = error.message
      if (!cell.f && cell.t !== 'e') item.invalid_values[key] = String(cell.v ?? '').slice(0, 1000)
    }
  }
  if (!rows.size) throw new Error('请在模板中填写至少一行员工资料')
  return [...rows.values()].sort((a, b) => a.line - b.line)
}

/** Write records into a copy of the original XLSX layout and validations. */
export function writeRosterWorkbook(values) {
  if (values.length > rowsLimit) throw new Error('每份模板最多导出 5000 行')
  const members = archives(blankRosterWorkbook(), 40 * 1024 * 1024)
  const xml = decoder.decode(members[templateSheet])
  const styles = new Map()
  for (const rule of xml.matchAll(/<col\b[^>]*>/g)) {
    const attrs = Object.fromEntries([...rule[0].matchAll(/(\w+)="([^"]*)"/g)].map(match => [match[1], match[2]]))
    if (!/^[0-9]+$/.test(attrs.style ?? '')) continue
    for (let col = Number(attrs.min); col <= Number(attrs.max) && col <= rosterColumns.length; col++) styles.set(col - 1, attrs.style)
  }
  const inserted = values.map((row, index) => {
    const r = index + 1
    const cells = rosterColumns.map(([, key], c) => {
      const value = row[key]
      if (value === '' || value == null) return ''
      const address = utils.encode_cell({ r, c }), style = styles.get(c) ?? '0'
      if (validDay(value) && dates.has(key) && value >= '1900-01-01') {
        const day = Date.parse(value + 'T00:00:00Z')
        return '<c r="' + address + '" s="' + style + '"><v>' + ((day - dateBase) / dayMs - Number(value < '1900-03-01')) + '</v></c>'
      }
      if (numeric.has(key) && Number.isSafeInteger(value)) return '<c r="' + address + '" s="' + style + '"><v>' + value + '</v></c>'
      const text = String(value)
      if (unsafeText.test(text)) throw new Error('原档案包含不能导出的控制字符')
      return '<c r="' + address + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + escape(text) + '</t></is></c>'
    }).join('')
    return '<row r="' + (r + 1) + '">' + cells + '</row>'
  }).join('')
  members[templateSheet] = encoder.encode(xml.replace(/<dimension ref="[^"]+"/, '<dimension ref="A1:BL' + (values.length + 1) + '"')
    .replace('</sheetData>', inserted + '</sheetData>'))
  return pack(members)
}
