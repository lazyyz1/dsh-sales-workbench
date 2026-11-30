/** Persist actor- and version-bound HR proposals and commit them only after interactive confirmation. */
import { randomUUID } from 'node:crypto'
import { labels, reviewedWrites, weekData } from './attendance.mjs'
import { actDocument, documentView, downloadGeneratedDocument, prepareDocument } from './review-document.mjs'
import { applyMaintenance, prepareMaintenance, reviseMaintenance } from './review-maintenance.mjs'
import { audit, fail, identifier, int, jsonObject, ok, today, transaction, validDay } from './shared.mjs'
import { completeTasks } from './tasks.mjs'

const groupOf = { tasks: 'tasks', attendance_week: 'attendance', onboarding: 'contract', contract_template: 'contract',
  maintenance: 'employee', cloud: 'cloud', document: 'documents', word_archive: 'documents' }
const kindLabel = { tasks: '完成待办', attendance_week: '考勤周核对', onboarding: '入职合同', contract_template: '模板审核',
  maintenance: '员工及档案维护', cloud: '飞书云文档', document: '文档审核', word_archive: 'Word 归档' }
const now = () => Math.floor(Date.now() / 1000)
export const hrSessionId = value => typeof value === 'string' && /^session-[a-f0-9-]{36}$/i.test(value)
const liveAccess = identity => 'native:' + JSON.stringify([identity.actor.revision, identity.actor.review_employee_imports,
  identity.actor.manage_attendance, identity.actor.maintain_templates, identity.actor.view_sensitive])
const available = new Set(['tasks', 'attendance_week', 'document', 'maintenance', 'onboarding', 'word_archive', 'cloud'])
const select = 'SELECT *,hr_decrypt(payload) AS decoded,CASE WHEN origin IS NOT NULL THEN hr_decrypt(origin) END AS decoded_origin,' +
  'CASE WHEN receipt IS NOT NULL THEN hr_decrypt(receipt) END AS decoded_receipt FROM hr_ai_reviews'

function access(identity, kind) {
  if (kind === 'contract_template') return identity.actor.maintain_templates && identity.actor.view_sensitive
  return kind === 'word_archive' || Boolean(identity.actor.review_employee_imports &&
    (kind !== 'attendance_week' || identity.actor.manage_attendance) && (kind !== 'onboarding' || identity.actor.view_sensitive))
}

function status(row, identity, stamp) {
  if (row.status !== 'pending') return row.status
  if (row.expires_at <= stamp) return 'expired'
  const revision = row.kind === 'contract_template' ? 'template-native:' + identity.actor.revision : liveAccess(identity)
  return row.login_hash === identity.loginHash && row.access_revision === revision ? 'pending' : 'stale'
}

function recheckable(row, state, stamp, retention) {
  return available.has(row.kind) && row.kind !== 'cloud' && ['stale', 'expired'].includes(state) && Boolean(row.origin || row.kind === 'word_archive') &&
    !row.dismissed_at && !row.rechecked_by && row.expires_at > stamp - retention
}

function summary(row, draft) {
  if (row.kind === 'word_archive' && draft.name) return '保存 Word · ' + draft.name
  if (row.kind === 'onboarding' && draft.template) return '入职合同 · ' + draft.template.title
  if (row.kind === 'cloud' && draft.name) return '飞书写回 · ' + draft.name
  if (row.kind === 'tasks' && Array.isArray(draft)) return '完成 ' + draft.length + ' 条待办'
  if (row.kind === 'attendance_week') return '核对 ' + (draft.rows?.length ?? 0) + ' 条考勤'
  if (row.kind === 'document' && draft.native) return '生成文档 · ' + draft.title
  if (row.kind === 'maintenance' && draft.native) return '人事变更 · ' + draft.title
  return kindLabel[row.kind] ?? '人事审核'
}

