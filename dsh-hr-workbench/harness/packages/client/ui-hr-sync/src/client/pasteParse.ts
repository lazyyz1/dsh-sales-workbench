/** Recognise pasted candidate details (Excel rows, tables with a header, or "name: value" lines) as table fields. */

export type PasteKind = 'text' | 'number' | 'bool' | 'yes-no' | 'date'
export interface PasteColumn { readonly id: string; readonly name: string; readonly kind: PasteKind }
/** The single item of a list, or undefined when it has none or several. */
const only = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined)
export interface Parsed {
  /** One map of field id to the cell text for each recognised record. */
  readonly rows: readonly Record<string, string>[]
  /** Lines or header cells that matched no field. */
  readonly unmatched: readonly string[]
  /** Things the person should double-check: values were placed by position, or one text was split into several records. */
  readonly warnings: readonly Warning[]
  /** For a table with a header: which column of the pasted table went to which field. */
  readonly mapped: readonly { readonly label: string; readonly field: string }[]
}
export type Warning = 'positional' | 'repeat' | 'merged' | 'guessed' | 'foreign' | 'sparse'

const TRUE = /^(是|已|true|yes|y|1|√|✓|✔|通过)$/i
const FALSE = /^(否|未|false|no|n|0|×|✗|✘|不通过)$/i

/**
 * Convert typed text to the value Feishu expects for a field kind.
 * @param kind - the field type.
 * @param raw - text as typed or pasted.
 * @returns the value and whether the text could be read as that kind.
 */
export function coerce(kind: PasteKind, raw: string): { ok: boolean; value: unknown } {
  const text = raw.trim()
  if (kind === 'number') {
    const n = Number(text.replace(/[,\s，]/g, ''))
    return text && Number.isFinite(n) ? { ok: true, value: n } : { ok: false, value: raw }
  }
  if (kind === 'bool' || kind === 'yes-no') {
    if (TRUE.test(text)) return { ok: true, value: kind === 'bool' ? true : '是' }
    if (FALSE.test(text)) return { ok: true, value: kind === 'bool' ? false : '否' }
    return { ok: false, value: raw }
  }
  if (kind === 'date') {
    const iso = isoDate(text)
    const time = iso ? Date.parse(iso + 'T00:00:00+08:00') : NaN
    return Number.isFinite(time) ? { ok: true, value: time } : { ok: false, value: raw }
  }
  return { ok: true, value: raw }
}

function isoDate(text: string): string | null {
  const match = /^(\d{4})[./\-年](\d{1,2})[./\-月](\d{1,2})日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(text)
    ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text)
  if (!match) return null
  const [, y, m, d] = match
  const month = Number(m)
  const day = Number(d)
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null
}

/** Rewrite recognised text in the form the input control shows; text that cannot be read is kept as typed. */
export function normalize(kind: PasteKind, raw: string): string {
  const text = raw.trim()
  if (kind === 'date') return isoDate(text) ?? text
  if (kind === 'bool' || kind === 'yes-no') return TRUE.test(text) ? 'true' : FALSE.test(text) ? 'false' : text
  if (kind === 'number') { const done = coerce('number', text); return done.ok ? String(done.value) : text }
  return text
}

export type Known = ReadonlyMap<string, ReadonlySet<string>>

const SURNAMES = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农司卓古吉缪简车项连芦麦褚闵'
const COMPOUND = ['欧阳', '司马', '上官', '诸葛', '东方', '皇甫', '尉迟', '公孙', '慕容', '令狐', '夏侯', '长孙', '宇文', '司徒', '轩辕', '端木', '独孤', '南宫']
const isName = (token: string): boolean => /^[\u4e00-\u9fa5·]{2,4}$/.test(token) && (SURNAMES.includes(token[0] ?? '') || COMPOUND.some(c => token.startsWith(c)))
const plainWord = (token: string): boolean => /^[\u4e00-\u9fa5A-Za-z·（）()]{1,12}$/.test(token)

