/** Durable cloud document reviews, original-value checks and verified Feishu write-back. */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CloudConflict, absent, advanceCloud, bindingOf, cloudHash, compact, confirmedCloud, fullDeleteFingerprint, readBaseRecord, readCloud,
  restrictedColumn, same, sheetUnits, simpleCloudValue, validateCloud, writeCloud } from './cloud-content.mjs'
import { FeishuRejected } from './cloud-transport.mjs'
import { audit, fail, identifier, int, jsonObject, ok, transaction } from './shared.mjs'

const timestamp = () => new Date().toISOString()
const noAuth = () => fail(403, '当前人事账号无权执行此云文档操作')
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const editableKinds = new Set(['bitable', 'sheet', 'docx'])
const rowOps = new Set(['add', 'edit', 'delete', 'left_view'])
const activeStates = "status IN ('pending','executing','uncertain')"
const readLink = (db, id) => db.prepare('SELECT * FROM feishu_document_links WHERE id=? AND removed=0').get(id)
const reviews = 'SELECT *,hr_decrypt(payload) AS data FROM cloud_reviews'
const selectReview = (db, id) => db.prepare(reviews + ' WHERE id=?').get(id)
export const linkScope = link => cloudHash([link.source_type, link.source_token, link.table_id, link.binding])
const linkKey = (id, unit) => id + ':' + unit
const userAlive = identity => identity.active()
const mayEdit = identity => Boolean(identity.actor.review_employee_imports)
const signature = ({ rev, ...doc }) => cloudHash(doc)

function snapshot(db, id, unit, scope) {
  const row = db.prepare('SELECT version,hr_decrypt(contents) AS data FROM cloud_approved WHERE link_id=? AND unit=? AND scope=?').get(id, unit, scope)
  return { version: row?.version ?? 0, doc: row ? JSON.parse(row.data) : null }
}
function saveSnapshot(db, id, unit, scope, version, doc) {
  db.prepare('INSERT INTO cloud_approved(link_id,unit,scope,version,contents) VALUES(?,?,?,?,hr_encrypt(?)) ON CONFLICT(link_id,unit) DO UPDATE SET ' +
    'scope=excluded.scope,version=excluded.version,contents=excluded.contents').run(id, unit, scope, version + 1, compact(doc))
  db.prepare('UPDATE feishu_document_links SET synced_at=? WHERE id=?').run(timestamp(), id)
}
function openReview(db, id, unit) {
  return db.prepare(reviews + ' WHERE link_id=? AND unit=? AND ' + activeStates).get(id, unit)
}
function storeReview(db, entry) {
  db.prepare('INSERT INTO cloud_reviews(id,link_id,unit,scope,version,direction,status,author,reviewer,created_at,payload,notification,result) ' +
    'VALUES(?,?,?,?,?,?,?,?,?,?,hr_encrypt(?),?,?)').run(entry.id, entry.link, entry.unit, entry.scope, entry.version, entry.direction,
      entry.status, entry.actor, entry.status === 'pending' ? null : entry.actor, timestamp(), compact(entry.data), entry.notification ?? 'none', entry.result ?? null)
}
function updateReview(db, id, status, data, detail, notification = 'none') {
  db.prepare('UPDATE cloud_reviews SET status=?,payload=hr_encrypt(?),result=?,notification=? WHERE id=?')
    .run(status, compact(data), detail, notification, id)
}
function current(db, link, unit, scope, version) {
  const row = readLink(db, link.id)
  return Boolean(row && row.revision === link.revision && linkScope(row) === scope && snapshot(db, link.id, unit, scope).version === version)
}

function changes(before, after) {
  const rows = []
  for (const key of new Set([...(before?.order ?? []), ...after.order])) {
    const a = before?.rows[key], b = after.rows[key]
    if (same(a, b) && same(before?.guard[key], after.guard[key])) continue
    const op = !a ? 'add' : !b ? Object.keys(after.views).length ? 'left_view' : 'delete' : 'edit'
    rows.push({ key, label: key, op, before: a ?? null, after: b ?? null })
  }
  for (const key of ['title', 'grid', 'merges', 'columns', 'column_order', 'select_options', 'select_option_colors', 'views']) {
    if (!same(before?.[key], after[key])) rows.push({ key, op: 'structure', before: before?.[key], after: after[key] })
  }
  if (before && before.order.length === after.order.length && !same(before.order, after.order) &&
      same([...before.order].sort(), [...after.order].sort())) rows.push({ key: 'order', op: 'structure', before: before.order, after: after.order })
  return rows
}

