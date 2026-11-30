/** The Feishu sync page: connection badge, one read and its reviewable differences, and the paged history of reads. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Modal, SegmentedTabs, Switch, Tag, type SegmentedTab, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { Run, RunRow, RowAction, RunStatus, SettingsForm, SyncSettings, decideFieldReview, readFieldReviews } from './api.ts'
import { FieldReviewPanel } from './FieldReviewPanel.tsx'
import { HISTORY_SIZE, type SyncSnapshot } from './sync-source.ts'
import css from './SyncPage.module.css'

/** Data and commands injected into the page; each command resolves to whether it went through. */
export interface SyncInjected {
  readonly hooks: { readonly sync: HostObservable<SyncSnapshot> }
  readonly load: (reauth: () => void) => void
  readonly page: (page: number, reauth: () => void) => void
  readonly save: (form: SettingsForm, reauth: () => void) => Promise<boolean>
  readonly read: (check: boolean, reauth: () => void) => Promise<boolean>
  readonly open: (id: string, reauth: () => void) => Promise<boolean>
  readonly confirm: (id: string, reauth: () => void) => Promise<boolean>
  readonly cancel: (id: string, reauth: () => void) => Promise<boolean>
  readonly remove: (id: string, reauth: () => void) => Promise<boolean>
  readonly correct: (id: string, sourceUserId: string, values: Readonly<Record<string, string>>, reauth: () => void) => Promise<boolean>
  readonly readReviews: typeof readFieldReviews
  readonly decideReview: typeof decideFieldReview
}

type SyncPageProps = PropsRuntime<'hr.page'> & PropsLocale<'hrSync'> & PropsRenderFactories & InjectFace<SyncInjected>
type T = SyncPageProps['t']

// The service stores times in UTC and the workbench shows them in Singapore time, like its other pages.
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' })

const ACTION: Readonly<Record<RowAction, { readonly key: 'actionCreate' | 'actionLink' | 'actionUpdate' | 'actionUnchanged'; readonly tone: TagTone }>> = {
  create: { key: 'actionCreate', tone: 'info' },
  link: { key: 'actionLink', tone: 'warning' },
  update: { key: 'actionUpdate', tone: 'warning' },
  unchanged: { key: 'actionUnchanged', tone: 'neutral' },
}
const STATE: Readonly<Record<RunStatus, { readonly key: 'stateReading' | 'statePreview' | 'stateApplied' | 'stateFailed' | 'stateCancelled' | 'stateSuperseded' | 'stateExpired'; readonly tone: TagTone }>> = {
  reading: { key: 'stateReading', tone: 'info' },
  preview: { key: 'statePreview', tone: 'warning' },
  applied: { key: 'stateApplied', tone: 'success' },
  failed: { key: 'stateFailed', tone: 'danger' },
  cancelled: { key: 'stateCancelled', tone: 'neutral' },
  superseded: { key: 'stateSuperseded', tone: 'neutral' },
  expired: { key: 'stateExpired', tone: 'neutral' },
}
const KIND: Readonly<Record<string, 'kindManual' | 'kindCheck' | 'kindScheduled'>> = {
  manual: 'kindManual', check: 'kindCheck', scheduled: 'kindScheduled',
}

/** Fields a reviewer may correct, in form order; name and work number identify the person and are not offered. */
const EDITABLE = ['department', 'job', 'status', 'employment_type', 'hire_date', 'last_day', 'manager', 'work_location', 'email', 'mobile'] as const
type Editable = typeof EDITABLE[number]
// Mirrors the service's EmployeeStatus and EmploymentType choices.
const CHOICES: Partial<Record<Editable, readonly string[]>> = {
  status: ['待入职', '试用期', '在职', '待离职', '离职', '取消入职'],
  employment_type: ['', '正式', '全职', '兼职', '实习', '外包', '劳务', '顾问', '承包商', '其他'],
}
const DATES: ReadonlySet<Editable> = new Set(['hire_date', 'last_day'])

