/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: the session only. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One signed-in or selectable account and the abilities the service grants it. */
export interface HrAccount {
  readonly id: string
  readonly name: string
  readonly view_sensitive?: boolean
  readonly maintain_templates?: boolean
  readonly review_employee_imports?: boolean
  readonly export_sensitive?: boolean
  readonly manage_access?: boolean
  readonly manage_sync?: boolean
  /** May read the attendance month table. */
  readonly view_attendance?: boolean
  /** May register, clear, batch-register and export attendance. */
  readonly manage_attendance?: boolean
}

/** The session answer: whether the service exists, how it authenticates, and who is signed in. */
export interface HrSession {
  readonly available: boolean
  readonly auth_mode?: 'mock' | 'feishu'
  /** Whether the Harness host offers the two Feishu authorization entries. */
  readonly feishu_quick_login?: boolean
  readonly feishu_document_reauth_required?: boolean
  readonly accounts?: readonly HrAccount[]
  readonly actor?: HrAccount | null
  readonly access_check_seconds?: number | null
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.status === 204) return undefined as T
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/** Read who is signed in and which accounts can be chosen. */
export const readSession = (): Promise<HrSession> => request('api/workbench/session')

/** Download and optional entry fields for an employee's Word draft. */
export interface HrWordArchiveDraft {
  readonly name: string
  readonly employee: string
  readonly category: string
  readonly download_href: string
  readonly fields: readonly { readonly key: string; readonly label: string; readonly sensitive: boolean; readonly format: 'date' | 'text' | 'amount' }[]
}

/** Receipt for the employee material saved from a Word draft. */
export interface HrWordArchiveReceipt {
  readonly name: string
  readonly category: string
  readonly href: string
  readonly employee_href: string
  readonly duplicate: boolean
  readonly preview_href?: string
}

/** An editable Word file shown on the originating conversation card. */
export interface HrGeneratedWord {
  readonly id: string
  readonly name: string
  readonly href: string
  readonly preview_href: string
  readonly can_archive: boolean
  readonly saved?: HrWordArchiveReceipt | null
}

/** The exact document awaiting a user's archive decision. */
export interface HrWordArchivePreview {
  readonly id: string
  readonly draft_id: string
  readonly employee: string
  readonly category: string
  readonly name: string
  readonly preview_href: string
}

/**
 * Load the save action for a Word draft associated with an employee.
 * @param id - Draft identifier from the conversation.
 * @param signal - Cancellation when leaving the page.
 * @returns Available optional fields and the destination employee.
 */
export function readWordArchive(id: string, signal: AbortSignal): Promise<HrWordArchiveDraft> {
  return request(`api/workbench/word-drafts/${id}/archive`, { signal })
}

/**
 * Prepare a save preview for an existing draft or a completed version.
 * @param preview - The document shown in the current review.
 * @param version - The current review version.
 * @param values - Optional missing fields entered in the page.
 * @param file - Optional Word file edited outside the workbench.
 * @returns The review with a private document link.
 */
export function prepareWordArchive(
  preview: HrWordArchivePreview, version: number, values: Readonly<Record<string, string>>, file?: File,
): Promise<HrWordArchivePreview> {
  const body = new FormData()
  body.set('values', JSON.stringify(values))
  body.set('preview_id', preview.id)
  body.set('version', String(version))
  if (file) body.set('file', file)
  return request(`api/workbench/word-drafts/${preview.draft_id}/archive`, { method: 'POST', body })
}

/**
 * Remove an archived conversation from the signed-in user's Workbench.
 * @param sessionId - captured archived Session identity.
 * @returns resolution when its Workbench membership is durably removed.
 */
export function removeArchivedSession(sessionId: string): Promise<void> {
  const query = new URLSearchParams({ sessionId })
  return request('api/workbench/ai/archived-session?' + query, { method: 'DELETE' })
}

/**
 * Choose a mock account; the service answers with a session cookie.
 * @param account - id of the account.
 */
