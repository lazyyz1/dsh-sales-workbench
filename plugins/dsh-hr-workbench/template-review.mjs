/** Human review and versioned publication of explicit fields in DOCX templates. */
import { randomUUID } from 'node:crypto'
import { digest, fileLimit, fileResult, mime, validFile } from './files.mjs'
import { canReadDocument } from './documents.mjs'
import { redactHrText } from './hr-query.mjs'
import { audit, fail, identifier, int, jsonObject, ok, transaction } from './shared.mjs'
import { readTemplate } from './templates.mjs'
import { cleanContractSource, inspectWord, rewriteWord, validateProofTemplate } from './word.mjs'

const ticks = () => Math.floor(Date.now() / 1000)
const allowed = identity => identity.actor.maintain_templates && identity.actor.view_sensitive
const scope = identity => 'template-native:' + identity.actor.revision
const select = 'SELECT *,hr_decrypt(payload) AS data,CASE WHEN receipt IS NOT NULL THEN hr_decrypt(receipt) END AS result FROM hr_ai_reviews'
const fieldName = /^[^{}<>\u0000-\u001f]{1,80}$/u
const privateField = /(?:证件|身份证|家庭住址|住址|银行|银行卡|银行账号|私人电话|手机号码|紧急联系人|出生|个人邮箱|工资|金额|salary|phone|passport)/iu
const aliases = { 乙方: '姓名', 乙方姓名: '姓名', 员工姓名: '姓名', 员工工号: '工号', 甲方: '签约主体', 甲方名称: '签约主体',
  用人单位: '签约主体', 工作岗位: '岗位', 职务: '岗位', 合同起始日期: '合同开始日期', 合同终止日期: '合同到期日期',
  工资: '薪资', 基本工资: '薪资', 身份证号: '证件号', 身份证号码: '证件号', 身份证: '证件号',
  联系电话: '手机号码', 手机号: '手机号码', 家庭住址: '通讯地址' }
const contractFields = new Set(['姓名', '工号', '签约主体', '部门', '岗位', '入职日期', '合同开始日期', '合同到期日期', '薪资',
  '证件号', '手机号码', '通讯地址', '个人邮箱', '银行卡号', '银行账号'])
const requiredContractFields = ['姓名', '工号', '签约主体', '岗位', '入职日期', '合同开始日期', '合同到期日期', '薪资']

function makeDraft(row) {
  const info = inspectWord(Buffer.from(row.file))
  return { id: row.id, revision: row.version, sourceDigest: digest(row.file), title: row.title, usage: row.usage,
    category: row.category, ...info, ready: false }
}
function show(row, draft, status = row.status, reason = null) {
  return { id: row.id, status, version: row.version, expires_at: row.expires_at, actor_name: row.actor_name, kind: 'contract_template',
    reason, items: [], receipt: row.result ? JSON.parse(row.result) : null,
    ...(status === 'pending' && { template_draft: { title: draft.title, usage: draft.usage, category: draft.category,
      publish_version: (draft.revision ?? 0) + 1, paragraphs: draft.paragraphs ?? [],
      candidates: (draft.candidates ?? []).map(({ start, end, ...item }) => item), image_count: draft.image_count ?? 0,
      source: draft.conversation ? draft.source : { kind: 'template', name: draft.title },
      model_status: 'off', ready: draft.ready, decisions: draft.decisions, missing: draft.missing } }) }
}

