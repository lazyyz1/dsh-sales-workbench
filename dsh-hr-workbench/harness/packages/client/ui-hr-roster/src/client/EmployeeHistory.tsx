/** The selected employee's current tasks and recent operations. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, readEmployeeHistory, type EmployeeHistoryData } from './api.ts'
import css from './RosterPage.module.css'

const STEP = 10
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' })

/**
 * Show the scoped history with access to the employee's filtered task list.
 * @param props - employee and session, locale and task navigation.
 * @returns the history view.
 */
export function EmployeeHistory({ id, reauth, t, openTasks }: {
  readonly id: string
  readonly reauth: () => void
  readonly t: PropsLocale<'hrRoster'>['t']
  readonly openTasks?: (() => void) | undefined
}): ReactNode {
  const [data, setData] = useState<EmployeeHistoryData | null>(null)
  const [problem, setProblem] = useState('')
  const [reload, setReload] = useState(0)
  const [limit, setLimit] = useState(STEP)
  useEffect(() => {
    const controller = new AbortController()
    setProblem('')
    void readEmployeeHistory(id, controller.signal).then(setData, (error) => {
      if (controller.signal.aborted) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setProblem(error instanceof Error ? error.message : t('historyFailed'))
    })
    return () => { controller.abort() }
  }, [id, reload, reauth, t])
  const tasks = data?.tasks.filter(task => !task.completed_at).slice(0, STEP)
  const remaining = (data?.events.length ?? 0) - limit
  return (
    <section className={css.documents}>
      <div className={css.documentActions}>
        {openTasks ? <Button variant="outline" onClick={openTasks}>{t('openEmployeeTasks')}</Button> : null}
      </div>
      {problem ? <p className={css.problem} role="alert">{problem}{' '}
        <Button variant="outline" onClick={() => { setReload(value => value + 1) }}>{t('retry')}</Button>
      </p> : null}
      {!data && !problem ? <p className={css.note} role="status">{t('loading')}</p> : null}
      {tasks?.length ? <ul className={css.documentList}>
        {tasks.map(task => <li key={task.id}>
          <span className={css.documentName}>{task.title}</span>
          <span className={css.note}>{task.due_date}</span>
        </li>)}
      </ul> : null}
      {data ? <>
        <h3 className={css.groupTitle}>{t('employeeEvents')}</h3>
        {data.events.length ? <ul className={css.documentList}>
          {data.events.slice(0, limit).map(entry => <li key={entry.id}>
            <span className={css.documentName}>{entry.title}</span>
            <span className={css.note}>{entry.actor_name} · {timeFormat.format(new Date(entry.at))}</span>
          </li>)}
        </ul> : <p className={css.note}>{t('noEmployeeEvents')}</p>}
        {remaining > 0 ? <Button variant="outline" onClick={() => { setLimit(limit + STEP) }}>{t('loadMore', { count: remaining })}</Button> : null}
      </> : null}
    </section>
  )
}
