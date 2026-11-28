/** Contributes the Activity log navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { ActivityNav, ACTIVITY_PAGE } from './ActivityNav.tsx'
import { ActivityPage, type ActivityInjected } from './ActivityPage.tsx'
import { createActivitySource } from './activity-source.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR activity log copy. */
    hrActivity: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrActivity', { en, zh }), 'hr-activity: labels')
  const { source, load } = createActivitySource()
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: ACTIVITY_PAGE, order: 10, locale: 'hrActivity',
  }, ActivityNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: ACTIVITY_PAGE, locale: 'hrActivity',
    inject: (): ActivityInjected => ({
      hooks: { activity: source },
      load: (query: string, page: number, reauth: () => void) => { void load(query, page, reauth) },
    }),
  }, ActivityPage))
}
