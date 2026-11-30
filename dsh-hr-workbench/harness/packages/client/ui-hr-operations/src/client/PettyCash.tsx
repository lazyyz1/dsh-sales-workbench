/** Imprest petty cash: account figures, a month-by-month ledger, and the reviewed actions that change it. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Modal, Pill, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { Common } from './OperationsPage.tsx'
import {
  amountText, download, post, request, showError, upload,
  type CashAccount, type CashDraft, type CashEntry, type CashLedger, type InvoiceScan,
} from './api.ts'
import { CashImport } from './CashImport.tsx'
import styles from './operations.module.css'

/** Ledger rows shown per page. */
const LEDGER_PAGE_SIZE = 20

type CashProps = Common & {
  readonly owner: string
  readonly canCreate: boolean
  readonly accounts: PropsRuntime<'hr.page'>['accounts']
  /** Draw nothing once the read shows no account this person can open, as on the home page. */
  readonly hideWhenEmpty?: boolean
}

interface Snapshot { readonly items: CashAccount[]; readonly today: string; readonly categories: readonly string[] }
type Dialog =
  | { readonly kind: 'account'; readonly edit: boolean }
  | { readonly kind: 'entry' }
  | { readonly kind: 'reimburse'; readonly preset: string | null }
  | { readonly kind: 'import' }
  | { readonly kind: 'close'; readonly reopen: boolean }
  | { readonly kind: 'void'; readonly entry: CashEntry }
  | { readonly kind: 'invoice'; readonly entry: CashEntry }
  | { readonly kind: 'link'; readonly entry: CashEntry }

const newId = (): string => randomUUID().replaceAll('-', '')
const INVOICE_KEYS = { issued: 'invoiceIssued', pending: 'invoicePending', none: 'invoiceNone' } as const
const INVOICE_TONES = { issued: 'success', pending: 'warning', none: 'quiet' } as const
const KIND_KEYS = { expense: 'kindExpense', topup: 'kindTopup', reimburse: 'kindReimburse', adjust: 'kindAdjust' } as const

/** A copy of `ids` with `id` added or removed. */
function toggled(ids: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  const next = new Set(ids)
  if (on) next.add(id)
  else next.delete(id)
  return next
}

/** Close the drop-down that holds a clicked menu item. */
function closeMenu(event: { currentTarget: HTMLElement }): void {
  event.currentTarget.closest('details')?.removeAttribute('open')
}

/**
 * Render one account's figures, its monthly ledger and its header actions.
 * @param props - operator, account directory, translations and session recovery.
 * @returns the petty-cash panel.
 */