function queueItem(row, state, stamp, retention) {
  const draft = JSON.parse(row.decoded)
  const origin = row.decoded_origin ? JSON.parse(row.decoded_origin) : {}
  const can_recheck = recheckable(row, state, stamp, retention)
  return { id: row.id, session_id: row.session_id, turn: origin.turn ?? row.turn, kind: row.kind,
    operation: row.kind === 'maintenance' ? draft.operation ?? null : null,
    group: row.kind === 'maintenance' && draft.operation?.startsWith('file_') ? 'documents' : groupOf[row.kind] ?? 'employee',
    status: state, expires_at: row.expires_at, version: row.version, summary: summary(row, draft),
    batchable: row.kind === 'tasks' && state === 'pending', can_recheck, recheck_of: row.recheck_of }
}

function taskDraft(db, form) {
  if (!Array.isArray(form.task_titles) || !form.task_titles.length || form.task_titles.length > 10 ||
      form.task_titles.some(title => typeof title !== 'string' || !title.trim() || title.length > 100)) {
    return fail(422, '请提供一至十条待办的准确名称')
  }
  const titles = [...new Set(form.task_titles.map(title => title.trim()))]
  const lookup = db.prepare('SELECT id,title,revision FROM tasks WHERE title=? AND completed_at IS NULL AND deleted_at IS NULL AND reminder_kind IS NULL ' +
    'AND NOT EXISTS (SELECT 1 FROM employees WHERE id=tasks.employee_id AND voided_at IS NOT NULL) LIMIT 2')
  const draft = []
  for (const title of titles) {
    const matched = lookup.all(title)
    if (matched.length !== 1) return fail(422, '待办不存在、已完成，或名称无法唯一定位')
    draft.push(matched[0])
  }
  return { draft, origin: { task_titles: titles } }
}

function weekDraft(db, weekdays, body) {
  const { start, end, department, changes = [] } = body
  if (!validDay(start) || !validDay(end) || department && (typeof department !== 'string' || department.length > 50) ||
      !Array.isArray(changes) || changes.length > 300) return fail(422, '请核对周核对日期、部门和考勤变更')
  if (changes.some(item => !jsonObject(item) || typeof item.employee_number !== 'string' || !validDay(item.work_date) ||
      !Object.hasOwn(labels, item.status) || item.late !== undefined && typeof item.late !== 'boolean' ||
      item.early_leave !== undefined && typeof item.early_leave !== 'boolean' || item.status !== 'present' && (item.late || item.early_leave))) {
    return fail(422, '请核对每条考勤的工号、日期和状态')
  }
  const request = { start, end, department: department ?? null, changes }
  const week = weekData(db, weekdays, today(), new URLSearchParams({ start, end, ...(department && { department }) }), true)
  if (week.status !== 200) return week
  const entries = week.body
  const rows = []
  for (const section of ['abnormal', 'missing']) for (const item of entries[section]) {
    const key = item.employee_id + ':' + item.date
    const current = { status: item.status ?? null, late: item.late ?? false, early_leave: item.early_leave ?? false }
    rows.push({ key, section, employee_id: item.employee_id, name: item.name, number: item.number, department: item.department,
      date: item.date, revision: item.revision, current, has_note: item.has_note ?? false, updated_by: item.updated_by ?? null,
      target: section === 'abnormal' ? { ...current } : null, selected: false, conflict: false })
  }
  const ignored = []
  for (const change of changes) {
    const matches = rows.filter(row => row.number.toLowerCase() === change.employee_number.trim().toLowerCase() && row.date === change.work_date)
    if (matches.length !== 1) { ignored.push({ employee_number: change.employee_number, date: change.work_date, reason: '找不到对应待核对考勤' }); continue }
    const [row] = matches
    row.target = { status: change.status, late: change.late ?? false, early_leave: change.early_leave ?? false }
    row.selected = JSON.stringify(row.target) !== JSON.stringify(row.current)
  }
  return { draft: { start, end, department: department ?? null, workdays: entries.workdays, request, rows, ignored,
    counts: entries.counts }, origin: { request } }
}