function contractOriginal(db, identity, ref) {
  const target = /^\/hr-archive\/api\/employees\/([\w-]{1,128})\/materials\/([\w-]{1,128})\/file(?:\?download=1)?$/.exec(ref ?? '')
  if (target) {
    const row = db.prepare('SELECT d.title,d.category,d.sensitive,d.revision,d.employee_id,hr_decrypt(d.contents) AS file,' +
      'e.revision AS employee_revision,e.profile,hr_decrypt(e.details) AS details FROM documents d JOIN employees e ON e.id=d.employee_id ' +
      "WHERE e.id=? AND d.id=? AND d.voided_at IS NULL AND e.voided_at IS NULL AND d.mime_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document'")
      .get(target[1], target[2])
    if (!row || !canReadDocument(identity, row.category, row.sensitive) || !/合同|协议/u.test(row.category)) return null
    const profile = JSON.parse(row.profile), details = JSON.parse(row.details)
    return { file: row.file, source: { kind: 'document', name: row.title, id: target[2] }, revision: row.revision, employeeRevision: row.employee_revision,
      privateValues: [profile.name, profile.number, profile.mobile, details.identity_number, details.mobile, details.home_address,
        details.bank_number, details.personal_email].filter(value => typeof value === 'string' && value.length >= 2) }
  }
  const template = /^\/hr-archive\/api\/workbench\/templates\/([\w-]{1,128})\/file(?:\?version=([1-9]\d{0,8}))?$/.exec(ref ?? '')
  if (!template) return null
  const row = readTemplate(db, template[1], template[2] ? Number(template[2]) : null, true)
  return row?.extension === 'docx' ? { file: row.file, revision: row.version, source: { kind: 'template', name: row.title, id: row.id }, privateValues: [] } : null
}

