/** Human-reviewed AI Base changes constrained to a configured Feishu source and field policy. */
import { readFileSync } from 'node:fs'
import { bindingOf, cloudHash, fullDeleteFingerprint, readBaseRecord, readCloud, restrictedColumn, same, simpleCloudValue, validateCloud } from './cloud-content.mjs'
import { linkScope } from './cloud-service.mjs'
import { fail, identifier, int, jsonObject } from './shared.mjs'

function load(file) {
  if (!file) return null
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))?.conversation_sync ?? null }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error }
}
const operations = ['add', 'edit', 'delete']
const operationId = id => id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
const primitive = value => {
  const x = simpleCloudValue(value)
  return typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? x : null
}

export function createCloudAi(db, cloud, file, documentScopes, shutdown) {
  const config = load(file), targets = config?.targets ?? []
  if (!Array.isArray(targets) || targets.length > 20 || targets.some(item => !jsonObject(item) ||
      !identifier(item.link) || !identifier(item.source_token) || !identifier(item.unit ?? 'main') ||
      !['bitable', 'docx', 'sheet'].includes(item.source_type ?? 'bitable') ||
      (item.source_type ?? 'bitable') === 'bitable' && (!identifier(item.table_id) || !identifier(item.view) || (item.unit ?? 'main') !== 'main') ||
      item.operations !== undefined && (!Array.isArray(item.operations) || item.operations.some(op => !operations.includes(op)) ||
      item.operations.length && ((item.source_type ?? 'bitable') !== 'bitable' || !Array.isArray(item.write_fields) ||
        !item.write_fields.length || item.write_fields.length > 40 || item.write_fields.some(field => !identifier(field))))) ||
      new Set(targets.map(item => item.link + ':' + (item.unit ?? 'main'))).size !== targets.length ||
      config?.poll_seconds !== undefined && !int(config.poll_seconds, 1, 3600)) throw new Error('飞书云文档会话同步白名单无效')
  const appMode = config?.use_application_identity === true
  const byLink = new Map(targets.filter(item => item.operations?.length).map(item => [item.link, item]))
  const system = { actor: { id: 'hr-cloud-sync', name: '飞书后台同步', view_sensitive: true }, identityId: 'hr-cloud-sync',
    loginHash: 'hr-cloud-sync', active: () => !shutdown.aborted }
  let lastCheck = 0
  const rowMatches = (link, target) => link && link.source_type === (target.source_type ?? 'bitable') &&
    link.source_token === target.source_token && (link.table_id || null) === (target.table_id || null) &&
    (link.source_type !== 'bitable' || (bindingOf(link).views ?? []).some(view => view.id === target.view))

  async function writer(identity, link) {
    if (!identity.active() || !identity.actor.review_employee_imports) return fail(403, '当前人事账号无权在会话写回')
    if (appMode) return cloud.provider
    const delegated = await cloud.provider.delegated(db, identity, documentScopes)
    if (!delegated) return fail(428, '当前销售登录对应的人事账号没有有效的飞书文档授权')
    const permission = '/open-apis/drive/v1/permissions/' + link.source_token + '/members/auth'
    for (const action of ['view', 'edit']) {
      if (!(await delegated.request('GET', permission, undefined, { type: 'bitable', action })).auth_result) {
        return fail(403, '当前飞书账号无权' + (action === 'edit' ? '编辑' : '读取') + '该原表')
      }
    }
    return delegated
  }

  async function prepare(identity, body) {
    if (!cloud.enabled || !identity.actor.review_employee_imports) return fail(403, '当前账号无权发起云文档审核')
    const target = byLink.get(body.target), link = target && cloud.readLink(target.link)
    if (!target || !rowMatches(link, target) || !target.operations.includes(body.op)) return fail(403, '目标文档或操作未列入会话写回范围')
    if (body.op !== 'add' && !identifier(body.record) || body.op === 'add' && body.record ||
        body.op !== 'delete' && (!jsonObject(body.fields) || !Object.keys(body.fields).length || Object.keys(body.fields).length > 12) ||
        body.op === 'delete' && (!identity.actor.view_sensitive || Object.keys(body.fields ?? {}).length)) {
      return fail(422, '请核对目标记录和待写入字段')
    }
    if (body.op === 'edit' && Object.keys(body.fields).length !== 1) return fail(422, '每次会话审核只修改一个字段')
    const unit = target.unit ?? 'main'
    try {
      const authorized = await writer(identity, link)
      if (authorized.status) return authorized
      if (!cloud.baseline(link, unit).doc) {
        const sync = await cloud.route(identity, 'POST', link.id, 'sync', new URLSearchParams(), { unit })
        if (sync.status !== 200) return sync
      }
      const { version, doc } = cloud.baseline(link, unit)
      if (!doc) return fail(409, '请先在工作台建立云文档基线')
      const row = body.record ?? ''
      if (row && !doc.views[target.view]?.keys.includes(row)) return fail(409, '目标记录不在获批视图中')
      const selected = new Map((bindingOf(link).columns ?? []).map(col => [col.id, col]))
      const values = Object.create(null)
      for (const [name, next] of Object.entries(body.fields ?? {})) {
        const matches = Object.entries(doc.columns).filter(([id, field]) => id === name || field.name === name)
        if (matches.length !== 1 || !target.write_fields.includes(matches[0][0]) ||
            restrictedColumn(selected.get(matches[0][0])) || restrictedColumn(matches[0][1])) {
          return fail(403, '字段未开放给会话审核或属于敏感字段')
        }
        values[matches[0][0]] = next
      }
      const remote = await readCloud(cloud.provider, link, unit)
      if (!same(remote.columns, doc.columns) || row && !same(remote.rows[row], doc.rows[row])) return fail(409, '飞书源内容已更新，请同步后重新发起')
      if (row && !appMode) {
        const delegated = await readBaseRecord(authorized, link, row)
        for (const [id, field] of Object.entries(doc.columns)) if (body.op === 'delete' || Object.hasOwn(values, id)) {
          if (!Object.hasOwn(delegated.fields, field.name) && !doc.rows[row][id]?._feishu_absent ||
              Object.hasOwn(delegated.fields, field.name) && !same(delegated.fields[field.name], doc.rows[row][id])) {
            return fail(403, '当前飞书账号读不到完整的待核对值')
          }
        }
      }
      const command = { op: body.op, key: row, unit,
        ...(body.op !== 'delete' && { fields: values }),
        ...(body.op === 'edit' && { base: Object.fromEntries(Object.keys(values).map(id => [id, doc.rows[row][id]])) }),
        ...(body.op === 'delete' && { base: doc.rows[row] }),
      }
      validateCloud(doc, command)
      let removal
      if (body.op === 'delete') {
        removal = await fullDeleteFingerprint(cloud.provider, link, doc, row)
        if (!appMode && removal.fingerprint !== (await fullDeleteFingerprint(authorized, link, doc, row)).fingerprint) {
          return fail(403, '当前飞书账号无法核对整条记录')
        }
      }
      if (!identity.active()) return fail(401, '请重新登录')
      const display = (id, x) => restrictedColumn(selected.get(id)) || restrictedColumn(doc.columns[id]) ? '〔受限〕' : primitive(x)
      const changes = (body.op === 'delete' ? Object.keys(doc.rows[row]) : Object.keys(values)).slice(0, 40).map(id => ({
        label: doc.columns[id].name, before: display(id, doc.rows[row]?.[id]), after: body.op === 'delete' ? null : display(id, values[id]),
      }))
      return { draft: { native: true, target: link.id, scope: linkScope(link), version, unit, templateRevision: link.revision,
        original: body, command, name: link.source_title, url: link.source_url + '?' + new URLSearchParams({ table: link.table_id, view: target.view }),
        changes, ...(removal && { reviewedDelete: removal.fingerprint, hidden_fields: removal.hidden_fields }) }, origin: { command: body } }
    } catch (error) {
      console.error('[hr-cloud-ai]', error.code ?? error.name)
      return fail(502, '飞书原文暂时无法核对，请检查访问权限')
    }
  }
  return { configured: cloud.enabled && byLink.size > 0, prepare,
    outcome: id => cloud.outcome(operationId(id)),
    async tick() {
      if (!cloud.enabled || !targets.length || shutdown.aborted || Date.now() - lastCheck < (config?.poll_seconds ?? 60) * 1000) return
      lastCheck = Date.now()
      for (const target of targets) {
        if (shutdown.aborted) return
        const link = cloud.readLink(target.link)
        if (!rowMatches(link, target)) continue
        const result = await cloud.route(system, 'POST', target.link, 'sync', new URLSearchParams(), { unit: target.unit ?? 'main' })
        if (result.status >= 500 || result.status === 403) console.warn('[hr-cloud-ai] 已配置来源暂未同步', target.link, result.status)
      }
    },
    async apply(row, identity, draft, claim) {
      const link = cloud.readLink(draft.target)
      if (!rowMatches(link, byLink.get(draft.target) ?? {}) || !link || link.revision !== draft.templateRevision ||
          linkScope(link) !== draft.scope) return fail(409, '文档关联或权限已变化')
      let authority
      try { authority = await writer(identity, link) } catch (error) { return fail(502, '飞书权限暂时无法复核') }
      if (authority.status) return authority
      const beforeClaim = async (link, doc, fresh, values) => {
        const record = draft.command.key
        if (!record || appMode) return null
        const entry = await readBaseRecord(authority, link, record)
        const fields = Object.keys(values ?? doc.columns)
        if (fields.some(id => Object.hasOwn(entry.fields, doc.columns[id].name)
          ? !same(entry.fields[doc.columns[id].name], fresh.rows[record]?.[id])
          : !fresh.rows[record]?.[id]?._feishu_absent)) return fail(403, '飞书账号对拟写入字段的权限已变化')
        if (draft.reviewedDelete && (await fullDeleteFingerprint(authority, link, fresh, record)).fingerprint !== draft.reviewedDelete) {
          return fail(409, '飞书整条记录已变化')
        }
        return null
      }
      return cloud.commitReview(identity, link, draft.unit, { ...draft.command, request_id: operationId(row.id) },
        { writer: authority, expected: { version: draft.version, scope: draft.scope },
          claim, beforeClaim, reviewedDelete: draft.reviewedDelete })
    },
    retry(identity, draft, id) {
      const link = cloud.readLink(draft.target)
      return link ? cloud.retryNotice(identity, link, operationId(id)) : fail(404, '当前文档关联已移除')
    },
  }
}
