/** Shows the Feishu roster source and opens its existing sync workflow from the employee list. */
import type { ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { SYNC_PAGE } from './SyncNav.tsx'
import css from './RosterSync.module.css'

const CONNECTION_COPY = {
  loading: 'rosterConnectionLoading',
  configured: 'rosterConnectionConfigured',
  notConfigured: 'rosterConnectionNotConfigured',
  unavailable: 'rosterConnectionUnavailable',
} as const

const timeFormat = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore',
})

/**
 * Display the configured source and the latest confirmed sync, with a link to the sync page.
 * @param props - connection data, the sync timestamp, navigation and localized copy.
 * @returns the employee list's sync controls.
 */
export function RosterSync({ connection, lastSyncedAt, navigate, t }:
PropsRuntime<'hr.roster.sync'> & PropsLocale<'hrSync'>): ReactNode {
  return (
    <div className={css.summary}>
      <Button variant="outline" onClick={() => { navigate(SYNC_PAGE) }}>{t('nav')}</Button>
      <div className={css.status} role="status">
        <Tag tone={connection === 'configured' ? 'info' : 'neutral'}>{t(CONNECTION_COPY[connection])}</Tag>
        {lastSyncedAt ? (
          <span>{t('rosterLastSync')} <time dateTime={lastSyncedAt}>{timeFormat.format(new Date(lastSyncedAt))}</time></span>
        ) : connection === 'configured' || connection === 'notConfigured' ? <span>{t('rosterNoSync')}</span> : null}
      </div>
    </div>
  )
}
