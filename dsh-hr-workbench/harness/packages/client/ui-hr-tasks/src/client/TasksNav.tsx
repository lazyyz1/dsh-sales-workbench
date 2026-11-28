/** Date range selection shared by daily plans and the complete task list. */
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import css from './TasksPage.module.css'

/**
 * Choose which tasks appear in the home agenda.
 * @param props - current range, localized labels and the selection action.
 * @returns the agenda range controls.
 */
export function TasksNav({ daily, t, select }: PropsLocale<'hrTasks'> & {
  readonly daily: boolean
  readonly select: (daily: boolean) => void
}): ReactNode {
  return <div role="group" className={css.range} aria-label={t('range')}>
    <button type="button" aria-pressed={daily} onClick={() => { select(true) }}>{t('todayTab')}</button>
    <button type="button" aria-pressed={!daily} onClick={() => { select(false) }}>{t('allTasks')}</button>
  </div>
}
