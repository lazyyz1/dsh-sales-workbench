/** A simulated question-and-review flow and its EHR reconciliation records. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { download, post, request, showError, type AssistantReply, type Outbound } from './api.ts'
import type { Common } from './OperationsPage.tsx'
import styles from './operations.module.css'

const EXAMPLES = [
  ['examplePerson', '查工号 TEST-001'], ['exampleCount', '在册人数'],
  ['exampleTasks', '今日待办'], ['exampleEdit', '修改 TEST-001 备注 = 样例：资料已核对'],
] as const

/**
 * Display a local answer or request explicit approval for a proposed change.
 * @param props - copy, permission, session recovery and navigation.
 * @returns the simulated assistant view.
 */
export function Assistant({ t, reauth, canReview, openEmployee }: Common & {
  readonly canReview: boolean
  readonly openEmployee: (id: string) => void
}): ReactNode {
  const [text, setText] = useState('')
  const [reply, setReply] = useState<AssistantReply | null>(null)
  const [outbound, setOutbound] = useState<readonly Outbound[]>([])
  const [comparison, setComparison] = useState<{ id: string; value: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [loadKey, reload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void request<{ items: Outbound[] }>('assistant/outbound', { signal: controller.signal }).then(
      (value) => { setOutbound(value.items) },
      (error) => { if (!controller.signal.aborted) showError(error, t('failure'), reauth, setFailure) },
    )
    return () => { controller.abort() }
  }, [loadKey, t, reauth])

  async function ask(event: FormEvent): Promise<void> {
    event.preventDefault()
    setBusy(true)
    setFailure('')
    setNotice('')
    setReply(null)
    try {
      setReply(await post<AssistantReply>('assistant/ask', { text }))
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  async function confirm(): Promise<void> {
    if (reply?.kind !== 'review') return
    setBusy(true)
    setFailure('')
    try {
      const { status } = await post<{ status: string }>('assistant/confirm', {
        plan: reply.plan, signature: reply.signature, expires: reply.expires,
      })
      setReply(null)
      setNotice(t(status === 'pending' ? 'pendingFile' : 'applied'))
      reload(value => value + 1)
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  async function simulate(row: Outbound, step: 'upload' | 'compare', observed = ''): Promise<void> {
    setBusy(true)
    setFailure('')
    try {
      await post('assistant/outbound/' + row.id + '/simulate', { step, observed })
      setComparison(null)
      reload(value => value + 1)
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }

  return <>
    <section className={styles.card}>
      <h2>{t('assistant')}</h2>
      <p className={styles.muted}>{t('mockHint')}</p>
      <div className={styles.actions}>
        {EXAMPLES.map(([key, question]) => <Button key={key} variant="outline" disabled={busy}
          onClick={() => { setText(question) }}>{t(key)}</Button>)}
      </div>
      <form className={styles.form} onSubmit={(event) => { void ask(event) }}>
        <label>{t('question')}<input value={text} onChange={(event) => { setText(event.target.value) }}
          disabled={busy} required maxLength={280} /></label>
        <div className={styles.actions}><Button type="submit" variant="primary" disabled={busy || !text.trim()}>{t('ask')}</Button></div>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      {failure ? <p role="alert">{failure}</p> : null}
      {reply?.kind === 'answer' ? <div role="status">
        <p>{reply.message}</p>
        <ul className={styles.items}>{reply.items.map((item, index) => <li key={item.title + index}>
          <span>{item.title} · {item.summary}</span>
          {item.id ? <Button variant="outline" onClick={() => { if (item.id) openEmployee(item.id) }}>{t('openEmployee')}</Button> : null}
        </li>)}</ul>
      </div> : null}
      {reply?.kind === 'review' ? <div className={styles.review}>
        <strong>{reply.title} · {reply.label}</strong>
        <div className={styles.columns}>
          <p><span className={styles.muted}>{t('before')}</span>{' '}{reply.before || '—'}</p>
          <p><span className={styles.muted}>{t('after')}</span>{' '}{reply.after || '—'}</p>
        </div>
        <div className={styles.actions}><Button variant="primary" disabled={busy} onClick={() => { void confirm() }}>{t('confirmSave')}</Button>
          <Button variant="outline" disabled={busy} onClick={() => { setReply(null) }}>{t('cancel')}</Button></div>
      </div> : null}
    </section>
    <section className={styles.card}>
      <h2>{t('outbound')}</h2>
      {outbound.length ? <ul className={styles.items}>{outbound.map(row => <li key={row.id}>
        <div><strong>{row.number}</strong> · {row.desired} <span className={styles.muted}>· {t(row.status)}</span></div>
        <div className={styles.actions}>
          <a href={download('assistant/outbound/' + row.id + '/file')}>{t('download')}</a>
          {canReview && row.status === 'pending' ? <Button variant="outline" disabled={busy}
            onClick={() => { void simulate(row, 'upload') }}>{t('simulateUpload')}</Button> : null}
          {canReview && row.status !== 'pending' && row.status !== 'matched' ? <Button variant="outline" disabled={busy}
            onClick={() => { setComparison({ id: row.id, value: '' }) }}>{t('compare')}</Button> : null}
        </div>
        {comparison?.id === row.id ? <form className={styles.form} onSubmit={(event) => {
          event.preventDefault()
          void simulate(row, 'compare', comparison.value)
        }}>
          <label>{t('observed')}<input value={comparison.value} maxLength={120} required
            onChange={(event) => { setComparison({ id: row.id, value: event.target.value }) }} /></label>
          <Button type="submit" variant="primary" disabled={busy}>{t('confirm')}</Button>
        </form> : null}
      </li>)}</ul> : <p className={styles.muted}>{t('noneOutbound')}</p>}
    </section>
  </>
}
