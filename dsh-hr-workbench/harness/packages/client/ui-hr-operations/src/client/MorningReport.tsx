/** Manage the morning report schedule, delivery history and manual delivery. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { OperationError, post, request, showError } from './api.ts'
import { unavailableReportMessage, type ReportAvailability } from './morning-report-state.ts'
import type { Common } from './OperationsPage.tsx'
import shared from './operations.module.css'
import styles from './MorningReport.module.css'

type Status = 'sending' | 'sent' | 'failed' | 'unknown' | 'missed'
/** One day's delivery. */
interface Delivery {
  readonly day: string
  readonly status: Status
  readonly trigger: 'schedule' | 'manual'
  readonly created_at: string
  readonly sent_at: string | null
  readonly error: string
  readonly summary: Readonly<Record<string, number>> | null
}
/** When the report goes out and how much the group card shows. */
type DaysMode = 'fixed' | 'attendance'
interface Schedule {
  readonly send_at: string
  readonly latest_at: string
  readonly weekdays: readonly number[]
  readonly detail: string
  readonly revision?: number
  readonly automatic?: boolean
  readonly days_mode?: DaysMode
}
interface ScheduleDraft {
  readonly revision: number
  readonly automatic: boolean
  readonly days_mode: DaysMode
  readonly send_at: string
  readonly latest_at: string
  readonly weekdays: readonly number[]
}
/** Whether the report is configured, and its recent deliveries. */
interface ReportState extends ReportAvailability {
  readonly today: string
  readonly today_status?: Status | null
  readonly schedule: Schedule | null
  readonly history: readonly Delivery[]
}
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
const STATUS_KEY = { sending: 'morningSending', sent: 'morningSent', failed: 'morningFailed', unknown: 'morningUnknown', missed: 'morningMissed' } as const

function draftOf(schedule: Schedule): ScheduleDraft | null {
  return schedule.revision === undefined ? null : { revision: schedule.revision, automatic: schedule.automatic ?? true,
    days_mode: schedule.days_mode ?? 'fixed', send_at: schedule.send_at, latest_at: schedule.latest_at, weekdays: schedule.weekdays }
}

/**
 * Draw the morning report section for an access administrator.
 * @param props - copy and session recovery.
 * @returns the section.
 */
