/** Contributes the Library navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { LibraryNav, LibrarySectionNav, LIBRARY_PAGE } from './LibraryNav.tsx'
import { LibraryPage, type LibraryInjected } from './LibraryPage.tsx'
import { createLibrarySource } from './library-source.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR library copy. */
    hrLibrary: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrLibrary', { en, zh }), 'hr-library: labels')
  const { source, load } = createLibrarySource()
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({
    name: 'hr.nav.top', id: LIBRARY_PAGE, order: 20, locale: 'hrLibrary',
  }, LibraryNav))
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: LIBRARY_PAGE, order: 20, locale: 'hrLibrary',
  }, LibrarySectionNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: LIBRARY_PAGE, locale: 'hrLibrary',
    inject: (): LibraryInjected => ({
      hooks: { library: source },
      load: (query, reauth) => { void load(query, reauth) },
    }),
  }, LibraryPage))
}
