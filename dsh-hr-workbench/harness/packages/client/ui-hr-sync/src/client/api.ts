/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: the Feishu roster sync. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** A read can be in progress, waiting for confirmation, or in a final state. */
export type RunStatus = 'reading' | 'preview' | 'applied' | 'failed' | 'cancelled' | 'superseded' | 'expired'

/** One earlier read, as the history lists it. */
export interface RunSummary {
  readonly id: string
  readonly status: RunStatus
  /** `manual`, `check` (connection check only) or `scheduled`. */
  readonly kind: string
  readonly created_at: string
  readonly finished_at: string | null
  readonly message: string
}

/** What the sync does with one person from Feishu. */
export type RowAction = 'create' | 'link' | 'update' | 'unchanged'

/** One value that would change. */
export interface RunChange { readonly field: string; readonly label: string; readonly before: unknown; readonly after: unknown }

/** One person in a preview. */
export interface RunRow {
  readonly action: RowAction
  readonly source_user_id: string
  readonly number: string
  readonly name: string
  readonly changes: readonly RunChange[]
  /** The values read from Feishu, with any reviewer corrections applied; the fields a reviewer may correct. */
  readonly values?: Readonly<Record<string, unknown>>
  readonly details?: Readonly<Record<string, unknown>>
  /** Fields a reviewer corrected in this preview. */
  readonly edited?: readonly string[]
}

/** One read in full. `rows` is left out for an account that may not review. */
export interface Run extends RunSummary {
  readonly review_count?: number
  readonly counts?: Readonly<Record<RowAction, number>>
  readonly issues?: readonly { readonly number: string; readonly reason: string }[]
  readonly warnings?: Readonly<Record<string, unknown>>
  /** Numbers of linked employees Feishu did not return this time; their records are kept. */
  readonly missing?: readonly string[]
  readonly rows?: readonly RunRow[]
}

/** The sync settings and history. */
export interface SyncSettings {
  readonly revision: number
  readonly scope: 'pilot' | 'all'
  /** Open ID to work number, for the pilot scope; empty for accounts that may not manage access. */
  readonly pilot_employees: Readonly<Record<string, string>>
  readonly schedule_enabled: boolean
  readonly schedule_hour: number
  readonly max_auto_changes: number
  readonly configured: boolean
  readonly company: string
  readonly app_id: string
  readonly history: readonly RunSummary[]
}

/** What an administrator saves. */
export interface SettingsForm {
  readonly revision: number
  readonly scope: 'pilot' | 'all'
  readonly pilot_employees: Readonly<Record<string, string>>
  readonly confirm_all: boolean
  readonly schedule_enabled: boolean
  readonly schedule_hour: number
  readonly max_auto_changes: number
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.ok) return (response.status === 204 ? undefined : await response.json()) as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

const json = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

/**
 * Read a signed-in cloud review resource or submit a JSON command.
 * @param path - catalog or source-relative operation.
 * @param body - JSON command, omitted for a read.
 * @param signal - cancellation for reads.
 * @returns the service response.
 */
export function cloudReviewApi<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  return request('api/hr-documents/' + path, { ...(body ? json(body) : {}), ...(signal ? { signal } : {}) })
}

/** One confirmed batch and the outcome recorded for each submitted target, in submission order. */
export interface CloudBatchResult {
  readonly status: 'batch_running' | 'batch_done'
  readonly op: 'add' | 'edit' | 'delete' | 'mixed'
  readonly items: readonly {
    readonly label: string
    readonly op: 'add' | 'edit' | 'delete'
    readonly status: 'pending' | 'applied' | 'failed' | 'uncertain' | 'skipped'
    readonly reason: string | null
    readonly fields: readonly {
      readonly id: string
      readonly name: string
      readonly restricted: boolean
      readonly before: string | null
      readonly after: string | null
    }[]
  }[]
}

/** Read the settings and the latest reads. */
export const readSettings = (): Promise<SyncSettings> => request('api/roster/settings')

/**
 * Save the settings; a stale revision is refused.
 * @param form - the new settings.
 */
export const saveSettings = (form: SettingsForm): Promise<unknown> => request('api/roster/settings', json(form))

/** One page of the read history, newest first. */
export interface RunPage { readonly items: readonly RunSummary[]; readonly total: number }

/**
 * Read one page of the history.
 * @param page - 1-based page.
 * @param size - reads per page.
 */
