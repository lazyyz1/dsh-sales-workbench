/** The Activity log navigation item contributed to the HR shell. */
import type { ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const ACTIVITY_PAGE = 'activity'

/**
 * Draw the item and open the Activity log on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element.
 */
export function ActivityNav({ t, activePage, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.section'> & PropsLocale<'hrActivity'>): ReactNode {
  if (activeModule !== 'settings') return null
  return (
    <button type="button" className={itemClassName} aria-current={activePage === ACTIVITY_PAGE ? 'page' : undefined} onClick={() => { onSelect(ACTIVITY_PAGE) }}>
      {t('nav')}
    </button>
  )
}
