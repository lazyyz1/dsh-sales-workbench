/** The Attendance page: the month table, single-day registration, bulk registration, the narrow day list and export. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import {
  exportAddress, HrApiError, readMonth, readRecord, saveBatch, saveCell, STATUSES,
  type AttendanceCell, type AttendanceEmployee, type AttendanceMonth, type AttendanceQuery, type AttendanceScope,
  type AttendanceStatus,
} from './api.ts'
import css from './AttendancePage.module.css'
import { WeekReview } from './WeekReview.tsx'

type Props = PropsRuntime<'hr.page'> & PropsLocale<'hrAttendance'> & PropsRenderFactories
type Translate = Props['t']

/** The values the registration panel edits. */
interface Form {
  readonly status: AttendanceStatus | null
  readonly late: boolean
  readonly early: boolean
  readonly note: string
}

/** The open registration panel. `revision` is what the next save expects to replace. */
interface Drawer {
  readonly employee: AttendanceEmployee
  readonly date: string
  readonly form: Form
  readonly orig: Form
  readonly revision: number
  readonly meta: string
  readonly stored: boolean
  readonly saving: boolean
  readonly error: string
  readonly conflict: boolean
  readonly confirm: boolean
}

/** The open bulk-registration dialog. */
interface Batch {
  readonly date: string
  readonly status: AttendanceStatus
  readonly overwrite: boolean
  readonly saving: boolean
  readonly error: string
}

const SYMBOL: Readonly<Record<AttendanceStatus, string>> = {
  present: '✓', personal_leave: '事', sick_leave: '病', business_trip: '出', rest: '休', absent: '缺',
}
const TONE: Readonly<Record<AttendanceStatus, string>> = {
  present: 'present', personal_leave: 'leave', sick_leave: 'leave', business_trip: 'trip', rest: 'rest', absent: 'absent',
}
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']
const SCOPES: readonly { readonly id: AttendanceScope; readonly label: 'filterAll' | 'filterAbnormal' | 'filterMissing' }[] = [
  { id: 'all', label: 'filterAll' }, { id: 'abnormal', label: 'filterAbnormal' }, { id: 'missing', label: 'filterMissing' },
]
const businessDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const stampFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})

