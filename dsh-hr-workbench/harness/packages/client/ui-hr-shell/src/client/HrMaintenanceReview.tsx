/** Open an explicit human confirmation bubble from the compact Workbench review card. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, IconCheckOutlineRegular, IconChecklistOutlineRegular, IconFolderOpenOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrReview, HrReviewAction } from './api.ts'
import css from './HrReviewTail.module.css'

const verbs = {
  employee_edit: 'maintenanceEmployeeEdit', file_void: 'maintenanceFileVoid', file_restore: 'maintenanceFileRestore',
  task_add: 'maintenanceTaskAdd', task_edit: 'maintenanceTaskEdit', task_complete: 'maintenanceTaskComplete',
  task_reopen: 'maintenanceTaskReopen', task_delete: 'maintenanceTaskDelete',
  attendance_add: 'maintenanceAttendanceAdd', attendance_edit: 'maintenanceAttendanceEdit',
  attendance_clear: 'maintenanceAttendanceClear',
} as const
const fields = {
  workplace_seat: 'maintenanceSeat', extension: 'maintenanceExtension', job_level: 'maintenanceLevel',
  status: 'maintenanceStatus', reason: 'maintenanceReason', title: 'maintenanceTaskTitle',
  due_date: 'maintenanceDueDate', due_time: 'maintenanceDueTime', owner: 'maintenanceOwner',
  attendance_late: 'maintenanceAttendanceLate', attendance_early: 'maintenanceAttendanceEarly',
} as const
const stateLabels = { pending: 'reviewPending', applied: 'reviewApplied', cancelled: 'reviewCancelled',
  expired: 'reviewExpired', stale: 'reviewStale', executing: 'cloudExecuting', uncertain: 'cloudUncertain', failed: 'cloudFailed' } as const
const values = { active: 'maintenanceActive', voided: 'maintenanceVoided', pending: 'maintenancePending',
  completed: 'maintenanceCompleted', deleted: 'maintenanceDeleted', unregistered: 'maintenanceAttendanceUnregistered',
  present: 'maintenanceAttendancePresent', absent: 'maintenanceAttendanceAbsent', rest: 'maintenanceAttendanceRest',
  personal_leave: 'maintenanceAttendancePersonalLeave', sick_leave: 'maintenanceAttendanceSickLeave',
  business_trip: 'maintenanceAttendanceBusinessTrip', yes: 'maintenanceAttendanceYes', no: 'maintenanceAttendanceNo' } as const

/**
 * Render a compact card with an anchored, dismissible human review bubble.
 * @param props - Current reviewed values, status and explicit review actions.
 * @returns The status card and its top-layer preview.
 */
