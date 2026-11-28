/** The operation history's data: one observable snapshot and the command that reads a page of it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { HrApiError, readAudit, type AuditPage } from './api.ts'

/** What the page draws. `query` and `page` are what the shown entries were read for. */
export type ActivitySnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string; readonly query: string; readonly page: number }
  | { readonly status: 'ready'; readonly data: AuditPage; readonly query: string; readonly page: number; readonly busy: boolean }

/**
 * Create the source with its load command.
 * @returns the observable and the command.
 */
export function createActivitySource() {
  const store = createSnapshotStore<ActivitySnapshot>({ status: 'loading' })
  let generation = 0

  /**
   * Read one page of the history. The shown page stays visible, marked busy, until the next one arrives.
   * @param query - text the title or person must contain; empty for everything.
   * @param page - the page, counted from 1.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   */
  async function load(query: string, page: number, reauth: () => void): Promise<void> {
    const mine = ++generation
    const publish = (next: ActivitySnapshot): void => { if (mine === generation) store.set(next) }
    const current = store.getSnapshot()
    publish(current.status === 'ready' ? { ...current, busy: true } : { status: 'loading' })
    try {
      publish({ status: 'ready', data: await readAudit(query, page), query, page, busy: false })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: error instanceof Error ? error.message : String(error), query, page })
    }
  }

  return { source: store, load }
}
