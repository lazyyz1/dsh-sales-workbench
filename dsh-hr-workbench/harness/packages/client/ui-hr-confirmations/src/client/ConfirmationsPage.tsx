/** The signed-in person's review queue and cards that require a new check. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Checkbox, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { CloudPending, PendingReview, ReviewGroup, StatusReview } from './api.ts'
import type { BatchOutcome, ConfirmationsSnapshot } from './source.ts'
import css from './ConfirmationsPage.module.css'

/** Page id this feature registers in its slots. */
export const CONFIRMATIONS_PAGE = 'confirmations'

/** Data and commands injected into the page. */
export interface ConfirmationsInjected {
  readonly hooks: { readonly confirmations: HostObservable<ConfirmationsSnapshot> }
  readonly load: (reauth: () => void, canReviewRoster: boolean, page?: number) => void
  readonly confirmAll: (reviews: readonly PendingReview[]) => Promise<readonly BatchOutcome[]>
  readonly recheck: (review: PendingReview) => Promise<{ readonly id: string } | { readonly error: string }>
  readonly dismiss: (reviews: readonly PendingReview[], reauth: () => void, canReviewRoster: boolean) => Promise<string | undefined>
  readonly decide: (id: string, decision: 'feishu' | 'local' | 'defer') => Promise<string | undefined>
}

/** Cards chosen for a batch confirmation and, once submitted, their outcomes. */
interface Batch { readonly group: ReviewGroup; readonly reviews: readonly PendingReview[]; readonly outcomes?: readonly BatchOutcome[] }
type Props = PropsRuntime<'hr.page'> & PropsLocale<'hrConfirmations'> & InjectFace<ConfirmationsInjected> & PropsRenderFactories

type Category = ReviewGroup | 'status'
type Filter = Category | 'pending' | 'recheck'
const CATEGORIES: readonly Category[] = ['contract', 'status', 'employee', 'attendance', 'tasks', 'documents', 'cloud', 'deletion']
const GROUP_LABEL = {
  contract: 'groupContract', deletion: 'groupDeletion', employee: 'groupEmployee', attendance: 'groupAttendance',
  tasks: 'groupTasks', documents: 'groupDocuments', cloud: 'groupCloud', status: 'groupStatus',
  pending: 'filterPending', recheck: 'groupRecheck',
} as const satisfies Record<Filter, string>
const BATCH_LIMIT = 20
const URGENT_SECONDS = 120

function clock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

function displayTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(date)
}

/**
 * Draw the review center. Recheckable cards have a separate view, and opening a card reveals its source and deadline.
 * @param props - the shell's page share, the data and its commands.
 * @returns the page.
 */