const pad = (value: number): string => String(value).padStart(2, '0')
const dayOf = (month: string, day: number): string => `${month}-${pad(day)}`
const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay()
const stamp = (utc: string): string => stampFormat.format(new Date(utc)).replace(/\//g, '-')

function shiftMonth(month: string, delta: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, number - 1 + delta, 1))
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}`
}

function shiftDay(date: string, delta: number): string {
  const shifted = new Date(`${date}T00:00:00Z`)
  shifted.setUTCDate(shifted.getUTCDate() + delta)
  return shifted.toISOString().slice(0, 10)
}

function employed(employee: AttendanceEmployee, date: string): boolean {
  return (employee.hire_date === null || date >= employee.hire_date) && (employee.last_day === null || date <= employee.last_day)
}

/** How one stored day reads in a cell, a list row and an accessible name. */
function look(cell: AttendanceCell | undefined, t: Translate): { sym: string; tone: string; label: string } | null {
  if (!cell?.status) return null
  if (cell.status === 'present' && (cell.late || cell.early_leave)) {
    if (cell.late && cell.early_leave) return { sym: '迟早', tone: 'both', label: t('lateEarly') }
    return cell.late ? { sym: '迟', tone: 'warn', label: t('presentLate') } : { sym: '早', tone: 'warn', label: t('presentEarly') }
  }
  return { sym: SYMBOL[cell.status], tone: TONE[cell.status], label: t(`status.${cell.status}`) }
}

function formOf(cell: { status: AttendanceStatus | null; late: boolean; early_leave: boolean } | null | undefined, note = ''): Form {
  return { status: cell?.status ?? null, late: cell?.late ?? false, early: cell?.early_leave ?? false, note }
}

function metaOf(cell: AttendanceCell | null | undefined, t: Translate): string {
  if (!cell) return t('never')
  const values = { name: cell.updated_by, time: stamp(cell.updated_at), revision: cell.revision }
  return cell.status ? t('last', values) : t('cleared', values)
}

const sameForm = (a: Form, b: Form): boolean => a.status === b.status && a.late === b.late && a.early === b.early && a.note === b.note

/**
 * Render the attendance page.
 * @param props - the shell's page share, the locale and the shared factories.
 * @returns the page element.
 */
export function AttendancePage({ t, actor, epoch, reauth, initialFilter, renderFactorySlot }: Props): ReactNode {
  const [query, setQuery] = useState<AttendanceQuery>(() => ({ month: businessDay.format(new Date()).slice(0, 7), q: '', department: '', scope: 'all' }))
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AttendanceMonth | null>(null)
  const [failure, setFailure] = useState('')
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [drawer, setDrawer] = useState<Drawer | null>(null)
  const [batch, setBatch] = useState<Batch | null>(null)
  const [toast, setToast] = useState('')
  const [mobileDay, setMobileDay] = useState<string | null>(null)
  const [view, setView] = useState<'month' | 'week'>(() => initialFilter === 'week' && actor.manage_attendance === true ? 'week' : 'month')
  const generation = useRef(0)
  const opener = useRef<HTMLElement | null>(null)
  const drawerRef = useRef<HTMLElement | null>(null)
  const scroller = useRef<HTMLDivElement | null>(null)
  const chipStrip = useRef<HTMLDivElement | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)

  const flash = useCallback((message: string): void => {
    window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => { setToast('') }, 2800)
  }, [])
  useEffect(() => () => { window.clearTimeout(toastTimer.current) }, [])

  const failed = useCallback((error: unknown): string | null => {
    if (error instanceof HrApiError && error.status === 401) { reauth(); return null }
    return error instanceof Error ? error.message : String(error)
  }, [reauth])

  /** Read the page again; an older answer never replaces a newer one. */
  const load = useCallback(async (quiet = false): Promise<AttendanceMonth | null> => {
    const mine = ++generation.current
    if (!quiet) setLoading(true)
    try {
      const next = await readMonth(query, page)
      if (mine !== generation.current) return null
      setData(next)
      setFailure('')
      if (next.page !== page) setPage(next.page)
      return next
    } catch (error) {
      if (mine === generation.current) {
        const message = failed(error)
        if (message !== null) setFailure(message || t('loadFailed'))
      }
      return null
    } finally {
      if (mine === generation.current) setLoading(false)
    }
  }, [query, page, failed, t])

  useEffect(() => { void load() }, [load, epoch])
  useEffect(() => { setSelected(new Set()) }, [query, page])
  useEffect(() => { setDrawer(null); setBatch(null) }, [query.month, actor.id])
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(current => current.q === search ? current : { ...current, q: search })
      setPage(1)
    }, 300)
    return () => { window.clearTimeout(timer) }
  }, [search])

  const today = data?.today ?? businessDay.format(new Date())
  const month = data?.month ?? query.month
  const [year = '', monthNumber = ''] = month.split('-')
  const monthLabel = t('monthLabel', { year, month: Number(monthNumber) })
  const working = useMemo(() => data?.work_dates ? new Set(data.work_dates) : null, [data?.work_dates])
  const days = useMemo(() => Array.from({ length: data?.days ?? 0 }, (_, index) => {
    const date = dayOf(month, index + 1), weekday = weekdayOf(date)
    return { date, day: index + 1, weekday, dayOff: working ? !working.has(date) : weekday === 0 || weekday === 6,
      today: date === today, future: date > today }
  }), [data?.days, month, today, working])
  const items = data?.items ?? []
  const canManage = data?.can_manage === true
  const lastDay = days.length ? (days.some(day => day.future) ? today : days[days.length - 1]?.date ?? today) : today
  const currentMonth = query.month === today.slice(0, 7)
  const activeDay = mobileDay && mobileDay.startsWith(month) ? mobileDay : (currentMonth ? today : dayOf(month, 1))

  // Show today's column when a month first appears.
  useEffect(() => {
    const index = days.findIndex(day => day.today)
    if (scroller.current && index > 8) scroller.current.scrollLeft = (index - 8) * 40
  }, [month, days.length])

  // Keep the chosen day visible in the narrow date strip.
  useEffect(() => {
    const strip = chipStrip.current
    const chip = strip?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (strip && chip) strip.scrollLeft = chip.offsetLeft - strip.offsetLeft - strip.clientWidth / 2 + chip.offsetWidth / 2
  }, [activeDay, days.length])

  const setFilter = (patch: Partial<AttendanceQuery>): void => { setQuery(current => ({ ...current, ...patch })); setPage(1) }

  // ---- registration panel -------------------------------------------------
  const dirty = drawer !== null && !sameForm(drawer.form, drawer.orig)

  const open = (employee: AttendanceEmployee, date: string, trigger?: HTMLElement | null, force = false): void => {
    if (!force && drawer && dirty && !(drawer.employee.id === employee.id && drawer.date === date)) {
      setDrawer({ ...drawer, confirm: true })
      return
    }
    if (trigger) opener.current = trigger
    const cell = employee.cells[date]
    const form = formOf(cell)
    setDrawer({ employee, date, form, orig: form, revision: cell?.revision ?? 0, meta: metaOf(cell, t), stored: Boolean(cell?.status),
      saving: false, error: '', conflict: false, confirm: false })
    if (cell) {
      void readRecord(employee.id, date).then((record) => {
        setDrawer((current) => {
          if (!current || current.employee.id !== employee.id || current.date !== date || !record) return current
          const fresh = formOf(record, record.note)
          const untouched = sameForm(current.form, current.orig)
          return {
            ...current, form: untouched ? fresh : current.form, orig: fresh,
            revision: record.revision, meta: metaOf(record, t), stored: Boolean(record.status),
          }
        })
      }).catch((error: unknown) => { failed(error) })
    }
  }

  const close = (): void => {
    setDrawer(null)
    window.setTimeout(() => { opener.current?.focus() }, 0)
  }

  const requestClose = (): void => {
    if (drawer && dirty && !drawer.confirm) { setDrawer({ ...drawer, confirm: true }); return }
    close()
  }

  const setForm = (patch: Partial<Form>): void => {
    setDrawer((current) => {
      if (!current) return current
      const form = { ...current.form, ...patch }
      return { ...current, confirm: false, form: form.status === 'present' ? form : { ...form, late: false, early: false } }
    })
  }

  const statusLabel = (status: AttendanceStatus | null, form?: Form): string => {
    if (!status) return t('unregistered')
    if (status === 'present' && form && (form.late || form.early)) return form.late && form.early ? t('lateEarly') : form.late ? t('presentLate') : t('presentEarly')
    return t(`status.${status}`)
  }

  const submit = async (status: AttendanceStatus | null, next: boolean): Promise<void> => {
    if (!drawer || drawer.saving) return
    const { employee, date, form, revision } = drawer
    setDrawer({ ...drawer, saving: true, error: '', conflict: false, confirm: false })
    try {
      await saveCell({
        employee_id: employee.id, work_date: date, status, late: form.late, early_leave: form.early,
        note: form.note, expected_revision: revision,
      })
    } catch (error) {
      const message = failed(error)
      setDrawer(current => current && { ...current, saving: false, error: message ?? '', conflict: error instanceof HrApiError && error.status === 409 })
      return
    }
    const fresh = await load(true)
    const label = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`
    if (status === null) {
      flash(t('clearedToast'))
      close()
      return
    }
    const rows = fresh?.items ?? items
    const index = rows.findIndex(row => row.id === employee.id)
    const following = next ? rows.slice(index + 1).find(row => date <= today && employed(row, date)) : undefined
    flash(t('savedToast', { name: employee.name, number: employee.number, date: label, state: statusLabel(status, form) }) + (following ? t('savedNext') : ''))
    if (following) open(following, date, null, true)
    else close()
  }

  const readLatest = async (): Promise<void> => {
    if (!drawer) return
    try {
      const record = await readRecord(drawer.employee.id, drawer.date)
      const stored = formOf(record, record?.note ?? '')
      setDrawer(current => current && {
        ...current, revision: record?.revision ?? 0, orig: stored, meta: metaOf(record, t), stored: Boolean(record?.status), conflict: false, error: '',
      })
      flash(t('latestRead'))
      void load(true)
    } catch (error) {
      const message = failed(error)
      if (message) setDrawer(current => current && { ...current, error: message })
    }
  }

  // Focus the first status when a panel opens on a new cell.
  useEffect(() => {
    if (drawer) drawerRef.current?.querySelector<HTMLButtonElement>('[data-status]')?.focus()
  }, [drawer?.employee.id, drawer?.date])

  const drawerKeys = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') { event.stopPropagation(); requestClose(); return }
    const target = event.target as HTMLElement
    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || !canManage) return
    const index = '123456'.indexOf(event.key)
    const status = STATUSES[index]
    if (event.key.length === 1 && status) { event.preventDefault(); setForm({ status }) }
  }

  // ---- selection and bulk registration -------------------------------------
  const pageIds = items.map(item => item.id)
  const selectedCount = pageIds.filter(id => selected.has(id)).length
  const allChecked = pageIds.length > 0 && selectedCount === pageIds.length
  const toggle = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const preview = useMemo(() => {
    if (!batch) return null
    const chosen = items.filter(item => selected.has(item.id))
    const result = { chosen, targets: [] as AttendanceEmployee[], existing: 0, invalid: 0, changes: [] as { who: string; from: string }[] }
    for (const item of chosen) {
      if (batch.date > today || !employed(item, batch.date)) { result.invalid++; continue }
      const cell = item.cells[batch.date]
      if (cell?.status) {
        result.existing++
        if (!batch.overwrite) continue
        result.changes.push({ who: `${item.name}（${item.number}）`, from: look(cell, t)?.label ?? '' })
      }
      result.targets.push(item)
    }
    return result
  }, [batch, items, selected, today, t])

  const applyBatch = async (): Promise<void> => {
    if (!batch || !preview || batch.saving) return
    setBatch({ ...batch, saving: true, error: '' })
    try {
      const result = await saveBatch({
        work_date: batch.date, status: batch.status, overwrite: batch.overwrite,
        targets: preview.chosen.map(item => ({ employee_id: item.id, expected_revision: item.cells[batch.date]?.revision ?? 0 })),
      })
      setBatch(null)
      setSelected(new Set())
      const skipped = result.skipped + result.invalid
      flash(t('batchToast', { saved: result.saved }) + (skipped ? t('batchSkipped', { skipped }) : ''))
      void load(true)
    } catch (error) {
      const message = failed(error)
      setBatch(current => current && { ...current, saving: false, error: message ?? '' })
    }
  }

  // ---- rendering -----------------------------------------------------------
  const cellState = (employee: AttendanceEmployee, date: string, future: boolean) => {
    const cell = employee.cells[date]
    const shown = look(cell, t)
    const base = { name: employee.name, number: employee.number, date: `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日 周${WEEKDAYS[weekdayOf(date)]}` }
    if (future) return { tone: 'future', sym: '', disabled: true, label: t('cellLabel', { ...base, state: t('future') }) }
    if (!employed(employee, date)) return { tone: 'outside', sym: '', disabled: true, label: t('cellLabel', { ...base, state: t('outside') }) }
    if (!shown && working && !working.has(date)) return { tone: 'off', sym: '', disabled: false, label: t('cellLabel', { ...base, state: t('calendarDayOff') }) }
    return { tone: shown?.tone ?? 'empty', sym: shown?.sym ?? '—', disabled: false, label: t('cellLabel', { ...base, state: shown?.label ?? t('unregistered') }) }
  }

  const tagOf = (employee: AttendanceEmployee): { text: string; warn: boolean } | null => {
    if (employee.dates_missing) return { text: t('datesMissing'), warn: true }
    if (employee.last_day?.startsWith(month)) return { text: t('left', { date: `${Number(employee.last_day.slice(5, 7))}/${Number(employee.last_day.slice(8))}` }), warn: false }
    if (employee.hire_date?.startsWith(month)) return { text: t('joined', { date: `${Number(employee.hire_date.slice(5, 7))}/${Number(employee.hire_date.slice(8))}` }), warn: false }
    return null
  }

  const filtering = query.q.trim() !== '' || query.department !== '' || query.scope !== 'all'
  const summary = data?.summary
  const mobileRows = items.map(item => ({ item, ...cellState(item, activeDay, activeDay > today) }))
  const daySummary = items.reduce((sum, item) => {
    const cell = item.cells[activeDay]
    if (activeDay <= today && employed(item, activeDay) && (!working || working.has(activeDay) || cell?.status)) sum.eligible++
    if (cell?.status) {
      sum.registered++
      if (cell.status === 'personal_leave' || cell.status === 'sick_leave') sum.leave++
      if (cell.status === 'absent' || (cell.status === 'present' && (cell.late || cell.early_leave))) sum.abnormal++
    }
    return sum
  }, { eligible: 0, registered: 0, leave: 0, abnormal: 0 })

  if (view === 'week' && (canManage || (data === null && actor.manage_attendance === true))) {
    return <WeekReview t={t} reauth={reauth} flash={flash} renderFactorySlot={renderFactorySlot}
      onBack={() => { setView('month'); void load(true) }} />
  }
  return (
    <section className={css.page} aria-labelledby="hr-attendance-title">
      <header className={css.head}>
        <div className={css.titleRow}>
          <h1 id="hr-attendance-title" className={css.title}>{t('title')}</h1>
          <div className={css.month}>
            <button type="button" className={css.iconButton} aria-label={t('previousMonth')} onClick={() => { setFilter({ month: shiftMonth(query.month, -1) }) }}>‹</button>
            <strong aria-live="polite">{t('monthLabel', { year: query.month.slice(0, 4), month: Number(query.month.slice(5)) })}</strong>
            <button type="button" className={css.iconButton} aria-label={t('nextMonth')} disabled={query.month >= shiftMonth(today.slice(0, 7), 1)}
              onClick={() => { setFilter({ month: shiftMonth(query.month, 1) }) }}>›</button>
            {currentMonth ? null : <button type="button" className={css.linkButton} onClick={() => { setFilter({ month: today.slice(0, 7) }) }}>{t('thisMonth')}</button>}
          </div>
        </div>
        {canManage && data ? (
          <div className={css.actions}>
            <Button variant="outline" onClick={() => { setDrawer(null); setBatch(null); setView('week') }}>{t('weekReview')}</Button>
            <a className={css.exportLink} href={exportAddress(query)} download onClick={() => { flash(t('exportStarted', { month: monthLabel, count: data.total })) }}>
              {t('export')}
            </a>
          </div>
        ) : null}
      </header>

      {summary ? (
        <div className={css.summary} aria-label={t('summary')}>
          <span><span className={css.key}>{t('employees')}</span> <b>{summary.employees}</b><small>{t('people')}</small></span>
          <span className={css.divider} aria-hidden="true" />
          <span><span className={css.key}>{t('registered')}</span> <b>{summary.registered}</b><small>{t('personDays')}</small></span>
          <span><span className={css.key}>{t('leave')}</span> <b>{summary.leave}</b><small>{t('personDays')}</small></span>
          <button type="button" className={css.summaryLink} onClick={() => { setFilter({ scope: 'abnormal' }) }}>
            <span className={css.key}>{t('abnormal')}</span> <b className={css.warn}>{summary.abnormal}</b><small>{t('personDays')}</small>
          </button>
          <button type="button" className={css.summaryLink} onClick={() => { setFilter({ scope: 'missing' }) }}>
            <span className={css.key}>{t('missing')}</span> <b>{summary.missing}</b><small>{t('personDays')}</small>
          </button>
        </div>
      ) : null}

      <div className={css.filters}>
        <input className={css.search} type="search" value={search} placeholder={t('search')} aria-label={t('search')}
          maxLength={50} onChange={(event) => { setSearch(event.target.value) }} />
        <select className={css.select} aria-label={t('allDepartments')} value={query.department}
          onChange={(event) => { setFilter({ department: event.target.value }) }}>
          <option value="">{t('allDepartments')}</option>
          {(data?.departments ?? []).map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <div className={css.segment} role="group" aria-label={t('filters')}>
          {SCOPES.map(scope => (
            <button key={scope.id} type="button" aria-pressed={query.scope === scope.id} onClick={() => { setFilter({ scope: scope.id }) }}>
              {t(scope.label)}
            </button>
          ))}
        </div>
        {canManage ? (
          <div className={css.selection}>
            {selectedCount ? <span>{t('selected', { count: selectedCount })}</span> : null}
            {allChecked ? null : (
              <Button variant="outline" disabled={pageIds.length === 0} onClick={() => { setSelected(new Set(pageIds)) }}>
                {t('selectAllButton', { count: pageIds.length })}
              </Button>
            )}
            {selectedCount ? <Button variant="ghost" onClick={() => { setSelected(new Set()) }}>{t('clearSelection')}</Button> : null}
            <Button variant="primary" disabled={selectedCount === 0 || lastDay > today}
              onClick={() => { setDrawer(null); setBatch({ date: lastDay, status: 'present', overwrite: false, saving: false, error: '' }) }}>
              {t('batch')}
            </Button>
          </div>
        ) : null}
      </div>

      {loading && !data ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 8 }) : null}
      {failure && !data ? renderFactorySlot('hr.ui.state', { kind: 'error', message: failure, action: { label: t('retry'), onClick: () => { void load() } } }) : null}
      {failure && data ? <p className={css.alert} role="alert">{failure} <button type="button" className={css.linkButton} onClick={() => { void load() }}>{t('retry')}</button></p> : null}
      {data && items.length === 0 ? renderFactorySlot('hr.ui.state', filtering
        ? { kind: 'empty', message: t('empty'), action: { label: t('clearFilters'), onClick: () => { setSearch(''); setFilter({ q: '', department: '', scope: 'all' }) } } }
        : { kind: 'empty', message: t('noEmployees') }) : null}

      {data && items.length ? (
        <>
          <div className={css.desk}>
            <div className={css.wrap} ref={scroller} role="table" aria-label={t('table', { month: monthLabel })} aria-busy={loading}>
              <div className={css.grid}>
                <div className={`${css.row} ${css.headRow}`} role="row">
                  <div className={css.check} role="columnheader">
                    {canManage ? <input type="checkbox" aria-label={t('selectAll')} checked={allChecked}
                      ref={(box) => { if (box) box.indeterminate = selectedCount > 0 && !allChecked }}
                      onChange={() => { setSelected(allChecked ? new Set() : new Set(pageIds)) }} /> : null}
                  </div>
                  <div className={css.person} role="columnheader">{t('employee')}</div>
                  {days.map(day => (
                    <div key={day.date} role="columnheader"
                      className={[css.dayHead, day.dayOff && css.dayOff, day.today && css.todayHead, day.future && css.futureHead,
                        drawer?.date === day.date && css.pickedHead].filter(Boolean).join(' ')}
                      aria-label={`${day.day}日 周${WEEKDAYS[day.weekday]}${day.today ? `（${t('today')}）` : ''}`}>
                      <span className={css.dayNumber}>{day.day}</span><span>{WEEKDAYS[day.weekday]}</span>
                    </div>
                  ))}
                  <div className={`${css.sum} ${css.sum1}`} role="columnheader">{t('colPresent')}</div>
                  <div className={`${css.sum} ${css.sum2}`} role="columnheader">{t('colLeave')}</div>
                  <div className={`${css.sum} ${css.sum3}`} role="columnheader">{t('colAbnormal')}</div>
                  <div className={`${css.sum} ${css.sum4}`} role="columnheader">{t('colMissing')}</div>
                </div>
                {items.map((item) => {
                  const tag = tagOf(item)
                  return (
                    <div key={item.id} role="row" className={[css.row, selected.has(item.id) && css.picked].filter(Boolean).join(' ')}>
                      <div className={css.check} role="cell">
                        {canManage ? <input type="checkbox" aria-label={t('selectOne', { name: item.name, number: item.number })}
                          checked={selected.has(item.id)} onChange={() => { toggle(item.id) }} /> : null}
                      </div>
                      <div className={css.person} role="rowheader">
                        <span className={css.name} title={`${item.name}（${item.number}）`}>{item.name}<span className={css.number}>{item.number}</span></span>
                        <span className={css.department}>{item.department}{tag ? <span className={tag.warn ? `${css.tag} ${css.tagWarn}` : css.tag}>{tag.text}</span> : null}</span>
                      </div>
                      {days.map((day) => {
                        const state = cellState(item, day.date, day.future)
                        const current = drawer?.employee.id === item.id && drawer.date === day.date
                        return (
                          <div key={day.date} role="cell" className={[css.dayCell, day.dayOff && css.dayOff, day.today && css.todayCell].filter(Boolean).join(' ')}>
                            <button type="button" className={[css.cell, css[`tone-${state.tone}`], current && css.current].filter(Boolean).join(' ')}
                              aria-label={state.label} title={state.label} disabled={state.disabled}
                              onClick={(event) => { open(item, day.date, event.currentTarget) }}>{state.sym}</button>
                          </div>
                        )
                      })}
                      <div className={`${css.sum} ${css.sum1}`} role="cell"><b>{item.stats.present}</b></div>
                      <div className={`${css.sum} ${css.sum2}`} role="cell"><span className={item.stats.leave ? '' : css.zero}>{item.stats.leave}</span></div>
                      <div className={`${css.sum} ${css.sum3}`} role="cell"><span className={item.stats.abnormal ? css.warn : css.zero}>{item.stats.abnormal}</span></div>
                      <div className={`${css.sum} ${css.sum4}`} role="cell"><span className={item.stats.missing ? '' : css.zero}>{item.stats.missing}</span></div>
                    </div>
                  )
                })}
              </div>
            </div>
            <Legend t={t} />
          </div>

          <div className={css.mobile}>
            <div className={css.chips} ref={chipStrip} role="group" aria-label={t('date')}>
              {days.map(day => (
                <button key={day.date} type="button" aria-pressed={day.date === activeDay} disabled={day.future}
                  className={[css.chip, day.dayOff && css.dayOff, day.today && css.chipToday].filter(Boolean).join(' ')}
                  onClick={() => { setMobileDay(day.date) }}>
                  <b>{day.day}</b><span>{WEEKDAYS[day.weekday]}</span>
                </button>
              ))}
            </div>
            <p className={css.dayStats}>
              <b>{Number(activeDay.slice(5, 7))}月{Number(activeDay.slice(8))}日 周{WEEKDAYS[weekdayOf(activeDay)]}</b>
              {working && !working.has(activeDay) ? <span>{t('calendarDayOff')}</span> : null}
              <span>{t('registered')} <b>{daySummary.registered}</b> / {daySummary.eligible}</span>
              <span>{t('leave')} <b>{daySummary.leave}</b></span>
              <span>{t('abnormal')} <b>{daySummary.abnormal}</b></span>
            </p>
            <div className={css.list}>
              {mobileRows.map(({ item, tone, sym, disabled, label }) => (
                <button key={item.id} type="button" className={css.listRow} aria-label={label} disabled={disabled}
                  onClick={(event) => { open(item, activeDay, event.currentTarget) }}>
                  <span className={css.who}><b>{item.name}</b><span>{item.number} · {item.department}</span></span>
                  <span className={`${css.cell} ${css[`tone-${tone}`]}`} aria-hidden="true">{sym}</span>
                </button>
              ))}
            </div>
          </div>

          {renderFactorySlot('hr.ui.pager', { page: data.page, pageCount: data.page_count, total: data.total, onPage: setPage })}
        </>
      ) : null}

      {drawer ? (
        <aside className={css.drawer} ref={drawerRef} role="dialog" aria-modal="false" aria-labelledby="hr-attendance-drawer" onKeyDown={drawerKeys}>
          <header className={css.drawerHead}>
            <div>
              <h2 id="hr-attendance-drawer">{drawer.employee.name} · {drawer.employee.number}</h2>
              <p>{drawer.employee.department} · {t('monthLabel', { year: drawer.date.slice(0, 4), month: Number(drawer.date.slice(5, 7)) })}{Number(drawer.date.slice(8))}日 周{WEEKDAYS[weekdayOf(drawer.date)]}</p>
            </div>
            <button type="button" className={css.iconButton} aria-label={t('close')} onClick={requestClose}>×</button>
          </header>
          <div className={css.drawerBody}>
            <p className={css.meta}>{drawer.meta}</p>
            {drawer.error ? (
              <div className={css.alert} role="alert">
                <span>{drawer.error}</span>
                {drawer.conflict ? <Button variant="outline" onClick={() => { void readLatest() }}>{t('readLatest')}</Button> : null}
              </div>
            ) : null}
            <fieldset className={css.fieldset} disabled={!canManage || drawer.saving}>
              <legend>{t('statusLabel')} <small>{t('keysHint')}</small></legend>
              <div className={css.statusGrid}>
                {STATUSES.map((status, index) => (
                  <button key={status} type="button" data-status={status} aria-pressed={drawer.form.status === status}
                    className={css.statusButton} onClick={() => { setForm({ status }) }}>
                    <span className={`${css.cell} ${css[`tone-${TONE[status]}`]}`} aria-hidden="true">{SYMBOL[status]}</span>
                    {t(`status.${status}`)}<kbd aria-hidden="true">{index + 1}</kbd>
                  </button>
                ))}
              </div>
            </fieldset>
            {drawer.form.status === 'present' ? (
              <fieldset className={css.fieldset} disabled={!canManage || drawer.saving}>
                <legend>{t('flags')} <small>{t('flagsHint')}</small></legend>
                <div className={css.flags}>
                  <label><input type="checkbox" checked={drawer.form.late} onChange={() => { setForm({ late: !drawer.form.late }) }} />{t('late')}</label>
                  <label><input type="checkbox" checked={drawer.form.early} onChange={() => { setForm({ early: !drawer.form.early }) }} />{t('early')}</label>
                </div>
              </fieldset>
            ) : null}
            <div>
              <label className={css.noteLabel} htmlFor="hr-attendance-note">{t('note')}<small>{drawer.form.note.length}/240</small></label>
              <textarea id="hr-attendance-note" className={css.note} value={drawer.form.note} maxLength={240} placeholder={t('notePlaceholder')}
                disabled={!canManage || drawer.saving} onChange={(event) => { setForm({ note: event.target.value.slice(0, 240) }) }} />
              <p className={css.hint}>{t('noteHint')}</p>
            </div>
            {drawer.confirm ? (
              <div className={`${css.alert} ${css.alertWarn}`} role="alert">
                <span>{t('unsaved')}</span>
                <span className={css.actions}>
                  <Button variant="outline" onClick={close}>{t('discard')}</Button>
                  <Button variant="outline" onClick={() => { setDrawer({ ...drawer, confirm: false }) }}>{t('keepEditing')}</Button>
                </span>
              </div>
            ) : null}
          </div>
          {canManage ? (
            <footer className={css.drawerFoot}>
              {drawer.stored ? <button type="button" className={css.danger} disabled={drawer.saving} onClick={() => { void submit(null, false) }}>{t('clear')}</button> : null}
              <span className={css.grow} />
              <Button variant="outline" disabled={drawer.saving || !drawer.form.status} onClick={() => { void submit(drawer.form.status, true) }}>{t('saveNext')}</Button>
              <Button variant="primary" disabled={drawer.saving || !drawer.form.status} onClick={() => { void submit(drawer.form.status, false) }}>
                {drawer.saving ? t('saving') : t('save')}
              </Button>
            </footer>
          ) : null}
        </aside>
      ) : null}

      <Modal className="hr-workbench-dialog" open={batch !== null && preview !== null} onClose={() => { if (!batch?.saving) setBatch(null) }}
        title={t('batchTitle', { count: preview?.chosen.length ?? 0 })} description={t('batchHint')} closeLabel={t('close')}
        footer={batch && preview ? (
          <>
            <Button variant="outline" disabled={batch.saving} onClick={() => { setBatch(null) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={batch.saving || preview.targets.length === 0} onClick={() => { void applyBatch() }}>
              {preview.targets.length ? t('apply', { count: preview.targets.length }) : t('nothing')}
            </Button>
          </>
        ) : null}>
        {batch && preview ? (
          <div className={css.batch}>
            <div>
              <p className={css.batchLabel}>{t('date')}</p>
              <div className={css.month}>
                <button type="button" className={css.iconButton} aria-label={t('previousDay')} disabled={batch.date <= dayOf(month, 1)}
                  onClick={() => { setBatch({ ...batch, date: shiftDay(batch.date, -1), error: '' }) }}>‹</button>
                <strong>{Number(batch.date.slice(5, 7))}月{Number(batch.date.slice(8))}日 周{WEEKDAYS[weekdayOf(batch.date)]}</strong>
                <button type="button" className={css.iconButton} aria-label={t('nextDay')} disabled={batch.date >= lastDay}
                  onClick={() => { setBatch({ ...batch, date: shiftDay(batch.date, 1), error: '' }) }}>›</button>
              </div>
            </div>
            <div>
              <p className={css.batchLabel}>{t('statusLabel')}</p>
              <div className={css.statusGrid} role="group" aria-label={t('statusLabel')}>
                {STATUSES.map(status => (
                  <button key={status} type="button" aria-pressed={batch.status === status} className={css.statusButton}
                    onClick={() => { setBatch({ ...batch, status, error: '' }) }}>
                    <span className={`${css.cell} ${css[`tone-${TONE[status]}`]}`} aria-hidden="true">{SYMBOL[status]}</span>{t(`status.${status}`)}
                  </button>
                ))}
              </div>
            </div>
            <label className={css.switch}>
              <input type="checkbox" checked={batch.overwrite} onChange={() => { setBatch({ ...batch, overwrite: !batch.overwrite, error: '' }) }} />
              <span><b>{t('overwrite')}</b><small>{t('overwriteHint')}</small></span>
            </label>
            <dl className={css.preview}>
              <div><dt>{t('willWrite')}</dt><dd>{t('peopleCount', { count: preview.targets.length })}</dd></div>
              <div><dt>{batch.overwrite ? t('existingOverwrite') : t('existingSkip')}</dt><dd>{t('peopleCount', { count: preview.existing })}</dd></div>
              <div><dt>{t('invalid')}</dt><dd>{t('peopleCount', { count: preview.invalid })}</dd></div>
              {preview.changes.map(change => (
                <div key={change.who} className={css.change}><dt>{change.who}</dt><dd>{change.from} → <b>{t(`status.${batch.status}`)}</b></dd></div>
              ))}
            </dl>
            {batch.error ? <p className={css.alert} role="alert">{batch.error}</p> : null}
          </div>
        ) : null}
      </Modal>

      <div className={css.toastHost} role="status" aria-live="polite">{toast ? <div className={css.toast}>{toast}</div> : null}</div>
    </section>
  )
}

/** The status legend under the month table. */
function Legend({ t }: { readonly t: Translate }): ReactNode {
  const entries: readonly [string, string, string][] = [
    ['present', '✓', t('status.present')], ['warn', '迟', t('late')], ['warn', '早', t('early')], ['both', '迟早', t('bothLegend')],
    ['leave', '事', t('status.personal_leave')], ['leave', '病', t('status.sick_leave')], ['trip', '出', t('status.business_trip')],
    ['rest', '休', t('status.rest')], ['absent', '缺', t('status.absent')], ['empty', '—', t('unregistered')],
    ['off', '', t('calendarDayOff')], ['outside', '', t('outsideLegend')], ['future', '', t('futureLegend')],
  ]
  return (
    <ul className={css.legend} aria-label={t('legend')}>
      {entries.map(([tone, sym, label]) => (
        <li key={label}><span className={`${css.swatch} ${css[`tone-${tone}`]}`} aria-hidden="true">{sym}</span>{label}</li>
      ))}
    </ul>
  )
}
