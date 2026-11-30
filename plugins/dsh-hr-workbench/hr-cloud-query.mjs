/** Read Feishu documents and records with the current actor's user grant. */
import { bindingOf, CloudConflict, namedFields, pages, readCloud, restrictedColumn, sheetUnits, simpleCloudValue, tablePath } from './cloud-content.mjs'
import { parseCloudLink } from './cloud-links.mjs'
import { FeishuRejected } from './cloud-transport.mjs'
import { redactHrText } from './hr-query.mjs'
import { fail, identifier, int, ok, today, validDay } from './shared.mjs'

const searchPath = '/open-apis/search/v2/doc_wiki/search'
const safeTypes = new Set([1, 2, 3, 4, 5, 7, 1005])
const pageSize = 20
const safeText = text => redactHrText(text).slice(0, 350)
const cleanTitle = text => safeText(String(text ?? '').replace(/<[^>]+>/g, ''))
class DocumentAccessDenied extends Error {}

async function checkView(api, input) {
  const result = await api.request('GET', '/open-apis/drive/v1/permissions/' + input.token + '/members/auth',
    undefined, { type: input.kind, action: 'view' })
  if (result.auth_result !== true) throw new DocumentAccessDenied()
}

async function resolve(api, input) {
  await checkView(api, input)
  if (input.kind !== 'wiki') return input
  const { node } = await api.request('GET', '/open-apis/wiki/v2/spaces/get_node', undefined, { token: input.token })
  if (!identifier(node?.obj_token)) throw new CloudConflict('飞书知识库节点不可读取')
  const target = { ...input, token: node.obj_token, kind: node.obj_type === 'sheets' ? 'sheet' : node.obj_type, title: node.title }
  if (!['doc', 'docx', 'bitable', 'sheet'].includes(target.kind)) throw new CloudConflict('此飞书节点没有支持的文档内容')
  await checkView(api, target)
  return target
}

function source(input, title, table, view) {
  const query = new URLSearchParams({ ...(table && { table }), ...(view && { view }) })
  return { name: cleanTitle(title), href: input.url + (query.size ? '?' + query : ''), read_at: new Date().toISOString() }
}

function cell(value, type) {
  const simple = simpleCloudValue(value)
  if (typeof simple === 'number') return [5, 1005].includes(type) && Math.abs(simple) <= 8.64e15 ? today(new Date(simple)) : simple
  if (typeof simple === 'boolean') return simple
  if (typeof simple === 'string') return safeText(simple)
  if (Array.isArray(simple)) return safeText(simple.map(item => typeof item === 'string' ? item : item?.text ?? item?.name ?? '').filter(Boolean).join('、'))
  return typeof simple?.text === 'string' ? safeText(simple.text) : null
}

function fieldsFor(meta, link, requested, recruitment, date) {
  const bound = new Map((bindingOf(link).columns ?? []).map(field => [field.id, field]))
  const eligible = [...meta.values()].filter(field => safeTypes.has(field.type) && !bound.get(field.field_id)?.sensitive &&
    (!restrictedColumn({ ...field, name: field.field_name }) && !restrictedColumn(bound.get(field.field_id)) ||
      recruitment && ['候选人姓名', '应聘岗位'].includes(field.field_name)))
  const select = name => eligible.find(field => field.field_id === name || field.field_name === name)
  if (requested?.length) {
    const fields = requested.map(select)
    if (fields.some(field => !field) || new Set(fields).size !== fields.length) throw new CloudConflict('请求的表格字段不存在或超出查询权限')
    return fields
  }
  const defaults = recruitment && !date ? ['候选人姓名', '应聘岗位'].map(select).filter(Boolean) : []
  const preferred = eligible.filter(field => bound.has(field.field_id))
  return (defaults.length ? defaults : preferred.length ? preferred : eligible).slice(0, 8)
}

