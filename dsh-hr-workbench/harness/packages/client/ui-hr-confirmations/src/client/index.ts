/** Contributes the review center to the HR shell. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { ConfirmationsNav, type ConfirmationsNavInjected } from './ConfirmationsNav.tsx'
import { CONFIRMATIONS_PAGE, ConfirmationsPage, type ConfirmationsInjected } from './ConfirmationsPage.tsx'
import { createConfirmationsSource } from './source.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR review center copy. */
    hrConfirmations: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrConfirmations', { en, zh }), 'hr-confirmations: labels')
  const { source, load, confirmAll, recheck, dismiss, decide } = createConfirmationsSource()
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({
    name: 'hr.nav.top', id: CONFIRMATIONS_PAGE, order: 30, locale: 'hrConfirmations',
    inject: (): ConfirmationsNavInjected => ({
      hooks: { confirmations: source },
      refresh: (canReviewRoster: boolean) => { void load(() => {}, canReviewRoster) },
    }),
  }, ConfirmationsNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: CONFIRMATIONS_PAGE, locale: 'hrConfirmations',
    inject: (): ConfirmationsInjected => ({
      hooks: { confirmations: source },
      load: (reauth: () => void, canReviewRoster: boolean, page?: number) => { void load(reauth, canReviewRoster, page) },
      confirmAll, recheck, dismiss, decide,
    }),
  }, ConfirmationsPage))
}
