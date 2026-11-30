/** Bounded file uploads and safe downloads for the native document routes. */
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { unzipSync, zipSync } from './vendor/fflate/esm/index.mjs'
import { fail } from './shared.mjs'

export const fileLimit = 10 * 1024 * 1024
export const fileTypes = {
  docx: ['Word', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word/document.xml'],
  xlsx: ['Excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xl/workbook.xml'],
  pdf: ['PDF', 'application/pdf', Buffer.from('%PDF-')],
  png: ['PNG', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
  jpg: ['JPG', 'image/jpeg', Buffer.from([255, 216, 255])],
  jpeg: ['JPEG', 'image/jpeg', Buffer.from([255, 216, 255])],
}
export const mime = extension => fileTypes[extension][1]
export const fileKind = type => Object.values(fileTypes).find(([, value]) => value === type)?.[0] ?? '附件'
export const safeInline = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const downloadName = value => encodeURIComponent(value).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())

export function archives(bytes, limit, selected = null) {
  let total = 0
  const names = new Set()
  return unzipSync(bytes, { filter(entry) {
    const name = entry.name
    if (!name || name.length > 4096 || /[\\:\u0000-\u001f]/.test(name) || name.startsWith('/') ||
        name.split('/').some(part => ['..', '.', '__proto__'].includes(part)) || names.has(name) || names.size >= 4096 ||
        (total += entry.originalSize) > limit) throw new Error('压缩包文件名或解压尺寸无效')
    names.add(name)
    return !selected || selected.has(name)
  } })
}

export function pack(entries) {
  return Buffer.from(zipSync(Object.assign(Object.create(null), entries), { level: 3, mtime: new Date('2000-01-01T12:00:00Z') }))
}

export function validFile(bytes, extension) {
  if (!Object.hasOwn(fileTypes, extension)) return false
  const marker = fileTypes[extension][2]
  if (typeof marker !== 'string') return bytes.subarray(0, marker.length).equals(marker)
  try {
    const members = archives(bytes, 64 * 1024 * 1024, new Set(['[Content_Types].xml', marker]))
    return Boolean(members['[Content_Types].xml']?.length && members[marker]?.length)
  } catch (error) {
    if (error instanceof Error) return false
    throw error
  }
}

export function metadata(file) {
  const title = file.name.replaceAll('\\', '/').split('/').at(-1).trim()
  if (!title || title.length > 150 || /[\u0000-\u001f\u007f]/.test(title)) return fail(422, '请缩短文件名或移除控制字符')
  const extension = /\.([A-Za-z0-9]+)$/.exec(title)?.[1]?.toLowerCase()
  if (!file.size) return fail(422, '文件为空，请选择包含内容的文件')
  if (!Object.hasOwn(fileTypes, extension)) return fail(415, '请选择 PDF、DOCX、XLSX、PNG 或 JPEG 文件')
  return { title, extension }
}

export async function uploadOf(form, key, allowed, maximum = fileLimit) {
  const part = form?.get(key)
  if (!(part instanceof File)) return fail(422, '请选择要上传的文件')
  if (part.size > maximum) return fail(413, '文件超出允许大小')
  const data = metadata(part)
  if (data.status) return data
  if (allowed && !allowed.includes(data.extension)) return fail(415, '文件类型与本次操作不符')
  const file = Buffer.from(await part.arrayBuffer())
  if (!validFile(file, data.extension)) return fail(415, '文件内容与扩展名不符或文件已损坏')
  return { ...data, file, mimeType: mime(data.extension) }
}

export async function readMultipart(request, overhead = 128 * 1024) {
  const type = request.headers['content-type']
  if (typeof type !== 'string' || !type.toLowerCase().startsWith('multipart/form-data;')) return null
  const limit = fileLimit + overhead
  if (Number(request.headers['content-length']) > limit) { request.resume(); return null }
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) { request.resume(); return null }
    chunks.push(chunk)
  }
  try {
    return await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': type } }).formData()
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
}

export function fileResult(file, filename, contentType, inline = false) {
  return { status: 200, file, headers: { 'Content-Type': contentType, 'Content-Length': file.byteLength,
    'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + downloadName(filename) } }
}

export const digest = file => createHash('sha256').update(file).digest('hex')

export async function printable(file, extension, name, officeKit, signal) {
  if (extension === 'pdf') return fileResult(file, name + '.pdf', mime('pdf'), true)
  if (!officeKit) return fail(503, 'Office 转 PDF 组件尚未就绪')
  try {
    const version = digest(file)
    const { pdf } = await officeKit.convert({ extension, priority: 'foreground', source: {
      key: 'hr-document:' + version, version, bytes: file.byteLength,
      async read(readSignal, maxBytes) {
        readSignal.throwIfAborted()
        if (file.byteLength > maxBytes) throw new Error('Office source too large')
        return { bytes: file, version }
      },
    } }, signal)
    return fileResult(pdf, name + '.pdf', mime('pdf'), true)
  } catch (error) {
    if (!signal?.aborted) console.error('[hr-office-preview]', error.code ?? error.name)
    return fail(422, '文件转为 PDF 失败，请下载原件查看')
  }
}
