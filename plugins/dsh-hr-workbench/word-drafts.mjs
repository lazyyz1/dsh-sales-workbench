/** Keep legacy Word drafts private through supplement, review and atomic archiving. */
import { randomUUID } from 'node:crypto'
import { archiveFile, canReadDocument } from './documents.mjs'
import { digest, fileLimit, fileResult, mime, uploadOf, validFile } from './files.mjs'
import { fail, identifier, int, jsonObject, ok, transaction, validDay } from './shared.mjs'
import { readTemplate } from './templates.mjs'
import { inspectWord, refillLegacyWord } from './word.mjs'

const now = () => Math.floor(Date.now() / 1000)
const prefix = '/hr-archive/api/workbench/word-drafts/'
const pii = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?<!\d)(?:1[3-9]\d{9}|\d{15,20}[Xx]?)(?!\d)/u
const categoryFor = row => /合同|协议/.test(row.title) ? '合同与协议' :
  ({ 入职: '入职材料', 离职: '离职交接', 日常证明: '在职材料' })[row.category] ?? '其他'
const nameFor = row => row.title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '-').slice(0, 125) +
  (row.item_index ? '-' + (row.item_index + 1) : '') + '.docx'
const hashIs = (bytes, sha) => bytes?.byteLength > 0 && digest(bytes) === sha
const previewPath = (draft, preview) => prefix + draft + '/archive/' + preview + '/preview'

function rowFor(db, identity, id, archive = false) {
  const row = db.prepare("SELECT g.*,t.title,t.category,e.voided_at,e.revision AS employee_revision,json_extract(e.profile,'$.name') AS employee " +
    'FROM hr_word_drafts g JOIN templates t ON t.id=g.template_id LEFT JOIN employees e ON e.id=g.employee_id WHERE g.id=? AND g.actor_id=? AND g.expires_at>?')
    .get(id, identity.actor.id, now())
  if (!row) return fail(404, 'Word 草稿不存在或已过期')
  if (row.sensitive && !identity.actor.view_sensitive) return fail(403, '当前账号无权下载此草稿')
  if (archive && (!row.employee_id || !row.employee || row.voided_at)) return fail(409, '草稿没有可归档的在册员工')
  if (archive && !canReadDocument(identity, categoryFor(row), row.sensitive)) return fail(403, '当前账号无权归档此类资料')
  return row
}

function loadEdit(db, id) {
  const row = db.prepare('SELECT hr_decrypt(edit_state) AS value FROM hr_word_drafts WHERE id=? AND edit_state IS NOT NULL').get(id)
  return row ? JSON.parse(row.value) : {}
}
function readDraft(db, row) {
  const data = db.prepare('SELECT hr_decrypt(contents) AS data FROM hr_word_drafts WHERE id=?').get(row.id).data
  if (!hashIs(data, row.sha256)) throw new Error('Word draft fingerprint mismatch')
  return Buffer.from(data)
}
function view(row, id) {
  return { id, draft_id: row.id, employee: row.employee, category: categoryFor(row), name: nameFor(row),
    preview_href: previewPath(row.id, id), expires_at: row.expires_at, employee_revision: row.employee_revision }
}
function previewRecord(db, identity, draft, id) {
  const row = db.prepare('SELECT *,hr_decrypt(contents) AS file,CASE WHEN receipt IS NOT NULL THEN hr_decrypt(receipt) END AS saved ' +
    'FROM hr_word_archive_previews WHERE id=? AND draft_id=? AND expires_at>?').get(id, draft.id, now())
  if (!row) return fail(404, '保存审核已过期或已更换')
  if (!canReadDocument(identity, categoryFor(draft), row.sensitive)) return fail(403, '当前账号无权查看待保存的文件')
  if (!hashIs(row.file, row.sha256)) throw new Error('Word preview fingerprint mismatch')
  return row
}