export function PettyCash({ owner, canCreate, accounts, t, reauth, hideWhenEmpty = false }: CashProps): ReactNode {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [preferred, setPreferred] = useState('')
  const [ledger, setLedger] = useState<CashLedger | null>(null)
  const [month, setMonth] = useState<string | null>(null)
  const [handler, setHandler] = useState('')
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('')
  const [invoiceFilter, setInvoiceFilter] = useState('')
  const [showVoided, setShowVoided] = useState(false)
  const [version, refresh] = useState(0)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [notice, setNotice] = useState('')
  const [expanded, setExpanded] = useState(!hideWhenEmpty)
  const [failure, setFailure] = useState('')
  const [page, setPage] = useState(1)
  const account = snapshot?.items.find(item => item.id === preferred) ?? snapshot?.items[0]
  const accountId = account?.id
  const currentMonth = snapshot?.today.slice(0, 7) ?? ''
  const shownMonth = month ?? currentMonth
  const pageCount = Math.max(1, Math.ceil((ledger?.items.length ?? 0) / LEDGER_PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const visibleItems = ledger?.items.toReversed().slice((currentPage - 1) * LEDGER_PAGE_SIZE, currentPage * LEDGER_PAGE_SIZE)

  useEffect(() => {
    const controller = new AbortController()
    void request<Snapshot>('cash', { signal: controller.signal }).then(setSnapshot, (error: unknown) => {
      if (!controller.signal.aborted) showError(error, t('failure'), reauth, setFailure)
    })
    return () => { controller.abort() }
  }, [version, t, reauth])

  useEffect(() => {
    if (!accountId || !snapshot) return
    const controller = new AbortController()
    setLedger(null)
    setPage(1)
    const query = new URLSearchParams({
      month: shownMonth, handler, category, status, invoice_status: invoiceFilter, show_voided: String(showVoided),
    })
    void request<CashLedger>('cash/accounts/' + accountId + '/entries?' + query.toString(), { signal: controller.signal }).then(setLedger, (error: unknown) => {
      if (!controller.signal.aborted) showError(error, t('failure'), reauth, setFailure)
    })
    return () => { controller.abort() }
  }, [accountId, snapshot, shownMonth, handler, category, status, invoiceFilter, showVoided, t, reauth])

  function open(next: Dialog): void {
    setNotice('')
    setDialog(next)
  }

  function saved(message: string, id?: string, day?: string): void {
    setDialog(null)
    if (id) setPreferred(id)
    if (day) setMonth(day.slice(0, 7))
    setNotice(message)
    refresh(value => value + 1)
  }

  function chooseAccount(id: string): void {
    setLedger(null)
    setPreferred(id)
    setHandler('')
    setCategory('')
    setStatus('')
    setInvoiceFilter('')
  }

  function autoLink(): void {
    if (!account) return
    setNotice('')
    void post<{ linked: number }>('cash/accounts/' + account.id + '/auto-link', {}).then((result) => {
      setNotice(t(result.linked ? 'autoLinked' : 'autoLinkNone', { count: String(result.linked) }))
      refresh(value => value + 1)
    }, (error: unknown) => { showError(error, t('failure'), reauth, setFailure) })
  }

  if (hideWhenEmpty && (!snapshot || !snapshot.items.length) && !failure) return null
  const closable = account && ledger && shownMonth && !ledger.closed && shownMonth <= currentMonth
    && shownMonth >= account.opened_on.slice(0, 7) && (!account.closed_through || shownMonth > account.closed_through)
  const reopenable = canCreate && account?.closed_through && shownMonth === account.closed_through
  const openingLabel = !shownMonth || shownMonth === account?.opened_on.slice(0, 7) ? t('openingRow') : t('carriedRow')

  return <section className={styles.card} aria-label={t('ledger')}>
    <div className={styles.ledgerHeader}>
      <div className={styles.titleLine}>
        <h2>{t('ledger')}</h2>
        {snapshot && snapshot.items.length > 1 && account
          ? <select aria-label={t('selectAccount')} className={styles.inlineSelect} value={account.id}
            onChange={(event) => { chooseAccount(event.target.value) }}>
            {snapshot.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          : account ? <span className={styles.muted}>{account.name}</span> : null}
      </div>
      {account ? <div className={styles.actions}>
        {hideWhenEmpty ? <><span className={styles.homeBalance}>{t('balance')} <b>{amountText(account.balance_cents)}</b></span>
          <Button variant="outline" aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
            {t(expanded ? 'hideLedger' : 'showLedger')}</Button></> : null}
        <Button variant="primary" onClick={() => { open({ kind: 'entry' }) }}>{t('record')}</Button>
        <Button variant="outline" disabled={!account.pending_cents} onClick={() => { open({ kind: 'reimburse', preset: null }) }}>
          {t('reimburse')}
        </Button>
        <details className={styles.menu}>
          <summary aria-label={t('more')}>{t('more')}</summary>
          <div className={styles.menuItems}>
            {canCreate ? <button type="button" data-tone="link" onClick={(event) => { closeMenu(event); autoLink() }}>{t('autoLink')}</button> : null}
            {canCreate ? <button type="button" data-tone="import" onClick={(event) => { closeMenu(event); open({ kind: 'import' }) }}>{t('importExcel')}</button> : null}
            <a data-tone="export" href={download('cash/accounts/' + account.id + '/export')}>{t('download')}</a>
            {closable ? <button type="button" data-tone="close" onClick={(event) => { closeMenu(event); open({ kind: 'close', reopen: false }) }}>
              {t('closeMonth', { month: shownMonth })}</button> : null}
            {reopenable ? <button type="button" data-tone="close" onClick={(event) => { closeMenu(event); open({ kind: 'close', reopen: true }) }}>
              {t('reopenMonth', { month: shownMonth })}</button> : null}
            {canCreate ? <button type="button" data-tone="settings" onClick={(event) => { closeMenu(event); open({ kind: 'account', edit: true }) }}>{t('accountSettings')}</button> : null}
            {canCreate ? <button type="button" data-tone="create" onClick={(event) => { closeMenu(event); open({ kind: 'account', edit: false }) }}>{t('newAccount')}</button> : null}
          </div>
        </details>
      </div> : null}
    </div>
    {failure ? <p role="alert">{failure}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {!snapshot && !failure ? <p role="status">{t('loading')}</p> : null}

    {snapshot && !account ? <div className={styles.empty}>
      <p>{t(canCreate ? 'emptyReviewer' : 'emptyStaff')}</p>
      {canCreate ? <Button variant="primary" onClick={() => { open({ kind: 'account', edit: false }) }}>{t('firstAccount')}</Button> : null}
    </div> : null}

    {account && snapshot && expanded ? <>
      <dl className={styles.cashMetrics}>
        <div className={styles.cashBubble}><dt>{t('opening')}</dt><dd>{amountText(account.opening_cents)}</dd>
          <p className={styles.metricNote}>{t('openedOn', { date: account.opened_on })}</p></div>
        <div className={styles.cashBubble}><dt>{t(shownMonth ? 'monthSpent' : 'allSpent')}</dt><dd>{ledger ? amountText(ledger.spent_cents) : '—'}</dd>
          <p className={styles.metricNote}>{shownMonth || t('allMonths')}</p></div>
        <div className={styles.cashBubble}><dt>{t('pendingTotal')}</dt><dd>{amountText(account.pending_cents)}</dd>
          <p className={styles.metricNote}>{t('pendingNote')}</p></div>
        <div className={styles.cashBubble} data-low={account.low ? 'true' : undefined}><dt>{t('balance')}</dt>
          <dd>{amountText(account.balance_cents)}</dd>
          <p className={styles.metricNote}>{account.low ? t('low') : t('quotaNote', { amount: amountText(account.quota_cents) })}</p></div>
      </dl>

      <div className={styles.filters}>
        <label className={styles.field}>{t('month')}
          <select value={shownMonth} onChange={(event) => { setMonth(event.target.value) }}>
            {(ledger?.months ?? [currentMonth]).map(value => <option key={value} value={value}>
              {value}{account.closed_through && value <= account.closed_through ? ' · ' + t('closed') : ''}</option>)}
            <option value="">{t('allMonths')}</option>
          </select>
        </label>
        <label className={styles.field}>{t('category')}
          <select value={category} onChange={(event) => { setCategory(event.target.value) }}>
            <option value="">{t('all')}</option>
            {(ledger?.categories ?? snapshot.categories).map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className={styles.field}>{t('handler')}
          <select value={handler} onChange={(event) => { setHandler(event.target.value) }}>
            <option value="">{t('all')}</option>
            {ledger?.handlers.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className={styles.field}>{t('reimburseStatus')}
          <select value={status} onChange={(event) => { setStatus(event.target.value) }}>
            <option value="">{t('all')}</option>
            <option value="pending">{t('statusPending')}</option>
            <option value="reimbursed">{t('statusReimbursed')}</option>
          </select>
        </label>
        <label className={styles.field}>{t('invoiceFilter')}
          <select value={invoiceFilter} onChange={(event) => { setInvoiceFilter(event.target.value) }}>
            <option value="">{t('all')}</option>
            <option value="pending">{t('invoicePending')}{ledger?.invoice_counts ? ` (${ledger.invoice_counts.pending})` : ''}</option>
            <option value="none">{t('invoiceNone')}{ledger?.invoice_counts ? ` (${ledger.invoice_counts.none})` : ''}</option>
            <option value="issued">{t('invoiceIssued')}{ledger?.invoice_counts ? ` (${ledger.invoice_counts.issued})` : ''}</option>
          </select>
        </label>
        <label className={styles.check}>
          <input type="checkbox" checked={showVoided} onChange={(event) => { setShowVoided(event.target.checked) }} />
          {t('showVoided')}
        </label>
      </div>
      {ledger?.closed ? <p className={styles.muted}>{t('closedHint', { month: shownMonth })}</p> : null}

      <div className={styles.cashTableScroll} role="region" aria-label={t('ledger')} tabIndex={0}>
        <table className={styles.cashTable}>
          <thead><tr>
            <th scope="col">{t('date')}</th>
            <th scope="col">{t('serial')}</th>
            <th scope="col" className={styles.ledgerSummary}>{t('summary')}</th>
            <th scope="col">{t('category')}</th>
            <th scope="col" className={styles.ledgerAmount}>{t('incomeColumn')}</th>
            <th scope="col" className={styles.ledgerAmount}>{t('spendColumn')}</th>
            <th scope="col" className={styles.ledgerAmount}>{t('runningBalance')}</th>
            <th scope="col">{t('handler')}</th>
            <th scope="col" className={styles.ledgerStatus}>{t('invoiceColumn')}</th>
            <th scope="col" className={styles.ledgerStatus}>{t('reimburseStatus')}</th>
            <th scope="col" className={styles.ledgerMemo}>{t('memo')}</th>
            <th scope="col" className={styles.rowActions}>{t('actions')}</th>
          </tr></thead>
          <tbody>
            {ledger && currentPage === 1 ? <tr className={styles.subtotal}>
              <th scope="row" colSpan={6}>{openingLabel}</th>
              <td className={styles.ledgerAmount}>{amountText(ledger.opening_cents)}</td><td colSpan={5} />
            </tr> : null}
            {visibleItems?.map(item => <tr key={item.id} data-voided={item.voided_at ? 'true' : undefined}
              data-invoice={item.kind === 'expense' && !item.voided_at ? item.invoice_status : undefined}
              title={item.voided_at ? t('voidedTitle', { reason: item.void_reason ?? '' }) : undefined}>
              <td className={styles.ledgerIdentifier}>{item.occurred_on}</td>
              <td className={styles.muted}><span className={styles.ledgerIdentifier}>{item.serial}</span>
                {item.invoice ? <div>{item.invoice}</div> : null}</td>
              <td>{item.summary}{item.counterparty ? <span className={styles.muted}> · {item.counterparty}</span> : null}
                {item.kind !== 'expense' ? <> <Tag tone="info">{t(KIND_KEYS[item.kind])}</Tag></> : null}
              </td>
              <td><span className={styles.ledgerLabel}>{item.category}</span></td>
              <td className={styles.ledgerAmount}>{item.direction === 'credit' ? amountText(item.cents) : ''}</td>
              <td className={styles.ledgerAmount}>{item.direction === 'debit' ? amountText(item.cents) : ''}</td>
              <td className={styles.ledgerAmount}>{item.voided_at ? '' : amountText(item.running_balance_cents)}</td>
              <td><span className={styles.ledgerLabel}>{item.actor_name}</span></td>
              <td className={styles.ledgerStatus}>{item.kind === 'expense' && !item.voided_at && item.invoice_status
                ? <Tag tone={INVOICE_TONES[item.invoice_status]}>{t(INVOICE_KEYS[item.invoice_status])}</Tag> : null}</td>
              <td className={styles.ledgerStatus}>{item.voided_at ? <Tag tone="quiet">{t('voidedTag')}</Tag>
                : item.status === 'pending' ? <Tag tone="warning">{t('statusPending')}</Tag>
                  : item.status === 'reimbursed' ? <Tag tone="success">{t('statusReimbursed')}</Tag>
                    : item.kind === 'reimburse' && !item.linked_count ? <Tag tone="warning">{t('unlinkedTag')}</Tag> : null}</td>
              <td className={styles.ledgerMemo}>{item.memo}</td>
              <td className={styles.rowActions}>{!item.voided_at && !ledger?.closed ? <>
                {item.status === 'pending'
                  ? <button type="button" onClick={() => { open({ kind: 'reimburse', preset: item.id }) }}>{t('reimburseOne')}</button> : null}
                {item.kind === 'expense' && (canCreate || item.actor_id === owner)
                  ? <button type="button" onClick={() => { open({ kind: 'invoice', entry: item }) }}>{t('markInvoice')}</button> : null}
                {item.kind === 'reimburse' && !item.linked_count && canCreate
                  ? <button type="button" onClick={() => { open({ kind: 'link', entry: item }) }}>{t('linkExpenses')}</button> : null}
                {item.status !== 'reimbursed' && (canCreate || item.actor_id === owner)
                  ? <button type="button" onClick={() => { open({ kind: 'void', entry: item }) }}>{t('void')}</button> : null}
              </> : null}</td>
            </tr>)}
            {ledger && !ledger.items.length ? <tr><td colSpan={12} className={styles.muted}>{t('noEntries')}</td></tr> : null}
            {!ledger ? <tr><td colSpan={12}>{t('loading')}</td></tr> : null}
          </tbody>
          <tfoot>
            {ledger ? <tr className={styles.subtotal}>
              <th scope="row" colSpan={4}>{shownMonth ? t('monthTotal') : t('allTotal')}</th>
              <td className={styles.ledgerAmount}>{amountText(ledger.income_cents)}</td>
              <td className={styles.ledgerAmount}>{amountText(ledger.spent_cents)}</td>
              <td className={styles.ledgerAmount}>{amountText(ledger.closing_cents)}</td><td colSpan={5} />
            </tr> : null}
          </tfoot>
        </table>
      </div>
      {ledger && ledger.items.length > LEDGER_PAGE_SIZE ? <nav className={styles.pager} aria-label={t('pagerLabel')}>
        <span className={styles.muted}>{t('entriesTotal', { count: String(ledger.items.length) })}</span>
        <span className={styles.pagerControls}>
          <button type="button" disabled={currentPage <= 1} onClick={() => { setPage(currentPage - 1) }}>{t('previousPage')}</button>
          <span aria-live="polite">{t('pagePosition', { page: String(currentPage), total: String(pageCount) })}</span>
          <button type="button" disabled={currentPage >= pageCount} onClick={() => { setPage(currentPage + 1) }}>{t('nextPage')}</button>
        </span>
      </nav> : null}
      {ledger && ledger.by_category.length ? <p className={styles.categoryLine}>
        <span className={styles.muted}>{t('byCategory')}</span>
        {ledger.by_category.map(row => <span key={row.category}>{row.category} {amountText(row.cents)}</span>)}
      </p> : null}
    </> : null}

    {dialog?.kind === 'account' && snapshot ? <AccountForm t={t} reauth={reauth} owner={owner} accounts={accounts} today={snapshot.today}
      account={dialog.edit ? account ?? null : null} close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'entry' && account && snapshot ? <CashEntryForm t={t} reauth={reauth} account={account} today={snapshot.today}
      categories={snapshot.categories} close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'reimburse' && account && snapshot ? <ReimburseForm t={t} reauth={reauth} account={account} today={snapshot.today}
      preset={dialog.preset} close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'import' && account ? <CashImport t={t} reauth={reauth} account={account}
      close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'close' && account && ledger ? <CloseForm t={t} reauth={reauth} account={account} ledger={ledger} month={shownMonth}
      reopen={dialog.reopen} close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'invoice' ? <InvoiceForm t={t} reauth={reauth} entry={dialog.entry}
      close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'link' && account ? <LinkForm t={t} reauth={reauth} account={account} entry={dialog.entry}
      close={() => { setDialog(null) }} saved={saved} /> : null}
    {dialog?.kind === 'void' ? <VoidForm t={t} reauth={reauth} entry={dialog.entry}
      close={() => { setDialog(null) }} saved={saved} /> : null}
  </section>
}

type ModalActions = Common & { readonly close: () => void; readonly saved: (message: string, id?: string, day?: string) => void }

/** Submit a form through `post`, reporting failures inside the dialog. */
function useSubmit(t: Common['t'], reauth: Common['reauth']) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    setFailure('')
    try {
      await action()
    } catch (error) {
      showError(error, t('failure'), reauth, setFailure)
    } finally {
      setBusy(false)
    }
  }
  return { busy, failure, run }
}

function AccountForm({ t, reauth, owner, accounts, today, account, close, saved }: ModalActions & Pick<CashProps, 'owner' | 'accounts'> & {
  readonly today: string
  readonly account: CashAccount | null
}): ReactNode {
  const { busy, failure, run } = useSubmit(t, reauth)
  const locked = account?.has_entries === true
  const yuan = (cents: number | undefined, fallback: string): string => cents === undefined ? fallback : (cents / 100).toFixed(2)
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const body = account && locked ? { ...fields, opening: yuan(account.opening_cents, '0'), opened_on: account.opened_on } : fields
    void run(async () => {
      const result = await post<CashAccount>(account ? 'cash/accounts/' + account.id : 'cash/accounts', body)
      saved(t(account ? 'accountSaved' : 'accountAdded'), result.id)
    })
  }
  return <Modal className="hr-workbench-dialog" open title={t(account ? 'accountSettings' : 'newAccount')} closeLabel={t('cancel')} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      <label>{t('accountName')}<input name="name" maxLength={100} defaultValue={account?.name ?? ''} required /></label>
      <label>{t('owner')}<select name="owner_id" defaultValue={account?.owner_id ?? owner}>{accounts.map(actor =>
        <option key={actor.id} value={actor.id}>{actor.name}</option>)}</select></label>
      <div className={styles.columns}>
        <label>{t('openedOnLabel')}<input name="opened_on" type="date" max={today} defaultValue={account?.opened_on ?? today}
          disabled={locked} required /></label>
        <label>{t('opening')}<input name="opening" inputMode="decimal" defaultValue={yuan(account?.opening_cents, '')}
          placeholder="1000.00" disabled={locked} required /></label>
      </div>
      {locked ? <p className={styles.muted}>{t('openingLocked')}</p> : <p className={styles.muted}>{t('openingHelp')}</p>}
      <div className={styles.columns}>
        <label>{t('quota')}<input name="quota" inputMode="decimal" defaultValue={yuan(account?.quota_cents, '')} placeholder="1000.00" required /></label>
        <label>{t('threshold')}<input name="threshold" inputMode="decimal" defaultValue={yuan(account?.threshold_cents, '0')} required /></label>
      </div>
      {failure ? <p role="alert">{failure}</p> : null}
      <Button variant="primary" type="submit" disabled={busy}>{t('confirmSave')}</Button>
    </form>
  </Modal>
}

const KIND_CATEGORY = { topup: '备用金补充', adjust: '调整' } as const

function CashEntryForm({ t, reauth, account, today, categories, close, saved }: ModalActions & {
  readonly account: CashAccount
  readonly today: string
  readonly categories: readonly string[]
}): ReactNode {
  const [draft, setDraft] = useState<CashDraft>({
    account_id: account.id, kind: 'expense', direction: 'debit', amount: '', occurred_on: today, category: '', memo: '', invoice: '', invoice_status: 'none',
    handler: '', summary: '', counterparty: '',
  })
  const [entryId] = useState(newId)
  const [scanNote, setScanNote] = useState('')
  const { busy, failure, run } = useSubmit(t, reauth)
  const field = (key: 'amount' | 'occurred_on' | 'category' | 'memo' | 'invoice' | 'summary' | 'handler' | 'counterparty', value: string): void => {
    setDraft(current => ({ ...current, [key]: value }))
  }
  const cents = /^\d{1,9}(?:\.\d{1,2})?$/.test(draft.amount) ? Math.round(Number(draft.amount) * 100) : 0
  const projected = account.balance_cents + (draft.direction === 'credit' ? cents : -cents)
  function kind(next: CashDraft['kind']): void {
    setDraft(current => ({
      ...current, kind: next, direction: next === 'expense' ? 'debit' : next === 'topup' ? 'credit' : current.direction,
      category: next === 'expense' ? '' : KIND_CATEGORY[next],
    }))
  }
  function scan(file: File): void {
    void run(async () => {
      const detected = await upload<InvoiceScan>('cash/scan', file)
      setDraft(current => ({
        ...current, amount: detected.fields.amount ?? current.amount, invoice: detected.fields.invoice ?? current.invoice,
        occurred_on: detected.fields.occurred_on ?? current.occurred_on, summary: current.summary || detected.fields.seller || '',
      }))
      setScanNote(t(detected.uncertain.length ? 'scanUncertain' : 'scanReview'))
    })
  }
  function submit(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      await post('cash/entries', { ...draft, id: entryId })
      saved(t('posted'), account.id, draft.occurred_on)
    })
  }
  return <Modal className="hr-workbench-dialog" open title={t('record')} closeLabel={t('cancel')} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      <div className={styles.actions} role="group" aria-label={t('entryKind')}>
        {(['expense', 'topup', 'adjust'] as const).map(value => <Pill key={value} active={draft.kind === value}
          onClick={() => { kind(value) }}>{t(KIND_KEYS[value])}</Pill>)}
      </div>
      <p className={styles.muted}>{t(draft.kind === 'expense' ? 'hintExpense' : draft.kind === 'topup' ? 'hintTopup' : 'hintAdjust')}</p>
      <div className={styles.columns}>
        <label>{t('date')}<input value={draft.occurred_on} type="date" min={account.opened_on} max={today}
          onChange={(event) => { field('occurred_on', event.target.value) }} required /></label>
        <label>{t('amount')}<input value={draft.amount} inputMode="decimal" placeholder="0.00"
          onChange={(event) => { field('amount', event.target.value) }} required /></label>
      </div>
      {draft.kind === 'adjust' ? <label>{t('direction')}<select value={draft.direction} onChange={(event) => {
        const direction = event.target.value === 'credit' ? 'credit' : 'debit'
        setDraft(current => ({ ...current, direction }))
      }}><option value="credit">{t('adjustUp')}</option><option value="debit">{t('adjustDown')}</option></select></label> : null}
      <label>{t('summary')}<input value={draft.summary} maxLength={240} placeholder={t(draft.kind === 'expense' ? 'summaryExample' : 'summaryOther')}
        onChange={(event) => { field('summary', event.target.value) }} required /></label>
      {draft.kind === 'expense' ? <div className={styles.columns}>
        <label>{t('category')}<input value={draft.category} maxLength={100} list={'cash-categories-' + entryId}
          onChange={(event) => { field('category', event.target.value) }} required /></label>
        <label>{t('counterparty')}<input value={draft.counterparty} maxLength={100} placeholder={t('counterpartyExample')}
          onChange={(event) => { field('counterparty', event.target.value) }} /></label>
        <label>{t('invoiceColumn')}<select value={draft.invoice ? 'issued' : draft.invoice_status} disabled={Boolean(draft.invoice)}
          onChange={(event) => { setDraft(current => ({ ...current, invoice_status: event.target.value === 'pending' ? 'pending' : 'none' })) }}>
          <option value="none">{t('invoiceNone')}</option><option value="pending">{t('invoicePending')}</option>
          {draft.invoice ? <option value="issued">{t('invoiceIssued')}</option> : null}</select></label>
        <datalist id={'cash-categories-' + entryId}>{categories.map(name => <option key={name} value={name} />)}</datalist>
      </div> : null}
      {draft.kind === 'expense' ? <label>{t('scanInvoice')}<input type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={busy}
        onChange={(event) => { const [file] = event.target.files ?? []; if (file) scan(file) }} /></label> : null}
      {scanNote ? <p role="status">{scanNote}</p> : null}
      <details className={styles.ledgerDetails}>
        <summary>{t('extraFields')}</summary>
        <label>{t('invoice')}<input value={draft.invoice} maxLength={64} onChange={(event) => { field('invoice', event.target.value) }} /></label>
        <label>{t('handler')}<input value={draft.handler} maxLength={100} placeholder={t('handlerDefault')}
          onChange={(event) => { field('handler', event.target.value) }} /></label>
        <label>{t('memo')}<input value={draft.memo} maxLength={240} onChange={(event) => { field('memo', event.target.value) }} /></label>
      </details>
      {cents ? <p className={projected < 0 ? styles.warning : styles.muted} role="status">
        {t(projected < 0 ? 'insufficient' : 'projected', { amount: amountText(projected) })}</p> : null}
      {failure ? <p role="alert">{failure}</p> : null}
      <div className={styles.actions}>
        <Button variant="primary" type="submit" disabled={busy || !draft.summary.trim() || projected < 0}>{t('saveEntry')}</Button>
      </div>
    </form>
  </Modal>
}

function ReimburseForm({ t, reauth, account, today, preset, close, saved }: ModalActions & {
  readonly account: CashAccount
  readonly today: string
  readonly preset: string | null
}): ReactNode {
  const [pending, setPending] = useState<readonly CashEntry[] | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(preset ? [preset] : []))
  const [occurredOn, setOccurredOn] = useState(today)
  const [memo, setMemo] = useState('')
  const [entryId] = useState(newId)
  const { busy, failure, run } = useSubmit(t, reauth)
  useEffect(() => {
    const controller = new AbortController()
    void request<CashLedger>('cash/accounts/' + account.id + '/entries?status=pending', { signal: controller.signal })
      .then((result) => { setPending(result.items) }, () => { if (!controller.signal.aborted) setPending([]) })
    return () => { controller.abort() }
  }, [account.id])
  const selected = pending?.filter(item => chosen.has(item.id)) ?? []
  const total = selected.reduce((sum, item) => sum + item.cents, 0)
  const earliest = selected.reduce((latest, item) => item.occurred_on > latest ? item.occurred_on : latest, account.opened_on)
  function toggle(id: string, on: boolean): void {
    setChosen(current => toggled(current, id, on))
  }
  function submit(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      await post('cash/reimburse', { id: entryId, account_id: account.id, occurred_on: occurredOn, expense_ids: [...chosen], memo })
      saved(t('reimbursed', { amount: amountText(total) }), account.id, occurredOn)
    })
  }
  return <Modal open title={t('reimburse')} closeLabel={t('cancel')} description={t('reimburseHelp')}
    className={`hr-workbench-dialog ${styles.cashImportDialog ?? ''}`} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      {!pending ? <p role="status">{t('loading')}</p> : null}
      {pending && !pending.length ? <p>{t('noPending')}</p> : null}
      {pending?.length ? <div className={styles.pickList} role="group" aria-label={t('pendingTotal')}>
        <label className={styles.check}>
          <input type="checkbox" checked={chosen.size === pending.length} onChange={(event) => {
            setChosen(new Set(event.target.checked ? pending.map(item => item.id) : []))
          }} />{t('selectAll')}
        </label>
        {pending.map(item => <label key={item.id} className={styles.pickRow}>
          <input type="checkbox" checked={chosen.has(item.id)} onChange={(event) => { toggle(item.id, event.target.checked) }} />
          <span>{item.occurred_on}</span><span>{item.summary}</span><span className={styles.muted}>{item.category}</span>
          <span className={styles.ledgerAmount}>{amountText(item.cents)}</span>
        </label>)}
      </div> : null}
      <div className={styles.columns}>
        <label>{t('reimburseDate')}<input type="date" value={occurredOn} min={earliest} max={today}
          onChange={(event) => { setOccurredOn(event.target.value) }} required /></label>
        <label>{t('memo')}<input value={memo} maxLength={240} placeholder={t('reimburseMemo')} onChange={(event) => { setMemo(event.target.value) }} /></label>
      </div>
      <p role="status">{t('reimburseTotal', { count: selected.length, amount: amountText(total) })}</p>
      {failure ? <p role="alert">{failure}</p> : null}
      <Button variant="primary" type="submit" disabled={busy || !selected.length}>{t('confirmSave')}</Button>
    </form>
  </Modal>
}