export const chooseAccount = (account: string): Promise<unknown> => request('api/workbench/session', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account }),
})

/**
 * Build the address for a full navigation to Feishu and retain an open batch destination in this tab.
 * @param method - Scan requests explicit provider confirmation. Quick uses Feishu's default flow.
 * @param options - Device persistence and explicit same-account reauthorization.
 * @returns The workbench login URL.
 */
export function feishuLoginUrl(method: 'scan' | 'quick' = 'quick', options: { remember?: boolean; reauthorize?: boolean } = {}): string {
  const url = new URL('hr-archive/api/workbench/auth/feishu/login', document.baseURI)
  if (method === 'scan') url.searchParams.set('mode', 'scan')
  if (options.remember) url.searchParams.set('remember', '1')
  if (options.reauthorize) url.searchParams.set('reauthorize', '1')
  else rememberCloudBatchLanding()
  return url.href
}

const cloudBatchReturn = 'hr-workbench.cloud-batch-return'

function rememberCloudBatchLanding(): void {
  const params = new URLSearchParams(location.search)
  const cloud = params.get('cloud')
  const batch = params.get('cloudBatch')
  if (cloud && batch && cloud.length <= 128 && batch.length === 36) {
    sessionStorage.setItem(cloudBatchReturn, new URLSearchParams({ cloud, cloudBatch: batch }).toString())
  } else sessionStorage.removeItem(cloudBatchReturn)
}

/** Restore the batch destination after sign-in returns to the workbench landing page.
 * @param params - The current page query used for workbench navigation.
 */
export function restoreCloudBatchLanding(params: URLSearchParams): void {
  const saved = sessionStorage.getItem(cloudBatchReturn)
  if (!saved || params.get('panel') !== 'hr-workbench') return
  sessionStorage.removeItem(cloudBatchReturn)
  if (params.has('cloud')) return
  const url = new URL(location.href)
  for (const [key, value] of new URLSearchParams(saved)) {
    if (key === 'cloud' || key === 'cloudBatch') {
      params.set(key, value)
      url.searchParams.set(key, value)
    }
  }
  history.replaceState(history.state, '', url)
}

/** Extend a remembered session after foreground activity. */
export const recordFeishuActivity = (): Promise<void> => request('api/workbench/auth/feishu/activity', { method: 'POST' })

/** End the Feishu session on the service; its answer also deletes the cookie. */
export const signOutFeishu = (): Promise<void> => request('api/workbench/auth/feishu/logout', { method: 'POST' })

/** Private values displayed in the onboarding card. */
export type HrContractKey = 'number' | 'name' | 'company' | 'department' | 'job' | 'hire_date' | 'contract_start' | 'contract_end' | 'salary'
  | 'identity_number' | 'mobile' | 'home_address' | 'personal_email'

/** The current onboarding draft and status of its protected Word preview. */
export interface HrContractDraft {
  readonly existing: boolean
  readonly template: { readonly id: string; readonly title: string; readonly version: number }
  readonly fields: readonly { readonly key: HrContractKey
    readonly value: string
    readonly before: string
    readonly source: 'archive' | 'request' | 'policy' | 'reviewer'
    readonly locked: boolean
    readonly required: boolean }[]
  readonly files: readonly string[]
  readonly required_files: readonly string[]
  readonly ready: boolean
}

/** Public source labels shown to the current template reviewer. */
export type HrTemplateSource = 'upload' | 'document' | 'template'

/** Each original paragraph is addressed by its Word part and position. */
export interface HrTemplateParagraph {
  readonly id: number
  readonly part: string
  readonly index: number
  readonly text: string
  readonly cell?: { readonly table: number; readonly row: number; readonly column: number }
}

/** One proposed field at a specific position in the selected original. */
export interface HrTemplateCandidate {
  readonly id: number
  readonly paragraph: number
  readonly field: string
  readonly text: string
  readonly source: 'rule' | 'assistant'
}