export function ConfirmationsPage({
  t, actor, epoch, reauth, navigate, useConfirmations, load, confirmAll, recheck, dismiss, decide, renderFactorySlot,
}: Props): ReactNode {
  const state = useConfirmations(snapshot => snapshot)
  const [tick, setTick] = useState(() => Date.now())
  const [filter, setFilter] = useState<Filter>('pending')
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [batch, setBatch] = useState<Batch | null>(null)
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({})
  const [selectedRechecks, setSelectedRechecks] = useState<ReadonlySet<string>>(new Set())
  const [deleteCards, setDeleteCards] = useState<readonly PendingReview[] | null>(null)
  const [deleteProblem, setDeleteProblem] = useState<string | null>(null)
  const [deletedCount, setDeletedCount] = useState(0)
  const canReviewRoster = actor.review_employee_imports === true
  const reload = (page?: number): void => { load(reauth, canReviewRoster, page) }
  const reviewData = state.status === 'ready' && state.reviews.status === 'ready' ? state.reviews.value : null
  const now = tick / 1000 + (state.status === 'ready' ? state.skew : 0)
  const expiredSinceLoad = reviewData?.items.some(review => review.expires_at <= now) ?? false

  useEffect(() => { reload() }, [epoch])
  useEffect(() => {
    const timer = window.setInterval(() => { setTick(Date.now()) }, 1000)
    const focus = (): void => { reload() }
    window.addEventListener('focus', focus)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', focus) }
  }, [epoch])
  useEffect(() => { if (expiredSinceLoad) reload() }, [expiredSinceLoad])

  if (state.status === 'loading') return <div className={css.page}>{renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 4 })}</div>
  const busy = state.busy || state.paging
  const pending = reviewData?.items.filter(review => review.expires_at > now) ?? []
  const recovery = reviewData?.recheck
  const canDismiss = recovery?.canDismiss === true
  const selectedOnPage = recovery?.items.filter(review => selectedRechecks.has(review.id)) ?? []
  const statuses = state.statuses.status === 'ready' ? state.statuses.value : null
  const cloud = state.cloud.status === 'ready' ? state.cloud.value : []
  const failures = [state.reviews, state.statuses, state.cloud].flatMap(part => part.status === 'error' ? [part.message] : [])
  const grouped: Partial<Record<ReviewGroup, PendingReview[]>> = {}
  for (const review of pending) (grouped[review.group] ??= []).push(review)
  const categories = CATEGORIES.map(id => ({
    id,
    count: id === 'status' ? (statuses?.total ?? 0) : (grouped[id]?.length ?? 0) + (id === 'cloud' ? cloud.length : 0),
  }))
  const pendingTotal = pending.length + (statuses?.total ?? 0) + cloud.length
  const visibleCategories = categories.filter(({ id, count }) => count > 0 || id === filter || id === batch?.group
    || (id === 'status' && statuses?.other_pending))
  const visibleGroups = visibleCategories.filter(({ id }) => filter === 'pending' || id === filter)

  const toggleOpen = (key: string): void => {
    const next = new Set(open)
    if (next.has(key)) { next.delete(key); reload() } else next.add(key)
    setOpen(next)
  }
  const toggleSelected = (ids: readonly string[], on: boolean): void => {
    const next = new Set(selected)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    setSelected(next)
  }
  const fail = (id: string, text: string | undefined): void => {
    setErrors(Object.fromEntries([...Object.entries(errors).filter(([key]) => key !== id), ...(text === undefined ? [] : [[id, text]])]))
  }

  async function submitBatch(current: Batch): Promise<void> {
    const outcomes = await confirmAll(current.reviews)
    setBatch({ ...current, outcomes })
    setSelected(new Set())
    reload()
  }

  async function runRecheck(review: PendingReview): Promise<void> {
    const result = await recheck(review)
    if ('error' in result) {
      if (result.error) fail(review.id, t('recheckFailed', { message: result.error }))
      return
    }
    fail(review.id, undefined)
    setOpen(new Set([...open, `${review.session_id}:${result.id}`]))
    setFilter(review.group)
    reload()
  }

  function changeRecoveryPage(page: number): void {
    if (busy) return
    setSelectedRechecks(new Set())
    setDeletedCount(0)
    reload(page)
  }

  function chooseDeletion(cards: readonly PendingReview[]): void {
    setDeletedCount(0)
    setDeleteProblem(null)
    setDeleteCards(cards)
  }

  async function submitDeletion(cards: readonly PendingReview[]): Promise<void> {
    setDeleteProblem(null)
    const problem = await dismiss(cards, reauth, canReviewRoster)
    if (problem !== undefined) {
      setDeleteProblem(problem || t('deleteRefresh'))
      return
    }
    setSelectedRechecks(new Set())
    setDeleteCards(null)
    setDeletedCount(cards.length)
  }

  async function runDecision(item: StatusReview, decision: 'feishu' | 'local' | 'defer'): Promise<void> {
    const problem = await decide(item.id, decision)
    fail(item.id, problem ? t('decideFailed', { message: problem }) : undefined)
    reload()
  }

  const source = (review: PendingReview): string =>
    t(review.recheck_of ? 'sourceRecheck' : 'source', { turn: String(review.turn) })

  const summary = (review: PendingReview, actionOnly = false): ReactNode => {
    const separator = review.summary.indexOf(' · ')
    if (separator === -1) return <strong>{review.summary}</strong>
    return <div className={css.itemTitle}>
      <span className={css.tag}>{review.summary.slice(0, separator)}</span>
      {!actionOnly ? <strong>{review.summary.slice(separator + 3)}</strong> : null}
    </div>
  }

  const reviewItem = (review: PendingReview, selectable: boolean): ReactNode => {
    const key = `${review.session_id}:${review.id}`
    const left = review.expires_at - now
    const expanded = open.has(key)
    const taskCard = expanded && review.kind === 'tasks'
    const details = [source(review), ...(left >= URGENT_SECONDS ? [t('remaining', { time: clock(left) })] : [])]
    return <li key={key} className={css.item}>
      <div className={css.row}>
        {selectable ? <input type="checkbox" className={css.check} aria-label={t('selectItem', { summary: review.summary })}
          checked={selected.has(review.id)} disabled={busy || Boolean(batch)}
          onChange={(event) => { toggleSelected([review.id], event.target.checked) }} /> : null}
        <div className={css.summary} data-card-expanded={expanded}>
          {summary(review, taskCard)}
          {left < URGENT_SECONDS ? <span className={css.urgent}>{t('expiringSoon', { time: clock(left) })}</span> : null}
        </div>
        <div className={css.actions}>
          <Button size="sm" variant="outline" aria-expanded={expanded}
            onClick={() => { toggleOpen(key) }}>{t(expanded ? 'closeCard' : 'openCard')}</Button>
        </div>
      </div>
      {expanded ? <div className={taskCard ? css.taskCard : css.card}>
        {!taskCard ? <div className={css.details}>{details.map(detail => <span key={detail}>{detail}</span>)}</div> : null}
        {renderFactorySlot('hr.ui.reviewCard', { sessionId: review.session_id, id: review.id, ...(taskCard ? { taskDetails: details } : {}) })}
      </div> : null}
    </li>
  }

  const batchPanel = (current: Batch): ReactNode => {
    const outcomes = current.outcomes
    const applied = outcomes?.filter(outcome => outcome.status === 'applied').length ?? 0
    return <div className={css.batch} role="region" aria-label={t('batchTitle', { count: String(current.reviews.length) })}>
      <strong>{outcomes ? t('batchDone', { applied: String(applied), total: String(outcomes.length) })
        : t('batchTitle', { count: String(current.reviews.length) })}</strong>
      <ul>{(outcomes ?? current.reviews.map(review => ({ review, status: undefined, message: undefined }))).map(entry =>
        <li key={entry.review.id}>{entry.review.summary}
          {entry.status ? <span className={css.outcome} data-status={entry.status}> · {t(entry.status === 'applied' ? 'batchApplied'
            : entry.status === 'changed' ? 'batchChanged' : 'batchFailed')}{entry.message ? `：${entry.message}` : ''}</span> : null}
        </li>)}</ul>
      {outcomes ? <div className={css.actions}><Button onClick={() => { setBatch(null) }}>{t('batchClose')}</Button></div> : <>
        <p>{t('batchHint')}</p>
        <div className={css.actions}>
          <Button variant="primary" disabled={busy} onClick={() => { void submitBatch(current) }}>{t('batchSubmit')}</Button>
          <Button disabled={busy} onClick={() => { setBatch(null) }}>{t('batchCancel')}</Button>
        </div>
      </>}
    </div>
  }

  const groupTitle = (id: Filter, count: number): ReactNode => <h2 className={css.groupTitle}>
    {t(GROUP_LABEL[id])}<span className={css.count}>{count}</span>
  </h2>

  const reviewGroup = (group: ReviewGroup, count: number): ReactNode => {
    const items = grouped[group] ?? []
    const selectable = items.filter(review => review.batchable)
    const chosen = selectable.filter(review => selected.has(review.id))
    const bulk = selectable.slice(0, BATCH_LIMIT)
    const groupBatch = batch?.group === group ? batch : null
    const cloudItems = group === 'cloud' ? cloud : []
    return <section key={group} className={css.group} data-category={group} aria-label={t(GROUP_LABEL[group])}>
      <header className={css.groupHead}>
        {groupTitle(group, count)}
        {selectable.length ? <div className={css.groupActions}>
          <Checkbox label={selectable.length > BATCH_LIMIT ? t('selectFirst', { count: String(BATCH_LIMIT) }) : t('selectAll')}
            checked={bulk.every(review => selected.has(review.id))} disabled={busy || Boolean(batch)}
            onChange={(on) => { toggleSelected(bulk.map(review => review.id), on) }} />
          <Button size="sm" variant="primary" disabled={busy || Boolean(batch) || !chosen.length || chosen.length > BATCH_LIMIT}
            onClick={() => { setBatch({ group, reviews: chosen }) }}>
            {chosen.length ? t('confirmSelected', { count: String(chosen.length) }) : t('batchAction')}
          </Button>
        </div> : null}
      </header>
      {groupBatch ? batchPanel(groupBatch) : null}
      {count ? <ul className={css.list}>{items.map(review => reviewItem(review, review.batchable))}{cloudItems.map(cloudItem)}</ul> : null}
      {!count && !groupBatch ? <p className={css.groupEmpty}>{t('categoryEmpty')}</p> : null}
    </section>
  }

  const statusItem = (item: StatusReview): ReactNode => <li key={item.id} className={css.item}>
    <div className={css.row} data-compare="true">
      <div className={css.summary}>
        <div className={css.itemTitle}>
          <strong>{item.name}</strong><span className={css.meta}>{item.number}</span>
          <span className={css.tag}>{t(item.field === 'last_day' ? 'lastDayField' : 'statusField')}</span>
        </div>
        <dl className={css.comparison}>
          <div><dt>{t('workbenchValue')}</dt><dd>{item.local || t('empty_value')}</dd></div>
          <div><dt>{t('feishuValue')}</dt><dd>{item.feishu || t('empty_value')}</dd></div>
        </dl>
        {item.deferred_at ? <span className={css.meta}>{t('deferred', { name: item.deferred_by ?? '' })}</span> : null}
        {errors[item.id] ? <span className={css.error} role="alert">{errors[item.id]}</span> : null}
      </div>
      <div className={css.actions}>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => { void runDecision(item, 'feishu') }}>{t('useFeishu')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void runDecision(item, 'local') }}>{t('keepLocal')}</Button>
        {item.deferred_at ? null : <Button size="sm" disabled={busy} onClick={() => { void runDecision(item, 'defer') }}>{t('defer')}</Button>}
      </div>
    </div>
  </li>

  const statusGroup = (): ReactNode => {
    const ordered = [...(statuses?.items ?? [])].sort((a, b) => Number(Boolean(a.deferred_at)) - Number(Boolean(b.deferred_at)))
    return <section key="status" className={css.group} data-category="status" aria-label={t('groupStatus')}>
      <header className={css.groupHead}>{groupTitle('status', statuses?.total ?? 0)}</header>
      {ordered.length ? <ul className={css.list}>{ordered.map(statusItem)}</ul> : null}
      {statuses?.other_pending ? <button type="button" className={css.link} onClick={() => { navigate('sync') }}>
        {t('otherRoster', { count: String(statuses.other_pending) })} · {t('openRoster')}</button> : null}
      {!ordered.length && !statuses?.other_pending ? <p className={css.groupEmpty}>{t('categoryEmpty')}</p> : null}
    </section>
  }

  const cloudItem = (item: CloudPending): ReactNode => <li key={item.id} className={css.item}>
    <div className={css.row}>
      <div className={css.summary}>
        <div className={css.itemTitle}>
          <span className={item.status === 'uncertain' ? css.urgent : css.tag}>
            {t(item.status === 'uncertain' ? 'cloudUncertain' : 'cloudImport')}
          </span>
          <strong>{item.title}</strong>
        </div>
        <span className={css.meta}>{t('cloudSubmitted', { name: item.submitted_by ?? '', time: displayTime(item.created_at) })}</span>
      </div>
      <div className={css.actions}>
        <Button size="sm" variant="outline" onClick={() => { navigate('cloud', item.link_id) }}>{t('cloudOpen')}</Button>
      </div>
    </div>
  </li>

  const recheckItem = (review: PendingReview): ReactNode => <li key={`${review.session_id}:${review.id}`} className={css.item}>
    <div className={css.row} data-recovery="true" data-dismissible={canDismiss}>
      {canDismiss ? <input type="checkbox" className={css.check} aria-label={t('selectItem', { summary: review.summary })}
        checked={selectedRechecks.has(review.id)} disabled={busy} onChange={event => {
          const checked = event.target.checked
          setSelectedRechecks(current => {
            const next = new Set(current)
            if (checked) next.add(review.id)
            else next.delete(review.id)
            return next
          })
        }} /> : null}
      <div className={css.summary}>
        {summary(review)}
        <div className={css.details}>
          <span className={css.recheckState}>{t(review.status === 'stale' ? 'stale' : 'expired')}</span>
          <span>{source(review)}</span>
        </div>
        {errors[review.id] ? <span className={css.error} role="alert">{errors[review.id]}</span> : null}
        {!review.can_recheck ? <span className={css.meta}>{t('noRecheck')}</span> : null}
      </div>
      <div className={css.actions}>
        {review.can_recheck ? <Button size="sm" variant="outline" disabled={busy}
          onClick={() => { void runRecheck(review) }}>{t('recheck')}</Button> : null}
        {canDismiss ? <Button size="sm" className={css.deleteAction} disabled={busy}
          onClick={() => { chooseDeletion([review]) }}>{t('deleteAction')}</Button> : null}
      </div>
    </div>
  </li>

  const recoveryGroup = (): ReactNode => <>
    {deletedCount ? <p className={css.deleted} role="status">{t('deleteDone', { count: String(deletedCount) })}</p> : null}
    {recovery?.items.length ? <section className={css.group} data-category="recheck" aria-label={t('groupRecheck')} aria-busy={state.paging}>
      <header className={css.groupHead}>
        {groupTitle('recheck', recovery.total)}
        {canDismiss ? <div className={css.groupActions}>
          <Checkbox label={t('selectPage')} checked={selectedOnPage.length === recovery.items.length} disabled={busy}
            onChange={on => { setSelectedRechecks(new Set(on ? recovery.items.map(review => review.id) : [])) }} />
          <Button size="sm" variant="outline" className={css.deleteAction} disabled={busy || !selectedOnPage.length}
            onClick={() => { chooseDeletion(selectedOnPage) }}>
            {selectedOnPage.length ? t('deleteSelectedCount', { count: String(selectedOnPage.length) }) : t('deleteSelected')}
          </Button>
        </div> : null}
      </header>
      {state.pageProblem ? <p className={css.notice} role="alert">{t('loadFailed', { message: state.pageProblem })}</p> : null}
      <ul className={css.list}>{recovery.items.map(recheckItem)}</ul>
      {renderFactorySlot('hr.ui.pager', { page: recovery.page, pageCount: Math.max(1, Math.ceil(recovery.total / recovery.page_size)),
        total: recovery.total, onPage: changeRecoveryPage })}
    </section> : (!failures.length ? renderFactorySlot('hr.ui.state', { kind: 'empty', message: t('recheckEmpty') }) : null)}
  </>

  const categoryButton = (id: Filter, count: number): ReactNode => <Button key={id} className={css.filter}
    data-category={id} variant="outline" aria-pressed={filter === id} onClick={() => { setFilter(id) }}>
    <span>{t(GROUP_LABEL[id])}</span><span className={css.count}>{count}</span>
  </Button>

  return (
    <div className={css.page}>
      <header className={css.head}>
        <h1 className={css.title}>{t('title')}</h1>
        <Button variant="outline" disabled={busy} onClick={() => { reload() }}>{t('refresh')}</Button>
      </header>
      <div className={css.queue} role="group" aria-label={t('queueLabel')}>
        {categoryButton('pending', pendingTotal)}
        {categoryButton('recheck', recovery?.total ?? 0)}
      </div>
      {filter !== 'recheck' && visibleCategories.length ? <div className={css.filters} role="group" aria-label={t('categoriesLabel')}>
        {visibleCategories.map(({ id, count }) => categoryButton(id, count))}
      </div> : null}
      {failures.map(text => <p key={text} className={css.notice} role="alert">{t('loadFailed', { message: text })}</p>)}
      <div className={css.groups}>
        {filter === 'recheck' ? recoveryGroup()
          : visibleGroups.map(({ id, count }) => id === 'status' ? statusGroup() : reviewGroup(id, count))}
        {filter === 'pending' && !visibleGroups.length && !failures.length
          ? renderFactorySlot('hr.ui.state', { kind: 'empty', message: t('empty') }) : null}
      </div>
      <Modal open={deleteCards !== null} title={t('deleteTitle', { count: String(deleteCards?.length ?? 0) })}
        description={t('deleteDescription')} closeLabel={t('batchCancel')} tone="warning" className="hr-workbench-dialog"
        onClose={() => { if (!busy) setDeleteCards(null) }} footer={<>
          <Button variant="outline" data-modal-autofocus disabled={busy} onClick={() => { setDeleteCards(null) }}>{t('batchCancel')}</Button>
          <Button variant="primary" disabled={busy || !deleteCards} onClick={() => { if (deleteCards) void submitDeletion(deleteCards) }}>
            {t(busy ? 'deleting' : 'deleteConfirm')}
          </Button>
        </>}>
        <ul className={css.deleteList}>{deleteCards?.map(review => <li key={review.id}>{review.summary}</li>)}</ul>
        {deleteProblem ? <p className={css.notice} role="alert">{t('deleteFailed', { message: deleteProblem })}</p> : null}
      </Modal>
    </div>
  )
}