async function baseRows(api, row, input, args, recruitment, signal) {
  const path = tablePath(row)
  const meta = await namedFields(api, row)
  const fields = fieldsFor(meta, row, args.fields, recruitment, args.date)
  if (!fields.length) return fail(422, '这张表没有可返回给会话的字段')
  const view = input.view ?? bindingOf(row).views?.[0]?.id
  if (view) await api.request('GET', path + '/views/' + view)
  const possibleDates = [...meta.values()].filter(field => [5, 1005].includes(field.type) || /日期/u.test(field.field_name))
  const dateFields = args.date ? fieldsFor(meta, row, args.date_field ? [args.date_field] : possibleDates.map(field => field.field_id), false, true)
    .filter(field => [5, 1005].includes(field.type) || /日期/u.test(field.field_name)) : []
  if (args.date && dateFields.length !== 1) return fail(422, dateFields.length ? '有多个日期字段，请指定业务日期列' : '请指定适用的业务日期列')
  const keys = [...new Set([...fields, ...dateFields])], names = fields.map(field => field.field_name)
  const page = args.page ?? 1, items = []
  let cursor, matched = 0, expected, more = false
  const cursors = new Set(), records = new Set()
  do {
    signal?.throwIfAborted()
    const data = await api.request('POST', path + '/records/search',
      { field_names: keys.map(field => field.field_name), ...(view && { view_id: view }) },
      { page_size: 500, ...(cursor && { page_token: cursor }) })
    const batch = data.items ?? (data.has_more === false && data.total === 0 ? [] : null)
    if (!Array.isArray(batch) || typeof data.has_more !== 'boolean' ||
        data.has_more && (!data.page_token || cursors.has(data.page_token))) throw new CloudConflict('飞书返回了不完整的表格分页')
    if (int(data.total, 0)) {
      if (expected !== undefined && expected !== data.total) throw new CloudConflict('读取期间记录数量已变化，请重试')
      expected = data.total
    }
    for (const item of batch) {
      if (!identifier(item.record_id) || records.has(item.record_id) || !item.fields || typeof item.fields !== 'object') {
        throw new CloudConflict('飞书返回了不完整或重复的记录')
      }
      records.add(item.record_id)
      const values = Object.fromEntries(keys.map(field => [field.field_name, cell(item.fields[field.field_name], field.type)]))
      const matches = !args.keyword || (recruitment && Object.hasOwn(values, '候选人姓名') ? values.候选人姓名 === args.keyword :
        Object.values(values).some(value => String(value ?? '').toLowerCase().includes(args.keyword.toLowerCase())))
      if (!matches || args.date && String(values[dateFields[0].field_name] ?? '').slice(0, 10) !== args.date ||
          args.record && args.record !== item.record_id) continue
      if (matched >= (page - 1) * pageSize && items.length < pageSize) items.push({ record: item.record_id,
        fields: Object.fromEntries(names.map(name => [name, values[name]])) })
      matched++
    }
    more = data.has_more
    cursor = data.page_token
    if (more) cursors.add(cursor)
  } while (more && cursors.size < 40)
  if (more || records.size > 20_000) return fail(422, '当前视图超过单次查询范围，请使用范围更小的飞书视图')
  if (expected !== undefined && expected !== records.size) return fail(409, '读取期间记录数量已变化，请重试')
  return ok({ items, columns: names, page, total: matched, complete: true,
    next_page: matched > page * pageSize ? page + 1 : null, source: source(input, row.source_title, row.table_id, view) })
}

function columnName(index) {
  let text = ''
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) text = String.fromCharCode(65 + (n - 1) % 26) + text
  return text
}