function display(db, row, draft, state, reason) {
  const body = { id: row.id, status: state, version: row.version, expires_at: row.expires_at, actor_name: row.actor_name,
    rechecked_by: row.rechecked_by, reason: reason ?? null, receipt: row.decoded_receipt ? JSON.parse(row.decoded_receipt) : null }
  if (row.kind === 'document') return { ...body, kind: row.kind, items: [],
    ...(state === 'pending' && draft.native && { document: documentView(db, draft) }) }
  if (row.kind === 'maintenance') {
    const { operation, title, employee, category, changes } = draft
    return { ...body, kind: row.kind, items: [], ...(draft.native && { maintenance_draft: { operation, title, employee, category, changes } }) }
  }
  if (row.kind === 'attendance_week') {
    const { request, rows, ...week } = draft
    return { ...body, kind: row.kind, items: [], attendance_week: { ...week,
      rows: rows.map(({ employee_id, revision, ...visible }) => visible) } }
  }
  const lookup = db.prepare("SELECT t.owner_id,e.number,json_extract(e.profile,'$.name') AS name FROM tasks t " +
    'LEFT JOIN employees e ON e.id=t.employee_id AND e.voided_at IS NULL WHERE t.id=? AND t.revision=? AND t.deleted_at IS NULL')
  return { ...body, items: draft.map(item => {
    const context = lookup.get(item.id, item.revision)
    return context ? { ...item, task_context: { owner_id: context.owner_id,
      employee: context.number ? { name: context.name, number: context.number } : null } } : item
  }) }
}

function current(db, form, identity) {
  return db.prepare(select + ' WHERE id=? AND session_id=? AND actor_id=?').get(form.id, form.session_id, identity.actor.id)
}

function receipt(db, row, identity, outcome) {
  const completed = { ...outcome, executed_by: identity.actor.name, executed_at: new Date().toISOString(),
    audit_href: '/hr-archive/api/workbench/audit?q=' + row.id, workbench_href: outcome.workbench_href ?? '/hr-workbench' }
  audit(db, identity, 'hr.review.applied', row.id, '会话审核 ' + row.id, { ...outcome, version: row.version })
  db.prepare("UPDATE hr_ai_reviews SET status='applied',receipt=hr_encrypt(?) WHERE id=?").run(JSON.stringify(completed), row.id)
  return completed
}

