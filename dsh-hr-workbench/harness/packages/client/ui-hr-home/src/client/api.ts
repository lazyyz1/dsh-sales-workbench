/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: the Home page's reads. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One pending-task row as the service returns it. */
export interface HrTask {
  readonly id: string
  readonly title: string
  readonly owner_id: string
  readonly employee_id: string | null
  readonly due_date: string
  readonly completed_at: string | null
  readonly created_at: string
  readonly reminder_kind?: string | null
}

/** The workbench data answer. */
export interface HrWorkbenchData {
  readonly on_roll: number
  readonly today: string
  readonly tasks: readonly HrTask[]
  readonly sync_attention?: { status: string; message: string } | null
  readonly pending_imports: number
}

async function request<T>(path: string): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin' })
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

/** Read tasks and the service's own notion of today. */
export const readWorkbench = (): Promise<HrWorkbenchData> => request('api/workbench/data')
