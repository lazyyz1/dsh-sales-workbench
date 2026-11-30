/** Open-page selection shared by the shell and feature navigation entries, and the module each page belongs to. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** Id of the page shown first; the home feature registers this id. */
export const DEFAULT_PAGE = 'home'

/** The module that administration pages share; the header opens it from its 管理 entry. */
export const SETTINGS_MODULE = 'settings'

/** The page the 管理 entry opens first; every signed-in account can read the activity log. */
export const SETTINGS_PAGE = 'activity'

/**
 * Pages that live inside another page's module. A page not listed is its own module. Feature pages keep their ids,
 * so a module groups related work (the employee list and its imports; files and templates; administration) under one
 * header entry without the features knowing each other.
 */
const PAGE_MODULE: Readonly<Record<string, string>> = {
  imports: 'roster',
  library: 'documents',
  templates: 'documents',
  'template-recognition': 'documents',
  sync: SETTINGS_MODULE,
  'attendance-calendar': SETTINGS_MODULE,
  activity: SETTINGS_MODULE,
  access: SETTINGS_MODULE,
  operations: SETTINGS_MODULE,
}

/** Modules whose pages share a tab bar under the header. */
export const SECTIONED_MODULES: ReadonlySet<string> = new Set(['roster', 'documents', SETTINGS_MODULE])

/**
 * Find the module of a page.
 * @param page - an open page id.
 * @returns the module id the header highlights.
 */
export const moduleOf = (page: string): string => PAGE_MODULE[page] ?? page

type NavState = { page: string; filter: string }
type NavActions = {
  setPage: (draft: NavState, page: string, filter?: string) => void
}

/**
 * Create the open-page store before the first render.
 * @param initial - Workbench page and record selected by a supported link.
 * @returns the registration-owned store handle.
 */
export function createHrShellStore(initial?: NavState): EngineStoreHandle<NavState, NavActions> {
  return defineStore({
    init: (): NavState => initial ? { ...initial } : { page: DEFAULT_PAGE, filter: '' },
    actions: {
      setPage: (draft, page: string, filter = '') => {
        draft.page = page === 'tasks' ? DEFAULT_PAGE : page
        draft.filter = page === 'tasks' ? filter || 'all' : filter
      },
    },
  })
}