function CloseForm({ t, reauth, account, ledger, month, reopen, close, saved }: ModalActions & {
  readonly account: CashAccount
  readonly ledger: CashLedger
  readonly month: string
  readonly reopen: boolean
}): ReactNode {
  const { busy, failure, run } = useSubmit(t, reauth)
  function submit(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      await post('cash/accounts/' + account.id + '/closings', { month, action: reopen ? 'reopen' : 'close' })
      saved(t(reopen ? 'reopened' : 'monthClosed', { month }), account.id)
    })
  }
  const title = t(reopen ? 'reopenMonth' : 'closeMonth', { month })
  return <Modal className="hr-workbench-dialog" open title={title} closeLabel={t('cancel')} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      {reopen ? <p>{t('reopenHint')}</p> : <>
        <dl className={styles.importDifference}>
          <div><dt>{t('carriedRow')}</dt><dd>{amountText(ledger.opening_cents)}</dd></div>
          <div><dt>{t('incomeColumn')}</dt><dd>{amountText(ledger.income_cents)}</dd></div>
          <div><dt>{t('spendColumn')}</dt><dd>{amountText(ledger.spent_cents)}</dd></div>
          <div><dt>{t('closingBalance')}</dt><dd>{amountText(ledger.closing_cents)}</dd></div>
        </dl>
        <p className={styles.muted}>{t('closeHint')}</p>
      </>}
      {failure ? <p role="alert">{failure}</p> : null}
      <Button type="submit" variant="primary" disabled={busy}>{t('confirm')}</Button>
    </form>
  </Modal>
}

