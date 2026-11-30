/** The activity panel of one synced Feishu document: what came in from Feishu and what the workbench wrote back. */
import { useEffect, useState, type ReactNode } from 'react'
import { IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CloudBatchResult } from './api.ts'
import css from './CloudCatalog.module.css'

type Copy = PropsLocale<'hrSync'>['t']

/** One field edit inside a synced record, as short display text. */
export interface HistoryField { field: string; before: string | null; after: string | null }
/** One record a sync touched. */
export interface HistoryRow { op: string; key?: string | undefined; label?: string | undefined; fields?: readonly HistoryField[] }
/** One history entry; batch details are read separately by ID. */
export interface HistoryItem {
  id: string
  direction: string
  status: string
  created_at: string
  actor: string | null
  result: string | null
  notification?: string
  summary: {
    op?: string
    key?: string
    label?: string
    field?: string
    before?: unknown
    value?: unknown
    count?: number
    items?: readonly HistoryRow[]
    structure?: number
    batch?: boolean
  } | null
}

const STATES = {
  pending: 'rvPending', applied: 'rvApplied', rejected: 'rvRejected', executing: 'rvExecuting', uncertain: 'rvUncertain',
  conflict: 'rvConflict', failed: 'rvFailed', reconciled: 'rvReconciled', superseded: 'rvSuperseded',
  batch_running: 'rvExecuting', batch_done: 'rvBatchSettled', skipped: 'rvBatchSkipped',
} as const
const OPS = { add: 'historyOpAdd', edit: 'historyOpEdit', delete: 'historyOpDelete', left_view: 'historyOpLeft' } as const
const TONE: Record<string, string> = { applied: 'ok', reconciled: 'ok', failed: 'bad', conflict: 'bad', rejected: 'bad', uncertain: 'warn' }
const NOTICES = { queued: 'rvNotifyPending', dispatching: 'rvNotifyPending', sent: 'rvSent', failed: 'rvNotifyFailed',
  sending: 'rvNotifyUnknown', unknown: 'rvNotifyUnknown' } as const
const PREVIEW = 3

/**
 * Side panel listing the document's activity, newest first, with each sync's record-level changes.
 * @param props - the entries, field-name lookup, value formatting, date formatting and close callback.
 * @returns the panel and its backdrop.
 */
