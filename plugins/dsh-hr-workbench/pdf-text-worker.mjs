/** Extract only PDF text and its line boundaries in a bounded worker. */
import { parentPort, workerData } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { getDocument } from './vendor/pdfjs/pdf.mjs'

const asset = folder => fileURLToPath(new URL('./vendor/pdfjs/' + folder + '/', import.meta.url)).replaceAll('\\', '/')
const task = getDocument({ data: workerData, useWasm: false, disableFontFace: true, useSystemFonts: false,
  isEvalSupported: false, enableXfa: false, useWorkerFetch: false, cMapUrl: asset('cmaps'), cMapPacked: true,
  standardFontDataUrl: asset('standard_fonts'), stopAtErrors: true, verbosity: 0 })
try {
  const doc = await task.promise
  if (doc.numPages < 1 || doc.numPages > 5) throw new Error('Invalid PDF page count')
  const pages = []
  let size = 0
  for (let index = 1; index <= doc.numPages; index++) {
    const page = await doc.getPage(index), content = await page.getTextContent()
    const lines = []
    let line = '', previous = null
    for (const item of content.items) {
      if (typeof item.str !== 'string') continue
      const y = item.transform?.[5]
      if (previous !== null && Number.isFinite(y) && Math.abs(y - previous) > 2 && line) {
        lines.push(line)
        line = ''
      }
      line += item.str
      previous = Number.isFinite(y) ? y : null
      if (item.hasEOL && line) { lines.push(line); line = ''; previous = null }
      size += item.str.length
      if (size > 128 * 1024 || lines.length > 1000) throw new Error('PDF text exceeds limits')
    }
    if (line) lines.push(line)
    pages.push(lines)
  }
  parentPort.postMessage(pages)
} finally {
  await task.destroy()
}
