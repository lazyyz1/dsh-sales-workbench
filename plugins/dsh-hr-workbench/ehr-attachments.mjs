/** List and retrieve original Feishu attachments for a linked, visible HR employee. */
import { fileResult, mime, validFile } from './files.mjs'
import { openId } from './feishu-directory.mjs'
import { fail, ok } from './shared.mjs'

const forbiddenFile = () => fail(404, '当前档案没有可读取的飞书附件')
const fileTypes = new Set(['pdf', 'png', 'jpg', 'jpeg', 'docx', 'xlsx'])
const extension = title => /\.([a-z0-9]+)$/i.exec(title)?.[1].toLowerCase()

/** Enforce the employee linkage, EHR scope and sensitive-data role on every read. */
export function createEhrAttachments(db, directory, enabled, shutdown) {
  const lookup = db.prepare('SELECT e.number,e.revision,l.source_key,l.source_user_id FROM employees e ' +
    'LEFT JOIN roster_links l ON l.employee_id=e.id WHERE e.id=? AND e.voided_at IS NULL')
  const setting = db.prepare('SELECT scope,pilot,revision FROM roster_settings WHERE id=1')
  return async function attachments(identity, employee, file, query) {
    const record = lookup.get(employee)
    if (!record) return fail(404, '未找到对应员工档案')
    const cfg = setting.get()
    if (!enabled || !directory.configured || !identity.actor.view_sensitive || record.source_key !== directory.sourceKey ||
        !openId(record.source_user_id) || !cfg || cfg.scope === 'pilot' &&
        JSON.parse(cfg.pilot ?? '{}')[record.source_user_id] !== record.number) return file ? forbiddenFile() : ok({ items: [], incomplete: false })

    const current = () => {
      const next = lookup.get(employee)
      return identity.active() && next?.source_key === record.source_key && next?.source_user_id === record.source_user_id &&
        next?.revision === record.revision && setting.get()?.revision === cfg.revision
    }
    try {
      const snapshot = await directory.read({ scope: 'pilot', pilot_employees: { [record.source_user_id]: record.number } },
        shutdown, { withAttachments: true })
      const info = snapshot.entries.find(row => row.id === record.source_user_id)?.originals
      if (!current()) return fail(409, '档案、权限或飞书范围已变化')
      if (!info) return file ? forbiddenFile() : ok({ items: [], incomplete: true })
      if (!file) return ok({ incomplete: info.incomplete, items: info.items.map(({ id, title, category, size }) => ({
        id, title, category, size, source: '飞书人事原件', file_url: '/api/employees/' + employee + '/ehr-attachments/' + id + '/file',
        previewable: ['pdf', 'png', 'jpg', 'jpeg'].includes(extension(title)),
      })) })
      const item = info.items.find(item => item.id === file)
      if (!item) return forbiddenFile()
      const bytes = await directory.downloadAttachment(item.token, shutdown)
      if (!current()) return fail(409, '档案、权限或飞书范围已变化')
      const ext = extension(item.title)
      if (fileTypes.has(ext) && !validFile(bytes, ext)) return fail(502, '飞书附件内容与文件类型不符')
      const inline = ['pdf', 'png', 'jpg', 'jpeg'].includes(ext) && query.get('download') !== 'true'
      return fileResult(bytes, item.title.toWellFormed(), fileTypes.has(ext) ? mime(ext) : 'application/octet-stream', inline)
    } catch (error) {
      return file ? fail(502, '暂时无法读取飞书人事附件') : ok({ items: [], incomplete: true })
    }
  }
}
