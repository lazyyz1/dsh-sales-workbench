/**
 * Shared slots of the HR workbench and its feature pages. A feature
 * merges this contract with `import type` and registers through `ctx.slots`;
 * it never imports the shell at runtime. A feature contributes a header tab
 * (`hr.nav.top`) or a tab inside a module (`hr.nav.section`), and one `hr.page`
 * entry (its page) under the same id. The shell maps pages to modules. The shell owns the sign-in: a page is rendered only while
 * someone is signed in, and receives who they are.
 *
 * The shell also registers the shared building blocks every page uses through
 * `renderFactorySlot`: the pager, list states, More menu, and document preview.
 */
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { HrReviewCardInjected } from './HrReviewTail.tsx'

/** Who is signed in and what the service lets them do. */
export interface HrActor {
  readonly id: string
  readonly name: string
  readonly view_sensitive?: boolean
  readonly maintain_templates?: boolean
  readonly review_employee_imports?: boolean
  readonly export_sensitive?: boolean
  readonly manage_access?: boolean
  readonly manage_sync?: boolean
  /** May read the attendance month table. */
  readonly view_attendance?: boolean
  /** May register, clear, batch-register and export attendance. */
  readonly manage_attendance?: boolean
}

/** Owner props of a navigation entry: which page and module are open and how to open another page. */
export interface HrNavProps {
  /** Id of the open page. */
  readonly activePage: string
  /** Id of the module that holds the open page, such as `roster` for both the employee list and its imports. */
  readonly activeModule: string
  /** Open the page registered under `id`. */
  readonly onSelect: (id: string) => void
  /** The shell's item treatment; every entry uses it so a bar reads as one list. */
  readonly itemClassName: string
  /** Who is signed in, so an entry can stay hidden from accounts that cannot use it. */
  readonly actor: HrActor
}

/** Owner props of a page. */
export interface HrPageProps {
  /** The signed-in account. */
  readonly actor: HrActor
  /** Every account the service lists; a mock deployment offers several, a Feishu one lists the authorized people. */
  readonly accounts: readonly HrActor[]
  /** Counts each confirmed session; a page reads its data again when it changes. */
  readonly epoch: number
  /** Ask the shell to read the session again, for a page that met a 401. */
  readonly reauth: () => void
  /** A filter or record id supplied by the page that opened this one. */
  readonly initialFilter: string
  /** Open another workbench page and optionally supply its initial filter. */
  readonly navigate: (page: string, filter?: string) => void
}

/** Input of the shared pager. Pages count from 1. */
export interface HrPagerInput {
  readonly page: number
  readonly pageCount: number
  /** Matching records across all pages. */
  readonly total: number
  readonly onPage: (page: number) => void
}

/** Input of the shared list state: skeleton rows, an explained empty list, or a failure with a retry. */
export interface HrListStateInput {
  readonly kind: 'loading' | 'empty' | 'error'
  /** Why the list is empty or what failed; loading takes none. */
  readonly message?: string
  /** One next step, such as clearing the filters or retrying. */
  readonly action?: { readonly label: string; readonly onClick: () => void } | undefined
  /** Skeleton rows while loading; 4 by default. */
  readonly rows?: number
}

/** One row of the shared More menu. */
export interface HrMenuRow {
  readonly id: string
  readonly label: string
  readonly danger?: boolean
  readonly disabled?: boolean
  /** Starts a new group with a hairline above the row. */
  readonly separatorBefore?: boolean
}

/** Input of the shared More menu. */
export interface HrMoreMenuInput {
  /** Accessible name; also the visible text of the `button` trigger. */
  readonly label: string
  readonly items: readonly HrMenuRow[]
  readonly onSelect: (id: string) => void
  /** `icon` draws a compact ⋯ button for a row; `button` an outlined button with text for a page header. */
  readonly trigger?: 'icon' | 'button'
  readonly disabled?: boolean
}

/** An authorized inline PDF and its original file in the shared viewer. */
export interface HrDocumentPreviewInput {
  readonly title: string
  readonly iconPath: string
  readonly details?: string
  readonly pdfUrl: string
  readonly originalUrl: string
  readonly onClose: () => void
  /** Open native printing once the PDF loads, when the row's Print action opened the viewer. */
  readonly printOnOpen?: boolean
}

/** Input of the shared review card: the same card a conversation shows for that turn. */
export interface HrReviewCardInput {
  /** Session the card belongs to; the host only serves cards of the signed-in person's own sessions. */
  readonly sessionId: string
  readonly id: string
  /** Center-only source and countdown labels for the compact task-completion view. */
  readonly taskDetails?: readonly string[]
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Top-level modules across the workbench header. An entry is current when `activeModule` equals its module id. */
    'hr.nav.top': { kind: 'list'; scope: 'root'; owner: HrNavProps }
    /**
     * Sub-pages of the open module, shown as tabs under the header. Every entry receives the open module and draws
     * nothing unless it belongs there; the `settings` module collects administration pages behind the header's 管理 entry.
     */
    'hr.nav.section': { kind: 'list'; scope: 'root'; owner: HrNavProps }
    /** The page of the feature whose id equals the open page; keyed by that id. */
    'hr.page': { kind: 'keyed'; scope: 'root'; owner: HrPageProps }
    /** The shared daily schedule and full task list on the home page. */
    'hr.home.agenda': { kind: 'single'; scope: 'root'; owner: HrPageProps }
    /** Business widgets shown on the HR homepage below its figures. */
    'hr.home.widgets': { kind: 'list'; scope: 'root'; owner: Pick<HrPageProps, 'actor' | 'accounts' | 'reauth'> }
    /** The Feishu sync summary and entry point in the employee list header. */
    'hr.roster.sync': {
      kind: 'single'
      scope: 'root'
      owner: Pick<HrPageProps, 'navigate'> & {
        /** Whether the roster service reports an enabled Feishu source. */
        readonly connection: 'loading' | 'configured' | 'notConfigured' | 'unavailable'
        /** The timestamp of the last confirmed Feishu sync, if available. */
        readonly lastSyncedAt: string | null
      }
    }
  }

  interface SlotFactoryMap {
    /** The pager under every paged list. */
    'hr.ui.pager': { scope: 'root'; props: HrPagerInput; locale: 'hrShell' }
    /** Loading, empty and failed list states. */
    'hr.ui.state': { scope: 'root'; props: HrListStateInput; locale: 'hrShell' }
    /** Secondary actions of a page header or a row. */
    'hr.ui.more': { scope: 'root'; props: HrMoreMenuInput; locale: 'hrShell' }
    /** Read an inline PDF or print it without leaving the source list. */
    'hr.ui.documentPreview': { scope: 'root'; props: HrDocumentPreviewInput; locale: 'hrShell' }
    /**
     * One conversation review card, read, revised and confirmed exactly as in its conversation. The card state is
     * shared with the conversation, so an action in either place shows in both.
     */
    'hr.ui.reviewCard': { scope: 'root'; props: HrReviewCardInput; locale: 'hrShell'; inject: HrReviewCardInjected }
  }
}
