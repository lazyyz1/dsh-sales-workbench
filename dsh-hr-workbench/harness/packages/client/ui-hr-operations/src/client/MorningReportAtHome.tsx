/** Collapsible morning report preview alongside the home ledger. */
import { useId, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { MorningReportPreview } from './MorningReportPreview.tsx'
import type { Common } from './OperationsPage.tsx'
import styles from './operations.module.css'

/**
 * Fetch the preview only while the home panel is open.
 * @param props - localized copy and session recovery.
 * @returns the home widget.
 */
export function MorningReportAtHome({ t, reauth }: Common): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  return <section className={styles.card} aria-label={t('morning')}>
    <header className={styles.reportHomeHeader}>
      <h2>{t('morning')}</h2>
      <Button variant="outline" aria-expanded={expanded} aria-controls={contentId} onClick={() => { setExpanded(current => !current) }}>
        {t(expanded ? 'morningCollapse' : 'morningExpand')}
      </Button>
    </header>
    <div id={contentId} hidden={!expanded}>
      {expanded ? <MorningReportPreview t={t} reauth={reauth} /> : null}
    </div>
  </section>
}
