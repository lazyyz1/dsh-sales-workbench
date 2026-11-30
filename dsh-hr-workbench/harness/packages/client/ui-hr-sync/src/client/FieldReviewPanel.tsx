/** Paged review inbox and the decisions already recorded for Feishu roster fields. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, type FieldDecision, type FieldReviewPage, type decideFieldReview, type readFieldReviews } from './api.ts'
import css from './SyncPage.module.css'

type T = PropsLocale<'hrSync'>['t']
const fields = {
  name: 'reviewName', number: 'reviewNumber', department: 'reviewDepartment', job: 'reviewJob',
  status: 'reviewStatus', hire_date: 'reviewHire', last_day: 'reviewLastDay', manager: 'reviewManager',
  employment_type: 'reviewEmployment', work_location: 'reviewLocation', email: 'reviewEmail', mobile: 'reviewMobile',
} as const
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' })

/**
 * Render durable comparisons and refresh the displayed page after a decision.
 * @param props - the authorized read and decision commands plus display tools.
 * @returns the review tab.
 */
export function FieldReviewPanel({ pending, t, read, decide, reauth, renderFactorySlot }: {
  readonly pending: boolean
  readonly t: T
  readonly read: typeof readFieldReviews
  readonly decide: typeof decideFieldReview
  readonly reauth: () => void
  readonly renderFactorySlot: PropsRenderFactories['renderFactorySlot']
}): ReactNode {
  const [data, setData] = useState<FieldReviewPage | null>(null)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const report = (error: unknown): void => {
    if (error instanceof HrApiError && error.status === 401) reauth()
    else setIssue(error instanceof HrApiError ? error.message : t('reviewFailed'))
  }
  useEffect(() => {
    let active = true
    setLoading(true)
    void read(pending, page, query.trim()).then((result) => {
      if (active) setData(result)
    }, (error: unknown) => {
      if (active) report(error)
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [pending, page, query, refresh, read])
  const submit = async (id: string, decision: FieldDecision): Promise<void> => {
    setIssue('')
    setNotice('')
    setBusy(true)
    try {
      await decide(id, decision)
      setNotice(t('reviewSaved'))
    } catch (error) {
      report(error)
    } finally {
      setLoading(true)
      setRefresh(current => current + 1)
      setBusy(false)
    }
  }

  return <section className={css.card} aria-label={t(pending ? 'reviewPending' : 'reviewHistory')}>
    <div className={css.filters}>
      <input className={css.search} type="search" aria-label={t('reviewSearch')} placeholder={t('reviewSearch')}
        value={query} maxLength={150} disabled={busy} onChange={(event) => { setPage(1); setQuery(event.target.value); setIssue(''); setNotice('') }} />
      <Button variant="outline" disabled={busy || loading} onClick={() => {
        setIssue(''); setNotice(''); setRefresh(current => current + 1)
      }}>{t('refresh')}</Button>
    </div>
    {issue ? <p className={css.problem} role="alert">{issue}</p> : null}
    {notice ? <p className={css.outcome} role="status">{notice}</p> : null}
    {loading && !data ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 3 }) : null}
    {data ? <>
      <ul className={css.fieldReviews}>
        {data.items.map((item) => {
          const label = fields[item.field as keyof typeof fields]
          const state = item.status === 'feishu' ? 'reviewAdopted' : item.status === 'local' ? 'reviewKept'
            : item.status === 'superseded' ? 'reviewSuperseded' : item.deferred_at ? 'reviewDeferred' : 'reviewPending'
          return <li className={css.row} key={item.id}>
            <div className={css.reviewHeading}>
              <span className={css.reviewName}>{item.name}</span>
              <span className={css.number}>{item.number}</span>
              <Tag tone={item.status === 'pending' ? 'warning' : 'neutral'}>{t(state)}</Tag>
            </div>
            <div className={css.reviewName}>{label ? t(label) : item.field}</div>
            <dl className={css.reviewValues}>
              <div><dt>{t('reviewLocalValue')}</dt><dd>{item.local}</dd></div>
              <div><dt>{t('reviewFeishuValue')}</dt><dd>{item.feishu}</dd></div>
              <div><dt>{t('reviewBaseline')}</dt><dd>{item.baseline || t('blank')}</dd></div>
            </dl>
            <p className={css.note}>{item.decided_at ? t('reviewDecidedBy', { actor: item.decided_by ?? '', date: time.format(new Date(item.decided_at)) })
              : item.deferred_at ? t('reviewDecidedBy', { actor: item.deferred_by ?? '', date: time.format(new Date(item.deferred_at)) })
                : t('reviewObserved', { date: time.format(new Date(item.observed_at)) })}</p>
            {item.status === 'pending' ? <div className={css.reviewButtons}>
              {!item.deferred_at ? <Button size="sm" variant="outline" disabled={busy || loading}
                onClick={() => { void submit(item.id, 'defer') }}>{t('reviewDefer')}</Button> : null}
              <Button size="sm" variant="outline" disabled={busy || loading}
                onClick={() => { void submit(item.id, 'local') }}>{t('reviewKeep')}</Button>
              <Button size="sm" variant="primary" disabled={busy || loading}
                onClick={() => { void submit(item.id, 'feishu') }}>{t('reviewAdopt')}</Button>
            </div> : null}
          </li>
        })}
      </ul>
      {!data.items.length ? <p className={css.rowsEmpty}>{t(pending ? 'reviewEmptyPending' : 'reviewEmptyHistory')}</p> : null}
      {renderFactorySlot('hr.ui.pager', { page: data.page, pageCount: Math.max(1, Math.ceil(data.total / data.page_size)), total: data.total,
        onPage: (number: number) => { if (!busy && !loading) setPage(number) } })}
    </> : null}
  </section>
}
