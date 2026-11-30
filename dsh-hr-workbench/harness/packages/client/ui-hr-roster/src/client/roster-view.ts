/** What the Employees page shows: filters, page and the open employee. It outlives the page so returning keeps the view. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** The status filter value that keeps everyone currently on the roll. */
export const ON_ROLL_FILTER = '__on-roll__'

/** Identifiers of the employee detail views, in reading order. */
export const detailViews = ['overview', 'details', 'materials', 'history'] as const
/** One registered employee detail view. */
export type DetailTab = (typeof detailViews)[number]

type RosterView = {
  query: string
  department: string
  status: string
  page: number
  selectedId: string | null
  tab: DetailTab
}

type RosterViewActions = {
  setQuery: (draft: RosterView, query: string) => void
  setDepartment: (draft: RosterView, department: string) => void
  setStatus: (draft: RosterView, status: string) => void
  clearFilters: (draft: RosterView) => void
  setPage: (draft: RosterView, page: number) => void
  select: (draft: RosterView, id: string | null, tab?: DetailTab) => void
  setTab: (draft: RosterView, tab: DetailTab) => void
}

/** The roster view's store handle. */
export type RosterViewHandle = EngineStoreHandle<RosterView, RosterViewActions>

/**
 * Create the view store; a changed filter returns to the first page.
 * @returns the registration-owned store handle.
 */
export function createRosterView(): RosterViewHandle {
  return defineStore({
    init: (): RosterView => ({ query: '', department: '', status: ON_ROLL_FILTER, page: 1, selectedId: null, tab: 'overview' }),
    actions: {
      setQuery: (draft, query: string) => { draft.query = query; draft.page = 1 },
      setDepartment: (draft, department: string) => { draft.department = department; draft.page = 1 },
      setStatus: (draft, status: string) => { draft.status = status; draft.page = 1 },
      clearFilters: (draft) => { draft.query = ''; draft.department = ''; draft.status = ''; draft.page = 1 },
      setPage: (draft, page: number) => { draft.page = page },
      select: (draft, id: string | null, tab: DetailTab = 'overview') => { draft.selectedId = id; draft.tab = tab },
      setTab: (draft, tab: DetailTab) => { draft.tab = tab },
    },
  })
}
