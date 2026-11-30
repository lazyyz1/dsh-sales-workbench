/** The Library navigation item contributed to the HR shell. */
import type { ReactNode } from 'react'
import { IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const LIBRARY_PAGE = 'library'

/** The header module that groups the library and templates. */
const DOCUMENTS_MODULE = 'documents'

/**
 * Draw the item and open the Library page on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element.
 */
export function LibraryNav({ t, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.top'> & PropsLocale<'hrLibrary'>): ReactNode {
  return (
    <button type="button" className={itemClassName} aria-current={activeModule === DOCUMENTS_MODULE ? 'page' : undefined} onClick={() => { onSelect(LIBRARY_PAGE) }}>
      <IconFolderOpenOutlineRegular size={20} aria-hidden="true" /><span>{t('module')}</span>
    </button>
  )
}

/**
 * Draw the Library tab among the documents module's pages.
 * @param props - the shell's navigation share and the locale.
 * @returns the tab element, or nothing outside the documents module.
 */
export function LibrarySectionNav({ t, activePage, activeModule, onSelect, itemClassName }:
PropsRuntime<'hr.nav.section'> & PropsLocale<'hrLibrary'>): ReactNode {
  if (activeModule !== DOCUMENTS_MODULE) return null
  return (
    <button type="button" className={itemClassName} aria-current={activePage === LIBRARY_PAGE ? 'page' : undefined} onClick={() => { onSelect(LIBRARY_PAGE) }}>
      {t('nav')}
    </button>
  )
}
