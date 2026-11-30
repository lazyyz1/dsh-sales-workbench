/** The sync page's data: one observable snapshot and the commands that read and change it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  HrApiError, cancelRun, confirmRun, correctRow, deleteRun, readRun, readRuns, readSettings, saveSettings, startRead,
  type Run, type RunPage, type SettingsForm, type SyncSettings,
} from './api.ts'

/** What an outcome tells the person, shown until the next command. */
export type Outcome = 'saved' | 'confirmed' | 'cancelled' | 'checked' | 'deleted' | 'corrected'

/** Reads per history page. */
export const HISTORY_SIZE = 10

/** One page of the history and where it is. */
export interface HistoryPage extends RunPage { readonly page: number }

/** What the page draws. `error` is why the latest command was refused. */
export type SyncSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
    readonly status: 'ready'
    readonly settings: SyncSettings
    readonly history: HistoryPage
    /** The read being looked at: the latest one, or one opened from the history. */
    readonly run: Run | null
    readonly busy: boolean
    readonly error?: string
    readonly outcome?: Outcome
  }

/**
 * Create the source with its commands.
 * @returns the observable and the commands.
 */
export function createSyncSource() {
  const store = createSnapshotStore<SyncSnapshot>({ status: 'loading' })
  let generation = 0

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

  /**
   * Read the settings and one history page, refreshing the selected pending preview.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   * @param page - the history page; the current one when left out.
   */
  async function load(reauth: () => void, page?: number): Promise<void> {
    const mine = ++generation
    const current = store.getSnapshot()
    if (current.status !== 'ready') store.set({ status: 'loading' })
    const wanted = page ?? (current.status === 'ready' ? current.history.page : 1)
    try {
      const selected = current.status === 'ready' ? current.run : null
      const selectedRun = selected?.status === 'preview' ? readRun(selected.id).catch((error: unknown) => {
        if (error instanceof HrApiError && error.status === 404) return null
        throw error
      }) : selected
      const [settings, runs, run] = await Promise.all([
        readSettings(), readRuns(wanted, HISTORY_SIZE), selectedRun,
      ])
      // A deletion can leave the page past the end; show the last page that still has reads.
      const last = Math.max(1, Math.ceil(runs.total / HISTORY_SIZE))
      const history = wanted > last ? { ...await readRuns(last, HISTORY_SIZE), page: last } : { ...runs, page: wanted }
      if (mine !== generation) return
      store.set({ status: 'ready', settings, history, run, busy: false })
    } catch (error) {
      if (mine !== generation) return
      if (error instanceof HrApiError && error.status === 401) return reauth()
      store.set({ status: 'error', message: message(error) })
    }
  }

  /**
   * Run one command with the page marked busy, then read the settings and history again.
   * @param command - does the work and returns the run to show, `null` to clear it, or `undefined` to keep it.
   * @param outcome - what to tell the person when it went through.
   * @param reauth - the shell's session check for a 401.
   * @returns whether the command went through.
   */
  async function act(command: () => Promise<Run | null | undefined>, outcome: Outcome | undefined, reauth: () => void): Promise<boolean> {
    const current = store.getSnapshot()
    if (current.status !== 'ready' || current.busy) return false
    store.set({ status: 'ready', settings: current.settings, history: current.history, run: current.run, busy: true })
    let run: Run | null | undefined
    try {
      run = await command()
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) { reauth(); return false }
      const failed = message(error)
      // The service may have moved on (a stale revision, an expired preview); show what it holds now beside the reason.
      await load(reauth)
      const after = store.getSnapshot()
      if (after.status === 'ready') store.set({ ...after, error: failed })
      return false
    }
    if (run !== undefined) {
      const afterCommand = store.getSnapshot()
      if (afterCommand.status === 'ready') store.set({ ...afterCommand, run })
    }
    await load(reauth)
    const after = store.getSnapshot()
    if (after.status === 'ready') {
      store.set({ ...after, ...(outcome ? { outcome } : {}) })
    }
    return true
  }

  const shown = (): Run | null => {
    const current = store.getSnapshot()
    return current.status === 'ready' ? current.run : null
  }

  return {
    source: store,
    load,
    page: (page: number, reauth: () => void) => load(reauth, page),
    save: (form: SettingsForm, reauth: () => void) => act(async () => { await saveSettings(form); return undefined }, 'saved', reauth),
    read: (check: boolean, reauth: () => void) => act(() => startRead(check), check ? 'checked' : undefined, reauth),
    open: (id: string, reauth: () => void) => act(() => readRun(id), undefined, reauth),
    confirm: (id: string, reauth: () => void) => act(() => confirmRun(id), 'confirmed', reauth),
    cancel: (id: string, reauth: () => void) => act(async () => { await cancelRun(id); return null }, 'cancelled', reauth),
    remove: (id: string, reauth: () => void) =>
      act(async () => { await deleteRun(id); return shown()?.id === id ? null : undefined }, 'deleted', reauth),
    correct: (id: string, sourceUserId: string, values: Readonly<Record<string, string>>, reauth: () => void) =>
      act(() => correctRow(id, sourceUserId, values), 'corrected', reauth),
  }
}
