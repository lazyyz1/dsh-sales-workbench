/** Employee originals, supplements and proof generation within one detail panel. */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconDownloadOutlineRegular, IconUploadOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  addDocument, documentAddress, HrApiError, issueProof, previewProof, readDocuments, validateDocument,
  type EmployeeDocument, type HrEmployee, type ProofKind, type ProofPreview,
} from './api.ts'
import css from './RosterPage.module.css'

const FILE_TYPES = '.pdf,.docx,.xlsx,.png,.jpg,.jpeg'
const FILE_LIMIT = 10 * 1024 * 1024
type UploadStatus = 'checkingFile' | 'readyFile' | 'invalidFile' | 'savedFile' | 'existingFile' | 'failedFile'
type QueuedFile = { readonly id: number; readonly file: File; readonly status: UploadStatus; readonly issue: string | undefined }
const STEP = 10

/** Which form the panel opens with: an upload or a proof. */
export type DocumentEditor = 'upload' | ProofKind

type Copy = PropsLocale<'hrRoster'>['t']
type Contents = { readonly items: readonly EmployeeDocument[]; readonly incomplete: boolean }

/**
 * Show originals and supplements for the selected employee.
 * @param props - the selected employee, available categories, and session recovery.
 * @returns the materials and proof controls.
 */
export function EmployeeDocuments({ person, categories, reauth, t, initialEditor = null }: {
  readonly initialEditor?: DocumentEditor | null
  readonly person: HrEmployee
  readonly categories: readonly string[]
  readonly reauth: () => void
  readonly t: Copy
}): ReactNode {
  const [contents, setContents] = useState<Contents | null>(null)
  const [reload, setReload] = useState(0)
  const [limit, setLimit] = useState(STEP)
  const [readProblem, setReadProblem] = useState('')
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState<EmployeeDocument | null>(null)
  const [editor, setEditor] = useState<DocumentEditor | null>(initialEditor)

  useEffect(() => {
    const controller = new AbortController()
    setReadProblem('')
    void readDocuments(person.id, controller.signal).then(setContents, (error) => {
      if (controller.signal.aborted) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setReadProblem(error instanceof Error ? error.message : t('filesFailed'))
    })
    return () => { controller.abort() }
  }, [person.id, reload, reauth, t])

  const proof = person.status === '离职' ? 'departure-proof'
    : ['在职', '试用期', '待离职'].includes(person.status) ? 'employment-proof' : null
  const items = contents?.items.slice(0, limit)
  const remaining = (contents?.items.length ?? 0) - limit

  return (
    <section className={css.documents} aria-label={t('materials')}>
      <div className={css.documentActions}>
        {!person.voided_at ? <Button variant="outline" onClick={() => { setEditor('upload') }}>{t('upload')}</Button> : null}
        {proof && !person.voided_at ? <Button variant="outline" onClick={() => { setEditor(proof) }}>
          {t(proof === 'employment-proof' ? 'employmentProof' : 'departureProof')}
        </Button> : null}
      </div>
      {notice ? <p className={css.note} role="status">{notice}</p> : null}
      {readProblem ? <div className={css.problem} role="alert">
        {readProblem}{' '}<Button variant="outline" onClick={() => { setReload(value => value + 1) }}>{t('retry')}</Button>
      </div> : null}
      {!contents && !readProblem ? <p className={css.note} role="status">{t('loading')}</p> : null}
      {contents?.incomplete ? <p className={css.note} role="status">{t('incompleteMaterials')}</p> : null}
      {items?.length === 0 ? <p className={css.note}>{t('noMaterials')}</p> : null}
      {items?.length ? <ul className={css.documentList}>
        {items.map(item => (
          <li key={item.id} className={css.documentRow}>
            <div className={css.documentText}>
              {item.previewable
                ? <button type="button" className={css.documentLink} title={t('previewFile')} onClick={() => { setPreview(item) }}>{item.title}</button>
                : <span className={css.documentName}>{item.title}</span>}
              <span className={css.note}>{item.category} · {item.source}</span>
            </div>
            <a className={css.iconButton} href={documentAddress(item, true)} aria-label={t('download')} title={t('download')}>
              <IconDownloadOutlineRegular size={16} />
            </a>
          </li>
        ))}
      </ul> : null}
      {remaining > 0 ? <Button variant="outline" onClick={() => { setLimit(limit + STEP) }}>{t('loadMore', { count: remaining })}</Button> : null}
      <Modal open={preview !== null} title={preview?.title ?? ''} closeLabel={t('close')} onClose={() => { setPreview(null) }}
        className={`hr-workbench-dialog ${css.previewDialog ?? ''}`}>
        {preview ? <iframe className={css.documentPreview} src={documentAddress(preview, false)} title={preview.title} /> : null}
      </Modal>
      {editor ? <DocumentEditor kind={editor} person={person} categories={categories} reauth={reauth} t={t}
        onClose={() => { setEditor(null) }}
        onSaved={(text, close) => {
          setNotice(text)
          setLimit(STEP)
          setReload(value => value + 1)
          if (close) setEditor(null)
        }} /> : null}
    </section>
  )
}

