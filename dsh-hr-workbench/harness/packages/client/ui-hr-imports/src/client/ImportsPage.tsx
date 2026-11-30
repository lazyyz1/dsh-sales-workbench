/** The Bulk import page: upload a workbook, see the batches, review one before it applies. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Modal, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { exportAddress, exportProtected, HrApiError, sampleAddress, templateAddress, type BatchStatus, type FeishuImportScope, type ImportBatch, type ImportDetail, type ImportRow } from './api.ts'
import { FeishuImportDialog, type FeishuImportCommands } from './FeishuImportDialog.tsx'
import type { ImportsSnapshot } from './imports-source.ts'
import css from './ImportsPage.module.css'

/** Data and commands injected into the page. */
export interface ImportsInjected {
  readonly hooks: { readonly imports: HostObservable<ImportsSnapshot> }
  readonly load: (reauth: () => void) => void
  readonly upload: (file: File, reauth: () => void) => Promise<ImportBatch | null>
  readonly review: (id: string, decision: 'approved' | 'rejected', note: string, revision: string, skipInvalid: boolean, reauth: () => void) => Promise<ImportBatch | null>
  readonly edit: (
    id: string, revision: string, line: number, field: string, value: string, reauth: () => void,
  ) => Promise<{ saved: true } | null>
  readonly open: (id: string, page: number, reauth: () => void) => Promise<ImportDetail | null>
  readonly remove: (ids: readonly string[], reauth: () => void) => Promise<{ deleted: number } | null>
  readonly feishu: FeishuImportCommands
}

type ImportsPageProps = PropsRuntime<'hr.page'> & PropsLocale<'hrImports'> & InjectFace<ImportsInjected> & PropsRenderFactories

/** The four steps of a bulk change, shown above the batches. */
const STEPS = ['step1', 'step2', 'step3', 'step4'] as const
const BATCH_PAGE_SIZE = 15

// The service stores times in UTC and the workbench shows them in Singapore time, like its other pages.
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' })
const STATUS: Readonly<Record<BatchStatus, { readonly key: 'statusPending' | 'statusApproved' | 'statusRejected'; readonly tone: TagTone }>> = {
  pending: { key: 'statusPending', tone: 'warning' },
  approved: { key: 'statusApproved', tone: 'success' },
  rejected: { key: 'statusRejected', tone: 'neutral' },
}
const ACTION: Readonly<Record<ImportRow['action'], { readonly key: 'actionCreate' | 'actionUpdate' | 'actionUnchanged' | 'actionInvalid'; readonly tone: TagTone }>> = {
  create: { key: 'actionCreate', tone: 'info' },
  update: { key: 'actionUpdate', tone: 'warning' },
  unchanged: { key: 'actionUnchanged', tone: 'neutral' },
  invalid: { key: 'actionInvalid', tone: 'warning' },
}

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, and the injected source and commands.
 * @returns the page element.
 */
