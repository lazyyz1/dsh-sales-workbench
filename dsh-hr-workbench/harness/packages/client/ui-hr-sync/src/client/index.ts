/** Contributes the Feishu sync navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { CloudNav, SyncNav, SYNC_PAGE, type SyncNavInjected } from './SyncNav.tsx'
import { CloudDocuments } from './CloudDocuments.tsx'
import { RosterSync } from './RosterSync.tsx'
import { createSyncAvailability } from './availability.ts'
import { decideFieldReview, readFieldReviews } from './api.ts'
import { SyncPage, type SyncInjected } from './SyncPage.tsx'
import { createSyncSource } from './sync-source.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR Feishu sync copy. */
    hrSync: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrSync', { en, zh }), 'hr-sync: labels')
  const { source, load, page, save, read, open, confirm, cancel, remove, correct } = createSyncSource()
  const availability = createSyncAvailability()
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({
    name: 'hr.nav.top', id: 'cloud', order: 25, locale: 'hrSync',
  }, CloudNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: 'cloud', locale: 'hrSync',
  }, CloudDocuments))
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: SYNC_PAGE, order: 20, locale: 'hrSync',
    inject: (): SyncNavInjected => ({
      hooks: { syncAvailability: availability.source },
      check: () => { void availability.check() },
    }),
  }, SyncNav))
  ctx.slots.inject('hr.roster.sync', () => ctx.slots.register({
    name: 'hr.roster.sync', locale: 'hrSync',
  }, RosterSync))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: SYNC_PAGE, locale: 'hrSync',
    inject: (): SyncInjected => ({
      hooks: { sync: source },
      load: (reauth: () => void) => { void load(reauth) },
      page: (number: number, reauth: () => void) => { void page(number, reauth) },
      save, read, open, confirm, cancel, remove, correct, readReviews: readFieldReviews, decideReview: decideFieldReview,
    }),
  }, SyncPage))
}
