/** Grouped tasks with confirmation for completion and deletion. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Button, Modal, Pill, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { HrTask, TaskFields } from './api.ts'
import { TaskForm, type FormLabels } from './TaskForm.tsx'
import { TasksNav } from './TasksNav.tsx'
import type { TasksSnapshot } from './tasks-source.ts'
import css from './TasksPage.module.css'

/** Data and commands injected into the page; each change returns whether it went through. */
export interface TasksInjected {
  readonly hooks: { readonly tasks: HostObservable<TasksSnapshot> }
  readonly load: (reauth: () => void) => void
  readonly create: (id: string, fields: TaskFields, reauth: () => void) => Promise<boolean>
  readonly edit: (id: string, revision: number, fields: TaskFields, reauth: () => void) => Promise<boolean>
  readonly remove: (task: HrTask, reauth: () => void) => Promise<boolean>
  readonly complete: (ids: readonly string[], reauth: () => void) => Promise<boolean>
  readonly reopen: (task: HrTask, reauth: () => void) => Promise<boolean>
}

type TasksPageProps = PropsRuntime<'hr.home.agenda'> & PropsLocale<'hrTasks'> & InjectFace<TasksInjected> & PropsRenderFactories
type Filter = 'open' | 'done' | 'all'
type Confirmation = { readonly kind: 'complete'; readonly tasks: readonly HrTask[] }
  | { readonly kind: 'delete'; readonly task: HrTask }
const TASK_PAGE_SIZE = 20
const workdayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore' })
const byDeadline = (a: HrTask, b: HrTask): number => a.due_date.localeCompare(b.due_date)
  || (a.due_time ?? '24:00').localeCompare(b.due_time ?? '24:00') || b.created_at.localeCompare(a.created_at)

/** How urgent a task is, from its dates; `tone` colors its tag. */
function urgency(task: HrTask, today: string): { readonly key: 'overdue' | 'dueToday' | 'open' | 'done' | 'released'; readonly tone: TagTone } {
  if (task.completed_at) return task.reminder_kind ? { key: 'released', tone: 'neutral' } : { key: 'done', tone: 'success' }
  if (task.due_date < today) return { key: 'overdue', tone: 'danger' }
  if (task.due_date === today) return { key: 'dueToday', tone: 'warning' }
  return { key: 'open', tone: 'outline' }
}

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, and the injected source and commands.
 * @returns the page element.
 */