export function ImportsPage({
  t, actor, epoch, reauth, initialFilter, navigate, useImports, load, upload, review, edit, open, remove, feishu, renderFactorySlot,
}: ImportsPageProps): ReactNode {
  const state = useImports(snapshot => snapshot)
  useEffect(() => { load(reauth) }, [epoch])
  const picker = useRef<HTMLInputElement>(null)
  const detailRequest = useRef(0)
  const [notice, setNotice] = useState('')
  const [detail, setDetail] = useState<{ readonly data: ImportDetail; readonly page: number } | null>(null)
  const [detailError, setDetailError] = useState('')
  const [rowEdit, setRowEdit] = useState<{ readonly line: number; readonly field: string; readonly value: string } | null>(null)
  const [note, setNote] = useState('')
  const [batchFilter, setBatchFilter] = useState(initialFilter === 'pending' ? initialFilter : '')
  const [batchPage, setBatchPage] = useState(1)
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set())
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [feishuScope, setFeishuScope] = useState<FeishuImportScope | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportIssue, setExportIssue] = useState('')
  const [purpose, setPurpose] = useState('')
  const ready = state.status === 'ready' ? state : null
  const busy = ready?.busy ?? false
  const invalidCount = detail?.data.counts.invalid ?? 0
  const hasValidRows = detail !== null && detail.data.total > invalidCount
  const canReview = actor.review_employee_imports === true
  const canPrepareFeishu = canReview && actor.export_sensitive === true && ready?.feishuAvailable === true
  const batchCounts = (batch: ImportBatch): string => [
    t('counts', batch.counts),
    batch.counts.invalid ? t(batch.status === 'approved' ? 'skippedCount' : 'invalidCount', { count: batch.counts.invalid }) : '',
  ].filter(Boolean).join(' · ')

  const choose = async (file: File | undefined): Promise<void> => {
    if (picker.current) picker.current.value = ''
    if (!file) return
    setNotice('')
    if (!file.name.toLowerCase().endsWith('.xlsx')) { setNotice(t('notXlsx')); return }
    const batch = await upload(file, reauth)
    if (batch) {
      setNotice(t('uploaded', { name: batch.filename }))
      setBatchFilter('pending')
      setBatchPage(1)
      setSelection(new Set())
      await show(batch.id, 1)
    }
  }
  const show = async (id: string, page: number): Promise<void> => {
    const request = ++detailRequest.current
    setDetailError('')
    try {
      const data = await open(id, page, reauth)
      if (data && request === detailRequest.current) setDetail({ data, page })
    } catch (error) {
      if (request === detailRequest.current) setDetailError(error instanceof Error ? error.message : String(error))
    }
  }
  useEffect(() => {
    if (/^[a-f0-9]{32}$/.test(initialFilter)) void show(initialFilter, 1)
    const employeeId = /^feishu-employee-([a-f0-9]{32})$/.exec(initialFilter)?.[1]
    if (employeeId) setFeishuScope({ kind: 'employee', id: employeeId })
  }, [initialFilter, epoch])
  const decide = async (decision: 'approved' | 'rejected', prepareFeishu = false): Promise<void> => {
    if (!detail || rowEdit) return
    const result = await review(detail.data.id, decision, note.trim(), detail.data.revision, decision === 'approved' && invalidCount > 0, reauth)
    setNote('')
    // Whether it went through or not, show the batch as the service now holds it.
    await show(detail.data.id, detail.page)
    if (result) {
      setNotice(t('reviewDone'))
      if (prepareFeishu) setFeishuScope({ kind: 'batch', id: result.id })
    }
  }
  const editableFields = detail?.data.editable_fields ?? []
  const selectField = (row: ImportRow, field: string): void => {
    const issue = row.issues?.find(item => item.field === field)
    const proposed = row.changes.find(change => change.field === field)?.after
    setRowEdit({ line: row.line, field, value: issue?.value ?? String(proposed ?? '') })
  }
  const startEdit = (row: ImportRow, fields: ImportDetail['editable_fields']): void => {
    const field = row.changes.find(change => fields.some(choice => choice.key === change.field))?.field ?? fields[0]?.key
    if (field) selectField(row, field)
  }
  const saveEdit = async (): Promise<void> => {
    if (!detail || !rowEdit || busy) return
    const result = await edit(detail.data.id, detail.data.revision, rowEdit.line, rowEdit.field, rowEdit.value, reauth)
    if (result) {
      await show(detail.data.id, detail.page)
      setRowEdit(null)
      setNotice(t('editSaved'))
    }
  }
  const pages = detail ? Math.max(1, Math.ceil(detail.data.total / detail.data.page_size)) : 1
  const batches = (ready?.batches ?? []).filter(batch => !batchFilter || batch.status === batchFilter)
  const batchPages = Math.max(1, Math.ceil(batches.length / BATCH_PAGE_SIZE))
  const currentBatchPage = Math.min(batchPage, batchPages)
  const visibleBatches = batches.slice((currentBatchPage - 1) * BATCH_PAGE_SIZE, currentBatchPage * BATCH_PAGE_SIZE)
  const selectedIds = batches.filter(batch => selection.has(batch.id)).map(batch => batch.id)
  const pageSelected = visibleBatches.length > 0 && visibleBatches.every(batch => selection.has(batch.id))
  const selectBatches = (ids: readonly string[], checked: boolean): void => {
    setSelection((current) => {
      const next = new Set(current)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }
  const deleteSelected = async (): Promise<void> => {
    const result = await remove(selectedIds, reauth)
    if (!result) return
    setSelection(new Set())
    setDeleteOpen(false)
    setNotice(t('deletedBatches', { count: result.deleted }))
  }
  const blank = t('blank')

  const downloadProtected = async (): Promise<void> => {
    setExportBusy(true)
    setExportIssue('')
    try {
      const file = await exportProtected(purpose.trim())
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = t('exportFile')
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
      setExportOpen(false)
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setExportIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExportBusy(false)
    }
  }

  return (
    <div className={css.page}>
      <header className={css.head}>
        <div>
          <h1 className={css.title}>{t('title')}</h1>
          <p className={css.note}>{t('subtitle')}</p>
        </div>
        <div className={css.tools}>
          {renderFactorySlot('hr.ui.more', {
            label: t('filesMenu'), trigger: 'button',
            items: [
              { id: 'template', label: t('template') },
              { id: 'sample', label: t('sample') },
              { id: 'export', label: t('exportRoster'), separatorBefore: true },
              ...actor.export_sensitive ? [{ id: 'sensitive', label: t('sensitive') }] : [],
            ],
            onSelect: (id) => {
              if (id === 'template') location.assign(templateAddress())
              else if (id === 'sample') location.assign(sampleAddress())
              else if (id === 'export') location.assign(exportAddress())
              else { setPurpose(''); setExportIssue(''); setExportOpen(true) }
            },
          })}
          <input ref={picker} className={css.hidden} type="file" tabIndex={-1} aria-hidden="true"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { void choose(event.target.files?.[0]) }} />
          <Button variant="primary" disabled={!ready || busy} onClick={() => { picker.current?.click() }}>{busy ? t('uploading') : t('choose')}</Button>
        </div>
      </header>
      {notice ? <p className={css.note} role="status">{notice}</p> : null}
      {ready?.problem && !detail ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
      <ol className={css.steps} aria-label={t('stepsLabel')}>
        {STEPS.map((key, index) => (
          <li key={key} className={css.step}>
            <span className={css.stepNumber} aria-hidden="true">{index + 1}</span>
            <span>{t(key)}</span>
          </li>
        ))}
      </ol>
      {state.status === 'loading' ? <section className={css.list}>{renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 4 })}</section> : null}
      {state.status === 'error' ? (
        <section className={css.list}>
          {renderFactorySlot('hr.ui.state', { kind: 'error', message: state.message, action: { label: t('retry'), onClick: () => { load(reauth) } } })}
        </section>
      ) : null}
      {ready ? (
        <section className={css.list} aria-label={t('batches')}>
          <div className={css.listHead}>
            <h2 className={css.listTitle}>{t('batches')}</h2>
            <select className={css.input} value={batchFilter} aria-label={t('reviewFilter')}
              onChange={(event) => { setBatchFilter(event.target.value); setBatchPage(1); setSelection(new Set()) }}>
              <option value="">{t('allBatches')}</option>
              <option value="pending">{t('statusPending')}</option>
              <option value="approved">{t('statusApproved')}</option>
              <option value="rejected">{t('statusRejected')}</option>
            </select>
          </div>
          {canReview && visibleBatches.length > 0 ? (
            <div className={css.selectionBar}>
              <label className={css.selectionLabel}><input type="checkbox" className={css.check} checked={pageSelected} disabled={busy}
                ref={(input) => { if (input) input.indeterminate = !pageSelected && visibleBatches.some(batch => selection.has(batch.id)) }}
                onChange={(event) => { selectBatches(visibleBatches.map(batch => batch.id), event.target.checked) }} />
              {t('selectPage')}
              </label>
              {selectedIds.length > 0 ? <span className={css.meta}>{t('selectedBatches', { count: selectedIds.length })}</span> : null}
              <Button variant="outline" disabled={busy || !selectedIds.length || selectedIds.length > 400}
                onClick={() => { setDeleteOpen(true) }}>{t('deleteSelected')}</Button>
              {selectedIds.length > 400 ? <span className={css.meta}>{t('deleteLimit')}</span> : null}
            </div>
          ) : null}
          {visibleBatches.length === 0 ? renderFactorySlot('hr.ui.state', batchFilter
            ? { kind: 'empty', message: t('empty'), action: { label: t('allBatches'), onClick: () => { setBatchFilter(''); setBatchPage(1) } } }
            : { kind: 'empty', message: t('empty'), action: { label: t('choose'), onClick: () => { picker.current?.click() } } }) : (
            <ul className={css.batches}>
              {visibleBatches.map(batch => (
                <li key={batch.id} className={css.batchItem}>
                  {canReview ? <input type="checkbox" className={css.check} aria-label={t('selectBatch', { name: batch.filename })}
                    checked={selection.has(batch.id)} disabled={busy}
                    onChange={(event) => { selectBatches([batch.id], event.target.checked) }} /> : null}
                  <button type="button" className={css.row} onClick={() => { setNote(''); void show(batch.id, 1) }}>
                    <div className={css.main}>
                      <span className={css.rowTitle}>{batch.filename}</span>
                      <span className={css.meta}>
                        {batchCounts(batch)} · {t('submittedBy', { name: batch.submitted_by, time: timeFormat.format(new Date(batch.submitted_at)) })}
                        {batch.reviewed_by ? ` · ${t('reviewedBy', { name: batch.reviewed_by })}` : ''}
                      </span>
                    </div>
                    <Tag tone={STATUS[batch.status].tone}>{t(STATUS[batch.status].key)}</Tag>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {batches.length ? <div className={css.pagerRow}>
            {renderFactorySlot('hr.ui.pager', { page: currentBatchPage, pageCount: batchPages, total: batches.length, onPage: setBatchPage })}
          </div> : null}
        </section>
      ) : null}
      {detailError && !detail ? <p className={css.problem} role="alert">{detailError}</p> : null}
      <Modal open={detail !== null && feishuScope === null} onClose={() => { if (!busy) { detailRequest.current++; setRowEdit(null); setDetail(null) } }} title={detail?.data.filename ?? ''} closeLabel={t('close')}
        className={`hr-workbench-dialog ${css.dialog ?? ''}`}>
        {detail ? (
          <div className={css.detail}>
            <div className={css.detailHead}>
              <Tag tone={STATUS[detail.data.status].tone}>{t(STATUS[detail.data.status].key)}</Tag>
              <span className={css.meta}>{batchCounts(detail.data)}</span>
            </div>
            {detailError ? <p className={css.problem} role="alert">{detailError}</p> : null}
            {ready?.problem && !rowEdit ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
            {detail.data.review_note ? <p className={css.meta}>{detail.data.review_note}</p> : null}
            {detail.data.status === 'pending' ? (canReview ? (
              <div className={css.review}>
                {invalidCount > 0 ? <p className={css.problem}>{t(hasValidRows ? 'reviewInvalid' : 'reviewAllInvalid')}</p> : null}
                <input className={css.input} value={note} maxLength={160} placeholder={t('note')} aria-label={t('note')}
                  onChange={(event) => { setNote(event.target.value) }} />
                <div className={css.reviewActions}>
                  <Button variant="outline" disabled={busy || rowEdit !== null} onClick={() => { void decide('rejected') }}>{t('reject')}</Button>
                  <Button variant="primary" disabled={busy || rowEdit !== null || !hasValidRows} onClick={() => { void decide('approved') }}>
                    {t(invalidCount > 0 && hasValidRows ? 'approveValid' : 'approve')}
                  </Button>
                  {canPrepareFeishu && detail.data.counts.create > 0 ? <Button variant="outline" disabled={busy || rowEdit !== null}
                    onClick={() => { void decide('approved', true) }}>{t(invalidCount > 0 ? 'approveValidFeishu' : 'approveFeishu')}</Button> : null}
                </div>
              </div>
            ) : <p className={css.meta}>{t('cannotReview')}</p>) : null}
            {canPrepareFeishu && detail.data.status === 'approved' && (detail.data.feishu_count ?? 0) > 0 ? (
              <div className={css.batchActions}><Button variant="outline"
                onClick={() => { setFeishuScope({ kind: 'batch', id: detail.data.id }) }}>{t('prepareFeishu')}</Button></div>
            ) : null}
            <ul className={css.rows}>
              {detail.data.rows.map((row) => {
                const issues = row.issues ?? []
                const correction = row.action === 'invalid'
                const rowFields = correction
                  ? canReview && detail.data.status === 'pending' ? issues.map(issue => ({ key: issue.field, label: issue.label })) : []
                  : editableFields
                return (
                  <li key={row.line} className={css.changeRow}>
                    <div className={css.changeHead}>
                      {row.name || row.number ? <span className={css.rowTitle}>{[row.name, row.number].filter(Boolean).join(' · ')}</span> : null}
                      <Tag tone={ACTION[row.action].tone}>{t(correction && detail.data.status === 'approved' ? 'actionSkipped' : ACTION[row.action].key)}</Tag>
                      <span className={css.meta}>{t('line', { line: row.line })}</span>
                      {rowFields.length ? <Button size="sm" variant="outline" disabled={busy || rowEdit !== null}
                        onClick={() => { startEdit(row, rowFields) }}>
                        {t(correction ? 'fixRow' : 'editRow')}
                      </Button> : null}
                    </div>
                    {issues.length > 0 ? <ul className={css.issues}>
                      {issues.map(issue => <li key={issue.field}>{t('issue', { label: issue.label, reason: issue.reason })}</li>)}
                    </ul> : null}
                    {rowEdit?.line === row.line ? <form className={css.rowEdit}
                      onSubmit={(event) => { event.preventDefault(); void saveEdit() }}>
                      <label>{t('editField')}
                        <select className={css.input} value={rowEdit.field} disabled={busy}
                          onChange={(event) => { selectField(row, event.target.value) }}>
                          {rowFields.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
                        </select>
                      </label>
                      <label>{t('editValue')}
                        <textarea className={css.input} rows={2} maxLength={1000} value={rowEdit.value} disabled={busy}
                          onChange={(event) => { setRowEdit({ ...rowEdit, value: event.target.value }) }} />
                      </label>
                      <p className={css.meta}>{t('editHint')}</p>
                      {ready?.problem ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
                      <div className={css.reviewActions}>
                        <Button variant="outline" disabled={busy} onClick={() => { setRowEdit(null) }}>{t('cancelRowEdit')}</Button>
                        <Button variant="primary" type="submit" disabled={busy}>{t('saveRowEdit')}</Button>
                      </div>
                    </form> : null}
                    {row.changes.length ? (
                      <dl className={css.changes}>
                        {row.changes.map(change => (
                          <div key={change.label} className={css.change}>
                            <dt>{change.label}</dt>
                            <dd>
                              {row.action === 'update' ? <span className={css.before}>{t('before')} {String(change.before ?? '') || blank} → </span> : null}
                              {String(change.after ?? '') || blank}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    {row.restricted_changes ? <p className={css.meta}>{t('restricted', { count: row.restricted_changes })}</p> : null}
                  </li>
                )
              })}
            </ul>
            {pages > 1 ? (
              <div className={css.pager}>
                <button type="button" className={css.textButton} disabled={detail.page <= 1 || rowEdit !== null} onClick={() => { void show(detail.data.id, detail.page - 1) }}>{t('prev')}</button>
                <span className={css.meta}>{t('page', { page: detail.page, pages })}</span>
                <button type="button" className={css.textButton} disabled={detail.page >= pages || rowEdit !== null} onClick={() => { void show(detail.data.id, detail.page + 1) }}>{t('next')}</button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
      {feishuScope ? <FeishuImportDialog key={feishuScope.id} scope={feishuScope} commands={feishu} t={t}
        renderFactorySlot={renderFactorySlot}
        reauth={reauth} onClose={() => { setFeishuScope(null) }}
        openSync={() => { navigate('sync') }} /> : null}
      <Modal className="hr-workbench-dialog" open={deleteOpen} title={t('confirmDeleteBatches')} closeLabel={t('close')}
        onClose={() => { if (!busy) setDeleteOpen(false) }}>
        <div className={css.detail}>
          <p className={css.note}>{t('deleteBatchesHint', { count: selectedIds.length })}</p>
          {ready?.problem ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
          <div className={css.reviewActions}>
            <Button variant="outline" disabled={busy} onClick={() => { setDeleteOpen(false) }}>{t('cancelExport')}</Button>
            <Button variant="primary" disabled={busy || !selectedIds.length} onClick={() => { void deleteSelected() }}>{t('deleteSelected')}</Button>
          </div>
        </div>
      </Modal>
      <Modal className="hr-workbench-dialog" open={exportOpen} onClose={() => { if (!exportBusy) setExportOpen(false) }} title={t('sensitive')} closeLabel={t('close')}>
        <form className={css.detail} onSubmit={(event) => { event.preventDefault(); void downloadProtected() }}>
          <p className={css.note}>{t('sensitiveHint')}</p>
          <label>{t('purpose')}
            <input className={css.input} value={purpose} required maxLength={160} disabled={exportBusy}
              onChange={(event) => { setPurpose(event.target.value) }} />
          </label>
          {exportIssue ? <p className={css.problem} role="alert">{exportIssue}</p> : null}
          <div className={css.reviewActions}>
            <Button variant="outline" disabled={exportBusy} onClick={() => { setExportOpen(false) }}>{t('cancelExport')}</Button>
            <Button variant="primary" type="submit" disabled={exportBusy || !purpose.trim()}>{t(exportBusy ? 'processing' : 'confirmExport')}</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