type Filter = 'changed' | RowAction
const ROWS_PER_PAGE = 20

const valueText = (value: unknown): string => (value === null || value === undefined ? '' : String(value))

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, factories, and the injected source and commands.
 * @returns the page element.
 */
export function SyncPage(props: SyncPageProps): ReactNode {
  const { t, actor, epoch, reauth, useSync, load, read, save, renderFactorySlot } = props
  const state = useSync(snapshot => snapshot)
  useEffect(() => { load(reauth) }, [epoch])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [reviewView, setReviewView] = useState<'sync' | 'pending' | 'history'>('sync')
  const ready = state.status === 'ready' ? state : null
  const settings = ready?.settings ?? null
  const busy = ready?.busy ?? false
  const canReview = actor.review_employee_imports === true
  const canManage = (actor.manage_sync ?? actor.manage_access) === true

  // Every read covers everyone the app may read; a stored pilot scope from earlier versions is widened first.
  const readAll = async (): Promise<void> => {
    if (!settings) return
    if (settings.scope !== 'all' && canManage) {
      const widened = await save({
        revision: settings.revision, scope: 'all', pilot_employees: {}, confirm_all: true,
        schedule_enabled: false, schedule_hour: settings.schedule_hour, max_auto_changes: settings.max_auto_changes,
      }, reauth)
      if (!widened) return
    }
    await read(false, reauth)
  }

  const menu = [
    ...canManage ? [{ id: 'settings', label: t('settings') }] : [],
    ...canReview && settings?.configured ? [{ id: 'check', label: t('check') }] : [],
  ]

  return (
    <div className={css.page}>
      <header className={css.head}>
        <div className={css.heading}>
          <h1 className={css.title}>{t('title')}</h1>
          {settings ? <ConnectionBadge t={t} settings={settings} history={ready?.history.items[0]?.status}
            onOpen={canManage ? () => { setSettingsOpen(true) } : undefined} /> : null}
        </div>
        {settings ? (
          <div className={css.tools}>
            {menu.length ? renderFactorySlot('hr.ui.more', {
              label: t('more'), items: menu, disabled: busy,
              onSelect: (id) => { if (id === 'settings') setSettingsOpen(true); else void read(true, reauth) },
            }) : null}
            {canReview ? (
              <Button variant="primary" disabled={busy || !settings.configured} onClick={() => { void readAll() }}>
                {busy ? t('reading') : t('preview')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>
      {state.status === 'loading' ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 3 }) : null}
      {state.status === 'error'
        ? renderFactorySlot('hr.ui.state', { kind: 'error', message: state.message, action: { label: t('retry'), onClick: () => { load(reauth) } } })
        : null}
      {settings && !settings.configured ? <p className={css.problem} role="alert">{t('notConfigured')}</p> : null}
      {ready?.error ? <p className={css.problem} role="alert">{ready.error}</p> : null}
      {ready?.outcome && !ready.error ? <p className={css.outcome} role="status">{t(ready.outcome)}</p> : null}
      {ready && canReview ? <SegmentedTabs size="sm" label={t('reviewNavigation')} value={reviewView}
        items={[
          { value: 'sync', id: 'sync-view-sync', panelId: 'sync-view-panel', label: t('reviewSync') },
          { value: 'pending', id: 'sync-view-pending', panelId: 'sync-view-panel', label: t('reviewPending') },
          { value: 'history', id: 'sync-view-history', panelId: 'sync-view-panel', label: t('reviewHistory') },
        ]}
        onChange={setReviewView} className={css.tabs} /> : null}
      <div id="sync-view-panel" role={ready && canReview ? 'tabpanel' : undefined}
        aria-labelledby={ready && canReview ? `sync-view-${reviewView}` : undefined} className={css.viewBody}>
        {ready && (reviewView === 'sync' || !canReview) ? (
          <>
            {ready.run ? <RunPanel {...props} run={ready.run} busy={busy} canReview={canReview} /> : (
              canReview ? <section className={css.emptyCard}><p className={css.note}>{t('empty')}</p></section> : null
            )}
            <HistoryPanel {...props} snapshot={ready} busy={busy} canReview={canReview} />
          </>
        ) : null}
        {ready && canReview && reviewView !== 'sync' ? <FieldReviewPanel key={reviewView} pending={reviewView === 'pending'}
          t={t} read={props.readReviews} decide={props.decideReview} reauth={reauth} renderFactorySlot={renderFactorySlot} /> : null}
      </div>
      {settings && settingsOpen ? (
        <SettingsDialog t={t} settings={settings} busy={busy} canReview={canReview}
          onClose={() => { setSettingsOpen(false) }}
          onCheck={() => { void read(true, reauth).then((done) => { if (done) setSettingsOpen(false) }) }}
          onSave={(form) => { void save(form, reauth).then((done) => { if (done) setSettingsOpen(false) }) }} />
      ) : null}
    </div>
  )
}

/** The connection as a status pill; an administrator opens the settings from it. */
function ConnectionBadge({ t, settings, history, onOpen }: {
  t: T
  settings: SyncSettings
  history: RunStatus | undefined
  onOpen: (() => void) | undefined
}): ReactNode {
  const tone = !settings.configured ? 'off' : history === 'failed' ? 'warn' : 'on'
  const label = tone === 'off' ? t('disconnected') : tone === 'warn' ? t('connectionFailed') : t('connected')
  const title = t('connectionTitle', { company: settings.company || t('notSet'), app: settings.app_id || t('notSet') })
  const content = (
    <>
      <span className={css.dot} data-tone={tone} aria-hidden="true" />
      <span>{label}</span>
      {settings.configured && settings.schedule_enabled ? <span className={css.badgeExtra}>· {t('scheduleOn', { hour: settings.schedule_hour })}</span> : null}
    </>
  )
  return onOpen
    ? <button type="button" className={css.badge} data-tone={tone} title={title} onClick={onOpen}>{content}</button>
    : <span className={css.badge} data-tone={tone} title={title} role="status">{content}</span>
}

/** The read being looked at: filters, a paged and scrollable list, and an action bar that stays in view. */
function RunPanel({ t, reauth, confirm, cancel, correct, renderFactorySlot, run, busy, canReview }: SyncPageProps & {
  run: Run
  busy: boolean
  canReview: boolean
}): ReactNode {
  const [filter, setFilter] = useState<Filter>('changed')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<RunRow | null>(null)
  useEffect(() => { setFilter('changed'); setQuery(''); setPage(1) }, [run.id])
  useEffect(() => { setPage(1) }, [filter, query])

  const rows = run.rows ?? []
  const counts = run.counts
  const changed = counts ? counts.create + counts.link + counts.update : 0
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return rows.filter(row => (filter === 'changed' ? row.action !== 'unchanged' : row.action === filter)
      && (!needle || row.name.toLowerCase().includes(needle) || row.number.toLowerCase().includes(needle)))
  }, [rows, filter, query])
  const pageCount = Math.max(1, Math.ceil(shown.length / ROWS_PER_PAGE))
  const current = Math.min(page, pageCount)
  const visible = shown.slice((current - 1) * ROWS_PER_PAGE, current * ROWS_PER_PAGE)
  const reviewable = run.status === 'preview' && canReview

  const tabs: SegmentedTab<Filter>[] = counts ? [
    { value: 'changed', label: t('filterChanged', { count: changed }), id: 'sync-tab-changed', panelId: 'sync-rows' },
    ...(['create', 'update', 'link', 'unchanged'] as const).filter(action => counts[action] > 0).map(action => ({
      value: action, label: `${t(ACTION[action].key)} ${counts[action]}`, id: `sync-tab-${action}`, panelId: 'sync-rows',
    })),
  ] : []
  const [firstTab, ...restTabs] = tabs

  return (
    <section className={css.card} aria-labelledby="sync-run">
      <div className={css.runHead}>
        <h2 id="sync-run" className={css.cardTitle}>{run.kind === 'check' ? t('resultCheck') : t('resultPreview')}</h2>
        <Tag tone={STATE[run.status].tone}>{t(STATE[run.status].key)}</Tag>
        <span className={css.note}>{timeFormat.format(new Date(run.created_at))}</span>
      </div>
      {run.message ? <p className={css.problem} role="alert">{run.message}</p> : null}
      {(run.review_count ?? 0) > 0 ? <p className={css.notice}>{t('reviewRunHint', { count: run.review_count ?? 0 })}</p> : null}
      {run.issues?.length ? (
        <div className={css.problem} role="alert">
          <p>{t('issues')}</p>
          <ul className={css.plain}>{run.issues.map((item, index) => <li key={index}>{item.number ? `${item.number}：` : ''}{item.reason}</li>)}</ul>
        </div>
      ) : null}
      {(run.warnings && Object.keys(run.warnings).length) || run.missing?.length ? (
        <p className={css.notice}>
          {run.warnings && Object.keys(run.warnings).length ? t('warnings') : ''}
          {run.missing?.length ? ` ${t('missing', { numbers: run.missing.join('、') })}` : ''}
        </p>
      ) : null}
      {rows.length && firstTab ? (
        <>
          <div className={css.filters}>
            <SegmentedTabs size="sm" label={t('filterLabel')} items={[firstTab, ...restTabs]} value={filter} onChange={setFilter} className={css.tabs} />
            <input className={css.search} type="search" value={query} placeholder={t('search')} aria-label={t('search')}
              onChange={(event) => { setQuery(event.target.value) }} />
          </div>
          <div id="sync-rows" role="tabpanel" aria-labelledby={`sync-tab-${filter}`} className={css.rows}>
            {visible.length === 0 ? <p className={css.rowsEmpty}>{query ? t('noMatch') : t('noChanges')}</p> : visible.map(row => (
              <div key={row.source_user_id} className={css.row}>
                <div className={css.rowHead}>
                  <span className={css.rowTitle}>{row.name}</span>
                  <span className={css.number}>{row.number}</span>
                  <Tag tone={ACTION[row.action].tone}>{t(ACTION[row.action].key)}</Tag>
                  {row.edited?.length ? <Tag tone="info">{t('edited')}</Tag> : null}
                  {reviewable && row.action === 'create' && row.values ? (
                    <button type="button" className={css.rowAction} disabled={busy} onClick={() => { setEditing(row) }}>{t('edit')}</button>
                  ) : null}
                </div>
                <div className={css.changeList}>
                  {row.changes.length ? row.changes.filter(change => row.action !== 'create' || (change.field !== 'name' && change.field !== 'number')).map(change => (
                    <span key={change.field} className={css.change}>
                      <span className={css.label}>{change.label}</span>
                      {row.action === 'create' ? null : <span className={css.before}>{valueText(change.before) || t('blank')}</span>}
                      {row.action === 'create' ? null : <span className={css.arrow} aria-hidden="true">→</span>}
                      <span className={css.after}>{valueText(change.after) || t('blank')}</span>
                    </span>
                  )) : <span className={css.note}>{t('noChanges')}</span>}
                </div>
              </div>
            ))}
          </div>
          {renderFactorySlot('hr.ui.pager', { page: current, pageCount, total: shown.length, onPage: setPage })}
        </>
      ) : null}
      {reviewable ? (
        <div className={css.actionBar}>
          <span className={css.note}>{t('expires')}</span>
          <div className={css.actions}>
            <Button variant="outline" disabled={busy} onClick={() => { void cancel(run.id, reauth) }}>{t('discard')}</Button>
            <Button variant="primary" disabled={busy || Boolean(run.issues?.length)} onClick={() => { void confirm(run.id, reauth) }}>
              {t('confirm', { count: changed })}
            </Button>
          </div>
        </div>
      ) : null}
      {editing ? (
        <EditDialog t={t} row={editing} busy={busy} onClose={() => { setEditing(null) }}
          onSave={(values) => {
            void correct(run.id, editing.source_user_id, values, reauth).then((done) => { if (done) setEditing(null) })
          }} />
      ) : null}
    </section>
  )
}

/** Correct the values of one person before they are written. */
function EditDialog({ t, row, busy, onClose, onSave }: {
  t: T
  row: RunRow
  busy: boolean
  onClose: () => void
  onSave: (values: Record<string, string>) => void
}): ReactNode {
  const original = useMemo(() => {
    const values: Partial<Record<Editable, string>> = {}
    for (const field of EDITABLE) {
      const source = field === 'mobile' ? row.details : row.values
      if (source && field in source) values[field] = valueText(source[field])
    }
    return values
  }, [row])
  const [draft, setDraft] = useState(original)
  const fields = EDITABLE.filter(field => field in original)
  const changed = Object.fromEntries(fields.filter(field => draft[field] !== original[field]).map(field => [field, draft[field] ?? '']))
  return (
    <Modal className="hr-workbench-dialog" open title={t('editTitle', { name: row.name, number: row.number })} description={t('editHelp')} closeLabel={t('close')}
      onClose={() => { if (!busy) onClose() }}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancelEdit')}</Button>
          <Button variant="primary" disabled={busy || Object.keys(changed).length === 0} onClick={() => { onSave(changed) }}>{t('editSave')}</Button>
        </>
      )}>
      <div className={css.grid}>
        {fields.map((field, index) => {
          const choices = CHOICES[field]
          const value = draft[field] ?? ''
          const update = (next: string): void => { setDraft(current => ({ ...current, [field]: next })) }
          return (
            <label key={field} className={css.field}>
              <span>{t(`field_${field}`)}</span>
              {choices ? (
                <select className={css.input} value={value} disabled={busy} onChange={(event) => { update(event.target.value) }}>
                  {choices.includes(value) ? null : <option value={value}>{value}</option>}
                  {choices.map(choice => <option key={choice} value={choice}>{choice || t('blank')}</option>)}
                </select>
              ) : (
                <input className={css.input} type={DATES.has(field) ? 'date' : field === 'email' ? 'email' : 'text'} value={value} disabled={busy}
                  {...index === 0 ? { 'data-modal-autofocus': true } : {}} onChange={(event) => { update(event.target.value) }} />
              )}
            </label>
          )
        })}
      </div>
    </Modal>
  )
}

