/** Contributes the Templates navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { TemplatesNav, TEMPLATES_PAGE } from './TemplatesNav.tsx'
import { TemplatesPage, type TemplatesInjected } from './TemplatesPage.tsx'
import { createTemplatesSource } from './templates-source.ts'
import { en, zh } from './locales.ts'
import { downloadTemplateZip } from './api.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR templates copy. */
    hrTemplates: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrTemplates', { en, zh }), 'hr-templates: labels')
  const { source, load, add, replace, versions } = createTemplatesSource()
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: TEMPLATES_PAGE, order: 22, locale: 'hrTemplates',
  }, TemplatesNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: TEMPLATES_PAGE, locale: 'hrTemplates',
    inject: (): TemplatesInjected => ({
      hooks: { templates: source },
      load: (reauth: () => void) => { void load(reauth) },
      add, replace, versions, downloadZip: downloadTemplateZip,
    }),
  }, TemplatesPage))
}
