/** Review multiple Word previews and confirm one atomic delivery. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrDocumentDraft, HrReviewAction } from './api.ts'
import { HrDocumentReview } from './HrDocumentReview.tsx'
import css from './HrReviewTail.module.css'

/**
 * Display one person's form and preview status for every file in the batch.
 * @param props - Protected drafts and versioned review actions.
 * @returns Batch navigation and confirmation controls.
 */
export function HrDocumentBatch({ drafts, version, busy, dispatch, download, t }: PropsLocale<'hrShell'> & {
  drafts: readonly HrDocumentDraft[]
  version: number
  busy: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
  download: (index: number) => Promise<boolean>
}) {
  const [index, setIndex] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [opened, setOpened] = useState<Readonly<Record<number, string>>>({})
  const draft = drafts[index]
  if (!draft) return null
  return <>
    <p>{t('documentBatchHelp', { count: String(drafts.length) })}</p>
    <ul className={css.items}>{drafts.map((item, position) => <li key={position} className={css.row}>
      <Button variant={position === index ? 'primary' : 'outline'} disabled={busy || dirty}
        aria-pressed={position === index} onClick={() => { setIndex(position) }}>
        {item.employee_name || item.subject_name || t('documentBatchItem', { number: String(position + 1) })}
      </Button>
      <span className={css.detail}>{item.missing.length ? t('documentBatchMissing') : opened[position] === item.sha256
        ? t('documentBatchViewed') : t('documentBatchUnviewed')}</span>
    </li>)}</ul>
    <HrDocumentReview key={`${index}:${version}`} draft={draft} version={version} busy={busy} batchIndex={index} reportDirty={setDirty} dispatch={dispatch}
      download={async () => {
        const ok = await download(index)
        if (ok) setOpened(current => ({ ...current, [index]: draft.sha256 }))
        return ok
      }} t={t} />
    <footer className={css.actions}>
      <Button variant="primary" disabled={busy || dirty || drafts.some((item, position) => item.missing.length > 0 || item.sha256 !== opened[position])}
        onClick={() => { void dispatch({ verb: 'confirm', version }) }}>{t('documentBatchConfirm')}</Button>
      <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version }) }}>{t('reviewCancel')}</Button>
    </footer>
  </>
}