/**
 * Place short lines that carry no field names, such as "胡浩 拍剪", using what the table already holds and a surname check.
 * A line becomes a record only if it contains a person's name; sentences and anything with digits or punctuation are left alone.
 */
function readLoose(
  lines: readonly string[], columns: readonly PasteColumn[], known: Known,
): { rows: Record<string, string>[]; left: string[] } {
  const rows: Record<string, string>[] = []
  const left: string[] = []
  const who = columns[0]
  if (!who) return { rows, left: [...lines] }
  for (const line of lines) {
    const tokens = line.split(/[\s,，、;；|/]+/).filter(Boolean)
    const sentence = /[。！？!?]/.test(line) || line.length > 60
    if (!tokens.length || tokens.length > 8 || tokens.some(t => t.length > 12) || sentence) { left.push(line); continue }
    const taken: Record<string, string> = {}
    const rest: string[] = []
    const strays: string[] = []
    for (const token of tokens) {
      const owners = columns.filter(c => c.id !== who.id && known.get(c.id)?.has(token))
      const bools = columns.filter(c => c.kind === 'bool' || c.kind === 'yes-no')
      const dates = columns.filter(c => c.kind === 'date')
      const owner = only(owners)
      const bool = only(bools)
      const date = only(dates)
      if (owner && !(owner.id in taken)) taken[owner.id] = token
      else if (!/^\d+$/.test(token) && coerce('bool', token).ok && bool && !(bool.id in taken)) taken[bool.id] = token
      else if (coerce('date', token).ok && date && !(date.id in taken)) taken[date.id] = token
      else rest.push(token)
    }
    const names = rest.filter(isName)
    const firstName = names[0]
    if (firstName === undefined) { left.push(line); continue }
    // Several names and nothing else: each name is its own person.
    if (names.length === rest.length && !Object.keys(taken).length && names.length > 1) {
      for (const name of names) rows.push({ [who.id]: name })
      continue
    }
    const row: Record<string, string> = { ...taken, [who.id]: firstName }
    // Only one unknown word is placed (in the first free text field, normally the job); the rest are left for the person to fill.
    const free = columns.filter(c => c.kind === 'text' && c.id !== who.id && !(c.id in row))
    for (const token of rest.filter(t => t !== names[0])) {
      const column = plainWord(token) ? free.shift() : undefined
      if (column && !Object.keys(row).some(id => !(id in taken) && id !== who.id)) row[column.id] = token
      else strays.push(token)
    }
    rows.push(row)
    left.push(...strays)
  }
  return { rows, left }
}

const squash = (text: string): string => text.toLowerCase().replace(/[\s:：_\-*()（）【】[\]]/g, '').replace(/职位|职务/g, '岗位').replace(/名字/g, '姓名')
// "姓名（中文）" and "部门（全路径）" are compared by what stands before the bracket.
const norm = (text: string): string => squash(text.replace(/[（(【[][^）)】\]]*[）)】\]]/g, '')) || squash(text)

function inOrder(small: string, big: string): boolean {
  let at = 0
  for (const ch of big) if (ch === small[at]) at += 1
  return at === small.length
}

/**
 * Find the fields a label could mean, and how well: 3 exact, 2 contained, 1 letters in order.
 * One item is a match, several are ambiguous.
 */
function lookupScored<T extends { readonly name: string }>(label: string, columns: readonly T[]): { items: readonly T[]; level: number } {
  const key = norm(label)
  if (!key) return { items: [], level: 0 }
  const exact = columns.find(c => norm(c.name) === key)
  if (exact) return { items: [exact], level: 3 }
  if (key.length < 2) return { items: [], level: 0 }
  const contained = columns.filter(c => norm(c.name).includes(key) || (norm(c.name).length >= 2 && key.includes(norm(c.name))))
  if (contained.length) return { items: contained, level: 2 }
  const spread = columns.filter(c => key.length >= 3 && inOrder(key, norm(c.name)))
  return { items: spread, level: spread.length ? 1 : 0 }
}

