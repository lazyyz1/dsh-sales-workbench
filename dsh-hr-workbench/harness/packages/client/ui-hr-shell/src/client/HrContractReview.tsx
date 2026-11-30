/** Render private onboarding fields and protected Word actions within the original turn. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { encodeHrReviewFile, type HrContractDraft, type HrContractKey, type HrReviewAction } from './api.ts'
import css from './HrReviewTail.module.css'

const fieldLabels = {
  name: 'contractName', number: 'contractNumber', company: 'contractCompany', department: 'contractDepartment',
  job: 'contractJob', hire_date: 'contractHire', contract_start: 'contractStart', contract_end: 'contractEnd', salary: 'contractSalary',
  identity_number: 'contractIdentity', mobile: 'contractMobile', home_address: 'contractAddress', personal_email: 'contractEmail',
} as const satisfies Record<HrContractKey, string>

const sourceLabels = { archive: 'contractArchive', request: 'contractRequest', policy: 'contractPolicy', reviewer: 'contractReviewer' } as const

/**
 * Display the editable contract fields or the exact values staged for confirmation.
 * @param props - Private draft, card version and authorized actions.
 * @returns The contract controls inside the review card.
 */
export function HrContractReview({ draft, version, busy, dispatch, download, t }: PropsLocale<'hrShell'> & {
  draft: HrContractDraft
  version: number
  busy: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
  download: () => Promise<void>
}) {
  const [editing, setEditing] = useState(!draft.ready)
  const [fields, setFields] = useState(() => Object.fromEntries(draft.fields.map(field => [field.key, field.value])))
  const [files, setFiles] = useState<File[]>()
  const [preparing, setPreparing] = useState(false)
  const [fileError, setFileError] = useState<'contractFileLimit' | 'contractFileRead'>()
  const disabled = busy || preparing

  async function preview(): Promise<void> {
    setFileError(undefined)
    if (files && (files.length > 3 || files.reduce((total, file) => total + file.size, 0) > 10 * 1024 * 1024)) {
      setFileError('contractFileLimit')
      return
    }
    setPreparing(true)
    try {
      const changed: Record<string, string> = {}
      for (const field of draft.fields) {
        const value = fields[field.key]
        if (!field.locked && value !== undefined) changed[field.key] = value
      }
      const attachments = files === undefined ? undefined : await Promise.all(files.map(encodeHrReviewFile))
      await dispatch({ verb: 'revise', version, contract: { fields: changed, ...(attachments ? { files: attachments } : {}) } })
    } catch {
      setFileError('contractFileRead')
    } finally {
      setPreparing(false)
    }
  }

  return <>
    <p>{t(draft.existing ? 'contractExisting' : 'contractNew')}</p>
    <p className={css.detail}>{t('contractTemplate', { title: draft.template.title, version: String(draft.template.version) })}</p>
    <p className={css.detail}>{t('contractDestination')}</p>
    <div className={css.contractFields}>
      {draft.fields.map(field => <label key={field.key} className={css.contractField}>
        <span>{t(fieldLabels[field.key])}{editing && field.required && !field.locked ? ' *' : null}</span>
        {editing && !field.locked
          ? <input value={fields[field.key]} maxLength={120} disabled={disabled} autoComplete="off" required={field.required}
            type={field.key.endsWith('_date') || field.key.startsWith('contract_') ? 'date' : 'text'}
            onChange={(event) => { setFields({ ...fields, [field.key]: event.currentTarget.value }) }} />
          : <span className={css.contractValue}>{field.before && field.before !== field.value ? `${field.before} → ` : ''}{field.value || '—'}</span>}
        <small className={css.detail}>{t(sourceLabels[field.source])}</small>
      </label>)}
    </div>
    {draft.required_files.length > 0 && <p className={css.detail}>{t('contractRequiredFiles', { names: draft.required_files.join('、') })}</p>}
    {draft.files.length > 0 && <ul className={css.items}>{draft.files.map(name => <li key={name} className={css.row}>{name}</li>)}</ul>}
    {editing && <label className={css.contractField}>
      <span>{t('contractAttachments')}</span>
      <input type="file" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg" multiple disabled={disabled}
        onChange={(event) => { setFiles(Array.from(event.currentTarget.files ?? [])); setFileError(undefined) }} />
    </label>}
    {fileError && <p role="alert" className={css.notice}>{t(fileError)}</p>}
    <footer className={css.actions}>
      {editing
        ? <Button variant="primary" disabled={disabled} onClick={() => { void preview() }}>{t('contractGenerate')}</Button>
        : <>
          <Button variant="outline" disabled={disabled} onClick={() => { void download() }}>{t('contractPreviewWord')}</Button>
          <Button variant="primary" disabled={disabled} onClick={() => { void dispatch({ verb: 'confirm', version }) }}>{t('reviewConfirm')}</Button>
          <Button variant="outline" disabled={disabled} onClick={() => { setEditing(true) }}>{t('reviewRevise')}</Button>
        </>}
      <Button disabled={disabled} onClick={() => { void dispatch({ verb: 'cancel', version }) }}>{t('reviewCancel')}</Button>
    </footer>
  </>
}
