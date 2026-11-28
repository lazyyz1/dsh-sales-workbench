/** Render the workbench preview from the Feishu card and its summary counts. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { OperationError, request, showError } from './api.ts'
import type { Common } from './OperationsPage.tsx'
import styles from './MorningReport.module.css'

interface CardAction {
  readonly text: { readonly content: string }
  readonly url: string
}

interface CardElement {
  readonly tag: string
  readonly text?: { readonly content: string }
  readonly actions?: readonly CardAction[]
  readonly elements?: readonly { readonly content: string }[]
}

interface Preview {
  readonly summary?: Readonly<Record<string, number>>
  readonly card: {
    readonly header: { readonly title: { readonly content: string } }
    readonly elements: readonly CardElement[]
  }
}

interface PreviewSection {
  readonly title: string
  readonly lines: readonly string[]
  readonly actions: CardAction[]
}

const METRICS = [
  ['overdue', 'morningMetricOverdue'],
  ['today', 'morningMetricToday'],
  ['attendance_missing', 'morningMetricAttendance'],
  ['sync', 'morningMetricSync'],
] as const

function sectionContent(elements: Preview['card']['elements']) {
  const sections: PreviewSection[] = []
  const notes: string[] = []
  for (const element of elements) {
    if (element.tag === 'div' && element.text) {
      const [heading = '', ...lines] = element.text.content.split('\n')
      sections.push({ title: heading.replace(/^【(.+)】$/u, '$1'), lines, actions: [] })
    } else if (element.tag === 'action' && element.actions) {
      sections.at(-1)?.actions.push(...element.actions)
    } else if (element.tag === 'note' && element.elements) {
      notes.push(...element.elements.map(item => item.content))
    }
  }
  return { sections, notes }
}

/**
 * Load and show today's report independently of Feishu delivery availability.
 * @param props - localized labels and session recovery.
 * @returns the preview panel.
 */
export function MorningReportPreview({ t, reauth }: Common): ReactNode {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [failure, setFailure] = useState('')
  const [pending, setPending] = useState(true)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function load(): Promise<void> {
      try {
        const report = await request<Preview>('morning-report/preview', { signal: controller.signal })
        if (!controller.signal.aborted) setPreview(report)
      } catch (error) {
        if (!controller.signal.aborted) {
          if (error instanceof OperationError && (error.status === 401 || error.status === 403)) setPreview(null)
          showError(error, t('failure'), reauth, setFailure)
        }
      } finally {
        if (!controller.signal.aborted) setPending(false)
      }
    }
    setFailure('')
    setPending(true)
    void load()
    return () => { controller.abort() }
  }, [revision, reauth, t])

  const content = preview ? sectionContent(preview.card.elements) : null
  const summary = preview?.summary
  return <section className={styles.preview} aria-label={t('morningPreviewTitle')}>
    <header className={styles.previewHeader}>
      <div className={styles.previewHeading}>
        <h3>{t('morningPreviewTitle')}</h3>
        {preview ? <p>{preview.card.header.title.content}</p> : null}
      </div>
      <Button variant="outline" size="sm" aria-disabled={pending} onClick={() => {
        if (!pending) setRevision(current => current + 1)
      }}>
        {t(pending && preview ? 'morningPreviewLoading' : 'morningRefreshPreview')}
      </Button>
    </header>
    {failure ? <p className={styles.previewFailure} role="alert">{failure}</p> : null}
    {pending ? <span className={styles.previewStatus} data-refresh={preview !== null} role="status">{t('morningPreviewLoading')}</span> : null}
    {summary ? <dl className={styles.metrics}>
      {METRICS.map(([key, label]) => <div key={key} data-attention={key === 'overdue' && (summary[key] ?? 0) > 0}>
        <dt>{t(label)}</dt>
        <dd>{summary[key] ?? '—'}</dd>
      </div>)}
    </dl> : null}
    {content ? <>
      <div className={styles.sections}>
        {content.sections.map(section => <section className={styles.reportSection} key={section.title}>
          <h4>{section.title}</h4>
          <ul className={styles.reportLines} role="list">
            {section.lines.map((line, index) => <li key={`${index}:${line}`}>{line}</li>)}
          </ul>
          {section.actions.length ? <div className={styles.reportLinks}>
            {section.actions.map(action => <a key={action.url} href={action.url} target="_blank" rel="noreferrer">
              {action.text.content}
            </a>)}
          </div> : null}
        </section>)}
      </div>
      {content.notes.length ? <footer className={styles.previewFooter}>{content.notes.join(' ')}</footer> : null}
    </> : null}
  </section>
}
