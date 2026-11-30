/** Contributes the Bulk import navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { ImportsNav, IMPORTS_PAGE } from './ImportsNav.tsx'
import { ImportsPage, type ImportsInjected } from './ImportsPage.tsx'
import { createImportsSource } from './imports-source.ts'
import { checkFeishuImport, exportFeishuImport, readFeishuImport } from './api.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR bulk import copy. */
    hrImports: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrImports', { en, zh }), 'hr-imports: labels')
  const { source, load, upload, review, edit, open, remove } = createImportsSource()
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: IMPORTS_PAGE, order: 12, locale: 'hrImports',
  }, ImportsNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: IMPORTS_PAGE, locale: 'hrImports',
    inject: (): ImportsInjected => ({
      hooks: { imports: source },
      load: (reauth: () => void) => { void load(reauth) },
      upload, review, edit, open, remove,
      feishu: { read: readFeishuImport, check: checkFeishuImport, download: exportFeishuImport },
    }),
  }, ImportsPage))
}
