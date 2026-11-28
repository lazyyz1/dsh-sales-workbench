/** The Attendance navigation item contributed to the HR shell header. */
import type { ReactNode } from 'react'
import { IconClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'

/** Page id this feature registers in both slots. */
export const ATTENDANCE_PAGE = 'attendance'
/** Page id of the company attendance calendar settings. */
export const CALENDAR_PAGE = 'attendance-calendar'

/**
 * Draw the item for accounts that may read attendance, and open the page on click.
 * @param props - the shell's navigation share and the locale.
 * @returns the item element, or nothing for an account without the permission.
 */
export function AttendanceNav({ t, actor, activeModule, onSelect, itemClassName }: PropsRuntime<'hr.nav.top'> & PropsLocale<'hrAttendance'>): ReactNode {
  if (actor.view_attendance !== true) return null
  return (
    <button type="button" className={itemClassName} aria-current={activeModule === ATTENDANCE_PAGE ? 'page' : undefined}
      onClick={() => { onSelect(ATTENDANCE_PAGE) }}>
      <IconClockOutlineRegular size={20} aria-hidden="true" /><span>{t('nav')}</span>
    </button>
  )
}

/**
 * Show the calendar settings in the management module for attendance managers.
 * @param props - section navigation and locale.
 * @returns the settings tab, or nothing outside the management module.
 */
export function AttendanceCalendarNav({ t, actor, activeModule, activePage, onSelect, itemClassName }:
  PropsRuntime<'hr.nav.section'> & PropsLocale<'hrAttendance'>): ReactNode {
  if (activeModule !== 'settings' || actor.manage_attendance !== true) return null
  return <button type="button" className={itemClassName} aria-current={activePage === CALENDAR_PAGE ? 'page' : undefined}
    onClick={() => { onSelect(CALENDAR_PAGE) }}>{t('calendarSettings')}</button>
}
