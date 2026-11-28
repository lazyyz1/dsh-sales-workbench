/** Upload and revise archived files without leaving the library. */
import { useState, type FormEvent, type ReactNode } from 'react'
import { Button, FileTypeIcon, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { editDocument, HrApiError, uploadDocument, type HrLibrary, type HrLibraryItem } from './api.ts'
import css from './LibraryPage.module.css'

type Copy = PropsLocale<'hrLibrary'>['t']
const editTitles = { upload: 'upload', category: 'changeCategory', restore: 'restoreDocument',
  void: 'voidDocument', delete: 'deleteDocument' } as const

/** An archive operation initiated from the library. */
export type DocumentEdit = { readonly kind: 'upload'; readonly section: 'office' | 'employee'; readonly employee: string }
  | { readonly kind: 'category' | 'void' | 'restore' | 'delete'; readonly item: HrLibraryItem }

/**
 * Render the form for one library operation.
 * @param props - the operation, allowed destinations, and completion callbacks.
 * @returns the editor.
 */
export function LibraryEditor({ edit, library, officeAllowed, t, onClose, onSaved, reauth }: {
  readonly edit: DocumentEdit
  readonly library: HrLibrary
  readonly officeAllowed: boolean
  readonly t: Copy
  readonly onClose: () => void
  readonly onSaved: (message: string) => void
  readonly reauth: () => void
}): ReactNode {
  const [employee, setEmployee] = useState(edit.kind === 'upload' ? edit.employee : edit.item.employee_id ?? '')
  const office = edit.kind === 'upload' && edit.section === 'office' && officeAllowed
  const [category, setCategory] = useState(edit.kind === 'category' ? edit.item.category : '')
  const [file, setFile] = useState<File | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const categories = (edit.kind === 'upload' ? office : !edit.item.employee_id)
    ? library.office_categories : library.employee_categories
  const title = t(editTitles[edit.kind])
  const canSubmit = !busy && (edit.kind === 'void' || edit.kind === 'restore' || edit.kind === 'delete'
    || (!!category && (edit.kind === 'category' || (!!file && (office || !!employee)))))

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setError('')
    try {
      if (edit.kind === 'upload' && file) {
        const result = await uploadDocument(office ? '' : employee, category, file)
        onSaved(t(result.duplicate ? 'duplicate' : 'uploaded'))
      } else if (edit.kind !== 'upload') {
        if (edit.item.revision === undefined) return
        await editDocument(edit.item.id, edit.item.revision, edit.kind, edit.kind === 'category' ? category : reason.trim())
        onSaved(t(edit.kind === 'category' ? 'categorySaved' : edit.kind === 'restore' ? 'restored'
          : edit.kind === 'delete' ? 'deletedDocument' : 'voided'))
      }
    } catch (problem) {
      if (problem instanceof HrApiError && problem.status === 401) reauth()
      else setError(problem instanceof Error ? problem.message : t('requestFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (edit.kind === 'void' || edit.kind === 'restore' || edit.kind === 'delete') {
    const item = edit.item
    const person = library.employees.find(entry => entry.id === item.employee_id)
    const owner = item.employee_id
      ? [item.employee_name ?? person?.name ?? t('employee'), item.employee_number ?? person?.number].filter(Boolean).join(' · ')
      : t('office')
    const hint = t(edit.kind === 'void' ? 'voidHint' : edit.kind === 'restore' ? 'restoreHint' : 'deleteDocumentHint')
    return (
      <Modal className={`hr-workbench-dialog ${css.documentDialog ?? ''}`} contentClassName={css.documentContent ?? ''}
        open title={title} closeLabel={t('close')} onClose={() => { if (!busy) onClose() }}>
        <form data-hr-form="" className={`${css.form} ${css.documentForm}`} onSubmit={(event) => { void submit(event) }}>
          <div className={css.documentSubject}>
            <FileTypeIcon path={item.title} size={28} />
            <div className={css.documentFile}>
              <span className={css.documentFileName}>{item.title}</span>
              <span className={css.documentOwner}>{t('documentOwner', { owner })}</span>
            </div>
          </div>
          {edit.kind === 'void' && <label>{t('optionalVoidReason')}
            <textarea className={css.compactReason} maxLength={160} rows={2} disabled={busy}
              value={reason} onChange={(event) => { setReason(event.currentTarget.value) }} />
          </label>}
          <p className={css.documentHint}>{hint}</p>
          {error ? <p className={css.note} role="alert">{error}</p> : null}
          <div className={`${css.actions} ${css.documentActions}`}>
            <Button variant="outline" disabled={busy} onClick={onClose} data-modal-autofocus>{t('cancel')}</Button>
            <Button variant={edit.kind === 'delete' ? 'outline' : 'primary'}
              className={edit.kind === 'delete' ? css.destructive : undefined} type="submit" disabled={!canSubmit}>{title}</Button>
          </div>
        </form>
      </Modal>
    )
  }

  return (
    <Modal className="hr-workbench-dialog" open title={title} closeLabel={t('close')} onClose={() => { if (!busy) onClose() }}>
      <form data-hr-form="" className={css.form} onSubmit={(event) => { void submit(event) }}>
        {edit.kind === 'upload' ? <p className={css.meta}>{t('destination')} · {t(office ? 'office' : 'employeeMaterials')}</p> : null}
        {edit.kind === 'upload' && !office ? <label>{t('employee')}
          <select className={css.select} value={employee} required disabled={busy}
            onChange={(event) => { setEmployee(event.target.value) }}>
            <option value="">{t('chooseEmployee')}</option>
            {library.employees.map(person => <option key={person.id} value={person.id}>{person.name} · {person.number}</option>)}
          </select>
        </label> : null}
        {edit.kind !== 'upload' ? <p className={css.rowTitle}>{edit.item.title}</p> : null}
        <label>{t('category')}
          <select className={css.select} value={category} required disabled={busy}
            onChange={(event) => { setCategory(event.target.value) }}>
            <option value="">{t('chooseCategory')}</option>
            {categories.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        {edit.kind === 'upload' ? <label>{t('chooseFile')}
          <input type="file" required accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg" disabled={busy}
            onChange={(event) => { setFile(event.target.files?.[0] ?? null) }} />
          <span className={css.meta}>{t('formats')}</span>
        </label> : null}
        {error ? <p className={css.note} role="alert">{error}</p> : null}
        <div className={css.actions}>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" disabled={!canSubmit}>
            {edit.kind === 'category' ? t('save') : title}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
