/** Fill ordinary DOCX placeholders while retaining the template's runs and layout. */
import { DOMParser, XMLSerializer } from './vendor/xmldom/lib/index.js'
import { posix } from 'node:path'
import { archives, pack } from './files.mjs'

const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const decoder = new TextDecoder('utf-8', { fatal: true })
const placeholders = /\{\{\s*([^{}]+?)\s*\}\}/gu
const unsafeXml = /<!DOCTYPE|<!ENTITY/i
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const requiredProof = {
  employment: ['姓名', '出具单位', '出具日期'],
  departure: ['姓名', '出具单位', '出具日期', '岗位', '入职日期', '离职日期'],
}
const commonFields = ['姓名', '工号', '部门', '岗位', '入职日期', '任职说明', '出具单位', '出具日期']
export const proofFields = kind => kind === 'departure' ? [...commonFields, '离职日期'] : commonFields

function parse(bytes) {
  const xml = decoder.decode(bytes)
  if (unsafeXml.test(xml)) throw new Error('Word 模板包含不受支持的 XML 声明')
  const invalid = () => { throw new Error('无法读取 Word 模板，请重新上传') }
  return new DOMParser({ errorHandler: { warning: invalid, error: invalid, fatalError: invalid } }).parseFromString(xml, 'application/xml')
}

function paragraphsOf(members) {
  const docs = new Map(), paragraphs = []
  for (const part of Object.keys(members).filter(name => /^word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name))) {
    if (members[part].length > 4 * 1024 * 1024) throw new Error('Word 文本部分过大')
    const document = parse(members[part])
    docs.set(part, document)
    const entries = document.getElementsByTagNameNS(ns, 'p')
    for (let index = 0; index < entries.length; index++) {
      const nodes = Array.from(entries.item(index).getElementsByTagNameNS(ns, 't'))
      const text = nodes.map(node => node.textContent ?? '').join('')
      if (text.length > 20000 || paragraphs.length >= 2500) throw new Error('Word 段落超出识别限制')
      paragraphs.push({ id: paragraphs.length, part, index, text, nodes, element: entries.item(index) })
    }
  }
  return { docs, paragraphs }
}

export function inspectWord(file) {
  const members = archives(file, 40 * 1024 * 1024)
  const { paragraphs } = paragraphsOf(members)
  const candidates = []
  for (const row of paragraphs) {
    for (const match of row.text.matchAll(placeholders)) {
      const field = match[1].trim()
      if (!field || field.length > 80 || candidates.length >= 100) throw new Error('模板占位符超出识别限制')
      candidates.push({ id: candidates.length, paragraph: row.id, field, text: match[0], start: match.index,
        end: match.index + match[0].length, source: 'rule' })
    }
  }
  return { paragraphs: paragraphs.map(({ nodes, element, ...row }) => row), candidates,
    image_count: Object.keys(members).filter(name => name.startsWith('word/media/') && !name.endsWith('/')).length }
}

