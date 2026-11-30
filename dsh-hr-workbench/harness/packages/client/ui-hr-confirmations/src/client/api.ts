/** Same-origin access to the pending center's three sources through the Harness proxy mounted at `/hr-archive/`. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.status === 204) return undefined as T
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

const json = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

/** Business group of a conversation review; it decides whether cards may be confirmed together. */
export type ReviewGroup = 'contract' | 'deletion' | 'employee' | 'attendance' | 'tasks' | 'documents' | 'cloud'

/** One open, expired or invalidated conversation review. */
export interface PendingReview {
  readonly id: string
  readonly session_id: string
  /** The conversation turn that first proposed the change. */
  readonly turn: number
  readonly kind: 'tasks' | 'onboarding' | 'contract_template' | 'maintenance' | 'cloud' | 'document' | 'word_archive' | 'attendance_week'
  readonly operation: string | null
  readonly group: ReviewGroup
  readonly status: 'pending' | 'expired' | 'stale'
  /** Unix seconds. */
  readonly expires_at: number
  readonly version: number
  readonly summary: string
  readonly batchable: boolean
  readonly can_recheck: boolean
  readonly recheck_of: string | null
}

/** The caller's conversation reviews and the service clock. */
export interface PendingReviews {
  readonly items: readonly PendingReview[]
  /** Service time in Unix seconds when the list was read. */
  readonly now: number
  readonly recheck: {
    readonly items: readonly PendingReview[]
    readonly total: number
    readonly page: number
    readonly page_size: number
    readonly canDismiss: boolean
  }
}

/** One pending roster field review of an employee's status or last day. */
export interface StatusReview {
  readonly id: string
  readonly field: string
  readonly number: string
  readonly name: string
  readonly local: string
  readonly feishu: string
  readonly observed_at: string
  readonly deferred_at: string | null
  readonly deferred_by: string | null
}

/** A page of roster status reviews with the count of other pending field reviews. */
export interface StatusReviews {
  readonly items: readonly StatusReview[]
  readonly total: number
  readonly other_pending: number
}

/** An open Feishu import or an unsettled write in a linked document. */
export interface CloudPending {
  readonly id: string
  readonly link_id: string
  readonly unit: string
  readonly direction: 'in' | 'out'
  readonly status: 'pending' | 'uncertain'
  readonly created_at: string
  readonly submitted_by: string | null
  readonly title: string
}

/** Roster fields that change an employee's employment status. */
export const STATUS_FIELDS = ['status', 'last_day'] as const

/**
 * Read open cards and one page of cards awaiting recheck across the caller's sessions.
 * @param page - the requested recovery page, starting at one.
 * @returns the open cards, recovery page and service clock.
 */
export async function readPendingReviews(page: number): Promise<PendingReviews> {
  type QueueReply = Omit<PendingReviews, 'recheck'> & { readonly recheck?: Omit<PendingReviews['recheck'], 'canDismiss'> }
  const result = await request<QueueReply>(`api/workbench/ai/reviews/pending?recheck_page=${page}`)
  if (!Array.isArray(result?.items) || !Number.isFinite(result.now)) {
    throw new HrApiError(502, '审核中心接口未返回有效列表')
  }
  if (result.recheck !== undefined) {
    const recovery = result.recheck
    if (!Array.isArray(recovery?.items) || !Number.isInteger(recovery.total) || recovery.total < 0
      || !Number.isInteger(recovery.page) || recovery.page < 1 || !Number.isInteger(recovery.page_size) || recovery.page_size < 1) {
      throw new HrApiError(502, '审核中心接口未返回有效分页')
    }
    return { ...result, recheck: { ...recovery, canDismiss: true } }
  }

  // Hosts started before queue pagination still return both categories in items.
  const rechecks = result.items.filter(review => review.status !== 'pending')
  const pageSize = 10
  const current = Math.min(page, Math.max(1, Math.ceil(rechecks.length / pageSize)))
  return { ...result, items: result.items.filter(review => review.status === 'pending'), recheck: {
    items: rechecks.slice((current - 1) * pageSize, current * pageSize), total: rechecks.length, page: current,
    page_size: pageSize, canDismiss: false,
  } }
}

/** Pending roster reviews of employment status and last day, oldest decisions first after deferred ones. */
export const readStatusReviews = (signal?: AbortSignal): Promise<StatusReviews> =>
  request(`api/roster/reviews?pending=true&size=100&fields=${STATUS_FIELDS.join(',')}`, signal ? { signal } : {})

/** Open Feishu document reviews the caller may act on. */
export const readCloudPending = (signal?: AbortSignal): Promise<{ readonly items: readonly CloudPending[] }> =>
  request('api/hr-documents/reviews/pending', signal ? { signal } : {})

/** Rebuild an expired or invalidated card from its original request. */
export const recheckReview = (review: PendingReview): Promise<{ readonly id: string; readonly session_id: string }> =>
  request('api/workbench/ai/review/recheck', json({ session_id: review.session_id, id: review.id }))

/**
 * Remove one page selection from the recheck queue atomically.
 * @param reviews - the selected cards, each addressed by its session and card id.
 * @returns the ids removed from the queue, including cards removed on a prior retry.
 */
export const dismissRechecks = (reviews: readonly PendingReview[]): Promise<{ readonly dismissed: readonly string[] }> =>
  request('api/workbench/ai/reviews/dismiss', json({ cards: reviews.map(({ session_id, id }) => ({ session_id, id })) }))

/** Confirm one card at the version listed; maintenance cards carry the reviewer's acknowledgement from the summary. */
export const confirmReview = (review: PendingReview): Promise<{ readonly status: string }> =>
  request('api/workbench/ai/review', json({
    session_id: review.session_id, id: review.id, verb: 'confirm', version: review.version,
    ...(review.kind === 'maintenance' ? { acknowledged: true } : {}),
  }))

/** Decide one roster status review; the service reads Feishu again before applying it. */
export const decideStatus = (id: string, decision: 'feishu' | 'local' | 'defer'): Promise<{ readonly saved: boolean }> =>
  request(`api/roster/reviews/${encodeURIComponent(id)}/decision`, json({ decision }))
