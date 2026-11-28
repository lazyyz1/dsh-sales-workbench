/**
 * The HR workbench main panel: the sign-in gate, then a header bar with module tabs and the account menu,
 * the open module's sub-pages, and the page itself.
 */
import { useRef, useState, type ReactNode } from 'react'
import {
  Button, Checkbox, IconArchiveOutlineRegular, IconChevronDownOutlineRegular, IconSettingsOutlineRegular, IconShieldOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import { feishuLoginUrl } from './api.ts'
import { ACCESS_PAGE, AccessPage } from './AccessPage.tsx'
import { HrLibraryRecognition } from './HrLibraryRecognition.tsx'
import { moduleOf, SECTIONED_MODULES, SETTINGS_MODULE, SETTINGS_PAGE, type createHrShellStore } from './nav-store.ts'
import type { SessionSnapshot } from './session-source.ts'
import css from './HrShellPage.module.css'

/** Session data and commands injected into the panel. */
export interface HrShellInjected {
  readonly hooks: { readonly hrSession: HostObservable<SessionSnapshot> }
  /** Read the session again. */
  readonly reload: () => void
  /** Choose a mock account. */
  readonly signIn: (account: string) => void
  /** End the Feishu session. */
  readonly signOut: () => void
}

/** Full component props assembled by the main slot renderer. */
export type HrShellPageProps =
  PropsRuntime<'main'>
  & PropsLocale<'hrShell'>
  & PropsRenderSlots<'hr.nav.top' | 'hr.nav.section' | 'hr.page'>
  & PropsStore<ReturnType<typeof createHrShellStore>>
  & InjectFace<HrShellInjected>

/**
 * Render the gate or the signed-in shell.
 * @param props - the main panel's slot, locale, store, and session shares.
 * @returns the panel element.
 */
export function HrShellPage({
  t, renderSlot, useStore, actions, useHrSession, reload, signIn, signOut,
}: HrShellPageProps): ReactNode {
  const page = useStore(state => state.page)
  const initialFilter = useStore(state => state.filter)
  const session = useHrSession(snapshot => snapshot)
  const [remember, setRemember] = useState(false)
  if (session.status !== 'ready') {
    return (
      <div className={css.gate}>
        <div className={css.gateCard}>
          <header className={css.gateHeader}>
            <span className={css.gateMark}><IconArchiveOutlineRegular size={28} aria-hidden="true" /></span>
            <div className={css.gateIntro}>
              <h1 className={css.gateTitle}>
                {session.status === 'signin' && session.authMode === 'mock' ? t('signinTitle') : t('title')}
              </h1>
              {session.status === 'signin' ? (
                <p className={css.gateHint}>{t(session.authMode === 'feishu' ? 'signinFeishuAccount' : 'signinHint')}</p>
              ) : null}
            </div>
          </header>
          {session.status === 'loading' ? <p className={css.gateHint} role="status">{t('loading')}</p> : null}
          {session.status === 'unavailable' ? <p className={css.gateHint}>{t('unavailable')}</p> : null}
          {session.status === 'error' ? (
            <div className={css.gateActions}>
              <p className={css.gateAlert} role="alert">{session.message}</p>
              <Button className={css.gateAction} variant="outline" onClick={reload}>{t('retry')}</Button>
            </div>
          ) : null}
          {session.status === 'signin' ? (
            <>
              <div className={css.gateActions}>
                {session.failure ? <p className={css.gateAlert} role="alert">{t(`login.${session.failure}`)}</p> : null}
                {session.authMode === 'feishu' ? (
                  <>
                    <Button
                      className={css.gateAction}
                      variant="primary"
                      onClick={() => { window.location.assign(feishuLoginUrl(session.feishuQuickLogin ? 'scan' : 'quick', { remember })) }}
                    >
                      {t('signinFeishuAction')}
                    </Button>
                    {session.feishuQuickLogin ? (
                      <Button className={css.gateAction} variant="outline" onClick={() => { window.location.assign(feishuLoginUrl('quick', { remember })) }}>
                        {t('signinFeishuQuickAction')}
                      </Button>
                    ) : null}
                    <Checkbox checked={remember} onChange={setRemember} label={t('rememberFeishu')} />
                  </>
                ) : session.accounts.map(account => (
                  <Button className={css.gateAction} key={account.id} variant="outline" onClick={() => { signIn(account.id) }}>
                    {account.name}
                  </Button>
                ))}
              </div>
              {session.authMode === 'feishu' ? (
                <p className={css.gateFootnote}>
                  <IconShieldOutlineRegular size={16} aria-hidden="true" />
                  <span>{t(session.feishuQuickLogin ? 'signinFeishuChoices' : 'signinFeishu')}</span>
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    )
  }
  const module = moduleOf(page)
  const navProps = {
    activePage: page, activeModule: module, onSelect: actions.setPage, itemClassName: css.navItem ?? '', actor: session.actor,
  }
  return (
    <div className={css.root} data-hr-root="">
      <header className={css.header}>
        <div className={css.headerInner}>
          <span className={css.brand}><span className={css.brandMark} aria-hidden="true">{t('title').slice(0, 1)}</span><span>{t('title')}</span></span>
          <nav className={css.headerNav} aria-label={t('nav')}>
            <div className={css.tabs}>{renderSlot('hr.nav.top', navProps)}</div>
            <div className={css.headerEnd}>
              <FeishuReauthorization t={t} useHrSession={useHrSession} />
              <button type="button" className={css.navItem} aria-current={module === SETTINGS_MODULE ? 'page' : undefined}
                onClick={() => { actions.setPage(SETTINGS_PAGE) }}>
                <IconSettingsOutlineRegular size={18} aria-hidden="true" /><span>{t('settings')}</span>
              </button>
              <AccountMenu name={session.actor.name} label={t('signedInAs', { name: session.actor.name })}
                signOutLabel={t('signOut')} onSignOut={session.authMode === 'feishu' ? signOut : null} />
            </div>
          </nav>
        </div>
      </header>
      <div className={css.body}>
        <div className={css.frame}>
          <div className={css.column}>
            {SECTIONED_MODULES.has(module) ? (
              <nav className={css.section} aria-label={t('sectionNav')}>
                {renderSlot('hr.nav.section', navProps)}
                {module === SETTINGS_MODULE && session.actor.manage_access ? (
                  <button type="button" className={css.navItem} aria-current={page === ACCESS_PAGE ? 'page' : undefined}
                    onClick={() => { actions.setPage(ACCESS_PAGE) }}>{t('access')}</button>
                ) : null}
              </nav>
            ) : null}
            <div className={css.content}>
              {page === ACCESS_PAGE && session.actor.manage_access
                ? <AccessPage t={t} actorId={session.actor.id} reauth={reload} />
                : page === 'template-recognition' && session.actor.maintain_templates && session.actor.view_sensitive
                  && session.actor.review_employee_imports && initialFilter
                  ? <HrLibraryRecognition key={`${session.epoch}:${initialFilter}`} id={initialFilter}
                    back={() => { actions.setPage('templates') }} t={t} />
                  : renderSlot('hr.page', {
                    actor: session.actor, accounts: session.accounts, epoch: session.epoch, reauth: reload,
                    initialFilter, navigate: actions.setPage,
                  }, { entryKey: page === ACCESS_PAGE ? 'home' : page === 'template-recognition' ? 'templates' : page })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Open Feishu consent separately so the current page and conversation stay in place.
 * @param props - active workbench session and localized action label.
 */
export function FeishuReauthorization({ t, useHrSession }: PropsLocale<'hrShell'> & Pick<InjectFace<HrShellInjected>, 'useHrSession'>) {
  const required = useHrSession(snapshot => snapshot.status === 'ready' && snapshot.documentReauthRequired)
  return required ? <Button variant="outline" onClick={() => {
    window.open(feishuLoginUrl('quick', { reauthorize: true }), '_blank', 'noopener')
  }}>{t('reauthorizeFeishu')}</Button> : null
}

/**
 * The signed-in account in the header; a Feishu session opens a menu with sign-out.
 * @param props.name - the account's display name.
 * @param props.label - accessible name naming who is signed in.
 * @param props.signOutLabel - text of the sign-out row.
 * @param props.onSignOut - ends the session, or null when the deployment has no sign-out.
 * @returns the account trigger, with its menu when sign-out is available.
 */
function AccountMenu({ name, label, signOutLabel, onSignOut }: {
  name: string
  label: string
  signOutLabel: string
  onSignOut: (() => void) | null
}): ReactNode {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const face = (
    <>
      <span className={css.avatar} aria-hidden="true">{name.slice(0, 1)}</span>
      <span className={css.navLabel}>{name}</span>
    </>
  )
  if (!onSignOut) return <span className={css.account} title={label}>{face}</span>
  const anchor = (
    <button ref={anchorRef} type="button" className={css.account} title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open}
      onClick={() => { setOpen(!open) }}>
      {face}<IconChevronDownOutlineRegular size={14} aria-hidden="true" />
    </button>
  )
  return (
    <Menu open={open} anchor={anchor} anchorRef={anchorRef} items={[{ id: 'signOut', label: signOutLabel }]} align="end" portal
      returnFocus={() => anchorRef.current}
      onSelect={() => { setOpen(false); onSignOut() }} onClose={() => { setOpen(false) }} />
  )
}
