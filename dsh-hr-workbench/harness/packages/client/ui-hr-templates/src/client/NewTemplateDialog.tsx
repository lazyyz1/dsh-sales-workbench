/** Publish the first version of a blank form. */
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, proofTemplateAddress, type HrTemplate, type NewTemplate } from './api.ts'
import { categoryLabels } from './locales.ts'
import css from './TemplatesPage.module.css'

/**
 * Upload a file and register its category and display name.
 * @param props - available categories, upload command, and completion callbacks.
 * @returns the upload dialog.
 */
export function NewTemplateDialog({ categories, add, t, onClose, onSaved, reauth }: {
  readonly categories: readonly string[]
  readonly add: (template: NewTemplate) => Promise<HrTemplate>
  readonly t: PropsLocale<'hrTemplates'>['t']
  readonly onClose: () => void
  readonly onSaved: (item: HrTemplate) => void
  readonly reauth: () => void
}): ReactNode {
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState('')
  const [usage, setUsage] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [proofKind, setProofKind] = useState<NewTemplate['proofKind']>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const proofDownload = proofTemplateAddress(proofKind)

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!file || !category || !title.trim() || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const item = await add({ title: title.trim(), category, usage, proofKind, file })
      onSaved(item)
    } catch (problem) {
      if (problem instanceof HrApiError && problem.status === 401) reauth()
      else setError(problem instanceof HrApiError ? problem.message : t('addFailed'))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <Modal className="hr-workbench-dialog" open title={t('add')} closeLabel={t('close')} onClose={() => { if (!busy) onClose() }}>
      <form className={css.editor} onSubmit={(event) => { void submit(event) }}>
        <label>{t('name')}
          <input type="text" required maxLength={120} value={title} disabled={busy}
            onChange={(event) => { setTitle(event.target.value) }} />
        </label>
        <fieldset className={css.categoryPicker} disabled={busy}>
          <legend>{t('category')}</legend>
          <div className={css.categoryChoices}>
            {categories.map((value) => {
              const key = categoryLabels.get(value)
              return (
                <label key={value} className={css.categoryChoice}>
                  <input type="radio" name="category" value={value} checked={category === value} required onChange={() => {
                    setCategory(value)
                    setProofKind('')
                  }} />
                  <span>{key ? t(key) : value}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
        {category === '日常证明' ? (
          <>
            <label>{t('proofKind')}
              <select value={proofKind} disabled={busy} onChange={(event) => {
                const value = event.target.value
                setProofKind(value === 'employment' || value === 'departure' ? value : '')
              }}>
                <option value="">{t('noProof')}</option>
                <option value="employment">{t('employmentProof')}</option>
                <option value="departure">{t('departureProof')}</option>
              </select>
            </label>
            {proofDownload ? <a href={proofDownload} className={css.rowTitle}>{t('prepareProof')}</a> : null}
          </>
        ) : null}
        <label>{t('usage')}
          <input type="text" maxLength={200} value={usage} disabled={busy}
            onChange={(event) => { setUsage(event.target.value) }} />
        </label>
        <label>{t('file')}
          <input type="file" accept={proofKind ? '.docx' : '.docx,.xlsx,.pdf'} required disabled={busy}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null)
              setError('')
            }} />
          <span className={css.note}>{t('formats')}</span>
        </label>
        {error ? <p className={css.problem} role="alert">{error}</p> : null}
        <div className={css.editorActions}>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" disabled={busy || !file || !category || !title.trim()}>
            {t(busy ? 'replacing' : 'add')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
