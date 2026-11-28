/** Display a Workbench review beneath the original Harness answer. */
import { useEffect, useState } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { FactoryComponentPropsOf, HostObservable, InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { HrApiError, readHrContractWord, type HrAccount, type HrReviewAction } from './api.ts'
import type { bindHrReviews, createHrReviewStore, ReviewEntry, ReviewState } from './review-store.ts'
import type { SessionSnapshot } from './session-source.ts'
import { HrContractReview } from './HrContractReview.tsx'
import { HrDocumentReview } from './HrDocumentReview.tsx'
import { HrDocumentBatch } from './HrDocumentBatch.tsx'
import { HrWordArchiveCard, HrWordFile } from './HrWordDraftArchive.tsx'
import { HrMaintenanceReview } from './HrMaintenanceReview.tsx'
import { HrAttendanceWeekReview } from './HrAttendanceWeekReview.tsx'
import { HrCloudReview } from './HrCloudReview.tsx'
import { HrTemplateReview, templateSourceLabel } from './HrTemplateReview.tsx'
import css from './HrReviewTail.module.css'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Workbench review reference indexed by its original conversation turn. */
    hrReview: SessionProjectionSummaryExcluded<Readonly<Record<string, string>>>
  }
}

const statusKey = {
  pending: 'reviewPending', applied: 'reviewApplied', cancelled: 'reviewCancelled',
  expired: 'reviewExpired', stale: 'reviewStale',
  executing: 'cloudExecuting', uncertain: 'cloudUncertain', failed: 'cloudFailed',
} as const

const feishuStatusKey = {
  linked: 'contractFeishuLinked', manual_upload: 'contractFeishuManual', awaiting_check: 'contractFeishuCheck',
  other_source: 'contractFeishuOther', unconfigured: 'contractFeishuUnavailable',
} as const

function displayTime(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(date)
}

type ReviewInjected = Pick<ReturnType<typeof bindHrReviews>, 'requestReview'> & {
  readonly hooks: { readonly hrSession: HostObservable<SessionSnapshot> }
}

/**
 * Render the review reference published for a completed native turn.
 * @param props - The original turn, current login and shared review state.
 * @returns the review card when a reference was published.
 */
export function HrReviewTail({ turn, sessionId, useProjection, useHrSession, useStore, requestReview, t }:
  PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'hrShell'> & PropsStore<ReturnType<typeof createHrReviewStore>> & InjectFace<ReviewInjected>) {
  const references = useProjection('hrReview')
  const id = references?.[String(turn.turn)]
  const refresh = references?.[`${turn.turn}:update`]
  const session = useHrSession(value => value)
  const epoch = session.status === 'ready' ? session.epoch : undefined
  const entry = useStore(state => state.epoch === epoch ? state.cards[`${sessionId}:${id}`] : undefined)
  if (id === undefined || turn.end === undefined) return null
  if (epoch === undefined) {
    return <section className={css.card} aria-label={t('reviewTitle')} data-hr-review={id}>
      <strong>{t('reviewTitle')}</strong>
      {session.status === 'loading' ? <p role="status">{t('reviewLoading')}</p> : <p role="alert">{t('reviewDenied')}</p>}
    </section>
  }
  return <ReviewCard key={`${epoch}:${sessionId}:${id}`} id={id} sessionId={sessionId} refresh={refresh} t={t}
    {...entry} requestReview={requestReview} />
}

/** What the shared review card factory receives from the shell. */
export type HrReviewCardInjected = Pick<ReturnType<typeof bindHrReviews>, 'requestReview'> & {
  readonly hooks: { readonly hrSession: HostObservable<SessionSnapshot>; readonly hrReviews: HostObservable<ReviewState> }
}

/**
 * Render one conversation review outside its conversation, sharing state with the conversation's card.
 * @param props - The card address, the current login and the shared review state.
 * @returns the review card for the current login.
 */
export function HrReviewCardSlot({ sessionId, id, taskDetails, t, requestReview, useHrSession, useHrReviews }: FactoryComponentPropsOf<'hr.ui.reviewCard'>) {
  const session = useHrSession(value => value)
  const epoch = session.status === 'ready' ? session.epoch : undefined
  const entry = useHrReviews(state => state.epoch === epoch ? state.cards[`${sessionId}:${id}`] : undefined)
  if (epoch === undefined) {
    return <section className={css.card} aria-label={t('reviewTitle')} data-hr-review={id}>
      <strong>{t('reviewTitle')}</strong>
      {session.status === 'loading' ? <p role="status">{t('reviewLoading')}</p> : <p role="alert">{t('reviewDenied')}</p>}
    </section>
  }
  return <ReviewCard key={`${epoch}:${sessionId}:${id}`} id={id} sessionId={sessionId} refresh={undefined} t={t}
    {...entry} taskDetails={taskDetails} taskAccounts={session.status === 'ready' ? session.accounts : []} requestReview={requestReview} />
}

