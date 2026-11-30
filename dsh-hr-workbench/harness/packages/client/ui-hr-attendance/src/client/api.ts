/** Same-origin access to the HR service through the Harness proxy mounted at `/hr-archive/`: daily attendance. */

/** A failed HR service request, with the HTTP status the proxy or service returned. */
export class HrApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HrApiError'
  }
}

/** The main status of one registered day. */
export type AttendanceStatus = 'present' | 'personal_leave' | 'sick_leave' | 'business_trip' | 'rest' | 'absent'

/** Every status in the order the page offers them; digit keys 1–6 follow this order. */
export const STATUSES: readonly AttendanceStatus[] = ['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent']

/** Which employees the month view lists. */
export type AttendanceScope = 'all' | 'abnormal' | 'missing'

/** One stored day. A cleared day keeps its row with `status` null, so its revision keeps rising. */
export interface AttendanceCell {
  readonly status: AttendanceStatus | null
  readonly late: boolean
  readonly early_leave: boolean
  readonly revision: number
  readonly updated_by: string
  /** UTC time of the last change. */
  readonly updated_at: string
}

/** A stored day with its note, read when the registration panel opens. */
export interface AttendanceRecord extends AttendanceCell {
  readonly note: string
}

/** One employee's month counts. */
export interface AttendanceStats {
  readonly present: number
  readonly leave: number
  readonly abnormal: number
  readonly missing: number
  readonly registered: number
  readonly trip: number
  readonly rest: number
  readonly absent: number
}

/** One employee row of the month table. */
export interface AttendanceEmployee {
  readonly id: string
  readonly name: string
  readonly number: string
  readonly department: string
  readonly status: string
  readonly hire_date: string | null
  readonly last_day: string | null
  /** The employment range is incomplete; the row stays and every past day can be registered. */
  readonly dates_missing: boolean
  /** Stored days of the month keyed by `YYYY-MM-DD`. */
  readonly cells: Readonly<Record<string, AttendanceCell>>
  readonly stats: AttendanceStats
}

/** One page of the month view; the summary covers every matching employee, not just this page. */
export interface AttendanceMonth {
  readonly month: string
  /** The business day (UTC+8) the service counts up to. */
  readonly today: string
  readonly days: number
  /** Working dates for the month under the company's calendar, when supplied by the service. */
  readonly work_dates?: readonly string[]
  readonly departments: readonly string[]
  readonly summary: {
    readonly employees: number
    readonly registered: number
    readonly leave: number
    readonly abnormal: number
    readonly missing: number
  }
  readonly total: number
  readonly page: number
  readonly page_count: number
  readonly can_manage: boolean
  readonly items: readonly AttendanceEmployee[]
}

/** The filters the page, its paging and the export share. */
export interface AttendanceQuery {
  readonly month: string
  readonly q: string
  readonly department: string
  readonly scope: AttendanceScope
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL(`hr-archive/${path}`, document.baseURI), { credentials: 'same-origin', ...init })
  if (response.ok) return await response.json() as T
  const body = await response.json().catch(() => ({})) as { detail?: unknown }
  const detail = typeof body.detail === 'string' ? body.detail
    : Array.isArray(body.detail) ? 'invalid' : 'request failed'
  throw new HrApiError(response.status, detail)
}

const post = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** The two selectable company workweek patterns. */
export type AttendanceCalendarMode = 'double_weekend' | 'alternating_saturday'

/** Active company calendar and the upcoming Saturday schedule. */
export interface AttendanceCalendarSettings {
  readonly revision: number
  readonly today: string
  readonly mode: AttendanceCalendarMode | null
  readonly working_saturday: string | null
  readonly effective_from: string | null
  readonly saturdays: readonly { readonly date: string; readonly working: boolean; readonly adjusted: boolean }[]
  readonly overrides: readonly { readonly date: string; readonly working: boolean }[]
}

/**
 * Read the active workweek pattern for an attendance manager.
 * @param signal - cancellation when leaving settings.
 * @returns the active rule, write revision and future Saturdays.
 */
export function readCalendarSettings(signal: AbortSignal): Promise<AttendanceCalendarSettings> {
  return request('api/workbench/attendance/calendar', { signal })
}

/**
 * Save a pattern from the current business date using the revision just read.
 * @param fields - the selected pattern, Saturday anchor and current revision.
 * @returns the resulting active settings and preview.
 */
export function saveCalendarSettings(fields: {
  readonly revision: number
  readonly mode: AttendanceCalendarMode
  readonly working_saturday: string | null
}): Promise<AttendanceCalendarSettings> {
  return post('api/workbench/attendance/calendar', fields)
}

/**
 * Set one date's working status or restore its normal rule.
 * @param fields - the date, desired override or null to remove it, and current revision.
 * @returns the resulting active settings, adjustments and preview.
 */
export function saveCalendarOverride(fields: {
  readonly revision: number
  readonly day: string
  readonly working: boolean | null
}): Promise<AttendanceCalendarSettings> {
  return post('api/workbench/attendance/calendar/override', fields)
}

function filterParams(query: AttendanceQuery): URLSearchParams {
  const params = new URLSearchParams({ month: query.month, scope: query.scope })
  if (query.q.trim()) params.set('q', query.q.trim())
  if (query.department) params.set('department', query.department)
  return params
}

/**
 * Read one page of the month view.
 * @param query - month and filters.
 * @param page - page number from 1.
 */
