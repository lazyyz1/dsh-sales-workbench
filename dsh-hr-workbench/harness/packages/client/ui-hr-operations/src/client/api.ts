/** Same-origin business requests under the authenticated workbench mount. */
export const ROOT = 'hr-archive/api/workbench/'

/** A failed workbench operation, including the status needed for session recovery. */
export class OperationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * Display a workbench failure or refresh an expired session.
 * @param error - request error.
 * @param fallback - localized message for unexpected failures.
 * @param reauth - recover from expired authentication.
 * @param report - display the failure in the current view.
 */
export function showError(error: unknown, fallback: string, reauth: () => void, report: (message: string) => void): void {
  if (error instanceof OperationError && error.status === 401) reauth()
  else report(error instanceof OperationError && error.message ? error.message : fallback)
}

/**
 * Request the normalized JSON result of a mounted operation.
 * @param path - path relative to the workbench routes.
 * @param init - method, body, or cancellation signal.
 * @returns the requested JSON value.
 */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(ROOT + path, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.ok) return await response.json() as T
  const failure = await response.json().catch(() => null) as { detail?: string | { msg: string }[] } | null
  const detail = failure?.detail
  throw new OperationError(response.status, typeof detail === 'string' ? detail : detail?.[0]?.msg ?? '')
}

/**
 * Send a JSON proposal or confirmation through the mounted workbench.
 * @param path - path relative to the workbench routes.
 * @param body - operation input.
 * @returns the operation's result.
 */
export const post = <T>(path: string, body: object): Promise<T> =>
  request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/**
 * Upload the original file with any separately reviewed confirmation fields.
 * @param path - path relative to the workbench routes.
 * @param file - original chosen by the user.
 * @param fields - extra form fields for an approved preview.
 * @returns the upload or preview result.
 */
export function upload<T>(path: string, file: File, fields: Record<string, string> = {}): Promise<T> {
  const body = new FormData()
  body.set('file', file)
  for (const [key, value] of Object.entries(fields)) body.set(key, value)
  return request(path, { method: 'POST', body })
}

/**
 * Get the mounted address of an Excel download.
 * @param path - workbench download path.
 * @returns the same-origin file URL.
 */
export const download = (path: string): string => new URL(ROOT + path, document.baseURI).href

/** Format cents as yuan with grouping and two decimals. */
export const amountText = (cents: number): string =>
  '¥' + (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Actor-bound signature returned by a reviewed proposal. */
export interface Confirmation { readonly expires: number; readonly signature: string }

/** A local imprest account and the live figures recomputed from active entries. */
export interface CashAccount {
  readonly id: string
  readonly name: string
  readonly owner_id: string
  readonly opened_on: string
  readonly opening_cents: number
  readonly quota_cents: number
  readonly spent_cents: number
  readonly income_cents: number
  readonly pending_cents: number
  readonly balance_cents: number
  readonly threshold_cents: number
  readonly low: boolean
  readonly has_entries: boolean
  readonly closed_through: string | null
}

/** What an entry records: a spend, a top-up, a reimbursement of earlier spends, or a correction. */
export type CashKind = 'expense' | 'topup' | 'reimburse' | 'adjust'

/** Editable transaction fields used in a cash preview. */
export interface CashDraft {
  readonly account_id: string
  readonly kind: Exclude<CashKind, 'reimburse'>
  readonly summary: string
  readonly counterparty: string
  readonly handler: string
  readonly direction: 'credit' | 'debit'
  readonly amount: string
  readonly occurred_on: string
  readonly category: string
  readonly memo: string
  readonly invoice: string
  readonly invoice_status: '' | 'issued' | 'pending' | 'none'
}

/** A recorded or voided cash movement. */
export interface CashEntry {
  readonly id: string
  readonly serial: string
  readonly kind: CashKind
  readonly direction: CashDraft['direction']
  readonly cents: number
  readonly summary: string
  readonly counterparty: string
  readonly running_balance_cents: number
  readonly occurred_on: string
  readonly category: string
  readonly memo: string
  readonly invoice: string
  readonly invoice_status: '' | 'issued' | 'pending' | 'none'
  /** For a reimbursement: how many expenses it pays back and their total; both zero when it is not yet matched. */
  readonly linked_count?: number
  readonly linked_cents?: number
  readonly actor_id: string
  readonly actor_name: string
  readonly status: '' | 'pending' | 'reimbursed'
  readonly reimbursed_by: string | null
  readonly voided_at: string | null
  readonly void_reason: string | null
}

/** One month (or the whole history) of an account's ledger with its carried balances. */
export interface CashLedger {
  readonly items: readonly CashEntry[]
  readonly total: number
  readonly month: string
  readonly months: readonly string[]
  readonly opening_cents: number
  readonly closing_cents: number
  readonly income_cents: number
  readonly spent_cents: number
  readonly by_category: readonly { readonly category: string; readonly cents: number }[]
  readonly handlers: readonly string[]
  readonly categories: readonly string[]
  readonly closed: boolean
  readonly closed_through: string | null
  /** Active expenses per invoice state in the shown month. */
  readonly invoice_counts?: Readonly<Record<'issued' | 'pending' | 'none', number>>
}

/** Results returned by the simulated assistant before any writes. */
export type AssistantReply =
  | { readonly kind: 'answer'; readonly message: string; readonly items: readonly { id: string | null; title: string; summary: string }[] }
  | ({
    readonly kind: 'review'
    readonly title: string
    readonly label: string
    readonly before: string
    readonly after: string
    readonly plan: Record<string, unknown>
  } & Confirmation)

/** A mock EHR import row and its reconciliation state. */
export interface Outbound {
  readonly id: string
  readonly field: string
  readonly desired: string
  readonly number: string
  readonly status: 'pending' | 'uploaded' | 'matched' | 'mismatch'
}

/** A notice belonging to the signed-in operator. */
export interface Notice {
  readonly id: string
  readonly subject: string
  readonly created_on: string
  readonly delivered_at: string | null
}

/** The ordered archive preview returned for a ZIP input. */
export interface MigrationPreview extends Confirmation {
  readonly entries: readonly {
    readonly employee_id: string
    readonly name: string
    readonly number: string
    readonly title: string
    readonly category: string
    readonly duplicate: boolean
  }[]
}

/** Machine-read fields from an uploaded invoice. */
export interface InvoiceScan {
  readonly fields: Partial<Pick<CashDraft, 'amount' | 'occurred_on' | 'invoice'>> & { readonly seller?: string }
  readonly uncertain: readonly string[]
}
