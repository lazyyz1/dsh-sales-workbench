/** The task page's data: one observable snapshot and the commands that read and change it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  HrApiError, completeTasks, createTask, deleteTask, editTask, readWorkbench, reopenTask,
  type HrEmployeeName, type HrTask, type TaskFields,
} from './api.ts'

/** What the page draws. `notice` is the outcome of the latest change, shown until the next one. */
export type TasksSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
    readonly status: 'ready'
    readonly today: string
    readonly tasks: readonly HrTask[]
    readonly employees: readonly HrEmployeeName[]
    readonly busy: boolean
    readonly problem?: string
  }

/**
 * Create the source with its commands.
 * @returns the observable and the commands.
 */
export function createTasksSource() {
  const store = createSnapshotStore<TasksSnapshot>({ status: 'loading' })
  let generation = 0

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

  /**
   * Read tasks and employee names.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   */
  async function load(reauth: () => void): Promise<void> {
    const mine = ++generation
    const publish = (next: TasksSnapshot): void => { if (mine === generation) store.set(next) }
    if (store.getSnapshot().status !== 'ready') publish({ status: 'loading' })
    try {
      const data = await readWorkbench()
      publish({ status: 'ready', today: data.today, tasks: data.tasks, employees: data.employee_choices, busy: false })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: message(error) })
    }
  }

  /**
   * Run one change, then read again so the page shows what the service holds.
   * @param change - the request.
   * @param reauth - the shell's session check for a 401.
   * @returns whether the change went through.
   */
  async function change(change: () => Promise<unknown>, reauth: () => void): Promise<boolean> {
    const current = store.getSnapshot()
    if (current.status !== 'ready' || current.busy) return false
    store.set({ ...current, busy: true })
    try {
      await change()
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) {
        const after = store.getSnapshot()
        if (after.status === 'ready') store.set({ ...after, busy: false })
        reauth()
        return false
      }
      // A stale edit is refused by the service; reading again shows the current values.
      const problem = message(error)
      const after = store.getSnapshot()
      if (after.status === 'ready') store.set({ ...after, busy: false, problem })
      if (error instanceof HrApiError && error.status === 409) {
        await load(reauth)
        const fresh = store.getSnapshot()
        if (fresh.status === 'ready') store.set({ ...fresh, problem })
      }
      return false
    }
    await load(reauth)
    return true
  }

  return {
    source: store,
    load,
    create: (id: string, fields: TaskFields, reauth: () => void) => change(() => createTask(id, fields), reauth),
    edit: (id: string, revision: number, fields: TaskFields, reauth: () => void) => change(() => editTask(id, revision, fields), reauth),
    remove: (task: HrTask, reauth: () => void) => change(() => deleteTask(task), reauth),
    complete: (ids: readonly string[], reauth: () => void) => change(() => completeTasks(ids), reauth),
    reopen: (task: HrTask, reauth: () => void) => change(() => reopenTask(task), reauth),
  }
}