function previewHtml(file, name, startArchive) {
  const escaped = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  let paragraphs
  try { paragraphs = inspectWord(file).paragraphs } catch (error) { return fail(422, '无法读取此 Word 文档') }
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + escaped(name) + '</title>' +
    '<style>body{font:1rem/1.6 system-ui;margin:2rem auto;max-width:52rem;padding:0 1rem;overflow-wrap:anywhere}p{white-space:pre-wrap}</style>' +
    '<main><h1>' + escaped(name) + '</h1><a href="?download=1">下载 Word</a>' +
    (startArchive ? '<form method="post" action="' + escaped(startArchive) + '"><button>准备补录与归档</button></form>' : '') +
    paragraphs.filter(row => row.text.trim()).map(row => '<p>' + escaped(row.text) + '</p>').join('') + '</main></html>'
  return { status: 200, file: Buffer.from(html), headers: { 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'" } }
}

function checkInput(state, identity, edits) {
  if (!jsonObject(edits) || Object.keys(edits).length > 200) return null
  const allowed = new Map((state.fields ?? []).filter(field => !field.sensitive || identity.actor.view_sensitive).map(field => [field.key, field]))
  const values = { ...state.values }, required = new Set()
  let sensitive = false
  for (const [key, value] of Object.entries(edits)) {
    const item = allowed.get(key)
    if (!item || typeof value !== 'string' || value.length > 1000 || /[\u0000-\u001f]|\{\{|\}\}/.test(value)) return null
    let clean = value.trim()
    if (clean && item.format === 'date' && !validDay(clean)) return null
    if (clean && item.format === 'amount') {
      if (!/^(?:\d{1,10}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/.test(clean)) return null
      clean = clean.replaceAll(',', '')
    }
    values[key] = clean
    if (clean) required.add(key)
    sensitive ||= Boolean(clean && item.sensitive)
  }
  return { values, required, sensitive }
}

export function createWordDrafts(db) {
  function freeze(identity, row, edits, uploaded) {
    let file, mode = 'draft', sensitive = Boolean(row.sensitive)
    if (uploaded) {
      file = uploaded.file
      mode = 'uploaded'
    } else if (edits && Object.keys(edits).length) {
      const state = loadEdit(db, row.id), checked = checkInput(state, identity, edits)
      if (!checked) return fail(422, '只可填写草稿列出的空白字段')
      const template = readTemplate(db, row.template_id, row.template_version, true)
      if (!template || template.extension !== 'docx') return fail(409, '原模板版本不存在')
      try {
        const result = refillLegacyWord(Buffer.from(template.file), checked.values, state.include_images === true)
        if ([...checked.required].some(key => !result.used.has(key))) return fail(422, '部分旧字段无法定位，请上传补填好的 DOCX')
        file = result.file
      } catch (error) { return fail(422, '旧模板无法按网页字段补录，请上传补填好的 DOCX') }
      mode = 'entered'
      sensitive ||= checked.sensitive
    } else file = readDraft(db, row)
    if (file.length > fileLimit || !validFile(file, 'docx')) return fail(422, 'Word 文件超过 10 MB 或格式无效')
    try {
      if (uploaded) sensitive ||= inspectWord(file).paragraphs.some(p => pii.test(p.text))
      else inspectWord(file)
    } catch (error) { return fail(422, '无法读取 Word 内容') }
    if (!canReadDocument(identity, categoryFor(row), sensitive)) return fail(403, '当前账号无权归档此补录文件')
    const id = randomUUID().replaceAll('-', '')
    db.prepare('INSERT INTO hr_word_archive_previews(id,draft_id,contents,sha256,sensitive,mode,expires_at) VALUES(?,?,hr_encrypt(?),?,?,?,?)')
      .run(id, row.id, file, digest(file), Number(sensitive), mode, row.expires_at)
    return view(row, id)
  }
  return {
    prepare(identity, body, sessionId) {
      let id = body.draft_id
      if (id !== undefined && !identifier(id)) return fail(422, '请选择一份 Word 草稿')
      if (!id && sessionId) {
        const rows = db.prepare('SELECT id FROM hr_word_drafts WHERE session_id=? AND actor_id=? AND expires_at>? AND turn=(' +
          'SELECT max(turn) FROM hr_word_drafts WHERE session_id=? AND actor_id=? AND expires_at>?) LIMIT 2')
          .all(sessionId, identity.actor.id, now(), sessionId, identity.actor.id, now())
        if (rows.length !== 1) return fail(rows.length ? 409 : 404, '请指定当前会话的一份 Word 草稿')
        id = rows[0].id
      }
      if (!identifier(id)) return fail(422, '请选择一份 Word 草稿')
      const row = rowFor(db, identity, id, true)
      if (row.status) return row
      if (sessionId && row.session_id !== sessionId) return fail(403, '请在原会话内保存 Word 草稿')
      const proof = freeze(identity, row)
      return proof.status ? proof : { draft: { ...proof, native: true }, origin: { draft_id: id, turn: row.turn }, sessionId: row.session_id }
    },
    accept(identity, draft, action) {
      const row = rowFor(db, identity, draft.draft_id, true)
      if (row.status) return row
      if (row.employee_revision !== draft.employee_revision) return fail(409, '员工档案已更新，请重新核对目标')
      const preview = previewRecord(db, identity, row, draft.id)
      if (preview.status) return preview
      if (action === 'cancel') {
        if (!preview.saved) db.prepare('DELETE FROM hr_word_archive_previews WHERE id=?').run(preview.id)
        return {}
      }
      if (preview.saved) return { completed: { count: 1, word_archive_receipt: JSON.parse(preview.saved) } }
      const result = archiveFile(db, identity, { title: nameFor(row), category: categoryFor(row), file: Buffer.from(preview.file),
        mimeType: mime('docx'), employeeId: row.employee_id, source: 'AI 模板生成', sensitive: Boolean(preview.sensitive) },
      'hr.document.draft.archive', { draft_id: row.id, mode: preview.mode, template_id: row.template_id, template_version: row.template_version })
      if (result.status) return result
      const doc = result.document
      const receipt = { name: doc.title, category: doc.category, duplicate: result.duplicate, href: '/hr-archive' + doc.file_url + '?download=1',
        preview_href: '/hr-archive' + doc.file_url, employee_href: '/?panel=hr-workbench&library=active&employee=' + row.employee_id }
      db.prepare('UPDATE hr_word_archive_previews SET receipt=hr_encrypt(?) WHERE id=?').run(JSON.stringify(receipt), preview.id)
      return { completed: { count: 1, word_archive_receipt: receipt, documents: [{ name: doc.title, href: receipt.href }] } }
    },
    async route(identity, method, path, params, form, start) {
      const match = /^\/([\w-]{1,128})(?:\/(preview|archive|archive\/start|archive\/([\w-]{1,128})\/preview))?$/.exec(path)
      if (!match) return fail(404, '找不到 Word 草稿操作')
      const [, id, action, previewId] = match
      if (method === 'GET') return transaction(db, () => {
        const row = rowFor(db, identity, id, action?.startsWith('archive'))
        if (row.status) return row
        if (action === 'archive') {
          return ok({ name: nameFor(row), employee: row.employee, category: categoryFor(row), download_href: prefix + id,
            fields: (loadEdit(db, id).fields ?? []).filter(field => !field.sensitive || identity.actor.view_sensitive)
              .map(({ key, label, format, sensitive }) => ({ key, label, format, sensitive })) })
        }
        if (action === 'archive/start') return fail(404, '找不到此操作')
        const preview = previewId ? previewRecord(db, identity, row, previewId) : null
        if (preview?.status) return preview
        const file = preview ? Buffer.from(preview.file) : readDraft(db, row)
        return !action || ['1', 'true'].includes(params.get('download')) ? fileResult(file, nameFor(row), mime('docx'))
          : previewHtml(file, nameFor(row), !preview && row.employee_id && !row.voided_at &&
            canReadDocument(identity, categoryFor(row), row.sensitive) ? prefix + row.id + '/archive/start' : null)
      })
      if (method !== 'POST') return fail(404, '找不到此操作')
      if (action === 'archive/start') return start(identity, id)
      if (action !== 'archive') return fail(404, '找不到此操作')
      const preview = form?.get('preview_id'), version = Number(form?.get('version'))
      if (!identifier(preview) || !int(version, 1)) return fail(422, '请核对归档审核版本')
      let edits, uploaded
      try { edits = JSON.parse(form.get('values') ?? '{}') } catch (error) { return fail(422, '请核对补录字段') }
      if (!jsonObject(edits)) return fail(422, '请核对补录字段')
      if (form.get('file') instanceof File) {
        if (Object.keys(edits).length) return fail(422, '请选择网页补填或上传补填后的 Word')
        uploaded = await uploadOf(form, 'file', ['docx'])
        if (uploaded.status) return uploaded
      }
      if (!identity.active()) return fail(401, '请重新登录')
      return transaction(db, () => {
        const row = rowFor(db, identity, id, true)
        if (row.status) return row
        const earlier = previewRecord(db, identity, row, preview)
        if (earlier.status) return earlier
        const review = db.prepare("SELECT id,version,login_hash,access_revision,hr_decrypt(payload) AS decoded FROM hr_ai_reviews WHERE actor_id=? " +
          "AND kind='word_archive' AND status='pending' AND expires_at>? AND json_extract(hr_decrypt(payload),'$.id')=?").get(identity.actor.id, now(), preview)
        if (!review || review.version !== version || review.login_hash !== identity.loginHash) return fail(409, '审核卡已更新，请重新打开')
        const previous = JSON.parse(review.decoded)
        if (!previous.native || previous.employee_revision !== row.employee_revision) return fail(409, '档案已变化，请重新核对')
        const combined = uploaded ? {} : { ...previous.entered_fields, ...edits }
        const saved = freeze(identity, row, combined, uploaded)
        if (saved.status) return saved
        db.prepare('UPDATE hr_ai_reviews SET version=version+1,payload=hr_encrypt(?) WHERE id=?')
          .run(JSON.stringify({ ...saved, native: true, entered_fields: combined }), review.id)
        db.prepare('DELETE FROM hr_word_archive_previews WHERE id=?').run(preview)
        return ok(saved)
      }, true)
    },
  }
}
