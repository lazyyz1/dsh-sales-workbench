/** The templates page's data: one observable snapshot and the commands that read and change it. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { addTemplate, HrApiError, readTemplates, readVersions, replaceTemplate, type HrTemplate, type NewTemplate } from './api.ts'

/** What the page draws. `problem` is why the latest change was refused, shown until the next one. */
export type TemplatesSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'
    readonly templates: readonly HrTemplate[]
    readonly categories: readonly string[]
    readonly busy: boolean
    readonly problem?: string }

interface TemplatesSource {
  readonly source: SnapshotStore<TemplatesSnapshot>
  readonly load: (reauth: () => void) => Promise<void>
  readonly add: (draft: NewTemplate) => Promise<HrTemplate>
  readonly replace: (id: string, version: number, file: File, reauth: () => void) => Promise<boolean>
  readonly versions: (id: string, reauth: () => void) => Promise<readonly HrTemplate[] | null>
}

/**
 * Create the source with its commands.
 * @returns the observable and the commands.
 */
export function createTemplatesSource(): TemplatesSource {
  const store = createSnapshotStore<TemplatesSnapshot>({ status: 'loading' })
  let generation = 0

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

  /**
   * Read the templates.
   * @param reauth - asks the shell to confirm the session again, for a 401.
   */
  async function load(reauth: () => void): Promise<void> {
    const mine = ++generation
    const publish = (next: TemplatesSnapshot): void => { if (mine === generation) store.set(next) }
    if (store.getSnapshot().status !== 'ready') publish({ status: 'loading' })
    try {
      const { items, categories } = await readTemplates()
      publish({ status: 'ready', templates: items, categories, busy: false })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) return reauth()
      publish({ status: 'error', message: message(error) })
    }
  }

  /**
   * Publish a new template in the current view after the service has saved it.
   * @param draft - metadata and file for the first version.
   * @returns the saved template.
   */
  async function add(draft: NewTemplate): Promise<HrTemplate> {
    const mine = generation
    const item = await addTemplate(draft)
    const current = store.getSnapshot()
    if (mine === generation && current.status === 'ready') {
      const { problem: _oldProblem, ...catalog } = current
      store.set({ ...catalog, templates: [...catalog.templates, item] })
    }
    return item
  }

  /**
   * Replace a template's file, then read again so the page shows the new version.
   * @param id - the template.
   * @param version - the version the person saw.
   * @param file - the new file.
   * @param reauth - the shell's session check for a 401.
   * @returns whether the replacement went through.
   */
  async function replace(id: string, version: number, file: File, reauth: () => void): Promise<boolean> {
    const current = store.getSnapshot()
    if (current.status !== 'ready') return false
    const { problem: _oldProblem, ...catalog } = current
    store.set({ ...catalog, busy: true })
    try {
      await replaceTemplate(id, version, file)
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) { reauth(); return false }
      const problem = message(error)
      // A stale replacement is refused; reading again shows the version that is current now.
      await load(reauth)
      const after = store.getSnapshot()
      if (after.status === 'ready') store.set({ ...after, problem })
      return false
    }
    await load(reauth)
    return true
  }

  return {
    source: store,
    load,
    add,
    replace,
    /** Read a template's versions for the history view; a failure is thrown for the view to show. */
    versions: (id: string, reauth: () => void): Promise<readonly HrTemplate[] | null> =>
      readVersions(id).catch((error: unknown) => {
        if (error instanceof HrApiError && error.status === 401) { reauth(); return null }
        throw error
      }),
  }
}
