/** The import page's data: one observable snapshot and the commands that read and change it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  HrApiError, deleteBatches, editBatchRow, readBatch, readBatches, reviewBatch, uploadWorkbook,
  type ImportBatch, type ImportDetail,
} from './api.ts'

/** What the page draws. `problem` is why the latest change was refused, shown until the next one. */
export type ImportsSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly batches: readonly ImportBatch[]; readonly busy: boolean; readonly feishuAvailable: boolean; readonly problem?: string }

/**
 * Create the source with its commands.
 * @returns the observable and the commands.
 */
export function createImportsSource() {
  const store = createSnapshotStore<ImportsSnapshot>({ status: 'loading' })
  let generation = 0

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

  /**
   * Read the batches.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   */
  async function load(reauth: () => void): Promise<void> {
    const mine = ++generation
    const publish = (next: ImportsSnapshot): void => { if (mine === generation) store.set(next) }
    if (store.getSnapshot().status !== 'ready') publish({ status: 'loading' })
    try {
      const { items, feishu_available } = await readBatches()
      publish({ status: 'ready', batches: items, feishuAvailable: feishu_available === true, busy: false })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: message(error) })
    }
  }

  /**
   * Run one change, then read again so the page shows what the service holds.
   * @param run - the request.
   * @param reauth - the shell's session check for a 401.
   * @returns the service's answer, or null when the change was refused.
   */
  async function change<T>(run: () => Promise<T>, reauth: () => void): Promise<T | null> {
    const current = store.getSnapshot()
    if (current.status !== 'ready' || current.busy) return null
    store.set({ ...current, problem: '', busy: true })
    let result: T
    try {
      result = await run()
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) { reauth(); return null }
      const problem = message(error)
      await load(reauth)
      const after = store.getSnapshot()
      if (after.status === 'ready') store.set({ ...after, problem })
      return null
    }
    await load(reauth)
    return result
  }

  return {
    source: store,
    load,
    upload: (file: File, reauth: () => void) => change(() => uploadWorkbook(file), reauth),
    remove: (ids: readonly string[], reauth: () => void) => change(() => deleteBatches(ids), reauth),
    review: (id: string, decision: 'approved' | 'rejected', note: string, revision: string, skipInvalid: boolean, reauth: () => void) =>
      change(() => reviewBatch(id, decision, note, revision, skipInvalid), reauth),
    edit: (id: string, revision: string, line: number, field: string, value: string, reauth: () => void) =>
      change(() => editBatchRow(id, revision, line, field, value), reauth),
    /** Read one page of a batch for the detail view; a failure is thrown for the view to show. */
    open: (id: string, page: number, reauth: () => void): Promise<ImportDetail | null> =>
      readBatch(id, page).catch((error: unknown) => {
        if (error instanceof HrApiError && error.status === 401) { reauth(); return null }
        throw error
      }),
  }
}