export const readRuns = (page: number, size: number): Promise<RunPage> =>
  request(`api/roster/runs?${new URLSearchParams({ page: String(page), size: String(size) })}`)

/**
 * Delete one finished read from the history; employee records are not touched.
 * @param id - the run.
 */
export const deleteRun = (id: string): Promise<void> => request(`api/roster/runs/${id}/delete`, { method: 'POST' })

/**
 * Correct values of one person in a preview before it is written.
 * @param id - the run.
 * @param sourceUserId - the person's Feishu Open ID.
 * @param values - field to new value.
 * @returns the run with recomputed changes.
 */
export const correctRow = (id: string, sourceUserId: string, values: Readonly<Record<string, string>>): Promise<Run> =>
  request(`api/roster/runs/${id}/rows/${sourceUserId}`, json({ values }))

/**
 * Read Feishu without planning changes (`check`) or with a difference preview. The call waits for Feishu and can take a while.
 * @param check - whether to only check the connection.
 */
export const startRead = (check: boolean): Promise<Run> => request(check ? 'api/roster/check' : 'api/roster/previews', { method: 'POST' })

/**
 * Read one earlier run in full.
 * @param id - the run.
 */
export const readRun = (id: string): Promise<Run> => request(`api/roster/runs/${id}`)

/**
 * Write a previewed run into the employee records.
 * @param id - the run.
 */
export const confirmRun = (id: string): Promise<Run> => request(`api/roster/runs/${id}/confirm`, json({ confirmed: true }))

/** A stored comparison between the local employee record and a Feishu field. */
export interface FieldReview {
  readonly id: string
  readonly number: string
  readonly name: string
  readonly field: string
  readonly local: string
  readonly feishu: string
  readonly baseline: string | null
  readonly status: 'pending' | 'feishu' | 'local' | 'superseded'
  readonly observed_at: string
  readonly decided_at: string | null
  readonly decided_by: string | null
  readonly deferred_at: string | null
  readonly deferred_by: string | null
}

/** One page of the field review queue or its history. */
export interface FieldReviewPage {
  readonly items: readonly FieldReview[]
  readonly total: number
  readonly page: number
  readonly page_size: number
}

/** Actions a reviewer may take on a pending comparison. */
export type FieldDecision = 'feishu' | 'local' | 'defer'

/**
 * Read one page of pending or completed field reviews.
 * @param pending - whether to list actionable comparisons.
 * @param page - the 1-based page number.
 * @param query - an employee name, work number or field.
 * @returns the comparisons visible to the current actor.
 */
export const readFieldReviews = (pending: boolean, page: number, query: string): Promise<FieldReviewPage> =>
  request(`api/roster/reviews?pending=${pending}&page=${page}&q=${encodeURIComponent(query)}`)

/**
 * Decide a field comparison against its latest pair of values.
 * @param id - the saved comparison.
 * @param decision - adopt, keep, or defer.
 * @returns confirmation that the decision was saved.
 */
export const decideFieldReview = (id: string, decision: FieldDecision): Promise<{ saved: true }> =>
  request(`api/roster/reviews/${id}/decision`, json({ decision }))

/**
 * Drop a previewed run; no record changes.
 * @param id - the run.
 */
export const cancelRun = (id: string): Promise<void> => request(`api/roster/runs/${id}/cancel`, { method: 'POST' })

/** Cloud document source configured for this deployment. */
export type CloudKind = string

/** Values displayed after the service normalizes provider data. */
export type CloudValue = string | number | boolean | null

/** A configured recruitment view and its optional Feishu link. */
export interface CloudView {
  readonly id: string
  readonly label: string
  readonly url: string | null
}

/** Display field on a selected Base table. */
export interface CloudColumn { readonly id: string; readonly label: string }

/** One local association, including verified Feishu source metadata. */
export interface CloudLink {
  readonly document_group: string
  readonly id: string
  readonly can_preview: boolean
  readonly table_title: string
  readonly revision: number
  readonly label: string
  readonly source_type: 'bitable' | 'docx' | 'doc' | 'sheet' | 'file'
  readonly source_title: string
  readonly source_url: string
  readonly url: string
  readonly table_id: string
  readonly views: readonly CloudView[]
  readonly columns: readonly CloudColumn[]
  readonly synced_at: string | null
  readonly ledger_intake: boolean
  readonly candidate_linking: boolean
}