/** Earlier reads, one page at a time, each viewable and deletable. */
function HistoryPanel({ t, reauth, open, remove, page, renderFactorySlot, snapshot, busy, canReview, load }: SyncPageProps & {
  snapshot: Extract<SyncSnapshot, { status: 'ready' }>
  busy: boolean
  canReview: boolean
}): ReactNode {
  const [deleting, setDeleting] = useState<string | null>(null)
  const { items, total, page: current } = snapshot.history
  return (
    <section className={css.card} aria-labelledby="sync-history">
      <div className={css.cardHead}>
        <h2 id="sync-history" className={css.cardTitle}>{t('history')}</h2>
        <button type="button" className={css.linkButton} disabled={busy} onClick={() => { load(reauth) }}>{t('refresh')}</button>
      </div>
      {items.length === 0 ? <p className={css.note}>{t('noHistory')}</p> : (
        <ul className={css.history}>
          {items.map(item => (
            <li key={item.id} className={css.historyRow} data-current={snapshot.run?.id === item.id || undefined}>
              <button type="button" className={css.historyMain} disabled={busy} onClick={() => { void open(item.id, reauth) }}>
                <span className={css.historyKind}>{t(KIND[item.kind] ?? 'kindManual')}</span>
                <span className={css.historyTime}>{timeFormat.format(new Date(item.created_at))}</span>
                {item.message ? <span className={css.historyMessage} title={item.message}>{item.message}</span> : null}
              </button>
              <Tag tone={STATE[item.status].tone}>{t(STATE[item.status].key)}</Tag>
              {renderFactorySlot('hr.ui.more', {
                label: t('more'), disabled: busy,
                items: [
                  { id: 'view', label: t('view') },
                  ...canReview && item.status !== 'reading' ? [{ id: 'delete', label: t('delete'), danger: true, separatorBefore: true }] : [],
                ],
                onSelect: (id) => { if (id === 'view') void open(item.id, reauth); else setDeleting(item.id) },
              })}
            </li>
          ))}
        </ul>
      )}
      {renderFactorySlot('hr.ui.pager', {
        page: current, pageCount: Math.max(1, Math.ceil(total / HISTORY_SIZE)), total, onPage: (next) => { page(next, reauth) },
      })}
      <Modal className="hr-workbench-dialog" open={deleting !== null} tone="warning" title={t('deleteTitle')} description={t('deleteBody')} closeLabel={t('close')}
        onClose={() => { if (!busy) setDeleting(null) }}
        footer={(
          <>
            <Button variant="outline" disabled={busy} onClick={() => { setDeleting(null) }}>{t('cancelEdit')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => {
              if (deleting) void remove(deleting, reauth).then(() => { setDeleting(null) })
            }}>{t('delete')}</Button>
          </>
        )} />
    </section>
  )
}

