/** Registers the HR workbench main panel and its sidebar entry; feature plugins fill the slots it declares. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import './slot-contract.ts'
import { FeishuReauthorization, HrShellPage, type HrShellInjected } from './HrShellPage.tsx'
import { createSessionSource } from './session-source.ts'
import { HrPanelIcon } from './HrPanelIcon.tsx'
import { HrListState, HrMoreMenu, HrPager } from './kit.tsx'
import { HrDocumentPreview } from './HrDocumentPreview.tsx'
import { createHrShellStore } from './nav-store.ts'
import { en, zh } from './locales.ts'
import { HrReviewCardSlot, HrReviewTail } from './HrReviewTail.tsx'
import { bindHrReviews, createHrReviewStore } from './review-store.ts'
import { registerArchivedSessionRemoval } from './ArchivedSessionRemoval.tsx'
import { restoreCloudBatchLanding } from './api.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR shell copy. */
    hrShell: keyof typeof en
  }
}

const PANEL_ID = 'hr-workbench' as MainPanelId

function initialPage(params: URLSearchParams): { page: string; filter: string } | undefined {
  const employee = params.get('employee') ?? ''
  const id = /^[a-f0-9]{32}$/.test(employee) ? employee : ''
  const library = params.get('library')
  if (library === 'active' || library === 'archived') {
    return { page: 'library', filter: [library, params.get('scope') === 'office' ? 'office' : 'employee', id].join(':') }
  }
  const tasks = params.get('tasks') ?? ''
  if (tasks === 'all' || /^[a-f0-9]{32}$/.test(tasks)) return { page: 'home', filter: tasks }
  if (id) return { page: 'roster', filter: id }
  const cloud = params.get('cloud') ?? ''
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(cloud)) {
    const batch = params.get('cloudBatch') ?? ''
    return { page: 'cloud', filter: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(batch) ? `${cloud}:${batch}` : cloud }
  }
  if (params.get('confirmations') === '1') return { page: 'confirmations', filter: '' }
  if (params.get('attendance') === 'week') return { page: 'attendance', filter: 'week' }
  if (params.get('materials') === 'gaps') return { page: 'library', filter: 'gaps' }
  if (params.get('cash') === '1') return { page: 'cash', filter: '' }
  if (params.get('templates') === '1') {
    const template = params.get('recognize') ?? ''
    if (/^[A-Za-z0-9_-]{1,120}$/.test(template)) return { page: 'template-recognition', filter: template }
    return { page: 'templates', filter: '' }
  }
}

/** Services the shell uses. */
export const inject = ['slots', 'locale', 'layout']

/**
 * Register the panel, its slots, and its sidebar entry.
 * @param ctx - Browser context with slot, locale, and layout services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrShell', { en, zh }), 'hr-shell: labels')
  if (Reflect.get(globalThis, '__DSH_HR_SESSION_REMOVAL__') === true) {
    ctx.inject(['contextMenus', 'remoteAccess', 'sessions', 'workspaces'], registerArchivedSessionRemoval)
  }
  const t = ctx.locale.bind('hrShell')
  const { source, load, checkAccess, activity, signIn, signOut } = createSessionSource()
  ctx.effect(() => {
    const verify = () => { void checkAccess() }
    const focus = () => { activity(); verify() }
    let interval: number | null = null
    let timer: number | undefined
    const unsubscribe = source.subscribe(() => {
      const session = source.getSnapshot()
      const next = session.status === 'ready' ? session.accessCheckSeconds : null
      if (next === interval) return
      window.clearInterval(timer)
      interval = next
      if (next) timer = window.setInterval(verify, next * 1000)
    })
    window.addEventListener('focus', focus)
    window.addEventListener('pointerdown', activity)
    window.addEventListener('keydown', activity)
    return () => {
      unsubscribe()
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
      window.removeEventListener('pointerdown', activity)
      window.removeEventListener('keydown', activity)
    }
  }, 'hr-shell: maintain login during foreground use')
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock', id: 'hr.feishu-reauthorize', order: 2, locale: 'hrShell',
    inject: () => ({ hooks: { hrSession: source } }),
  }, FeishuReauthorization))
  const reviews = createHrReviewStore()
  const reviewInstance = reviews.create()
  const { setEpoch, requestReview } = bindHrReviews(reviewInstance)
  ctx.effect(() => {
    const unsubscribe = source.subscribe(() => {
      const session = source.getSnapshot()
      setEpoch(session.status === 'ready' ? session.epoch : undefined)
    })
    return () => { unsubscribe(); setEpoch(undefined) }
  }, 'hr-shell: clear review previews when the login changes')
  ctx.slots.registerFactory({ name: 'hr.ui.pager', scope: 'root', locale: 'hrShell' }, HrPager)
  ctx.slots.registerFactory({ name: 'hr.ui.state', scope: 'root', locale: 'hrShell' }, HrListState)
  ctx.slots.registerFactory({ name: 'hr.ui.more', scope: 'root', locale: 'hrShell' }, HrMoreMenu)
  ctx.slots.registerFactory({ name: 'hr.ui.documentPreview', scope: 'root', locale: 'hrShell' }, HrDocumentPreview)
  ctx.slots.registerFactory({
    name: 'hr.ui.reviewCard', scope: 'root', locale: 'hrShell',
    inject: () => ({ requestReview, hooks: { hrSession: source, hrReviews: reviewInstance } }),
  }, HrReviewCardSlot)
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'hr.workbench.review', locale: 'hrShell',
    store: { ...reviews, create: () => reviewInstance },
    inject: () => ({ requestReview, hooks: { hrSession: source } }),
  }, HrReviewTail))
  ctx.slots.inject('main', function* () {
    void load()
    const params = new URLSearchParams(location.search)
    restoreCloudBatchLanding(params)
    const previousConversation = sessionStorage.getItem('hr-workbench.last-view') === 'conversation'
    const landingPanel = params.get('panel') ?? (previousConversation ? null : PANEL_ID)
    const handle = createHrShellStore(landingPanel === PANEL_ID ? initialPage(params) : undefined)
    const instance = handle.create()
    const store: typeof handle = { ...handle, create: () => instance }
    yield ctx.slots.register({
      name: 'main', key: PANEL_ID, locale: 'hrShell', store,
      inject: (): HrShellInjected => ({
        hooks: { hrSession: source },
        reload: () => { void load() },
        signIn: (account: string) => { void signIn(account) },
        signOut: () => { void signOut() },
      }),
      children: {
        'hr.nav.top': { kind: 'list', scope: 'root' },
        'hr.nav.section': { kind: 'list', scope: 'root' },
        'hr.page': { kind: 'keyed', scope: 'root' },
      },
    }, HrShellPage)
    if (landingPanel === PANEL_ID) ctx.layout.selectPanel(PANEL_ID)
    yield ctx.layout.panelInfo.subscribe(() => {
      if (ctx.layout.panelInfo.getSnapshot().activePanelId === null) {
        sessionStorage.setItem('hr-workbench.last-view', 'conversation')
        const url = new URL(location.href)
        if (url.searchParams.get('panel') === PANEL_ID) {
          url.searchParams.delete('panel')
          history.replaceState(history.state, '', url)
        }
      } else sessionStorage.removeItem('hr-workbench.last-view')
    })
  })
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 14, locale: 'hrShell', label: () => t('title'),
  }, HrPanelIcon))
}
