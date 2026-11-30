/** Cloud associations, app-authenticated discovery and live Base previews. */
import { readFileSync } from 'node:fs'
import { CloudConflict, bindingOf, cloudHash, namedFields, pages, readBaseRecord, restrictedColumn, simpleCloudValue, tablePath } from './cloud-content.mjs'
import { FeishuRejected } from './cloud-transport.mjs'
import { detailFields, rosterLabels, sensitiveFields } from './employee-fields.mjs'
import { stageLedger } from './employee-imports.mjs'
import { audit, fail, identifier, int, jsonObject, ok, transaction } from './shared.mjs'

const host = /^(?:[a-z0-9-]+\.)*feishu\.cn$/i
const kinds = { wiki: 'wiki', base: 'bitable', docx: 'docx', docs: 'doc', sheets: 'sheet', file: 'file' }
const boundKinds = new Set(['bitable', 'docx', 'doc', 'sheet', 'file'])
const noManage = () => fail(403, '仅具备同步管理权限的人事可维护云文档关联')
const links = db => db.prepare('SELECT * FROM feishu_document_links WHERE removed=0 ORDER BY label,id').all()
const parseConfig = file => {
  if (!file) return {}
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch (error) { if (error?.code === 'ENOENT') return {}; throw error }
}
/** Validate a Feishu resource link before resolving it with a grant. */
export function parseCloudLink(url) {
  if (typeof url !== 'string' || url.length > 2000) return null
  const value = URL.parse(url.trim())
  if (!value || value.protocol !== 'https:' || !host.test(value.host) || value.username || value.password) return null
  const match = /^\/(wiki|base|docx|docs|sheets|file)\/([\w-]{1,128})\/?$/.exec(value.pathname)
  if (!match || [...value.searchParams].length > 40) return null
  const query = {}
  for (const key of ['table', 'view']) {
    const ids = value.searchParams.getAll(key)
    if (ids.length > 1 || ids.some(id => !identifier(id))) return null
    query[key] = ids[0] ?? null
  }
  return { url: value.origin + '/' + match[1] + '/' + match[2], kind: kinds[match[1]], token: match[2], ...query }
}
const parse = parseCloudLink

function choice(id, label) {
  if (!identifier(id) || typeof label !== 'string' || !label.trim()) throw new CloudConflict('飞书返回的文档名称或标识无效')
  return { id, label }
}
function appendQuery(url, table, view) {
  if (!table && !view) return url
  return url + '?' + new URLSearchParams({ ...(table && { table }), ...(view && { view }) })
}
function summary(row, identity, ledger) {
  const binding = bindingOf(row), table = row.table_id, url = parse(row.source_url)?.url ?? ''
  const columns = (binding.columns ?? []).filter(field => identity.actor.view_sensitive || !restrictedColumn(field))
  const views = (binding.views ?? []).map(view => ({ ...view, url: appendQuery(url, table, view.id) }))
  return { id: row.id, label: row.label, document_group: cloudHash([row.source_type, row.source_token]), source_type: row.source_type,
    source_title: row.source_title, source_url: url, url: appendQuery(url, table), table_id: table, table_title: row.table_title,
    can_preview: Boolean(row.binding && columns.length), revision: row.revision, synced_at: row.synced_at, views,
    columns: identity.actor.manage_sync ? columns : [], ledger_intake: Boolean(ledger),
    ledger_needs_mapping: !ledger && identity.actor.review_employee_imports && row.source_type === 'bitable' &&
      (row.id === 'employee-ledger' || row.label === '员工信息台账管理系统'),
    candidate_linking: identity.actor.review_employee_imports && row.id === 'recruitment' &&
      columns.some(col => col.id === binding.hire_status_field) }
}

