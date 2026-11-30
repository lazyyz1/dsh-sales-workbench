/** The library page's data: one observable snapshot and the command that reads it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { HrApiError, readLibrary, type HrLibrary, type LibraryQuery } from './api.ts'

/** What the page draws. */
export type LibrarySnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: HrLibrary; readonly query: LibraryQuery }

/**
 * Create the source with its load command.
 * @returns the observable and the command.
 */
export function createLibrarySource() {
  const store = createSnapshotStore<LibrarySnapshot>({ status: 'loading' })
  let generation = 0

  /**
   * Read the library.
   * @param query - the requested filters and page.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   */
  async function load(query: LibraryQuery, reauth: () => void): Promise<void> {
    const mine = ++generation
    const publish = (next: LibrarySnapshot): void => { if (mine === generation) store.set(next) }
    if (store.getSnapshot().status !== 'ready') publish({ status: 'loading' })
    try {
      publish({ status: 'ready', data: await readLibrary(query), query })
    } catch (error) {
      if (mine !== generation) return
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  return { source: store, load }
}
