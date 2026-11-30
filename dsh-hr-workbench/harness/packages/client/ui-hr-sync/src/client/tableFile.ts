/** Read a spreadsheet file (.xlsx, .csv, .tsv, .txt) into rows of text in the browser, with no third-party library. */

export const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_ROWS = 5000
const MAX_INFLATED = 40 * 1024 * 1024
const ZIP_END = 0x06054b50
const ZIP_ENTRY = 0x02014b50

interface Entry { readonly method: number; readonly size: number; readonly offset: number }

function zipEntries(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === ZIP_END) { end = i; break }
  }
  if (end < 0) throw new Error('format')
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const names = new TextDecoder()
  const out = new Map<string, Entry>()
  for (let n = 0; n < count && at + 46 <= bytes.length; n += 1) {
    if (view.getUint32(at, true) !== ZIP_ENTRY) break
    const nameLength = view.getUint16(at + 28, true)
    out.set(names.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
      method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), offset: view.getUint32(at + 42, true),
    })
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return out
}

async function zipText(bytes: Uint8Array, entry: Entry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true)
  const data = bytes.subarray(start, start + entry.size)
  let raw: Uint8Array
  if (entry.method === 0) raw = data
  else if (entry.method === 8) {
    raw = new Uint8Array(await new Response(new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())
  } else throw new Error('format')
  if (raw.length > MAX_INFLATED) throw new Error('big')
  return new TextDecoder().decode(raw)
}

const xml = (text: string): Document => new DOMParser().parseFromString(text, 'application/xml')
const DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
])

function columnIndex(ref: string): number {
  let n = 0
  for (const ch of ref.replace(/[0-9]/g, '')) n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

function dateText(serial: number): string {
  const d = new Date(Math.round((serial - 25569) * 86400000))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

/**
 * Read the first worksheet of an .xlsx file.
 * @param bytes - the file content.
 * @returns rows of cell text; dates are written as yyyy-mm-dd.
 */
export async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  const files = zipEntries(bytes)
  const text = async (name: string): Promise<string | null> => {
    const entry = files.get(name)
    return entry ? zipText(bytes, entry) : null
  }
  const shared: string[] = []
  const strings = await text('xl/sharedStrings.xml')
  if (strings) for (const si of xml(strings).querySelectorAll('si')) shared.push([...si.querySelectorAll(':scope > t, :scope > r > t')].map(t => t.textContent ?? '').join(''))
  const dateStyles = new Set<number>()
  const styles = await text('xl/styles.xml')
  if (styles) {
    const doc = xml(styles)
    const custom = new Map([...doc.querySelectorAll('numFmts > numFmt')].map(f => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? ''] as const))
    ;[...doc.querySelectorAll('cellXfs > xf')].forEach((xf, index) => {
      const id = Number(xf.getAttribute('numFmtId'))
      if (DATE_FORMATS.has(id) || /[ymd]/i.test((custom.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, ''))) dateStyles.add(index)
    })
  }
  let path = 'xl/worksheets/sheet1.xml'
  const book = await text('xl/workbook.xml')
  const rels = await text('xl/_rels/workbook.xml.rels')
  const first = book ? xml(book).querySelector('sheets > sheet') : null
  const id = first?.getAttribute('r:id')
  const target = rels && id ? [...xml(rels).querySelectorAll('Relationship')].find(r => r.getAttribute('Id') === id)?.getAttribute('Target') : null
  if (target) path = target.startsWith('/') ? target.slice(1) : 'xl/' + target
  const sheet = await text(path)
  if (!sheet) throw new Error('format')
  const grid: string[][] = []
  for (const row of xml(sheet).querySelectorAll('sheetData > row')) {
    if (grid.length >= MAX_ROWS) break
    const cells: string[] = []
    let next = 0
    for (const c of row.querySelectorAll(':scope > c')) {
      const ref = c.getAttribute('r')
      const at = ref ? columnIndex(ref) : next
      const kind = c.getAttribute('t')
      const raw = c.querySelector(':scope > v')?.textContent ?? ''
      let value = raw
      if (kind === 's') value = shared[Number(raw)] ?? ''
      else if (kind === 'inlineStr') value = [...c.querySelectorAll(':scope > is t')].map(t => t.textContent ?? '').join('')
      else if (kind === 'b') value = raw === '1' ? 'TRUE' : 'FALSE'
      else if (!kind || kind === 'n') {
        const serial = Number(raw)
        if (raw && Number.isFinite(serial) && dateStyles.has(Number(c.getAttribute('s') ?? -1))) value = dateText(serial)
      }
      while (cells.length < at) cells.push('')
      cells[at] = value.trim()
      next = at + 1
    }
    grid.push(cells)
  }
  return grid
}

/** Split delimited text into rows, honouring quoted cells that contain the delimiter or line breaks. */
export function parseDelimited(text: string): string[][] {
  // The delimiter is the one used most in the first record, not counting what sits inside quotes.
  const counts: Record<string, number> = { '\t': 0, ',': 0, ';': 0 }
  let inQuotes = false
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes
    else if (!inQuotes && (ch === '\n' || ch === '\r')) break
    else if (!inQuotes && ch in counts) counts[ch] = (counts[ch] ?? 0) + 1
  }
  const delimiter = Object.keys(counts).reduce((best, key) => ((counts[key] ?? 0) > (counts[best] ?? 0) ? key : best), '\t')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1 } else quoted = false } else cell += ch
    } else if (ch === '"' && !cell) quoted = true
    else if (ch === delimiter) { row.push(cell.trim()); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1
      row.push(cell.trim())
      rows.push(row)
      row = []
      cell = ''
      if (rows.length >= MAX_ROWS) return rows
    } else cell += ch
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row) }
  return rows
}

function decode(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '') }
  catch { return new TextDecoder('gb18030').decode(bytes) }
}

/**
 * Read a table file chosen by the user.
 * @param file - an .xlsx, .csv, .tsv or .txt file.
 * @returns the rows of text.
 * @throws Error with message `xls` (old binary format), `big` (too large) or `format` (unreadable).
 */
export async function readTable(file: File): Promise<string[][]> {
  if (file.size > MAX_FILE_BYTES) throw new Error('big')
  const name = file.name.toLowerCase()
  if (name.endsWith('.xls')) throw new Error('xls')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (name.endsWith('.xlsx')) return readXlsx(bytes)
  if (/\.(csv|tsv|txt)$/.test(name)) return parseDelimited(decode(bytes))
  throw new Error('format')
}