function lookup<T extends { readonly name: string }>(label: string, columns: readonly T[]): readonly T[] {
  return lookupScored(label, columns).items
}

// A looser match counts only when it points at exactly one field, so "日期" never guesses between two date fields.
function match(label: string, columns: readonly PasteColumn[]): PasteColumn | undefined {
  const found = lookup(label, columns)
  return found.length === 1 ? found[0] : undefined
}

function lineSplit(line: string): [string, string] | null {
  const pair = /^(.{1,20}?)\s*[:：=]\s*(.*)$/.exec(line) ?? /^(\S{1,20})\s{2,}(.+)$/.exec(line)
  return pair ? [pair[1] ?? '', pair[2] ?? ''] : null
}

/**
 * Recognise pasted text as one or more records.
 * Blank lines separate people, and a field that appears again starts the next person, so one person's values never overwrite another's.
 * @param text - what was pasted.
 * @param columns - the table fields that may be filled, in table order.
 * @param known - values already used in the table per field, which lets a bare "胡浩 拍剪" be told apart without field names.
 * @returns records keyed by field id, anything that could not be placed, and what to double-check.
 */
export function parsePaste(text: string, columns: readonly PasteColumn[], known: Known = new Map()): Parsed {
  const lines = text.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim())
  if (!lines.length) return { rows: [], unmatched: [], warnings: [], mapped: [] }
  const unmatched: string[] = []
  const warnings = new Set<Warning>()
  const clean = (cells: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [id, raw] of Object.entries(cells)) {
      const col = columns.find(c => c.id === id)
      if (col && raw.trim()) out[id] = normalize(col.kind, raw)
    }
    return out
  }
  if (lines.some(l => l.includes('\t'))) {
    const grid = lines.map(l => l.split('\t').map(c => c.trim()))
    const first = grid[0] ?? []
    const hits = first.map((cell) => {
      const found = cell ? lookupScored(cell, columns) : null
      const col = found ? only(found.items) : undefined
      return found && col ? { col, level: found.level } : null
    })
    const matched = hits.filter(Boolean).length
    const present = first.filter(Boolean)
    const labels = present.every(cell => cell.length <= 14 && !/\d/.test(cell))
    const header = grid.length > 0 && matched >= 1 && (grid.length > 1 || matched >= 2)
      && (matched >= 2 || matched >= Math.ceil(present.length / 2) || labels)
    // A row of four or more plain labels that names none of this table's fields is another table's header, not a person.
    if (!header && present.length >= 4 && labels && matched === 0 && !isName(first[0] ?? '')) {
      return { rows: [], unmatched: present, warnings: ['foreign'], mapped: [] }
    }
    // When two columns fit one field, the closer name wins and the other stays unused.
    const winner = new Map<string, number>()
    hits.forEach((hit, i) => {
      if (!hit) return
      const held = winner.get(hit.col.id)
      if (held === undefined || hit.level > (hits[held]?.level ?? 0)) winner.set(hit.col.id, i)
    })
    const picks = first.map((_, i) => { const hit = hits[i]; return hit && winner.get(hit.col.id) === i ? hit.col : undefined })
    const mapped = header ? first.flatMap((cell, i) => {
      const pick = picks[i]
      return cell && pick ? [{ label: cell, field: pick.name }] : []
    }) : []
    const body = header ? grid.slice(1) : grid
    if (header) {
      first.forEach((cell, i) => { if (cell && !picks[i]) unmatched.push(cell) })
      if (present.length >= 8 && mapped.length / present.length < 0.25) warnings.add('sparse')
    } else warnings.add('positional')
    const rows = body.map((cells) => {
      const row: Record<string, string> = {}
      cells.forEach((cell, i) => {
        const col = header ? picks[i] : columns[i]
        if (col && cell) row[col.id] = cell
      })
      return clean(row)
    }).filter(r => Object.keys(r).length)
    return { rows, unmatched, warnings: [...warnings], mapped }
  }
  const rows: Record<string, string>[] = []
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    let parts = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    const single = only(parts)
    if (single !== undefined && (single.match(/[:：]/g) ?? []).length >= 2) {
      parts = single.split(/[，,；;]|\s{2,}/).map(p => p.trim()).filter(Boolean)
    }
    const identity = columns[0]
    const named = parts.some((line) => {
      const k = lineSplit(line)
      return Boolean(identity && k && match(k[0], columns)?.id === identity.id)
    })
    const loose: string[] = []
    let row: Record<string, string> = {}
    const finish = (): void => {
      const done = clean(row)
      if (Object.keys(done).length) rows.push(done)
      row = {}
    }
    for (const line of parts) {
      const pair = lineSplit(line)
      const col = pair ? match(pair[0], columns) : undefined
      if (pair && col && pair[1].trim()) {
        if (col.id in row && (col.id === identity?.id || !named)) { finish(); warnings.add('repeat') }
        if (col.id in row) { row[col.id] = `${row[col.id] ?? ''}；${pair[1].trim()}`; warnings.add('merged') }
        else row[col.id] = pair[1].trim()
      } else if (/[:：=]/.test(line)) unmatched.push(line)
      else loose.push(line)
    }
    finish()
    const guessed = readLoose(loose, columns, known)
    rows.push(...guessed.rows.map(clean))
    unmatched.push(...guessed.left)
    if (guessed.rows.length) warnings.add('guessed')
  }
  return { rows, unmatched, warnings: [...warnings], mapped: [] }
}

