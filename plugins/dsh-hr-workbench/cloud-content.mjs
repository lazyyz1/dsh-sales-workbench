/** Feishu Base, Sheets and Docx adapters for reviewable document content. */
import { createHash } from 'node:crypto'
import { identifier, int, jsonObject } from './shared.mjs'
import { FeishuRejected } from './cloud-transport.mjs'

export const absent = Object.freeze({ _feishu_absent: true })
const editable = new Set([1, 2, 3, 5, 7])
const personal = /证件|身份证|手机号|电话|地址|住址|邮箱|工资|薪资|银行卡|账号|私密|应聘|简历|附件|照片/iu
export const restrictedColumn = (field) => Boolean(field?.sensitive || personal.test(field?.label ?? field?.name ?? '') || [11, 13, 17].includes(field?.type))
export const compact = value => JSON.stringify(value, (_, v) => {
  if (!jsonObject(v)) return v
  return Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]]))
})
export const cloudHash = value => createHash('sha256').update(compact(value)).digest('hex')
export const same = (a, b) => compact(a) === compact(b)
const reject = message => { throw new CloudConflict(message) }
export class CloudConflict extends Error {}
export const bindingOf = row => row.binding ? JSON.parse(row.binding) : {}
export const tablePath = row => '/open-apis/bitable/v1/apps/' + row.source_token + '/tables/' + row.table_id
const dictionary = () => Object.create(null)
const isId = value => identifier(value) && !['__proto__', 'constructor', 'prototype'].includes(value)
const checkId = id => { if (!isId(id)) reject('飞书返回了无效的资源标识'); return id }

export async function pages(api, method, path, { data, list = 'items', pageSize = 100, query = {}, limit = 50_000 } = {}) {
  const out = [], cursors = new Set()
  let cursor
  for (let page = 0; page < 500; page++) {
    const result = await api.request(method, path, data, { ...query, page_size: pageSize, ...(cursor && { page_token: cursor }) })
    if (!Array.isArray(result[list]) || typeof result.has_more !== 'boolean' || out.length + result[list].length > limit) {
      reject('飞书文档分页不完整或超过审核容量')
    }
    out.push(...result[list])
    if (!result.has_more) return out
    cursor = result.page_token
    if (typeof cursor !== 'string' || !cursor || cursor.length > 8192 || cursors.has(cursor)) reject('飞书分页没有继续推进')
    cursors.add(cursor)
  }
  reject('飞书文档超过完整读取范围')
}

export async function namedFields(api, row) {
  const raw = await pages(api, 'GET', tablePath(row) + '/fields', { limit: 500 })
  const result = new Map()
  for (const item of raw) {
    const id = checkId(item.field_id)
    if (result.has(id) || typeof item.field_name !== 'string') reject('飞书字段映射无效')
    result.set(id, item)
  }
  return result
}

export async function baseColumns(api, row) {
  const binding = bindingOf(row), fields = await namedFields(api, row)
  const order = (binding.columns ?? []).map(field => checkId(field.id))
  if (!order.length || order.some(id => !fields.has(id)) || new Set(order).size !== order.length) reject('请配置显示字段并核对字段映射')
  const columns = dictionary(), select_options = dictionary(), select_option_colors = dictionary()
  for (const id of order) {
    const item = fields.get(id)
    columns[id] = { name: item.field_name, type: item.type, edit: editable.has(item.type) }
    const options = (Array.isArray(item.property?.options) ? item.property.options : []).filter(opt => typeof opt?.name === 'string')
    if (item.type === 3) select_options[id] = options.map(opt => opt.name)
    const colors = Object.fromEntries(options.filter(opt => int(opt.color, 0, 54)).map(opt => [opt.name, opt.color]))
    if (Object.keys(colors).length) select_option_colors[id] = colors
  }
  return { columns, column_order: order, allow_delete: order.length === fields.size,
    ...(Object.keys(select_options).length && { select_options }),
    ...(Object.keys(select_option_colors).length && { select_option_colors }) }
}

function snapshot(title, kind) {
  return { title, kind, columns: dictionary(), rows: dictionary(), order: [], views: dictionary(), guard: dictionary() }
}
const assignFields = (values, columns) => Object.fromEntries(Object.entries(columns).map(([key, column]) =>
  [key, Object.hasOwn(values, column.name) ? values[column.name] : absent]))

export async function readBaseRecord(api, row, key, automatic = false, missingOk = false) {
  checkId(key)
  let payload
  try {
    payload = await api.request('POST', tablePath(row) + '/records/batch_get', { record_ids: [key], automatic_fields: automatic })
  } catch (error) {
    if (missingOk && error instanceof FeishuRejected && error.feishuCode === '1254043') return null
    throw error
  }
  if (payload.absent_record_ids?.includes(key) && missingOk) return null
  if (payload.forbidden_record_ids?.includes(key)) reject('飞书应用无权读取该记录')
  const actual = payload.records?.[0]
  if (payload.records?.length !== 1 || actual.record_id !== key || !jsonObject(actual.fields)) reject('飞书未完整返回待核对记录')
  return actual
}

