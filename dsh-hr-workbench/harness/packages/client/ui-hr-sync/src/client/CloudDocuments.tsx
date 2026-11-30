/** Feishu associations, remote document metadata and permitted Base records. */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconCloseOutlineRegular, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import {
  HrApiError, changeCloud, lookupCandidateEmployee, prepareLedgerImport, readCloudPage, readCloudSources,
  saveCandidateLink,
  type CloudKind, type CloudLink, type CloudPage, type CloudRow, type CloudValue,
} from './api.ts'
import { CloudLinkEditor } from './CloudLinkEditor.tsx'
import { ReviewedContent } from './ReviewedContent.tsx'
import css from './SyncPage.module.css'
import catalogCss from './CloudCatalog.module.css'

type Copy = PropsLocale<'hrSync'>['t']
type Catalog = Awaited<ReturnType<typeof readCloudSources>>
const cloudTypes = { bitable: 'baseType', docx: 'docType', doc: 'docType', sheet: 'sheetType', file: 'fileType' } as const
const associationName = (link: CloudLink): string => link.table_title || link.label

/**
 * Display linked Feishu documents and the actions allowed for the current account.
 * @param props - workbench session, navigation, shared menus and translations.
 * @returns the document catalog and active record view.
 */
export function CloudDocuments({ t, epoch, reauth, navigate, renderFactorySlot, initialFilter }: PropsRuntime<'hr.page'> & PropsLocale<'hrSync'> & PropsRenderFactories): ReactNode {
  const [initialLink, initialBatch] = initialFilter.split(':', 2)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [selected, setSelected] = useState<string | null>(initialLink || null)
  const [viewId, setViewId] = useState<string | null>(null)
  const [editor, setEditor] = useState<{ link: CloudLink | null } | null>(null)
  const [removing, setRemoving] = useState<CloudLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [version, setVersion] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const [listError, setListError] = useState('')
  const [livePreview,setLivePreview]=useState(false)
  const groups=new Map<string,CloudLink[]>()
  for (const link of catalog?.links ?? []) {
    const group = groups.get(link.document_group) ?? []
    group.push(link)
    groups.set(link.document_group, group)
  }
  useEffect(() => {
    const controller = new AbortController()
    setListError('')
    void readCloudSources(controller.signal).then((data) => { if (!controller.signal.aborted) setCatalog(data) }, (err: unknown) => {
      if (controller.signal.aborted) return
      if (err instanceof HrApiError && err.status === 401) reauth()
      else setListError(err instanceof Error ? err.message : t('cloudLoadFailed'))
    })
    return () => { controller.abort() }
  }, [epoch, version, reauth, t])
  const onRead = useCallback((key: string, revision: number, at: string) => {
    setCatalog(prev => prev ? {
      ...prev, links: prev.links.map(link => link.id === key && link.revision === revision ? { ...link, synced_at: at } : link),
    } : prev)
  }, [])
  function requestRemoval(link: CloudLink): void {
    setError('')
    setNotice('')
    setRemoving(link)
  }
  function renderTableRemove(link: CloudLink): ReactNode {
    const label = t('cloudRemoveTable', { name: associationName(link) })
    return <Tooltip label={label} side="top" disabled={busy || removing !== null} portal>
      <button type="button" className={catalogCss.tableRemove} aria-label={label} disabled={busy} onClick={() => requestRemoval(link)}>
        <IconCloseOutlineRegular size={14} aria-hidden="true" />
      </button>
    </Tooltip>
  }
  async function perform(link: CloudLink, operation: 'refresh' | 'remove'): Promise<void> {
    setBusy(true); setError(''); setNotice('')
    try {
      await changeCloud(link, operation)
      if (operation === 'remove') {
        setRemoving(null)
        setCatalog(prev => prev ? { ...prev, links: prev.links.filter(item => item.id !== link.id) } : prev)
        const current = catalog?.links.find(item => item.id === selected) ?? catalog?.links[0]
        if (current?.id === link.id) {
          const next = groups.get(link.document_group)?.find(item => item.id !== link.id)
          setSelected(next?.id ?? null)
          setViewId(null)
          setLivePreview(false)
        }
      } else if (link.id === selected) setRefreshKey(n => n + 1)
      setNotice(operation === 'remove' ? t('cloudRemoved', { name: associationName(link) }) : t('cloudRefreshed', { name: link.label }))
      setVersion(n => n + 1)
    } catch (err) {
      if (err instanceof HrApiError && err.status === 401) reauth()
      else setError(err instanceof Error ? err.message : t('cloudLoadFailed'))
      if (err instanceof HrApiError && [404, 409].includes(err.status)) setVersion(n => n + 1)
    } finally { setBusy(false) }
  }
  return <div className={catalogCss.page}>
    <header className={catalogCss.head}><div><h1>{t('cloudDocuments')}</h1>{catalog ? <span className={catalogCss.meta}>{t('linkedCount', { count:groups.size })}</span> : null}</div>
      {catalog?.can_manage && catalog.configured ? <Button variant="primary" onClick={() => { setNotice(''); setError(''); setEditor({ link:null }) }}>{t('cloudAdd')}</Button> : null}
    </header>
    {listError ? <div role="alert">{listError} <Button variant="outline" onClick={() => setVersion(n => n + 1)}>{t('retry')}</Button></div> : null}
    {!catalog && !listError ? <p role="status">{t('cloudLoading')}</p> : null}
    {notice ? <p role="status" className={catalogCss.meta}>{notice}</p> : null}
    {error && !removing ? <p role="alert" className={catalogCss.problem}>{error}</p> : null}
    {catalog && !catalog.links.length ? <p className={catalogCss.empty}>{t(catalog.configured ? 'cloudNoLinks' : 'cloudUnconfigured')}</p> : null}
    {catalog && catalog.links.length > 0 ? (() => {
      const link = catalog.links.find(item => item.id === selected) ?? catalog.links[0]
      if (!link) return null
      const group = groups.get(link.document_group) ?? [link]
      const base = link.can_preview
      const showTableSwitcher = group.length > 1 || (link.source_type === 'bitable' && catalog.can_manage)
      const view = link.views.find(item => item.id === viewId) ?? link.views[0]
      const readable = base || link.source_type === 'docx' || link.source_type === 'sheet'
      function selectDocument(id: string): void {
        setSelected(id); setViewId(null); setLivePreview(false); setNotice(''); setError('')
      }
      return <>
        <DocumentTabs t={t} documents={[...groups.values()].flatMap(entries => entries.slice(0, 1))}
          active={link.document_group} onSelect={selectDocument} />
        <section className={catalogCss.card} aria-label={link.source_title}>
          <div className={catalogCss.linkHead}>
            <div className={catalogCss.titleBlock}>
              <span className={catalogCss.kindPill} data-kind={link.source_type}>{t(cloudTypes[link.source_type])}</span>
              <h2>{link.source_title}</h2>
            </div>
            <div className={catalogCss.actions}>
              <a className={catalogCss.pillLink} href={link.url} target="_blank" rel="noreferrer">{t('cloudOpenInFeishu')}<span aria-hidden="true">↗</span></a>
              {catalog.can_manage ? renderFactorySlot('hr.ui.more', { label:t('cloudManage'), disabled:busy,
                items:[{ id:'metadata',label:t('rvSyncMeta') },{ id:'edit',label:t('cloudEdit') },{ id:'remove',label:t('cloudRemove'), danger:true }],
                onSelect:(id) => {setError(''); setNotice(''); if(id==='metadata') void perform(link,'refresh'); else if(id==='edit') setEditor({ link }); else requestRemoval(link)},
              }) : null}
            </div>
          </div>
          {showTableSwitcher || base ? <div className={catalogCss.modeBar}>
            {showTableSwitcher ? (group.length <= 4
              ? <div className={catalogCss.tableChips} role="group" aria-label={t('cloudTable')}>
                <span className={catalogCss.barLabel}>{t('cloudTable')}</span>
                {group.map(entry => <div key={entry.id} className={catalogCss.tableChip} data-selected={entry.id === link.id}>
                  <button type="button" className={catalogCss.tableChoice} aria-pressed={entry.id === link.id} title={associationName(entry)}
                    onClick={() => { if (entry.id !== link.id) selectDocument(entry.id) }}>{associationName(entry)}</button>
                  {catalog.can_manage ? renderTableRemove(entry) : null}
                </div>)}
              </div>
              : <div className={catalogCss.tableChips}>
                <label className={catalogCss.pillSelect}><span className={catalogCss.barLabel}>{t('cloudTable')}</span>
                  <select value={link.id} onChange={e => selectDocument(e.target.value)}>
                    {group.map(entry => <option key={entry.id} value={entry.id}>{associationName(entry)}</option>)}
                  </select>
                </label>
                {catalog.can_manage ? renderTableRemove(link) : null}
              </div>)
              : null}
            {base ? <button type="button" className={catalogCss.previewToggle} aria-pressed={livePreview} onClick={() => setLivePreview(value => !value)}>
              <span aria-hidden="true">{livePreview ? '←' : '◉'}</span>{t(livePreview ? 'rvWorkspace' : 'rvSourcePreview')}</button> : null}
          </div> : null}
          {readable && !livePreview ? <ReviewedContent key={link.id+':'+link.revision+':'+refreshKey} link={link} t={t} reauth={reauth}
            initialBatch={link.id === initialLink ? initialBatch : undefined}
            onEditFields={catalog.can_manage ? () => setEditor({ link }) : undefined}/> : null}
          {!readable ? <p className={catalogCss.meta}>{t('cloudOriginalHint')}</p> : null}
          {base && livePreview ? <>
            <div className={catalogCss.views} role="group" aria-label={t(link.id === 'recruitment' ? 'cloudRecruitmentViews' : 'cloudTableViews')}>
              {link.views.map(item => <Button key={item.id} size="sm" variant={item.id === view?.id ? 'primary' : 'outline'}
                aria-pressed={item.id === view?.id} onClick={() => setViewId(item.id)}>{item.label}</Button>)}
              <a href={view?.url ?? link.url} target="_blank" rel="noreferrer">{t('cloudOpenInFeishu')}</a>
            </div>
            <DocumentPage key={`${epoch}:${link.id}:${link.revision}:${view?.id ?? ''}:${refreshKey}`} kind={link.id}
              label={view?.label ?? link.label} viewId={view?.id} t={t} reauth={reauth}
              onRead={onRead} revision={link.revision} showCandidateLink={link.candidate_linking}
              openBatch={link.ledger_intake ? id => navigate('imports', id) : undefined} />
          </> : null}
        </section></>
    })() : null}
    {editor ? <CloudLinkEditor t={t} link={editor.link} reauth={reauth} close={() => setEditor(null)} saved={(id) => {
      setEditor(null); setSelected(id); setViewId(null); setLivePreview(false); setNotice(t('cloudSaved')); setVersion(n => n + 1)
    }} /> : null}
    <Modal className="hr-workbench-dialog" open={removing !== null} title={t('cloudRemove')} closeLabel={t('close')} onClose={() => { if (!busy) setRemoving(null) }}>
      {removing ? <div className={catalogCss.form} data-hr-form=""><p>{t('cloudRemovePrompt', { name: associationName(removing) })}</p>
        {error ? <p role="alert" className={catalogCss.problem}>{error}</p> : null}
        <div className={catalogCss.actions}><Button data-modal-autofocus variant="outline" disabled={busy} onClick={() => setRemoving(null)}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={() => { void perform(removing,'remove') }}>{t('cloudConfirmRemove')}</Button></div>
      </div> : null}
    </Modal>
  </div>
}

