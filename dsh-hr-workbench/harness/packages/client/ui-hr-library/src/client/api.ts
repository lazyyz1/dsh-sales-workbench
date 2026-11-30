/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: the library. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One archived employee or office file. */
export interface HrLibraryItem {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly source: string
  readonly source_category?: string
  readonly saved_at: string
  readonly saved_by: string
  readonly size?: number
  readonly kind: string
  readonly file_url: string
  readonly employee_id?: string
  readonly employee_name?: string
  readonly employee_number?: string
  readonly can_manage?: boolean
  readonly revision?: number
}

/** One page and the choices needed to file or find a document. */
export interface HrLibrary {
  readonly items: readonly HrLibraryItem[]
  readonly incomplete?: boolean
  readonly categories: readonly string[]
  readonly employee_categories: readonly string[]
  readonly office_categories: readonly string[]
  readonly employees: readonly { id: string; name: string; number: string }[]
  readonly total: number
  readonly tab_counts: Readonly<Record<LibraryView, number>>
  readonly page: number
  readonly pages: number
}

/** The three mutually exclusive library views. */
export type LibraryView = 'employee' | 'office' | 'archived'

/** The applied library filters and requested page. */
export interface LibraryQuery { readonly q: string
  readonly category: string
  readonly employee: string
  readonly page: number
  readonly view: LibraryView
  readonly archivedSection?: 'office' }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.status === 204) return undefined as T
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/**
 * Read a filtered page, sorted by the service.
 * @param query - text, category, employee and page.
 * @returns one page of files and filter choices.
 */
export function readLibrary(query: LibraryQuery): Promise<HrLibrary> {
  const params = new URLSearchParams({
    q: query.q, category: query.category, employee_id: query.employee, page: String(query.page),
  })
  if (query.view === 'archived') {
    params.set('archived', 'true')
    if (query.archivedSection) params.set('section', query.archivedSection)
  } else {
    params.set('section', query.view)
  }
  return request(`api/workbench/library?${params}`)
}

/**
 * Archive a new employee or shared office document.
 * @param employee - employee id, or empty for office documents.
 * @param category - selected destination category.
 * @param file - original contents.
 * @returns whether the document was already archived.
 */
export function uploadDocument(employee: string, category: string, file: File): Promise<{ duplicate: boolean }> {
  const body = new FormData()
  body.set('category', category)
  body.set(employee ? 'pdf' : 'file', file)
  const path = employee ? `api/employees/${employee}/materials` : 'api/workbench/library/office'
  return request(path, { method: 'POST', body })
}

/**
 * Change a file with the displayed revision.
 * @param id - document id.
 * @param revision - revision displayed to the operator.
 * @param operation - The reviewed change.
 * @param value - New category or reason when applicable.
 */
export function editDocument(id: string, revision: number, operation: 'category' | 'void' | 'restore' | 'delete', value: string): Promise<void> {
  const change = operation === 'category' ? { category: value } : operation === 'void' ? { reason: value } : {}
  return request(`api/workbench/library/documents/${id}/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, ...change }),
  })
}

/**
 * The browser address of an entry's original.
 * @param item - the entry.
 * @param download - whether to ask for a download rather than inline display.
 * @returns the address under the proxy mount.
 */
export function fileAddress(item: HrLibraryItem, download = false): string {
  const url = new URL(`hr-archive${item.file_url}`, document.baseURI)
  if (download) url.searchParams.set('download', '1')
  return url.href
}

/**
 * Address of an authorized PDF view of an active library entry.
 * @param item - the employee or office document.
 * @returns a same-origin inline PDF URL.
 */
export function previewAddress(item: HrLibraryItem): string {
  const url = new URL(fileAddress(item))
  url.searchParams.set('preview', 'pdf')
  return url.href
}

/** Employees missing a required document category, with the rules that apply. */
export interface MaterialGapsResult {
  readonly configured: boolean
  readonly rules: Readonly<Record<string, readonly string[]>>
  readonly categories: Readonly<Record<string, number>>
  readonly employees: readonly { readonly employee_id: string
    readonly number: string
    readonly name: string
    readonly department: string
    readonly status: string
    readonly missing: readonly string[] }[]
}

/** Read the employees missing a document category their status requires. */
export function readMaterialGaps(): Promise<MaterialGapsResult> {
  return request('api/workbench/materials/gaps')
}