async function readBase(api, row) {
  const from = bindingOf(row)
  const doc = { ...snapshot(row.source_title, 'bitable'), ...await baseColumns(api, row) }
  const field_names = doc.column_order.map(id => doc.columns[id].name)
  const include = records => records.map(record => {
    const id = checkId(record.record_id)
    if (!jsonObject(record.fields)) reject('飞书记录字段不完整')
    const fields = assignFields(record.fields, doc.columns)
    if (Object.hasOwn(doc.rows, id) && !same(doc.rows[id], fields)) reject('读取视图期间记录发生变化')
    if (!Object.hasOwn(doc.rows, id)) doc.order.push(id)
    doc.rows[id] = fields
    return id
  })
  const views = from.views ?? []
  if (views.length > 200) reject('视图超过审核限制')
  if (!views.length) include(await pages(api, 'POST', tablePath(row) + '/records/search', { data: { field_names }, pageSize: 500 }))
  else {
    const metadata = new Map((await pages(api, 'GET', tablePath(row) + '/views', { limit: 300 })).map(v => [v.view_id, v.view_name]))
    for (const view of views) {
      const id = checkId(view.id)
      if (!metadata.has(id)) reject('来源视图已移除，请核对关联')
      const found = await pages(api, 'POST', tablePath(row) + '/records/search', { data: { field_names, view_id: id }, pageSize: 500 })
      doc.views[id] = { name: metadata.get(id), keys: [...new Set(include(found))] }
    }
  }
  return doc
}

const blockKinds = { 2: 'text', 3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4', 7: 'heading5', 8: 'heading6',
  9: 'heading7', 10: 'heading8', 11: 'heading9', 12: 'bullet', 13: 'ordered', 15: 'quote', 17: 'todo' }

async function readDoc(api, row) {
  const token = row.source_token, path = '/open-apis/docx/v1/documents/' + token
  const meta = (await api.request('GET', path)).document
  if (typeof meta?.title !== 'string' || !int(meta?.revision_id, 0)) reject('飞书文档版本无效')
  const raw = await pages(api, 'GET', path + '/blocks', { query: { document_revision_id: meta.revision_id }, pageSize: 500 })
  const blocks = new Map()
  for (const item of raw) {
    const key = checkId(item.block_id)
    if (blocks.has(key)) reject('飞书文档结构有重复块')
    blocks.set(key, item)
  }
  const root = blocks.get(token)
  if (!root || !Array.isArray(root.children)) reject('飞书文档正文结构不完整')
  const doc = { ...snapshot(meta.title, 'docx'), rev: meta.revision_id,
    columns: { content: { name: '正文', edit: true, type: 1 } } }
  const visited = new Set(), pending = [...root.children].reverse()
  while (pending.length) {
    const key = pending.pop(), block = blocks.get(key)
    if (visited.has(key) || !block) reject('飞书文档结构不完整')
    visited.add(key)
    const kind = blockKinds[block.block_type], elements = block[kind]?.elements ?? []
    const text = kind ? elements.map(item => item.text_run?.content ?? '〔嵌入内容〕').join('') : '〔嵌入内容，请查看飞书原文〕'
    const simple = kind === 'text' && block.parent_id === token && !block.children?.length &&
      elements.every(item => Object.keys(item).length === 1 && typeof item.text_run?.content === 'string' &&
        !Object.values(item.text_run.text_element_style ?? {}).some(Boolean))
    doc.rows[key] = { content: text }
    doc.guard[key] = { hash: cloudHash(block), type: kind ?? '', edit: simple,
      index: simple ? root.children.indexOf(key) : doc.order.length }
    doc.order.push(key)
    pending.push(...[...(block.children ?? [])].reverse())
  }
  if (visited.size !== blocks.size - 1) reject('飞书文档结构未完整核对')
  return doc
}