function VoidForm({ t, reauth, entry, close, saved }: ModalActions & { readonly entry: CashEntry }): ReactNode {
  const [reason, setReason] = useState('')
  const { busy, failure, run } = useSubmit(t, reauth)
  function submit(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      await post('cash/entries/' + entry.id + '/void', { reason })
      saved(t('voided'))
    })
  }
  return <Modal className="hr-workbench-dialog" open title={t('voidTitle')} closeLabel={t('cancel')} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      <p>{entry.occurred_on} · {entry.summary} · {amountText(entry.cents)}</p>
      <p className={styles.muted}>{t(entry.kind === 'reimburse' ? 'voidReimburseHint' : 'voidHint')}</p>
      <label>{t('voidReason')}<input value={reason} maxLength={100} required onChange={(event) => { setReason(event.target.value) }} /></label>
      {failure ? <p role="alert">{failure}</p> : null}
      <Button type="submit" variant="primary" disabled={busy || !reason.trim()}>{t('confirm')}</Button>
    </form>
  </Modal>
}

function InvoiceForm({ t, reauth, entry, close, saved }: ModalActions & { readonly entry: CashEntry }): ReactNode {
  const [status, setStatus] = useState<'pending' | 'none'>(entry.invoice_status === 'pending' ? 'pending' : 'none')
  const [invoice, setInvoice] = useState(entry.invoice)
  const { busy, failure, run } = useSubmit(t, reauth)
  function submit(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      await post('cash/entries/' + entry.id + '/invoice', { status, invoice: invoice.trim() })
      saved(t('invoiceSaved'))
    })
  }
  return <Modal className="hr-workbench-dialog" open title={t('invoiceTitle')} closeLabel={t('cancel')} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      <p>{entry.occurred_on} · {entry.summary} · {amountText(entry.cents)}</p>
      <label>{t('invoice')}<input value={invoice} maxLength={64} onChange={(event) => { setInvoice(event.target.value) }} /></label>
      <label>{t('invoiceFormStatus')}<select value={invoice.trim() ? 'issued' : status} disabled={Boolean(invoice.trim())}
        onChange={(event) => { setStatus(event.target.value === 'pending' ? 'pending' : 'none') }}>
        <option value="none">{t('invoiceNone')}</option><option value="pending">{t('invoicePending')}</option>
        {invoice.trim() ? <option value="issued">{t('invoiceIssued')}</option> : null}</select></label>
      <p className={styles.muted}>{t('invoiceHelp')}</p>
      {failure ? <p role="alert">{failure}</p> : null}
      <Button type="submit" variant="primary" disabled={busy}>{t('confirmSave')}</Button>
    </form>
  </Modal>
}

