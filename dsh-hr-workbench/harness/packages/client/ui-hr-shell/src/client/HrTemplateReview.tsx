/** Review the transformed Word template within the original Harness turn. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { encodeHrReviewFile, type HrReviewAction, type HrTemplateDraft } from './api.ts'
import { HrTemplateChoices } from './HrTemplateChoices.tsx'
import css from './HrReviewTail.module.css'

/** Localized names for the approved source categories. */
export const templateSourceLabel = { upload: 'templateSourceUpload', document: 'templateSourceArchive', template: 'templateSourceLibrary' } as const
const regionLabels = { body: 'templateBody', header: 'templateHeader', footer: 'templateFooter', notes: 'templateNotes' } as const
const categories = {
  录用: 'templateCategoryOffer', 入职: 'templateCategoryOnboarding', 转正: 'templateCategoryConfirmation',
  调岗: 'templateCategoryTransfer', 离职: 'templateCategoryDeparture', 日常证明: 'templateCategoryProof', 其他: 'templateCategoryOther',
} as const

/**
 * Show a protected Word draft, its source, and the checks required for publication.
 * @param props - Draft metadata, version and authorized review actions.
 * @returns The template controls for the current review version.
 */
export function HrTemplateReview({ draft, version, busy, dispatch, download, t }: PropsLocale<'hrShell'> & {
  draft: HrTemplateDraft
  version: number
  busy: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
  download: () => Promise<boolean>
}) {
  const [editing, setEditing] = useState(draft.source === undefined)
  const [title, setTitle] = useState(draft.title ?? '')
  const [usage, setUsage] = useState(draft.usage ?? draft.hints?.usage ?? '')
  const [category, setCategory] = useState(draft.category ?? draft.hints?.category ?? '')
  const [sourceLink, setSourceLink] = useState('')
  const [file, setFile] = useState<File>()
  const [preparing, setPreparing] = useState(false)
  const [opened, setOpened] = useState(false)
  const [approved, setApproved] = useState(false)
  const [failure, setFailure] = useState<'contractFileRead' | 'templateFileLimit' | 'templateLinkInvalid'>()
  const disabled = busy || preparing

  async function prepare(): Promise<void> {
    setFailure(undefined)
    if (file && file.size > 10 * 1024 * 1024) {
      setFailure('templateFileLimit')
      return
    }
    let source_ref: string | undefined
    if (!file) {
      try {
        const url = new URL(sourceLink.trim(), document.baseURI)
        if (url.origin !== location.origin || !url.pathname.startsWith('/hr-archive/api/') || url.hash) {
          setFailure('templateLinkInvalid')
          return
        }
        source_ref = url.pathname + url.search
      } catch {
        setFailure('templateLinkInvalid')
        return
      }
    }
    setPreparing(true)
    try {
      const attachment = file ? await encodeHrReviewFile(file) : undefined
      await dispatch({ verb: 'revise', version, template_form: { title, usage,
        ...(attachment ? { file: attachment } : {}), ...(source_ref ? { source_ref } : {}),
        ...(category ? { category } : {}),
      } })
    } catch {
      setFailure('contractFileRead')
    } finally {
      setPreparing(false)
    }
  }

  if (draft.version_change) {
    return <>
      <p>{t('templateGeneralPublication', { title: draft.title ?? '', version: String(draft.publish_version ?? 1) })}</p>
      <p className={css.detail}>{t(draft.version_change.edits.length ? 'templateEditBaseVersion' : 'templateRestoreVersion', {
        version: String(draft.version_change.from_version),
      })}</p>
      {draft.version_change.edits.length > 0 && <ul className={css.items}>
        {draft.version_change.edits.map((edit, index) => <li key={index} className={css.candidate}>
          <p><del>{edit.previous}</del></p>
          <p>{edit.replacement || t('templateRemove')}</p>
        </li>)}
      </ul>}
      <footer className={css.actions}>
        <Button variant="outline" disabled={disabled} onClick={() => { void download().then(setOpened) }}>{t('templatePreview')}</Button>
        <Button variant="primary" disabled={disabled || !opened} onClick={() => {
          void dispatch({ verb: 'confirm', version, acknowledged: true })
        }}>{t('templatePublish')}</Button>
        <Button disabled={disabled} onClick={() => { void dispatch({ verb: 'cancel', version }) }}>{t('reviewCancel')}</Button>
      </footer>
    </>
  }
  if (!editing && draft.category) {
    return <HrTemplateChoices draft={draft} version={version} busy={disabled} dispatch={dispatch} download={download}
      onEdit={() => { setEditing(true) }} t={t} />
  }
  return <>
    {editing ? <>
      <p>{t(category ? 'templateGenericInstructions' : 'templateInstructions')}</p>
      <div className={css.contractFields}>
        <label className={css.contractField}>
          <span>{t('templateName')}</span>
          <input value={title} disabled={disabled} maxLength={120} onChange={(event) => { setTitle(event.currentTarget.value) }} />
        </label>
        <label className={css.contractField}>
          <span>{t('templateUsage')}</span>
          <input value={usage} disabled={disabled} maxLength={200} onChange={(event) => { setUsage(event.currentTarget.value) }} />
        </label>
        {category && <label className={css.contractField}>
          <span>{t('templateCategory')}</span>
          <select value={category} disabled={disabled} onChange={(event) => { setCategory(event.currentTarget.value) }}>
            {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>}
        <label className={css.contractField}>
          <span>{t('templateSourceUpload')}</span>
          <input type="file" accept=".docx" disabled={disabled || Boolean(sourceLink.trim())}
            onChange={(event) => { setFile(event.currentTarget.files?.[0]); setFailure(undefined) }} />
        </label>
        <label className={css.contractField}>
          <span>{t('templateSourceLink')}</span>
          <input value={sourceLink} disabled={disabled || file !== undefined} maxLength={400}
            onChange={(event) => { setSourceLink(event.currentTarget.value) }} />
        </label>
      </div>
      {failure && <p role="alert" className={css.notice}>{t(failure)}</p>}
    </> : <>
      <p>{t('templatePublication', { title: draft.title ?? '', version: String(draft.publish_version ?? 1) })}</p>
      {draft.source && <p className={css.detail}>{t(templateSourceLabel[draft.source.kind])} · {draft.source.name}</p>}
      {draft.usage && <p className={css.detail}>{t('templateUsage')} · {draft.usage}</p>}
      <p className={css.detail}>{t('templateRegions', { parts: (draft.regions ?? []).map(item => t(regionLabels[item])).join(' · ') })}</p>
      <p className={css.detail}>{t('templateChanges', { annotations: String(draft.cleaned?.annotations ?? 0),
        private: String(draft.cleaned?.private ?? 0) })}</p>
      <ul className={css.items}>{Object.entries(draft.variables ?? {}).map(([label, count]) => <li key={label} className={css.row}>
        <span>{`{{${label}}}`}</span><span className={css.detail}>{t('templateVariable', { count: String(count),
          rule: t(draft.required?.includes(label) ? 'templateRequired' : 'templateOptional') })}</span>
      </li>)}</ul>
      {draft.missing?.length ? <p role="alert">{t('templateMissing', { names: draft.missing.join(' · ') })}</p> : null}
      <label className={css.templateCheck}><input type="checkbox" checked={approved} disabled={disabled || !opened}
        onChange={(event) => { setApproved(event.currentTarget.checked) }} />{t('templateAcknowledge')}</label>
    </>}
    <footer className={css.actions}>
      {editing ? <Button variant="primary" disabled={disabled || !title.trim() || (!file && !sourceLink.trim())}
        onClick={() => { void prepare() }}>{t(category ? 'templateRecognize' : 'templateGenerate')}</Button> : <>
        <Button variant="outline" disabled={disabled} onClick={() => { void download().then((ok) => { if (ok) setOpened(true) }) }}>
          {t('templatePreview')}
        </Button>
        <Button variant="primary" disabled={disabled || !approved || Boolean(draft.missing?.length)}
          onClick={() => { void dispatch({ verb: 'confirm', version, acknowledged: true }) }}>{t('templatePublish')}</Button>
        <Button variant="outline" disabled={disabled} onClick={() => { setEditing(true) }}>{t('reviewRevise')}</Button>
      </>}
      <Button disabled={disabled} onClick={() => { void dispatch({ verb: 'cancel', version }) }}>{t('reviewCancel')}</Button>
    </footer>
  </>
}
