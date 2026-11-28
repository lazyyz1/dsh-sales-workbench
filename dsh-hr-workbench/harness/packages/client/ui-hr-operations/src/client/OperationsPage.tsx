/** Switch between the supported HR operations without leaving the workbench. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Pill } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { request, showError } from './api.ts'
import { Assistant } from './Assistant.tsx'
import { MaterialMigration, SimulatedNotices } from './MaterialMigration.tsx'
import { MorningReport } from './MorningReport.tsx'
import styles from './operations.module.css'

type PageProps = PropsLocale<'hrOperations'> & PropsRuntime<'hr.page'>
/** The copy and session recovery shared by this package's views. */
export type Common = Pick<PageProps, 't' | 'reauth'>
const SECTIONS = ['migration', 'morning', 'assistant', 'notices'] as const

/**
 * Render the published HR operations panel.
 * @param props - translated strings, role configuration and navigation.
 * @returns the operations panel.
 */
export function OperationsPage({ t, actor, reauth, epoch, navigate }: PageProps): ReactNode {
  const [section, setSection] = useState<typeof SECTIONS[number]>('migration')
  const [settings, setSettings] = useState<{ simulated: boolean } | null>(null)
  const [failure, setFailure] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setFailure('')
    void request<{ simulated: boolean }>('operations', { signal: controller.signal }).then(setSettings, (error) => {
      if (!controller.signal.aborted) showError(error, t('failure'), reauth, setFailure)
    })
    return () => { controller.abort() }
  }, [epoch, revision, t, reauth])
  const sections = SECTIONS.filter(key => key === 'migration' || (key === 'morning' && actor.manage_access === true)
    || (settings?.simulated === true && (key === 'assistant' || key === 'notices')))
  return <main className={styles.page}>
    <h1>{t('title')}</h1>
    {failure ? <><p role="alert">{failure}</p><Button variant="outline" onClick={() => { setRevision(revision + 1) }}>{t('retry')}</Button></> : null}
    {!settings && !failure ? <p role="status">{t('loading')}</p> : null}
    {settings ? <>
      {sections.length > 1 ? <div className={styles.actions} role="group" aria-label={t('title')}>
        {sections.map(key => <Pill key={key} active={key === section}
          onClick={() => { setSection(key) }}>{t(key)}</Pill>)}
      </div> : null}
      {section === 'morning' && actor.manage_access === true ? <MorningReport t={t} reauth={reauth} /> : null}
      {section === 'migration' ? <MaterialMigration t={t} reauth={reauth} /> : null}
      {settings.simulated && section === 'assistant' ? <Assistant t={t} reauth={reauth} canReview={actor.review_employee_imports === true}
        openEmployee={(id) => { navigate('roster', id) }} /> : null}
      {settings.simulated && section === 'notices' ? <SimulatedNotices t={t} reauth={reauth} /> : null}
    </> : null}
  </main>
}