export async function sheetUnits(api, row) {
  const result = await api.request('GET', '/open-apis/sheets/v3/spreadsheets/' + row.source_token + '/sheets/query')
  if (!Array.isArray(result.sheets) || result.sheets.some(item => !isId(item.sheet_id)) ||
      new Set(result.sheets.map(item => item.sheet_id)).size !== result.sheets.length) reject('飞书工作表目录不完整')
  return result.sheets
}
function letters(value) {
  let label = ''
  for (let n = value; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label
  return label
}
function cellCoordinates(cell) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,5})$/.exec(cell)
  return match ? [Number(match[2]), [...match[1]].reduce((sum, v) => sum * 26 + v.charCodeAt(0) - 64, 0)] : null
}
async function readSheet(api, row, unit) {
  const sheet = (await sheetUnits(api, row)).find(item => item.sheet_id === unit)
  if (!sheet) reject('飞书工作表已移除')
  const { row_count: rows, column_count: cols } = sheet.grid_properties ?? {}
  if (!int(rows, 1) || !int(cols, 1, 1000) || rows * cols > 500_000) reject('工作表超出完整读取范围')
  const doc = { ...snapshot(sheet.title, 'sheet'), columns: { value: { name: '单元格值', edit: true, type: 1 } },
    grid: [rows, cols], merges: sheet.merges ?? [] }
  const base = '/open-apis/sheets/v2/spreadsheets/' + row.source_token + '/values/'
  for (let row = 1; row <= rows; row += 100) for (let col = 1; col <= cols; col += 50) {
    const range = unit + '!' + letters(col) + row + ':' + letters(Math.min(cols, col + 49)) + Math.min(rows, row + 99)
    const data = await api.request('GET', base + range, undefined, { valueRenderOption: 'Formula' })
    const values = data.valueRange
    const revision = data.revision ?? values?.revision
    if (!values || revision === undefined || doc.rev !== undefined && doc.rev !== revision) reject('飞书工作表读取期间发生变化')
    doc.rev = revision
    for (const [i, cells] of (values.values ?? []).entries()) for (const [j, value] of (cells ?? []).entries()) {
      if (value === null || value === '') continue
      const key = letters(col + j) + (row + i)
      doc.rows[key] = { value }
      doc.order.push(key)
    }
  }
  return doc
}

export async function readCloud(api, row, unit) {
  checkId(row.source_token)
  if (row.source_type !== 'sheet' && unit !== 'main') reject('请选择当前文档的正文')
  const doc = row.source_type === 'bitable' ? await readBase(api, row) : row.source_type === 'docx' ? await readDoc(api, row) :
    row.source_type === 'sheet' ? await readSheet(api, row, unit) : reject('当前资源只能在飞书原件中打开')
  if (Buffer.byteLength(compact(doc)) > 8 * 1024 * 1024) reject('内容超过单次完整审核容量')
  return doc
}

export function simpleCloudValue(value) {
  if (Array.isArray(value) && value.every(item => item?.type === 'text' && typeof item.text === 'string')) return value.map(item => item.text).join('')
  return value
}

function stable(value, type) {
  return type === 17 && Array.isArray(value) ? value.map(item => jsonObject(item) ?
    Object.fromEntries(Object.entries(item).filter(([key]) => !['url', 'tmp_url'].includes(key))) : item) : value
}

export async function fullDeleteFingerprint(api, row, doc, key) {
  const fields = await namedFields(api, row), record = await readBaseRecord(api, row, key, true)
  const schema = Object.fromEntries([...fields].map(([id, item]) => [id, [item.field_name, item.type]]))
  if (!int(record.last_modified_time, 0)) reject('飞书没有返回可用的完整删除版本')
  for (const [id, field] of Object.entries(doc.columns)) {
    if (!same(schema[id], [field.name, field.type]) ||
        !same(stable(doc.rows[key][id], field.type),
          stable(Object.hasOwn(record.fields, field.name) ? record.fields[field.name] : absent, field.type))) {
      reject('飞书记录或字段已变化，请重新核对删除')
    }
  }
  const types = new Map(Object.values(schema))
  const values = Object.fromEntries(Object.entries(record.fields).map(([name, data]) => [name, stable(data, types.get(name))]))
  return { fingerprint: cloudHash([schema, record.last_modified_time, values]),
    hidden_fields: Math.max(0, fields.size - Object.keys(doc.columns).length) }
}

