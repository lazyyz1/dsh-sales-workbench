/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: tasks. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** One task as the service returns it. */
export interface HrTask {
  readonly id: string
  readonly title: string
  readonly owner_id: string
  readonly employee_id: string | null
  readonly due_date: string
  readonly due_time?: string | null
  readonly created_at: string
  readonly completed_at: string | null
  readonly completed_by: string | null
  readonly revision: number
  /** Set on a task the service derives from an employee's dates; such a task is not edited or completed by hand. */
  readonly reminder_kind?: string | null
}

/** The fields a person edits on a task. */
export interface TaskFields {
  readonly title: string
  readonly owner_id: string
  readonly employee_id: string | null
  readonly due_date: string
  readonly due_time: string | null
}

/** The workbench data answer, narrowed to what the task page uses. */
export interface HrWorkbenchData {
  readonly today: string
  readonly tasks: readonly HrTask[]
  readonly employee_choices: readonly HrEmployeeName[]
}

/** An employee, for naming the person a task is about. */
export interface HrEmployeeName { readonly id: string; readonly name: string; readonly number: string }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.status === 204) return undefined as T
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  throw new HrApiError(response.status, typeof body.detail === 'string' ? body.detail : 'request failed')
}

const json = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

/** Read the tasks and the service's own notion of today. */
export const readWorkbench = (): Promise<HrWorkbenchData> => request('api/workbench/data')

/**
 * Create a task using the form's stable submission id.
 * @param id - the draft identity, reused on retry.
 * @param fields - what the person entered.
 */
export const createTask = (id: string, fields: TaskFields): Promise<HrTask> =>
  request('api/workbench/tasks', json({ id, ...fields }))

/**
 * Reopen a completed manual task at its displayed revision.
 * @param task - the completed task.
 * @returns the updated task.
 */
export const reopenTask = (task: HrTask): Promise<HrTask> =>
  request(`api/workbench/tasks/${task.id}/reopen`, json({ revision: task.revision }))

/**
 * Change an open task.
 * @param id - the task.
 * @param revision - the revision the person edited, so a stale edit is refused.
 * @param fields - the new values.
 */
export const editTask = (id: string, revision: number, fields: TaskFields): Promise<HrTask> =>
  request(`api/workbench/tasks/${id}/edit`, json({ revision, ...fields }))

/**
 * Delete a manual task at the revision shown in the confirmation.
 * @param task - the task the user confirmed for deletion.
 * @returns when the service has recorded the deletion.
 */
export const deleteTask = (task: HrTask): Promise<void> =>
  request(`api/workbench/tasks/${task.id}/delete`, json({ revision: task.revision }))

/**
 * Complete the confirmed tasks in one request.
 * @param ids - the manual task identifiers reviewed by the user.
 * @returns the number of tasks in the confirmed batch.
 */
export const completeTasks = (ids: readonly string[]): Promise<{ readonly count: number }> =>
  request('api/workbench/tasks/complete', json({ task_ids: ids }))
