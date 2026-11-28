/** The Pending navigation item contributed to the HR shell header, with the number of waiting items. */
import { useEffect, type ReactNode } from 'react'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { CONFIRMATIONS_PAGE } from './ConfirmationsPage.tsx'
import { pendingCount, type ConfirmationsSnapshot } from './source.ts'
import css from './ConfirmationsPage.module.css'

/** What the item reads: the shared data and how to read it again. */
export interface ConfirmationsNavInjected {
  readonly hooks: { readonly confirmations: HostObservable<ConfirmationsSnapshot> }
  /** Read the sources again; a 401 is left to the page, which can ask the shell to sign in again. */
  readonly refresh: (canReviewRoster: boolean) => void
}

/**
 * Draw the item and its badge, and open the page on click.
 * @param props - the shell's navigation share, the data and the locale.
 * @returns the item element.
 */
export function ConfirmationsNav({ t, actor, activeModule, onSelect, itemClassName, useConfirmations, refresh }:
  PropsRuntime<'hr.nav.top'> & PropsLocale<'hrConfirmations'> & InjectFace<ConfirmationsNavInjected>): ReactNode {
  const count = useConfirmations(pendingCount)
  const canReviewRoster = actor.review_employee_imports === true
  useEffect(() => {
    refresh(canReviewRoster)
    const focus = (): void => { refresh(canReviewRoster) }
    window.addEventListener('focus', focus)
    return () => { window.removeEventListener('focus', focus) }
  }, [actor.id, canReviewRoster])
  return (
    <button type="button" className={itemClassName} aria-current={activeModule === CONFIRMATIONS_PAGE ? 'page' : undefined}
      aria-label={count ? t('navCount', { count: String(count) }) : t('nav')} onClick={() => { onSelect(CONFIRMATIONS_PAGE) }}>
      <IconCheckOutlineRegular size={20} aria-hidden="true" /><span>{t('nav')}</span>
      {count ? <span className={css.badge} aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
    </button>
  )
}
