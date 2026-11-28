/** Review a source workbook's actual added and changed rows. */
import { useState, type FormEvent, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Common } from './OperationsPage.tsx'
import { amountText, showError, upload, type CashAccount, type Confirmation } from './api.ts'
import styles from './operations.module.css'

interface Values {
  readonly occurred_on: string
  readonly invoice: string
  readonly summary: string
  readonly category: string
  readonly income: number | null
  readonly spent: number | null
  readonly handler: string
  readonly memo: string
  readonly invoice_status: string
}

interface RowChange {
  readonly line: number
  readonly action: 'add' | 'update'
  readonly before: Values | null
  readonly after: Values
}

interface Review extends Confirmation {
  readonly changes: readonly RowChange[]
  readonly unchanged: number
  readonly opening: { readonly before: number; readonly after: number; readonly applied: boolean } | null
  readonly opened_on: { readonly before: string; readonly after: string } | null
}

const fields = [
  ['occurred_on', 'date'], ['invoice', 'invoice'], ['summary', 'summary'], ['category', 'category'],
  ['income', 'incomeColumn'], ['spent', 'spendColumn'], ['handler', 'handler'], ['memo', 'memo'],
  ['invoice_status', 'invoiceColumn'],
] as const
const currency = amountText

const INVOICE_WORDS: Readonly<Record<string, string>> = { issued: '已开票', pending: '待开票', none: '未开票' }

function show(value: string | number | null): string {
  return typeof value === 'number' ? currency(value) : INVOICE_WORDS[value ?? ''] ?? (value || '—')
}

/**
 * Preview an Excel workbook and apply its signed differences after review.
 * @param props - account, localized copy and completion callbacks.
 * @returns the import review dialog.
 */
export function CashImport({ t, reauth, account, close, saved }: Common & {
  readonly account: CashAccount
  readonly close: () => void
  readonly saved: (message: string, id: string) => void
}): ReactNode {
  const [file, setFile] = useState<File | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 15
  const pages = Math.max(1, Math.ceil((review?.changes.length ?? 0) / pageSize))
  const hasChanges = !!(review?.opening?.applied || review?.opened_on || review?.changes.length)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!file) return
    setBusy(true)
    setFailure('')
    try {
      if (review) {
        await upload('cash/import/confirm', file, {
          account_id: account.id, expires: String(review.expires), signature: review.signature,
        })
        saved(t('importedCash'), account.id)
      } else {
        const result = await upload<Review>('cash/import/preview', file, { account_id: account.id })
        setPage(1)
        setReview(result)
      }
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
      if (review) setReview(null)
    } finally {
      setBusy(false)
    }
  }

  return <Modal open title={t('reviewImport')} closeLabel={t('cancel')} description={t('importHelp')}
    className={`hr-workbench-dialog ${styles.cashImportDialog ?? ''}`} onClose={() => { if (!busy) close() }}>
    <form className={styles.form} onSubmit={(event) => { void submit(event) }}>
      <label>{t('selectExcel')}
        <input type="file" accept=".xlsx" disabled={busy} onChange={(event) => {
          setFile(event.target.files?.[0] ?? null)
          setReview(null)
          setFailure('')
        }} />
      </label>
      {review ? <>
        <p role="status">{t('importStats', {
          added: review.changes.filter(row => row.action === 'add').length,
          updated: review.changes.filter(row => row.action === 'update').length,
          unchanged: review.unchanged,
        })}</p>
        {!hasChanges ? <p>{t('nothingToImport')}</p> : null}
        {review.opening?.applied ? <p>{t('opening')} {currency(review.opening.before)} → {currency(review.opening.after)}</p> : null}
        {review.opening && !review.opening.applied ? <p className={styles.warning}>{t('openingIgnored', {
          before: currency(review.opening.before), after: currency(review.opening.after),
        })}</p> : null}
        {review.opened_on ? <p>{t('openedOnChange', review.opened_on)}</p> : null}
        {review.changes.length ? <ul className={styles.items}>{review.changes.slice((page - 1) * pageSize, page * pageSize).map(row => (
          <li key={row.line}>
            <strong>{t(row.action === 'add' ? 'importNew' : 'importUpdated')} · {t('importLine', { line: row.line })} · {row.after.summary}</strong>
            <dl className={styles.importDifference}>
              {fields.filter(([key]) => row.before === null ? Boolean(row.after[key]) : row.before[key] !== row.after[key])
                .map(([key, label]) => <div key={key}>
                  <dt>{t(label)}</dt>
                  <dd>{row.before ? <><span className={styles.muted}>{show(row.before[key])}</span> → </> : null}{show(row.after[key])}</dd>
                </div>)}
            </dl>
          </li>
        ))}</ul> : null}
        {pages > 1 ? <div className={styles.actions}>
          <Button variant="outline" disabled={page <= 1 || busy} onClick={() => { setPage(page - 1) }}>{t('previous')}</Button>
          <span>{t('page', { page, pages })}</span>
          <Button variant="outline" disabled={page >= pages || busy} onClick={() => { setPage(page + 1) }}>{t('next')}</Button>
        </div> : null}
      </> : null}
      {failure ? <p role="alert">{failure}</p> : null}
      <div className={styles.actions}>
        <Button variant="primary" type="submit" disabled={busy || !file || (!!review && !hasChanges)}>
          {t(review ? 'confirmCashImport' : 'preview')}
        </Button>
        <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      </div>
    </form>
  </Modal>
}