export function HrMaintenanceReview({ review, busy, invalid, unknown, dispatch, t }: PropsLocale<'hrShell'> & {
  review: HrReview
  busy: boolean
  invalid: string | undefined
  unknown: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
}) {
  const id = useId()
  const bubble = useRef<HTMLDivElement>(null)
  const [edited, setEdited] = useState<Readonly<Record<string, string>>>()
  const draft = review.maintenance_draft
  const receipt = review.receipt
  const applied = review.status === 'applied' && receipt !== undefined
  const operation = draft?.operation ?? receipt?.maintenance?.operation
  const clearingAttendance = operation === 'attendance_clear'
  const title = operation ? t(verbs[operation]) : t('maintenanceReview')
  const subject = draft?.title ?? receipt?.maintenance?.title
  const pending = Boolean(draft) && review.status === 'pending' && !unknown
  const changes = draft?.changes ?? []

  useEffect(() => {
    if ((review.status === 'applied' || review.status === 'cancelled') && bubble.current?.matches(':popover-open')) {
      bubble.current.hidePopover()
    }
  }, [review.status])

  function value(key: string, text: string | null): string {
    if (!text) return t('maintenanceEmpty')
    if ((key === 'status' || key === 'attendance_late' || key === 'attendance_early') && Object.hasOwn(values, text)) {
      return t(values[text as keyof typeof values])
    }
    return text
  }

  return <section className={css.card} aria-label={t('reviewTitle')} data-hr-review={review.id}
    data-receipt={applied ? 'applied' : undefined}>
    <button type="button" className={css.maintenanceCard} {...{ popovertarget: id }}
      aria-label={t('maintenanceOpen', { title })} aria-haspopup="dialog"
      onClick={() => { setEdited(undefined); void dispatch({ verb: 'read' }) }}>
      <span className={css.maintenanceSummary}><strong>{title}</strong>{subject && <span className={css.detail}>{subject}</span>}</span>
      <span role="status" className={css.detail}>{applied
        ? <Tag tone="success" className={css.receiptStatus}><IconCheckOutlineRegular size={12} />{t('reviewApplied')}</Tag>
        : t(stateLabels[review.status])}</span>
    </button>
    {review.reason === 'target' && <p className={css.notice} role="alert">{t('maintenanceStale')}</p>}
    {invalid && <p className={css.notice} role="alert">{invalid}</p>}
    {unknown && <p className={css.notice} role="alert">{t('reviewUnknown')}</p>}
    {receipt && <footer className={css.receiptLinks}>
      <a data-primary="" href={receipt.workbench_href} target="_blank" rel="noreferrer">
        <IconFolderOpenOutlineRegular size={14} /><span>{t('maintenanceOpenRecord')}</span>
      </a>
      <a href={receipt.audit_href} target="_blank" rel="noreferrer">
        <IconChecklistOutlineRegular size={14} /><span>{t('reviewAudit')}</span>
      </a>
      {receipt.documents?.map(document => <a key={document.href} href={document.href} target="_blank" rel="noreferrer"><span>{document.name}</span></a>)}
    </footer>}
    <div ref={bubble} id={id} className={css.maintenanceBubble} {...{ popover: 'auto' }} role="dialog" aria-labelledby={`${id}-title`}>
      <header className={css.header}>
        <strong id={`${id}-title`}>{title}</strong>
        <button type="button" className={css.closeBubble} {...{ popovertarget: id, popovertargetaction: 'hide' }}>{t('maintenanceClose')}</button>
      </header>
      {subject && <p className={css.maintenanceSubject}>{subject}</p>}
      {draft?.employee && draft.employee !== subject && <p className={css.detail}>{draft.employee}</p>}
      {draft?.category && <p className={css.detail}>{draft.category}</p>}
      {pending && <p className={css.detail}>{t('reviewDeadline', { time: new Intl.DateTimeFormat(undefined, {
        dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Singapore',
      }).format(new Date(review.expires_at * 1000)) })}</p>}
      {changes.length > 0 && <div className={css.changeTable} role="table" aria-label={t('maintenanceDifferences')}>
        <div role="row"><span role="columnheader">{t('maintenanceField')}</span>
          <span role="columnheader">{t('maintenanceBefore')}</span><span role="columnheader">{t('maintenanceAfter')}</span></div>
        {changes.map(change => <div role="row" key={change.key}>
          <span role="rowheader">{t(fields[change.key])}</span>
          <span role="cell">{value(change.key, change.before)}</span>
          <span role="cell">{edited && change.edit ? <input aria-label={t(fields[change.key])}
            type={change.edit === 'due_date' ? 'date' : change.edit === 'due_time' ? 'time' : 'text'}
            maxLength={change.edit === 'reason' ? 160 : change.edit === 'new_title' ? 100 : 240}
            value={edited[change.edit] ?? ''} disabled={busy}
            onChange={(event) => { if (change.edit) setEdited({ ...edited, [change.edit]: event.currentTarget.value }) }} />
            : value(change.key, change.after)}</span>
        </div>)}
      </div>}
      {pending ? <p>{t(clearingAttendance ? 'maintenanceAttendanceClearQuestion' : 'maintenanceQuestion')}</p>
        : <p>{t(stateLabels[review.status])}</p>}
      {review.reason === 'version' && <p role="alert">{t('reviewChanged')}</p>}
      {review.reason === 'target' && <p role="alert">{t('maintenanceStale')}</p>}
      {invalid && <p role="alert">{invalid}</p>}
      {unknown && <p role="alert">{t('reviewUnknown')}</p>}
      {receipt && <p className={css.detail}>{t('maintenanceExecuted', { name: receipt.executed_by,
        time: new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Singapore' }).format(new Date(receipt.executed_at)),
      })}</p>}
      {pending && <footer className={css.actions}>
        {edited ? <Button variant="primary" disabled={busy} onClick={() => {
          void dispatch({ verb: 'revise', version: review.version, maintenance_form: { changes: edited } })
        }}>{t('reviewSave')}</Button> : <>
          <Button variant="primary" disabled={busy} onClick={() => {
            void dispatch({ verb: 'confirm', version: review.version, acknowledged: true })
          }}>{t(clearingAttendance ? 'maintenanceAttendanceConfirmClear' : 'maintenanceConfirm')}</Button>
          {changes.some(change => change.edit) && <Button variant="outline" disabled={busy} onClick={() => {
            setEdited(Object.fromEntries(changes.flatMap(change => change.edit ? [[change.edit, change.after ?? '']] : [])))
          }}>{t('reviewRevise')}</Button>}
        </>}
        <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version: review.version }) }}>{t('reviewCancel')}</Button>
      </footer>}
    </div>
  </section>
}
