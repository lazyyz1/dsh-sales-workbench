/** The Home page's data: one observable snapshot and the command that reads it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { HrApiError, readWorkbench, type HrWorkbenchData } from './api.ts'

/** What the page draws. */
export type HomeSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | ({ readonly status: 'ready' } & HrWorkbenchData)

/**
 * Create the source with its load command.
 * @returns the observable and the command.
 */
export function createHomeSource() {
  const store = createSnapshotStore<HomeSnapshot>({ status: 'loading' })
  let generation = 0

  /**
   * Read tasks and the on-roll count.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   */
  async function load(reauth: () => void): Promise<void> {
    const mine = ++generation
    const publish = (next: HomeSnapshot): void => { if (mine === generation) store.set(next) }
    if (store.getSnapshot().status !== 'ready') publish({ status: 'loading' })
    try {
      publish({ status: 'ready', ...await readWorkbench() })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  return { source: store, load }
}
