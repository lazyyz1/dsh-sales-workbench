/** The Home navigation item contributed to the HR shell. */
import type { ReactNode } from 'react'
import { IconChecklistOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const HOME_PAGE = 'home'

/**
 * Draw the item and open the Home page on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element.
 */
export function HomeNav({ t, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.top'> & PropsLocale<'hrHome'>): ReactNode {
  return (
    <button type="button" className={itemClassName} aria-current={activeModule === HOME_PAGE ? 'page' : undefined} onClick={() => { onSelect(HOME_PAGE) }}>
      <IconChecklistOutlineRegular size={20} aria-hidden="true" /><span>{t('nav')}</span>
    </button>
  )
}
