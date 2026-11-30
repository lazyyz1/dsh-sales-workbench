/** The Feishu sync navigation item contributed to the HR shell; hidden where the deployment has nothing to sync. */
import { useEffect, type ReactNode } from 'react'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { SyncAvailability } from './availability.ts'

/** Page id this feature registers in both slots. */
export const SYNC_PAGE = 'sync'

/**
 * Open the shared cloud document catalog.
 * @param props - shell navigation and localized label.
 * @returns the top-level documents entry.
 */
export function CloudNav({ t, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.top'> & PropsLocale<'hrSync'>): ReactNode {
  return <button type="button" className={itemClassName} aria-current={activeModule === 'cloud' ? 'page' : undefined}
    onClick={() => { onSelect('cloud') }}><IconGlobeOutlineRegular size={20} aria-hidden="true" /><span>{t('cloudDocuments')}</span></button>
}

/** What the item needs to know whether to show itself. */
export interface SyncNavInjected {
  readonly hooks: { readonly syncAvailability: HostObservable<SyncAvailability> }
  /** Read the deployment's sync configuration again. */
  readonly check: () => void
}

/**
 * Draw the item and open the sync page on click. While the page is open the item stays, so a link that opened it keeps its place.
 * @param props - the shell's navigation share, the locale and the availability.
 * @returns the item element, or nothing when sync is not configured.
 */
export function SyncNav({ t, activePage, activeModule, onSelect, itemClassName, actor, useSyncAvailability, check }:
PropsRuntime<'hr.nav.section'> & PropsLocale<'hrSync'> & InjectFace<SyncNavInjected>): ReactNode {
  const availability = useSyncAvailability(value => value)
  useEffect(() => { check() }, [actor.id])
  if (activeModule !== 'settings' || (availability === 'absent' && activePage !== SYNC_PAGE)) return null
  return (
    <button type="button" className={itemClassName} aria-current={activePage === SYNC_PAGE ? 'page' : undefined} onClick={() => { onSelect(SYNC_PAGE) }}>
      {t('nav')}
    </button>
  )
}