export function MorningReport({ t, reauth }: Common): ReactNode {
  const [state, setState] = useState<ReportState | null>(null)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState<Delivery | null>(null)
  const [draft, setDraft] = useState<ScheduleDraft | null>(null)
  const [scheduleProblem, setScheduleProblem] = useState('')
  const [scheduleConflict, setScheduleConflict] = useState(false)
  const formId = useId()
  const historyTitle = useRef<HTMLHeadingElement>(null)
  const focusHistoryAfterDelete = useRef(false)

  const load = useCallback(async (): Promise<ReportState | null> => {
    try {
      const result = await request<ReportState>('morning-report')
      setState(result)
      setFailure('')
      return result
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
      return null
    }
  }, [t, reauth])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!deleting && focusHistoryAfterDelete.current) {
      focusHistoryAfterDelete.current = false
      historyTitle.current?.focus()
    }
  }, [deleting])

  const todayStatus = state?.today_status ?? state?.history.find(item => item.day === state.today)?.status
  const canSend = state?.state === 'ready' && (!todayStatus || ['failed', 'unknown', 'missed'].includes(todayStatus))

  async function send(): Promise<void> {
    if (!state) return
    setBusy(true)
    try {
      const result = await post<{ status: Status; error: string }>('morning-report/send',
        { day: state.today, confirm_resend: todayStatus === 'unknown' })
      setConfirming(false)
      setNotice(result.status === 'sent' ? t('morningSentNotice') : `${t(STATUS_KEY[result.status])}：${result.error}`)
      await load()
    } catch (error) {
      setConfirming(false)
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  async function deleteDelivery(item: Delivery): Promise<void> {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await post('morning-report/history/delete', { day: item.day, created_at: item.created_at })
      setState(current => current && { ...current, history: current.history.filter(row => row.day !== item.day) })
      setNotice(t('morningDeleteNotice'))
      focusHistoryAfterDelete.current = true
      await load()
    } catch (error) {
      if (error instanceof OperationError && error.status === 409) await load()
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setDeleting(null)
      setBusy(false)
    }
  }

  function openSchedule(schedule: Schedule | null): void {
    setScheduleProblem('')
    setScheduleConflict(false)
    setDraft(schedule ? draftOf(schedule) : null)
  }

  function editSchedule(fields: ScheduleDraft): void {
    setScheduleProblem('')
    setDraft(fields)
  }

  async function reloadSchedule(): Promise<void> {
    setBusy(true)
    try {
      const result = await load()
      if (result) openSchedule(result.schedule)
    } finally { setBusy(false) }
  }

  async function updateSchedule(fields: ScheduleDraft): Promise<void> {
    const schedule = await post<Schedule>('morning-report/schedule', fields)
    setState(current => current && { ...current, schedule })
  }

  async function toggleAutomatic(fields: ScheduleDraft): Promise<void> {
    if (busy) return
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      await updateSchedule({ ...fields, automatic: !fields.automatic })
    } catch (error) {
      if (error instanceof OperationError && error.status === 409) await load()
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  async function saveSchedule(fields: ScheduleDraft): Promise<void> {
    if (busy || scheduleConflict) return
    if (!fields.send_at || !fields.latest_at || fields.latest_at <= fields.send_at) {
      setScheduleProblem(t('morningTimeOrder'))
      return
    }
    if (fields.days_mode === 'fixed' && !fields.weekdays.length) {
      setScheduleProblem(t('morningChooseDay'))
      return
    }
    setBusy(true)
    setScheduleProblem('')
    try {
      await updateSchedule(fields)
      setDraft(null)
      setNotice(t('morningScheduleSaved'))
    } catch (error) {
      setScheduleConflict(error instanceof OperationError && error.status === 409)
      showError(error, t('failure'), reauth, setScheduleProblem)
    } finally { setBusy(false) }
  }

  if (!state) return failure ? <div className={styles.initialError}>
    <p role="alert">{failure}</p><Button variant="outline" onClick={() => { setFailure(''); void load() }}>{t('retry')}</Button>
  </div> : <p role="status">{t('loading')}</p>
  const weekdayLabels = t('morningWeekdayNames').split(',')
  const schedule = state.schedule
  const currentDraft = schedule ? draftOf(schedule) : null
  const counts = (summary: Delivery['summary']): string => summary
    ? t('morningCounts', { overdue: summary.overdue ?? 0, today: summary.today ?? 0, sync: summary.sync ?? 0, materials: summary.materials ?? 0 })
    : ''
  return <section className={styles.morning} aria-label={t('morning')}>
    <header className={styles.toolbar}>
      <h2>{t('morning')}</h2>
      <div className={shared.actions}>
        {schedule?.revision !== undefined ? <Button variant="outline" disabled={busy}
          onClick={() => { openSchedule(schedule) }}>{t('morningEditSchedule')}</Button> : null}
        <Button variant="primary" disabled={busy || !canSend} onClick={() => { setConfirming(true) }}>{t('morningSend')}</Button>
      </div>
    </header>
    {state.state === 'ready' && schedule ? <div className={styles.schedule}>
      <div className={styles.scheduleHeader}>
        <p role="status">{t(schedule.automatic === false ? 'morningAutomaticOff' : 'morningAutomaticOn')}</p>
        {currentDraft ? <Button variant="outline" size="sm" disabled={busy} onClick={() => { void toggleAutomatic(currentDraft) }}>
          {t(currentDraft.automatic ? 'morningPauseAutomatic' : 'morningResumeAutomatic')}
        </Button> : null}
      </div>
      <dl className={styles.scheduleFields}>
        <div><dt>{t('morningDaysMode')}</dt><dd>{schedule.days_mode === 'attendance' ? t('morningAttendanceDays')
          : schedule.weekdays.map(day => weekdayLabels[day - 1]).join(t('morningDaySeparator'))}</dd></div>
        <div><dt>{t('morningScheduleWindow')}</dt><dd>
          <span>{schedule.send_at} – {schedule.latest_at}</span><span className={styles.scheduleZone}>{t('morningScheduleZone')}</span>
        </dd></div>
        <div><dt>{t('morningGroupContent')}</dt><dd>{t(schedule.detail === 'counts' ? 'morningDetailCounts' : 'morningDetailNames')}</dd></div>
      </dl>
    </div> : <p className={shared.warning}>{unavailableReportMessage(state, t)}</p>}
    {failure ? <p role="alert" className={shared.warning}>{failure}</p> : null}
    {notice ? <p role="status" className={styles.notice}>{notice}</p> : null}
    <section className={styles.history} aria-label={t('morningHistory')}>
      <h3 ref={historyTitle} tabIndex={-1}>{t('morningHistory')}</h3>
      {state.history.length ? <ol className={styles.historyList} role="list">
        {state.history.map(item => <li className={styles.historyItem} key={item.day}>
          <div className={styles.historyHeadline}>
            <time dateTime={item.day}>{item.day}</time>
            <div className={styles.historyActions}>
              <span className={styles.morningStatus} data-status={item.status}>{t(STATUS_KEY[item.status])}</span>
              <Button variant="ghost" size="sm" disabled={busy || item.status === 'sending'}
                aria-label={t('morningDeleteDate', { day: item.day })} onClick={() => { setDeleting(item) }}>
                {t('morningDelete')}
              </Button>
            </div>
          </div>
          <p>{t(item.trigger === 'manual' ? 'morningManual' : 'morningSchedule')}</p>
          {item.summary ? <p className={styles.historyDetail}>{counts(item.summary)}</p> : null}
          {item.error ? <p className={styles.historyDetail}>{item.error}</p> : null}
          {item.status === 'unknown' ? <p className={styles.historyDetail}>{t('morningCheckGroup')}</p> : null}
        </li>)}
      </ol> : <p className={styles.historyEmpty}>{t('morningNoHistory')}</p>}
    </section>
    <Modal className="hr-workbench-dialog" open={draft !== null} onClose={() => { if (!busy) setDraft(null) }}
      title={t('morningEditSchedule')} closeLabel={t('close')}
      footer={<div className={shared.actions}>
        <Button variant="outline" disabled={busy} onClick={() => { setDraft(null) }}>{t('cancel')}</Button>
        {scheduleConflict ? <Button variant="outline" disabled={busy} onClick={() => { void reloadSchedule() }}>{t('morningReloadSchedule')}</Button>
          : <Button type="submit" form={formId} variant="primary" disabled={busy || !draft}>{t('morningSaveSchedule')}</Button>}
      </div>}>
      {draft ? <form id={formId} onSubmit={(event) => { event.preventDefault(); void saveSchedule(draft) }}>
        <fieldset className={styles.morningForm} disabled={busy || scheduleConflict}>
          <div className={styles.morningTimeFields}>
            <label>{t('morningSendAt')}<input type="time" value={draft.send_at}
              onChange={(event) => { editSchedule({ ...draft, send_at: event.target.value }) }} /></label>
            <label>{t('morningLatestAt')}<input type="time" value={draft.latest_at}
              onChange={(event) => { editSchedule({ ...draft, latest_at: event.target.value }) }} /></label>
          </div>
          <p className={shared.muted}>{t('morningTimeZone')}</p>
          <label className={styles.morningDaysMode}>{t('morningDaysMode')}
            <select value={draft.days_mode} onChange={(event) => { editSchedule({ ...draft,
              days_mode: event.target.value === 'attendance' ? 'attendance' : 'fixed' }) }}>
              <option value="fixed">{t('morningFixedDays')}</option><option value="attendance">{t('morningAttendanceDays')}</option>
            </select>
          </label>
          {draft.days_mode === 'fixed' ? <div className={styles.morningWeekdays} role="group" aria-label={t('morningFixedDays')}>
            {WEEKDAYS.map(day => <label key={day}>
              <input type="checkbox" checked={draft.weekdays.includes(day)} onChange={(event) => { editSchedule({ ...draft, weekdays:
                event.target.checked ? [...draft.weekdays, day] : draft.weekdays.filter(value => value !== day) }) }} />
              {weekdayLabels[day - 1]}
            </label>)}
          </div> : <p className={shared.muted}>{t('morningAttendanceHint')}</p>}
        </fieldset>
      </form> : null}
      {scheduleProblem ? <p role="alert" className={shared.warning}>{scheduleProblem}</p> : null}
    </Modal>
    <Modal className="hr-workbench-dialog" open={confirming} onClose={() => { if (!busy) setConfirming(false) }}
      title={t('morningSendTitle')} closeLabel={t('close')}
      description={todayStatus === 'unknown' ? t('morningResendUnknown') : t('morningSendHint')}
      footer={<div className={shared.actions}>
        <Button variant="outline" disabled={busy} onClick={() => { setConfirming(false) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => { void send() }}>{t('morningSend')}</Button>
      </div>} />
    <Modal className="hr-workbench-dialog" open={deleting !== null} onClose={() => { if (!busy) setDeleting(null) }}
      title={t('morningDeleteTitle')} closeLabel={t('close')}
      {...(deleting ? { description: t('morningDeleteHint', { day: deleting.day }) } : {})}
      footer={<div className={shared.actions}>
        <Button variant="outline" disabled={busy} onClick={() => { setDeleting(null) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy || !deleting} onClick={() => { if (deleting) void deleteDelivery(deleting) }}>
          {t('morningDelete')}
        </Button>
      </div>} />
  </section>
}
