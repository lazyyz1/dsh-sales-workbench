/** The workbench-side preparation and result check for a Feishu roster import. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Modal, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import {
  HrApiError, type FeishuImportRow, type FeishuImportScope, type checkFeishuImport,
  type exportFeishuImport, type readFeishuImport,
} from './api.ts'
import css from './ImportsPage.module.css'

/** Requests used by the Feishu import dialog. */
export interface FeishuImportCommands {
  readonly read: typeof readFeishuImport
  readonly check: typeof checkFeishuImport
  readonly download: typeof exportFeishuImport
}

const status = {
  unchecked: ['feishuUnchecked', 'neutral'],
  new: ['feishuNew', 'info'],
  awaiting_check: ['feishuAwaiting', 'warning'],
  match: ['feishuMatch', 'info'],
  linked: ['feishuLinked', 'success'],
  issue: ['feishuIssue', 'warning'],
} as const satisfies Record<FeishuImportRow['status'], readonly [string, TagTone]>
const reasons = {
  other_source: 'feishuOtherSource', identity: 'feishuIdentity', phone: 'feishuPhone', differences: 'feishuDifferences',
} as const
const fields = {
  mobile: 'feishuMobile', department: 'feishuDepartment', job: 'feishuJob', hire_date: 'feishuHireDate',
  employment_type: 'feishuEmploymentType', email: 'feishuEmail', work_location: 'feishuLocation',
} as const
const pageSize = 15

/**
 * Show the local records, prepare a workbook after a fresh check, and reconcile uploaded records.
 * @param props - candidate scope, commands and the parent page's locale and navigation.
 * @returns the import dialog.
 */
export function FeishuImportDialog({ scope, commands, t, renderFactorySlot, reauth, onClose, openSync }: {
  readonly scope: FeishuImportScope
  readonly commands: FeishuImportCommands
  readonly t: PropsLocale<'hrImports'>['t']
  readonly renderFactorySlot: PropsRenderFactories['renderFactorySlot']
  readonly reauth: () => void
  readonly onClose: () => void
  readonly openSync: () => void
}): ReactNode {
  const picker = useRef<HTMLInputElement>(null)
  const [rows, setRows] = useState<readonly FeishuImportRow[]>([])
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(true)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const { read } = commands

  const report = (error: unknown): void => {
    if (error instanceof HrApiError && error.status === 401) reauth()
    else setProblem(error instanceof HrApiError ? error.message : t('feishuFailed'))
  }
  useEffect(() => {
    let active = true
    void read(scope).then((result) => {
      if (active) setRows(result.rows)
    }, (error: unknown) => {
      if (active) report(error)
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [scope, read])

  const check = async (reconcile: boolean): Promise<void> => {
    setBusy(true)
    setProblem('')
    setNotice('')
    setChecked(false)
    try {
      const result = await commands.check(scope, reconcile)
      setRows(result.rows)
      setSelected(new Set(result.rows.filter(row => row.status === 'new').map(row => row.id)))
      setChecked(true)
    } catch (error) { report(error) }
    finally { setBusy(false) }
  }
  const download = async (file: File | undefined): Promise<void> => {
    if (picker.current) picker.current.value = ''
    if (!file || !selected.size || !checked) return
    setBusy(true)
    setNotice('')
    setProblem('')
    try {
      const targets = rows.filter(row => selected.has(row.id)).map(({ id, revision }) => ({ id, revision }))
      const blob = await commands.download(scope, file, targets)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = t('feishuFile')
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
      setRows(rows.map(row => selected.has(row.id) ? { ...row, status: 'awaiting_check' } : row))
      setSelected(new Set())
      setNotice(t('feishuDownloaded'))
    } catch (error) {
      if (error instanceof HrApiError && error.status === 409) setChecked(false)
      report(error)
    } finally { setBusy(false) }
  }
  const count = Math.max(1, Math.ceil(rows.length / pageSize))
  const current = Math.min(page, count)
  const visible = rows.slice((current - 1) * pageSize, current * pageSize)

  return (
    <Modal open onClose={() => { if (!busy) onClose() }} title={t('feishuTitle')} closeLabel={t('close')} className={`hr-workbench-dialog ${css.dialog ?? ''}`}>
      <div className={css.detail}>
        <p className={css.note}>{t('feishuHint')}</p>
        {problem ? <p className={css.problem} role="alert">{problem}</p> : null}
        {notice ? <p className={css.note} role="status">{notice}</p> : null}
        <div className={css.batchActions}>
          <Button variant="outline" disabled={busy} onClick={() => { void check(false) }}>{t(busy ? 'processing' : 'feishuCheck')}</Button>
          {rows.some(row => row.status === 'awaiting_check' || row.status === 'match') ? (
            <Button variant="outline" disabled={busy} onClick={() => { void check(true) }}>{t('feishuReconcile')}</Button>
          ) : null}
          {checked && rows.some(row => row.status === 'issue') ? (
            <Button variant="outline" disabled={busy} onClick={openSync}>{t('feishuOpenSync')}</Button>
          ) : null}
        </div>
        {visible.length ? (
          <ul className={css.rows}>
            {visible.map((row) => {
              const [label, tone] = status[row.status]
              const selectable = checked && (row.status === 'new' || row.status === 'awaiting_check')
              const differences = row.differences.flatMap((field) => {
                const key = fields[field as keyof typeof fields]
                return key ? [t(key)] : []
              }).join('、')
              return (
                <li key={row.id} className={css.changeRow}>
                  <div className={css.changeHead}>
                    {selectable ? <input type="checkbox" className={css.check}
                      aria-label={t('feishuSelect', { name: row.name, number: row.number })}
                      checked={selected.has(row.id)} disabled={busy}
                      onChange={(event) => {
                        const next = new Set(selected)
                        if (event.target.checked) next.add(row.id)
                        else next.delete(row.id)
                        setSelected(next)
                      }} /> : null}
                    <span className={css.rowTitle}>{row.name} · {row.number}</span>
                    <Tag tone={tone}>{t(label)}</Tag>
                  </div>
                  {row.reason ? <p className={css.meta}>{t(reasons[row.reason], { fields: differences })}</p> : null}
                </li>
              )
            })}
          </ul>
        ) : null}
        {count > 1 ? renderFactorySlot('hr.ui.pager', { page: current, pageCount: count, total: rows.length, onPage: setPage }) : null}
        <div className={css.reviewActions}>
          <input ref={picker} type="file" className={css.hidden} tabIndex={-1} aria-hidden="true" accept=".xlsx"
            onChange={(event) => { void download(event.target.files?.[0]) }} />
          <Button variant="primary" disabled={busy || !checked || !selected.size}
            onClick={() => { picker.current?.click() }}>{t('feishuChooseTemplate', { count: selected.size })}</Button>
        </div>
      </div>
    </Modal>
  )
}