function DocumentEditor({ kind, person, categories, reauth, t, onClose, onSaved }: {
  readonly kind: 'upload' | ProofKind
  readonly person: HrEmployee
  readonly categories: readonly string[]
  readonly reauth: () => void
  readonly t: Copy
  readonly onClose: () => void
  readonly onSaved: (message: string, close: boolean) => void
}): ReactNode {
  const [files, setFiles] = useState<readonly QueuedFile[]>([])
  const nextFileId = useRef(0)
  const filePicker = useRef<HTMLInputElement>(null)
  const fileFormats = useId()
  const [category, setCategory] = useState(categories[0] ?? '')
  const [company, setCompany] = useState(person.details?.company ?? '')
  const [preview, setPreview] = useState<ProofPreview | null>(null)
  const [issued, setIssued] = useState<EmployeeDocument | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [problem, setProblem] = useState('')
  const checkingFiles = useRef(false)
  const [submitted, setSubmitted] = useState(false)

  const title = t(kind === 'upload' ? 'upload' : kind === 'employment-proof' ? 'employmentProof' : 'departureProof')

  const checking = files.some(entry => entry.status === 'checkingFile')
  const uploadable = files.filter(entry => entry.status === 'readyFile')
  const counts = {
    added: files.filter(entry => entry.status === 'savedFile').length,
    duplicates: files.filter(entry => entry.status === 'existingFile').length,
    failed: files.filter(entry => entry.status === 'invalidFile' || entry.status === 'failedFile').length,
  }
  const fileIssue = (error: unknown): string => error instanceof HrApiError ? error.message : t('uploadConnection')

  function setFile(id: number, status: UploadStatus, issue?: string): void {
    setFiles(previous => previous.map(entry => entry.id === id ? { ...entry, status, issue } : entry))
  }

  async function queueFiles(picked: FileList | null): Promise<void> {
    if (!picked?.length || busy || checkingFiles.current) return
    checkingFiles.current = true
    const entries = Array.from(picked, (file): QueuedFile => {
      const name = file.name.trim()
      const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
      const issue = file.size > FILE_LIMIT ? t('fileTooLarge')
        : !FILE_TYPES.split(',').includes(extension) ? t('fileTypeInvalid')
          : !file.size ? t('fileEmpty')
            : [...name].length > 150 || [...name].some(char => char.charCodeAt(0) < 32) ? t('fileNameInvalid') : undefined
      return { id: nextFileId.current++, file, status: issue ? 'invalidFile' : 'checkingFile', issue }
    })
    setFiles(previous => [...previous, ...entries])
    const pending = entries.filter(entry => entry.status === 'checkingFile')
    try {
      for (const [index, entry] of pending.entries()) {
        try {
          await validateDocument(person.id, entry.file)
          setFile(entry.id, 'readyFile')
        } catch (error) {
          if (error instanceof HrApiError && error.status === 401) {
            for (const file of pending.slice(index)) setFile(file.id, 'failedFile', t('uploadSignIn'))
            reauth()
            break
          }
          setFile(entry.id, 'invalidFile', fileIssue(error))
        }
      }
    } finally {
      checkingFiles.current = false
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy || checkingFiles.current) return
    setBusy(true)
    setProblem('')
    try {
      if (kind === 'upload') {
        let added = 0
        let duplicates = 0
        for (const [index, { id, file }] of uploadable.entries()) {
          try {
            const saved = await addDocument(person.id, category, file)
            setFile(id, saved.duplicate ? 'existingFile' : 'savedFile')
            if (saved.duplicate) duplicates++
            else added++
          } catch (error) {
            if (error instanceof HrApiError && error.status === 401) {
              for (const remaining of uploadable.slice(index)) setFile(remaining.id, 'failedFile', t('uploadSignIn'))
              reauth()
              break
            }
            setFile(id, 'failedFile', fileIssue(error))
          }
        }
        setSubmitted(true)
        if (added || duplicates) onSaved(t('uploadSummary', { added, duplicates }), false)
      } else if (preview) {
        const result = await issueProof(person.id, kind, preview)
        setIssued(result.document)
        onSaved(t('proofSaved'), false)
      } else {
        setPreview(await previewProof(person.id, kind, company.trim()))
      }
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else {
        if (error instanceof HrApiError && error.status === 409) setPreview(null)
        setProblem(error instanceof Error ? error.message : t('filesFailed'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal className="hr-workbench-dialog" open title={title} closeLabel={t('close')} onClose={() => { if (!busy) onClose() }}>
      {issued ? <div className={css.documentForm}>
        <p role="status">{t('proofSaved')}</p>
        <a className={css.textButton} href={documentAddress(issued, true)}>{t('downloadWord')}</a>
      </div> : <form className={css.documentForm} onSubmit={(event) => { void submit(event) }}>
        {kind === 'upload' ? <>
          <label>{t('fileCategory')}
            <select value={category} required disabled={busy} onChange={(event) => { setCategory(event.target.value) }}>
              {categories.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <div onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault()
            event.dataTransfer.dropEffect = busy || checking ? 'none' : 'copy'
            if (!busy && !checking) setDragging(true)
          }} onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false)
          }} onDrop={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault()
            setDragging(false)
            void queueFiles(event.dataTransfer.files)
          }}>
            <Button variant="outline" className={css.filePicker} data-dragging={dragging || undefined} disabled={busy || checking}
              aria-label={t('chooseFile')} aria-describedby={fileFormats}
              icon={<IconUploadOutlineRegular size={16} aria-hidden="true" />} onClick={() => { filePicker.current?.click() }}>
              <span className={css.filePickerText}>
                <span><span className={css.dropHint}>{t('dropFiles')}</span><span>{t('chooseFile')}</span></span>
                <span className={css.note} id={fileFormats}>{t('acceptedFiles')}</span>
              </span>
            </Button>
          </div>
          <input ref={filePicker} type="file" accept={FILE_TYPES} hidden tabIndex={-1} multiple disabled={busy || checking}
            aria-label={t('chooseFile')} onChange={(event) => {
              void queueFiles(event.currentTarget.files)
              event.currentTarget.value = ''
            }} />
          {files.length ? <ul className={css.uploadFiles} aria-label={t('selectedFiles', { count: files.length })}>
            {files.map(({ id, file, status, issue }) => <li key={id}>
              <div className={css.documentText}>
                <span>{file.name}</span>
                <span className={issue ? css.uploadIssue : css.note}>{t(status)}{issue ? ` · ${issue}` : ''}</span>
              </div>
              {status === 'savedFile' || status === 'existingFile' ? null : <Button size="sm" variant="ghost" disabled={busy || checking} aria-label={t('removeUploadFile', { name: file.name })}
                onClick={() => { setFiles(previous => previous.filter(selected => selected.id !== id)); setProblem('') }}>
                {t('removeFile')}
              </Button>}
            </li>)}
          </ul> : null}
          {submitted ? <p className={css.note} role="status">{t('uploadResults', counts)}</p> : null}
        </> : <>
          <label>{t('company')}
            <input value={company} required maxLength={100} disabled={busy}
              onChange={(event) => { setCompany(event.target.value); setPreview(null) }} />
          </label>
          {preview ? <div className={css.proofText} aria-label={t('proofPreview')}>
            <p className={css.note}>{t('proofVersion', { date: preview.issued_on, version: preview.template_version })}</p>
            {preview.paragraphs.map((line, index) => <p key={index}>{line}</p>)}
          </div> : null}
        </>}
        {problem ? <p className={css.problem} role="alert">{problem}</p> : null}
        <div className={css.documentActions}>
          <Button type="submit" variant="primary" disabled={busy || (kind === 'upload' ? checking || !uploadable.length || !category : !company.trim())}>
            {t(kind === 'upload' ? 'upload' : preview ? 'confirmProof' : 'proofPreview')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t(submitted ? 'close' : 'cancel')}</Button>
        </div>
      </form>}
    </Modal>
  )
}
