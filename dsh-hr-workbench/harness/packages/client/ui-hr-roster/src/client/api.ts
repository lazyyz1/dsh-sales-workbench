/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: the employee list. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One employee as the service returns it for the signed-in account. */
export interface HrEmployee {
  readonly id: string
  readonly revision: number
  readonly name: string
  readonly number: string
  readonly department: string
  readonly job: string
  readonly status: string
  readonly hire_date: string
  readonly last_day?: string
  readonly manager: string
  readonly employment_type: string
  readonly work_location: string
  readonly email: string
  /** Detail fields by key; sensitive keys are present only for accounts allowed to see them. */
  readonly details?: Readonly<Record<string, string | null | undefined>>
  readonly source?: 'feishu' | 'local'
  readonly synced_at?: string | null
  readonly voided_at?: string | null
  readonly voided_by?: string | null
  readonly void_reason?: string | null
}

/** One detail field as the service describes it, including how to enter it. */
export interface HrDetailField {
  readonly key: string
  readonly label: string
  readonly input?: 'text' | 'select' | 'date' | 'number' | 'tel' | 'email' | 'textarea'
  readonly options?: readonly string[]
  readonly max_length?: number
}

/** One group of detail fields the service describes. */
export interface HrDetailGroup {
  readonly key: string
  readonly label: string
  readonly fields: readonly HrDetailField[]
}

/** Choices and layout the service offers for the employee form. */
export interface HrEmployeeOptions {
  readonly statuses?: readonly string[]
  readonly employment_types?: readonly string[]
  /** Detail keys the HR system owns; they are read-only for an employee linked to it. */
  readonly feishu_detail_fields?: readonly string[]
  readonly detail_groups?: readonly HrDetailGroup[]
}

/** The employee list answer. */
export interface HrEmployees {
  readonly employees: readonly HrEmployee[]
  /** Scope confirmed by the responding API. Older servers omit it. */
  readonly archive_scope?: 'active' | 'voided'
  readonly categories: readonly string[]
  readonly employee_options?: HrEmployeeOptions | null
  /** Active employee directory. Fixture records are managed in the local workbench. */
  readonly directory_source: 'feishu' | 'fixture' | 'disabled'
  readonly last_synced_at?: string | null
}

/** The values the form sends; for an edit only the changed ones. Cleared dates are sent as null. */
export interface EmployeeFields {
  name?: string
  number?: string
  department?: string
  job?: string
  status?: string
  hire_date?: string | null
  last_day?: string | null
  employment_type?: string
  manager?: string
  email?: string
  work_location?: string
  details?: Record<string, string | number | null>
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  // A rejected form comes back as a list of problems; the first one is enough to act on.
  const first = Array.isArray(body.detail) ? (body.detail[0] as { msg?: unknown } | undefined)?.msg : undefined
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : typeof first === 'string' ? first : 'request failed')
}

const json = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

/**
 * Read the selected roster and detail layout.
 * @param archived - request the authorized archive view.
 * @returns the employee list and form layout.
 */
export const readEmployees = (archived = false): Promise<HrEmployees> => request(archived ? 'api/employees?archived=true' : 'api/employees')

/** The material and history counts covered by an employee archive confirmation. */
export interface ArchiveImpact {
  readonly name: string
  readonly number: string
  readonly revision: number
  readonly voided_at: string | null
  readonly source: 'local' | 'feishu'
  readonly impact: string
  readonly counts: { readonly attendance: number; readonly tasks: number; readonly documents: number; readonly proofs: number }
}

/**
 * Read the archive confirmation and its current version.
 * @param id - the employee record.
 * @returns the related record counts and version checked at submission.
 */
export const readArchiveImpact = (id: string): Promise<ArchiveImpact> => request(`api/employees/${id}/archive-impact`)

/**
 * Archive or restore an employee after checking the impact.
 * @param id - the employee record.
 * @param preview - the confirmed version and impact.
 * @param reason - required when archiving.
 * @returns the saved state acknowledgement.
 */
export const saveArchiveState = (id: string, preview: ArchiveImpact, reason: string): Promise<{ saved: true }> =>
  request(`api/employees/${id}/${preview.voided_at ? 'restore' : 'void'}`, json({
    revision: preview.revision, impact: preview.impact, reason,
  }))

/**
 * Register a new employee.
 * @param fields - the form values; name and number are required.
 */
export const addEmployee = (fields: EmployeeFields): Promise<HrEmployee> => request('api/employees', json(fields))

/**
 * Change an employee's record.
 * @param id - the employee.
 * @param revision - the revision the person edited, so a stale edit is refused.
 * @param fields - only the values that changed.
 */
export const editEmployee = (id: string, revision: number, fields: EmployeeFields): Promise<HrEmployee> =>
  request(`api/employees/${id}/edit`, json({ revision, ...fields }))

/** Editable values detected in an uploaded Word registration form. */
export type RegistrationFields = Partial<Record<'name' | 'number' | 'department' | 'job' | 'hire_date', string>>