async function inspect(api, body) {
  const input = parse(body.url)
  if (!input || body.table_id != null && !identifier(body.table_id)) throw new CloudConflict('请粘贴有效的飞书 HTTPS 文档链接')
  let { url, kind, token } = input
  let title
  if (kind === 'wiki') {
    const node = (await api.request('GET', '/open-apis/wiki/v2/spaces/get_node', undefined, { token })).node
    token = node?.obj_token
    kind = node?.obj_type === 'sheets' ? 'sheet' : node?.obj_type
    title = node?.title
  }
  if (!boundKinds.has(kind) || !identifier(token)) throw new CloudConflict('此飞书节点不支持关联')
  const base = '/open-apis/bitable/v1/apps/' + token
  if (!title) {
    if (kind === 'bitable') title = (await api.request('GET', base)).app?.name
    else if (kind === 'docx') title = (await api.request('GET', '/open-apis/docx/v1/documents/' + token)).document?.title
    else {
      const { metas } = await api.request('POST', '/open-apis/drive/v1/metas/batch_query', { request_docs: [{ doc_token: token, doc_type: kind }] })
      title = metas?.find(item => item.doc_token === token)?.title
    }
  }
  if (typeof title !== 'string' || !title.trim()) throw new CloudConflict('飞书没有返回文件名称，请核对应用权限')
  const output = { source_url: url, source_type: kind, source_token: token, source_title: title,
    tables: [], table_id: '', table_title: '', views: [], columns: [] }
  if (kind !== 'bitable') return output
  const tables = (await pages(api, 'GET', base + '/tables', { limit: 300 })).map(row => choice(row.table_id, row.name))
  const selected = tables.find(item => item.id === (body.table_id ?? input.table ?? tables[0]?.id))
  if (!selected) throw new CloudConflict('此数据表已移除或不可读取')
  const row = { source_token: token, table_id: selected.id }
  const views = (await pages(api, 'GET', tablePath(row) + '/views', { limit: 200 })).map(row => choice(row.view_id, row.view_name))
  if (input.view && input.table === selected.id) views.sort((a, b) => Number(b.id === input.view) - Number(a.id === input.view))
  const columns = [...(await namedFields(api, row)).values()].map(field => ({
    ...choice(field.field_id, field.field_name), type: field.type,
    format: field.type === 5 ? 'date' : field.type === 17 ? 'files' : 'text', sensitive: restrictedColumn(field),
  }))
  return { ...output, tables, table_id: selected.id, table_title: selected.label, views, columns }
}

function bind(current, selected, old) {
  if (current.source_type !== 'bitable') return null
  if (!Array.isArray(selected) || selected.length > 60 || selected.some(field => !jsonObject(field) || !identifier(field.id))) throw new CloudConflict('请选择有效的多维表格字段')
  if (!selected.length) return null
  const oldBinding = old?.source_token === current.source_token && old?.table_id === current.table_id ? bindingOf(old) : {}
  const earlier = new Map((oldBinding.columns ?? []).map(field => [field.id, field]))
  const fields = new Map(current.columns.map(field => [field.id, field]))
  if (new Set(selected.map(item => item.id)).size !== selected.length || selected.some(item => !fields.has(item.id))) {
    throw new CloudConflict('部分字段已移除，请重新选择')
  }
  const columns = selected.map(item => {
    const field = fields.get(item.id), before = earlier.get(item.id)
    const sensitive = Boolean(item.sensitive || field.sensitive || before?.sensitive)
    return { ...field, sensitive, ...(!sensitive && before?.local_field && { local_field: before.local_field }) }
  })
  return { base_token: current.source_token, table_id: current.table_id, source_url: current.source_url, views: current.views, columns,
    hire_status_field: columns.some(item => item.id === oldBinding.hire_status_field && !item.sensitive) ? oldBinding.hire_status_field : null }
}