function ReviewCard({
  id, sessionId, refresh, taskDetails, taskAccounts = [], t, review: saved, busy: acting, failure: requestFailure, invalid: requestError, requestReview,
}:
  PropsLocale<'hrShell'> & Pick<ReviewInjected, 'requestReview'> & ReviewEntry & {
    id: string; sessionId: string; refresh: string | undefined; taskDetails?: readonly string[] | undefined; taskAccounts?: readonly HrAccount[]
  }) {
  const [downloading, setDownloading] = useState(false)
  const [editing, setEditing] = useState(false)
  const [selection, setSelection] = useState<readonly string[]>([])
  const [downloadFailure, setDownloadFailure] = useState<'reviewDenied' | 'reviewUnknown'>()
  const [downloadError, setDownloadError] = useState<string>()
  const review = downloadFailure === 'reviewDenied' ? undefined : saved
  const failure = downloadFailure ?? requestFailure
  const invalid = downloadError ?? requestError
  const busy = !!acting || downloading

  useEffect(() => {
    void requestReview(sessionId, id, { verb: 'read' })
  }, [sessionId, id, refresh, requestReview])

  async function dispatch(action: HrReviewAction): Promise<void> {
    setDownloadFailure(undefined)
    setDownloadError(undefined)
    if (await requestReview(sessionId, id, action)) setEditing(false)
  }

  async function download(version: number, filename: string, index?: number): Promise<boolean> {
    setDownloading(true)
    setDownloadFailure(undefined)
    setDownloadError(undefined)
    try {
      const url = URL.createObjectURL(await readHrContractWord(sessionId, id, version, false, index))
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      setTimeout(() => { URL.revokeObjectURL(url) }, 0)
      return true
    } catch (error) {
      if (error instanceof HrApiError && [401, 403, 404].includes(error.status)) setDownloadFailure('reviewDenied')
      else if (error instanceof HrApiError && [409, 413, 415, 422].includes(error.status)) setDownloadError(error.message)
      else setDownloadFailure('reviewUnknown')
      return false
    } finally {
      setDownloading(false)
    }
  }

  if (review?.rechecked_by) {
    return <section className={css.card} aria-label={t('reviewTitle')} data-hr-review={id}>
      <header className={css.header}>
        <strong>{t('reviewTitle')}</strong>
        <span role="status" className={css.detail}>{t('reviewRechecked')}</span>
      </header>
      <p className={css.detail}>{t('reviewRecheckedDetail')}</p>
      <footer className={css.actions}><a href="/?panel=hr-workbench&confirmations=1">{t('reviewOpenCenter')}</a></footer>
    </section>
  }
  if (review?.kind === 'cloud') {
    return <HrCloudReview review={review} busy={busy} invalid={invalid ?? (failure && t(failure))}
      retry={failure === 'reviewUnknown'} dispatch={dispatch} t={t} />
  }
  if (review?.kind === 'attendance_week') {
    return <HrAttendanceWeekReview key={review.version} review={review} busy={busy} invalid={invalid} unknown={failure === 'reviewUnknown'}
      dispatch={dispatch} t={t} />
  }
  if (review?.kind === 'maintenance') {
    return <HrMaintenanceReview key={review.version} review={review} busy={busy} invalid={invalid} unknown={failure === 'reviewUnknown'}
      dispatch={dispatch} t={t} />
  }
  const isTemplate = review?.kind === 'contract_template'
  const isDocument = review?.kind === 'document'
  const isWordArchive = review?.kind === 'word_archive'
  const showWordFiles = Boolean(review?.word_documents?.length && !review.word_archive)
  const versionChange = review?.template_draft?.version_change || review?.receipt?.publication?.mode === 'version'
  const fieldRecognition = review?.template_draft?.category || review?.template_draft?.hints?.category
    || review?.receipt?.publication?.mode === 'recognition'
  const templateType = versionChange ? 'templateVersionReview' : fieldRecognition ? 'templateRecognitionTitle' : 'templateReview'
  const compactTask = taskDetails !== undefined && review?.kind === undefined
  return <section className={compactTask ? `${css.card} ${css.taskCard}` : css.card} aria-label={t('reviewTitle')} data-hr-review={id}>
    {!compactTask ? <header className={css.header}>
      <div>
        <strong>{t('reviewTitle')}</strong>
        {review && <span className={css.detail}>{isWordArchive ? t(showWordFiles ? 'wordFileCard' : 'wordArchiveReview') : isDocument ? t('documentReview') : isTemplate ? t(templateType) : review.kind === 'onboarding'
          ? t('contractTitle') : `${t('reviewSource')} · ${t('reviewTask')}`}</span>}
      </div>
      {review && <span role="status" className={css.detail}>{t(showWordFiles && review.status === 'pending'
        ? review.word_documents?.every(file => file.saved) ? 'wordFileSaved' : 'wordFileGenerated'
        : statusKey[review.status])}</span>}
    </header> : review && review.status !== 'pending' ? <span role="status" className={css.detail}>{t(statusKey[review.status])}</span> : null}
    {failure && <p className={css.notice} role="alert">{t(failure)}</p>}
    {invalid && <p className={css.notice} role="alert">{invalid}</p>}
    {review?.reason === 'version' && <p className={css.notice} role="alert">{t('reviewChanged')}</p>}
    {review?.kind && review.reason === 'template' && <p className={css.notice} role="alert">{t(isTemplate || isDocument ? 'templateTargetChanged' : 'contractTemplateChanged')}</p>}
    {(review?.kind === 'onboarding' || isDocument) && review?.reason === 'target' && <p className={css.notice} role="alert">{t('contractTargetChanged')}</p>}
    {isTemplate && review?.reason === 'source' && <p className={css.notice} role="alert">{t('templateSourceChanged')}</p>}
    {!review && !failure && !invalid && <p role="status">{t('reviewLoading')}</p>}
    {review && <>
      {!compactTask ? <p className={css.detail}>{t('reviewInitiator', { name: review.actor_name })} · {t('reviewVersion', { version: String(review.version) })} · {t('reviewDeadline', { time: displayTime(new Date(review.expires_at * 1000)) })}</p> : null}
      {review.contract && !failure && <HrContractReview key={review.version} draft={review.contract} version={review.version} busy={busy}
        dispatch={dispatch} download={async () => { await download(review.version, 'onboarding-preview.docx') }} t={t} />}
      {review.template_draft && !failure && <HrTemplateReview key={review.version} draft={review.template_draft} version={review.version}
        busy={busy}
        dispatch={dispatch} download={() => download(review.version, 'contract-template-preview.docx')} t={t} />}
      {review.document && !failure && <HrDocumentReview key={review.version} draft={review.document} version={review.version} busy={busy}
        dispatch={dispatch} download={() => download(review.version, 'document-preview.docx')} t={t} />}
      {review.document_batch && !failure && <HrDocumentBatch drafts={review.document_batch} version={review.version}
        busy={busy} dispatch={dispatch} download={index => download(review.version, `document-preview-${index + 1}.docx`, index)} t={t} />}
      {review.word_documents && !failure && review.word_documents.filter(file => file.id !== review.word_archive?.draft_id).map(file =>
        <div key={file.id} className={css.wordFileGroup}>
          <HrWordFile name={file.name} preview={file.saved?.preview_href ?? file.preview_href}
            download={file.saved?.href ?? file.href} t={t} />
          {file.saved
            ? <a href={file.saved.employee_href}>{t('wordArchiveOpenLibrary')}</a>
            : file.can_archive && !review.word_archive && <Button variant="outline" disabled={busy}
              onClick={() => { void dispatch({ verb: 'select_word', version: review.version, word_draft_id: file.id }) }}>
              {t('wordArchiveStart')}
            </Button>}
        </div>)}
      {review.word_archive && !failure && <HrWordArchiveCard preview={review.word_archive} version={review.version} busy={busy} t={t}
        refresh={() => requestReview(sessionId, id, { verb: 'read' })}
        confirm={() => { void dispatch({ verb: 'confirm', version: review.version }) }}
        cancel={() => { void dispatch({ verb: 'cancel', version: review.version }) }} />}
      {review.word_archive_receipt && !failure && <a href={review.word_archive_receipt.employee_href}>{t('wordArchiveOpenLibrary')}</a>}
      {isDocument && review.status === 'applied' && !review.receipt && <p>{t('documentFileExpired')}</p>}
      {!review.kind && <>{!compactTask ? <div className={css.detail}>{t('reviewCount', { count: String(review.items.length) })}</div> : null}
        <ul className={compactTask ? `${css.items} ${css.taskItems}` : css.items}>
          {review.items.map(item => <li key={item.id} className={css.row}>
            <div className={compactTask ? css.taskIdentity : undefined}>{editing ? <label><input type="checkbox" aria-label={t('reviewSelect', { title: item.title })}
              checked={selection.includes(item.id)} disabled={busy}
              onChange={(event) => {
                setSelection(event.target.checked ? [...selection, item.id] : selection.filter(other => other !== item.id))
              }} />{item.title}</label> : <span className={compactTask ? css.taskName : undefined}>{item.title}</span>}
              {compactTask && item.task_context ? <div className={css.taskPeople}>
                <span>{t('reviewTaskOwner', { name: taskAccounts.find(account => account.id === item.task_context?.owner_id)?.name
                  ?? t('reviewTaskPersonUnknown') })}</span>
                <span>{item.task_context.employee ? t('reviewTaskEmployee', item.task_context.employee) : t('reviewTaskNoEmployee')}</span>
              </div> : null}
            </div>
            {!compactTask ? <span className={css.detail}>{t('reviewBefore')} → {t('reviewAfter')}</span> : null}
          </li>)}
        </ul>
        {compactTask && review.status === 'pending' ? <div className={css.taskTransition}>
          <span className={css.detail}>{t('reviewBefore')}</span><span aria-hidden="true">→</span><Tag tone="success">{t('reviewAfter')}</Tag>
        </div> : null}
        {review.status === 'pending' && !failure && <footer className={css.actions}>
          {editing
            ? <Button variant="primary" disabled={busy || !selection.length} onClick={() => {
              void dispatch({ verb: 'revise', version: review.version, selection })
            }}>{t('reviewSave')}</Button>
            : <>
              <Button variant="primary" disabled={busy} onClick={() => { void dispatch({ verb: 'confirm', version: review.version }) }}>
                {t(compactTask ? 'reviewCompleteTask' : 'reviewConfirm')}
              </Button>
              {!compactTask || review.items.length > 1 ? <Button variant="outline" disabled={busy} onClick={() => { setSelection(review.items.map(item => item.id)); setEditing(true) }}>
                {t('reviewRevise')}
              </Button> : null}
            </>}
          <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version: review.version }) }}>
            {t('reviewCancel')}
          </Button>
        </footer>}</>}
      {compactTask ? <details className={css.taskDetails}>
        <summary>{t('reviewDetails')}</summary>
        <ul>{taskDetails.map(detail => <li key={detail}>{detail}</li>)}
          <li>{t('reviewInitiator', { name: review.actor_name })}</li>
          <li>{t('reviewVersion', { version: String(review.version) })}</li>
          <li>{t('reviewDeadline', { time: displayTime(new Date(review.expires_at * 1000)) })}</li>
        </ul>
      </details> : null}
      {review.receipt && <>
        {review.receipt.publication ? <p>{t('templateReceipt', { name: review.receipt.executed_by, title: review.receipt.publication.title,
          version: String(review.receipt.publication.version), time: displayTime(new Date(review.receipt.executed_at)) })}
        {' · '}{t(templateSourceLabel[review.receipt.publication.source_kind])}</p>
          : <p>{t(isDocument ? 'documentReceipt' : review.kind ? 'contractReceipt' : 'reviewReceipt', { count: String(review.receipt.count), name: review.receipt.executed_by,
            time: displayTime(new Date(review.receipt.executed_at)) })}</p>}
        {review.receipt.signature && <p>{t('contractPendingSignature')}</p>}
        {review.receipt.feishu && <p>{t(feishuStatusKey[review.receipt.feishu.status])}{review.receipt.feishu.checked_at
          ? ` · ${displayTime(new Date(review.receipt.feishu.checked_at))}` : null}</p>}
        {review.receipt.documents?.length ? <ul className={css.items}>{review.receipt.documents.map(item =>
          <li key={item.href} className={css.row}>
            <a href={item.href} target="_blank" rel="noreferrer">{item.name}</a>
          </li>)}</ul> : null}
        <footer className={css.actions}>
          <a href={review.receipt.workbench_href} target="_blank" rel="noreferrer">{t(isTemplate ? 'templateOpenLibrary'
            : review.kind === 'onboarding' ? 'contractEmployee' : 'reviewWorkbench')}</a>
          <a href={review.receipt.audit_href} target="_blank" rel="noreferrer">{t('reviewAudit')}</a>
        </footer>
      </>}
    </>}
    {failure === 'reviewUnknown' && <Button disabled={busy} onClick={() => { void dispatch({ verb: 'read' }) }}>
      {t('reviewRetry')}
    </Button>}
  </section>
}
