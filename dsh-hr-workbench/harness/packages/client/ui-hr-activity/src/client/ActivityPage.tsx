/** The Activity log page: search, then every recorded operation by day, one server page at a time. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { AuditEntry } from './api.ts'
import type { ActivitySnapshot } from './activity-source.ts'
import { activityText } from './labels.ts'
import css from './ActivityPage.module.css'

/** Data and commands injected into the page. */
export interface ActivityInjected {
  readonly hooks: { readonly activity: HostObservable<ActivitySnapshot> }
  /** Read one page of the history filtered by `query`; `reauth` is the shell's session check for a 401. */
  readonly load: (query: string, page: number, reauth: () => void) => void
}

type ActivityPageProps = PropsRuntime<'hr.page'> & PropsLocale<'hrActivity'> & InjectFace<ActivityInjected> & PropsRenderFactories

// The service stores times in UTC and the workbench shows them in Singapore time, like its other pages.
const ZONE = 'Asia/Singapore'
const dayKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: ZONE })
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: ZONE })

/** Entries in order, split where the Singapore date changes. */
function byDay(entries: readonly AuditEntry[]): readonly (readonly [string, readonly AuditEntry[]])[] {
  const days: [string, AuditEntry[]][] = []
  for (const entry of entries) {
    const day = dayKey.format(new Date(entry.at))
    const last = days.at(-1)
    if (last?.[0] === day) last[1].push(entry)
    else days.push([day, [entry]])
  }
  return days
}

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, and the injected source.
 * @returns the page element.
 */
export function ActivityPage({ t, epoch, reauth, useActivity, load, renderFactorySlot }: ActivityPageProps): ReactNode {
  const state = useActivity(snapshot => snapshot)
  const [query, setQuery] = useState(state.status === 'loading' ? '' : state.query)
  const shownQuery = state.status === 'loading' ? '' : state.query
  const shownPage = state.status === 'loading' ? 1 : state.page
  useEffect(() => { load(shownQuery, shownPage, reauth) }, [epoch])
  const search = (event: FormEvent): void => { event.preventDefault(); load(query.trim(), 1, reauth) }
  const clear = (): void => { setQuery(''); load('', 1, reauth) }
  const today = dayKey.format(new Date())
  const yesterday = dayKey.format(new Date(Date.now() - 86_400_000))
  const dayLabel = (day: string): string => day === today ? t('today') : day === yesterday ? t('yesterday') : day
  return (
    <div className={css.page}>
      <header className={css.heading}>
        <h1 className={css.title}>{t('title')}</h1>
        <p className={css.note}>{t('subtitle')}</p>
      </header>
      <section className={css.list} aria-label={t('title')} aria-busy={state.status === 'ready' && state.busy}>
        <form className={css.filters} onSubmit={search} role="search">
          <input className={css.search} type="search" value={query} placeholder={t('search')} aria-label={t('search')} maxLength={150}
            onChange={(event) => {
              setQuery(event.target.value)
              if (!event.target.value && shownQuery) load('', 1, reauth)
            }} />
          <Button variant="outline" type="submit">{t('searchButton')}</Button>
        </form>
        {state.status === 'loading' ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 6 }) : null}
        {state.status === 'error' ? renderFactorySlot('hr.ui.state', {
          kind: 'error', message: state.message, action: { label: t('retry'), onClick: () => { load(state.query, state.page, reauth) } },
        }) : null}
        {state.status === 'ready' ? (state.data.items.length === 0
          ? renderFactorySlot('hr.ui.state', state.query
            ? { kind: 'empty', message: t('empty'), action: { label: t('clear'), onClick: clear } }
            : { kind: 'empty', message: t('emptyAll') })
          : (
            <div className={css.days} data-busy={state.busy ? 'true' : undefined}>
              {byDay(state.data.items).map(([day, entries]) => (
                <section key={day} aria-label={dayLabel(day)}>
                  <h2 className={css.day}>{dayLabel(day)}</h2>
                  <ul className={css.rows}>
                    {entries.map((entry) => {
                      const { heading, title, fields } = activityText(entry, t)
                      return (
                        <li key={entry.id} className={css.row}>
                          <span className={css.time}>{clock.format(new Date(entry.at))}</span>
                          <div className={css.body}>
                            <div className={css.head}>
                              <Tag tone="outline">{heading}</Tag>
                              {title ? <span className={css.rowTitle}>{title}</span> : null}
                              <span className={css.meta}>{entry.actor_name}</span>
                            </div>
                            {fields.length ? (
                              <dl className={css.details}>
                                {fields.map(({ key, label, text }) => (
                                  <div key={key} className={css.detail}><dt>{label}</dt><dd>{text}</dd></div>
                                ))}
                              </dl>
                            ) : null}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )) : null}
        {state.status === 'ready' && state.data.total ? (
          <div className={css.pagerRow}>
            {renderFactorySlot('hr.ui.pager', {
              page: state.data.page, pageCount: Math.max(1, Math.ceil(state.data.total / state.data.page_size)), total: state.data.total,
              onPage: (page) => { load(state.query, page, reauth) },
            })}
          </div>
        ) : null}
      </section>
    </div>
  )
}