/** How many documents stay on the tab row before the rest move to the "more" list. */
const VISIBLE_TABS = 5
const markOf = (type: CloudLink['source_type']): 'baseMark' | 'sheetMark' | 'docMark' => type === 'bitable' ? 'baseMark' : type === 'sheet' ? 'sheetMark' : 'docMark'

/**
 * One row of document tabs. Past {@link VISIBLE_TABS} the rest sit behind a searchable "more" list,
 * and the open document always keeps its tab.
 * @param props - one link per document, the open document's group and the selection callback.
 * @returns the tab row.
 */
function DocumentTabs({ t, documents, active, onSelect }: {
  readonly t: Copy
  readonly documents: readonly CloudLink[]
  readonly active: string
  readonly onSelect: (id: string) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent): void => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', escape) }
  }, [open])
  const overflow = documents.length > VISIBLE_TABS
  let shown = overflow ? documents.slice(0, VISIBLE_TABS - 1) : documents
  if (overflow && !shown.some(item => item.document_group === active)) {
    const current = documents.find(item => item.document_group === active)
    if (current) shown = [...shown.slice(0, -1), current]
  }
  const needle = filter.trim().toLocaleLowerCase()
  const listed = documents.filter(item => !needle || item.source_title.toLocaleLowerCase().includes(needle))
  const tab = (item: CloudLink): ReactNode => {
    const current = item.document_group === active
    return <button type="button" key={item.document_group} aria-current={current ? 'page' : undefined} title={item.source_title}
      onClick={() => { if (!current) onSelect(item.id) }}>
      <span className={catalogCss.fileMark} data-kind={item.source_type} aria-hidden="true">{t(markOf(item.source_type))}</span>
      <span className={catalogCss.tabTitle}>{item.source_title}</span>
    </button>
  }
  return <nav className={catalogCss.documentTabs} aria-label={t('linkedDocs')}>
    {shown.map(tab)}
    {overflow ? <div className={catalogCss.moreDocs} ref={box}>
      <button type="button" aria-expanded={open} aria-haspopup="dialog" onClick={() => { setOpen(value => !value); setFilter('') }}>
        {t('cloudAllDocs', { count: documents.length })}<span aria-hidden="true">▾</span>
      </button>
      {open ? <div className={catalogCss.docMenu} role="dialog" aria-label={t('linkedDocs')}>
        <input type="search" autoFocus value={filter} placeholder={t('cloudFindDoc')} aria-label={t('cloudFindDoc')}
          onChange={(event) => { setFilter(event.target.value) }} />
        <div className={catalogCss.docMenuList}>
          {listed.map(item => <button type="button" key={item.document_group} aria-current={item.document_group === active ? 'page' : undefined}
            onClick={() => { setOpen(false); if (item.document_group !== active) onSelect(item.id) }}>
            <span className={catalogCss.fileMark} data-kind={item.source_type} aria-hidden="true">{t(markOf(item.source_type))}</span>
            <span className={catalogCss.tabTitle}>{item.source_title}</span>
          </button>)}
          {listed.length ? null : <p className={catalogCss.meta}>{t('cloudNoDocMatch')}</p>}
        </div>
      </div> : null}
    </div> : null}
  </nav>
}