/** Remove inactive personal metadata and reject Word parts that can hide contract data. */
export function cleanContractSource(file) {
  const members = archives(file, 40 * 1024 * 1024)
  if (!members['word/document.xml'] || !members['_rels/.rels'] || !members['[Content_Types].xml'] || Object.keys(members).length > 200) {
    throw new Error('原合同的 Word 文档结构不完整')
  }
  const privatePart = /^(?:docProps\/|customXml\/|word\/(?:_rels\/)?(?:comments|people))/u
  const layout = /^word\/(?:document|styles(?:WithEffects)?|settings|webSettings|fontTable|numbering|theme\/theme\d+|header\d+|footer\d+|footnotes|endnotes)\.xml$/u
  const relations = /^word\/_rels\/(?:document|header\d+|footer\d+|footnotes|endnotes|numbering|settings)\.xml\.rels$/u
  for (const [name, bytes] of Object.entries(members)) {
    if (privatePart.test(name)) { delete members[name]; continue }
    if (/^word\/(?:media\/|embeddings\/|activeX\/|vba)/i.test(name)) throw new Error('请移除原合同的图片、签章或嵌入对象后重试')
    if (name !== '_rels/.rels' && name !== '[Content_Types].xml' && !layout.test(name) && !relations.test(name)) {
      throw new Error('Word 含无法安全处理的附加部件，请另存为标准 DOCX')
    }
    const doc = parse(bytes)
    if (/\.rels$/i.test(name)) {
      for (const link of Array.from(doc.documentElement.childNodes)) {
        if (link.nodeType !== 1) continue
        const target = link.getAttribute('Target') ?? '', type = link.getAttribute('Type') ?? ''
        if (link.getAttribute('TargetMode') === 'External') throw new Error('原合同包含外部链接，请移除后重试')
        const base = name.startsWith('word/_rels/') ? 'word' : ''
        const resolved = posix.normalize(target.startsWith('/') ? target : posix.join(base, target)).replace(/^\//, '')
        if (/\/(?:metadata\/core-properties|extended-properties|custom-properties|customXml|comments[^/]*|person|people)$/iu.test(type) ||
            privatePart.test(resolved)) link.parentNode.removeChild(link)
      }
    } else {
      if (name === '[Content_Types].xml') for (const part of Array.from(doc.documentElement.childNodes)) {
        if (part.nodeType === 1 && privatePart.test((part.getAttribute('PartName') ?? '').replace(/^\//, ''))) part.parentNode.removeChild(part)
      }
      for (const tag of ['altChunk', 'drawing', 'pict', 'object', 'txbxContent', 'ins', 'del', 'moveFrom', 'moveTo',
        'fldSimple', 'fldChar', 'instrText', 'dataBinding', 'documentProtection', 'vanish']) {
        if (doc.getElementsByTagNameNS(ns, tag).length) throw new Error('原合同包含隐藏内容、修订或嵌入对象，请清理后重试')
      }
      for (const tag of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) {
        for (const item of Array.from(doc.getElementsByTagNameNS(ns, tag))) item.parentNode.removeChild(item)
      }
    }
    members[name] = Buffer.from(new XMLSerializer().serializeToString(doc), 'utf8')
  }
  return pack(members)
}

/** Read both labeled paragraphs and adjacent cells from a Word registration form. */
export function registrationWordLines(file) {
  const part = 'word/document.xml'
  const members = archives(file, 40 * 1024 * 1024, new Set([part]))
  if (!members[part] || members[part].length > 1024 * 1024) throw new Error('Word 登记表正文无法核对')
  const doc = parse(members[part])
  const nodes = (node, tag) => Array.from(node.getElementsByTagNameNS(ns, tag))
  const text = node => nodes(node, 't').map(node => node.textContent ?? '').join('').trim()
  const lines = nodes(doc, 'p').map(text)
  for (const row of nodes(doc, 'tr')) {
    const cells = Array.from(row.childNodes).filter(node => node.namespaceURI === ns && node.localName === 'tc').map(text)
    for (let index = 0; index + 1 < cells.length; index++) {
      if (cells[index] && cells[index + 1] && !/[:：].+/.test(cells[index])) {
        lines.push(cells[index].replace(/[:：]$/, '') + ':' + cells[index + 1])
      }
    }
  }
  return lines.slice(0, 4000)
}

export function rewriteWord(file, edits) {
  const members = archives(file, 40 * 1024 * 1024)
  const { docs, paragraphs } = paragraphsOf(members)
  for (const [key, spans] of edits) {
    const row = paragraphs[key]
    if (!row) throw new Error('模板段落已变化')
    const starts = []
    let length = 0
    for (const node of row.nodes) {
      starts.push(length)
      length += (node.textContent ?? '').length
    }
    let previous = length
    for (const edit of [...spans].sort((a, b) => b.start - a.start)) {
      if (edit.start < 0 || edit.end > previous || edit.start > edit.end) throw new Error('识别字段位置重叠或已更新')
      previous = edit.start
      if (row.nodes.length === 0 && edit.start === 0 && edit.end === 0) {
        const owner = row.element.ownerDocument
        const prefix = row.element.prefix ? row.element.prefix + ':' : ''
        const run = owner.createElementNS(ns, prefix + 'r'), text = owner.createElementNS(ns, prefix + 't')
        text.textContent = edit.value
        run.appendChild(text)
        row.element.appendChild(run)
        continue
      }
      if (edit.start === edit.end) {
        const i = starts.findLastIndex(at => at <= edit.start), node = row.nodes[i], offset = edit.start - starts[i]
        node.textContent = node.textContent.slice(0, offset) + edit.value + node.textContent.slice(offset)
        continue
      }
      const first = starts.findLastIndex(at => at <= edit.start), last = starts.findLastIndex(at => at < edit.end)
      const a = row.nodes[first], b = row.nodes[last]
      const before = a.textContent.slice(0, edit.start - starts[first]), after = b.textContent.slice(edit.end - starts[last])
      a.textContent = before + edit.value + (a === b ? after : '')
      a.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      if (a !== b) {
        for (let i = first + 1; i < last; i++) row.nodes[i].textContent = ''
        b.textContent = after
      }
    }
  }
  const serializer = new XMLSerializer()
  for (const [part, document] of docs) members[part] = Buffer.from(serializer.serializeToString(document), 'utf8')
  return pack(members)
}

const legacyAliases = { 乙方: '姓名', 乙方姓名: '姓名', 员工姓名: '姓名', 受聘人: '姓名', 员工工号: '工号', 甲方: '签约主体',
  甲方名称: '签约主体', 用人单位: '签约主体', 工作岗位: '岗位', 职务: '岗位', 合同起始日期: '合同开始日期',
  合同终止日期: '合同到期日期', 工资: '薪资', 基本工资: '薪资', 身份证号: '证件号', 身份证号码: '证件号',
  居民身份证号码: '证件号', 证件号码: '证件号', 联系电话: '手机号码', 手机号: '手机号码', 家庭住址: '通讯地址',
  入职岗位: '岗位', 入职时间: '报到时间', 乙方岗位: '岗位', 住址: '现居住地址', 紧急联系人: '主要紧急联系人姓名',
  '所属部门/业务方向': '部门' }
const blankSlot = /^(?:\s*|[\s_＿﹏.．·…]+|【\s*】)$/u
const dateRange = /([_＿]{2,}\s*年\s*[_＿]{2,}\s*月\s*[_＿]{2,}\s*日)\s*(?:起\s*)?至\s*([_＿]{2,}\s*年\s*[_＿]{2,}\s*月\s*[_＿]{2,}\s*日)/u

export function withoutImages(file) {
  const members = archives(file, 40 * 1024 * 1024)
  const serializer = new XMLSerializer()
  for (const name of Object.keys(members)) {
    if (name.startsWith('word/media/')) { delete members[name]; continue }
    if (!/^word\/.*(?:\.xml|\.rels)$/.test(name)) continue
    const doc = parse(members[name])
    for (const tag of ['drawing', 'pict']) {
      Array.from(doc.getElementsByTagNameNS(ns, tag)).forEach(node => node.parentNode?.removeChild(node))
    }
    if (name.endsWith('.rels')) {
      Array.from(doc.getElementsByTagName('Relationship')).filter(node => node.getAttribute('Type').endsWith('/image'))
        .forEach(node => node.parentNode?.removeChild(node))
    }
    members[name] = Buffer.from(serializer.serializeToString(doc), 'utf8')
  }
  return pack(members)
}

/** Refill both approved placeholders and the blank inline/table slots of earlier drafts. */
export function refillLegacyWord(file, values, includeImages) {
  const source = includeImages ? file : withoutImages(file)
  const members = archives(source, 40 * 1024 * 1024)
  const { paragraphs } = paragraphsOf(members)
  const edits = new Map(), used = new Set(), recognized = new Set()
  const field = label => legacyAliases[label] ?? label
  const normalize = value => value.replace(/\s*[:：]\s*$/u, '').trim()
  const direct = new Map(paragraphs.map(p => [p.element, p]))
  const view = (key, raw) => /(?:日期|最后工作日)$/.test(key) && /^\d{4}-\d\d-\d\d$/.test(raw)
    ? raw.split('-').map(Number).reduce((out, v, i) => out + v + ['年', '月', '日'][i], '') : raw
  function add(p, start, end, key, replaceBlank) {
    const label = field(normalize(key))
    recognized.add(label)
    const value = Object.hasOwn(values, label) ? values[label] : values[key]
    if (!value && replaceBlank) return
    if (value) used.add(label)
    const rows = edits.get(p.id) ?? []
    if (rows.some(row => start < row.end && row.start < end)) throw new Error('模板字段位置重叠')
    rows.push({ start, end, value: value ? view(label, value) : '' })
    edits.set(p.id, rows)
  }
  for (const p of paragraphs) {
    for (const match of p.text.matchAll(placeholders)) add(p, match.index, match.index + match[0].length, match[1], false)
    for (const match of p.text.matchAll(/([\p{Script=Han}\w/]{1,30})[ \t]*(?:[:：]|为)[ \t]*([_＿﹏]{2,}|[.．·…]{3,}|[ \u00a0\u3000]{3,}|【\s*】)/gu)) {
      add(p, match.index + match[0].length - match[2].length, match.index + match[0].length, match[1], true)
    }
    const node = p.element.parentNode
    let label
    if (node?.namespaceURI === ns && node.localName === 'tc') {
      let previous = node.previousSibling
      while (previous && (previous.namespaceURI !== ns || previous.localName !== 'tc')) previous = previous.previousSibling
      const labels = Array.from(previous?.childNodes ?? []).filter(node => node.namespaceURI === ns && node.localName === 'p')
      if (labels.length === 1 && direct.has(labels[0])) label = normalize(direct.get(labels[0]).text)
    }
    if (label === '合同期限' || /本合同(?:为|期限|自)/u.test(p.text)) {
      const range = dateRange.exec(p.text)
      if (range) {
        add(p, range.index, range.index + range[1].length, '合同开始日期', true)
        const end = range.index + range[0].length
        add(p, end - range[2].length, end, '合同到期日期', true)
      }
    }
    if (label === '试用期') {
      const months = /^\s*([_＿]{2,})\s*个月/u.exec(p.text)
      if (months) {
        const start = months[0].indexOf(months[1])
        add(p, start, start + months[1].length, '试用期', true)
      }
    }
    if (label && blankSlot.test(p.text) && !edits.has(p.id)) add(p, 0, p.text.length, label, true)
  }
  return { file: rewriteWord(source, edits), used, recognized }
}

export function fillWord(template, values, required = []) {
  const members = archives(template, 40 * 1024 * 1024)
  if (!members['word/document.xml']) throw new Error('无法读取 Word 模板，请重新上传')
  const used = new Set(), paragraphs = []
  const serializer = new XMLSerializer()
  for (const name of Object.keys(members).filter(name => /^word\/(?:document|header\d+|footer\d+)\.xml$/.test(name))) {
    const document = parse(members[name])
    const blocks = document.getElementsByTagNameNS(ns, 'p')
    for (let i = 0; i < blocks.length; i++) {
      const runs = Array.from(blocks.item(i).getElementsByTagNameNS(ns, 't'))
      const offsets = []
      let input = ''
      for (const node of runs) { offsets.push(input.length); input += node.textContent ?? '' }
      const replacements = [...input.matchAll(placeholders)]
      for (const match of replacements.reverse()) {
        const key = match[1].trim()
        if (!Object.hasOwn(values, key)) throw new Error('Word 模板有未知占位符「' + key + '」')
        const value = String(values[key] ?? '')
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value)) throw new Error('档案含 Word 不支持的字符')
        used.add(key)
        const from = match.index, end = from + match[0].length
        const first = offsets.findLastIndex(at => at <= from), last = offsets.findLastIndex(at => at < end)
        const firstNode = runs[first], lastNode = runs[last]
        const before = (firstNode.textContent ?? '').slice(0, from - offsets[first])
        const after = (lastNode.textContent ?? '').slice(end - offsets[last])
        firstNode.textContent = before + value + (first === last ? after : '')
        firstNode.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
        if (first !== last) {
          for (let j = first + 1; j < last; j++) runs[j].textContent = ''
          lastNode.textContent = after
        }
        input = input.slice(0, from) + value + input.slice(end)
      }
      if (input.trim()) paragraphs.push(input)
    }
    members[name] = Buffer.from(serializer.serializeToString(document), 'utf8')
  }
  const missing = required.filter(field => !used.has(field))
  if (missing.length) throw new Error('当前模板缺少占位符「' + missing.join('、') + '」')
  return { paragraphs, file: pack(members) }
}

export function validateProofTemplate(kind, data) {
  if (!Object.hasOwn(requiredProof, kind)) return
  fillWord(data, Object.fromEntries(proofFields(kind).map(field => [field, ''])), requiredProof[kind])
}

/** Provide a blank proof template containing only documented placeholders. */
export function blankProof(kind) {
  const lines = kind === 'departure' ? ['离职证明', '兹证明 {{姓名}} 于 {{入职日期}} 入职，岗位为 {{岗位}}，于 {{离职日期}} 离职。',
    '特此证明。', '{{出具单位}}', '{{出具日期}}'] : ['在职证明', '兹证明 {{姓名}} 为我单位在职员工。{{任职说明}}',
    '特此证明。', '{{出具单位}}', '{{出具日期}}']
  return pack({
    '[Content_Types].xml': Buffer.from('<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': Buffer.from('<w:document xmlns:w="' + ns + '"><w:body>' +
      lines.map(line => '<w:p><w:r><w:t xml:space="preserve">' + escape(line) + '</w:t></w:r></w:p>').join('') + '</w:body></w:document>'),
  })
}