/** User decisions about the exact positions in a template review. */
export interface HrTemplateDecisions {
  readonly choices: readonly { readonly id: number
    readonly mode: 'field' | 'fixed' | 'remove'
    readonly field?: string
    readonly required?: boolean
    readonly sensitive?: boolean }[]
  readonly manual: readonly { readonly paragraph: number
    readonly text: string
    readonly field: string
    readonly required?: boolean
    readonly sensitive?: boolean }[]
  readonly approve_images: boolean
}

/** Transformed Word metadata. The bytes are available through the versioned download. */
export interface HrTemplateDraft {
  readonly title?: string
  readonly usage?: string
  readonly source?: { readonly kind: HrTemplateSource; readonly name: string }
  readonly publish_version?: number
  readonly variables?: Readonly<Record<string, number>>
  readonly missing?: readonly string[]
  readonly required?: readonly string[]
  readonly regions?: readonly ('body' | 'header' | 'footer' | 'notes')[]
  readonly cleaned?: Readonly<Record<string, number>>
  readonly hints?: { readonly category?: string; readonly usage?: string }
  readonly category?: string
  readonly paragraphs?: readonly HrTemplateParagraph[]
  readonly candidates?: readonly HrTemplateCandidate[]
  readonly image_count?: number
  readonly model_status?: 'complete' | 'off' | 'unavailable'
  readonly ready?: boolean
  readonly decisions?: HrTemplateDecisions
  readonly version_change?: { readonly from_version: number
    readonly edits: readonly { readonly previous: string; readonly replacement: string }[] }
}

/** DOCX source and target details submitted to the protected review. */
export type HrTemplateForm = { readonly title: string
  readonly usage: string
  readonly file?: { readonly name: string; readonly data: string }
  readonly source_ref?: string
  readonly category?: string }

/** One protected Word preview and the source of each displayed field. */
export interface HrDocumentDraft {
  readonly title: string
  readonly template_version: number
  readonly subject: 'employee' | 'candidate'
  readonly employee_name: string | null
  readonly subject_name: string
  readonly has_images: boolean
  readonly include_images: boolean
  readonly preview: readonly string[]
  readonly sha256: string
  readonly missing: readonly string[]
  readonly fields: readonly { readonly key: string
    readonly label: string
    readonly format: 'text' | 'date' | 'amount'
    readonly sensitive: boolean
    readonly required: boolean
    readonly locked: boolean
    readonly value: string
    readonly filled: boolean
    readonly value_source: 'archive' | 'conversation' | 'manual' | 'derived' }[]
}

/** Workbench operations whose reviewed effect is shown in a conversation bubble. */
export type HrMaintenanceOperation = 'employee_edit' | 'file_void' | 'file_restore' | 'task_add' | 'task_edit' | 'task_complete' | 'task_reopen' | 'task_delete'
  | 'attendance_add' | 'attendance_edit' | 'attendance_clear'

/** One exact maintenance proposal, with available edits to its reviewed values. */
export interface HrMaintenanceDraft {
  readonly operation: HrMaintenanceOperation
  readonly title: string
  readonly employee: string | null
  readonly category: string | null
  readonly changes: readonly {
    readonly key: 'workplace_seat' | 'extension' | 'job_level' | 'status' | 'reason' | 'title' | 'due_date' | 'due_time' | 'owner'
      | 'attendance_late' | 'attendance_early'
    readonly before: string | null
    readonly after: string | null
    readonly edit: 'value' | 'reason' | 'new_title' | 'due_date' | 'due_time' | null
  }[]
}

/** A linked Feishu change and the independently observed notification result. */
export interface HrCloudDraft {
  readonly title: string
  readonly operation: 'add' | 'edit' | 'delete'
  readonly source_href: string
  readonly record: string | null
  readonly changes: readonly { readonly label: string
    readonly before: string | boolean | number | null
    readonly after: string | boolean | number | null }[]
  readonly hidden_fields?: number
  readonly workbench_href?: string
  readonly audit_href?: string
  readonly notification?: 'none' | 'sending' | 'sent' | 'failed' | 'unknown'
}