export interface TableField {
  readonly id: string
  readonly name: string
  readonly selected: boolean
  readonly editable: boolean
  /** Option names from Feishu for single-select fields. */
  readonly options?: readonly string[]
}
/** Why a pasted line or header cell was not placed in the grid. */
export interface Unused {
  readonly text: string
  readonly reason: 'unselected' | 'readonly' | 'ambiguous' | 'duplicate' | 'none' | 'unknown'
  /** The table field the text names, when there is one. */
  readonly field?: string
}

/**
 * Explain each unused line using every field of the table, not only the ones the workbench syncs.
 * @param unmatched - lines or header cells that were not placed.
 * @param fields - all fields of the Base table.
 * @returns one entry per line with the reason.
 */
export function explainUnused(unmatched: readonly string[], fields: readonly TableField[]): readonly Unused[] {
  return unmatched.map((text): Unused => {
    const label = lineSplit(text.trim())?.[0] ?? text.trim()
    const found = lookup(label, fields)
    if (found.length > 1) return { text, reason: 'ambiguous' }
    const hit = found[0]
    if (!hit) return { text, reason: 'none' }
    if (!hit.selected) return { text, reason: 'unselected', field: hit.name }
    return { text, reason: hit.editable ? 'duplicate' : 'readonly', field: hit.name }
  })
}

/**
 * Turn rows read from a spreadsheet file into tab-separated text, starting at the header row.
 * Title rows above the header are dropped; the header is the early row whose cells name the most fields.
 * @param grid - rows of cell text.
 * @param columns - the table fields that may be filled.
 * @returns the text, and how many data rows it holds.
 */
export function gridToText(grid: readonly (readonly string[])[], columns: readonly PasteColumn[]): { text: string; rows: number } {
  const rows = grid.map(r => r.map(c => c.replace(/[\t\r\n]+/g, ' ').trim())).filter(r => r.some(Boolean))
  let start = 0
  let best = 0
  rows.slice(0, 10).forEach((row, index) => {
    const score = row.filter(cell => cell && match(cell, columns)).length
    if (score > best) { best = score; start = index }
  })
  const kept = best ? rows.slice(start) : rows
  return { text: kept.map(r => r.join('\t')).join('\n'), rows: Math.max(0, kept.length - (best ? 1 : 0)) }
}
