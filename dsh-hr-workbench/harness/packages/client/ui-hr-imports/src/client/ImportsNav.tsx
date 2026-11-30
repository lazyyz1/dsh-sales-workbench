/** The Bulk import navigation item contributed to the HR shell. */
import type { ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const IMPORTS_PAGE = 'imports'

/**
 * Draw the item and open the import page on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element.
 */
export function ImportsNav({ t, activePage, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.section'> & PropsLocale<'hrImports'>): ReactNode {
  if (activeModule !== 'roster') return null
  return (
    <button type="button" className={itemClassName} aria-current={activePage === IMPORTS_PAGE ? 'page' : undefined} onClick={() => { onSelect(IMPORTS_PAGE) }}>
      {t('nav')}
    </button>
  )
}