/** One durable review and the exact change presented to its reviewer. */
export interface HrReview {
  readonly id: string
  readonly version: number
  readonly expires_at: number
  readonly actor_name: string
  readonly status: 'pending' | 'applied' | 'cancelled' | 'expired' | 'stale' | 'executing' | 'uncertain' | 'failed'
  readonly reason: 'authority' | 'target' | 'version' | 'template' | 'source' | 'conflict' | null
  readonly detail?: string
  readonly kind?: 'onboarding' | 'contract_template' | 'maintenance' | 'cloud' | 'document' | 'word_archive' | 'attendance_week'
  readonly attendance_week?: HrAttendanceWeekDraft
  readonly contract?: HrContractDraft
  readonly template_draft?: HrTemplateDraft
  readonly maintenance_draft?: HrMaintenanceDraft
  readonly cloud_draft?: HrCloudDraft
  readonly document?: HrDocumentDraft
  readonly document_batch?: readonly HrDocumentDraft[]
  readonly word_archive?: HrWordArchivePreview | null
  readonly word_documents?: readonly HrGeneratedWord[]
  readonly word_archive_receipt?: HrWordArchiveReceipt
  readonly items: readonly { readonly id: string; readonly title: string; readonly revision: number
    readonly task_context?: { readonly owner_id: string; readonly employee: { readonly name: string; readonly number: string } | null }
  }[]
  readonly receipt: { readonly count: number
    readonly executed_by: string
    readonly executed_at: string
    readonly workbench_href: string
    readonly audit_href: string
    readonly signature?: 'pending_signature'
    readonly documents?: readonly { readonly name: string; readonly href: string }[]
    readonly document_expires_at?: number | null
    readonly publication?: { readonly title: string
      readonly version: number
      readonly source_kind: HrTemplateSource
      readonly mode?: 'version' | 'recognition' }
    readonly maintenance?: { readonly operation: HrMaintenanceOperation; readonly title: string }
    readonly attendance_week?: { readonly start: string; readonly end: string; readonly changes: Readonly<Record<string, number>> }
    readonly feishu?: { readonly status: 'linked' | 'manual_upload' | 'awaiting_check' | 'other_source' | 'unconfigured'
      readonly checked_at?: string } } | null
  /** The card that replaced this one after a recheck from the pending center. */
  readonly rechecked_by?: string | null
}

/** Attendance statuses a weekly card can store. */
export type HrAttendanceStatus = 'present' | 'personal_leave' | 'sick_leave' | 'business_trip' | 'rest' | 'absent'

/** A day's stored or chosen values. */
export interface HrAttendanceValues {
  readonly status: HrAttendanceStatus | null
  readonly late: boolean
  readonly early_leave: boolean
}

/** One day listed on a weekly attendance card. */
export interface HrAttendanceWeekRow {
  /** `${employee_id}:${date}`. */
  readonly key: string
  readonly section: 'abnormal' | 'missing'
  readonly number: string
  readonly name: string
  readonly department: string
  readonly date: string
  readonly current: HrAttendanceValues
  /** Null leaves an unregistered day as it is. */
  readonly target: HrAttendanceValues | null
  readonly selected: boolean
  /** Changed by someone else after the card was built; refreshed to the latest value and left unselected. */
  readonly conflict: boolean
  readonly has_note: boolean
  readonly updated_by: string | null
}

/** A weekly attendance card: the period, its listed days and the stated changes that could not be placed. */
export interface HrAttendanceWeekDraft {
  readonly start: string
  readonly end: string
  readonly department: string | null
  readonly counts: { readonly employees: number; readonly abnormal: number; readonly missing: number }
  readonly ignored: readonly HrWeekIgnored[]
  readonly rows: readonly HrAttendanceWeekRow[]
}

/** A change stated in the conversation that could not be placed on a listed day, and why. */
export interface HrWeekIgnored {
  readonly employee_number: string
  readonly work_date: string
  readonly status: string
  readonly reason: string
}

