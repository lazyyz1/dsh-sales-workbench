/** The pending center's data: one observable snapshot of three sources and the commands that change them. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  HrApiError, confirmReview, decideStatus, dismissRechecks, readCloudPending, readPendingReviews, readStatusReviews, recheckReview,
  type CloudPending, type PendingReview, type PendingReviews, type StatusReviews,
} from './api.ts'

/** One source's state: its items, or why it is not shown. */
export type Part<T> =
  | { readonly status: 'ready'; readonly value: T }
  | { readonly status: 'unavailable' }
  | { readonly status: 'error'; readonly message: string }

/** What the page and the header badge draw. */
export type ConfirmationsSnapshot =
  | { readonly status: 'loading' }
  | {
    readonly status: 'ready'
    readonly reviews: Part<PendingReviews>
    readonly statuses: Part<StatusReviews>
    readonly cloud: Part<readonly CloudPending[]>
    /** Service clock minus the browser clock, in seconds, for countdowns. */
    readonly skew: number
    readonly busy: boolean
    readonly paging: boolean
    readonly pageProblem: string | null
  }

/** The result of confirming one card in a batch. */
export interface BatchOutcome {
  readonly review: PendingReview
  readonly status: 'applied' | 'changed' | 'failed'
  readonly message?: string
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

function part<T>(result: PromiseSettledResult<T>): Part<T> {
  if (result.status === 'fulfilled') return { status: 'ready', value: result.value }
  const error = result.reason
  if (error instanceof HrApiError && [403, 404, 405].includes(error.status)) return { status: 'unavailable' }
  return { status: 'error', message: message(error) }
}

/**
 * Count what waits for the signed-in person: open cards, roster status reviews and Feishu document reviews.
 * @param snapshot - the current data.
 * @returns the number shown on the header badge.
 */
export function pendingCount(snapshot: ConfirmationsSnapshot): number {
  if (snapshot.status !== 'ready') return 0
  const reviews = snapshot.reviews.status === 'ready' ? snapshot.reviews.value.items.length : 0
  const statuses = snapshot.statuses.status === 'ready' ? snapshot.statuses.value.total : 0
  const cloud = snapshot.cloud.status === 'ready' ? snapshot.cloud.value.length : 0
  return reviews + statuses + cloud
}

/**
 * Create the source with its commands.
 * @returns the observable and the commands.
 */
export function createConfirmationsSource() {
  const store = createSnapshotStore<ConfirmationsSnapshot>({ status: 'loading' })
  let generation = 0
  let requestedPage = 1

  /**
   * Read the three sources together; a source the account cannot use is left out.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   * @param canReviewRoster - whether the account may decide roster field reviews.
   * @param page - the recovery page to read, defaulting to the current request.
   */
  async function load(reauth: () => void, canReviewRoster: boolean, page = requestedPage): Promise<void> {
    requestedPage = page
    const mine = ++generation
    const before = store.getSnapshot()
    if (before.status === 'ready' && before.reviews.status === 'ready' && before.reviews.value.recheck.page !== page) {
      store.set({ ...before, paging: true, pageProblem: null })
    }
    const results = await Promise.allSettled([
      readPendingReviews(page),
      canReviewRoster ? readStatusReviews() : Promise.reject(new HrApiError(403, 'roster review')),
      readCloudPending().then(result => result.items),
    ])
    if (mine !== generation) return
    const current = store.getSnapshot()
    if (results.some(result => result.status === 'rejected' && result.reason instanceof HrApiError && result.reason.status === 401)) {
      if (current.status === 'ready') store.set({ ...current, paging: false })
      reauth()
      return
    }
    const [reviews, statuses, cloud] = results
    const keepPage = reviews.status === 'rejected' && current.status === 'ready' && current.paging && current.reviews.status === 'ready'
    requestedPage = reviews.status === 'fulfilled' ? reviews.value.recheck.page : keepPage ? current.reviews.value.recheck.page : page
    store.set({
      status: 'ready',
      reviews: keepPage ? current.reviews : part(reviews),
      statuses: part(statuses),
      cloud: part(cloud),
      skew: reviews.status === 'fulfilled' ? reviews.value.now - Date.now() / 1000 : current.status === 'ready' ? current.skew : 0,
      busy: current.status === 'ready' && current.busy,
      paging: false,
      pageProblem: keepPage ? message(reviews.reason) : null,
    })
  }

  function setBusy(busy: boolean): boolean {
    const current = store.getSnapshot()
    if (current.status !== 'ready' || (busy && (current.busy || current.paging))) return false
    store.set({ ...current, busy })
    return true
  }

  /**
   * Confirm several cards one after another; each keeps its own version, permission and target checks.
   * @param reviews - the cards the reviewer selected and confirmed in the summary.
   * @returns each card's outcome, in the order given.
   */
  async function confirmAll(reviews: readonly PendingReview[]): Promise<readonly BatchOutcome[]> {
    if (!setBusy(true)) return []
    const outcomes: BatchOutcome[] = []
    try {
      for (const review of reviews) {
        try {
          const result = await confirmReview(review)
          outcomes.push({ review, status: result.status === 'applied' ? 'applied' : 'changed' })
        } catch (error) {
          outcomes.push({ review, status: error instanceof HrApiError && [409, 422].includes(error.status) ? 'changed' : 'failed',
            message: message(error) })
        }
      }
    } finally {
      setBusy(false)
    }
    return outcomes
  }

  /**
   * Rebuild an expired or invalidated card.
   * @param review - the original card.
   * @returns the new card id, or the reason it could not be rebuilt.
   */
  async function recheck(review: PendingReview): Promise<{ readonly id: string } | { readonly error: string }> {
    if (!setBusy(true)) return { error: '' }
    try {
      return { id: (await recheckReview(review)).id }
    } catch (error) {
      return { error: message(error) }
    } finally {
      setBusy(false)
    }
  }

  /**
   * Dismiss the selection, then refresh the current recovery page before releasing the controls.
   * @param reviews - the cards the reviewer selected and confirmed.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   * @param canReviewRoster - whether the account may decide roster field reviews.
   * @returns a failure message, or undefined when the removal committed.
   */
  async function dismiss(reviews: readonly PendingReview[], reauth: () => void, canReviewRoster: boolean): Promise<string | undefined> {
    if (!setBusy(true)) return ''
    try {
      await dismissRechecks(reviews)
      await load(reauth, canReviewRoster)
      return undefined
    } catch (error) {
      return message(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * Decide a roster status review.
   * @param id - the review.
   * @param decision - which value to keep, or defer.
   * @returns the reason it was refused, or undefined when saved.
   */
  async function decide(id: string, decision: 'feishu' | 'local' | 'defer'): Promise<string | undefined> {
    if (!setBusy(true)) return ''
    try {
      await decideStatus(id, decision)
      return undefined
    } catch (error) {
      return message(error)
    } finally {
      setBusy(false)
    }
  }

  return { source: store, load, confirmAll, recheck, dismiss, decide }
}
