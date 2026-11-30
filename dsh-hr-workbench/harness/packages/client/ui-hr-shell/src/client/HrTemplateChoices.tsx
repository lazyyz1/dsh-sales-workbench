/** Approve original fragments and optional fixed images before publishing a template. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrReviewAction, HrTemplateDecisions, HrTemplateDraft } from './api.ts'
import css from './HrReviewTail.module.css'

type Choice = HrTemplateDecisions['choices'][number]
type Manual = HrTemplateDecisions['manual'][number]

/**
 * Review the original positions and generate the versioned template preview.
 * @param props - Candidate metadata and authorized Word review actions.
 * @returns Candidate decisions and publishing controls.
 */
export function HrTemplateChoices({ draft, version, busy, dispatch, download, onEdit, t }: PropsLocale<'hrShell'> & {
  draft: HrTemplateDraft
  version: number
  busy: boolean
  dispatch: (action: HrReviewAction) => Promise<void>
  download: () => Promise<boolean>
  onEdit?: () => void
}) {
  const [choices, setChoices] = useState<Readonly<Record<number, Choice>>>(() =>
    Object.fromEntries((draft.decisions?.choices ?? []).map(item => [item.id, item])))
  const [manual, setManual] = useState<readonly Manual[]>(draft.decisions?.manual ?? [])
  const [approveImages, setApproveImages] = useState(draft.decisions?.approve_images ?? false)
  const [dirty, setDirty] = useState(!draft.ready)
  const [opened, setOpened] = useState(false)
  const rows = draft.paragraphs ?? []
  const candidates = draft.candidates ?? []
  const [manualParagraph, setManualParagraph] = useState('')
  const [manualText, setManualText] = useState('')
  const [manualField, setManualField] = useState('')
  const [manualSensitive, setManualSensitive] = useState(false)
  const complete = candidates.every(item => choices[item.id] && (choices[item.id]?.mode !== 'field' || choices[item.id]?.field?.trim()))
  const position = (id: number): string => {
    const row = rows[id]
    if (!row) return String(id + 1)
    const name = row.part.split('/').pop() ?? row.part
    if (row.cell) return t('templateTablePosition', { part: name, table: String(row.cell.table),
      row: String(row.cell.row), column: String(row.cell.column) })
    return t('templatePosition', { part: name, position: String(row.index + 1) })
  }

  function choose(item: Choice): void {
    setChoices(current => ({ ...current, [item.id]: item }))
    setDirty(true)
  }

  return <>
    <p>{t('templateGeneralPublication', { title: draft.title ?? '', version: String(draft.publish_version ?? 1) })}</p>
    <p className={css.detail}>{t('templateReviewSafety')}</p>
    {draft.model_status === 'unavailable' && <p role="alert">{t('templateModelUnavailable')}</p>}
    {draft.model_status === 'off' && <p className={css.detail}>{t('templateModelOff')}</p>}
    {candidates.length > 0 && <Button variant="outline" disabled={busy} onClick={() => {
      setChoices(current => ({ ...Object.fromEntries(candidates.map(item => [item.id, {
        id: item.id, mode: 'field' as const, field: item.field, required: true,
      }])), ...current }))
      setDirty(true)
    }}>{t('templateBatchAccept')}</Button>}
    <ul className={css.items}>{candidates.map((candidate) => {
      const current = choices[candidate.id]
      const base: Choice = current ?? { id: candidate.id, mode: 'field', field: candidate.field, required: true }
      return <li key={candidate.id} className={css.candidate}>
        <p className={css.detail}>{position(candidate.paragraph)} · {t(candidate.source === 'rule' ? 'templateRule' : 'templateAssistant')}</p>
        <p>{candidate.text || t('templateBlank')}</p>
        <div className={css.contractFields}>
          <label className={css.contractField}><span>{t('templateDecision')}</span>
            <select disabled={busy} value={current?.mode ?? ''} onChange={(event) => {
              const mode = event.currentTarget.value
              if (mode === 'field' || mode === 'fixed' || mode === 'remove') choose({ ...base, mode })
            }}>
              <option value="" disabled>{t('templateChooseDecision')}</option>
              <option value="field">{t('templateUseField')}</option>
              <option value="fixed">{t('templateFixed')}</option>
              <option value="remove">{t('templateRemove')}</option>
            </select>
          </label>
          <label className={css.contractField}><span>{t('templateFieldName')}</span>
            <input disabled={busy || base.mode !== 'field'} maxLength={80} value={base.field ?? ''}
              onChange={(event) => { choose({ ...base, field: event.currentTarget.value }) }} />
          </label>
        </div>
        {base.mode === 'field' && <div className={css.actions}>
          <label className={css.templateCheck}><input type="checkbox" disabled={busy} checked={base.required !== false}
            onChange={(event) => { choose({ ...base, required: event.currentTarget.checked }) }} />{t('templateRequired')}</label>
          <label className={css.templateCheck}><input type="checkbox" disabled={busy} checked={base.sensitive === true}
            onChange={(event) => { choose({ ...base, sensitive: event.currentTarget.checked }) }} />{t('templateSensitive')}</label>
        </div>}
      </li>
    })}</ul>
    <details>
      <summary>{t('templateManual')}</summary>
      <div className={css.contractFields}>
        <label className={css.contractField}><span>{t('templateParagraph')}</span>
          <select value={manualParagraph} disabled={busy} onChange={(event) => { setManualParagraph(event.currentTarget.value) }}>
            <option value="" disabled>{t('templateChooseParagraph')}</option>
            {rows.filter(row => row.text.trim()).map(row =>
              <option key={row.id} value={row.id}>{position(row.id)} · {row.text.slice(0, 50)}</option>)}
          </select>
        </label>
        <label className={css.contractField}><span>{t('templateOriginalFragment')}</span>
          <input value={manualText} maxLength={120} disabled={busy} onChange={(event) => { setManualText(event.currentTarget.value) }} />
        </label>
        <label className={css.contractField}><span>{t('templateFieldName')}</span>
          <input value={manualField} maxLength={80} disabled={busy} onChange={(event) => { setManualField(event.currentTarget.value) }} />
        </label>
      </div>
      {manualParagraph && <p className={css.contractValue}>{rows[Number(manualParagraph)]?.text}</p>}
      <div className={css.actions}>
        <label className={css.templateCheck}><input type="checkbox" checked={manualSensitive} disabled={busy}
          onChange={(event) => { setManualSensitive(event.currentTarget.checked) }} />{t('templateSensitive')}</label>
        <Button disabled={busy || !manualParagraph || !manualText.trim() || !manualField.trim() || manual.length >= 80}
          onClick={() => {
            setManual(items => [...items,
              { paragraph: Number(manualParagraph), text: manualText, field: manualField, sensitive: manualSensitive }])
            setManualText('')
            setManualField('')
            setManualSensitive(false)
            setDirty(true)
          }}>{t('templateAddMark')}</Button>
      </div>
      <ul className={css.items}>{manual.map((item, index) => <li className={css.row} key={index}>
        <span>{position(item.paragraph)} · {item.text} → {item.field}</span>
        <Button disabled={busy} onClick={() => {
          setManual(current => current.filter((_value, row) => row !== index))
          setDirty(true)
        }}>{t('templateRemoveMark')}</Button>
      </li>)}</ul>
    </details>
    {Boolean(draft.image_count) && <label className={css.templateCheck}>
      <input type="checkbox" checked={approveImages} disabled={busy} onChange={(event) => {
        setApproveImages(event.currentTarget.checked); setDirty(true)
      }} />{t('templateApproveImages', { count: String(draft.image_count) })}
    </label>}
    <footer className={css.actions}>
      <Button variant="outline" disabled={busy || !complete || !dirty} onClick={() => {
        void dispatch({ verb: 'revise', version, template_decisions: { choices: Object.values(choices), manual, approve_images: approveImages } })
      }}>{t('templateGenerate')}</Button>
      <Button variant="outline" disabled={busy || dirty || !draft.ready}
        onClick={() => { void download().then(setOpened) }}>{t('templatePreview')}</Button>
      <Button variant="primary" disabled={busy || dirty || !opened} onClick={() => {
        void dispatch({ verb: 'confirm', version, acknowledged: true })
      }}>{t('templatePublish')}</Button>
      {onEdit && <Button variant="outline" disabled={busy} onClick={onEdit}>{t('templateChangeSource')}</Button>}
      <Button disabled={busy} onClick={() => { void dispatch({ verb: 'cancel', version }) }}>{t('reviewCancel')}</Button>
    </footer>
  </>
}
