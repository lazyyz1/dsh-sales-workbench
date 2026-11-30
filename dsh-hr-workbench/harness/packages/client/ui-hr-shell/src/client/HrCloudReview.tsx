/** Review a linked Feishu write and display its verified sync and notification outcomes. */
import { useEffect, useId, useRef } from 'react'
import { Button, IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconChecklistOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrReview, HrReviewAction } from './api.ts'
import css from './HrCloudReview.module.css'

const statuses = { pending: 'reviewPending', cancelled: 'reviewCancelled', expired: 'reviewExpired', stale: 'reviewStale',
  applied: 'cloudApplied', executing: 'cloudExecuting', uncertain: 'cloudUncertain', failed: 'cloudFailed' } as const
const notification = { sent: 'cloudNoticeSent', sending: 'cloudNoticeSending', failed: 'cloudNoticeFailed',
  unknown: 'cloudNoticeUnknown', none: 'cloudNoticeNone' } as const
const operation = { add: 'cloudAdd', edit: 'cloudEdit', delete: 'cloudDelete' } as const

/**
 * Show the pending change or its durable Workbench and Feishu receipt.
 * @param props - Verified review state and explicit human actions.
 * @returns The card beneath the native reply and its review bubble.
 */
export function HrCloudReview({ review, busy, invalid, retry, dispatch, t }: PropsLocale<'hrShell'> & {
  review: HrReview
  busy: boolean
  invalid: string | undefined
  retry: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
}) {
  const id = useId()
  const bubble = useRef<HTMLDivElement>(null)
  const draft = review.cloud_draft
  const title = draft ? t(operation[draft.operation]) : t('cloudReview')
  const status = t(statuses[review.status])
  const message = review.reason === 'conflict' ? review.detail ?? t('cloudConflict') : review.reason === 'target' ? t('maintenanceStale') : invalid
  const applied = review.status === 'applied'
  const adding = draft?.operation === 'add'
  const removing = draft?.operation === 'delete'
  const notice = applied && draft?.notification ? draft.notification : undefined
  useEffect(() => {
    if ((review.status === 'applied' || review.status === 'cancelled') && bubble.current?.matches(':popover-open')) bubble.current.hidePopover()
  }, [review.status])
  return <section className={css.card} data-status={review.status} aria-label={t('reviewTitle')} data-hr-review={review.id}>
    <button type="button" className={css.trigger} {...{ popovertarget: id }} aria-label={t('maintenanceOpen', { title })}>
      <span className={css.icon}>{applied ? <IconCheckOutlineRegular size={18} /> : <IconChecklistOutlineRegular size={18} />}</span>
      <span className={css.summary}><strong>{title}</strong>{draft && <span className={css.detail}>{draft.title}</span>}</span>
      <span className={css.status} role="status">{status}</span>
      <IconChevronRightOutlineRegular size={14} className={css.chevron} />
    </button>
    {message && <p className={css.notice} role="alert">{message}</p>}
    {retry && <Button disabled={busy} onClick={() => { void dispatch({ verb: 'read' }) }}>{t('reviewRetry')}</Button>}
    {(notice !== undefined || draft?.workbench_href) && <div className={css.receipt}>
      {notice !== undefined && <span className={css.delivery} data-delivery={notice}>{t(notification[notice])}</span>}
      {notice === 'failed' && <Button variant="outline" disabled={busy}
        onClick={() => { void dispatch({ verb: 'retry_notification', version: review.version }) }}>{t('cloudRetryNotice')}</Button>}
      {draft?.workbench_href && <div className={css.links}>
        <a href={draft.workbench_href} target="_blank" rel="noreferrer">{t('maintenanceOpenRecord')}</a>
        <a href={draft.source_href} target="_blank" rel="noreferrer">{t('cloudSource')}</a>
        {draft.audit_href && <a href={draft.audit_href} target="_blank" rel="noreferrer">{t('reviewAudit')}</a>}
      </div>}
    </div>}
    <div ref={bubble} id={id} className={css.bubble} {...{ popover: 'auto' }} role="dialog" aria-labelledby={`${id}-title`} aria-busy={busy}>
      <header className={css.header}>
        <span className={css.icon}><IconChecklistOutlineRegular size={18} /></span>
        <div className={css.summary}><strong id={`${id}-title`}>{title}</strong>
          {draft && <a className={css.source} href={draft.source_href} target="_blank" rel="noreferrer">{draft.title}</a>}
        </div>
        <button type="button" className={css.close} {...{ popovertarget: id, popovertargetaction: 'hide' }}>{t('maintenanceClose')}</button>
      </header>
      <div className={css.body}>
        {!removing && draft?.record && <p className={css.detail}>{draft.record}</p>}
        {draft && draft.changes.length > 0 && <div className={css.changes} data-single-value={adding || removing} role="table" aria-label={t('maintenanceDifferences')}>
          <div className={css.columns} role="row"><span role="columnheader">{t('maintenanceField')}</span>
            {!adding && <span role="columnheader">{t('maintenanceBefore')}</span>}
            {!removing && <span role="columnheader">{t('maintenanceAfter')}</span>}</div>
          {draft.changes.map(change => <div key={change.label} className={css.change} role="row">
            <span role="rowheader">{change.label}</span>
            {!adding && <span className={css.oldValue} role="cell">{change.before === null ? t('maintenanceEmpty') : String(change.before)}</span>}
            {!removing && <span className={css.newValue} role="cell">{change.after === null ? t('maintenanceEmpty') : String(change.after)}</span>}
          </div>)}
        </div>}
        {review.status !== 'pending' && <p className={css.status}>{status}</p>}
        {message && <p className={css.notice} role="alert">{message}</p>}
      </div>
      {review.status === 'pending' && draft && <footer className={css.actions}>
        <p className={removing ? css.notice : css.detail}>{t(removing ? 'cloudDeleteQuestion' : 'cloudQuestion')}</p>
        <p className={css.detail} role={busy ? 'status' : undefined}>{busy ? t('reviewSubmitting') : t('reviewDeadline', { time: new Intl.DateTimeFormat(undefined, {
          dateStyle: 'short', timeStyle: 'medium',
        }).format(new Date(review.expires_at * 1000)) })}</p>
        <div className={css.buttons}>
          <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version: review.version }) }}>{t('reviewCancel')}</Button>
          <Button variant="primary" className={removing ? css.deleteButton : undefined} disabled={busy}
            onClick={() => { void dispatch({ verb: 'confirm', version: review.version, acknowledged: true }) }}>
            {t(removing ? 'cloudConfirmDelete' : 'maintenanceConfirm')}
          </Button>
        </div>
      </footer>}
    </div>
  </section>
}