async function sheetRows(api, row, input, args) {
  const units = await sheetUnits(api, row)
  const selected = args.worksheet ? units.filter(item => item.sheet_id === args.worksheet || item.title === args.worksheet) : units
  if (selected.length !== 1) return ok({ worksheets: units.map(item => ({ id: item.sheet_id, title: cleanTitle(item.title) })),
    source: source(input, row.source_title), ambiguity: selected.length ? '请选择工作表' : '未找到工作表' })
  const [sheet] = selected
  const page = args.page ?? 1, start = (page - 1) * pageSize + 2
  const columns = Math.min(sheet.grid_properties?.column_count ?? 0, 8), rows = sheet.grid_properties?.row_count
  if (!int(columns, 1) || !int(rows, 1)) throw new CloudConflict('飞书工作表范围无效')
  const base = '/open-apis/sheets/v2/spreadsheets/' + row.source_token + '/values/' + sheet.sheet_id + '!'
  const read = async (from, to) => {
    const result = await api.request('GET', base + 'A' + from + ':' + columnName(columns) + to)
    const values = result.valueRange?.values
    if (!Array.isArray(values)) throw new CloudConflict('飞书没有返回工作表内容')
    return values
  }
  const [header = []] = await read(1, 1)
  const fields = header.map((name, index) => ({ name: typeof name === 'string' ? name.trim() : '', index }))
    .filter(field => field.name && !restrictedColumn(field) && redactHrText(field.name) === field.name)
    .map(field => ({ ...field, name: columnName(field.index + 1) + ' · ' + field.name }))
  if (!fields.length) return fail(422, '电子表格首行需要可展示的列名')
  const values = start > rows ? [] : await read(start, Math.min(rows, start + pageSize - 1))
  const items = values.map((entry, index) => ({ row: start + index,
    fields: Object.fromEntries(fields.map(field => [field.name, cell(entry?.[field.index])])) }))
  return ok({ columns: fields.map(field => field.name), items, worksheet: cleanTitle(sheet.title), page,
    next_page: start + pageSize <= rows ? page + 1 : null, source: source(input, row.source_title) })
}

async function readExcerpt(api, input, keyword, assignment) {
  const target = await resolve(api, input)
  let title = target.title, text
  if (target.kind === 'docx') {
    const doc = await readCloud(api, { source_type: 'docx', source_token: target.token, source_title: title ?? '' }, 'main')
    title = doc.title || title
    text = doc.order.map(key => doc.rows[key].content).filter(value => !value?.startsWith('〔嵌入')).join('\n')
  } else if (target.kind === 'doc') {
    const content = await api.request('GET', '/open-apis/doc/v2/' + target.token + '/raw_content')
    if (typeof content.content !== 'string') throw new CloudConflict('飞书未返回文档正文')
    text = content.content
  } else return null
  const lines = text.split(/[\r\n]+|(?<=[。！？])/u).filter(value => value.trim())
  let matching = lines.filter(line => !keyword || line.toLowerCase().includes(keyword.toLowerCase()))
  let relation
  if (assignment) {
    const named = (title ?? '').startsWith(assignment + '｜') || (title ?? '').startsWith(assignment + '|')
    if (named) relation = '按本人姓名命名'
    else {
      relation = '正文明确提到本人分工'
      matching = lines.filter(line => ['负责人：', '负责人:', '责任人：', '责任人:'].some(prefix => line.replace(/\s/g, '').includes(prefix + assignment))
        || ['负责', '维护'].some(action => line.includes(assignment + action)))
      if (!matching.length) return null
    }
  }
  return { title: cleanTitle(title || '飞书文档'), href: input.url, excerpts: (matching.length || assignment ? matching : lines).slice(0, 3).map(safeText),
    ...(relation && { relation }), read_at: new Date().toISOString() }
}

