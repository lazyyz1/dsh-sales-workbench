/** Historical imports and isolated reminder delivery. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Common } from './OperationsPage.tsx'
import { request, showError, upload, type MigrationPreview, type Notice } from './api.ts'
import styles from './operations.module.css'

/**
 * Verify a ZIP's employee matches before archiving the original files.
 * @param props - translated strings and session recovery.
 * @returns the migration panel.
 */
export function MaterialMigration({ t, reauth }: Common): ReactNode {
  const [file, setFile] = useState<File | null>(null)
  const [review, setReview] = useState<MigrationPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')

  async function apply(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!file) return
    setBusy(true)
    setNotice('')
    setFailure('')
    try {
      if (review) {
        const result = await upload<{ archived: number; duplicates: number }>('migration/confirm', file, {
          expires: String(review.expires), signature: review.signature,
        })
        setNotice(t('migrationDone', result))
        setReview(null)
        setFile(null)
      } else {
        setReview(await upload<MigrationPreview>('migration/preview', file))
      }
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  return <section className={styles.card}>
    <h2>{t('migration')}</h2>
    <p className={styles.muted}>{t('zipHint')}</p>
    <form className={styles.form} onSubmit={(event) => { void apply(event) }}>
      <label>{t('chooseZip')}<input type="file" accept=".zip" disabled={busy} onChange={(event) => {
        const selected = event.target.files?.[0] ?? null
        setFile(selected)
        setReview(null)
        setNotice('')
        setFailure('')
        event.target.value = ''
      }} /></label>
      {file ? <p>{file.name}</p> : null}
      {review ? <ul className={styles.items}>{review.entries.map(row => <li key={row.employee_id + '/' + row.category + '/' + row.title}>
        <strong>{row.title}</strong>
        <span>{row.name} · {row.number} · {row.category}</span>
        <span className={styles.muted}>{t(row.duplicate ? 'duplicate' : 'ready')}</span>
      </li>)}</ul> : null}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={busy || !file}>{t(review ? 'confirmSave' : 'preview')}</Button>
        {review ? <Button variant="outline" disabled={busy} onClick={() => { setReview(null) }}>{t('cancel')}</Button> : null}
      </div>
    </form>
    {notice ? <p role="status">{notice}</p> : null}
    {failure ? <p role="alert">{failure}</p> : null}
  </section>
}

/**
 * Simulate delivery and display durable receipts for the current account.
 * @param props - translated strings and session recovery.
 * @returns the local reminders view.
 */
export function SimulatedNotices({ t, reauth }: Common): ReactNode {
  const [records, setRecords] = useState<readonly Notice[] | null>(null)
  const [version, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void request<{ items: Notice[] }>('notices', { signal: controller.signal }).then((value) => { setRecords(value.items) }, (error) => {
      if (!controller.signal.aborted) showError(error, t('failure'), reauth, setFailure)
    })
    return () => { controller.abort() }
  }, [version, t, reauth])

  async function invoke(path: string): Promise<void> {
    setBusy(true)
    setFailure('')
    try {
      await request(path, { method: 'POST' })
      refresh(value => value + 1)
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  return <section className={styles.card}>
    <h2>{t('notices')}</h2>
    <p className={styles.muted}>{t('offline')}</p>
    <div className={styles.actions}><Button variant="primary" disabled={busy}
      onClick={() => { void invoke('notices/refresh') }}>{t('refresh')}</Button></div>
    {failure ? <p role="alert">{failure}</p> : null}
    {records === null && !failure ? <p role="status">{t('loading')}</p> : null}
    {records?.length ? <ul className={styles.items}>{records.map(item => <li key={item.id}>
      <span>{item.subject}</span><span className={styles.muted}>{item.created_on}</span>
      {item.delivered_at ? <span>{t('delivered')}</span> : <Button variant="outline" disabled={busy}
        onClick={() => { void invoke('notices/' + item.id + '/simulate') }}>{t('send')}</Button>}
    </li>)}</ul> : records ? <p>{t('noNotices')}</p> : null}
  </section>
}