export function TasksPage({
  t, actor, accounts, epoch, reauth, initialFilter, navigate, useTasks, load, create, edit, remove, complete, reopen, renderFactorySlot,
}: TasksPageProps): ReactNode {
  const state = useTasks(snapshot => snapshot)
  useEffect(() => { load(reauth) }, [epoch])
  const [filter, setFilter] = useState<Filter>('open')
  const [owner, setOwner] = useState('')
  const [due, setDue] = useState(initialFilter === 'overdue' || initialFilter === 'today' ? initialFilter : '')
  const [employee, setEmployee] = useState('')
  const [daily, setDaily] = useState(!initialFilter)
  const [page, setPage] = useState(1)
  const [form, setForm] = useState<{ readonly task: HrTask | null; readonly id: string } | null>(null)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [confirmationFailed, setConfirmationFailed] = useState(false)
  const deleting = confirmation?.kind === 'delete'
  const confirmedTasks = confirmation?.kind === 'delete' ? [confirmation.task] : confirmation?.tasks ?? []
  const ready = state.status === 'ready' ? state : null
  useEffect(() => {
    setDaily(!initialFilter)
    setDue(initialFilter === 'overdue' || initialFilter === 'today' ? initialFilter : '')
    setEmployee(['', 'all', 'today', 'overdue'].includes(initialFilter) ? '' : initialFilter)
    setFilter('open'); setPage(1); setSelectedIds(new Set())
  }, [initialFilter])
  const matches = useMemo(() => (ready?.tasks ?? [])
    .filter(task => daily ? task.due_date === ready?.today || (task.due_date < (ready?.today ?? '') && (!task.completed_at
      || workdayFormat.format(new Date(task.completed_at)) === ready?.today))
      : (filter === 'all' || (filter === 'done') === Boolean(task.completed_at)) && (!owner || task.owner_id === owner)
      && (!employee || task.employee_id === employee)
      && (!due || (!task.completed_at && (due === 'today' ? task.due_date === ready?.today : task.due_date < (ready?.today ?? '')))))
    .sort((a, b) => Number(Boolean(a.completed_at)) - Number(Boolean(b.completed_at))
      || byDeadline(a, b)),
  [ready?.tasks, ready?.today, daily, filter, owner, due, employee])
  const nextTask = daily && !matches.some(task => !task.completed_at) && ready
    ? ready.tasks.filter(task => !task.completed_at && task.due_date > ready.today).sort(byDeadline)[0]
    : undefined
  const date = ready ? new Date(ready.today + 'T12:00:00+08:00') : null
  const completedCount = matches.filter(task => task.completed_at).length
  const pages = Math.max(1, Math.ceil(matches.length / TASK_PAGE_SIZE))
  const current = Math.min(page, pages)
  const visible = matches.slice((current - 1) * TASK_PAGE_SIZE, current * TASK_PAGE_SIZE)
  const selected = matches.filter(task => selectedIds.has(task.id) && !task.completed_at && !task.reminder_kind)
  const labels: FormLabels = {
    heading: form?.task ? t('formEdit') : t('formNew'), title: t('fieldTitle'), owner: t('fieldOwner'), due: t('fieldDue'), time: t('fieldTime'),
    employee: t('fieldEmployee'), noEmployee: t('noEmployee'), save: t('save'), cancel: t('cancel'), titleRequired: t('titleRequired'),
  }
  const submit = async (fields: TaskFields): Promise<void> => {
    if (!form) return
    const done = form.task ? await edit(form.task.id, form.task.revision, fields, reauth) : await create(form.id, fields, reauth)
    if (done) {
      setForm(null)
      if (ready && fields.due_date > ready.today) { setDaily(false); setFilter('open'); setDue(''); setEmployee(''); setOwner(''); setPage(1) }
    }
  }
  const toggleTask = (id: string, checked: boolean): void => {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }
  const resetPageSelection = (): void => { setPage(1); setSelectedIds(new Set()) }
  const openConfirmation = (next: Confirmation): void => {
    setConfirmationFailed(false)
    setConfirmation(next)
  }
  const confirm = async (): Promise<void> => {
    if (!confirmation || ready?.busy) return
    setConfirmationFailed(false)
    const done = confirmation.kind === 'delete' ? await remove(confirmation.task, reauth)
      : await complete(confirmation.tasks.map(task => task.id), reauth)
    if (done) {
      if (confirmation.kind === 'delete') toggleTask(confirmation.task.id, false)
      else setSelectedIds(new Set())
      setConfirmation(null)
    } else {
      setConfirmationFailed(true)
    }
  }
  const ownerName = (id: string): string => accounts.find(person => person.id === id)?.name ?? ''
  const employeeName = (id: string | null): string => {
    const person = id ? ready?.employees.find(candidate => candidate.id === id) : undefined
    return person ? `${person.name} ${person.number}` : ''
  }
  const filtered = Boolean(owner || due || employee)
  const clearFilters = (): void => { setOwner(''); setDue(''); setEmployee(''); resetPageSelection() }
  const groupOf = (task: HrTask): 'overdueGroup' | 'todayGroup' | 'laterGroup' | 'doneGroup' => {
    if (task.completed_at) return 'doneGroup'
    if (!ready) return 'laterGroup'
    return task.due_date < ready.today ? 'overdueGroup' : task.due_date === ready.today ? 'todayGroup' : 'laterGroup'
  }
  return (
    <div className={css.page}>
      <header className={css.head}>
        <div className={css.heading}>
          <h1 className={css.title}>{t('title')}</h1>
        </div>
        <div className={css.headerActions}>
          {!daily && selected.length > 0 ? <Button variant="outline" disabled={!ready || ready.busy}
            onClick={() => { openConfirmation({ kind: 'complete', tasks: selected }) }}>
            {selected.length ? t('completeSelectedCount', { count: selected.length }) : t('completeSelected')}
          </Button> : null}
          <Button variant="primary" disabled={!ready || ready.busy} onClick={() => { setForm({ task: null, id: randomUUID() }) }}>{t('add')}</Button>
        </div>
      </header>
      {state.status === 'loading' ? <section className={css.list}>{renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 5 })}</section> : null}
      {state.status === 'error' ? (
        <section className={css.list}>
          {renderFactorySlot('hr.ui.state', { kind: 'error', message: state.message, action: { label: t('retry'), onClick: () => { load(reauth) } } })}
        </section>
      ) : null}
      {ready ? (
        <>
          <div className={css.planner} data-daily={daily}>
            {daily && date ? <aside className={css.calendar} aria-label={ready.today}>
              <span>{new Intl.DateTimeFormat(t('dateLocale'), { year: 'numeric', month: 'long', timeZone: 'Asia/Singapore' }).format(date)}</span>
              <strong>{ready.today.slice(-2)}</strong>
              <span>{new Intl.DateTimeFormat(t('dateLocale'), { weekday: 'long', timeZone: 'Asia/Singapore' }).format(date)}</span>
              <div className={css.progress}><span>{t('completedToday')}</span> <b>{completedCount} / {matches.length}</b>
                <progress value={completedCount} max={Math.max(1, matches.length)} aria-label={t('completedToday')} /></div>
            </aside> : null}
            <div className={css.agenda}>
              <div className={css.toolbar}>
                <TasksNav daily={daily} t={t} select={(value) => { setDaily(value); resetPageSelection() }} />
                <span>{t('openCount', { count: matches.length - completedCount })}</span>
              </div>
              {!daily ? <div className={css.filters}>
                <div className={css.pills} role="group" aria-label={t('title')}>
                  {([['open', 'statusOpen'], ['done', 'statusDone'], ['all', 'statusAll']] as const).map(([value, key]) => (
                    <Pill key={value} active={filter === value} onClick={() => { setFilter(value); setDue(''); resetPageSelection() }}>{t(key)}</Pill>
                  ))}
                </div>
                <select className={css.input} value={owner} aria-label={t('fieldOwner')} onChange={(event) => { setOwner(event.target.value); resetPageSelection() }}>
                  <option value="">{t('allOwners')}</option>
                  {accounts.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
                </select>
                <select className={css.input} value={due} aria-label={t('fieldDue')} onChange={(event) => {
                  const value = event.target.value
                  setDue(value === 'today' || value === 'overdue' ? value : '')
                  if (value) setFilter('open')
                  resetPageSelection()
                }}>
                  <option value="">{t('allDates')}</option>
                  <option value="overdue">{t('overdue')}</option>
                  <option value="today">{t('dueToday')}</option>
                </select>
                <select className={css.input} value={employee} aria-label={t('fieldEmployee')}
                  onChange={(event) => { setEmployee(event.target.value); resetPageSelection() }}>
                  <option value="">{t('allEmployees')}</option>
                  {ready.employees.map(person => <option key={person.id} value={person.id}>{person.name} · {person.number}</option>)}
                </select>
              </div> : null}
              {ready.problem && !confirmation ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
              <section className={css.list} aria-label={t('title')}>
                {visible.length === 0 ? renderFactorySlot('hr.ui.state', {
                  kind: 'empty', message: t(daily ? 'emptyToday' : 'empty'), action: !daily && filtered ? { label: t('clearFilters'), onClick: clearFilters } : undefined,
                }) : (
                  <ul className={css.rows}>
                    {visible.map((task, index) => {
                      const level = urgency(task, ready.today)
                      const manual = !task.reminder_kind
                      const subject = employeeName(task.employee_id)
                      const group = groupOf(task)
                      const previous = visible[index - 1]
                      const heading = previous === undefined || groupOf(previous) !== group
                      return (
                        <li key={task.id}>
                          {heading && !daily ? <h2 className={css.groupTitle}>{t(group)}</h2> : null}
                          <div className={css.row} data-done={task.completed_at ? 'true' : undefined}>
                            {daily && manual ? <input type="checkbox" className={css.selectionCheck} checked={Boolean(task.completed_at)}
                              aria-label={t(task.completed_at ? 'reopenTask' : 'finishTask', { title: task.title })} disabled={ready.busy}
                              onChange={() => { void (task.completed_at ? reopen(task, reauth) : complete([task.id], reauth)) }} />
                              : task.completed_at ? <span className={css.check} data-state="done" aria-hidden="true" /> : manual ? (
                                <input type="checkbox" className={css.selectionCheck} checked={selectedIds.has(task.id)} disabled={ready.busy}
                                  aria-label={t('selectTask', { title: task.title })} onChange={(event) => { toggleTask(task.id, event.target.checked) }} />
                              ) : <span className={css.check} data-state="locked" title={t('autoHint')} aria-label={t('auto')} />}
                            {daily ? <time className={css.time} dateTime={task.due_date}>{task.due_date < ready.today
                              ? task.due_date.slice(5).replace('-', '/') : task.due_time ?? t('anyTime')}</time> : null}
                            <div className={css.main}>
                              <span className={css.rowTitle}>{task.title}</span>
                              <span className={css.meta}>
                                {ownerName(task.owner_id)}{!daily ? ` · ${task.due_date}${task.due_time ? ' ' + task.due_time : ''}` : ''}
                                {subject && task.employee_id ? <> · <button type="button" className={css.textButton}
                                  onClick={() => { navigate('roster', task.employee_id ?? '') }}>{subject}</button></> : null}
                                {task.completed_at && task.completed_by ? ` · ${t('doneBy', { name: task.completed_by })}` : ''}
                                {task.reminder_kind && !task.completed_at ? ` · ${t('auto')}` : ''}
                              </span>
                            </div>
                            <Tag className={css.status} tone={level.tone}>
                              {level.key === 'overdue' ? t('lateDays', { count: Math.round((Date.parse(ready.today) - Date.parse(task.due_date)) / 86400000) }) : t(level.key)}
                            </Tag>
                            <div className={css.actions}>
                              {manual ? renderFactorySlot('hr.ui.more', {
                                label: t('moreActions'), disabled: ready.busy,
                                items: [
                                  ...(task.completed_at ? [] : [{ id: 'edit', label: t('edit') }]),
                                  { id: 'delete', label: t('delete'), danger: true, separatorBefore: true },
                                ],
                                onSelect: (action) => {
                                  if (action === 'delete') openConfirmation({ kind: 'delete', task })
                                  else if (action === 'edit') setForm({ task, id: task.id })
                                },
                              }) : null}
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
                {matches.length > 0 && (!daily || pages > 1) ? <div className={css.pagerRow}>
                  {renderFactorySlot('hr.ui.pager', { page: current, pageCount: pages, total: matches.length, onPage: setPage })}
                </div> : null}
              </section>
              {nextTask ? <button type="button" className={css.upNext} onClick={() => { setDaily(false); clearFilters(); setFilter('open') }}>
                {t('upNext', { date: nextTask.due_date, title: nextTask.title })}</button> : null}
            </div>
          </div>
          <Modal open={confirmation !== null} title={t(deleting ? 'deleteTitle' : 'completeTitle')} closeLabel={t('close')}
            description={deleting ? t('deleteDescription') : t('completeDescription', { count: confirmedTasks.length })}
            {...(deleting ? { tone: 'warning' as const } : {})}
            className={`hr-workbench-dialog ${css.dialog ?? ''}`} onClose={() => { if (!ready.busy) setConfirmation(null) }}
            footer={<>
              <Button variant="outline" data-modal-autofocus disabled={ready.busy} onClick={() => { setConfirmation(null) }}>{t('cancel')}</Button>
              <Button variant="primary" disabled={ready.busy} onClick={() => { void confirm() }}>
                {deleting ? t(ready.busy ? 'deleting' : 'deleteConfirm') : t(ready.busy ? 'completing' : 'completeConfirm')}
              </Button>
            </>}>
            <ul className={css.confirmationList}>{confirmedTasks.map(task => <li key={task.id}>{task.title}</li>)}</ul>
            {confirmationFailed ? <p className={css.problem} role="alert">{ready.problem ?? t(deleting ? 'deleteFailed' : 'completionFailed')}</p> : null}
          </Modal>
          <Modal open={form !== null} onClose={() => { if (!ready.busy) setForm(null) }} title={labels.heading} closeLabel={t('cancel')} className={`hr-workbench-dialog ${css.dialog ?? ''}`}>
            {form ? (
              <TaskForm key={form.task?.id ?? 'new'} task={form.task} owners={accounts} employees={ready.employees} defaultOwner={actor.id}
                today={ready.today} busy={ready.busy} labels={labels} onSubmit={(fields) => { void submit(fields) }}
                onCancel={() => { setForm(null) }} />
            ) : null}
            {ready.problem ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
          </Modal>
        </>
      ) : null}
    </div>
  )
}
