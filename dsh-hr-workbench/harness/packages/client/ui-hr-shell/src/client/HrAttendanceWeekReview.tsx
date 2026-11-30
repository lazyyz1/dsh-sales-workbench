/** The weekly attendance review card: listed days with the reviewer's choices, saved and confirmed as one batch. */
import { useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrAttendanceStatus, HrAttendanceValues, HrAttendanceWeekRow, HrReview, HrReviewAction, HrWeekRowChoice } from './api.ts'
import css from './HrReviewTail.module.css'

const STATUSES: readonly HrAttendanceStatus[] = ['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent']
const STATUS_KEY = {
  present: 'maintenanceAttendancePresent', personal_leave: 'maintenanceAttendancePersonalLeave', sick_leave: 'maintenanceAttendanceSickLeave',
  business_trip: 'maintenanceAttendanceBusinessTrip', rest: 'maintenanceAttendanceRest', absent: 'maintenanceAttendanceAbsent',
} as const
const STATE_KEY = { pending: 'reviewPending', applied: 'reviewApplied', cancelled: 'reviewCancelled', expired: 'reviewExpired',
  stale: 'reviewStale', executing: 'cloudExecuting', uncertain: 'cloudUncertain', failed: 'cloudFailed' } as const
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

const dayLabel = (date: string): string =>
  `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日 周${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}`
const same = (a: HrAttendanceValues | null, b: HrAttendanceValues | null): boolean =>
  a === b || (a !== null && b !== null && a.status === b.status && a.late === b.late && a.early_leave === b.early_leave)
const choiceOf = (row: HrAttendanceWeekRow): HrWeekRowChoice => ({
  key: row.key, status: row.target?.status ?? null, late: row.target?.late ?? false, early_leave: row.target?.early_leave ?? false,
  selected: row.selected,
})
const changes = (row: HrAttendanceWeekRow, choice: HrWeekRowChoice): boolean =>
  choice.status !== null && !same(row.current, { status: choice.status, late: choice.late, early_leave: choice.early_leave })

/**
 * Render the weekly card with editable rows while it is pending, and its outcome afterwards.
 * @param props - The review, its request state and the versioned actions.
 * @returns The card.
 */
