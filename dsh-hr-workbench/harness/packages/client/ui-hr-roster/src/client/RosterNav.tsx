/** The Employees navigation item contributed to the HR shell. */
import type { ReactNode } from 'react'
import { IconUsersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const ROSTER_PAGE = 'roster'

/**
 * Draw the item and open the Employees page on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element.
 */
export function RosterNav({ t, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.top'> & PropsLocale<'hrRoster'>): ReactNode {
  return (
    <button type="button" className={itemClassName} aria-current={activeModule === ROSTER_PAGE ? 'page' : undefined} onClick={() => { onSelect(ROSTER_PAGE) }}>
      <IconUsersOutlineRegular size={20} aria-hidden="true" /><span>{t('nav')}</span>
    </button>
  )
}

/**
 * Draw the employee-list tab among the roster module's pages.
 * @param props - the shell's navigation share and the locale.
 * @returns the tab element, or nothing outside the roster module.
 */
export function RosterSectionNav({ t, activePage, activeModule, onSelect, itemClassName }:
PropsRuntime<'hr.nav.section'> & PropsLocale<'hrRoster'>): ReactNode {
  if (activeModule !== ROSTER_PAGE) return null
  return (
    <button type="button" className={itemClassName} aria-current={activePage === ROSTER_PAGE ? 'page' : undefined} onClick={() => { onSelect(ROSTER_PAGE) }}>
      {t('listNav')}
    </button>
  )
}
