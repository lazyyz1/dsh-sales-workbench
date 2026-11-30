/** The daily agenda, account ledger and secondary workbench summaries. */
import { useEffect, type ReactNode } from 'react'
import {
  Button, IconClockOutlineRegular, IconFolderOpenOutlineRegular, IconGaugeOutlineRegular, IconGlobeOutlineRegular,
  IconListPenOutlineRegular, IconRefreshOutlineRegular, IconUploadOutlineRegular, IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { HomeSnapshot } from './home-source.ts'
import css from './HomePage.module.css'

/** Account-level indicators and the command that refreshes them. */
export interface HomeInjected {
  readonly hooks: { readonly home: HostObservable<HomeSnapshot> }
  readonly load: (reauth: () => void) => void
}

/** One entry of the area grid: where it goes, how it is tinted and the live figure shown on it. */
interface AreaCard {
  readonly page: string
  readonly filter?: string
  readonly icon: ReactNode
  readonly tone: 'blue' | 'teal' | 'amber' | 'violet' | 'rose' | 'slate'
  readonly title: string
  readonly body: string
  readonly metric?: string
  readonly alert?: boolean
}

type HomeProps = PropsRuntime<'hr.page'> & PropsLocale<'hrHome'> & InjectFace<HomeInjected>
  & PropsRenderSlots<'hr.home.agenda' | 'hr.home.widgets'>

/**
 * Present the daily work first, followed by cash and roster administration.
 * @param props - workbench session, navigation, summaries and registered business components.
 * @returns the signed-in home page.
 */
export function HomePage({ t, actor, accounts, epoch, reauth, initialFilter, navigate, useHome, load, renderSlot }: HomeProps): ReactNode {
  const state = useHome(snapshot => snapshot)
  useEffect(() => { load(reauth) }, [epoch, load, reauth])
  const ready = state.status === 'ready' ? state : null
  const areas: readonly AreaCard[] = [
    { page: 'roster', icon: <IconUsersOutlineRegular size={22} />, tone: 'blue', title: t('modRoster'), body: t('modRosterBody'), ...(ready ? { metric: t('metricOnRoll', { count: String(ready.on_roll) }) } : {}) },
    { page: 'imports', icon: <IconUploadOutlineRegular size={22} />, filter: 'pending', tone: 'amber', title: t('modImports'), body: t('modImportsBody'),
      ...(ready ? { metric: t('metricPending', { count: String(ready.pending_imports) }), alert: ready.pending_imports > 0 } : {}) },
    { page: 'cash', icon: <IconGaugeOutlineRegular size={22} />, tone: 'teal', title: t('modCash'), body: t('modCashBody') },
    { page: 'library', icon: <IconFolderOpenOutlineRegular size={22} />, tone: 'violet', title: t('modLibrary'), body: t('modLibraryBody') },
    { page: 'templates', icon: <IconListPenOutlineRegular size={22} />, tone: 'rose', title: t('modTemplates'), body: t('modTemplatesBody') },
    { page: 'cloud', icon: <IconGlobeOutlineRegular size={22} />, tone: 'blue', title: t('modCloud'), body: t('modCloudBody') },
    { page: 'sync', icon: <IconRefreshOutlineRegular size={22} />, tone: 'teal', title: t('modSync'), body: t('modSyncBody'),
      ...(ready?.sync_attention ? { metric: t('metricAttention'), alert: true } : {}) },
    { page: 'activity', icon: <IconClockOutlineRegular size={22} />, tone: 'slate', title: t('modActivity'), body: t('modActivityBody') },
  ]
  return <div className={css.page}>
    {renderSlot('hr.home.agenda', { actor, accounts, epoch, reauth, initialFilter, navigate })}
    {state.status === 'ready' && state.sync_attention ? <div className={css.notice} role="status">
      <span>{state.sync_attention.message || t('syncAttention')}</span>
      <Button variant="outline" size="sm" onClick={() => { navigate('sync') }}>{t('openSync')}</Button>
    </div> : null}
    {renderSlot('hr.home.widgets', { actor, accounts, reauth })}
    <section className={css.areas} aria-label={t('modulesTitle')}>
      <div className={css.areasHead}><h2>{t('modulesTitle')}</h2><span>{t('modulesHint')}</span></div>
      <div className={css.areaGrid}>
        {areas.map(area => <button key={area.page + (area.filter ?? '')} type="button" className={css.area} data-tone={area.tone}
          onClick={() => { navigate(area.page, area.filter) }}>
          <span className={css.areaIcon} aria-hidden="true">{area.icon}</span>
          <span className={css.areaText}>
            <span className={css.areaTitle}>{area.title}</span>
            <span className={css.areaBody}>{area.body}</span>
          </span>
          {area.metric ? <span className={css.areaMetric} data-alert={area.alert ? 'true' : undefined}>{area.metric}</span> : null}
          <span className={css.areaArrow} aria-hidden="true">→</span>
        </button>)}
      </div>
    </section>
    {state.status === 'error' ? <div className={css.notice} role="alert">{state.message}
      <Button variant="outline" size="sm" onClick={() => { load(reauth) }}>{t('retry')}</Button></div> : null}
  </div>
}
