/** Contributes the Employees navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { RosterNav, RosterSectionNav, ROSTER_PAGE } from './RosterNav.tsx'
import { RosterPage, type RosterInjected } from './RosterPage.tsx'
import { createRosterSource } from './roster-source.ts'
import { readArchiveImpact } from './api.ts'
import { createRosterView } from './roster-view.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR roster copy. */
    hrRoster: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrRoster', { en, zh }), 'hr-roster: labels')
  const { source, load, add, edit, archive } = createRosterSource()
  // One view for the panel's lifetime, so leaving the page and coming back keeps filters, page and the open employee.
  const view = createRosterView(), instance = view.create()
  const store: typeof view = { ...view, create: () => instance }
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({
    name: 'hr.nav.top', id: ROSTER_PAGE, order: 10, locale: 'hrRoster',
  }, RosterNav))
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: ROSTER_PAGE, order: 10, locale: 'hrRoster',
  }, RosterSectionNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: ROSTER_PAGE, locale: 'hrRoster', store,
    children: { 'hr.roster.sync': { kind: 'single', scope: 'root' } },
    inject: (): RosterInjected => ({
      hooks: { roster: source },
      load: (reauth: () => void, archived: boolean) => { void load(reauth, archived) },
      add, edit, archive, readArchive: readArchiveImpact,
    }),
  }, RosterPage))
}
