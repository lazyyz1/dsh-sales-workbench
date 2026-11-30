/** Human review and versioned publication of explicit fields in DOCX templates. */
import { randomUUID } from 'node:crypto'
import { digest, fileLimit, fileResult, mime } from './files.mjs'
import { audit, fail, identifier, int, jsonObject, ok, transaction } from './shared.mjs'
import { readTemplate } from './templates.mjs'
import { inspectWord, rewriteWord, validateProofTemplate } from './word.mjs'

const ticks = () => Math.floor(Date.now() / 1000)
const allowed = identity => identity.actor.maintain_templates && identity.actor.view_sensitive
const scope = identity => 'template-native:' + identity.actor.revision
const select = 'SELECT *,hr_decrypt(payload) AS data,CASE WHEN receipt IS NOT NULL THEN hr_decrypt(receipt) END AS result FROM hr_ai_reviews'
const fieldName = /^[^{}<>\u0000-\u001f]{1,80}$/u
const privateField = /(?:证件|身份证|家庭住址|住址|银行|银行卡|银行账号|私人电话|手机号码|紧急联系人|出生|个人邮箱|工资|金额|salary|phone|passport)/iu

function makeDraft(row) {
  const info = inspectWord(Buffer.from(row.file))
  return { id: row.id, revision: row.version, sourceDigest: digest(row.file), title: row.title, usage: row.usage,
    category: row.category, ...info, ready: false }
}
function show(row, draft, status = row.status, reason = null) {
  return { id: row.id, status, version: row.version, expires_at: row.expires_at, actor_name: row.actor_name, kind: 'contract_template',
    reason, items: [], receipt: row.result ? JSON.parse(row.result) : null,
    ...(status === 'pending' && { template_draft: { title: draft.title, usage: draft.usage, category: draft.category,
      publish_version: draft.revision + 1, paragraphs: draft.paragraphs,
      candidates: draft.candidates.map(({ start, end, ...item }) => item), image_count: draft.image_count,
      source: { kind: 'template', name: draft.title }, model_status: 'off', ready: draft.ready, decisions: draft.decisions } }) }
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
  validateProofTemplate(draft.id, bytes)
  return { ...draft, ready: true, decisions: choices, fields: [...fields.values()], word: bytes.toString('base64') }
}

export function createTemplateReview(db) {
  return (identity, method, suffix, form) => {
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
      const current = readTemplate(db, draft.id, null, true)
      if (current?.version !== draft.revision || digest(current.file) !== draft.sourceDigest) {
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
        try { updated = approve(Buffer.from(current.file), draft, form.template_decisions) }
        catch (error) { return fail(422, error instanceof Error ? error.message : '无法生成模板预览') }
        db.prepare('UPDATE hr_ai_reviews SET version=version+1,payload=hr_encrypt(?) WHERE id=?').run(JSON.stringify(updated), row.id)
        return ok(show(load(), updated))
      }
      if (form.acknowledged !== true || !draft.ready) return fail(422, '请预览 Word 并确认版式和字段后发布')
      const version = draft.revision + 1
      const stamp = new Date().toISOString()
      db.prepare('INSERT INTO template_versions VALUES(?,?,?,?,hr_encrypt(?))')
        .run(draft.id, version, identity.actor.name, stamp, Buffer.from(draft.word, 'base64'))
      db.prepare('INSERT INTO template_field_sets VALUES(?,?,?,?,?)')
        .run(draft.id, version, JSON.stringify(draft.fields), '{}', Number(Boolean(draft.image_count)))
      db.prepare('INSERT INTO hr_ai_template_publications(template_id,template_version,review_id,source_kind,source_id,source_revision,source_sha256,template_sha256) ' +
        'VALUES(?,?,?,?,?,?,?,?)').run(draft.id, version, row.id, 'template', draft.id, draft.revision, draft.sourceDigest,
        digest(Buffer.from(draft.word, 'base64')))
      const result = { count: 1, executed_by: identity.actor.name, executed_at: stamp,
        documents: [{ name: draft.title + '.docx', href: '/hr-archive/api/workbench/templates/' + draft.id + '/file?version=' + version }],
        workbench_href: '/?panel=hr-workbench&templates=1', publication: { mode: 'recognition' } }
      audit(db, identity, 'hr.template.published', draft.id, '审核发布模板', { review_id: row.id, version, fields: draft.fields.length })
      db.prepare("UPDATE hr_ai_reviews SET status='applied',payload=hr_encrypt('{}'),receipt=hr_encrypt(?) WHERE id=?").run(JSON.stringify(result), row.id)
      return ok(show(load(), {}, 'applied'))
    }, !['read', 'word'].includes(form.verb))
  }
}