function prepareContractTemplate(db, identity, form) {
  if (!jsonObject(form) || typeof form.title !== 'string' || !form.title.trim() || form.title.length > 120 ||
      /[<>:"/\\|?*\u0000-\u001f]/u.test(form.title) || typeof form.usage !== 'string' || form.usage.length > 200 ||
      /[\u0000-\u001f]/u.test(form.usage) || Boolean(form.source_ref) === Boolean(form.file)) return fail(422, '请填写模板名称并选择一个 DOCX 来源')
  const ref = form.source_ref
  let original
  if (ref) original = contractOriginal(db, identity, ref)
  else if (typeof form.file?.data === 'string' && form.file.data.length <= Math.ceil(fileLimit / 3) * 4 &&
      typeof form.file.name === 'string' && /\.docx$/i.test(form.file.name) && /^[A-Za-z0-9+/]*={0,2}$/.test(form.file.data)) {
    const file = Buffer.from(form.file.data, 'base64')
    if (file.length <= fileLimit && file.toString('base64') === form.file.data && validFile(file, 'docx')) {
      original = { file, source: { kind: 'upload', name: '上传的 DOCX 合同' }, privateValues: [] }
    }
  }
  if (!original || original.file.length > fileLimit) return fail(422, '请选择有权读取且不超过 10 MB 的 Word 合同原件')
  const title = form.title.trim(), usage = form.usage.trim(), category = '合同协议'
  const target = db.prepare('SELECT t.id,t.usage,t.extension,MAX(v.version) AS version FROM templates t LEFT JOIN template_versions v ' +
    'ON v.template_id=t.id WHERE t.title=? COLLATE NOCASE AND t.category=? GROUP BY t.id ORDER BY t.id').all(title, category)
  if (target.length > 1 || target[0] && (target[0].usage !== usage || target[0].extension !== 'docx')) return fail(409, '模板同名或用途已变化，请核对名称')
  let bytes, info
  try {
    bytes = cleanContractSource(Buffer.from(original.file))
    info = inspectWord(bytes)
  } catch (error) {
    return fail(422, error.message)
  }
  if (info.paragraphs.some(row => /\/(?:footnotes|endnotes)\.xml$/u.test(row.part) &&
      (/\{\{/u.test(row.text) || redactHrText(row.text) !== row.text || original.privateValues.some(value => row.text.includes(value))))) {
    return fail(422, '脚注或尾注仍含个人信息或变量，请清理后重试')
  }
  for (const row of info.paragraphs) {
    if (/\/(?:footnotes|endnotes)\.xml$/u.test(row.part)) continue
    const match = /^\s*([^：:\r\n]{1,18})\s*[：:]\s*(\S.*?)\s*$/u.exec(row.text)
    const field = match && (aliases[match[1].trim()] ?? match[1].trim())
    if (!match || !contractFields.has(field) || /[{}：:]/u.test(match[2])) continue
    const start = row.text.indexOf(match[2], match[0].indexOf(match[1]) + match[1].length)
    if (info.candidates.length >= 100 || start < 0) return fail(422, '原合同可替换字段过多或格式不清')
    info.candidates.push({ id: info.candidates.length, paragraph: row.id, field, text: match[2], start,
      end: start + match[2].length, source: 'rule' })
  }
  return { conversation: true, id: target[0]?.id ?? randomUUID().replaceAll('-', ''), revision: target[0]?.version ?? 0, title, usage, category,
    source: original.source, sourceRef: ref ?? null, sourceRevision: original.revision, employeeRevision: original.employeeRevision,
    sourceDigest: digest(original.file), sourceBytes: bytes.toString('base64'), privateValues: original.privateValues, ...info, ready: false }
}

function approve(original, draft, choices) {
  const { choices: decisions, manual, approve_images } = choices
  if (!Array.isArray(decisions) || !Array.isArray(manual) || decisions.length !== draft.candidates.length ||
      manual.length > 80 || typeof approve_images !== 'boolean' || draft.image_count > 0 && !approve_images) {
    throw new Error('请逐项核对识别结果与固定图片')
  }
  if (decisions.some(item => !jsonObject(item) || !int(item.id, 0) || !['field', 'fixed', 'remove'].includes(item.mode))) {
    throw new Error('请核对字段决定')
  }
  const selected = new Map(decisions.map(item => [item.id, item]))
  const edits = new Map(), fields = new Map()
  function add(paragraph, start, end, value) {
    const existing = edits.get(paragraph) ?? []
    existing.push({ start, end, value })
    edits.set(paragraph, existing)
  }
  function marker(item) {
    const name = typeof item.field === 'string' ? item.field.trim() : ''
    if (!fieldName.test(name)) throw new Error('字段名称不能为空或包含标记字符')
    const defined = { key: name, label: name, required: item.required !== false,
      sensitive: item.sensitive === true || privateField.test(name),
      format: /(?:日期|生于|到期日)/u.test(name) ? 'date' : /(?:金额|工资|薪资)/u.test(name) ? 'amount' : 'text', source: 'manual' }
    const earlier = fields.get(name)
    if (earlier && JSON.stringify(earlier) !== JSON.stringify(defined)) throw new Error('同名字段必须使用相同权限及必填设置')
    fields.set(name, defined)
    return '{{' + name + '}}'
  }
  for (const row of draft.candidates) {
    const choice = selected.get(row.id)
    if (!choice) throw new Error('请逐项核对识别结果')
    add(row.paragraph, row.start, row.end, choice.mode === 'field' ? marker(choice) : choice.mode === 'fixed' ? row.field : '')
  }
  for (const item of manual) {
    if (!jsonObject(item) || !int(item.paragraph, 0) || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 120) {
      throw new Error('请核对手工标记的原文')
    }
    const text = draft.paragraphs[item.paragraph]?.text
    const from = text?.indexOf(item.text) ?? -1
    if (from < 0 || text.indexOf(item.text, from + 1) >= 0) throw new Error('手工标记须唯一匹配原段落')
    add(item.paragraph, from, from + item.text.length, marker(item))
  }
  if (!fields.size) throw new Error('至少保留一个经核对的填充字段')
  const bytes = rewriteWord(original, edits)
  if (bytes.length > fileLimit) throw new Error('模板预览超过 10 MB')
  if (draft.conversation && inspectWord(bytes).paragraphs.some(row => {
    const text = row.text.replace(/\{\{[^{}]+\}\}/gu, '')
    return redactHrText(text) !== text || draft.privateValues.some(value => text.includes(value))
  })) throw new Error('模板仍含原合同个人信息，请继续脱敏后预览')
  validateProofTemplate(draft.id, bytes)
  const missing = draft.conversation ? requiredContractFields.filter(key => !fields.has(key)) : undefined
  return { ...draft, ready: true, missing, decisions: choices, fields: [...fields.values()], word: bytes.toString('base64') }
}

export function createTemplateReview(db) {
  const route = (identity, method, suffix, form) => {
    if (method !== 'POST') return fail(404, '找不到此操作')
    if (!allowed(identity)) return fail(403, '仅有敏感资料权限的模板维护人可识别并发布')
    const opened = /^\/([\w-]{1,128})\/recognition$/.exec(suffix)
    if (opened) return transaction(db, () => {
      const row = readTemplate(db, opened[1], null, true)
      if (!row || row.extension !== 'docx') return fail(404, '请选择现有 DOCX 模板')
      let draft
      try { draft = makeDraft(row) } catch (error) { return fail(422, '无法识别当前 Word 模板') }
      const sessionId = 'session-' + randomUUID(), id = randomUUID().replaceAll('-', ''), expires_at = ticks() + 14_400
      db.prepare('INSERT INTO hr_ai_reviews(id,session_id,turn,actor_id,actor_name,login_hash,access_revision,version,status,expires_at,payload,kind) ' +
        "VALUES(?,?,1,?,?,?,?,1,'pending',?,hr_encrypt(?),'contract_template')")
        .run(id, sessionId, identity.actor.id, identity.actor.name, identity.loginHash, scope(identity), expires_at, JSON.stringify(draft))
      return ok({ session_id: sessionId, review: show({ id, version: 1, expires_at, actor_name: identity.actor.name, status: 'pending' }, draft) })
    }, true)
    if (suffix !== '/recognition/act' || !identifier(form.session_id) || !identifier(form.id) ||
        !['read', 'revise', 'confirm', 'word', 'cancel'].includes(form.verb)) return fail(422, '请核对模板审核操作')
    return transaction(db, () => {
      const load = () => db.prepare(select + " WHERE id=? AND session_id=? AND actor_id=? AND kind='contract_template'")
        .get(form.id, form.session_id, identity.actor.id)
      const row = load()
      if (!row || row.access_revision !== scope(identity) || row.login_hash !== identity.loginHash) return fail(404, '未找到当前模板审核单')
      const draft = JSON.parse(row.data)
      if (row.status !== 'pending') return ok(show(row, draft))
      if (row.expires_at <= ticks()) return form.verb === 'word' ? fail(409, '模板预览已过期') : ok(show(row, draft, 'expired'))
      if (form.verb !== 'read' && (!int(form.version, 1) || form.version !== row.version)) return fail(409, '审核版本已更新')
      if (draft.conversation && !draft.source) {
        if (form.verb === 'read') return ok(show(row, draft))
        if (form.verb === 'cancel') {
          db.prepare("UPDATE hr_ai_reviews SET status='cancelled',payload=hr_encrypt('{}') WHERE id=?").run(row.id)
          return ok(show(row, draft, 'cancelled'))
        }
        if (form.verb !== 'revise' || !form.template_form) return fail(422, '请先选择旧合同原件')
      }
      if (draft.conversation && form.verb === 'revise' && form.template_form) {
        const next = prepareContractTemplate(db, identity, form.template_form)
        if (next.status) return next
        db.prepare('UPDATE hr_ai_reviews SET version=version+1,payload=hr_encrypt(?) WHERE id=?').run(JSON.stringify(next), row.id)
        return ok(show(load(), next))
      }
      const current = readTemplate(db, draft.id, null, true)
      const origin = draft.sourceRef ? contractOriginal(db, identity, draft.sourceRef) : null
      if (draft.sourceRef && (!origin || origin.revision !== draft.sourceRevision || origin.employeeRevision !== draft.employeeRevision ||
          digest(origin.file) !== draft.sourceDigest)) return form.verb === 'word' ? fail(409, '原合同已变化') : ok(show(row, draft, 'stale', 'source'))
      if (draft.conversation ? (current?.version ?? 0) !== draft.revision : current?.version !== draft.revision || digest(current.file) !== draft.sourceDigest) {
        return form.verb === 'word' ? fail(409, '模板版本已更新') : ok(show(row, draft, 'stale', 'template'))
      }
      if (form.verb === 'word') return draft.ready ? fileResult(Buffer.from(draft.word, 'base64'), draft.title + '-预览.docx', mime('docx'))
        : fail(422, '请先生成模板预览')
      if (form.verb === 'read') return ok(show(row, draft))
      if (form.verb === 'cancel') {
        db.prepare("UPDATE hr_ai_reviews SET status='cancelled',payload=hr_encrypt('{}') WHERE id=?").run(row.id)
        return ok(show(row, draft, 'cancelled'))
      }
      if (form.verb === 'revise') {
        if (!jsonObject(form.template_decisions)) return fail(422, '请核对模板字段')
        let updated
        try { updated = approve(draft.conversation ? Buffer.from(draft.sourceBytes, 'base64') : Buffer.from(current.file), draft, form.template_decisions) }
        catch (error) { return fail(422, error instanceof Error ? error.message : '无法生成模板预览') }
        db.prepare('UPDATE hr_ai_reviews SET version=version+1,payload=hr_encrypt(?) WHERE id=?').run(JSON.stringify(updated), row.id)
        return ok(show(load(), updated))
      }
      if (form.acknowledged !== true || !draft.ready) return fail(422, '请预览 Word 并确认版式和字段后发布')
      if (draft.missing?.length) return fail(422, '请先标记合同必填字段：' + draft.missing.join('、'))
      const version = draft.revision + 1
      const stamp = new Date().toISOString()
      if (draft.conversation && !draft.revision) {
        if (db.prepare('SELECT 1 FROM templates WHERE title=? COLLATE NOCASE AND category=?').get(draft.title, draft.category)) {
          return fail(409, '同名模板已发布，请重新准备模板审核')
        }
        db.prepare("INSERT INTO templates(id,title,category,usage,extension) VALUES(?,?,?,?,'docx')").run(draft.id, draft.title, draft.category, draft.usage)
      }
      db.prepare('INSERT INTO template_versions VALUES(?,?,?,?,hr_encrypt(?))')
        .run(draft.id, version, identity.actor.name, stamp, Buffer.from(draft.word, 'base64'))
      db.prepare('INSERT INTO template_field_sets VALUES(?,?,?,?,?)')
        .run(draft.id, version, JSON.stringify(draft.fields), '{}', Number(Boolean(draft.image_count)))
      db.prepare('INSERT INTO hr_ai_template_publications(template_id,template_version,review_id,source_kind,source_id,source_revision,source_sha256,template_sha256) ' +
        'VALUES(?,?,?,?,?,?,?,?)').run(draft.id, version, row.id, draft.source?.kind ?? 'template',
        draft.conversation ? draft.source?.id ?? null : draft.id, draft.conversation ? draft.sourceRevision ?? null : draft.revision, draft.sourceDigest,
        digest(Buffer.from(draft.word, 'base64')))
      const result = { count: 1, executed_by: identity.actor.name, executed_at: stamp,
        documents: [{ name: draft.title + '.docx', href: '/hr-archive/api/workbench/templates/' + draft.id + '/file?version=' + version }],
        workbench_href: '/?panel=hr-workbench&templates=1', publication: { mode: 'recognition' } }
      audit(db, identity, 'hr.template.published', draft.id, '审核发布模板', { review_id: row.id, version, fields: draft.fields.length })
      db.prepare("UPDATE hr_ai_reviews SET status='applied',payload=hr_encrypt('{}'),receipt=hr_encrypt(?) WHERE id=?").run(JSON.stringify(result), row.id)
      return ok(show(load(), {}, 'applied'))
    }, !['read', 'word'].includes(form.verb))
  }
  route.startConversation = (identity, sessionId, turn) => {
    if (!allowed(identity) || !identity.active()) return fail(403, '仅有敏感资料权限的模板维护人可发布合同模板')
    return transaction(db, () => {
      const present = db.prepare('SELECT id,kind,actor_id,login_hash,access_revision FROM hr_ai_reviews WHERE session_id=? AND turn=?')
        .get(sessionId, turn)
      if (present) return present.kind === 'contract_template' && present.actor_id === identity.actor.id &&
        present.login_hash === identity.loginHash && present.access_revision === scope(identity) ?
        ok({ id: present.id, count: 1 }) : fail(409, '本轮已有其他人事审核')
      const id = randomUUID().replaceAll('-', '')
      db.prepare('INSERT INTO hr_ai_reviews(id,session_id,turn,actor_id,actor_name,login_hash,access_revision,version,status,expires_at,payload,kind,origin) ' +
        "VALUES(?,?,?,?,?,?,?,1,'pending',?,hr_encrypt(?),'contract_template',hr_encrypt(?))").run(id, sessionId, turn, identity.actor.id, identity.actor.name,
        identity.loginHash, scope(identity), ticks() + 14_400, JSON.stringify({ conversation: true, category: '合同协议', ready: false }),
        JSON.stringify({ conversation_template: true }))
      return ok({ id, count: 1 })
    }, true)
  }
  route.tick = async () => {
    db.prepare("UPDATE hr_ai_reviews SET status='expired',payload=hr_encrypt('{}') WHERE kind='contract_template' " +
      "AND status='pending' AND expires_at<=?").run(ticks())
  }
  return route
}