/** Table and field choices received from the application identity. */
export interface CloudInspection {
  readonly source_url: string
  readonly source_type: CloudLink['source_type']
  readonly source_title: string
  readonly table_id: string
  readonly tables: readonly { id: string; label: string }[]
  readonly columns: readonly CloudColumn[]
  readonly views: readonly { id: string; label: string }[]
}

/** A verified target and the fields the operator selected for display. */
export interface CloudTarget { url: string; table_id: string | null; columns: readonly { id: string }[] }

/** A source page and the provider cursor for the next page. */
export interface CloudPage {
  readonly synced_at: string
  readonly columns: readonly CloudColumn[]
  readonly items: readonly CloudRow[]
  readonly next: string | null
}

/** One cloud row and its locally confirmed employee link, when applicable. */
export interface CloudRow {
  readonly id: string
  readonly cells: Readonly<Record<string, CloudValue>>
  readonly can_link?: boolean
  readonly link?: { number: string; revision: number } | null
}

/**
 * Read whether any cloud document views are configured for the signed-in account.
 * @param signal - cancellation when leaving the sync page.
 * @returns linked sources and the account's association and review permissions.
 */
export const readCloudSources = (signal: AbortSignal): Promise<{
  sources: readonly CloudKind[]
  ledger_intake: boolean
  recruitment_views?: readonly CloudView[]
  links: readonly CloudLink[]
  configured: boolean
  can_manage: boolean
  can_review: boolean
}> =>
  request('api/hr-documents', { signal })

/**
 * Resolve a Feishu link and inspect its metadata before saving.
 * @param url - Feishu document link.
 * @param tableId - selected table or the URL default.
 * @returns source metadata without record contents.
 */
export const inspectCloud = (url: string, tableId: string | null): Promise<CloudInspection> =>
  request('api/hr-documents/inspect', json({ url, table_id: tableId }))

/**
 * Persist a local Feishu association at the displayed revision.
 * @param draftId - stable id for creating a new link.
 * @param link - existing association when editing.
 * @param label - local display name.
 * @param target - verified source settings, omitted for renames.
 * @returns the saved id.
 */
export const saveCloud = (draftId: string, link: CloudLink | null, label: string, target: CloudTarget | null): Promise<{ id: string }> =>
  link ? request(`api/hr-documents/links/${link.id}/edit`, json({ revision: link.revision, label, target }))
    : request('api/hr-documents/links', json({ id: draftId, label, target }))

/**
 * Remove an association or refresh the source metadata.
 * @param link - association and revision.
 * @param operation - local removal or read-only refresh.
 */
export const changeCloud = (link: CloudLink, operation: 'remove' | 'refresh'): Promise<{ id: string }> =>
  request(`api/hr-documents/links/${link.id}/${operation}`, json({ revision: link.revision }))

/**
 * Submit the selected page's mapped ordinary fields for existing import review.
 * @param cursor - the current page cursor, or null for the first page.
 * @returns the pending batch identity if fields changed.
 */
export const prepareLedgerImport = (cursor: string | null): Promise<{ batch_id: string | null; changes: number }> =>
  request('api/hr-documents/employee-ledger/prepare-import', json({ cursor }))

/**
 * Read a page from a configured view.
 * @param kind - the source.
 * @param cursor - provider cursor, or null for the first page.
 * @param signal - cancellation when changing pages.
 * @param viewId - configured recruitment view, or the source default when omitted.
 * @returns normalized values for the associated fields.
 */
export function readCloudPage(kind: CloudKind, cursor: string | null, signal: AbortSignal, viewId?: string): Promise<CloudPage> {
  const query = new URLSearchParams()
  if (cursor) query.set('cursor', cursor)
  if (viewId) query.set('view_id', viewId)
  return request(`api/hr-documents/${kind}/records${query.size ? `?${query}` : ''}`, { signal })
}

/**
 * Resolve the typed employee number for visual confirmation.
 * @param number - the existing employee's number.
 * @returns the exact match.
 */
export const lookupCandidateEmployee = (number: string): Promise<{ name: string; number: string }> =>
  request(`api/hr-documents/recruitment/employee?${new URLSearchParams({ number })}`)

/**
 * Confirm an eligible applicant's association with a reviewed employee.
 * @param row - displayed applicant and link revision.
 * @param number - the confirmed employee number.
 */
export async function saveCandidateLink(row: CloudRow, number: string): Promise<void> {
  await request(`api/hr-documents/recruitment/records/${row.id}/link`, json({ number, revision: row.link?.revision ?? 0 }))
}
