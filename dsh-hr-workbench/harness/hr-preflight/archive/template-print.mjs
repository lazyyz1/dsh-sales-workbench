/** Native template printing and inline PDFs for authorized workbench documents. */
import { randomBytes, randomUUID } from 'node:crypto'
import { addAbortSignal } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const copy = {
  zh: {
    print: '打印', preparing: '正在准备打印…', download: '下载原件', back: '返回空白模板',
    error: '无法准备打印，请重试或下载原件打印。',
    unauthorized: '请重新登录人事工作台后打印。',
    missing: '找不到此模板版本，请刷新空白模板后重试。',
  },
  en: {
    print: 'Print', preparing: 'Preparing to print…', download: 'Download original', back: 'Back to blank templates',
    error: 'Printing could not be prepared. Try again or download the original to print.',
    unauthorized: 'Sign in to the HR workbench again to print.',
    missing: 'This template version is unavailable. Refresh the template catalog and try again.',
  },
}

const extensions = new Map([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/pdf', 'pdf'],
])
const printScript = `
const frame = document.querySelector('iframe');
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
function print() {
  frame.contentWindow.focus();
  frame.contentWindow.print();
}
button.addEventListener('click', print);
frame.addEventListener('load', () => {
  if (frame.contentDocument?.contentType !== 'application/pdf') {
    status.textContent = status.dataset.error;
    return;
  }
  status.hidden = true;
  button.disabled = false;
  requestAnimationFrame(print);
});
frame.src = frame.dataset.source;`

const styles = `
*{box-sizing:border-box}body{display:flex;flex-direction:column;min-height:100vh;margin:0;background:#eff2f6;color:#182230;font:14px/1.5 system-ui,sans-serif}
header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 20px;background:white;border-bottom:1px solid #d6dee8}
header strong{font-weight:500;overflow-wrap:anywhere}button{font:inherit;padding:6px 14px;cursor:pointer}a{color:#255b94}
main{padding:16px}iframe{display:block;flex:1;width:100%;border:0}`

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

function begin(outgoing, status, language) {
  const nonce = randomBytes(18).toString('base64')
  outgoing.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'`,
    'Referrer-Policy': 'no-referrer',
  })
  return { nonce, lang: language === 'en' ? 'en' : 'zh-CN', t: language === 'en' ? copy.en : copy.zh }
}

/** Describe a print failure without exposing converter internals. */
export function templatePrintFailure(outgoing, status, language, version) {
  const { nonce, lang, t } = begin(outgoing, status, language)
  const message = status === 401 || status === 403 ? t.unauthorized : status === 404 ? t.missing : t.error
  outgoing.end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t.print}</title>
<style nonce="${nonce}">${styles}</style><main><p>${message}</p><a href="/?panel=hr-workbench&amp;templates=1">${t.back}</a>
${version ? ` · <a href="./file?version=${version}">${t.download}</a>` : ''}</main></html>`)
}

function fileName(sourceResponse) {
  const filename = sourceResponse.headers['content-disposition']?.split("filename*=UTF-8''", 2)[1]
  return filename ? decodeURIComponent(filename).replace(/\.[^.]+$/, '') : ''
}

/** Display a native PDF preview for the version authorized by the original-file route. */
export function previewTemplate(outgoing, sourceResponse, version, language) {
  const name = escapeHtml(fileName(sourceResponse))
  const { nonce, lang, t } = begin(outgoing, 200, language)
  const title = name || t.print
  const pdfUrl = `./print.pdf?version=${version}&amp;lang=${language === 'en' ? 'en' : 'zh'}`
  outgoing.end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style nonce="${nonce}">${styles}</style><header><strong>${title}</strong><button type="button" disabled>${t.print}</button>
<a href="./file?version=${version}">${t.download}</a><a href="/?panel=hr-workbench&amp;templates=1">${t.back}</a>
<span role="status" data-error="${t.error}">${t.preparing}</span></header>
<iframe data-source="${pdfUrl}" title="${title}"></iframe><script nonce="${nonce}">${printScript}</script></html>`)
}

/** Serve the authorized original or converted PDF directly, without webpage print headers. */
export async function serveDocumentPdf(outgoing, sourceResponse, officeKit, version, signal) {
  const extension = extensions.get(sourceResponse.headers['content-type'])
  if (!extension) return 415
  if (extension !== 'pdf' && !officeKit) return 503
  const name = encodeURIComponent(`${fileName(sourceResponse) || 'document'}.pdf`).replace(/'/g, '%27')
  const headers = {
    'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${name}`,
  }
  if (extension === 'pdf') {
    if (sourceResponse.headers['content-length'] !== undefined) headers['Content-Length'] = sourceResponse.headers['content-length']
    outgoing.writeHead(200, headers)
    await pipeline(sourceResponse, outgoing, { signal })
    return
  }
  const bytes = Number(sourceResponse.headers['content-length'])
  const source = {
    // Each response stream belongs to one browser request. The converter can still reuse outputs by content digest.
    key: `hr-document:${randomUUID()}`, version,
    ...(Number.isSafeInteger(bytes) && bytes > 0 ? { bytes } : {}),
    async read(readSignal, maxBytes) {
      readSignal.throwIfAborted()
      addAbortSignal(readSignal, sourceResponse)
      const chunks = []
      let size = 0
      for await (const chunk of sourceResponse) {
        size += chunk.byteLength
        if (size > maxBytes) throw new Error('Document exceeds its preview source size limit')
        chunks.push(chunk)
      }
      return { bytes: Buffer.concat(chunks, size), version }
    },
  }
  const { pdf } = await officeKit.convert({ extension, priority: 'foreground', source }, signal)
  signal.throwIfAborted()
  outgoing.writeHead(200, { ...headers, 'Content-Length': pdf.byteLength }).end(pdf)
}