function DocumentPage({ kind, label, viewId, revision, onRead, showCandidateLink, t, reauth, openBatch }: {
  readonly kind: CloudKind
  readonly label: string
  readonly viewId: string | undefined
  readonly revision: number
  readonly onRead: (key: string, revision: number, at: string) => void
  readonly showCandidateLink: boolean
  readonly t: Copy
  readonly reauth: () => void
  readonly openBatch: ((id: string) => void) | undefined
}): ReactNode {
  const [cursors, setCursors] = useState<readonly (string | null)[]>([null])
  const [page, setPage] = useState<CloudPage | null>(null)
  const [problem, setProblem] = useState('')
  const [reload, setReload] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [outcome, setOutcome] = useState<{ message: string; error: boolean } | null>(null)
  const [candidate, setCandidate] = useState<CloudRow | null>(null)
  const cursor = cursors.at(-1) ?? null

  useEffect(() => {
    const controller = new AbortController()
    setProblem('')
    setPage(null)
    setOutcome(null)
    void readCloudPage(kind, cursor, controller.signal, viewId).then((data) => {
      if (controller.signal.aborted) return
      setPage(data); onRead(kind, revision, data.synced_at)
    }, (error) => {
      if (controller.signal.aborted) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setProblem(error instanceof Error ? error.message : t('cloudLoadFailed'))
    })
    return () => { controller.abort() }
  }, [kind, cursor, reload, reauth, t, viewId, revision, onRead])

  function turn(nextCursors: readonly (string | null)[]): void {
    setPage(null)
    setCursors(nextCursors)
  }

  async function submit(): Promise<void> {
    setSubmitting(true)
    setOutcome(null)
    try {
      const batch = await prepareLedgerImport(cursor)
      if (batch.batch_id) openBatch?.(batch.batch_id)
      else setOutcome({ message: t('cloudNoChanges'), error: false })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setOutcome({ message: error instanceof Error ? error.message : t('cloudLoadFailed'), error: true })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      {problem ? <div role="alert" className={css.cloudActions}>
        <span>{problem}</span>
        <Button variant="outline" onClick={() => { setReload(value => value + 1) }}>{t('retry')}</Button>
      </div> : null}
      {!page && !problem ? <p role="status">{t('cloudLoading')}</p> : null}
      {page?.items.length ? <div className={css.cloudScroller} tabIndex={0} role="region" aria-label={label}>
        <table className={css.cloudTable}>
          <thead><tr>
            {page.columns.map(column => <th key={column.id} scope="col">{column.label}</th>)}
            {showCandidateLink ? <th scope="col">{t('candidateLink')}</th> : null}
          </tr></thead>
          <tbody>
            {page.items.map(item => (
              <tr key={item.id}>{page.columns.map(column => (
                <td key={column.id}>
                  {valueText(item.cells[column.id], t)}
                </td>
              ))}
              {showCandidateLink ? <td>
                {item.link ? <span>{t('candidateLinked', { number: item.link.number })}</span> : null}
                {item.can_link ? <> <button type="button" className={css.textButton} onClick={() => { setCandidate(item) }}>
                  {t(item.link ? 'candidateChange' : 'candidateAdd')}
                </button></> : null}
              </td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div> : null}
      {candidate ? <CandidateDialog row={candidate} t={t} reauth={reauth}
        label={valueText(Object.values(candidate.cells)[0], t)}
        close={() => { setCandidate(null) }} saved={() => {
          setCandidate(null)
          setReload(value => value + 1)
        }} /> : null}
      {page && !page.items.length ? <p>{t('cloudEmpty')}</p> : null}
      {outcome ? <p role={outcome.error ? 'alert' : 'status'}>{outcome.message}</p> : null}
      {page ? <div className={css.cloudActions}>
        <Button variant="outline" disabled={submitting || cursors.length === 1} onClick={() => { turn(cursors.slice(0, -1)) }}>{t('cloudPrev')}</Button>
        <span>{t('cloudPage', { number: cursors.length })}</span>
        <Button variant="outline" disabled={submitting || !page.next} onClick={() => { turn([...cursors, page.next]) }}>{t('cloudNext')}</Button>
        {openBatch && page.items.length ? <Button variant="primary" disabled={submitting} onClick={() => { void submit() }}>
          {t('cloudPrepare')}
        </Button> : null}
      </div> : null}
    </>
  )
}

function CandidateDialog({ row, label, t, reauth, close, saved }: {
  readonly row: CloudRow
  readonly label: string
  readonly t: Copy
  readonly reauth: () => void
  readonly close: () => void
  readonly saved: () => void
}): ReactNode {
  const [number, setNumber] = useState(row.link?.number ?? '')
  const [match, setMatch] = useState<{ name: string; number: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setBusy(true)
    setProblem('')
    try {
      if (match) {
        await saveCandidateLink(row, match.number)
        saved()
      } else {
        setMatch(await lookupCandidateEmployee(number.trim()))
      }
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setProblem(error instanceof Error ? error.message : t('cloudLoadFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal className="hr-workbench-dialog" open title={t('candidateAdd')} closeLabel={t('candidateCancel')} onClose={() => { if (!busy) close() }}>
      <form className={css.cloudActions} onSubmit={(event) => { void submit(event) }}>
        <span>{label}</span>
        <label>{t('candidateNumber')}
          <input className={css.input} value={number} required maxLength={80} disabled={busy}
            onChange={(event) => { setNumber(event.target.value); setMatch(null) }} />
        </label>
        {match ? <p role="status">{t('candidateMatch', match)}</p> : null}
        {problem ? <p role="alert">{problem}</p> : null}
        <div className={css.cloudActions}>
          <Button variant="outline" disabled={busy} onClick={close}>{t('candidateCancel')}</Button>
          <Button variant="primary" type="submit" disabled={!number.trim() || busy}>
            {t(match ? 'candidateConfirm' : 'candidateLookup')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function valueText(value: CloudValue | undefined, t: Copy): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return t(value ? 'cloudYes' : 'cloudNo')
  return String(value)
}
