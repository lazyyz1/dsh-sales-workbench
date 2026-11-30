/** The roster's data: one observable snapshot and the commands that read and change it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { HrApiError, addEmployee, editEmployee, readEmployees, saveArchiveState, type ArchiveImpact, type EmployeeFields, type HrEmployees } from './api.ts'

/** What the page draws. `problem` is why the latest change was refused, shown until the next one. */
export type RosterSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'archiveUnavailable' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: HrEmployees; readonly archived: boolean; readonly busy: boolean; readonly problem?: string }

/**
 * Create the source with its commands.
 * @returns the observable and the commands.
 */
export function createRosterSource() {
  const store = createSnapshotStore<RosterSnapshot>({ status: 'loading' })
  let generation = 0

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

  /**
   * Read the roster.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   * @param archived - which roster view to load.
   */
  async function load(reauth: () => void, archived = false): Promise<void> {
    const mine = ++generation
    const publish = (next: RosterSnapshot): void => { if (mine === generation) store.set(next) }
    const current = store.getSnapshot()
    if (current.status !== 'ready' || current.archived !== archived) publish({ status: 'loading' })
    try {
      const data = await readEmployees(archived)
      if (archived && (data.archive_scope !== 'voided' || data.employees.some(employee => !employee.voided_at))) {
        publish({ status: 'archiveUnavailable' })
        return
      }
      publish({ status: 'ready', data, archived, busy: false })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: message(error) })
    }
  }

  /**
   * Run one change, then read again so the page shows what the service holds.
   * @param run - the request.
   * @param reauth - the shell's session check for a 401.
   * @returns the saved employee, or null when the change was refused.
   */
  async function change<T>(run: () => Promise<T>, reauth: () => void): Promise<T | null> {
    const current = store.getSnapshot()
    if (current.status !== 'ready' || current.busy) return null
    store.set({ ...current, busy: true, problem: '' })
    let saved: T
    try {
      saved = await run()
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) { reauth(); return null }
      const problem = message(error)
      const after = store.getSnapshot()
      if (after.status === 'ready') store.set({ ...after, busy: false, problem })
      // A stale edit is refused; reading again shows the current values next to the message.
      if (error instanceof HrApiError && error.status === 409) {
        await load(reauth, current.archived)
        const fresh = store.getSnapshot()
        if (fresh.status === 'ready') store.set({ ...fresh, problem })
      }
      return null
    }
    await load(reauth, current.archived)
    return saved
  }

  return {
    source: store,
    load,
    add: (fields: EmployeeFields, reauth: () => void) => change(() => addEmployee(fields), reauth),
    edit: (id: string, revision: number, fields: EmployeeFields, reauth: () => void) =>
      change(() => editEmployee(id, revision, fields), reauth),
    archive: (id: string, preview: ArchiveImpact, reason: string, reauth: () => void) =>
      change(() => saveArchiveState(id, preview, reason), reauth),
  }
}
