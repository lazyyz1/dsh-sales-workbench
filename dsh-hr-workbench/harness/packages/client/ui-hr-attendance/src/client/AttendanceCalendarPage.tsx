/** Configure the company's workweek and inspect the next four Saturdays. */
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  HrApiError, readCalendarSettings, saveCalendarOverride, saveCalendarSettings,
  type AttendanceCalendarMode, type AttendanceCalendarSettings,
} from './api.ts'
import css from './AttendanceCalendarPage.module.css'

type Props = PropsRuntime<'hr.page'> & PropsLocale<'hrAttendance'> & PropsRenderFactories
type Area = 'pattern' | 'adjustment'
const PAGE_SIZE = 10
const MODES = [
  { value: 'double_weekend', titleKey: 'calendarDouble', hintKey: 'calendarDoubleHint' },
  { value: 'alternating_saturday', titleKey: 'calendarAlternating', hintKey: 'calendarAlternatingHint' },
] as const

/**
 * Render the attendance settings form and the active Saturday schedule.
 * @param props - the workbench login and localized page factories.
 * @returns the settings page.
 */
export function AttendanceCalendarPage({ t, reauth, epoch, renderFactorySlot }: Props): ReactNode {
  const [settings, setSettings] = useState<AttendanceCalendarSettings | null>(null)
  const [mode, setMode] = useState<AttendanceCalendarMode>('double_weekend')
  const [anchor, setAnchor] = useState('')
  const [overrideDay, setOverrideDay] = useState('')
  const [overrideWorking, setOverrideWorking] = useState(false)
  const [page, setPage] = useState(1)
  const [attempt, retry] = useState(0)
  const [problem, setProblem] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [area, setArea] = useState<Area>('pattern')
  const baseId = useId()

  useEffect(() => {
    const controller = new AbortController()
    setSettings(null)
    setProblem('')
    setSaved(false)
    setStale(false)
    void readCalendarSettings(controller.signal).then(result => {
      if (controller.signal.aborted) return
      setSettings(result)
      setMode(result.mode ?? 'double_weekend')
      setAnchor(result.working_saturday ?? '')
      setOverrideDay(result.today)
      setPage(1)
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setProblem(error instanceof Error ? error.message : String(error))
    })
    return () => { controller.abort() }
  }, [epoch, attempt, reauth])

  const saturday = mode === 'alternating_saturday' ? anchor : null
  const canSave = settings !== null && !busy && !stale
    && (settings.mode !== mode || settings.working_saturday !== saturday)

  async function commit(target: Area, write: () => Promise<AttendanceCalendarSettings>): Promise<void> {
    if (busy || stale) return
    setArea(target)
    setBusy(true)
    setProblem('')
    setSaved(false)
    try {
      setSettings(await write())
      setSaved(true)
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else {
        setStale(error instanceof HrApiError && error.status === 409)
        setProblem(error instanceof Error ? error.message : String(error))
      }
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (!settings || !canSave) return
    if (saturday !== null && (!saturday || new Date(`${saturday}T00:00:00Z`).getUTCDay() !== 6)) {
      setArea('pattern')
      setProblem(t('calendarInvalidSaturday'))
      return
    }
    void commit('pattern', () => saveCalendarSettings({ revision: settings.revision, mode, working_saturday: saturday }))
  }

  function changeOverride(day: string, working: boolean | null): void {
    if (!settings || !day) return
    void commit('adjustment', () => saveCalendarOverride({ revision: settings.revision, day, working }))
  }

  const feedback = (target: Area): ReactNode => area === target ? <>
    {problem ? <p className={css.problem} role="alert">{problem}</p> : null}
    {stale ? <Button variant="outline" onClick={() => { retry(value => value + 1) }}>{t('calendarReload')}</Button> : null}
    {saved ? <p className={css.success} role="status">{t('calendarSaved')}</p> : null}
  </> : null
  const overrides = settings?.overrides ?? []
  const pageCount = Math.max(1, Math.ceil(overrides.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)

  return <section className={css.page} aria-labelledby={`${baseId}-title`}>
    <h1 id={`${baseId}-title`}>{t('calendarSettings')}</h1>
    {!settings ? (problem ? renderFactorySlot('hr.ui.state', { kind: 'error', message: problem,
      action: { label: t('retry'), onClick: () => { retry(value => value + 1) } } })
      : renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 4 })) : <>
      <form className={css.card} onSubmit={submit}>
        <fieldset disabled={busy}>
          <legend>{t('calendarMode')}</legend>
          <div className={css.options}>
            {MODES.map(option => <label className={css.option} data-selected={mode === option.value} key={option.value}>
              <input type="radio" name={`${baseId}-mode`} value={option.value} checked={mode === option.value}
                onChange={() => { setMode(option.value); if (!stale && area === 'pattern') { setSaved(false); setProblem('') } }} />
              <span><strong>{t(option.titleKey)}</strong><small>{t(option.hintKey)}</small></span>
            </label>)}
          </div>
          {mode === 'alternating_saturday' ? <div className={css.anchor}>
            <label htmlFor={`${baseId}-anchor`}>{t('calendarAnchor')}</label>
            <input id={`${baseId}-anchor`} type="date" required value={anchor} aria-describedby={`${baseId}-anchor-help`}
              onChange={event => { setAnchor(event.target.value); if (!stale && area === 'pattern') { setSaved(false); setProblem('') } }} />
            <p id={`${baseId}-anchor-help`}>{t('calendarAnchorHint')}</p>
          </div> : null}
        </fieldset>
        <div className={css.footer}>
          <p>{t('calendarEffectiveHint')}</p>
          <Button type="submit" variant="primary" disabled={!canSave}>{t(busy ? 'saving' : 'calendarSave')}</Button>
        </div>
        {feedback('pattern')}
      </form>
      <section className={css.card} aria-labelledby={`${baseId}-preview`}>
        <div className={css.previewHead}>
          <h2 id={`${baseId}-preview`}>{t('calendarPreview')}</h2>
          <p>{settings.effective_from ? t('calendarEffective', { date: settings.effective_from }) : t('calendarDefault')}</p>
        </div>
        <ul className={css.saturdays} role="list">
          {settings.saturdays.map(day => <li key={day.date}>
            <time dateTime={day.date}>{day.date}</time>
            <span data-working={day.working}>{t(day.working ? 'calendarWorking' : 'calendarDayOff')}</span>
            {day.adjusted ? <small>{t('calendarAdjusted')}</small> : null}
          </li>)}
        </ul>
      </section>
      <section className={css.card} aria-labelledby={`${baseId}-adjustments`}>
        <h2 id={`${baseId}-adjustments`}>{t('calendarAdjustments')}</h2>
        <p>{t('calendarAdjustmentsHint')}</p>
        <form className={css.adjustForm} onSubmit={event => { event.preventDefault(); changeOverride(overrideDay, overrideWorking) }}>
          <label>{t('calendarAdjustDate')}<input type="date" required value={overrideDay} disabled={busy}
            onChange={event => { setOverrideDay(event.target.value) }} /></label>
          <label>{t('calendarDayType')}<select value={overrideWorking ? 'working' : 'off'} disabled={busy}
            onChange={event => { setOverrideWorking(event.target.value === 'working') }}>
            <option value="off">{t('calendarDayOff')}</option><option value="working">{t('calendarWorking')}</option>
          </select></label>
          <Button type="submit" variant="primary" disabled={busy || stale || !overrideDay}>{t(busy && area === 'adjustment' ? 'saving' : 'calendarAdjustSave')}</Button>
        </form>
        {feedback('adjustment')}
        {overrides.length ? <>
          <ul className={css.overrides} role="list">
            {overrides.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map(day => <li key={day.date}>
              <time dateTime={day.date}>{day.date}</time>
              <span data-working={day.working}>{t(day.working ? 'calendarWorking' : 'calendarDayOff')}</span>
              <Button variant="outline" size="sm" disabled={busy || stale} onClick={() => { changeOverride(day.date, null) }}>
                {t('calendarRestore')}
              </Button>
            </li>)}
          </ul>
          {renderFactorySlot('hr.ui.pager', { page: currentPage, pageCount, total: overrides.length, onPage: setPage })}
        </> : null}
      </section>
    </>}
  </section>
}