/** Connection details, the connection check, and the daily schedule. */
function SettingsDialog({ t, settings, busy, canReview, onClose, onCheck, onSave }: {
  t: T
  settings: SyncSettings
  busy: boolean
  canReview: boolean
  onClose: () => void
  onCheck: () => void
  onSave: (form: SettingsForm) => void
}): ReactNode {
  const [schedule, setSchedule] = useState(settings.schedule_enabled)
  const [hour, setHour] = useState(settings.schedule_hour)
  const [maxAuto, setMaxAuto] = useState(String(settings.max_auto_changes))
  const dirty = schedule !== settings.schedule_enabled || hour !== settings.schedule_hour || maxAuto !== String(settings.max_auto_changes)
  const limit = Number(maxAuto)
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= 10000
  return (
    <Modal className="hr-workbench-dialog" open title={t('settings')} closeLabel={t('close')} onClose={() => { if (!busy) onClose() }}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancelEdit')}</Button>
          <Button variant="primary" disabled={busy || !dirty || !valid} onClick={() => {
            onSave({
              revision: settings.revision, scope: 'all', pilot_employees: {}, confirm_all: true,
              schedule_enabled: schedule, schedule_hour: hour, max_auto_changes: limit,
            })
          }}>{t('saveSettings')}</Button>
        </>
      )}>
      <div className={css.dialogBody}>
        <div className={css.section}>
          <h3 className={css.subTitle}>{t('connection')}</h3>
          <dl className={css.facts}>
            <dt>{t('tenant')}</dt><dd>{settings.company || t('notSet')}</dd>
            <dt>{t('app')}</dt><dd>{settings.app_id || t('notSet')}</dd>
          </dl>
          {canReview && settings.configured ? <div><Button variant="outline" disabled={busy} onClick={onCheck}>{t('check')}</Button></div> : null}
        </div>
        <div className={css.section}>
          <div className={css.switchRow}>
            <div>
              <p className={css.body}>{t('schedule')}</p>
              <p className={css.note}>{t('scheduleHelp')}</p>
            </div>
            <Switch checked={schedule} disabled={busy} label={t('schedule')} onChange={setSchedule} />
          </div>
          {schedule ? (
            <div className={css.grid}>
              <label className={css.field}>
                <span>{t('hour')}</span>
                <select className={css.input} value={hour} disabled={busy} onChange={(event) => { setHour(Number(event.target.value)) }}>
                  {Array.from({ length: 24 }, (_, value) => <option key={value} value={value}>{`${String(value).padStart(2, '0')}:00`}</option>)}
                </select>
              </label>
              <label className={css.field}>
                <span>{t('maxAuto')}</span>
                <input className={css.input} type="number" min={1} max={10000} value={maxAuto} disabled={busy}
                  onChange={(event) => { setMaxAuto(event.target.value) }} />
              </label>
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
