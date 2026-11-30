/** Employees who lack an active document in a category their status requires, as configured for the morning report. */
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, readMaterialGaps, type MaterialGapsResult } from './api.ts'
import css from './LibraryPage.module.css'

type Props = PropsLocale<'hrLibrary'> & Pick<PropsRenderFactories, 'renderFactorySlot'> & {
  readonly reauth: () => void
  readonly onBack: () => void
  readonly openEmployee: (id: string) => void
}

const PAGE_SIZE = 10

/**
 * Draw the rules and full-scope counts alongside the current employee page.
 * @param props - copy, shell factories and navigation.
 * @returns the list.
 */
export function MaterialGaps({ t, reauth, onBack, openEmployee, renderFactorySlot }: Props): ReactNode {
  const [result, setResult] = useState<MaterialGapsResult | null>(null)
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [page, setPage] = useState(1)
  const headingId = useId()
  useEffect(() => {
    let current = true
    readMaterialGaps().then((value) => { if (current) { setResult(value); setFailure('') } }, (error: unknown) => {
      if (!current) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setFailure(error instanceof Error ? error.message : String(error))
    })
    return () => { current = false }
  }, [attempt, reauth])

  const total = result?.employees.length ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const visible = result?.employees.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE) ?? []
  const counts = Object.entries(result?.categories ?? {})

  return <section className={css.gapsPage} aria-labelledby={headingId}>
    <header className={css.gapsHeading}>
      <h1 id={headingId} className={css.title}>{t('gapsTitle')}</h1>
      <Button variant="outline" icon={<IconChevronLeftOutlineRegular size={16} aria-hidden="true" />} onClick={onBack}>
        {t('gapsBack')}
      </Button>
    </header>
    {failure ? renderFactorySlot('hr.ui.state', { kind: 'error', message: failure, action: {
      label: t('retry'), onClick: () => { setFailure(''); setAttempt(value => value + 1) },
    } }) : null}
    {!result && !failure ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 5 }) : null}
    {result && !result.configured ? <section className={css.list}>
      {renderFactorySlot('hr.ui.state', { kind: 'empty', message: t('gapsUnconfigured') })}
    </section> : null}
    {result?.configured ? <>
      {counts.length ? <ul className={css.gapsCounts} aria-label={t('gapsSummary')}>
        {counts.map(([category, count]) => <li className={css.gapsCount} key={category}>
          <span>{category}</span>
          <span className={css.gapsCountValue}><strong>{count}</strong> {t('gapsPeople')}</span>
        </li>)}
      </ul> : null}
      <section className={css.gapsRules} aria-label={t('gapsRules')}>
        <h2 className={css.gapsLabel}>{t('gapsRules')}</h2>
        <dl>{Object.entries(result.rules).map(([status, categories]) => <div key={status}>
          <dt className={css.gapsStatus}>{status}</dt>
          <dd>{categories.join('、')}</dd>
        </div>)}</dl>
      </section>
      <section className={css.list} aria-label={t('gapsList')}>
        <h2 className={css.gapsListHeading}>{t('gapsList')}</h2>
        {total ? <>
          <table className={css.gapsTable} role="table" aria-label={t('gapsList')}>
            <thead role="rowgroup"><tr role="row">
              <th scope="col" role="columnheader">{t('gapsEmployee')}</th>
              <th scope="col" role="columnheader">{t('gapsStatus')}</th>
              <th scope="col" role="columnheader">{t('gapsMissing')}</th>
              <th scope="col" role="columnheader" aria-label={t('gapsOpen')} />
            </tr></thead>
            <tbody role="rowgroup">{visible.map(item => <tr key={item.employee_id} role="row">
              <th scope="row" role="rowheader" className={css.gapsEmployee}>
                {item.name}<small>{[item.number, item.department].filter(Boolean).join(' · ')}</small>
              </th>
              <td role="cell"><span className={css.gapsStatus}>{item.status}</span></td>
              <td role="cell"><ul className={css.gapsMissing}>{item.missing.map(category => <li key={category}>{category}</li>)}</ul></td>
              <td role="cell" className={css.gapsOpen}>
                <Button size="sm" variant="outline" onClick={() => { openEmployee(item.employee_id) }}>{t('gapsOpen')}</Button>
              </td>
            </tr>)}</tbody>
          </table>
          <div className={css.pagerRow}>
            {renderFactorySlot('hr.ui.pager', { page: currentPage, pageCount, total, onPage: setPage })}
          </div>
        </> : renderFactorySlot('hr.ui.state', { kind: 'empty', message: t('gapsNone') })}
      </section>
    </> : null}
  </section>
}
