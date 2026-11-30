/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: the operation history. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One recorded operation. `details` varies by action; values are text, numbers, or a before and after pair. */
export interface AuditEntry {
  readonly id: number
  readonly action: string
  readonly entity_id: string
  readonly title: string
  readonly actor_name: string
  readonly at: string
  readonly details: Readonly<Record<string, unknown>>
}

/** One page of the history and how many entries match in all. */
export interface AuditPage {
  readonly items: readonly AuditEntry[]
  readonly total: number
  readonly page: number
  readonly page_size: number
}

/** Entries per page. */
export const AUDIT_PAGE_SIZE = 20

/**
 * Read one page of operations, newest first.
 * @param query - keeps entries whose title or person contains this text.
 * @param page - the page, counted from 1.
 */
export async function readAudit(query: string, page: number): Promise<AuditPage> {
  const url = new URL('hr-archive/api/workbench/audit', document.baseURI)
  if (query) url.searchParams.set('q', query)
  url.searchParams.set('page', String(page))
  url.searchParams.set('page_size', String(AUDIT_PAGE_SIZE))
  const response = await fetch(url, { credentials: 'same-origin' })
  if (response.ok) return await response.json() as AuditPage
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}