function LinkForm({ t, reauth, account, entry, close, saved }: ModalActions & {
  readonly account: CashAccount
  readonly entry: CashEntry
}): ReactNode {
  const [pending, setPending] = useState<readonly CashEntry[] | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set())
  const { busy, failure, run } = useSubmit(t, reauth)
  useEffect(() => {
    const controller = new AbortController()
    void request<CashLedger>('cash/accounts/' + account.id + '/entries?status=pending', { signal: controller.signal })
      .then((result) => { setPending(result.items.filter(item => item.occurred_on <= entry.occurred_on)) },
        () => { if (!controller.signal.aborted) setPending([]) })
    return () => { controller.abort() }
  }, [account.id, entry.occurred_on])
  const total = (pending ?? []).filter(item => chosen.has(item.id)).reduce((sum, item) => sum + item.cents, 0)
  function toggle(id: string, on: boolean): void {
    setChosen(current => toggled(current, id, on))
  }
  function submit(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      await post('cash/entries/' + entry.id + '/link', { expense_ids: [...chosen] })
      saved(t('linkDone'))
    })
  }
  return <Modal open title={t('linkTitle')} closeLabel={t('cancel')} description={t('linkHelp')}
    className={`hr-workbench-dialog ${styles.cashImportDialog ?? ''}`} onClose={() => { if (!busy) close() }}>
    <form data-hr-form="" className={styles.form} onSubmit={submit}>
      <p><strong>{entry.occurred_on} · {entry.summary}</strong> · {t('linkTarget', { amount: amountText(entry.cents) })}</p>
      {!pending ? <p role="status">{t('loading')}</p> : null}
      {pending && !pending.length ? <p>{t('linkNone')}</p> : null}
      {pending?.length ? <div className={styles.pickList} role="group" aria-label={t('linkExpenses')}>
        {pending.map(item => <label key={item.id} className={styles.pickRow}>
          <input type="checkbox" checked={chosen.has(item.id)} onChange={(event) => { toggle(item.id, event.target.checked) }} />
          <span>{item.occurred_on}</span><span>{item.summary}</span><span className={styles.muted}>{item.category}</span>
          <span className={styles.ledgerAmount}>{amountText(item.cents)}</span>
        </label>)}
      </div> : null}
      <p role="status" className={total === entry.cents ? styles.muted : styles.warning}>
        {t('linkSelected', { count: String(chosen.size), amount: amountText(total) })}{total === entry.cents || !chosen.size ? '' : ' · ' + t('linkMismatch')}
      </p>
      {failure ? <p role="alert">{failure}</p> : null}
      <Button variant="primary" type="submit" disabled={busy || !chosen.size || total !== entry.cents}>{t('confirmSave')}</Button>
    </form>
  </Modal>
}
