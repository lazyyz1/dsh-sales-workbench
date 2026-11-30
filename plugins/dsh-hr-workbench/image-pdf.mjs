/** Printable A4 previews for PNG and JPEG originals. */
import pdf from './vendor/pdf-lib/index.cjs'
import { fileResult } from './files.mjs'
import { fail } from './shared.mjs'

export const loadPdf = (file) => pdf.PDFDocument.load(file, { updateMetadata: false, throwOnInvalidObject: true })

export function imageSize(data, extension) {
  const file = Buffer.from(data)
  if (extension === 'png') {
    if (file.length < 24 || file.toString('ascii', 12, 16) !== 'IHDR') return null
    return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) }
  }
  for (let i = 2; i + 4 <= file.length;) {
    if (file[i] !== 255) return null
    const marker = file[i + 1], length = file.readUInt16BE(i + 2)
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 7 && i + 9 <= file.length) {
      return { width: file.readUInt16BE(i + 7), height: file.readUInt16BE(i + 5) }
    }
    if (length < 2 || marker === 218) return null
    i += length + 2
  }
  return null
}

export async function imagePdf(file, type, title) {
  const extension = type === 'image/png' ? 'png' : 'jpg'
  const size = imageSize(file, extension)
  if (!size?.width || !size.height || size.width * size.height > 25_000_000) return fail(422, '图片尺寸过大或格式无效')
  try {
    const document = await pdf.PDFDocument.create()
    const image = await (extension === 'png' ? document.embedPng(file) : document.embedJpg(file))
    const page = document.addPage(size.width > size.height ? [841.89, 595.28] : [595.28, 841.89])
    const { width, height } = page.getSize()
    const scale = Math.min((width - 60) / image.width, (height - 60) / image.height, 1)
    page.drawImage(image, { width: image.width * scale, height: image.height * scale,
      x: (width - image.width * scale) / 2, y: (height - image.height * scale) / 2 })
    return fileResult(Buffer.from(await document.save()), title.replace(/\.[^.]+$/, '') + '.pdf', 'application/pdf', true)
  } catch (error) {
    return fail(422, '图片无法预览，请检查或下载原件')
  }
}
