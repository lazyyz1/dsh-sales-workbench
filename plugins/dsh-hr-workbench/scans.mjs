/** Local PDF text and OCR for invoice and employee form suggestions. */
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { imageSize, loadPdf } from './image-pdf.mjs'
import { uploadOf } from './files.mjs'
import { readPdfText } from './pdf-text.mjs'
import { fail, ok, validDay } from './shared.mjs'

const invoice = { 发票号码: 'invoice', 发票号: 'invoice', 金额: 'amount', 价税合计: 'amount', 开票日期: 'occurred_on',
  日期: 'occurred_on', 销售方: 'seller', 开票方: 'seller', invoicenumber: 'invoice', total: 'amount' }
const employee = { 姓名: 'name', 中文姓名: 'name', 工号: 'number', 员工编号: 'number', 部门: 'department',
  所在部门: 'department', 部门全路径: 'department', 岗位: 'job', 职位: 'job', 入职岗位: 'job', 职务: 'job', 入职日期: 'hire_date' }

function run(command, args, input, signal, maxBytes, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) })
    const parts = []
    let size = 0, overflow = false
    child.stdout.on('data', part => {
      size += part.length
      if (size > maxBytes) { overflow = true; child.kill(); return }
      parts.push(part)
    })
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.on('error', reject)
    child.on('close', code => {
      if (overflow || code !== 0) reject(new Error('Document extraction failed'))
      else resolve(Buffer.concat(parts, size))
    })
    child.stdin.end(input)
  })
}

function textFields(lines, vocabulary) {
  const fields = Object.create(null), uncertain = new Set()
  for (const [index, line] of lines.entries()) {
    const normalized = line.normalize('NFKC').trim()
    const match = /^([^:]{1,20}):(.*)$/.exec(normalized)
    if (!match) continue
    const key = match[1].replace(/\s/g, '').toLowerCase()
    if (!Object.hasOwn(vocabulary, key)) continue
    const field = vocabulary[key]
    const following = lines[index + 1]?.normalize('NFKC').trim()
    let value = match[2].trim() || (following && !following.includes(':') ? following : '')
    if (!value || value.length > 120) continue
    if (field === 'amount') {
      const money = /^[¥￥]?\s*([0-9,]{1,13}(?:\.\d{1,2})?)\s*(?:元)?$/.exec(value)
      if (!money) continue
      value = money[1].replaceAll(',', '')
    }
    if (field === 'occurred_on' || field === 'hire_date') {
      const date = /^(\d{4})[-/.年]\s*(\d{1,2})[-/.月]\s*(\d{1,2})日?$/.exec(value)
      if (!date) continue
      value = date[1] + '-' + date[2].padStart(2, '0') + '-' + date[3].padStart(2, '0')
      if (!validDay(value)) continue
    }
    if (Object.hasOwn(fields, field) && fields[field] !== value) uncertain.add(field)
    fields[field] = value
  }
  for (const key of uncertain) delete fields[key]
  return { fields, uncertain: [...uncertain].sort() }
}

/** Extract employee form labels from plain lines before any employee data is saved. */
export function registrationHints(lines) {
  return textFields(lines, employee)
}

/** Read structured hints locally; no extracted value is saved automatically. */
export function createScanner(config, signal) {
  const commands = { ocr: config.ocr, text: config.pdfText, raster: config.pdfRaster }
  if (Object.values(commands).some(command => command !== undefined && !isAbsolute(command))) throw new Error('请提供 OCR 和 PDF 工具的绝对路径')
  const ocr = async bytes => (await run(commands.ocr, ['stdin', 'stdout', '-l', 'chi_sim+eng', '--psm', '6'], bytes, signal, 128 * 1024))
    .toString('utf8').split(/\r?\n/).slice(0, 1000)
  let running = false
  return { configured: true, async read(identity, form, kind) {
    const uploaded = await uploadOf(form, 'file', ['pdf', 'png', 'jpg', 'jpeg'])
    if (uploaded.status) return uploaded
    if (!identity.active()) return fail(401, '请重新登录')
    if (running) return fail(409, '已有资料正在识别，请稍候')
    const vocabulary = kind === 'invoice' ? invoice : employee
    let lines = [], usedOcr = false
    running = true
    try {
      if (uploaded.extension === 'pdf') {
        const document = await loadPdf(uploaded.file)
        const total = document.getPageCount()
        if (total < 1 || total > 5) return fail(422, '每次识别最多支持 5 页 PDF')
        let extracted
        if (!commands.text) {
          try { extracted = await readPdfText(uploaded.file, signal) }
          catch (error) { if (!commands.ocr || !commands.raster || signal.aborted) throw error }
        }
        for (let page = 1; page <= total; page++) {
          const number = String(page)
          let pageLines = commands.text ? (await run(commands.text, ['-f', number, '-l', number, '-layout', '-enc', 'UTF-8', '-', '-'],
            uploaded.file, signal, 128 * 1024)).toString('utf8').split(/\r?\n/).slice(0, 1000) : extracted?.[page - 1] ?? []
          if (!Object.keys(textFields(pageLines, vocabulary).fields).length && commands.ocr && commands.raster) {
            const size = document.getPage(page - 1).getSize()
            if (size.width * size.height * 4 > 20_000_000) return fail(422, 'PDF 页面过大')
            const image = await run(commands.raster, ['-f', number, '-l', number, '-singlefile', '-r', '140', '-png', '-'],
              uploaded.file, signal, 20 * 1024 * 1024)
            pageLines = await ocr(image)
            usedOcr = true
          } else if (!Object.keys(textFields(pageLines, vocabulary).fields).length && !pageLines.some(line => line.trim())) {
            return fail(503, '扫描 PDF 需要本机 OCR 和 PDF 转图片工具')
          }
          lines.push(...pageLines)
        }
      } else {
        if (!commands.ocr) return fail(503, '请配置本机 OCR 工具')
        const size = imageSize(uploaded.file, uploaded.extension)
        if (!size?.width || !size.height || size.width * size.height > 20_000_000) return fail(422, '照片过大或格式不正确')
        lines = await ocr(uploaded.file)
        usedOcr = true
      }
      const result = textFields(lines, vocabulary)
      return ok({ ...result, method: usedOcr ? 'ocr' : 'text',
        uncertain: usedOcr ? [...new Set([...result.uncertain, ...Object.keys(result.fields)])].sort() : result.uncertain })
    } catch (error) {
      if (!signal.aborted) console.error('[hr-document-scan]', error.code ?? error.name)
      return fail(422, '识别未完成，请检查文件或使用更清晰的原件')
    } finally {
      running = false
    }
  } }
}
