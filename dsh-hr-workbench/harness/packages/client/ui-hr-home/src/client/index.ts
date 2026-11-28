/** Contributes the Home navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { HomeNav, HOME_PAGE } from './HomeNav.tsx'
import { HomePage, type HomeInjected } from './HomePage.tsx'
import { createHomeSource } from './home-source.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR home copy. */
    hrHome: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrHome', { en, zh }), 'hr-home: labels')
  const { source, load } = createHomeSource()
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({
    name: 'hr.nav.top', id: HOME_PAGE, order: 0, locale: 'hrHome',
  }, HomeNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: HOME_PAGE, locale: 'hrHome',
    children: { 'hr.home.agenda': { kind: 'single', scope: 'root' }, 'hr.home.widgets': { kind: 'list', scope: 'root' } },
    inject: (): HomeInjected => ({
      hooks: { home: source },
      load: (reauth: () => void) => { void load(reauth) },
    }),
  }, HomePage))
}