export function validateCloud(doc, body) {
  const { op, key = '', field = '', value, fields } = body
  if (!['add', 'edit', 'delete'].includes(op) || typeof key !== 'string' || key && !isId(key) ||
      fields !== undefined && (doc.kind !== 'bitable' || op === 'delete' || !jsonObject(fields) || !Object.keys(fields).length ||
      Object.keys(fields).length > 40)) reject('请核对云文档修改目标和字段')
  const row = doc.rows[key]
  if (op !== 'add' && !row || op === 'add' && key && row) reject('该目标已变化，请重新读取')
  if (doc.kind === 'bitable' && op === 'add' && key || doc.kind === 'docx' && op === 'add' && key) reject('请在文档末尾新增内容')
  if (doc.kind === 'docx' && op !== 'add' && !doc.guard[key]?.edit) reject('结构化或富文本内容须在飞书原文编辑')
  if (doc.kind === 'sheet') {
    const cell = cellCoordinates(key)
    if (doc.merges?.length || !cell || cell[0] > doc.grid[0] || cell[1] > doc.grid[1] ||
        typeof row?.value === 'object' || typeof row?.value === 'string' && row.value.startsWith('=')) {
      reject('此单元格的公式、富文本或合并区域须在原表编辑')
    }
  }
  if (op === 'delete') return null
  const changes = fields ?? { [field]: value }
  for (const [id, next] of Object.entries(changes)) {
    const column = Object.hasOwn(doc.columns, id) ? doc.columns[id] : null
    const prior = row?.[id]
    const valid = typeof next === 'string' && next.length <= 120_000 || typeof next === 'number' && Number.isFinite(next) || typeof next === 'boolean'
    if (!column?.edit || !valid || doc.kind === 'bitable' && prior && !prior._feishu_absent && typeof simpleCloudValue(prior) === 'object') {
      reject('不可用普通值覆盖只读或复杂字段')
    }
    if (column.type === 7 && typeof next !== 'boolean' || [2, 5].includes(column.type) && typeof next !== 'number' ||
        doc.kind !== 'sheet' && [1, 3].includes(column.type) && typeof next !== 'string' ||
        doc.kind === 'sheet' && typeof next === 'string' && (!next || next.startsWith('='))) reject('写入值与字段类型不一致')
    if (column.type === 3 && doc.select_options?.[id] && !doc.select_options[id].includes(next)) reject('请选择飞书现有单选项')
    if (op === 'add' && doc.kind === 'bitable' && /^(是否面试|是否已面试)$/.test(column.name) && !['是', '否'].includes(next)) {
      reject('是否面试只能填写是或否')
    }
  }
  return changes
}

export async function writeCloud(api, row, unit, doc, change, operationId) {
  const { op, key, values } = change
  if (doc.kind === 'bitable') {
    const path = tablePath(row) + '/records'
    if (op === 'delete') { await api.request('DELETE', path + '/' + key); return key }
    const fields = Object.fromEntries(Object.entries(values).map(([id, value]) => [doc.columns[id].name, value]))
    if (op === 'add') return checkId((await api.request('POST', path, { fields }, { client_token: operationId })).record?.record_id)
    await api.request('PUT', path + '/' + key, { fields })
    return key
  }
  if (doc.kind === 'docx') {
    const token = row.source_token, path = '/open-apis/docx/v1/documents/' + token + '/blocks/'
    const query = { document_revision_id: doc.rev, client_token: operationId }
    const elements = [{ text_run: { content: values?.content } }]
    if (op === 'add') return checkId((await api.request('POST', path + token + '/children',
      { index: -1, children: [{ block_type: 2, text: { elements } }] }, query)).children?.[0]?.block_id)
    if (op === 'delete') {
      const at = doc.guard[key].index
      await api.request('DELETE', path + token + '/children/batch_delete', { start_index: at, end_index: at + 1 }, query)
    } else await api.request('PATCH', path + key, { update_text_elements: { elements } }, query)
    return key
  }
  await api.request('PUT', '/open-apis/sheets/v2/spreadsheets/' + row.source_token + '/values',
    { valueRange: { range: unit + '!' + key + ':' + key, values: [[op === 'delete' ? '' : values.value]] } })
  return key
}

export function confirmedCloud(doc, after, change, actual) {
  if (change.op === 'delete') return !Object.hasOwn(after.rows, actual)
  return Object.entries(change.values).every(([id, expected]) => {
    const observed = simpleCloudValue(after.rows[actual]?.[id])
    return same(observed, expected) || doc.kind === 'bitable' && expected === '' && (observed === null || observed?._feishu_absent)
  })
}

/** Advance only the verified target. Independent remote edits remain visible as later sync differences. */
export function advanceCloud(before, after, actual) {
  function order(previous, observed) {
    const retained = previous.filter(id => id !== actual)
    const position = observed.indexOf(actual)
    if (position < 0) return retained
    const preceding = observed.slice(0, position).findLast(id => retained.includes(id))
    if (preceding) retained.splice(retained.indexOf(preceding) + 1, 0, actual)
    else retained.unshift(actual)
    return retained
  }
  const rows = { ...before.rows }, guard = { ...before.guard }
  if (Object.hasOwn(after.rows, actual)) rows[actual] = after.rows[actual]
  else delete rows[actual]
  if (Object.hasOwn(after.guard, actual)) guard[actual] = after.guard[actual]
  else delete guard[actual]
  if (before.kind === 'docx') {
    for (const [id, info] of Object.entries(guard)) {
      if (id !== actual && info.hash === after.guard[id]?.hash) guard[id] = { ...info, index: after.guard[id].index }
    }
  }
  const views = Object.fromEntries(Object.entries(before.views).map(([id, entry]) =>
    [id, { ...entry, keys: order(entry.keys, after.views[id]?.keys ?? []) }]))
  return { ...before, rows, guard, views, order: order(before.order, after.order),
    ...(Object.hasOwn(after, 'rev') && { rev: after.rev }) }
}
