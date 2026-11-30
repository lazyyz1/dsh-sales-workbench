/** The Templates navigation item contributed to the HR shell. */
import type { ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const TEMPLATES_PAGE = 'templates'

/**
 * Draw the item and open the Templates page on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element.
 */
export function TemplatesNav({ t, activePage, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.section'> & PropsLocale<'hrTemplates'>): ReactNode {
  if (activeModule !== 'documents') return null
  return (
    <button type="button" className={itemClassName} aria-current={activePage === TEMPLATES_PAGE ? 'page' : undefined} onClick={() => { onSelect(TEMPLATES_PAGE) }}>
      {t('nav')}
    </button>
  )
}