function authorized(identity, value) {
  return identity.actor.manage_sync && (identity.actor.view_sensitive || value.source_type === 'bitable')
}
function saveLink(db, cloud, identity, id, version, body, target) {
  const old = cloud.readLink(id)
  if (version === undefined ? old || db.prepare('SELECT 1 FROM feishu_document_links WHERE id=?').get(id) : !old || version !== old.revision) {
    return fail(409, '来源关联已变化，请刷新')
  }
  if (cloud.busy(id)) return fail(409, '先处理该文档的待审核或未知写入')
  const change = target?.data ?? old
  if (!change) return fail(422, '请选择云文档来源')
  const duplicate = db.prepare('SELECT 1 FROM feishu_document_links WHERE id<>? AND removed=0 AND source_type=? AND source_token=? AND table_id=?')
    .get(id, change.source_type, change.source_token, change.table_id)
  if (duplicate) return fail(409, '该来源或数据表已关联')
  const label = body.label.trim()
  const binding = target ? target.binding : old.binding
  const keys = [change.source_type, change.source_token, change.table_id, change.table_title, change.source_url, change.source_title, label, binding]
  if (!old) db.prepare('INSERT INTO feishu_document_links(id,source_type,source_token,table_id,table_title,source_url,source_title,label,binding,customized) ' +
    'VALUES(?,?,?,?,?,?,?,?,?,1)').run(id, ...keys)
  else db.prepare('UPDATE feishu_document_links SET source_type=?,source_token=?,table_id=?,table_title=?,source_url=?,source_title=?,label=?,binding=?,revision=revision+1,customized=1 WHERE id=?')
    .run(...keys, id)
  audit(db, identity, 'cloud.link.' + (old ? 'edit' : 'add'), id, label, { source_type: change.source_type, revision: (old?.revision ?? 0) + 1 })
  return ok({ id }, old ? 200 : 201)
}

async function liveRecords(api, link, query, identity, onlyFields) {
  const binding = bindingOf(link)
  const fields = (binding.columns ?? []).filter(field =>
    (!onlyFields || onlyFields.has(field.id)) && (!restrictedColumn(field) || identity.actor.view_sensitive))
  const meta = await namedFields(api, link)
  if (!fields.length || fields.some(field => !meta.has(field.id))) throw new CloudConflict('请调整关联字段')
  const cursor = query.get('cursor'), view_id = query.get('view_id'), size = Number(query.get('page_size') ?? '20')
  if (cursor && cursor.length > 512 || view_id && !binding.views?.some(item => item.id === view_id) || !int(size, 1, 100)) {
    throw new CloudConflict('请核对视图或分页')
  }
  const field_names = fields.map(row => meta.get(row.id).field_name)
  const data = await api.request('POST', tablePath(link) + '/records/search', { field_names, ...(view_id && { view_id }) },
    { page_size: size, ...(cursor && { page_token: cursor }) })
  if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean' || data.has_more && !data.page_token) throw new CloudConflict('飞书没有返回完整分页')
  const convert = value => {
    const simple = simpleCloudValue(value)
    return typeof simple !== 'object' ? simple ?? null : Array.isArray(simple) ? simple.map(item =>
      item?.name ?? item?.text ?? '〔附件或引用〕').join(' · ') : simple?.text ?? simple?.name ?? null
  }
  const source = tablePath(link)
  return { synced_at: new Date().toISOString(), columns: fields, items: data.items.map(item => {
    if (!identifier(item.record_id) || !jsonObject(item.fields)) throw new CloudConflict('飞书返回了不完整记录')
    const cells = Object.fromEntries(fields.map(field => [field.id, convert(item.fields[meta.get(field.id).field_name])]))
    const status = cells[binding.hire_status_field]
    const can_link = link.id === 'recruitment' && identity.actor.review_employee_imports &&
      typeof status === 'string' && (/入职/.test(status) && !/未|否|待/.test(status))
    return { id: item.record_id, cells, can_link, source }
  }), next: data.has_more ? data.page_token : null }
}

