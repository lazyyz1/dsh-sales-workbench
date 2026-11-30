/** Weekly exceptions: review a period's abnormal and unregistered days row by row and save them together. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular, Modal, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import {
  HrApiError, readWeek, RowsConflictError, saveRows, STATUSES,
  type AttendanceStatus, type AttendanceWeek, type RowChange, type WeekRowBase,
} from './api.ts'
import css from './WeekReview.module.css'

type Props = PropsLocale<'hrAttendance'> & Pick<PropsRenderFactories, 'renderFactorySlot'> & {
  readonly reauth: () => void
  readonly onBack: () => void
  readonly flash: (message: string) => void
}
type Section = 'abnormal' | 'missing'
type Period = { start?: string; end?: string; department: string }

/** What a day holds now. */
interface Current { readonly status: AttendanceStatus | null; readonly late: boolean; readonly early: boolean }
/** One reviewable day. */
interface Row extends WeekRowBase {
  readonly key: string
  readonly section: Section
  readonly current: Current
  readonly hasNote: boolean
  readonly updatedBy?: string
  readonly updatedAt?: string
}
/** What the reviewer chose for a day; a null status leaves an unregistered day as it is. */
interface Target { readonly status: AttendanceStatus | null; readonly late: boolean; readonly early: boolean; readonly note: string }

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']
const PAGE_SIZE = 10
const stampFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
const keyOf = (row: { readonly employee_id: string; readonly date?: string; readonly work_date?: string }): string =>
  `${row.employee_id}:${row.date ?? row.work_date ?? ''}`
const shift = (date: string, days: number): string => {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}
const dayLabel = (date: string): string =>
  `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日 周${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}`
const initial = (row: Row): Target => ({ ...row.current, note: '' })

/** Whether the chosen values would change the stored day. */
function changes(row: Row, target: Target): boolean {
  if (target.status === null) return false
  if (target.note.trim()) return true
  if (target.status !== row.current.status) return true
  return target.status === 'present' && (target.late !== row.current.late || target.early !== row.current.early)
}

/**
 * Draw a paged category while keeping drafts and the save selection for the entire period.
 * @param props - locale, shell factories and page callbacks.
 * @returns the weekly view.
 */