/** The reviewer's choice for one listed day. */
export interface HrWeekRowChoice {
  readonly key: string
  readonly status: HrAttendanceStatus | null
  readonly late: boolean
  readonly early_leave: boolean
  readonly selected: boolean
}

/** One open, expired or invalidated conversation review listed in the pending center. */
export interface HrPendingReview {
  readonly id: string
  readonly session_id: string
  /** The conversation turn that first proposed the change, also for a rechecked card. */
  readonly turn: number
  readonly kind: 'tasks' | 'onboarding' | 'contract_template' | 'maintenance' | 'cloud' | 'document' | 'word_archive' | 'attendance_week'
  readonly operation: string | null
  readonly group: 'contract' | 'deletion' | 'employee' | 'attendance' | 'tasks' | 'documents' | 'cloud'
  readonly status: 'pending' | 'expired' | 'stale'
  readonly expires_at: number
  readonly version: number
  readonly summary: string
  /** Pending and in a group whose cards may be confirmed together. */
  readonly batchable: boolean
  readonly can_recheck: boolean
  readonly recheck_of: string | null
}

/** The caller's pending center list with the server clock used for countdowns. */
export interface HrPendingReviews {
  readonly items: readonly HrPendingReview[]
  readonly now: number
  readonly recheck_seconds: number
}

/**
 * Read the caller's open conversation reviews across sessions, and the ones that can still be rechecked.
 * @param signal - Cancellation when leaving the page.
 * @returns Cards of sessions in the caller's workspace.
 */
export function readPendingReviews(signal?: AbortSignal): Promise<HrPendingReviews> {
  return request('api/workbench/ai/reviews/pending', signal === undefined ? {} : { signal })
}

/**
 * Replace an expired or invalidated card with a new one built from the same request and current data.
 * @param sessionId - Session of the original card.
 * @param id - The original card.
 * @returns The new card in the same session.
 */
export function recheckHrReview(sessionId: string, id: string): Promise<{ readonly id: string; readonly session_id: string }> {
  return request('api/workbench/ai/review/recheck', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: sessionId, id }),
  })
}

/** A review operation submitted from its original Harness conversation. */
export type HrReviewAction =
  | { readonly verb: 'read' }
  | { readonly verb: 'select_word'; readonly version: number; readonly word_draft_id: string }
  | { readonly verb: 'confirm' | 'cancel' | 'retry_notification'; readonly version: number }
  | { readonly verb: 'revise'; readonly version: number; readonly selection: readonly string[] }
  | { readonly verb: 'revise'
    readonly version: number
    readonly contract: { readonly fields: Readonly<Record<string, string>>
      readonly files?: readonly { readonly name: string; readonly data: string }[] } }
  | { readonly verb: 'revise'; readonly version: number; readonly template_form: HrTemplateForm }
  | { readonly verb: 'revise'; readonly version: number; readonly template_decisions: HrTemplateDecisions }
  | { readonly verb: 'document_form'
    readonly version: number
    readonly document_form: { readonly values: Readonly<Record<string, string>>
      readonly include_images: boolean
      readonly subject_name?: string
      readonly index?: number } }
  | { readonly verb: 'revise'; readonly version: number; readonly maintenance_form: { readonly changes: Readonly<Record<string, string>> } }
  | { readonly verb: 'confirm'; readonly version: number; readonly acknowledged: true }
  | { readonly verb: 'revise'; readonly version: number; readonly week_form: { readonly rows: readonly HrWeekRowChoice[] } }

/**
 * Encode one local file for a protected review request.
 * @param file - Browser file explicitly selected by the reviewer.
 * @returns Its original filename and Base64 bytes.
 */
export async function encodeHrReviewFile(file: File): Promise<{ name: string; data: string }> {
  const reader = new FileReader()
  const result = await new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  return { name: file.name, data: result.slice(result.indexOf(',') + 1) }
}