export function HrAttendanceWeekReview({ review, busy, invalid, unknown, dispatch, t }: PropsLocale<'hrShell'> & {
  review: HrReview
  busy: boolean
  invalid: string | undefined
  unknown: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
}) {
  const draft = review.attendance_week
  const [edits, setEdits] = useState<Readonly<Record<string, HrWeekRowChoice>>>({})
  const rows = draft?.rows ?? []
  const choice = (row: HrAttendanceWeekRow): HrWeekRowChoice => edits[row.key] ?? choiceOf(row)
  const dirty = Object.keys(edits).length > 0
  const chosen = rows.filter((row) => { const value = choice(row); return value.selected && changes(row, value) })
  const conflicts = rows.filter(row => row.conflict).length

  const valueLabel = (value: HrAttendanceValues | null): string => {
    if (!value?.status) return t('maintenanceAttendanceUnregistered')
    const flags = [value.late ? t('maintenanceAttendanceLate') : '', value.early_leave ? t('maintenanceAttendanceEarly') : ''].filter(Boolean)
    return t(STATUS_KEY[value.status]) + (flags.length ? `（${flags.join('、')}）` : '')
  }
  const edit = (row: HrAttendanceWeekRow, next: Partial<HrWeekRowChoice>): void => {
    const merged = { ...choice(row), ...next }
    const status = merged.status
    const value = { ...merged, late: status === 'present' && merged.late, early_leave: status === 'present' && merged.early_leave }
    const selected = 'selected' in next ? value.selected && changes(row, value) : changes(row, value)
    setEdits({ ...edits, [row.key]: { ...value, selected } })
  }
  const save = async (): Promise<void> => {
    await dispatch({ verb: 'revise', version: review.version, week_form: { rows: rows.map(choice) } })
    setEdits({})
  }
  const summary = useMemo(() => {
    const groups = new Map<string, number>()
    for (const row of chosen) {
      const value = choice(row)
      const label = `${valueLabel(row.current)} → ${valueLabel({ status: value.status, late: value.late, early_leave: value.early_leave })}`
      groups.set(label, (groups.get(label) ?? 0) + 1)
    }
    return [...groups]
  }, [chosen, edits])

  const section = (name: 'abnormal' | 'missing') => {
    const items = rows.filter(row => row.section === name)
    if (!items.length) return null
    return <div className={css.weekSection}>
      <strong>{t(name === 'abnormal' ? 'weekCardAbnormal' : 'weekCardMissing')} · {items.length}</strong>
      <table className={css.weekTable}>
        <tbody>{items.map((row) => {
          const value = choice(row)
          const label = `${row.name} ${dayLabel(row.date)}`
          return <tr key={row.key} data-conflict={row.conflict} data-changed={changes(row, value)}>
            <td><input type="checkbox" aria-label={t('weekCardSelect', { label })} checked={value.selected}
              disabled={busy || !changes(row, value)} onChange={(event) => { edit(row, { selected: event.target.checked }) }} /></td>
            <td>{row.name}<small>{row.number}</small></td>
            <td>{dayLabel(row.date)}</td>
            <td>{valueLabel(row.current)}{row.conflict ? <small className={css.weekConflict}>{t('weekCardConflictRow')}</small> : null}</td>
            <td>
              <select aria-label={t('weekCardTarget', { label })} value={value.status ?? ''} disabled={busy}
                onChange={(event) => { edit(row, { status: (event.target.value || null) as HrAttendanceStatus | null }) }}>
                {name === 'missing' ? <option value="">{t('weekCardUndecided')}</option> : null}
                {STATUSES.map(status => <option key={status} value={status}>{t(STATUS_KEY[status])}</option>)}
              </select>
              {value.status === 'present' ? <span className={css.weekFlags}>
                <label><input type="checkbox" checked={value.late} disabled={busy}
                  onChange={(event) => { edit(row, { late: event.target.checked }) }} />{t('maintenanceAttendanceLate')}</label>
                <label><input type="checkbox" checked={value.early_leave} disabled={busy}
                  onChange={(event) => { edit(row, { early_leave: event.target.checked }) }} />{t('maintenanceAttendanceEarly')}</label>
              </span> : null}
            </td>
          </tr>
        })}</tbody>
      </table>
    </div>
  }

  const receipt = review.receipt?.attendance_week
  return <section className={css.card} aria-label={t('weekCardTitle')} data-hr-review={review.id}>
    <header className={css.header}>
      <div>
        <strong>{t('weekCardTitle')}</strong>
        {draft ? <span className={css.detail}>{dayLabel(draft.start)} – {dayLabel(draft.end)}{draft.department ? ` · ${draft.department}` : ''}</span> : null}
      </div>
      <span role="status" className={css.detail}>{t(STATE_KEY[review.status])}</span>
    </header>
    {invalid ? <p className={css.notice} role="alert">{invalid}</p> : null}
    {unknown ? <p className={css.notice} role="alert">{t('reviewUnknown')}</p> : null}
    {review.reason === 'version' ? <p className={css.notice} role="alert">{t('reviewChanged')}</p> : null}
    {review.reason === 'conflict' ? <p className={css.notice} role="alert">{t('weekCardConflicts', { count: String(conflicts) })}</p> : null}
    {draft && review.status === 'pending' ? <>
      <p className={css.detail}>{t('weekCardCounts', { abnormal: String(draft.counts.abnormal), missing: String(draft.counts.missing) })}</p>
      {draft.ignored.length ? <ul className={css.items}>{draft.ignored.map(item =>
        <li key={`${item.employee_number}:${item.work_date}`} className={css.row}>
          {t('weekCardIgnored', { number: item.employee_number, date: dayLabel(item.work_date), status: item.status, reason: item.reason })}
        </li>)}</ul> : null}
      {section('abnormal')}
      {section('missing')}
      {chosen.length ? <ul className={css.items}>{summary.map(([label, count]) =>
        <li key={label} className={css.row}><span>{label}</span><span className={css.detail}>{count}</span></li>)}</ul> : null}
      <footer className={css.actions}>
        {dirty ? <Button variant="outline" disabled={busy} onClick={() => { void save() }}>{t('weekCardSave')}</Button> : null}
        <Button variant="primary" disabled={busy || dirty || !chosen.length}
          onClick={() => { void dispatch({ verb: 'confirm', version: review.version }) }}>
          {t('weekCardConfirm', { count: String(chosen.length) })}
        </Button>
        <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version: review.version }) }}>{t('reviewCancel')}</Button>
      </footer>
      {dirty ? <p className={css.detail}>{t('weekCardSaveFirst')}</p> : null}
    </> : null}
    {review.receipt && receipt ? <>
      <p>{t('weekCardReceipt', { count: String(review.receipt.count), name: review.receipt.executed_by })}</p>
      <ul className={css.items}>{Object.entries(receipt.changes).map(([label, count]) =>
        <li key={label} className={css.row}><span>{label}</span><span className={css.detail}>{count}</span></li>)}</ul>
      <footer className={css.actions}>
        <a href={review.receipt.workbench_href} target="_blank" rel="noreferrer">{t('reviewWorkbench')}</a>
        <a href={review.receipt.audit_href} target="_blank" rel="noreferrer">{t('reviewAudit')}</a>
      </footer>
    </> : null}
  </section>
}