export function WeekReview({ t, reauth, onBack, flash, renderFactorySlot }: Props): ReactNode {
  const [period, setPeriod] = useState<Period>({ department: '' })
  const [section, setSection] = useState<Section>('abnormal')
  const [pages, setPages] = useState<Readonly<Record<Section, number>>>({ abnormal: 1, missing: 1 })
  const [sheet, setSheet] = useState<AttendanceWeek | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState('')
  const [targets, setTargets] = useState<ReadonlyMap<string, Target>>(new Map())
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [conflicts, setConflicts] = useState<ReadonlySet<string>>(new Set())
  const [notice, setNotice] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const generation = useRef(0)
  const viewId = useId()

  const load = useCallback(async (): Promise<void> => {
    const mine = ++generation.current
    setLoading(true)
    setFailure('')
    try {
      const next = await readWeek(period)
      if (mine !== generation.current) return
      setSheet(next)
    } catch (error) {
      if (mine !== generation.current) return
      if (error instanceof HrApiError && error.status === 401) { reauth(); return }
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      if (mine === generation.current) setLoading(false)
    }
  }, [period, reauth])

  useEffect(() => { void load() }, [load])

  const rows = useMemo((): readonly Row[] => {
    if (!sheet) return []
    return [
      ...sheet.abnormal.map((row): Row => ({ ...row, key: keyOf(row), section: 'abnormal', hasNote: row.has_note,
        current: { status: row.status, late: row.late, early: row.early_leave }, updatedBy: row.updated_by, updatedAt: row.updated_at })),
      ...sheet.missing.map((row): Row => ({ ...row, key: keyOf(row), section: 'missing', hasNote: false,
        current: { status: null, late: false, early: false } })),
    ]
  }, [sheet])
  const targetOf = (row: Row): Target => targets.get(row.key) ?? initial(row)
  const changed = rows.filter(row => changes(row, targetOf(row)))
  const chosen = changed.filter(row => selected.has(row.key))
  const items = rows.filter(row => row.section === section)
  const marked = items.filter(row => selected.has(row.key))
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const page = Math.min(pages[section], pageCount)
  const visible = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const editingBlocked = saving || loading || Boolean(failure)

  const setTarget = (row: Row, next: Target): void => {
    const map = new Map(targets)
    map.set(row.key, next)
    setTargets(map)
    const on = changes(row, next)
    const marks = new Set(selected)
    if (on) marks.add(row.key)
    else marks.delete(row.key)
    setSelected(marks)
  }
  const toggle = (keys: readonly string[], on: boolean): void => {
    const marks = new Set(selected)
    for (const key of keys) {
      if (on) marks.add(key)
      else marks.delete(key)
    }
    setSelected(marks)
  }
  const setSelectedTo = (section: Section, status: AttendanceStatus | null): void => {
    const map = new Map(targets)
    for (const row of rows) {
      if (row.section !== section || !selected.has(row.key)) continue
      const current = targetOf(row)
      map.set(row.key, { ...current, status, late: status === 'present' && current.late, early: status === 'present' && current.early })
    }
    setTargets(map)
  }
  const move = (days: number): void => {
    if (!sheet) return
    const start = shift(sheet.start, days)
    const end = shift(start, 6) > sheet.today ? sheet.today : shift(start, 6)
    changePeriod({ ...period, start, end })
  }

  function changePeriod(next: Period): void {
    setLoading(true)
    setPeriod(next)
    setPages({ abnormal: 1, missing: 1 })
    setTargets(new Map())
    setSelected(new Set())
    setConflicts(new Set())
    setNotice('')
  }

  async function submit(): Promise<void> {
    setSaving(true)
    const body: RowChange[] = chosen.map((row) => {
      const target = targetOf(row)
      return {
        employee_id: row.employee_id, work_date: row.date, expected_revision: row.revision, status: target.status,
        late: target.status === 'present' && target.late, early_leave: target.status === 'present' && target.early,
        ...(target.note.trim() ? { note: target.note.trim() } : {}),
      }
    })
    try {
      const result = await saveRows(body)
      setConfirming(false)
      setTargets(new Map())
      setSelected(new Set())
      setConflicts(new Set())
      setNotice('')
      flash(t('weekSaved', { count: result.saved }))
      await load()
    } catch (error) {
      setConfirming(false)
      if (error instanceof RowsConflictError) {
        const stale = new Set(error.conflicts.map(keyOf))
        setConflicts(stale)
        toggle([...stale], false)
        setNotice(t('weekConflicts', { count: stale.size }))
        await load()
      } else if (error instanceof HrApiError && error.status === 401) {
        reauth()
      } else {
        setNotice(error instanceof Error ? error.message : String(error))
      }
    } finally {
      setSaving(false)
    }
  }

  const currentLabel = (current: Current): string => {
    if (!current.status) return t('unregistered')
    if (current.status !== 'present') return t(`status.${current.status}`)
    return current.late && current.early ? t('lateEarly') : current.late ? t('presentLate') : current.early ? t('presentEarly') : t('status.present')
  }

  const rowView = (row: Row): ReactNode => {
    const target = targetOf(row)
    const isChanged = changes(row, target)
    return <tr key={row.key} role="row" data-conflict={conflicts.has(row.key)} data-changed={isChanged}>
      <td role="cell" className={css.selection}>
        <input type="checkbox" aria-label={t('weekSelectRow', { name: row.name, date: dayLabel(row.date) })}
          checked={selected.has(row.key)} disabled={editingBlocked}
          onChange={(event) => { toggle([row.key], event.target.checked) }} />
      </td>
      <th scope="row" role="rowheader" className={css.employee}>
        <strong>{row.name}</strong><small>{[row.number, row.department].filter(Boolean).join(' · ')}</small>
      </th>
      <td role="cell" className={css.date}>{dayLabel(row.date)}</td>
      <td role="cell" className={css.current}>
        <span className={css.fieldLabel}>{t('weekCurrent')}</span>
        <span className={css.currentStatus} data-section={row.section}>{currentLabel(row.current)}</span>
        {row.updatedBy || row.hasNote ? <small>{[
          row.updatedBy ? t('weekBy', { name: row.updatedBy, time: row.updatedAt ? stampFormat.format(new Date(row.updatedAt)) : '' }) : '',
          row.hasNote ? t('weekHasNote') : '',
        ].filter(Boolean).join(' · ')}</small> : null}
        {conflicts.has(row.key) ? <small className={css.conflict}>{t('weekConflict')}</small> : null}
      </td>
      <td role="cell" className={css.target}>
        <span className={css.fieldLabel}>{t('weekTarget')}</span>
        <div className={css.targetControls}>
          <select aria-label={`${t('weekTarget')} ${row.name} ${dayLabel(row.date)}`} value={target.status ?? ''} disabled={editingBlocked}
            onChange={(event) => {
              const status = (event.target.value || null) as AttendanceStatus | null
              setTarget(row, { ...target, status, late: status === 'present' && target.late, early: status === 'present' && target.early })
            }}>
            {row.section === 'missing' ? <option value="">{t('weekUndecided')}</option> : null}
            {STATUSES.map(status => <option key={status} value={status}>{t(`status.${status}`)}</option>)}
          </select>
          {target.status === 'present' ? <span className={css.flags}>
            <label><input type="checkbox" checked={target.late} disabled={editingBlocked}
              onChange={(event) => { setTarget(row, { ...target, late: event.target.checked }) }} />{t('late')}</label>
            <label><input type="checkbox" checked={target.early} disabled={editingBlocked}
              onChange={(event) => { setTarget(row, { ...target, early: event.target.checked }) }} />{t('early')}</label>
          </span> : null}
        </div>
      </td>
      <td role="cell" className={css.noteCell}>
        <input className={css.note} type="text" maxLength={240} value={target.note} disabled={editingBlocked || target.status === null}
          placeholder={row.hasNote ? t('weekNoteKeep') : t('weekNoteNew')} aria-label={`${t('weekNote')} ${row.name} ${dayLabel(row.date)}`}
          onChange={(event) => { setTarget(row, { ...target, note: event.target.value }) }} />
      </td>
    </tr>
  }

  const sectionLabel = t(section === 'abnormal' ? 'weekAbnormal' : 'weekMissing')

  const summary = useMemo(() => {
    const groups = new Map<string, number>()
    for (const row of chosen) {
      const label = `${currentLabel(row.current)} → ${currentLabel({ ...targetOf(row) })}`
      groups.set(label, (groups.get(label) ?? 0) + 1)
    }
    return [...groups]
  }, [chosen, targets])

  return (
    <section className={css.page} aria-labelledby="hr-attendance-week-title">
      <header className={css.head}>
        <h1 id="hr-attendance-week-title" className={css.title}>{t('weekTitle')}</h1>
        <Button variant="outline" icon={<IconChevronLeftOutlineRegular size={16} aria-hidden="true" />} disabled={saving} onClick={onBack}>
          {t('weekBack')}
        </Button>
      </header>
      <div className={css.context}>
        <div className={css.filters}>
          <div className={css.period}>
            <button type="button" className={css.iconButton} aria-label={t('previousWeek')} disabled={!sheet || saving || loading}
              onClick={() => { move(-7) }}>‹</button>
            <strong aria-live="polite">{sheet ? t('weekRange', { start: dayLabel(sheet.start), end: dayLabel(sheet.end) }) : ''}</strong>
            <button type="button" className={css.iconButton} aria-label={t('nextWeek')} disabled={!sheet || saving || loading || sheet.end >= sheet.today}
              onClick={() => { move(7) }}>›</button>
          </div>
          <select aria-label={t('allDepartments')} value={period.department} disabled={saving || loading}
            onChange={(event) => { changePeriod({ ...period, department: event.target.value }) }}>
            <option value="">{t('allDepartments')}</option>
            {(sheet?.departments ?? []).map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </div>
        {sheet ? <p className={css.meta}>{t('weekPeople', { count: sheet.counts.employees })}</p> : null}
      </div>
      {sheet ? <p className={css.meta}>{t('weekHolidayHint')}</p> : null}
      {notice ? <p className={css.alert} role="alert">{notice}</p> : null}
      {failure ? renderFactorySlot('hr.ui.state', { kind: 'error', message: failure, action: { label: t('retry'), onClick: () => { void load() } } }) : null}
      {!sheet && !failure ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 6 }) : null}
      {sheet ? <>
        <section className={css.section}>
          <div className={css.tabBar}>
            <SegmentedControl<Section> id={viewId} label={t('weekCategories')} value={section} onChange={setSection}
              className={css.tabs} disabled={saving} options={[
                { value: 'abnormal', label: t('weekCategoryCount', { section: t('weekAbnormal'), count: sheet.counts.abnormal }) },
                { value: 'missing', label: t('weekCategoryCount', { section: t('weekMissing'), count: sheet.counts.missing }) },
              ]} />
          </div>
          <div role="tabpanel" id={`${viewId}-${section}-panel`} aria-labelledby={`${viewId}-${section}`} aria-busy={loading}>
            {items.length ? <>
              <div className={css.tableToolbar}>
                <div className={css.tools}>
                  <label><input type="checkbox" checked={marked.length === items.length} disabled={editingBlocked}
                    onChange={(event) => { toggle(items.map(row => row.key), event.target.checked) }} />{t('weekSelectAll', { section: sectionLabel })}</label>
                  <label>{t('weekSetSelected')}
                    <select value="" disabled={editingBlocked || !marked.length}
                      onChange={(event) => { if (event.target.value) setSelectedTo(section, event.target.value === 'none' ? null : event.target.value as AttendanceStatus) }}>
                      <option value="">…</option>
                      {section === 'missing' ? <option value="none">{t('weekUndecided')}</option> : null}
                      {STATUSES.map(status => <option key={status} value={status}>{t(`status.${status}`)}</option>)}
                    </select>
                  </label>
                  {marked.length ? <span className={css.count}>{t('weekSelected', { count: marked.length })}</span> : null}
                </div>
                <div className={css.pager}>
                  {renderFactorySlot('hr.ui.pager', { page, pageCount, total: items.length, onPage: (next: number) => {
                    setPages(current => ({ ...current, [section]: next }))
                  } })}
                </div>
              </div>
              <table className={css.table} role="table" aria-label={sectionLabel}>
                <thead role="rowgroup"><tr role="row">
                  <th role="columnheader" scope="col" aria-label={t('weekSelectAll', { section: sectionLabel })} />
                  <th role="columnheader" scope="col">{t('weekEmployee')}</th>
                  <th role="columnheader" scope="col">{t('weekDate')}</th>
                  <th role="columnheader" scope="col">{t('weekCurrent')}</th>
                  <th role="columnheader" scope="col">{t('weekTarget')}</th>
                  <th role="columnheader" scope="col">{t('weekNote')}</th>
                </tr></thead>
                <tbody role="rowgroup">{visible.map(rowView)}</tbody>
              </table>
            </> : <p className={css.empty}>{t(section === 'abnormal' ? 'weekNoAbnormal' : 'weekNoMissing')}</p>}
          </div>
        </section>
        <footer className={css.footer}>
          <Button variant="primary" disabled={!chosen.length || editingBlocked} onClick={() => { setConfirming(true) }}>
            {t('weekSubmit', { count: chosen.length })}
          </Button>
        </footer>
      </> : null}
      <Modal className="hr-workbench-dialog" open={confirming} onClose={() => { if (!saving) setConfirming(false) }}
        title={t('weekConfirmTitle', { count: chosen.length })} description={t('weekConfirmHint')} closeLabel={t('close')}
        footer={<div className={css.dialogActions}>
          <Button variant="outline" disabled={saving} onClick={() => { setConfirming(false) }}>{t('cancel')}</Button>
          <Button variant="primary" disabled={saving || !chosen.length} onClick={() => { void submit() }}>{t('weekConfirmSave')}</Button>
        </div>}>
        <ul className={css.summary}>{summary.map(([label, count]) => <li key={label}>{label}<b>{count}</b></li>)}</ul>
        <ul className={css.details}>{chosen.map(row => <li key={row.key}>
          {row.name} · {dayLabel(row.date)} · {currentLabel(row.current)} → {currentLabel(targetOf(row))}
          {targetOf(row).note.trim() ? ` · ${targetOf(row).note.trim()}` : ''}
        </li>)}</ul>
      </Modal>
    </section>
  )
}