export function readMonth(query: AttendanceQuery, page: number): Promise<AttendanceMonth> {
  const params = filterParams(query)
  params.set('page', String(page))
  return request(`api/workbench/attendance?${params}`)
}

/**
 * Read one day with its note and current revision.
 * @param employeeId - the employee.
 * @param workDate - `YYYY-MM-DD`.
 */
export async function readRecord(employeeId: string, workDate: string): Promise<AttendanceRecord | null> {
  const params = new URLSearchParams({ employee_id: employeeId, work_date: workDate })
  return (await request<{ record: AttendanceRecord | null }>(`api/workbench/attendance/record?${params}`)).record
}

/** What a single-cell save sends; `status` null clears the day. */
export interface CellSave {
  readonly employee_id: string
  readonly work_date: string
  readonly status: AttendanceStatus | null
  readonly late: boolean
  readonly early_leave: boolean
  readonly note: string
  /** The revision the person saw; 0 for a day that was never stored. */
  readonly expected_revision: number
}

/** Register or clear one day. */
export async function saveCell(body: CellSave): Promise<AttendanceCell> {
  return (await post<{ record: AttendanceCell }>('api/workbench/attendance/save', body)).record
}

/** What a batch registration sends. */
export interface BatchSave {
  readonly work_date: string
  readonly status: AttendanceStatus
  readonly overwrite: boolean
  readonly targets: readonly { readonly employee_id: string; readonly expected_revision: number }[]
}

/** The outcome of a batch registration. */
export interface BatchResult {
  readonly saved: number
  readonly skipped: number
  readonly invalid: number
  readonly overwritten: number
}

/** Register one day for several employees; any stale target rejects the whole batch. */
export function saveBatch(body: BatchSave): Promise<BatchResult> {
  return post('api/workbench/attendance/batch', body)
}

/** An employee and day in the weekly exception list. */
export interface WeekRowBase {
  readonly employee_id: string
  readonly number: string
  readonly name: string
  readonly department: string
  readonly date: string
  /** What a save of this row expects to replace; 0 for a day that was never stored. */
  readonly revision: number
}

/** A registered abnormal day: absent, or present and late or leaving early. */
export interface WeekAbnormal extends WeekRowBase, AttendanceCell {
  readonly status: AttendanceStatus
  /** Whether a note is stored; the note itself is read with the record. */
  readonly has_note: boolean
}

/** The abnormal and unregistered workdays of a period. */
export interface AttendanceWeek {
  readonly start: string
  readonly end: string
  readonly today: string
  /** ISO weekdays counted as workdays, 1 for Monday. */
  readonly workdays: readonly number[]
  readonly departments: readonly string[]
  readonly can_manage: boolean
  readonly abnormal: readonly WeekAbnormal[]
  readonly missing: readonly WeekRowBase[]
  readonly counts: { readonly employees: number; readonly abnormal: number; readonly missing: number }
}

/**
 * Read the abnormal and unregistered workdays of a period; without dates, this week so far (all of last week on Mondays).
 * @param period - optional start, end and department.
 */
export function readWeek(
  period: { readonly start?: string; readonly end?: string; readonly department?: string },
): Promise<AttendanceWeek> {
  const params = new URLSearchParams()
  if (period.start) params.set('start', period.start)
  if (period.end) params.set('end', period.end)
  if (period.department) params.set('department', period.department)
  return request(`api/workbench/attendance/week?${params}`)
}

/** One reviewed day to store. A null status clears the day; an omitted note keeps the stored one. */
export interface RowChange {
  readonly employee_id: string
  readonly work_date: string
  readonly expected_revision: number
  readonly status: AttendanceStatus | null
  readonly late: boolean
  readonly early_leave: boolean
  readonly note?: string
}

/** A day that changed after it was reviewed, with what it holds now. */
export interface RowConflict {
  readonly employee_id: string
  readonly work_date: string
  readonly current: AttendanceCell | null
}

/** Saving stopped because some rows changed; nothing was written. */
export class RowsConflictError extends HrApiError {
  constructor(message: string, readonly conflicts: readonly RowConflict[]) {
    super(409, message)
    this.name = 'RowsConflictError'
  }
}

/**
 * Save several reviewed days together, or none of them.
 * @param rows - the reviewed days.
 * @returns how many were saved.
 */
export async function saveRows(rows: readonly RowChange[]): Promise<{ readonly saved: number }> {
  const response = await fetch(new URL('hr-archive/api/workbench/attendance/rows', document.baseURI), {
    credentials: 'same-origin', method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows, source: 'week' }),
  })
  const body = await response.json().catch(() => ({})) as { detail?: unknown; conflicts?: RowConflict[]; saved?: number }
  if (response.ok) return { saved: body.saved ?? 0 }
  const detail = typeof body.detail === 'string' ? body.detail : Array.isArray(body.detail) ? 'invalid' : 'request failed'
  if (response.status === 409 && Array.isArray(body.conflicts)) throw new RowsConflictError(detail, body.conflicts)
  throw new HrApiError(response.status, detail)
}

/**
 * Address of the month workbook for every matching employee.
 * @param query - month and filters.
 */
export function exportAddress(query: AttendanceQuery): string {
  return new URL(`hr-archive/api/workbench/attendance/export?${filterParams(query)}`, document.baseURI).href
}