export function createCloudLinks(db, cloud, file, authorize = false) {
  const directory = parseConfig(file)
  const ledgerConfig = directory.ledger_intake
  if (ledgerConfig !== undefined && (!jsonObject(ledgerConfig) || !identifier(ledgerConfig.link_id) ||
      !jsonObject(ledgerConfig.fields))) throw new Error('请核对员工台账导入的链接和映射配置')
  function ledgerFields(link, identity) {
    if (!cloud.provider || !identity.actor.review_employee_imports || !link || link.source_type !== 'bitable') return null
    const columns = bindingOf(link).columns ?? []
    const requested = ledgerConfig?.link_id === link.id ? Object.entries(ledgerConfig.fields)
      : link.id === 'employee-ledger' ? columns.filter(field => field.local_field).map(field => [field.id, field.local_field]) : []
    if (requested.length < 2 || requested.length > 64) return null
    const target = requested.map(([, key]) => key)
    if (!target.includes('number') || new Set(target).size !== requested.length || requested.some(([id, key]) => {
      const field = columns.find(col => col.id === id)
      return !field || restrictedColumn(field) || field.format === 'files' ||
        key !== 'number' && (!detailFields.has(key) || !rosterLabels.has(key) || sensitiveFields.has(key))
    })) return null
    return new Map(requested)
  }
  async function discover(identity, query) {
    if (!identity.actor.manage_sync) return noManage()
    const found = new Map(), warnings = [], q = (query.get('q') ?? '').trim().slice(0, 80)
    const add = (title, url, location) => {
      const checked = parse(url)
      if (checked && typeof title === 'string' && found.size < 500) found.set(checked.url, { url: checked.url, kind: checked.kind, title, location })
    }
    for (const row of links(db).filter(row => authorized(identity, row))) add(row.source_title, row.source_url, '已关联')
    if (!cloud.provider) return ok({ items: [...found.values()], warnings, next: null, stats: { documents: found.size, places: 0, folders: 0, spaces: 0 } })
    let next = null, folders = 0, spaces = 0
    if (query.get('search') === 'true' && q) {
      const cursor = query.get('page_token')
      if (cursor && cursor.length > 512) return fail(422, '搜索游标无效')
      const response = await cloud.provider.request('POST', '/open-apis/search/v2/doc_wiki/search', {
        query: q, page_size: 20, ...(cursor && { page_token: cursor }),
      })
      for (const item of response.res_units ?? []) add(String(item.title_highlighted ?? '').replace(/<[^>]+>/g, ''), item.result_meta?.url, '飞书搜索')
      next = response.has_more ? response.page_token : null
    } else {
      for (const entry of (directory.documents ?? []).slice(0, 30)) {
        try {
          const check = await inspect(cloud.provider, { url: entry.url })
          if (authorized(identity, check)) add(check.source_title, check.source_url, entry.location ?? '已授权来源')
        } catch (error) { warnings.push('已登记来源暂时无法读取') }
      }
      const queue = [...(directory.folders ?? []).slice(0, 20)]
      const folder = query.get('folder_url')
      if (folder) {
        const url = URL.parse(folder.trim())
        const match = /^\/drive\/folder\/([\w-]{1,128})\/?$/.exec(url?.pathname ?? '')
        if (!match || url.protocol !== 'https:' || !host.test(url.host) || url.username || url.password) return fail(422, '请粘贴飞书文件夹链接')
        queue.push({ token: match[1], name: '指定文件夹' })
      }
      const visited = new Set()
      for (const place of queue) {
        if (!identifier(place.token) || visited.has(place.token) || folders >= 20 || found.size >= 500) continue
        visited.add(place.token)
        folders++
        try {
          const rows = await pages(cloud.provider, 'GET', '/open-apis/drive/v1/files', { list: 'files',
            query: { folder_token: place.token }, pageSize: 100, limit: 500 })
          for (const row of rows) {
            if (row.type === 'folder') queue.push({ token: row.token, name: row.name })
            else add(row.name, row.url, place.name ?? '飞书文件夹')
          }
        } catch (error) { warnings.push('部分文件夹未获授权或未完整返回') }
      }
      if (query.get('scan') === 'true') {
        const domain = directory.domain ?? [...found.keys()].map(url => new URL(url).host)[0]
        if (typeof domain === 'string' && host.test(domain)) try {
          const allSpaces = await pages(cloud.provider, 'GET', '/open-apis/wiki/v2/spaces', { limit: 40 })
          for (const space of allSpaces.slice(0, 20)) {
            if (!identifier(space.space_id) || found.size >= 500) continue
            spaces++
            const pending = [null], seen = new Set()
            for (const parent of pending) {
              if (seen.has(parent) || seen.size >= 20 || found.size >= 500) continue
              seen.add(parent)
              const nodes = await pages(cloud.provider, 'GET', '/open-apis/wiki/v2/spaces/' + space.space_id + '/nodes',
                { query: parent ? { parent_node_token: parent } : {}, pageSize: 50, limit: 250 })
              for (const node of nodes) {
                if (!identifier(node.node_token)) continue
                add(node.title, 'https://' + domain + '/wiki/' + node.node_token, space.name ?? '飞书知识库')
                if (node.has_child) pending.push(node.node_token)
              }
            }
          }
        } catch (error) { warnings.push('部分知识库未获授权或未完整返回') }
      }
    }
    const items = [...found.values()].filter(item => !q || item.title.toLowerCase().includes(q.toLowerCase()))
    return ok({ items, warnings: [...new Set(warnings)], next, stats: { documents: items.length, places: new Set(items.map(row => row.location)).size, folders, spaces } })
  }
  return async function route(identity, method, suffix, query, body) {
    try {
      if (method === 'GET' && !suffix) {
        const list = links(db).filter(row => row.source_type === 'bitable' || identity.actor.view_sensitive)
          .map(row => summary(row, identity, ledgerFields(row, identity)))
        return ok({ sources: list.filter(row => row.can_preview).map(row => row.id), links: list, can_manage: identity.actor.manage_sync,
          can_review: identity.actor.review_employee_imports, configured: cloud.enabled, can_authorize: authorize && identity.actor.review_employee_imports,
          recruitment_views: list.find(row => row.id === 'recruitment')?.views ?? [], ledger_intake: list.some(row => row.ledger_intake) })
      }
      if (method === 'POST' && suffix === '/employee-ledger/prepare-import') {
        if (!identity.actor.review_employee_imports) return noManage()
        const id = body.link_id ?? ledgerConfig?.link_id ?? 'employee-ledger'
        if (!identifier(id) || body.cursor != null && (typeof body.cursor !== 'string' || body.cursor.length > 512) ||
            body.view_id != null && !identifier(body.view_id)) return fail(422, '请核对台账来源、视图和分页')
        const link = cloud.readLink(id), mapping = ledgerFields(link, identity)
        if (!mapping) return fail(409, '请在员工台账关联中配置唯一工号和可导入的补充字段')
        const params = new URLSearchParams({ ...(body.cursor && { cursor: body.cursor }), ...(body.view_id && { view_id: body.view_id }) })
        const page = await liveRecords(cloud.provider, link, params, identity, mapping)
        const source = () => {
          const current = cloud.readLink(id)
          return current?.revision === link.revision && current?.binding === link.binding && current?.source_token === link.source_token
        }
        return stageLedger(db, identity, page.items.map(row => Object.fromEntries([...mapping].map(([field, key]) =>
          [key, row.cells[field]]))), source)
      }
      if (method === 'GET' && suffix === '/catalog') return await discover(identity, query)
      if (method === 'GET' && suffix === '/recruitment/employee') {
        if (!identity.actor.review_employee_imports) return noManage()
        const number = (query.get('number') ?? '').trim()
        const row = db.prepare("SELECT number,json_extract(profile,'$.name') AS name FROM employees WHERE number=? COLLATE NOCASE AND voided_at IS NULL").get(number)
        return row ? ok(row) : fail(404, '未找到该工号')
      }
      if (method === 'POST' && suffix === '/inspect') {
        if (!identity.actor.manage_sync) return noManage()
        if (!cloud.provider) return fail(503, '飞书云文档应用尚未配置')
        const info = await inspect(cloud.provider, body)
        if (!authorized(identity, info)) return noManage()
        return ok(info)
      }
      const live = /^\/([\w-]{1,128})\/records$/.exec(suffix)
      if (method === 'GET' && live) {
        const link = cloud.readLink(live[1])
        if (!cloud.provider || link?.source_type !== 'bitable' || !link.binding) return fail(404, '找不到可预览的数据表')
        const page = await liveRecords(cloud.provider, link, query, identity)
        if (!identity.active() || cloud.readLink(link.id)?.revision !== link.revision) return fail(409, '登录或关联已变化')
        for (const item of page.items) {
          if (link.id === 'recruitment') item.link = db.prepare('SELECT e.number,r.revision FROM recruitment_links r JOIN employees e ' +
            'ON e.id=r.employee_id WHERE r.source=? AND r.record_id=?').get(item.source, item.id) ?? null
          delete item.source
        }
        return ok(page)
      }
      const candidate = /^\/recruitment\/records\/([\w-]{1,128})\/link$/.exec(suffix)
      if (candidate && method === 'POST') {
        if (!identity.actor.review_employee_imports) return noManage()
        const link = cloud.readLink('recruitment'), binding = link && bindingOf(link)
        const column = binding?.columns?.find(item => item.id === binding.hire_status_field)
        if (!cloud.provider || !column || !int(body.revision, 0) || typeof body.number !== 'string') return fail(422, '请核对候选人和工号')
        const remote = await readBaseRecord(cloud.provider, link, candidate[1])
        const status = simpleCloudValue(remote.fields[column.label])
        if (typeof status !== 'string' || !/入职/.test(status) || /否|未|待/.test(status)) return fail(409, '候选人尚未确认入职')
        return transaction(db, () => {
          if (!identity.active() || cloud.readLink('recruitment')?.revision !== link.revision) return fail(409, '权限或关联已变化')
          const employee = db.prepare('SELECT id,number FROM employees WHERE number=? COLLATE NOCASE AND voided_at IS NULL').get(body.number.trim())
          if (!employee) return fail(404, '未找到该工号')
          const source = tablePath(link)
          const old = db.prepare('SELECT employee_id,revision FROM recruitment_links WHERE source=? AND record_id=?').get(source, candidate[1])
          if (old?.employee_id === employee.id) return ok({ number: employee.number, revision: old.revision })
          if ((old?.revision ?? 0) !== body.revision) return fail(409, '候选人关联版本已更新')
          const version = body.revision + 1
          db.prepare('INSERT INTO recruitment_links VALUES(?,?,?,?) ON CONFLICT(source,record_id) DO UPDATE SET ' +
            'employee_id=excluded.employee_id,revision=excluded.revision').run(source, candidate[1], employee.id, version)
          audit(db, identity, 'recruitment.link', candidate[1], '确认候选人入职关联', { employee_id: employee.id })
          return ok({ number: employee.number, revision: version })
        }, true)
      }
      const change = /^\/links\/([\w-]{1,128})\/(edit|remove|refresh)$/.exec(suffix)
      if (method === 'POST' && (suffix === '/links' || change)) {
        if (!identity.actor.manage_sync) return noManage()
        const id = change?.[1] ?? body.id, action = change?.[2], old = change ? cloud.readLink(id) : null
        const version = old ? body.revision : undefined
        if (!identifier(id) || change && (!old || !int(version, 1) || version !== old.revision)) return fail(409, '请重新读取来源关联')
        if (old && !authorized(identity, old)) return noManage()
        if (action === 'remove') return transaction(db, () => {
          if (cloud.busy(id)) return fail(409, '请先核对正在写回或待处理的同步单')
          const result = db.prepare('UPDATE feishu_document_links SET removed=1,revision=revision+1 WHERE id=? AND revision=? AND removed=0')
            .run(id, version)
          if (!result.changes) return fail(409, '关联已更新')
          audit(db, identity, 'cloud.link.remove', id, old.label, { revision: version })
          return ok({ id })
        }, true)
        const label = action === 'refresh' ? old.label : body.label
        if (typeof label !== 'string' || !label.trim() || label.trim().length > 120) return fail(422, '请填写关联名称')
        if (!old && !jsonObject(body.target)) return fail(422, '请选择云文档来源')
        let target
        if (action === 'refresh' || body.target) {
          if (!cloud.provider) return fail(503, '飞书云文档应用尚未配置')
          const selection = action === 'refresh' ? { url: old.source_url, table_id: old.table_id || null, columns: bindingOf(old).columns ?? [] } : body.target
          const data = await inspect(cloud.provider, selection)
          if (!authorized(identity, data)) return noManage()
          const binding = bind(data, selection.columns ?? [], old)
          target = { data, binding: binding ? JSON.stringify(binding) : null }
        }
        if (!identity.active()) return fail(401, '请重新登录')
        return transaction(db, () => saveLink(db, cloud, identity, id, version, { label }, target), true)
      }
      const [id, ...parts] = suffix.slice(1).split('/')
      return await cloud.route(identity, method, id, parts.join('/'), query, body)
    } catch (error) {
      if (error instanceof CloudConflict) return fail(422, error.message)
      if (error instanceof FeishuRejected) return fail(502, '飞书拒绝读取或核对（错误码 ' + error.feishuCode + '）')
      console.error('[hr-cloud-links]', error.code ?? error.name)
      return fail(502, '云文档内容暂时无法核对')
    }
  }
}