/** Query live Feishu resources with the current actor's own document grant. */
export function createCloudQuery(db, transport, scopes, recruitmentLink, companyProfileUrl) {
  const companyProfile = companyProfileUrl ? parseCloudLink(companyProfileUrl) : null
  if (companyProfileUrl && (!companyProfile || !['wiki', 'doc', 'docx'].includes(companyProfile.kind))) {
    throw new Error('公司简介须指定飞书文档链接')
  }
  const denied = () => fail(403, '当前飞书账号无权读取该文档或数据表')
  async function withinGrant(identity, signal, operation) {
    if (!identity.active()) return fail(401, '请重新登录')
    if (!identity.actor.view_sensitive) return denied()
    try {
      const grant = await transport?.delegated(db, identity, scopes)
      if (!grant) return fail(503, '请在飞书云文档授权当前账号的多维表格或文档读取权限')
      signal?.throwIfAborted()
      const result = await operation(grant)
      signal?.throwIfAborted()
      return identity.active() ? result : fail(401, '请重新登录')
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof CloudConflict) return fail(422, error.message)
      if (error instanceof FeishuRejected && error.feishuCode === '99991672') {
        return fail(403, '飞书应用缺少这项读取权限，请核对授权范围')
      }
      if (error instanceof DocumentAccessDenied || error instanceof FeishuRejected && [401, 403, 404].includes(error.status)) return denied()
      if (error instanceof FeishuRejected || error instanceof TypeError || error.name === 'TimeoutError') return fail(502, '暂时无法核对飞书原文，请重试')
      throw error
    }
  }

  return {
    rows(identity, args, signal) {
      const requested = args.target ?? recruitmentLink
      if (typeof requested !== 'string' || !requested.trim() || requested.length > 2000 ||
          args.page !== undefined && !int(args.page, 1, 1000) || args.date !== undefined && !validDay(args.date) ||
          args.record !== undefined && !identifier(args.record) || args.fields?.length > 8 || args.keyword?.length > 100) {
        return fail(422, '请核对表格、日期、字段或页码')
      }
      return withinGrant(identity, signal, async api => {
        const value = requested.trim()
        const target = recruitmentLink && ['招聘表', '招聘邀约表'].includes(value) ? recruitmentLink : value
        const direct = db.prepare('SELECT * FROM feishu_document_links WHERE removed=0 AND id=?').get(target)
        const links = direct ? [direct] : db.prepare("SELECT * FROM feishu_document_links WHERE removed=0 AND source_type IN ('bitable','sheet') " +
          'AND (label=? OR source_title=? OR table_title=?) ORDER BY id LIMIT 2').all(target, target, target)
        if (links.length > 1) return ok({ ambiguity: '有多个同名关联，请选择实际在用的数据表',
          matches: links.map(link => ({ id: link.id, table: link.table_title, href: '/?panel=hr-workbench&cloud=' + link.id })) })
        let link = links[0]
        const input = parseCloudLink(link?.source_url ?? target)
        if (!input) return fail(404, '请提供已关联的表格名称或飞书表格链接')
        const resolved = await resolve(api, input)
        if (link && (resolved.kind !== link.source_type || resolved.token !== link.source_token)) return fail(409, '原链接已改变，请核对工作台关联')
        let table = resolved.table
        if (!link && resolved.kind === 'bitable') {
          const associated = db.prepare("SELECT * FROM feishu_document_links WHERE removed=0 AND source_type='bitable' AND source_token=? " +
            'AND (? IS NULL OR table_id=?) ORDER BY id LIMIT 2').all(resolved.token, table, table)
          if (associated.length === 1) link = associated[0]
          else if (!table) {
            const found = await pages(api, 'GET', '/open-apis/bitable/v1/apps/' + resolved.token + '/tables', { limit: 300 })
            if (found.length !== 1 || !identifier(found[0].table_id)) return fail(422, '请提供含唯一数据表的数据表链接')
            table = found[0].table_id
          }
        }
        const row = link ?? { source_type: resolved.kind, source_token: resolved.token, source_title: resolved.title ?? '飞书表格', table_id: table }
        if (row.source_type !== 'sheet' && (row.source_type !== 'bitable' || !identifier(row.table_id))) {
          return fail(422, '请使用包含数据表标识的多维表格链接')
        }
        if (row.source_type === 'sheet' && (args.date || args.record || args.keyword || args.fields?.length)) return fail(422, '电子表格请指定工作表和页码')
        let view = input.table === row.table_id ? input.view : null
        if (row.source_type === 'bitable' && !link && !view) {
          const found = await pages(api, 'GET', tablePath(row) + '/views', { limit: 200 })
          if (found.length !== 1 || !identifier(found[0].view_id)) return fail(422, '请提供含指定视图的多维表格链接')
          view = found[0].view_id
        }
        const result = row.source_type === 'sheet' ? await sheetRows(api, row, input, args) :
          await baseRows(api, row, { ...input, view }, args, row.id === 'recruitment' || Boolean(recruitmentLink && row.id === recruitmentLink), signal)
        if (link && db.prepare('SELECT revision FROM feishu_document_links WHERE id=? AND removed=0').get(link.id)?.revision !== link.revision) {
          return fail(409, '表格关联已变化，请重新查询')
        }
        return result
      })
    },
    knowledge(identity, args, signal) {
      return withinGrant(identity, signal, async api => {
        const mode = args.mode ?? 'search', keyword = args.query?.trim() ?? ''
        if (mode === 'link' || mode === 'company') {
          if (mode === 'company' && !companyProfile) return fail(503, '工作台还未配置飞书公司简介')
          const input = mode === 'company' ? companyProfile : parseCloudLink(args.url)
          if (!input) return fail(422, '请粘贴有效的飞书文档链接')
          const row = await readExcerpt(api, input, keyword)
          return row ? ok({ rows: [row], total: 1 }) : fail(422, '此链接是表格，请使用飞书表格记录查询')
        }
        if (!keyword && ['search', 'tables'].includes(mode)) return fail(422, '请输入飞书搜索词')
        const owner = ['my_documents', 'my_tables'].includes(mode) ? identity.actor.open_id : ''
        const assignment = mode === 'my_assignments' ? identity.actor.name : ''
        if (['my_documents', 'my_tables'].includes(mode) && !owner || mode === 'my_assignments' && !assignment) return denied()
        const table = ['tables', 'my_tables'].includes(mode)
        const filters = { doc_types: table ? ['BITABLE', 'SHEET'] : ['DOC', 'DOCX'], ...(owner && { creator_ids: [owner] }) }
        const result = await api.request('POST', searchPath, {
          query: [assignment, keyword].filter(Boolean).join(' ').slice(0, 50),
          doc_filter: filters, wiki_filter: filters, page_size: 12 })
        if (!Array.isArray(result.res_units)) return fail(502, '飞书没有返回可核对的搜索结果')
        const rows = [], seen = new Set()
        for (const item of result.res_units.slice(0, 5)) {
          signal?.throwIfAborted()
          const input = parseCloudLink(item.result_meta?.url)
          if (!input || item.result_meta?.is_cross_tenant || seen.has(input.url) ||
              owner && item.result_meta?.owner_id && item.result_meta.owner_id !== owner) continue
          seen.add(input.url)
          try {
            if (owner || table) {
              const resource = await resolve(api, input)
              if (owner) {
                const data = await api.request('POST', '/open-apis/drive/v1/metas/batch_query',
                  { request_docs: [{ doc_token: resource.token, doc_type: resource.kind }] })
                const found = data.metas?.find(row => (row.request_doc_info?.doc_token ?? row.doc_token) === resource.token)
                if (found?.owner_id !== owner && found?.owner?.id !== owner) continue
              }
              if (table) {
                rows.push({ title: cleanTitle(item.title_highlighted), href: input.url, type: resource.kind })
                continue
              }
            }
            const detail = await readExcerpt(api, { ...input, title: cleanTitle(item.title_highlighted) }, keyword, assignment)
            if (detail) rows.push(detail)
          } catch (error) {
            if (!(error instanceof DocumentAccessDenied) && (!(error instanceof FeishuRejected) || ![401, 403, 404].includes(error.status))) throw error
          }
        }
        return ok({ source: '当前账号可读的飞书资料', rows, total: rows.length, has_more: result.has_more === true || result.res_units.length > 5 })
      })
    },
  }
}
