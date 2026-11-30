/** Review and optionally fill a Word document on its existing conversation card. */
import { useState } from 'react'
import { Button, FileTypeIcon, IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, prepareWordArchive, readWordArchive, type HrWordArchiveDraft, type HrWordArchivePreview } from './api.ts'
import css from './HrReviewTail.module.css'

/**
 * Render an identifiable Word file with preview and download actions.
 * @param props - The name, preview and optional download URL.
 * @returns A document tile.
 */
export function HrWordFile({ name, preview, download, t }: PropsLocale<'hrShell'> & {
  name: string
  preview: string
  download: string
}) {
  return <div className={css.wordFile}>
    <a className={css.wordFileTile} href={preview} target="_blank" rel="noreferrer">
      <FileTypeIcon path={name} size={28} />
      <span>{name}</span>
    </a>
    <a className={css.wordFileDownload} href={download} aria-label={t('wordDownload')} title={t('wordDownload')}>
      <IconDownloadOutlineRegular size={18} aria-hidden="true" />
    </a>
  </div>
}

/**
 * Show the archive destination, clickable Word preview and decision buttons.
 * @param props - The current review version, document and protected actions.
 * @returns The content of the save review.
 */
export function HrWordArchiveCard({ preview, version, busy, confirm, cancel, refresh, t }: PropsLocale<'hrShell'> & {
  preview: HrWordArchivePreview
  version: number
  busy: boolean
  confirm: () => void
  cancel: () => void
  refresh: () => Promise<boolean>
}) {
  const [entry, setEntry] = useState<HrWordArchiveDraft>()
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const [file, setFile] = useState<File>()
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string>()
  const disabled = busy || working

  async function perform(operation: () => Promise<void>): Promise<void> {
    setWorking(true)
    setProblem(undefined)
    try {
      await operation()
    } catch (error) {
      setProblem(error instanceof HrApiError ? error.message : t('reviewUnknown'))
    } finally {
      setWorking(false)
    }
  }

  return <>
    <p>{t('wordArchiveTarget', { employee: preview.employee, category: preview.category })}</p>
    <HrWordFile name={preview.name} preview={preview.preview_href} download={preview.preview_href + '?download=1'} t={t} />
    <p className={css.detail}>{t('wordArchiveViewHint')}</p>
    {problem && <p role="alert">{problem}</p>}
    {entry ? <>
      {entry.fields.length > 0 && <div className={css.contractFields}>
        {entry.fields.map(field => <label key={field.key} className={css.contractField}>
          <span>{field.label}</span>
          <input type={field.format === 'date' ? 'date' : field.sensitive ? 'password' : 'text'} value={values[field.key] ?? ''}
            maxLength={1000} autoComplete="off" disabled={disabled || file !== undefined} onChange={(event) => {
              const value = event.currentTarget.value
              setValues(current => ({ ...current, [field.key]: value }))
            }} />
        </label>)}
      </div>}
      <label className={css.contractField}>
        <span>{t('wordArchiveUpload')}</span>
        <input type="file" accept=".docx" disabled={disabled} onChange={(event) => { setFile(event.currentTarget.files?.[0]) }} />
      </label>
      <footer className={css.actions}>
        <Button variant="primary" disabled={disabled} onClick={() => { void perform(async () => {
          await prepareWordArchive(preview, version, file ? {} : values, file)
          await refresh()
          setEntry(undefined)
          setFile(undefined)
        }) }}>{t('wordArchiveUpdate')}</Button>
        <Button variant="outline" disabled={disabled} onClick={() => { setEntry(undefined); setFile(undefined) }}>
          {t('wordArchiveBack')}
        </Button>
      </footer>
    </> : <footer className={css.actions}>
      <Button variant="primary" disabled={disabled} onClick={confirm}>{t('wordArchiveConfirm')}</Button>
      <Button variant="outline" disabled={disabled} onClick={() => { void perform(async () => {
        setEntry(await readWordArchive(preview.draft_id, AbortSignal.timeout(30_000)))
      }) }}>{t('wordArchiveEdit')}</Button>
      <Button variant="outline" disabled={disabled} onClick={cancel}>{t('wordArchiveCancel')}</Button>
    </footer>}
  </>
}