export function createReviews(db, weekdays, config, { onboarding, wordDrafts, cloudAi } = {}) {
  const ttl = config.reviewTtl ?? 14_400, retention = config.reviewRetention ?? 604_800
  if (!int(ttl, 60, 86_400) || !int(retention, 3600, 2_592_000)) throw new Error('人事审核有效期配置无效')
  const prepare = (kind, identity, input, session) => {
    if (kind === 'onboarding') return onboarding?.prepare(identity, input) ?? fail(503, '尚未配置入职合同')
    if (kind === 'word_archive') return wordDrafts?.prepare(identity, input, session) ?? fail(503, 'Word 草稿尚未就绪')
    if (kind === 'tasks') return taskDraft(db, input)
    if (kind === 'document') return prepareDocument(db, identity, input)
    if (kind === 'maintenance') return prepareMaintenance(db, identity, input)
    return weekDraft(db, weekdays, input)
  }
  function insert(kind, session, turn, identity, plan, prior = null) {
    const id = randomUUID().replaceAll('-', '')
    db.prepare('INSERT INTO hr_ai_reviews(id,session_id,turn,actor_id,actor_name,login_hash,access_revision,version,status,expires_at,payload,kind,origin,recheck_of) ' +
      "VALUES(?,?,?,?,?,?,?,1,'pending',?,hr_encrypt(?),?,hr_encrypt(?),?)")
        .run(id, session, turn, identity.actor.id, identity.actor.name, identity.loginHash, liveAccess(identity), Math.min(now() + ttl, plan.draft.expires_at ?? Infinity),
        JSON.stringify(plan.draft), kind, JSON.stringify({ ...plan.origin, turn: prior?.turn ?? plan.origin.turn ?? turn }), prior?.id ?? null)
    return id
  }

  function propose(identity, session, turn, kind, form, prepared) {
    if (!available.has(kind) || !hrSessionId(session) || !int(turn, 0) || !access(identity, kind) || !identity.active()) {
      return fail(403, '当前账号或会话无权创建审核')
    }
    return transaction(db, () => {
      const previous = db.prepare(select + ' WHERE session_id=? AND turn=?').get(session, turn)
      if (kind === 'word_archive' && previous) {
        const draft = JSON.parse(previous.decoded)
        return previous.actor_id === identity.actor.id && status(previous, identity, now()) === 'pending' &&
          previous.kind === kind && draft.native && (!form.draft_id || form.draft_id === draft.draft_id)
          ? ok({ id: previous.id, count: 1 }) : fail(409, '当前轮次已有审核卡，请在原卡片处理')
      }
      const plan = kind === 'cloud' ? prepared ?? fail(422, '请先核对飞书原文') : prepare(kind, identity, form, session)
      if (plan.status) return plan
      const count = kind === 'tasks' ? plan.draft.length : kind === 'attendance_week' ? plan.draft.rows.length : 1
      if (previous) {
        if (previous.actor_id === identity.actor.id && status(previous, identity, now()) === 'pending' &&
            previous.kind === kind && JSON.stringify(JSON.parse(previous.decoded)) === JSON.stringify(plan.draft)) {
          return ok({ id: previous.id, count })
        }
        return fail(409, '当前轮次已有审核卡，请在原卡片处理')
      }
      return ok({ id: insert(kind, session, turn, identity, plan), count })
    }, true)
  }

  function extended(db, row, draft, state, reason) {
    if (row.kind === 'word_archive' || row.kind === 'onboarding') {
      const { id, version, expires_at, actor_name, rechecked_by } = row
      const saved = row.decoded_receipt ? JSON.parse(row.decoded_receipt) : null
      const { entered_fields, employee_revision, native, ...preview } = draft
      return { id, version, expires_at, actor_name, kind: row.kind, status: state, reason: reason ?? null, items: [], rechecked_by,
        receipt: row.kind === 'onboarding' && saved ? { ...saved, feishu: onboarding?.progress(saved.employee_id) } : null,
        ...(row.kind === 'word_archive' && saved && { word_archive_receipt: saved.word_archive_receipt ?? saved }),
        ...(state === 'pending' && draft.native && (row.kind === 'word_archive' ? { word_archive: preview } : { contract: onboarding.view(draft) })) }
    }
    return display(db, row, draft, state, reason)
  }
  async function act(identity, form) {
    const verbs = ['read', 'cancel', 'revise', 'confirm', 'word', 'document_form', 'retry_notification']
    if (!hrSessionId(form.session_id) || !identifier(form.id) || !verbs.includes(form.verb) ||
        form.verb !== 'read' && !int(form.version, 1)) return fail(422, '请核对审核操作和版本')
    if (current(db, form, identity)?.kind === 'cloud') return actCloud(identity, form)
    if (form.verb === 'retry_notification') return fail(422, '此审核卡没有飞书通知')
    const staged = form.verb === 'revise' && form.contract && onboarding ? await onboarding.stageFiles(form.contract) : null
    if (!identity.active()) return fail(401, '请重新登录')
    return transaction(db, () => {
      const row = current(db, form, identity)
      if (!row || row.dismissed_at) return fail(404, '未找到当前会话的审核单')
      if (!access(identity, row.kind)) return fail(403, '当前账号无权审核这类人事变更')
      if (!available.has(row.kind)) return fail(409, '这张旧版审核卡需在原工作台处理')
      if (form.verb === 'word' && !['onboarding', 'document'].includes(row.kind) || form.verb === 'document_form' && row.kind !== 'document') {
        return fail(422, '当前审核卡没有此 Word 操作')
      }
      const draft = JSON.parse(row.decoded)
      const state = status(row, identity, now()), verb = form.verb
      if (state !== 'pending') return verb === 'word' ? fail(409, 'Word 预览已失效') : ok(extended(db, row, draft, state))
      if (form.version !== undefined && form.version !== row.version) return ok(extended(db, row, draft, state, 'version'))
      if (verb === 'read') return ok(extended(db, row, draft, state))
      if (verb === 'cancel') {
        if (row.kind === 'word_archive' && draft.native) wordDrafts?.accept(identity, draft, 'cancel')
        db.prepare("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=?").run(row.id)
        if (row.kind === 'onboarding') db.prepare("UPDATE hr_ai_reviews SET payload=hr_encrypt('{}') WHERE id=?").run(row.id)
        return ok(extended(db, row, draft, 'cancelled'))
      }
      if (row.kind === 'onboarding' || row.kind === 'word_archive') {
        if (!draft.native || row.kind === 'word_archive' && verb !== 'confirm') return fail(409, '请重新打开当前审核')
        const result = row.kind === 'onboarding' ? onboarding?.apply(row, identity, draft, form, staged)
          : wordDrafts?.accept(identity, draft, 'confirm')
        if (!result) return fail(503, '审核服务尚未就绪')
        if (result.status) return result
        if (result.stale) {
          if (verb !== 'word') db.prepare("UPDATE hr_ai_reviews SET status='stale' WHERE id=?").run(row.id)
          return verb === 'word' ? fail(409, '员工档案或合同模板已更新') : ok(extended(db, row, draft, 'stale', result.stale))
        }
        if (result.updated) {
          db.prepare('UPDATE hr_ai_reviews SET payload=hr_encrypt(?),version=version+1,expires_at=? WHERE id=?')
            .run(JSON.stringify(result.updated), now() + ttl, row.id)
          return ok(extended(db, current(db, form, identity), result.updated, 'pending'))
        }
        receipt(db, row, identity, result.completed)
        if (row.kind === 'onboarding') db.prepare("UPDATE hr_ai_reviews SET payload=hr_encrypt('{}') WHERE id=?").run(row.id)
        return ok(extended(db, current(db, form, identity), {}, 'applied'))
      }
      if (row.kind === 'document') {
        const result = actDocument(db, row, identity, draft, form)
        if (result.status) return result
        if (result.stale) {
          if (verb !== 'word') db.prepare("UPDATE hr_ai_reviews SET status='stale' WHERE id=?").run(row.id)
          return verb === 'word' ? fail(409, '原模板或档案已更新') : ok(display(db, row, draft, 'stale', 'template'))
        }
        if (result.updated) {
          db.prepare('UPDATE hr_ai_reviews SET payload=hr_encrypt(?),version=version+1,expires_at=? WHERE id=?')
            .run(JSON.stringify(result.updated), now() + ttl, row.id)
          return ok(display(db, current(db, form, identity), result.updated, 'pending'))
        }
        return ok({ ...display(db, row, draft, 'applied'), receipt: receipt(db, row, identity, result.completed) })
      }
      if (row.kind === 'maintenance') {
        if (!draft.native) return fail(409, '请重新发起审核')
        const result = verb === 'revise' ? reviseMaintenance(db, identity, draft, JSON.parse(row.decoded_origin), form.maintenance_form)
          : applyMaintenance(db, identity, draft, form)
        if (result.status === 409) {
          db.prepare("UPDATE hr_ai_reviews SET status='stale' WHERE id=?").run(row.id)
          return ok(display(db, row, draft, 'stale', 'target'))
        }
        if (result.status) return result
        if (result.updated) {
          db.prepare('UPDATE hr_ai_reviews SET payload=hr_encrypt(?),version=version+1,expires_at=? WHERE id=?')
            .run(JSON.stringify(result.updated), now() + ttl, row.id)
          return ok(display(db, current(db, form, identity), result.updated, 'pending'))
        }
        return ok({ ...display(db, row, draft, 'applied'), receipt: receipt(db, row, identity, result.completed) })
      }
      let refreshed, outcome
      if (row.kind === 'tasks') {
        if (verb === 'revise') {
          if (!Array.isArray(form.selection) || !form.selection.length || form.selection.length > draft.length ||
              new Set(form.selection).size !== form.selection.length) return fail(422, '请在原审核卡内选择待办')
          refreshed = draft.filter(item => form.selection.includes(item.id))
          if (refreshed.length !== form.selection.length) return fail(422, '请在原审核卡内选择待办')
        }
        const check = refreshed ?? draft
        const lookup = db.prepare('SELECT revision FROM tasks WHERE id=? AND deleted_at IS NULL AND completed_at IS NULL AND reminder_kind IS NULL ' +
          'AND NOT EXISTS (SELECT 1 FROM employees WHERE id=tasks.employee_id AND voided_at IS NOT NULL)')
        if (!check.length || check.some(item => lookup.get(item.id)?.revision !== item.revision)) {
          db.prepare("UPDATE hr_ai_reviews SET status='stale' WHERE id=?").run(row.id)
          return ok(display(db, row, draft, 'stale', 'target'))
        }
        if (verb === 'confirm') outcome = completeTasks(db, check.map(item => item.id), identity, row.id)
      } else if (verb === 'revise') {
        const rows = form.week_form?.rows
        if (!Array.isArray(rows) || rows.length > draft.rows.length || rows.some(item => !jsonObject(item) ||
            typeof item.selected !== 'boolean' || typeof item.late !== 'boolean' || typeof item.early_leave !== 'boolean' ||
            !(item.status === null || Object.hasOwn(labels, item.status)) || item.status !== 'present' && (item.late || item.early_leave))) {
          return fail(422, '请核对考勤周核对选择')
        }
        const choices = new Map(rows.map(item => [item.key, item]))
        if (choices.size !== rows.length || rows.some(item => !draft.rows.some(row => row.key === item.key))) return fail(422, '请核对原审核卡的考勤项目')
        refreshed = { ...draft, rows: draft.rows.map(row => {
          const item = choices.get(row.key)
          return item ? { ...row, selected: item.selected && item.status !== null,
            target: item.status === null ? null : { status: item.status, late: item.late, early_leave: item.early_leave } } : row
        }) }
      } else {
        const changes = draft.rows.filter(item => item.selected && item.target && JSON.stringify(item.target) !== JSON.stringify(item.current))
        outcome = reviewedWrites(db, today(), identity, { source: 'review', rows: changes.map(item => ({
          employee_id: item.employee_id, work_date: item.date, expected_revision: item.revision, ...item.target,
        })) }, true)
      }
      if (verb === 'revise') {
        db.prepare('UPDATE hr_ai_reviews SET payload=hr_encrypt(?),version=version+1,expires_at=? WHERE id=?').run(JSON.stringify(refreshed), now() + ttl, row.id)
        return ok(display(db, current(db, form, identity), refreshed, 'pending'))
      }
      if (outcome.status !== 200) {
        if (outcome.status !== 409) return outcome
        db.prepare("UPDATE hr_ai_reviews SET status='stale' WHERE id=?").run(row.id)
        return ok(display(db, row, draft, 'stale', 'target'))
      }
      const summary = row.kind === 'attendance_week' ? { count: outcome.body.saved,
        attendance_week: { start: draft.start, end: draft.end, changes: outcome.body.changes } } : outcome.body
      return ok({ ...display(db, row, draft, 'applied'), receipt: receipt(db, row, identity, summary) })
    }, !['read', 'word'].includes(form.verb))
  }

  function cloudView(row, draft, state, outcome, reason, detail) {
    const base = { id: row.id, status: state, version: row.version, expires_at: row.expires_at, actor_name: row.actor_name, kind: 'cloud',
      reason: reason ?? null, items: [], receipt: null, ...(detail && { detail }) }
    if (!draft.native || !['pending', 'applied', 'executing', 'uncertain', 'failed'].includes(state)) return base
    const payload = outcome ? JSON.parse(outcome.data) : {}
    return { ...base, cloud_draft: { title: draft.name, source_href: draft.url, operation: draft.command.op,
      record: payload.actual_key ?? (draft.command.key || null), changes: outcome ? [] : draft.changes, hidden_fields: draft.hidden_fields,
      ...(outcome && { workbench_href: '/?panel=hr-workbench&cloud=' + draft.target,
        audit_href: '/hr-archive/api/workbench/audit?q=' + outcome.id, notification: outcome.notification }) } }
  }

  async function actCloud(identity, form) {
    if (!cloudAi || !access(identity, 'cloud') || !identity.active()) return fail(403, '当前账号无权审核云文档')
    if (!['read', 'confirm', 'cancel', 'retry_notification'].includes(form.verb)) return fail(422, '请核对写回审核操作')
    const load = () => current(db, form, identity)
    const row = load()
    if (!row || row.dismissed_at) return fail(404, '未找到当前云文档审核')
    const draft = JSON.parse(row.decoded), state = status(row, identity, now())
    if (!draft.native || row.login_hash !== identity.loginHash || row.access_revision !== liveAccess(identity)) return ok(cloudView(row, draft, 'stale', null, 'authority'))
    const readOutcome = () => cloudAi.outcome(row.id)
    const outcomeView = outcome => ok(cloudView(load() ?? row, draft, outcome.status === 'reconciled' ? 'uncertain' : outcome.status, outcome))
    let outcome = readOutcome()
    if (outcome) {
      if (form.verb === 'retry_notification' && form.version === row.version) {
        const retry = await cloudAi.retry(identity, draft, row.id)
        if (retry.status !== 200) return retry
        outcome = readOutcome()
      }
      return outcomeView(outcome)
    }
    if (state !== 'pending') return ok(cloudView(row, draft, state))
    if (form.verb === 'read') return ok(cloudView(row, draft, state))
    if (form.version !== row.version) return ok(cloudView(row, draft, state, null, 'version'))
    if (form.verb === 'retry_notification') return fail(409, '飞书写回尚未完成')
    if (form.verb === 'cancel') return transaction(db, () => {
      const next = readOutcome()
      if (next) return outcomeView(next)
      db.prepare("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=? AND status='pending' AND version=?").run(row.id, row.version)
      return ok(cloudView(row, draft, 'cancelled'))
    }, true)
    if (form.acknowledged !== true) return fail(422, '请核对飞书原文和拟写入内容后确认')
    const result = await cloudAi.apply(row, identity, draft, () => {
      const latest = load()
      return Boolean(latest && identity.active() && latest.version === row.version && status(latest, identity, now()) === 'pending')
    })
    outcome = readOutcome()
    if (outcome?.status === 'applied') {
      db.prepare("UPDATE hr_ai_reviews SET status='applied' WHERE id=? AND status='pending'").run(row.id)
      return outcomeView(outcome)
    }
    if (outcome) return outcomeView(outcome)
    return result.status === 409 ? ok(cloudView(row, draft, 'pending', null, 'conflict', result.body.detail)) : result
  }

  function queue(identity, params) {
    const stamp = now(), requested = Number(params.get('recheck_page') ?? '1'), size = 10
    if (!int(requested, 1, 10_000)) return fail(422, '请核对审核列表页码')
    const rows = db.prepare(select + " WHERE actor_id=? AND dismissed_at IS NULL AND status IN ('pending','expired','stale') " +
      'AND expires_at>? ORDER BY expires_at,id LIMIT 2000').all(identity.actor.id, stamp - retention)
    const items = [], old = []
    for (const row of rows) {
      if (!access(identity, row.kind)) continue
      if (row.kind === 'contract_template' && !JSON.parse(row.decoded_origin ?? '{}').conversation_template) continue
      const state = status(row, identity, stamp)
      if (state === 'pending') items.push(queueItem(row, state, stamp, retention))
      else if (recheckable(row, state, stamp, retention)) old.push(queueItem(row, state, stamp, retention))
    }
    const page = Math.min(requested, Math.max(1, Math.ceil(old.length / size)))
    return ok({ items: items.slice(0, 200), now: stamp, recheck_seconds: retention,
      recheck: { items: old.slice((page - 1) * size, page * size), total: old.length, page, page_size: size } })
  }

  function recover(identity, form) {
    if (!hrSessionId(form.session_id) || !identifier(form.id)) return fail(422, '请核对审核单')
    return transaction(db, () => {
      const row = current(db, form, identity), stamp = now()
      if (!row) return fail(404, '未找到当前会话的审核单')
      const effective = status(row, identity, stamp)
      if (!access(identity, row.kind) || !recheckable(row, effective, stamp, retention)) return fail(409, '审核单已变化，请重新核对')
      const origin = row.decoded_origin ? JSON.parse(row.decoded_origin) : JSON.parse(row.decoded)
      const plan = prepare(row.kind, identity, row.kind === 'attendance_week' ? origin.request ?? {} : origin, row.session_id)
      if (plan.status) return plan
      // Recovery cards share the original session but never occupy a real positive turn.
      const turn = db.prepare('SELECT min(turn) AS first FROM hr_ai_reviews WHERE session_id=?').get(row.session_id).first
      const id = insert(row.kind, row.session_id, Math.min(turn ?? 0, 0) - 1, identity, plan, row)
      db.prepare('UPDATE hr_ai_reviews SET status=?,rechecked_by=? WHERE id=?').run(effective, id, row.id)
      audit(db, identity, 'hr.review.recheck', id, '重新核对人事审核', { original: row.id })
      return ok({ id, session_id: row.session_id })
    }, true)
  }

  function dismiss(identity, form) {
    if (!Array.isArray(form.cards) || !form.cards.length || form.cards.length > 100 ||
        form.cards.some(card => !jsonObject(card) || !identifier(card.id) || !hrSessionId(card.session_id))) return fail(422, '请核对审核列表')
    return transaction(db, () => {
      const stamp = now(), rows = new Map()
      for (const card of form.cards) {
        const row = current(db, card, identity)
        if (!row) return fail(404, '未找到当前会话的审核单')
        if (row.dismissed_at) continue
        const state = status(row, identity, stamp)
        if (!access(identity, row.kind) || !recheckable(row, state, stamp, retention)) return fail(409, '所选审核记录已变化')
        rows.set(row.id, state)
      }
      for (const [id, state] of rows) {
        db.prepare('UPDATE hr_ai_reviews SET status=?,dismissed_at=? WHERE id=?').run(state, new Date().toISOString(), id)
        audit(db, identity, 'hr.review.dismissed', id, '删除待重新核对审核单', { status: state })
      }
      return ok({ dismissed: [...new Set(form.cards.map(card => card.id))] })
    }, true)
  }
  function startWord(identity, draftId) {
    if (!identity.active() || !wordDrafts) return fail(403, '当前账号无权创建审核')
    return transaction(db, () => {
      const previous = db.prepare(select + " WHERE actor_id=? AND kind='word_archive' AND status='pending' AND " +
        "json_extract(hr_decrypt(payload),'$.draft_id')=? ORDER BY rowid DESC LIMIT 1").get(identity.actor.id, draftId)
      if (previous && status(previous, identity, now()) === 'pending') return ok({ id: previous.id, session_id: previous.session_id })
      const plan = wordDrafts.prepare(identity, { draft_id: draftId })
      if (plan.status) return plan
      const turn = db.prepare('SELECT min(turn) AS first FROM hr_ai_reviews WHERE session_id=?').get(plan.sessionId).first
      const id = insert('word_archive', plan.sessionId, Math.min(turn ?? 0, 0) - 1, identity, plan)
      return ok({ id, session_id: plan.sessionId })
    }, true)
  }
  return { propose, startWord, async proposeCloud(identity, session, turn, form, live) {
    if (!cloudAi?.configured || !hrSessionId(session) || !int(turn, 0) || !live()) return fail(403, '会话没有云文档写回权限')
    const plan = await cloudAi.prepare(identity, form)
    if (plan.status) return plan
    if (!live()) return fail(403, '会话授权已失效')
    return propose(identity, session, turn, 'cloud', form, plan)
  }, route(identity, method, path, params, body) {
    const generated = /^\/documents\/([a-f0-9]{32})$/.exec(path)
    if (method === 'GET' && generated) return downloadGeneratedDocument(db, identity, generated[1])
    if (method === 'GET' && path === '/reviews/pending') return transaction(db, () => queue(identity, params))
    if (method === 'POST' && path === '/review') return act(identity, body)
    if (method === 'POST' && path === '/review/recheck') return recover(identity, body)
    if (method === 'POST' && path === '/reviews/dismiss') return dismiss(identity, body)
    return fail(404, '找不到此操作')
  } }
}