/**
 * Read text labels from a Word registration form without saving it.
 * @param file - the registration document.
 * @returns the proposed employee fields for review.
 */
export function previewRegistration(file: File): Promise<{ fields: RegistrationFields; uncertain: readonly string[]; method: 'word' | 'text' | 'ocr' }> {
  const body = new FormData()
  body.set('file', file)
  return request('api/employees/onboarding/preview', { method: 'POST', body })
}

/**
 * Create the reviewed employee and archive the original registration in one transaction.
 * @param file - the original registration document.
 * @param fields - the reviewed employee fields.
 * @returns the created employee.
 */
export function confirmRegistration(file: File, fields: EmployeeFields): Promise<HrEmployee> {
  const body = new FormData()
  body.set('file', file)
  body.set('fields', JSON.stringify(fields))
  return request('api/employees/onboarding/confirm', { method: 'POST', body })
}

/** The stored metadata needed to show or download an original document. */
export interface EmployeeDocument {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly file_url: string
  readonly previewable: boolean
  readonly source: string
}

/** The document lists shown on one employee record. */
export interface EmployeeDocuments {
  readonly items: readonly EmployeeDocument[]
  readonly incomplete: boolean
}

/** Proof supported by the installed templates. */
export type ProofKind = 'employment-proof' | 'departure-proof'

/** A server-issued preview that must be submitted unchanged to confirm. */
export interface ProofPreview {
  readonly company: string
  readonly paragraphs: readonly string[]
  readonly issued_on: string
  readonly employee_revision: number
  readonly template_version: number
  readonly confirmation: string
}

/**
 * Read originals and supplements concurrently for one employee.
 * @param id - employee id.
 * @param signal - stops the request when the employee or tab is closed.
 * @returns available documents in source order, with the partial-read flag.
 */
export async function readDocuments(id: string, signal: AbortSignal): Promise<EmployeeDocuments> {
  const [originals, supplements] = await Promise.all([
    request<EmployeeDocuments>(`api/employees/${id}/ehr-attachments`, { signal }),
    request<readonly EmployeeDocument[]>(`api/employees/${id}/materials`, { signal }),
  ])
  return { items: [...originals.items, ...supplements], incomplete: originals.incomplete }
}

/**
 * Upload a supplementary document using the service's existing upload field.
 * @param id - employee id.
 * @param category - destination category.
 * @param file - original browser file.
 * @returns the stored document and whether its content already existed.
 */
export function addDocument(id: string, category: string, file: File): Promise<{ material: EmployeeDocument; duplicate: boolean }> {
  const body = new FormData()
  body.set('category', category)
  body.set('pdf', file)
  return request(`api/employees/${id}/materials`, { method: 'POST', body })
}

/**
 * Check a material's contents without archiving it.
 * @param id - the employee's record identifier.
 * @param file - the selected file.
 * @returns confirmation that the material passed format validation.
 */
export function validateDocument(id: string, file: File): Promise<{ valid: true }> {
  const body = new FormData()
  body.set('pdf', file)
  return request(`api/employees/${id}/materials/validate`, { method: 'POST', body })
}

/**
 * Build the same-origin document address.
 * @param item - document returned by the employee service.
 * @param download - request original bytes as a download.
 * @returns the mounted address.
 */
export function documentAddress(item: EmployeeDocument, download: boolean): string {
  const url = new URL(`hr-archive${item.file_url}`, document.baseURI)
  if (download) url.searchParams.set('download', '1')
  return url.href
}

/**
 * Generate the text preview before recording a new proof.
 * @param id - employee id.
 * @param kind - proof type.
 * @param company - issuing company.
 * @returns the preview and its confirmation token.
 */
export const previewProof = (id: string, kind: ProofKind, company: string): Promise<ProofPreview> =>
  request(`api/employees/${id}/${kind}/preview`, json({ company }))

/**
 * Confirm the reviewed text and archive the generated Word document.
 * @param id - employee id.
 * @param kind - proof type.
 * @param preview - server-issued confirmation data.
 * @returns the archived document.
 */
export const issueProof = (id: string, kind: ProofKind, preview: ProofPreview): Promise<{ document: EmployeeDocument }> =>
  request(`api/employees/${id}/${kind}/confirm`, json(preview))

/** The selected employee's task summaries and audited events. */
export interface EmployeeHistoryData {
  readonly tasks: readonly { id: string; title: string; due_date: string; completed_at: string | null }[]
  readonly events: readonly { id: number; title: string; actor_name: string; at: string }[]
}

/**
 * Read timeline information scoped to the selected employee.
 * @param id - employee id.
 * @param signal - cancellation when changing the employee or tab.
 * @returns the employee's task and audit summaries.
 */
export const readEmployeeHistory = (id: string, signal: AbortSignal): Promise<EmployeeHistoryData> =>
  request(`api/employees/${id}/history`, { signal })
