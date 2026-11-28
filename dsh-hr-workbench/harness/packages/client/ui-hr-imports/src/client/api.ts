/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: employee Excel imports. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** Where a batch stands: a pending one waits for a reviewer, the others are final. */
export type BatchStatus = 'pending' | 'approved' | 'rejected'

/** One uploaded workbook, as the service summarizes it. */
export interface ImportBatch {
  readonly id: string
  readonly filename: string
  readonly status: BatchStatus
  readonly submitted_by: string
  readonly submitted_at: string
  readonly reviewed_by: string | null
  readonly reviewed_at: string | null
  readonly review_note: string | null
  readonly counts: { readonly create: number; readonly update: number; readonly unchanged: number; readonly invalid?: number }
}

/** One changed value in a row. Restricted values are left out for accounts that may not see them. */
export interface ImportChange { readonly field: string; readonly label: string; readonly before: unknown; readonly after: unknown }

/** One visible validation error and the proposed value available to correct. */
export interface ImportIssue { readonly field: string; readonly label: string; readonly reason: string; readonly value: string }

/** One workbook row and what applying it would do. */
export interface ImportRow {
  readonly line: number
  readonly number: string
  readonly name: string
  readonly action: 'create' | 'update' | 'unchanged' | 'invalid'
  readonly changes: readonly ImportChange[]
  readonly issues?: readonly ImportIssue[]
  /** How many changes or issues are restricted for this account. */
  readonly restricted_changes: number
}

/** One page of a batch's rows. */
export interface ImportDetail extends ImportBatch {
  readonly feishu_count?: number
  readonly revision: string
  readonly editable_fields: readonly { readonly key: string; readonly label: string }[]
  readonly total: number
  readonly page_size: number
  readonly rows: readonly ImportRow[]
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/** Address of the blank workbook people fill in. */
export const templateAddress = (): string => new URL('hr-archive/api/employees/excel/template', document.baseURI).href

/** Address of the synthetic workbook used to practise an import. */
export const sampleAddress = (): string => new URL('hr-archive/api/employees/excel/sample', document.baseURI).href

/** Address of the current roster as a workbook, in the same layout the import reads. */
export const exportAddress = (): string => new URL('hr-archive/api/employees/excel/export', document.baseURI).href

/**
 * Download the reviewed export with protected employee fields.
 * @param purpose - reason stored in the audit record.
 * @returns the generated workbook.
 */
export async function exportProtected(purpose: string): Promise<Blob> {
  const response = await fetch(new URL('hr-archive/api/employees/excel/export-sensitive', document.baseURI), {
    credentials: 'same-origin', method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed: true, purpose }),
  })
  if (response.ok) return response.blob()
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/** Read the batches, newest first, and whether the Feishu roster is configured. */
export const readBatches = (): Promise<{ items: readonly ImportBatch[]; feishu_available?: boolean }> => request('api/employees/imports')

/**
 * Remove selected batch records from the list.
 * @param ids - the selected batch identifiers.
 * @returns the number newly removed.
 */
export const deleteBatches = (ids: readonly string[]): Promise<{ deleted: number }> => request('api/employees/imports/delete', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
})

/** The local entity that supplies employees for a Feishu import. */
export interface FeishuImportScope {
  readonly kind: 'employee' | 'batch'
  readonly id: string
}

/** A candidate employee and the last confirmed comparison with the Feishu roster. */
export interface FeishuImportRow {
  readonly id: string
  readonly revision: number
  readonly name: string
  readonly number: string
  readonly status: 'unchecked' | 'new' | 'awaiting_check' | 'match' | 'linked' | 'issue'
  readonly reason: '' | 'other_source' | 'identity' | 'phone' | 'differences'
  readonly differences: readonly string[]
}

const feishuPath = ({ kind, id }: FeishuImportScope): string => `api/feishu-roster-import/${kind}/${id}`

/**
 * Read the candidates and any existing links.
 * @param scope - one employee or the employees created by a batch.
 * @returns the current local statuses.
 */
export const readFeishuImport = (scope: FeishuImportScope): Promise<{ rows: readonly FeishuImportRow[] }> => request(feishuPath(scope))

/**
 * Check the candidates against the latest Feishu roster.
 * @param scope - the candidates to compare.
 * @param reconcile - link exact matches to the local records.
 * @returns the per-employee results.
 */
export const checkFeishuImport = (scope: FeishuImportScope, reconcile: boolean): Promise<{ rows: readonly FeishuImportRow[] }> =>
  request(`${feishuPath(scope)}/check`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reconcile }),
  })

/**
 * Fill the tenant's new-employee template for the selected new employees.
 * @param scope - the candidates supplying the selected IDs.
 * @param file - the blank Feishu workbook.
 * @param selected - selected identifiers and the versions shown in the comparison.
 * @returns the completed workbook.
 */
export async function exportFeishuImport(scope: FeishuImportScope, file: File, selected: readonly Pick<FeishuImportRow, 'id' | 'revision'>[]): Promise<Blob> {
  const form = new FormData()
  form.append('file', file)
  form.append('selection', JSON.stringify(selected))
  const response = await fetch(new URL(`hr-archive/${feishuPath(scope)}/file`, document.baseURI), {
    method: 'POST', credentials: 'same-origin', body: form,
  })
  if (response.ok) return response.blob()
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/**
 * Read one page of a batch.
 * @param id - the batch.
 * @param page - 1-based page number.
 */
export const readBatch = (id: string, page: number): Promise<ImportDetail> => request(`api/employees/imports/${id}?page=${page}`)

/**
 * Upload a template workbook and stage eligible rows and correctable errors for review.
 * @param file - the .xlsx the person chose.
 */
export function uploadWorkbook(file: File): Promise<ImportBatch> {
  const form = new FormData()
  form.append('file', file)
  return request('api/employees/imports', { method: 'POST', body: form })
}

/**
 * Approve or reject a pending batch. Approval applies the eligible changes in one transaction.
 * @param id - the batch.
 * @param decision - the reviewer's decision.
 * @param note - optional reason, kept with the batch.
 * @param revision - the version the reviewer has read.
 * @param skipInvalid - the reviewer explicitly chose to leave invalid rows out.
 * @returns the finalized batch summary.
 */
export const reviewBatch = (id: string, decision: 'approved' | 'rejected', note: string, revision: string, skipInvalid: boolean): Promise<ImportBatch> =>
  request(`api/employees/imports/${id}/review`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, note, revision, skip_invalid: skipInvalid }),
  })

/**
 * Correct one staged field in a pending batch.
 * @param id - the batch identifier.
 * @param revision - the pending version the reviewer read.
 * @param line - the source row number.
 * @param field - the import column's identifier.
 * @param value - the proposed text or an empty string to omit the change.
 * @returns confirmation that the correction was staged.
 */
export const editBatchRow = (id: string, revision: string, line: number, field: string, value: string): Promise<{ saved: true }> =>
  request(`api/employees/imports/${id}/rows/${line}/edit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, field, value }),
  })
