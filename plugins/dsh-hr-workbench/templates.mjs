/** Template catalog, immutable version content, bulk download and authenticated previews. */
import { randomUUID } from 'node:crypto'
import { fileKind, fileResult, mime, pack, printable, uploadOf } from './files.mjs'
import { audit, fail, identifier, int, ok, transaction } from './shared.mjs'
import { validateProofTemplate } from './word.mjs'

export const templateCategories = ['录用', '入职', '转正', '调岗', '离职', '日常证明', '其他']
const supported = ['docx', 'xlsx', 'pdf']
const columns = 't.id,t.title,t.category,t.usage,t.extension,v.version,v.updated_at,v.updated_by'
const join = ' FROM templates t JOIN template_versions v ON v.template_id=t.id'
const latest = 'v.version=(SELECT max(version) FROM template_versions WHERE template_id=t.id)'
const invalidName = /[<>:"/\\|?*\u0000-\u001f\u007f]/u

function output(item, history = false) {
  return { ...item, kind: fileKind(mime(item.extension)), file_url: '/api/workbench/templates/' + item.id + '/file' +
    (history ? '?version=' + item.version : '') }
}

export function readTemplate(db, id, version, withFile = false) {
  const sql = 'SELECT ' + columns + (withFile ? ',hr_decrypt(v.contents) AS file' : '') + join +
    ' WHERE t.id=? AND ' + (version === null ? latest : 'v.version=?')
  return db.prepare(sql).get(...(version === null ? [id] : [id, version]))
}

function zipName(item, used) {
  let title = item.title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, '-').replace(/^[ .]+|[ .]+$/g, '') || '模板'
  title = [...title].slice(0, 64).join('')
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(title)) title = '_' + title
  let name = title + '.' + item.extension
  for (let i = 2; used.has(name.toLowerCase()); i++) name = title + ' (' + i + ').' + item.extension
  used.add(name.toLowerCase())
  return name
}

function batch(db, form) {
  if (!Array.isArray(form.template_ids) || !form.template_ids.length || form.template_ids.length > 100 ||
      !form.template_ids.every(identifier)) return fail(422, '请选择最多 100 份模板')
  const used = new Set(), entries = Object.create(null)
  let total = 0
  for (const id of new Set(form.template_ids)) {
    const row = readTemplate(db, id, null, true)
    if (!row) return fail(404, '选中的模板不存在')
    if ((total += row.file.byteLength) > 100 * 1024 * 1024) return fail(413, '所选模板总大小超过 100 MB，请分批下载')
    entries[zipName(row, used)] = row.file
  }
  return fileResult(pack(entries), '空白模板.zip', 'application/zip')
}

function proofCheck(kind, data) {
  try { validateProofTemplate(kind, data) } catch (error) {
    return fail(422, error instanceof Error ? error.message : '无法读取证明模板')
  }
  return null
}

export async function templatesRoute(db, identity, method, path, params, form, officeKit, signal) {
  if (method === 'GET' && path === '') return ok({ items: db.prepare('SELECT ' + columns + join + ' WHERE ' + latest +
    ' ORDER BY t.category,t.title,t.id').all().map(row => output(row)), categories: templateCategories })
  if (method === 'POST' && path === '/batch-download') return transaction(db, () => batch(db, form))
  const match = /^\/([\w-]{1,128})\/(versions|file|print|print\.pdf|replace)$/.exec(path)
  if (method === 'GET' && match) {
    const [, id, verb] = match
    if (verb === 'versions') return transaction(db, () => {
      const rows = db.prepare('SELECT ' + columns + join + ' WHERE t.id=? ORDER BY v.version DESC').all(id)
      if (!rows.length) return fail(404, '模板不存在')
      const published = identity.actor.maintain_templates ? new Map(db.prepare('SELECT template_version,review_id,source_kind ' +
        'FROM hr_ai_template_publications WHERE template_id=?').all(id).map(row => [row.template_version, row])) : new Map()
      return ok({ items: rows.map(row => {
        const publication = published.get(row.version)
        return { ...output(row, true), ...(publication && { publication: { source_kind: publication.source_kind,
          audit_url: '/hr-archive/api/workbench/audit?q=' + encodeURIComponent(publication.review_id) } }) }
      }) })
    })
    const version = params.has('version') ? Number(params.get('version')) : null
    if (version !== null && !int(version, 1)) return fail(422, '模板版本无效')
    if (!['file', 'print', 'print.pdf'].includes(verb)) return fail(404, '找不到此操作')
    const row = readTemplate(db, id, version, true)
    if (!row) return fail(404, '模板或指定版本不存在')
    const title = row.title + (version === null ? '' : '（第 ' + row.version + ' 版）')
    if (verb === 'file') return fileResult(row.file, title + '.' + row.extension, mime(row.extension))
    return printable(Buffer.from(row.file), row.extension, title, officeKit, signal)
  }
  if (method !== 'POST' || path !== '' && match?.[2] !== 'replace') return fail(404, '找不到此操作')
  if (!identity.actor.maintain_templates) return fail(403, '仅资料维护人可以维护模板')
  const file = await uploadOf(form, 'file', supported)
  if (file.status) return file
  if (!identity.active()) return fail(401, '请重新登录')
  return transaction(db, () => {
    const timestamp = new Date().toISOString()
    if (match) {
      const id = match[1], version = Number(form.get('version')), row = readTemplate(db, id, null, false)
      if (!row) return fail(404, '模板不存在')
      if (!int(version, 1) || row.version !== version) return fail(409, '模板已更新，请重新选择版本')
      if (row.extension !== file.extension) return fail(415, '新文件类型必须与原模板相同')
      const invalid = proofCheck(id, file.file)
      if (invalid) return invalid
      db.prepare('INSERT INTO template_versions VALUES (?,?,?,?,hr_encrypt(?))').run(id, version + 1, identity.actor.name, timestamp, file.file)
      audit(db, identity, 'template.replace', id, row.title, { version: version + 1 })
      return ok(output(readTemplate(db, id, null, false)))
    }
    const title = typeof form.get('title') === 'string' ? form.get('title').trim() : ''
    const category = form.get('category'), usage = form.get('usage') ?? '', proof = form.get('proof_kind') ?? ''
    if (!title || title.length > 120 || invalidName.test(title) || !templateCategories.includes(category) ||
        typeof usage !== 'string' || usage.length > 200 || !['', 'employment', 'departure'].includes(proof)) return fail(422, '请核对模板名称、分类及用途')
    if (proof && (category !== '日常证明' || file.extension !== 'docx')) return fail(422, '自动填充证明须使用日常证明分类下的 DOCX')
    if (db.prepare('SELECT 1 FROM templates WHERE id=? OR (category=? AND title=? COLLATE NOCASE)').get(proof, category, title)) return fail(409, '已存在同名模板或同类证明')
    const invalid = proofCheck(proof, file.file)
    if (invalid) return invalid
    const id = proof || randomUUID().replaceAll('-', '')
    db.prepare('INSERT INTO templates VALUES (?,?,?,?,?)').run(id, title, category, usage.trim(), file.extension)
    db.prepare('INSERT INTO template_versions VALUES (?,?,?,?,hr_encrypt(?))').run(id, 1, identity.actor.name, timestamp, file.file)
    audit(db, identity, 'template.add', id, title, { version: 1, category })
    return ok(output(readTemplate(db, id, null, false)), 201)
  }, true)
}
