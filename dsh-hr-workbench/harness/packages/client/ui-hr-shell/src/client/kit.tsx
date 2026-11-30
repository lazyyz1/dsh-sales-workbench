/** Shared building blocks the shell registers as Factories: pager, list states, and the More menu. */
import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Button, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots'
import './slot-contract.ts'
import css from './kit.module.css'

/**
 * Previous and next with the position and the total; hidden when everything fits on one page.
 * @param props - the position, the total, and the page command.
 * @returns the pager, or nothing for a single page.
 */
export function HrPager({ page, pageCount, total, onPage, t }: FactoryComponentPropsOf<'hr.ui.pager'>): ReactNode {
  // A new page starts at the top of its list, not where the previous page was scrolled to.
  const go = (event: MouseEvent<HTMLButtonElement>, next: number): void => {
    onPage(next)
    event.currentTarget.closest('nav')?.parentElement?.closest('section')?.scrollIntoView({ block: 'start' })
  }
  if (pageCount <= 1) return total > 0 ? <p className={css.pagerTotal}>{t('total', { total })}</p> : null
  return (
    <nav className={css.pager} aria-label={t('pager')}>
      <span className={css.pagerTotal}>{t('total', { total })}</span>
      <div className={css.pagerControls}>
        <button type="button" className={css.iconButton} aria-label={t('previous')} disabled={page <= 1} onClick={(event) => { go(event, page - 1) }}>
          <IconChevronLeftOutlineRegular size={16} />
        </button>
        <span className={css.pagerPosition} aria-live="polite">{t('pagePosition', { page, total: pageCount })}</span>
        <button type="button" className={css.iconButton} aria-label={t('next')} disabled={page >= pageCount} onClick={(event) => { go(event, page + 1) }}>
          <IconChevronRightOutlineRegular size={16} />
        </button>
      </div>
    </nav>
  )
}

/**
 * Skeleton rows, an explained empty list, or a failure with one next step.
 * @param props - which state, its message and its action.
 * @returns the state block.
 */
export function HrListState({ kind, message, action, rows = 4, t }: FactoryComponentPropsOf<'hr.ui.state'>): ReactNode {
  if (kind === 'loading') {
    return (
      <div className={css.skeleton} role="status" aria-label={t('loading')}>
        {Array.from({ length: rows }, (_, index) => <div key={index} className={css.skeletonRow}><span /><span /></div>)}
      </div>
    )
  }
  return (
    <div className={css.state} role={kind === 'error' ? 'alert' : undefined}>
      {message ? <p className={css.stateMessage}>{message}</p> : null}
      {action ? <Button variant="outline" onClick={action.onClick}>{action.label}</Button> : null}
    </div>
  )
}

/**
 * A trigger and its menu of secondary actions. The menu closes on selection, outside click and Escape.
 * @param props - the rows, the selection command and the trigger style.
 * @returns the trigger with its menu.
 */
export function HrMoreMenu({ label, items, onSelect, trigger = 'icon', disabled = false }: FactoryComponentPropsOf<'hr.ui.more'>): ReactNode {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const entries: MenuEntry[] = []
  for (const item of items) {
    if (item.separatorBefore && entries.length) entries.push({ type: 'separator', id: `${item.id}-separator` })
    entries.push({ id: item.id, label: item.label, ...item.danger ? { danger: true } : {}, ...item.disabled ? { disabled: true } : {} })
  }
  const anchor = trigger === 'icon'
    ? (
      <button ref={anchorRef} type="button" className={css.iconButton} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        disabled={disabled} onClick={(event) => { event.stopPropagation(); setOpen(!open) }}>
        <IconEllipsisOutlineRegular size={16} />
      </button>
    )
    : <Button ref={anchorRef} variant="outline" disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(!open) }}>{label}</Button>
  return (
    <Menu open={open} anchor={anchor} anchorRef={anchorRef} items={entries} align="end" portal
      returnFocus={() => anchorRef.current}
      onSelect={(id) => { setOpen(false); onSelect(id) }} onClose={() => { setOpen(false) }} />
  )
}