/**
 * Load a Workbench review or apply one explicit user decision.
 * @param sessionId - the original Harness Session.
 * @param id - the Workbench review reference published by the Session.
 * @param action - read or the exact versioned action.
 * @param signal - cancellation for the browser request.
 * @returns current authoritative review state.
 */
export function actOnHrReview(sessionId: string, id: string, action: HrReviewAction, signal?: AbortSignal): Promise<HrReview> {
  return request('api/workbench/ai/review', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, id, ...action }),
    ...(signal === undefined ? {} : { signal }),
  })
}

/**
 * Download the exact authorized Word preview for the card version.
 * @param sessionId - Original Harness Session.
 * @param id - Workbench review reference.
 * @param version - Card version shown to the reviewer.
 * @param standalone - Whether the card belongs to the template library.
 * @param index - Zero-based Word position when the review contains multiple documents.
 * @returns Editable document bytes.
 */
export async function readHrContractWord(
  sessionId: string, id: string, version: number, standalone = false, index?: number,
): Promise<Blob> {
  const path = standalone ? 'hr-archive/api/workbench/templates/recognition/act' : 'hr-archive/api/workbench/ai/review'
  const response = await fetch(new URL(path, document.baseURI), {
    credentials: 'same-origin', method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, id, verb: 'word', version, word_index: index }),
  })
  if (response.ok) return response.blob()
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/** An independent recognition review opened from the template catalog. */
export interface HrLibraryRecognition { readonly session_id: string; readonly review: HrReview }

/**
 * Open a review of a template from the catalog.
 * @param id - Current template identifier.
 * @param signal - Cancellation when leaving the screen.
 * @returns The private review and its session identifier.
 */
export function openLibraryRecognition(id: string, signal: AbortSignal): Promise<HrLibraryRecognition> {
  return request(`api/workbench/templates/${encodeURIComponent(id)}/recognition`, { method: 'POST', signal })
}

/**
 * Apply a versioned action to a review opened from the catalog.
 * @param sessionId - Independent review session in the template library.
 * @param id - Review identifier.
 * @param action - Versioned user action.
 * @returns The authoritative review after the action.
 */
export function actOnLibraryRecognition(sessionId: string, id: string, action: HrReviewAction): Promise<HrReview> {
  return request('api/workbench/templates/recognition/act', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, id, ...action }),
  })
}

/** Roles stored for the active Feishu app. */
export type AccessRole = 'staff' | 'reviewer' | 'admin'

/** An access entry and the revision that a save must match. */
export interface AccessAccount {
  readonly open_id: string
  readonly actor_id: string
  readonly name: string
  readonly role: AccessRole
  readonly revision: number
  readonly owner?: boolean
  readonly department_hr?: boolean
}

/** The account list and whether this deployment has an approved directory scope. */
export interface AccessList {
  readonly items: readonly AccessAccount[]
  readonly directory_configured?: boolean
  readonly department_roles_ready?: boolean
  readonly separate_role_managers?: boolean
}

/** A Feishu member from a department approved for account selection. */
export interface AccessCandidate {
  readonly open_id: string
  readonly name: string
  readonly departments: readonly string[]
}

/**
 * Read entries available to the administrator.
 * @param signal - cancellation when leaving the page.
 * @returns accounts with local business roles.
 */
export function readAccess(signal: AbortSignal): Promise<AccessList> {
  return request('api/workbench/access', { signal })
}

/**
 * Search the approved Feishu departments by member name.
 * @param name - all or part of a member name.
 * @param signal - cancellation when closing the picker.
 * @returns matching candidates for business role assignment.
 */
export async function searchAccessCandidates(name: string, signal: AbortSignal): Promise<readonly AccessCandidate[]> {
  const query = new URLSearchParams({ q: name })
  return (await request<{ items: AccessCandidate[] }>(`api/workbench/access/candidates?${query}`, { signal })).items
}

/**
 * Save a business role and revoke the affected user's active sessions.
 * @param account - the draft and original revision.
 */
export async function saveAccess(account: AccessAccount): Promise<void> {
  await request('api/workbench/access', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(account),
  })
}