export function HistoryDrawer({ t, entries, fieldName, plain, when, onClose, batchId, onBatch, readBatch }: {
  readonly t: Copy
  readonly entries: readonly HistoryItem[]
  readonly fieldName: (field: string) => string
  readonly plain: (value: unknown) => string
  readonly when: (iso: string) => string
  readonly onClose: () => void
  readonly batchId: string | undefined
  readonly onBatch: (id: string | undefined) => void
  readonly readBatch: (id: string, signal: AbortSignal) => Promise<CloudBatchResult>
}): ReactNode {
  const [direction, setDirection] = useState<'all' | 'in' | 'out'>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('keydown', escape) }
  }, [onClose])

  const needle = query.trim().toLocaleLowerCase()
  const text = (entry: HistoryItem): string => [
    entry.actor, entry.summary?.label, entry.summary?.key,
    ...(entry.summary?.items ?? []).flatMap(row => [row.label, row.key, ...(row.fields ?? []).flatMap(f => [f.before, f.after])]),
  ].filter(Boolean).join(' ').toLocaleLowerCase()
  const shown = entries.filter(entry => (direction === 'all' || entry.direction === direction) && (!needle || text(entry).includes(needle)))
  const toggle = (id: string): void => setOpen((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const value = (v: string | null): ReactNode => (v ? <span>{v}</span> : <span className={css.nil}>{t('valueEmpty')}</span>)

  const rowLine = (row: HistoryRow, index: number): ReactNode => (
    <li key={(row.key ?? '') + index} className={css.changeRow}>
      <span className={css.opTag} data-op={row.op}>{t(OPS[row.op as keyof typeof OPS] ?? 'historyOpEdit')}</span>
      <div className={css.changeBody}>
        <strong>{row.label || row.key}</strong>
        {row.fields?.length ? <dl>{row.fields.map(f => (
          <div key={f.field}><dt>{fieldName(f.field)}</dt><dd>{value(f.before)}<i aria-hidden="true">→</i>{value(f.after)}</dd></div>
        ))}</dl> : null}
      </div>
    </li>
  )

  return <>
    <div className={css.drawerBackdrop} onClick={onClose} aria-hidden="true" />
    <aside className={css.drawer} role="dialog" aria-modal="true" aria-labelledby="hr-history-title">
      <header className={css.drawerHead}>
        <div>
          <h3 id="hr-history-title">{t(batchId ? 'rvBatchDetails' : 'rvHistory')}</h3>
          {!batchId ? <small className={css.meta}>{t('historySub')}</small> : null}
        </div>
        <button type="button" className={css.drawerClose} aria-label={t('close')} title={t('close')} onClick={onClose}>×</button>
      </header>
      {batchId ? <BatchDetails key={batchId} id={batchId} t={t} readBatch={readBatch} onBack={() => onBatch(undefined)} /> : <>
        <div className={css.drawerTools}>
          <div className={css.tableChips} role="group" aria-label={t('historyDirection')}>
            {(['all', 'in', 'out'] as const).map(d => <button key={d} type="button" aria-pressed={direction === d}
              onClick={() => { setDirection(d) }}>{t(d === 'all' ? 'historyAll' : d === 'in' ? 'historyIn' : 'historyOut')}</button>)}
          </div>
          <label className={css.searchBox}>
            <IconSearchOutlineRegular size={14} aria-hidden="true" />
            <input type="search" aria-label={t('historyFind')} placeholder={t('historyFind')} value={query}
              onChange={(e) => { setQuery(e.target.value) }} />
          </label>
        </div>
        <ol className={css.timeline}>
          {shown.map((entry) => {
            const s = entry.summary
            const rows = s?.items ?? []
            const expanded = open.has(entry.id)
            const visible = expanded ? rows : rows.slice(0, PREVIEW)
            const hidden = (s?.count ?? 0) - rows.length - (s?.structure ?? 0)
            const notification = entry.notification && NOTICES[entry.notification as keyof typeof NOTICES]
            return <li key={entry.id} className={css.timelineItem} data-direction={entry.direction}>
              <span className={css.timelineDot} aria-hidden="true">{entry.direction === 'out' ? '↑' : '↓'}</span>
              <div className={css.timelineCard}>
                <div className={css.timelineHead}>
                  <strong>{t(entry.direction === 'out' ? 'historyOut' : 'historyIn')}</strong>
                  <span className={css.statePill} data-tone={TONE[entry.status] ?? 'idle'}>{t(STATES[entry.status as keyof typeof STATES] ?? 'rvPending')}</span>
                </div>
                <small className={css.meta}>{when(entry.created_at)}{entry.actor ? ' · ' + entry.actor : ''}</small>
                {s?.batch ? <button type="button" className={css.linkish} onClick={() => onBatch(entry.id)}>
                  {t('rvBatchDetailsCount', { count: s.count ?? 0 })}</button> : null}
                {entry.direction === 'out' && s && !s.batch ? <ul className={css.historyChanges}>{rowLine(rows[0] ?? {
                  op: s.op ?? 'edit', key: s.key, label: s.label,
                  fields: s.field && s.op !== 'delete'
                    ? [{ field: s.field, before: s.op === 'edit' ? plain(s.before) || null : null, after: plain(s.value) || null }] : [],
                }, 0)}</ul> : null}
                {entry.direction !== 'out' && s?.count !== undefined ? <>
                  <p className={css.timelineCount}>{t('historyAuto', { count: s.count })}</p>
                  {visible.length ? <ul className={css.historyChanges}>{visible.map(rowLine)}</ul> : null}
                  {rows.length > PREVIEW ? <button type="button" className={css.linkish} onClick={() => { toggle(entry.id) }}>
                    {t(expanded ? 'historyCollapse' : 'historyShowAll', { count: rows.length })}</button> : null}
                  {s.structure ? <small className={css.meta}>{t('historyStructure', { count: s.structure })}</small> : null}
                  {!rows.length && s.count ? <small className={css.meta}>{t('historyNoDetail')}</small>
                    : hidden > 0 ? <small className={css.meta}>{t('historyMore', { count: hidden })}</small> : null}
                </> : null}
                {entry.result ? <small className={css.meta}>{entry.result}</small> : null}
                {entry.direction === 'out' && (entry.status === 'applied' || entry.status === 'batch_done') && notification
                  ? <small className={css.meta}>{t(notification)}</small> : null}
              </div>
            </li>
          })}
        </ol>
        {shown.length ? null : <p className={css.empty}>{t(entries.length ? 'historyNoMatch' : 'historyEmpty')}</p>}
      </>}
    </aside>
  </>
}

function BatchDetails({ id, t, readBatch, onBack }: {
  readonly id: string
  readonly t: Copy
  readonly readBatch: (id: string, signal: AbortSignal) => Promise<CloudBatchResult>
  readonly onBack: () => void
}): ReactNode {
  const [batch, setBatch] = useState<CloudBatchResult | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function load(): Promise<void> {
      try {
        const result = await readBatch(id, controller.signal)
        if (controller.signal.aborted) return
        setBatch(result)
        if (result.status === 'batch_running') timer = setTimeout(() => { void load() }, 2000)
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [id, readBatch, attempt])
  const counts = { applied: 0, failed: 0, uncertain: 0, skipped: 0, pending: 0 }
  for (const item of batch?.items ?? []) counts[item.status]++
  const summary = [t('rvBatchVerifiedCount', { count: counts.applied })]
  if (counts.failed) summary.push(t('rvBatchFailedCount', { count: counts.failed }))
  if (counts.uncertain) summary.push(t('rvBatchUncertainCount', { count: counts.uncertain }))
  if (counts.skipped) summary.push(t('rvBatchSkippedCount', { count: counts.skipped }))
  const value = (v: string | null): string => v ?? t('valueEmpty')
  return <>
    <div className={css.drawerTools}>
      <button type="button" className={css.linkish} onClick={onBack}>{t('rvBatchBack')}</button>
      {error ? <p role="alert">{t('rvBatchReadError')} <button type="button" className={css.linkish}
        onClick={() => { setError(false); setAttempt(n => n + 1) }}>{t('retry')}</button></p> : null}
      {batch?.status === 'batch_done' ? <p>{summary.join(' · ')}</p>
        : !error ? <p role="status">{t('rvWorking')}</p> : null}
    </div>
    {batch?.status === 'batch_done' ? <ol className={css.timeline}>
      {batch.items.map((item, index) => <li key={index} className={css.timelineCard}>
        <div className={css.timelineHead}>
          <strong>{item.label}</strong>
          <span className={css.statePill} data-tone={TONE[item.status] ?? 'idle'}>{t(STATES[item.status])}</span>
        </div>
        <ul className={css.historyChanges}><li className={css.changeRow}>
          <span className={css.opTag} data-op={item.op}>{t(OPS[item.op])}</span>
          <div className={css.changeBody}>
            {item.fields.length ? <dl>{item.fields.map(field => <div key={field.id}>
              <dt>{field.name}</dt>
              <dd>{field.restricted ? t('rvBatchRestricted') : <>
                {item.op === 'edit' ? <><span>{value(field.before)}</span><i aria-hidden="true">→</i></> : null}
                <span className={css.batchValue}>{value(field.after)}</span>
              </>}</dd>
            </div>)}</dl> : null}
            {item.reason ? <small>{item.reason}</small> : null}
          </div>
        </li></ul>
      </li>)}
    </ol> : null}
  </>
}
