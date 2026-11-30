/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: document templates. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One template version as the service describes it. */
export interface HrTemplate {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly usage: string
  /** File extension without the dot, such as `docx`. */
  readonly extension: string
  /** The file kind for display, such as `Word`. */
  readonly kind: string
  readonly updated_at: string
  readonly updated_by: string
  readonly publication?: { readonly source_kind: 'upload' | 'document' | 'template'; readonly audit_url: string }
  readonly version: number
}

async function requestResponse(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.ok) return response
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return await (await requestResponse(path, init)).json() as T
}

/**
 * Request the current versions of the selected templates as a ZIP file.
 * @param ids - selected template identifiers.
 * @returns the ZIP file contents.
 */
export async function downloadTemplateZip(ids: readonly string[]): Promise<Blob> {
  const response = await requestResponse('api/workbench/templates/batch-download', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template_ids: ids }), cache: 'no-store',
  })
  return response.blob()
}

/**
 * Address of a template file; without a version it is the current one.
 * @param template - the template.
 * @param version - an earlier version to fetch instead.
 * @returns the service download URL.
 */
export function fileAddress(template: HrTemplate, version?: number): string {
  const url = new URL(`hr-archive/api/workbench/templates/${template.id}/file`, document.baseURI)
  if (version !== undefined) url.searchParams.set('version', String(version))
  return url.href
}

/**
 * Open a printable view of the version shown on the template card.
 * @param template - the currently displayed template version.
 * @returns the same-origin print page URL.
 */
export function printAddress(template: HrTemplate): string {
  return templateDocumentAddress(template, 'print')
}

/**
 * Address of the inline PDF for a specific template version.
 * @param template - the current or historical version to display.
 * @returns the authenticated PDF URL.
 */
export function previewAddress(template: HrTemplate): string {
  return templateDocumentAddress(template, 'print.pdf')
}

function templateDocumentAddress(template: HrTemplate, file: 'print' | 'print.pdf'): string {
  const url = new URL(`hr-archive/api/workbench/templates/${template.id}/${file}`, document.baseURI)
  url.searchParams.set('version', String(template.version))
  url.searchParams.set('lang', document.documentElement.lang.startsWith('zh') ? 'zh' : 'en')
  return url.href
}

/** Available categories and the current version of every template. */
export interface HrTemplateCatalog {
  readonly items: readonly HrTemplate[]
  readonly categories: readonly string[]
}

/** Metadata and original file for the first version of a template. */
export interface NewTemplate {
  readonly title: string
  readonly category: string
  readonly usage: string
  readonly proofKind: 'employment' | 'departure' | ''
  readonly file: File
}

/**
 * Read the current templates and available categories.
 * @returns the catalog for the blank templates page.
 */
export function readTemplates(): Promise<HrTemplateCatalog> {
  return request('api/workbench/templates')
}

/**
 * Save the first version of a blank template.
 * @param template - category, display metadata, and original file.
 * @returns the published version.
 */
export function addTemplate(template: NewTemplate): Promise<HrTemplate> {
  const form = new FormData()
  form.append('title', template.title)
  form.append('category', template.category)
  form.append('usage', template.usage)
  if (template.proofKind) form.append('proof_kind', template.proofKind)
  form.append('file', template.file)
  return request('api/workbench/templates', { method: 'POST', body: form })
}

/**
 * Read every version of a template, newest first.
 * @param id - the template.
 * @returns the template's published versions.
 */
export async function readVersions(id: string): Promise<readonly HrTemplate[]> {
  return (await request<{ items: readonly HrTemplate[] }>(`api/workbench/templates/${id}/versions`)).items
}

/**
 * Replace a template with a new file, which becomes the next version.
 * @param id - the template.
 * @param version - the version the person saw, so a stale replacement is refused.
 * @param file - the new file; it must have the template's file type.
 * @returns the published replacement version.
 */
export function replaceTemplate(id: string, version: number, file: File): Promise<HrTemplate> {
  const form = new FormData()
  form.append('version', String(version))
  form.append('file', file)
  return request(`api/workbench/templates/${id}/replace`, { method: 'POST', body: form })
}
/**
 * Address of a proof template with editable placeholders.
 * @param id - template id.
 * @returns a download address for proof templates, or null for other templates.
 */
export function proofTemplateAddress(id: string): string | null {
  if (id !== 'employment' && id !== 'departure') return null
  return new URL(`hr-archive/api/workbench/${id}-proof/template`, document.baseURI).href
}
