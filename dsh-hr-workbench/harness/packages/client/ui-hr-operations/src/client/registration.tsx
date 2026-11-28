/** Register the HR operations page with the workbench shell. */
import type { Context } from '@deepseek-ai/cordis'
import { IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { en, zh } from './locales.ts'
import { MorningReportAtHome } from './MorningReportAtHome.tsx'
import { OperationsPage } from './OperationsPage.tsx'
import { PettyCash } from './PettyCash.tsx'
import styles from './operations.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR operations strings. */
    hrOperations: keyof typeof en
  }
}

const PAGE = 'operations'
const CASH_PAGE = 'cash'

function CashNav({ t, activeModule, onSelect, itemClassName }: PropsLocale<'hrOperations'> & PropsRuntime<'hr.nav.top'>) {
  return <button type="button" className={itemClassName} aria-current={activeModule === CASH_PAGE ? 'page' : undefined}
    onClick={() => { onSelect(CASH_PAGE) }}><IconGaugeOutlineRegular size={20} aria-hidden="true" /><span>{t('cash')}</span></button>
}

function ToolsNav({ t, activePage, activeModule, onSelect, itemClassName }: PropsLocale<'hrOperations'> & PropsRuntime<'hr.nav.section'>) {
  if (activeModule !== 'settings') return null
  return <button type="button" className={itemClassName} aria-current={activePage === PAGE ? 'page' : undefined}
    onClick={() => { onSelect(PAGE) }}>{t('title')}</button>
}

function CashPage({ t, actor, accounts, reauth }: PropsLocale<'hrOperations'> & PropsRuntime<'hr.page'>) {
  return <main className={styles.page}>
    <h1>{t('cash')}</h1>
    <PettyCash t={t} owner={actor.id} canCreate={actor.review_employee_imports === true} accounts={accounts} reauth={reauth} />
  </main>
}

function CashAtHome({ t, actor, accounts, reauth }: PropsLocale<'hrOperations'> & PropsRuntime<'hr.home.widgets'>) {
  return <PettyCash t={t} owner={actor.id} canCreate={actor.review_employee_imports === true} accounts={accounts} reauth={reauth}
    hideWhenEmpty />
}

function ReportAtHome({ t, actor, reauth }: PropsLocale<'hrOperations'> & PropsRuntime<'hr.home.widgets'>) {
  return actor.manage_access === true ? <MorningReportAtHome key={actor.id} t={t} reauth={reauth} /> : null
}

/** Services used by the operations registration. */
export const inject = ['slots', 'locale']

/**
 * Attach navigation and the page for the lifetime of the shell.
 * @param ctx - client Cordis context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrOperations', { en, zh }), 'hr-operations: labels')
  ctx.slots.inject('hr.nav.top', () => ctx.slots.register({ name: 'hr.nav.top', id: CASH_PAGE, order: 30, locale: 'hrOperations' }, CashNav))
  ctx.slots.inject('hr.nav.section', () => ctx.slots.register({ name: 'hr.nav.section', id: PAGE, order: 30, locale: 'hrOperations' }, ToolsNav))
  ctx.slots.inject('hr.page', () => ctx.slots.register({ name: 'hr.page', key: CASH_PAGE, locale: 'hrOperations' }, CashPage))
  ctx.slots.inject('hr.page', () => ctx.slots.register({ name: 'hr.page', key: PAGE, locale: 'hrOperations' }, OperationsPage))
  ctx.slots.inject('hr.home.widgets', () => ctx.slots.register({
    name: 'hr.home.widgets', id: 'cash', order: 10, locale: 'hrOperations',
  }, CashAtHome))
  ctx.slots.inject('hr.home.widgets', () => ctx.slots.register({
    name: 'hr.home.widgets', id: 'morning-report', order: 20, locale: 'hrOperations',
  }, ReportAtHome))
}
