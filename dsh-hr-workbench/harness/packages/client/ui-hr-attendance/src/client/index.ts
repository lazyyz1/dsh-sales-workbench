/** Contributes the Attendance header item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { AttendanceCalendarPage } from './AttendanceCalendarPage.tsx'
import { AttendanceNav, AttendanceCalendarNav, ATTENDANCE_PAGE, CALENDAR_PAGE } from './AttendanceNav.tsx'
import { AttendancePage } from './AttendancePage.tsx'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR attendance copy. */
    hrAttendance: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrAttendance', { en, zh }), 'hr-attendance: labels')
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({
    name: 'hr.nav.top', id: ATTENDANCE_PAGE, order: 15, locale: 'hrAttendance',
  }, AttendanceNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: ATTENDANCE_PAGE, locale: 'hrAttendance',
  }, AttendancePage))
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({
    name: 'hr.nav.section', id: CALENDAR_PAGE, order: 25, locale: 'hrAttendance',
  }, AttendanceCalendarNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({
    name: 'hr.page', key: CALENDAR_PAGE, locale: 'hrAttendance',
  }, AttendanceCalendarPage))
}