function filteredRows(value, forbidden) {
  if (!jsonObject(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !forbidden.has(key)))
}
function hiddenColumns(link, doc) {
  return new Set([...Object.entries(doc?.columns ?? {}).filter(([, field]) => restrictedColumn(field)).map(([id]) => id),
    ...(bindingOf(link).columns ?? []).filter(restrictedColumn).map(field => field.id)])
}
function visibleSnapshot(doc, hidden) {
  if (!doc || !hidden.size) return doc
  const { columns, select_options, select_option_colors, column_order, rows, ...other } = doc
  return { ...other, allow_delete: false, columns: filteredRows(columns, hidden), column_order: (column_order ?? Object.keys(columns)).filter(id => !hidden.has(id)),
    select_options: filteredRows(select_options, hidden), select_option_colors: filteredRows(select_option_colors, hidden),
    rows: Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, filteredRows(row, hidden)])) }
}

function history(db, link, unit, scope, identity, hidden) {
  const raw = db.prepare(reviews + " WHERE link_id=? AND unit=? AND scope=? AND notification<>'batched' ORDER BY rowid DESC LIMIT 30")
    .all(link.id, unit, scope)
  return raw.map(row => {
    const payload = JSON.parse(row.data)
    const { id, created_at, direction, status, notification, result } = row
    const actor = db.prepare('SELECT name FROM access_accounts WHERE actor_id=?').get(row.author)?.name
    const { change, batch } = payload
    const count = payload.count ?? payload.changes?.length ?? 0
    const short = value => {
      const source = simpleCloudValue(value)
      return source === undefined || source === null || source?._feishu_absent ? null :
        typeof source === 'object' ? '〔结构化内容〕' : String(source).slice(0, 80)
    }
    let summary = { count }
    if (change) {
      const first = change.field || Object.keys(change.values ?? change.fields ?? {})[0]
      const hide = hidden.has(first)
      summary = { op: change.op, key: change.key, label: change.key, field: hide ? undefined : first,
        before: hide ? '〔受限〕' : short(change.before?.[first]),
        value: hide ? '〔受限〕' : short(change.values?.[first] ?? change.fields?.[first] ?? change.value),
        fields: filteredRows(change.values ?? change.fields, hidden) }
    } else if (batch) {
      summary = { batch: true, count: batch.items.length, op: batch.op, items: batch.items.map(({ op, label }) => ({ op, label })) }
    }
    const safeResult = identity.actor.view_sensitive ? result : result && '请在审核中心核对该记录'
    return { id, created_at, direction, status, notification, result: safeResult, actor, summary }
  })
}

function noticeConfig(file) {
  if (!file) return null
  let raw
  try { raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))?.write_notifications }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error }
  if (raw === undefined || raw === null) return null
  const { webhook, secret = '' } = raw
  if (typeof webhook !== 'string' || !/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{1,128}$/.test(webhook) ||
      typeof secret !== 'string' || secret.length > 512) throw new Error('飞书云文档机器人配置无效')
  return { webhook, secret }
}

