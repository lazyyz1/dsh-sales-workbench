/** Protected form for a versioned Word generation preview. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrDocumentDraft, HrReviewAction } from './api.ts'
import css from './HrReviewTail.module.css'

const sources = {
  archive: 'documentArchive', conversation: 'documentConversation', manual: 'documentManual', derived: 'documentDerived',
} as const

/**
 * Show field edits and the download and confirmation actions for the same preview version.
 * @param props - The authorized draft, current version and effectful actions.
 * @returns The draft controls.
 */
export function HrDocumentReview({ draft, version, busy, dispatch, download, batchIndex, reportDirty, t }: PropsLocale<'hrShell'> & {
  draft: HrDocumentDraft
  version: number
  busy: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
  download: () => Promise<boolean>
  batchIndex?: number
  reportDirty?: (dirty: boolean) => void
}) {
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const [includeImages, setIncludeImages] = useState(draft.include_images)
  const [subjectName, setSubjectName] = useState(draft.subject_name)
  const [opened, setOpened] = useState(false)
  const separateName = draft.subject === 'candidate' && !draft.fields.some(field => field.key === '姓名')
  const dirty = Object.keys(values).length > 0 || includeImages !== draft.include_images
    || (separateName && subjectName !== draft.subject_name)
  useEffect(() => { reportDirty?.(dirty) }, [dirty, reportDirty])

  return <>
    <p>{t('documentTemplate', { title: draft.title, version: String(draft.template_version) })}</p>
    <p className={css.detail}>{draft.subject === 'employee' ? t('documentEmployee', { name: draft.employee_name ?? '' }) : t('documentCandidate')}</p>
    <div className={css.contractFields}>
      {separateName && <label className={css.contractField}>
        <span>{t('documentCandidateName')}</span>
        <input maxLength={120} value={subjectName} disabled={busy} aria-invalid={draft.missing.includes('姓名')}
          onChange={(event) => { setSubjectName(event.currentTarget.value) }} />
      </label>}
      {draft.fields.map(field => <label key={field.key} className={css.contractField}>
        <span>{field.label}{field.required ? ' *' : ''}</span>
        <input type={field.sensitive ? 'password' : field.format === 'date' ? 'date' : 'text'}
          value={values[field.key] ?? field.value} placeholder={field.sensitive && field.filled ? '••••••' : undefined}
          maxLength={1000} autoComplete="off" disabled={field.locked || busy}
          aria-invalid={draft.missing.includes(field.key) && !values[field.key]}
          onChange={(event) => {
            const value = event.currentTarget.value
            setValues(current => ({ ...current, [field.key]: value }))
          }} />
        <span className={css.detail}>{t(sources[field.value_source])}</span>
      </label>)}
    </div>
    {draft.has_images && <label className={css.templateCheck}>
      <input type="checkbox" checked={includeImages} disabled={busy}
        onChange={(event) => { setIncludeImages(event.currentTarget.checked) }} />
      {t('documentIncludeImages')}
    </label>}
    {draft.missing.length > 0 && <p role="alert" className={css.documentMissing}>
      {t('documentMissing', { names: draft.missing.map(name => separateName && name === '姓名' ? t('documentCandidateName') : name).join(' · ') })}
    </p>}
    {draft.preview.length > 0 && <details>
      <summary>{t('documentTextPreview')}</summary>
      <div className={css.documentPreview}>{draft.preview.map((line, index) => <p key={index}>{line}</p>)}</div>
    </details>}
    <footer className={css.actions}>
      <Button variant="outline" disabled={busy || !dirty} onClick={() => {
        void dispatch({ verb: 'document_form', version, document_form: {
          values, include_images: includeImages, ...(separateName ? { subject_name: subjectName } : {}),
          ...(batchIndex === undefined ? {} : { index: batchIndex }),
        } })
      }}>{t('documentUpdate')}</Button>
      {batchIndex !== undefined && dirty && <Button variant="outline" disabled={busy} onClick={() => {
        setValues({}); setIncludeImages(draft.include_images); setSubjectName(draft.subject_name)
      }}>{t('documentDiscardEdits')}</Button>}
      <Button variant="outline" disabled={busy || dirty} onClick={() => { void download().then(setOpened) }}>{t('documentDownloadPreview')}</Button>
      {batchIndex === undefined && <><Button variant="primary" disabled={busy || dirty || !opened || draft.missing.length > 0}
        onClick={() => { void dispatch({ verb: 'confirm', version }) }}>{t('documentConfirm')}</Button>
      <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version }) }}>{t('reviewCancel')}</Button></>}
    </footer>
  </>
}
