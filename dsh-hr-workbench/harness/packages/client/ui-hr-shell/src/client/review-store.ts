/** Keep review previews and receipts in the current Workbench login's browser memory. */
import { defineStore } from '@deepseek-ai/dsh-client-store'
import { actOnHrReview, HrApiError, type HrReview, type HrReviewAction } from './api.ts'

/** A preview or receipt with the status of its most recent request. */
export interface ReviewEntry {
  readonly review?: HrReview | undefined
  readonly busy?: boolean | undefined
  readonly failure?: 'reviewDenied' | 'reviewUnknown'
  readonly invalid?: string
}

/** Review cards of the current login, keyed by `${sessionId}:${id}`. */
export interface ReviewState {
  epoch: number | undefined
  cards: Record<string, ReviewEntry | undefined>
}

/**
 * Declare the Workbench review store shared across conversation mounts.
 * @returns The in-memory store handle.
 */
export function createHrReviewStore() {
  return defineStore({
    init: (): ReviewState => ({ epoch: undefined, cards: {} }),
    actions: {
      reset(state, epoch: number | undefined) {
        state.epoch = epoch
        state.cards = {}
      },
      put(state, key: string, entry: ReviewEntry) {
        state.cards[key] = entry
      },
    },
  })
}

/**
 * Own review requests across view switches and discard responses from a previous login or superseded read.
 * @param instance - The registration's shared review store instance.
 * @returns The review request and login lifecycle commands.
 */
export function bindHrReviews(instance: ReturnType<ReturnType<typeof createHrReviewStore>['create']>) {
  const { actions, getSnapshot } = instance
  const active = new Map<string, { read: boolean; controller: AbortController }>()
  const deadlines = new Map<string, number>()

  function setEpoch(epoch: number | undefined): void {
    if (getSnapshot().epoch === epoch) return
    for (const request of active.values()) if (request.read) request.controller.abort()
    active.clear()
    for (const timeout of deadlines.values()) window.clearTimeout(timeout)
    deadlines.clear()
    actions.reset(epoch)
  }

  function publish(key: string, entry: ReviewEntry): void {
    const previous = deadlines.get(key)
    if (previous !== undefined) {
      window.clearTimeout(previous)
      deadlines.delete(key)
    }
    const review = entry.review
    if (review?.kind === 'cloud' && review.status === 'pending') {
      const remaining = review.expires_at * 1000 - Date.now()
      if (remaining <= 0) {
        const { cloud_draft: _discarded, ...expired } = review
        actions.put(key, { busy: entry.busy, review: { ...expired, status: 'expired' } })
        return
      }
      deadlines.set(key, window.setTimeout(() => {
        const current = getSnapshot().cards[key]
        if (current) publish(key, current)
      }, remaining))
    }
    actions.put(key, entry)
  }

  async function requestReview(sessionId: string, id: string, action: HrReviewAction): Promise<boolean> {
    const { epoch, cards } = getSnapshot()
    if (epoch === undefined) return false
    const key = `${sessionId}:${id}`
    const previous = active.get(key)
    const read = action.verb === 'read'
    if (previous && (read || !previous.read)) return false
    previous?.controller.abort()
    const request = { read, controller: new AbortController() }
    active.set(key, request)
    const review = cards[key]?.review
    publish(key, { review, busy: !read })
    try {
      const result = await actOnHrReview(sessionId, id, action, read ? request.controller.signal : undefined)
      if (active.get(key) !== request) return false
      publish(key, { review: result })
      return true
    } catch (error) {
      if (active.get(key) !== request) return false
      if (error instanceof HrApiError && [401, 403, 404, 428].includes(error.status)) {
        publish(key, { failure: 'reviewDenied', ...(error.status === 428 ? { invalid: error.message } : {}) })
      } else if (error instanceof HrApiError && [409, 413, 415, 422].includes(error.status)) {
        publish(key, { review, invalid: error.message })
      } else {
        publish(key, { review: read ? review : undefined, failure: 'reviewUnknown' })
      }
      return false
    } finally {
      if (active.get(key) === request) active.delete(key)
    }
  }

  return { setEpoch, requestReview }
}