export function createCloudService(db, provider, config, shutdown, request = fetch) {
  const locks = new Map(), executing = new Set(), checked = new Map(), flows = new Map()
  const signingKey = randomBytes(32)
  const proof = (identity, link, unit, key, expires, fingerprint) => createHmac('sha256', signingKey).update(compact([
    identity.identityId, identity.loginHash, identity.actor.revision, link.id, link.revision, unit, key, expires, fingerprint,
  ])).digest()
  const notice = noticeConfig(config.cloudSyncFile)
  function cleanupLocked(id, unit) {
    const key = linkKey(id, unit), now = Date.now()
    const group = locks.get(key)
    if (!group) return new Map()
    for (const [row, lock] of group) if (lock.until <= now) group.delete(row)
    if (!group.size) locks.delete(key)
    return group
  }
  function lockAccess(identity, link, unit, row) {
    const existing = cleanupLocked(link.id, unit).get(row)
    return existing && existing.session !== identity.loginHash ? fail(409, existing.name + '正在编辑该行，请稍后重试') : null
  }
  function takeLock(identity, link, unit, row, remove) {
    if (!identifier(row) || !mayEdit(identity)) return noAuth()
    const group = cleanupLocked(link.id, unit), previous = group.get(row)
    if (remove) {
      if (previous?.session === identity.loginHash) group.delete(row)
      return ok({ locked: false })
    }
    if (previous && previous.session !== identity.loginHash) return fail(409, previous.name + '正在编辑该行')
    if (group.size >= 1000 && !previous) return fail(429, '当前锁定行数过多')
    group.set(row, { session: identity.loginHash, actor: identity.actor.id, name: identity.actor.name, until: Date.now() + 120_000 })
    locks.set(linkKey(link.id, unit), group)
    return ok({ locked: true })
  }
  function maybeRead(identity, link) {
    return link.source_type === 'bitable' || identity.actor.view_sensitive
  }
  function share(identity, link, unit) {
    const scope = linkScope(link), { version, doc } = snapshot(db, link.id, unit, scope)
    const pending = openReview(db, link.id, unit)
    const hidden = identity.actor.view_sensitive ? new Set() : hiddenColumns(link, doc)
    const watch = pending?.scope === scope && (mayEdit(identity) || pending.author === identity.actor.id) ? (() => {
      const payload = JSON.parse(pending.data)
      return { id: pending.id, direction: pending.direction, status: pending.status, author: pending.author, notification: pending.notification,
        columns: filteredRows(payload.snapshot?.columns ?? doc?.columns ?? {}, hidden),
        changes: (payload.changes ?? []).map(item => ({ ...item, before: rowOps.has(item.op) ? filteredRows(item.before, hidden) : null,
          after: rowOps.has(item.op) ? filteredRows(item.after, hidden) : null })), can_approve: mayEdit(identity) && pending.direction === 'in' }
    })() : null
    return ok({ version, snapshot_scope: scope, document: visibleSnapshot(doc, hidden), last_synced_at: link.synced_at,
      pending: watch, history: history(db, link, unit, scope, identity, hidden), writable: Boolean(provider && mayEdit(identity)),
      can_review: mayEdit(identity), locks: [...cleanupLocked(link.id, unit)].map(([key, lock]) => ({
        key, by: lock.name, mine: lock.session === identity.loginHash })), conflict: null })
  }

  async function pushNotice(id, title, detail) {
    if (!notice || shutdown.aborted) return
    const token = String(Math.floor(Date.now() / 1000))
    const data = { msg_type: 'text', content: { text: title + '\n' + detail },
      ...(notice.secret && { timestamp: token, sign: createHmac('sha256', token + '\n' + notice.secret).digest('base64') }) }
    let state = 'unknown'
    try {
      const response = await request(notice.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
        redirect: 'error', signal: AbortSignal.any([shutdown, AbortSignal.timeout(5000)]) })
      const out = await response.json()
      const code = out?.code ?? out?.StatusCode
      if (response.ok && code === 0) state = 'sent'
      else if (response.status < 500 && Number.isInteger(code) && code !== 0) state = 'failed'
    } catch (error) {
      if (!shutdown.aborted) console.error('[hr-cloud-notification]', error.name)
    }
    db.prepare('UPDATE cloud_reviews SET notification=? WHERE id=? AND notification=?').run(state, id, 'sending')
  }

  function exclusive(link, unit, job) {
    const key = linkKey(link.id, unit)
    if (executing.has(key) || shutdown.aborted) return fail(409, '此文档正在核对或写入，请稍后重试')
    executing.add(key)
    return Promise.resolve().then(job).catch(error => {
      if (error instanceof CloudConflict) return fail(409, error.message)
      if (error instanceof FeishuRejected) return fail(502, '飞书拒绝读取或核对（错误码 ' + error.feishuCode + '）')
      if (!shutdown.aborted) console.error('[hr-cloud]', error.code ?? error.name)
      return fail(502, '飞书未返回完整可核对的结果')
    }).finally(() => executing.delete(key))
  }

  async function pull(identity, link, unit, force, manual) {
    if (manual && !mayEdit(identity)) return noAuth()
    const key = linkKey(link.id, unit), scope = linkScope(link)
    const { version, doc } = snapshot(db, link.id, unit, scope)
    const prior = checked.get(key)
    if (!manual && !force && prior?.scope === scope && Date.now() - prior.at < 20_000) {
      return ok({ changed: 0, keys: [], skipped: true, version, snapshot_scope: scope })
    }
    if (!manual && flows.has(key)) return flows.get(key)
    const runner = exclusive(link, unit, async () => {
      const active = openReview(db, link.id, unit)
      if (active?.status === 'executing' || active?.status === 'uncertain' || manual && active) return fail(409, '请先核对前一次同步或写入结果')
      const next = await readCloud(provider, link, unit)
      if (!userAlive(identity)) return fail(401, '请重新登录')
      const diff = changes(doc, next)
      checked.set(key, { scope, at: Date.now() })
      if (doc && !diff.length) return ok(manual ? { count: 0 } : { changed: 0, keys: [], version, snapshot_scope: scope })
      const keys = diff.filter(row => rowOps.has(row.op)).slice(0, 200).map(row => row.key)
      return transaction(db, () => {
        if (!current(db, link, unit, scope, version)) return fail(409, '来源或基线已变化，请重新读取')
        const id = randomUUID()
        if (manual) {
          storeReview(db, { id, link: link.id, unit, scope, version, direction: 'in', status: 'pending', actor: identity.actor.id,
            data: { snapshot: next, changes: diff } })
          return ok({ id, count: diff.length })
        }
        db.prepare("UPDATE cloud_reviews SET status='superseded',result='已由自动读取取代' WHERE link_id=? AND unit=? AND status='pending' AND direction='in'").run(link.id, unit)
        saveSnapshot(db, link.id, unit, scope, version, next)
        storeReview(db, { id, link: link.id, unit, scope, version, direction: 'in', status: 'applied', actor: identity.actor.id,
          data: { keys, count: diff.length } })
        audit(db, identity, 'cloud.review.import', id, link.source_title, { auto: true, count: diff.length })
        return ok({ changed: diff.length, keys, version: version + 1, snapshot_scope: scope })
      }, true)
    })
    if (runner instanceof Promise && !manual) {
      flows.set(key, runner)
      void runner.finally(() => flows.delete(key))
    }
    return runner
  }

  async function deletePreview(identity, link, unit, body) {
    if (!mayEdit(identity) || !identity.actor.view_sensitive) return noAuth()
    const scope = linkScope(link), { doc, version } = snapshot(db, link.id, unit, scope)
    if (doc?.kind !== 'bitable' || !identifier(body.key) || !doc.rows[body.key] || !same(doc.rows[body.key], body.base)) {
      return fail(409, '请重新读取需要删除的完整记录')
    }
    return exclusive(link, unit, async () => {
      const lock = lockAccess(identity, link, unit, body.key)
      if (lock) return lock
      const remote = await fullDeleteFingerprint(provider, link, doc, body.key)
      if (!userAlive(identity) || !current(db, link, unit, scope, version)) return fail(409, '登录或内容已更新')
      const expires = Math.floor(Date.now() / 1000) + 120
      return ok({ confirmation: expires + '.' + proof(identity, link, unit, body.key, expires, remote.fingerprint).toString('hex'),
        hidden_fields: remote.hidden_fields })
    })
  }

  function baseMatches(doc, body, values, key) {
    if (body.op === 'add') return true
    const old = doc.rows[key]
    if (!Object.hasOwn(body, 'base')) return false
    if (body.op === 'delete') return same(old, body.base)
    if (Object.hasOwn(body, 'fields')) {
      if (!jsonObject(body.base) || !same(Object.keys(body.base).sort(), Object.keys(values).sort())) return false
      return Object.keys(values).every(id => same(old[id], body.base[id]))
    }
    return same(old[body.field], body.base)
  }

  async function commit(identity, link, unit, body, options = {}) {
    if (!mayEdit(identity) || body.op === 'delete' && !identity.actor.view_sensitive) return noAuth()
    const id = body.request_id
    if (!uuid(id) || !userAlive(identity)) return fail(422, '请核对写回编号与当前登录')
    const scope = linkScope(link)
    const prior = selectReview(db, id)
    if (prior) {
      if (prior.link_id !== link.id || prior.unit !== unit || prior.scope !== scope || prior.author !== identity.actor.id ||
          JSON.parse(prior.data).request !== cloudHash(body)) return fail(409, '该提交编号已使用')
      return prior.status === 'applied' ? ok({ status: 'applied', key: JSON.parse(prior.data).actual_key }) :
        fail(409, prior.status === 'uncertain' ? '上次写入待核对，系统不会自动重试' : '此提交已处理，请刷新')
    }
    const ctx = await (async () => {
      if (openReview(db, link.id, unit)) return fail(409, '有未处理的审核或待核对写入')
      const { doc, version } = snapshot(db, link.id, unit, scope)
      if (!doc || options.expected && (options.expected.version !== version || options.expected.scope !== scope)) {
        return fail(409, '请重新同步并核对当前文档版本')
      }
      const key = body.key ?? '', values = validateCloud(doc, body)
      if (!identity.actor.view_sensitive && Object.keys(values ?? {}).some(id => hiddenColumns(link, doc).has(id))) return noAuth()
      if (!baseMatches(doc, body, values, key)) return fail(409, '原值已更新，请重新核对')
      const lock = lockAccess(identity, link, unit, key)
      if (lock) return lock
      const before = doc.rows[key] ?? null, after = body.op === 'delete' ? null : { ...before, ...values }
      if (same(before, after)) return fail(422, '没有内容变更')
      const fresh = await readCloud(provider, link, unit)
      if (doc.kind === 'bitable' ? !same(doc.columns, fresh.columns) || !same(doc.select_options, fresh.select_options) ||
          (body.op !== 'add' && !same(before, fresh.rows[key])) : signature(doc) !== signature(fresh) || doc.rev !== fresh.rev) {
        return fail(409, '飞书原文已更新，请重新同步并核对')
      }
      validateCloud(fresh, body)
      if (doc.kind === 'bitable' && body.op === 'delete') {
        const remote = await fullDeleteFingerprint(provider, link, doc, key)
        const token = /^(\d{1,12})\.([a-f0-9]{64})$/.exec(body.delete_confirmation ?? '')
        if (options.reviewedDelete ? remote.fingerprint !== options.reviewedDelete :
            !token || Number(token[1]) <= Date.now() / 1000 ||
            !timingSafeEqual(Buffer.from(token[2], 'hex'), proof(identity, link, unit, key, Number(token[1]), remote.fingerprint))) {
          return fail(409, '飞书记录或字段已变化，请重新核对删除')
        }
      }
      if (options.beforeClaim) {
        const denied = await options.beforeClaim(link, doc, fresh, values)
        if (denied) return denied
      }
      if (!userAlive(identity) || shutdown.aborted) return fail(401, '登录已变化，请重新核对')
      const change = { op: body.op, key, values, before, after, field: body.field ?? '' }
      const data = { request: cloudHash(body), change, changes: [{ key, op: change.op, before, after }] }
      const claimed = transaction(db, () => {
        if (!current(db, link, unit, scope, version) || openReview(db, link.id, unit) || selectReview(db, id)) return false
        if (options.claim && !options.claim()) return false
        storeReview(db, { id, link: link.id, unit, scope, version, direction: 'out', status: 'executing', actor: identity.actor.id, data,
          notification: options.batch ? 'batched' : 'none' })
        return true
      }, true)
      return claimed ? { doc: fresh, approved: doc, version, data, change } : fail(409, '来源、权限或审核已变化')
    })()
    if (ctx.status) return ctx
    const { doc, approved, version, data, change } = ctx
    let actual
    try { actual = await writeCloud(options.writer ?? provider, link, unit, doc, change, id) }
    catch (error) {
      const definite = error instanceof FeishuRejected
      updateReview(db, id, definite ? 'failed' : 'uncertain', data, definite ? '飞书拒绝写入（错误码 ' + error.feishuCode + '）' :
        '结果待核对，请检查飞书原件', options.batch ? 'batched' : 'none')
      return fail(502, definite ? '飞书拒绝写回（错误码 ' + error.feishuCode + '）' : '写入结果待核对，系统不会自动重试',
        { status: definite ? 'failed' : 'uncertain' })
    }
    try {
      const fresh = await readCloud(provider, link, unit)
      let verified
      if (doc.kind === 'bitable') {
        const entry = await readBaseRecord(provider, link, actual, false, true)
        const remote = entry ? Object.fromEntries(Object.entries(doc.columns).map(([field, col]) =>
          [field, Object.hasOwn(entry.fields, col.name) ? entry.fields[col.name] : absent])) : null
        verified = change.op === 'delete' ? !entry : Boolean(entry) && confirmedCloud(doc, { rows: { [actual]: remote } }, change, actual)
      } else verified = confirmedCloud(doc, fresh, change, actual)
      if (!verified || !same(doc.columns, fresh.columns)) throw new Error('Feishu read-back mismatch')
      transaction(db, () => {
        if (!current(db, link, unit, scope, version)) throw new Error('Cloud baseline changed during write')
        saveSnapshot(db, link.id, unit, scope, version, advanceCloud(approved, fresh, actual))
        updateReview(db, id, 'applied', { ...data, actual_key: actual }, '已回读核对', options.batch ? 'batched' : notice ? 'sending' : 'none')
        audit(db, identity, 'cloud.review.write', id, link.source_title, { unit, action: change.op })
      }, true)
    } catch (error) {
      updateReview(db, id, 'uncertain', { ...data, actual_key: actual }, '写入后回读无法确认，请核对原件', options.batch ? 'batched' : 'none')
      return fail(502, '写入结果待核对，系统不会自动重试', { status: 'uncertain' })
    }
    cleanupLocked(link.id, unit).delete(change.key)
    checked.delete(linkKey(link.id, unit))
    if (!options.batch) await pushNotice(id, '人事云文档写回已回读', link.label + ' · ' + ({ add: '新增', edit: '修改', delete: '删除' })[change.op])
    return ok({ status: 'applied', key: actual })
  }

  function addChildId(parent, index) {
    const s = cloudHash([parent, index]).slice(0, 32)
    return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20)
  }
  const batchView = (payload, status) => ({ status, op: payload.batch.op, items: payload.batch.items.map(({ id, ...item }) => item) })
  async function batchCommit(identity, link, unit, body) {
    if (!mayEdit(identity) || !uuid(body.request_id) || !Array.isArray(body.items) || !int(body.items.length, 2, 100) ||
        body.items.some(item => !jsonObject(item) || item.unit !== undefined && item.unit !== unit || !['add', 'edit', 'delete'].includes(item.op))) {
      return fail(422, '请核对批量提交的文档与更改')
    }
    const id = body.request_id, scope = linkScope(link), hash = cloudHash(body)
    const previous = selectReview(db, id)
    if (previous) {
      const raw = JSON.parse(previous.data)
      if (!raw.batch || raw.request !== hash || previous.link_id !== link.id || previous.scope !== scope || previous.author !== identity.actor.id) {
        return fail(409, '该批次编号已使用')
      }
      return ok(batchView(raw, previous.status))
    }
    const { doc, version } = snapshot(db, link.id, unit, scope)
    if (!doc || openReview(db, link.id, unit)) return fail(409, '请先同步或核对上一笔写入')
    if (doc.kind === 'bitable' && body.items.some(item => item.op === 'delete' && !item.delete_confirmation)) return fail(422, '请逐条核对被删除记录')
    const op = new Set(body.items.map(item => item.op)).size === 1 ? body.items[0].op : 'mixed'
    const items = body.items.map((item, index) => ({ id: addChildId(id, index), label: item.key || '第 ' + (index + 1) + ' 项',
      op: item.op, status: 'pending', reason: null, fields: [] }))
    const data = { request: hash, batch: { op, items } }
    storeReview(db, { id, link: link.id, unit, scope, version, direction: 'out', status: 'batch_running', actor: identity.actor.id, data })
    let stopped = false
    for (const [index, item] of items.entries()) {
      if (stopped || shutdown.aborted) {
        item.status = 'skipped'
        item.reason = '未执行，请先核对前面的项目'
        continue
      }
      let result
      try { result = await commit(identity, link, unit, { ...body.items[index], request_id: item.id }, { batch: true }) }
      catch (error) {
        const child = selectReview(db, item.id)
        result = fail(502, error instanceof CloudConflict ? error.message : '未能核对该项目',
          { status: child?.status === 'executing' || child?.status === 'uncertain' ? 'uncertain' : 'failed' })
      }
      item.status = result.status === 200 ? 'applied' : result.body.status === 'uncertain' ? 'uncertain' : 'failed'
      item.reason = result.body.detail ?? null
      stopped = item.status === 'uncertain'
      updateReview(db, id, 'batch_running', data, null)
    }
    updateReview(db, id, 'batch_done', data, '逐项处理完成', notice ? 'sending' : 'none')
    audit(db, identity, 'cloud.review.batch', id, link.source_title, { count: items.length, op })
    const count = items.filter(item => item.status === 'applied').length
    await pushNotice(id, '人事云文档批次已核对', link.label + ' · 已写回 ' + count + ' / ' + items.length)
    return ok(batchView(data, 'batch_done'))
  }

  async function decide(identity, link, unit, form) {
    if (!uuid(form.review) || !['approve', 'reject', 'reconcile'].includes(form.action)) return fail(422, '请核对审核操作')
    const row = selectReview(db, form.review), scope = linkScope(link)
    if (!row || row.link_id !== link.id || row.unit !== unit || row.scope !== scope) return fail(404, '未找到当前文档同步单')
    if (!mayEdit(identity) && (form.action !== 'reconcile' || row.author !== identity.actor.id)) return noAuth()
    if (form.action === 'reconcile') {
      if (row.status !== 'uncertain') return fail(409, '当前状态不能人工核对')
      db.prepare("UPDATE cloud_reviews SET status='reconciled',reviewer=?,result='已人工检查原件' WHERE id=? AND status='uncertain'").run(identity.actor.id, row.id)
      audit(db, identity, 'cloud.review.reconcile', row.id, link.source_title, {})
      checked.delete(linkKey(link.id, unit))
      return ok({ status: 'reconciled' })
    }
    if (row.status !== 'pending') return fail(409, '该同步单已处理')
    if (form.action === 'reject') {
      db.prepare("UPDATE cloud_reviews SET status='rejected',reviewer=? WHERE id=?").run(identity.actor.id, row.id)
      audit(db, identity, 'cloud.review.reject', row.id, link.source_title, {})
      return ok({ status: 'rejected' })
    }
    if (row.direction !== 'in') return fail(409, '请重新预览并提交旧的写回草稿')
    const payload = JSON.parse(row.data)
    const fresh = await readCloud(provider, link, unit)
    if (!userAlive(identity)) return fail(401, '请重新登录')
    return transaction(db, () => {
      if (!current(db, link, unit, scope, row.version) || selectReview(db, row.id)?.status !== 'pending') return fail(409, '来源或基线已更新')
      if (!payload.snapshot || !same(payload.snapshot, fresh)) {
        updateReview(db, row.id, 'conflict', { ...payload, conflict: changes(payload.snapshot, fresh) }, '飞书原文已更新')
        return fail(409, '飞书内容已变，请重新检查差异')
      }
      saveSnapshot(db, link.id, unit, scope, row.version, fresh)
      db.prepare("UPDATE cloud_reviews SET status='applied',reviewer=? WHERE id=?").run(identity.actor.id, row.id)
      audit(db, identity, 'cloud.review.import', row.id, link.source_title, {})
      return ok({ status: 'applied' })
    }, true)
  }

  function recoverInterrupted() {
    const cutoff = new Date(Date.now() - 300_000).toISOString()
    const interrupted = db.prepare("SELECT id,link_id,unit,status,notification FROM cloud_reviews WHERE (status='executing' OR notification='sending') AND julianday(created_at)<julianday(?)").all(cutoff)
    for (const row of interrupted) {
      if (executing.has(linkKey(row.link_id, row.unit))) continue
      if (row.status === 'executing') db.prepare("UPDATE cloud_reviews SET status='uncertain',result='上次写入中断，请回到飞书核对' WHERE id=?").run(row.id)
      if (row.notification === 'sending') db.prepare("UPDATE cloud_reviews SET notification='unknown' WHERE id=?").run(row.id)
    }
    for (const row of db.prepare(reviews + " WHERE status='batch_running' AND julianday(created_at)<julianday(?)").all(cutoff)) {
      if (executing.has(linkKey(row.link_id, row.unit))) continue
      const data = JSON.parse(row.data)
      for (const item of data.batch.items) if (item.status === 'pending') {
        const child = selectReview(db, item.id)
        item.status = child?.status === 'applied' ? 'applied' : child?.status === 'failed' ? 'failed' :
          child ? 'uncertain' : 'skipped'
        if (item.status === 'uncertain') item.reason = '上次写入中断，请核对飞书原件'
      }
      updateReview(db, row.id, 'batch_done', data, '旧批次已恢复，请核对未完成项')
    }
  }

  return { enabled: Boolean(provider), provider,
    baseline(link, unit) { return snapshot(db, link.id, unit, linkScope(link)) },
    outcome(id) { return selectReview(db, id) },
    async retryNotice(identity, link, id) {
      if (!notice || !mayEdit(identity) || !userAlive(identity)) return noAuth()
      const result = db.prepare("UPDATE cloud_reviews SET notification='sending' WHERE id=? AND link_id=? AND author=? AND status='applied' AND notification='failed'")
        .run(id, link.id, identity.actor.id)
      if (!result.changes) return fail(409, '仅可重试明确失败的通知')
      await pushNotice(id, '人事云文档写回已回读', link.label)
      return ok({ notification: selectReview(db, id).notification })
    },
    readLink: id => readLink(db, id),
    busy: id => [...executing].some(key => key.startsWith(id + ':')) ||
      Boolean(db.prepare("SELECT 1 FROM cloud_reviews WHERE link_id=? AND status IN ('pending','executing','uncertain','batch_running') LIMIT 1").get(id)),
    async tick() { transaction(db, recoverInterrupted, true) },
    commitReview(identity, link, unit, form, options) { return exclusive(link, unit, () => commit(identity, link, unit, form, options)) },
    async route(identity, method, id, action, params, body) {
      if (method === 'GET' && id === 'reviews' && action === 'pending') {
        const rows = db.prepare("SELECT r.id,r.link_id,r.unit,r.direction,r.status,r.author,r.created_at,r.scope,l.label,l.source_title,l.source_type,l.source_token,l.table_id,l.binding " +
          "FROM cloud_reviews r JOIN feishu_document_links l ON l.id=r.link_id AND l.removed=0 WHERE (r.direction='in' AND r.status='pending') OR r.status='uncertain' ORDER BY r.created_at LIMIT 200").all()
        return ok({ items: rows.filter(row => row.scope === linkScope(row) && (mayEdit(identity) || row.author === identity.actor.id) &&
          maybeRead(identity, row)).map(({ id, link_id, unit, direction, status, created_at, label, source_title, author }) =>
          ({ id, link_id, unit, direction, status, created_at, title: label || source_title, submitted_by: author })) })
      }
      if (!identifier(id)) return fail(404, '找不到云文档关联')
      const link = readLink(db, id)
      if (!link || !editableKinds.has(link.source_type)) return fail(404, '没有可同步的云文档关联')
      if (!maybeRead(identity, link)) return noAuth()
      const unit = method === 'POST' ? body.unit ?? 'main' : params.get('unit') ?? 'main'
      if (!identifier(unit) || link.source_type !== 'sheet' && unit !== 'main') return fail(422, '请选择有效工作表或正文')
      if (method === 'GET' && action === 'workspace') return transaction(db, () => share(identity, link, unit))
      if (method === 'GET' && action.startsWith('batches/')) {
        const row = selectReview(db, action.slice('batches/'.length))
        if (!row || row.link_id !== id || row.scope !== linkScope(link) || row.author !== identity.actor.id && !mayEdit(identity)) return fail(404, '找不到写回批次')
        const raw = JSON.parse(row.data)
        return raw.batch ? ok(batchView(raw, row.status)) : fail(404, '找不到写回批次')
      }
      if (method === 'GET' && action === 'notification-status') {
        return ok(Object.fromEntries(db.prepare("SELECT id,notification FROM cloud_reviews WHERE link_id=? AND unit=? AND scope=? ORDER BY rowid DESC LIMIT 30")
          .all(id, unit, linkScope(link)).map(row => [row.id, row.notification])))
      }
      if (!provider) return fail(503, '飞书云文档应用尚未配置')
      if (method === 'GET' && action === 'units') return exclusive(link, 'units', async () => ok({ units: link.source_type === 'sheet'
        ? (await sheetUnits(provider, link)).map(row => ({ id: row.sheet_id, name: row.title, label: row.title }))
        : [{ id: 'main', name: link.table_title || link.source_title, label: link.table_title || link.source_title }] }))
      if (method === 'GET' && action === 'fields') {
        const { doc } = snapshot(db, id, unit, linkScope(link))
        const configured = bindingOf(link).columns ?? []
        return ok({ fields: configured.map(row => ({ ...row, name: row.label, type: doc?.columns?.[row.id]?.type, selected: true }))
          .filter(row => identity.actor.view_sensitive || !restrictedColumn(row)) })
      }
      if (action === 'remote-status' && method === 'GET') {
        return exclusive(link, unit, async () => {
          const { doc } = snapshot(db, id, unit, linkScope(link)), remote = await readCloud(provider, link, unit)
          return ok({ changed: !doc || signature(doc) !== signature(remote), checked_at: timestamp() })
        })
      }
      if (method !== 'POST') return fail(404, '找不到云文档操作')
      if (action === 'sync' || action === 'compare') return pull(identity, link, unit, params.get('force') === 'true', action === 'compare')
      if (action === 'lock' || action === 'unlock') return takeLock(identity, link, unit, body.key, action === 'unlock')
      if (action === 'delete-preview') return deletePreview(identity, link, unit, body)
      if (action === 'decision') return exclusive(link, unit, () => decide(identity, link, unit, body))
      if (action === 'commit') return exclusive(link, unit, () => commit(identity, link, unit, body))
      if (action === 'commit-batch') return exclusive(link, unit, () => batchCommit(identity, link, unit, body))
      return fail(404, '找不到云文档操作')
    },
  }
}
