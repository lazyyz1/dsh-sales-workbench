/** Review Feishu metadata before associating a document or changing its source. */
import { Fragment, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, cloudReviewApi, inspectCloud, saveCloud, type CloudInspection, type CloudLink, type CloudTarget } from './api.ts'
import css from './CloudCatalog.module.css'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

const MAX_DISPLAY_FIELDS = 40

/**
 * Maintain a draft association in the signed-in workbench.
 * @param props - current association, session recovery and completion callbacks.
 * @returns the metadata review and save dialog.
 */
export function CloudLinkEditor({ link, t, reauth, close, saved }: PropsLocale<'hrSync'> & {
  readonly link: CloudLink | null
  readonly reauth: () => void
  readonly close: () => void
  readonly saved: (id: string) => void
}): ReactNode {
  const formId = useId()
  const [draftId] = useState(() => randomUUID())
  const [label, setLabel] = useState(link?.label ?? '')
  const [url, setUrl] = useState(link?.url ?? '')
  const [editSource, setEditSource] = useState(!link)
  const [info, setInfo] = useState<CloudInspection | null>(null)
  const [fields, setFields] = useState<ReadonlySet<string>>(new Set())
  const [operation, setOperation] = useState<'inspect' | 'save' | null>(null)
  const busy = operation !== null
  const [error, setError] = useState('')
  const [query,setQuery]=useState('')
  const [catalog,setCatalog]=useState<readonly { title:string;url:string;kind:string;location:string }[]>([])
  const [catalogOpen,setCatalogOpen]=useState(!link)
  const [loadingCatalog,setLoadingCatalog]=useState(!link)
  const [cursor,setCursor]=useState<string|null>(null)
  const [scanInfo,setScanInfo]=useState<{ documents:number;places:number }|null>(null)
  const [folderLink,setFolderLink]=useState('')
  useEffect(()=>{
    if(!catalogOpen)return
    setLoadingCatalog(true)
    const abort=new AbortController()
    void cloudReviewApi<{ items:typeof catalog;warnings:string[];stats:{ documents:number;places:number } }>('catalog?scan=true',undefined,abort.signal).then((result)=>{
      if(!abort.signal.aborted){const items=result.items.filter(item=>item.kind!=='file' && item.kind!=='doc');setCatalog(items);setScanInfo({ documents:items.length,places:new Set(items.map(item=>item.location)).size });setError(result.warnings.join(' · '))}
    }).catch((e:unknown)=>{if(!abort.signal.aborted)report(e)}).finally(()=>{if(!abort.signal.aborted)setLoadingCatalog(false)})
    return ()=>abort.abort()
  },[catalogOpen])
  async function scan(folder:string):Promise<void> {
    setOperation('inspect');setError('');setLoadingCatalog(true)
    try {
      const params=new URLSearchParams({ scan:'true' })
      if(folder.trim())params.set('folder_url',folder.trim())
      const result=await cloudReviewApi<{ items:typeof catalog;warnings:string[] }>('catalog?'+params)
      const items=[...new Map([...catalog,...result.items.filter(item=>item.kind!=='file' && item.kind!=='doc')].map(item=>[item.url,item])).values()]
      setCatalog(items);setScanInfo({ documents:items.length,places:new Set(items.map(item=>item.location)).size });setError(result.warnings.join(' · '))
      if(folder.trim())setFolderLink('')
    }catch(problem){report(problem)}finally{setOperation(null);setLoadingCatalog(false)}
  }
  /** A pasted folder link is scanned; a pasted document link is chosen straight away. */
  function openLink(link:string):void {
    const text=link.trim()
    if(!text)return
    if(/\/drive\/folder\//.test(text)){void scan(text);return}
    setUrl(text);setCatalogOpen(false);setFolderLink('');void inspect(null,text)
  }
  async function chooseSource(search:boolean, more=false):Promise<void> {
    setOperation('inspect');setError('')
    try {
      const params=new URLSearchParams({ q:query,search:String(search),page_token:more ? cursor ?? '' : '' })
      const result=await cloudReviewApi<{ items:typeof catalog;warnings:string[];next:string|null }>('catalog?'+params)
      setCatalog(prev=>[...new Map([...prev,...result.items.filter(item=>item.kind!=='file' && item.kind!=='doc')].map(item=>[item.url,item])).values()])
      setCursor(result.next);setCatalogOpen(true);setError(result.warnings.join(' · '))
    }catch(problem){report(problem)}finally{setOperation(null)}
  }
  function report(problem: unknown): void {
    if (problem instanceof HrApiError && problem.status === 401) reauth()
    else setError(problem instanceof Error ? problem.message : t('cloudLoadFailed'))
  }
  async function inspect(table: string | null, source=url): Promise<void> {
    setOperation('inspect'); setError(''); setInfo(null)
    try {
      const result = await inspectCloud(source.trim(), table)
      const same = link && result.source_url === link.source_url && result.table_id === link.table_id
      setInfo(result)
      if (!link || !label.trim()) setLabel(result.source_title.slice(0, 100))
      const chosen = same ? link.columns.filter(old => result.columns.some(col => col.id === old.id))
        : result.columns.slice(0, MAX_DISPLAY_FIELDS)
      setFields(new Set(chosen.map(col => col.id)))
    } catch (problem) { report(problem) } finally { setOperation(null) }
  }
  function choose(id: string, selected: boolean): void {
    setFields((previous) => {
      const next = new Set(previous)
      if (selected) next.add(id)
      else next.delete(id)
      return next
    })
  }
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy || !allowed) return
    setOperation('save'); setError('')
    const target: CloudTarget | null = editSource && info ? {
      url: url.trim(), table_id: info.table_id || null, columns: [...fields].map(id => ({ id })),
    } : null
    try { saved((await saveCloud(draftId, link, label.trim(), target)).id) }
    catch (problem) { report(problem) } finally { setOperation(null) }
  }
  const allowed = Boolean(label.trim()) && !catalogOpen
    && (!editSource || (info !== null && fields.size <= MAX_DISPLAY_FIELDS))
  const source = catalogOpen ? null : info ?? (!editSource ? link : null)
  return <Modal open title={t(link ? 'cloudEdit' : 'cloudAdd')} className={`hr-workbench-dialog ${css.dialog ?? ''}`} contentClassName={css.editorContent ?? ''}
    closeLabel={t('close')} onClose={() => { if (!busy) close() }}
    footer={<div className={css.editorFooter}>
      {link && !editSource ? <Button variant="ghost" onClick={() => { setEditSource(true); void inspect(link.table_id || null) }}>
        {t(link.source_type === 'bitable' ? 'cloudEditSource' : 'cloudEditOriginal')}
      </Button> : null}
      {editSource && !catalogOpen ? <Button variant="ghost" disabled={busy} onClick={() => {
        setQuery(''); setCatalogOpen(true); setCursor(null); setError('')
      }}>{t('newSource')}</Button> : null}
      {catalogOpen && info ? <Button variant="ghost" disabled={busy} onClick={() => {
        setCatalogOpen(false); setError('')
      }}>{t('cloudBackToSettings')}</Button> : null}
      <div className={css.editorActions}>
        <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button type="submit" form={formId} variant="primary" disabled={!allowed || busy}>{t('cloudSave')}</Button>
      </div>
    </div>}>
    <form id={formId} className={css.form} data-hr-form="" onSubmit={(event) => { void submit(event) }}>
      {source ? <div className={css.sourceHeading}>
        <span className={css.meta}>{t('cloudSourceDocument')}</span>
        <strong>{source.source_title}</strong>
        {!editSource && link?.table_title ? <span className={css.meta}>{link.table_title}{' · '}
          {t('cloudFieldCount', { count: link.columns.length })}</span> : null}
      </div> : null}
      {link && !catalogOpen ? <label>{t('cloudLabel')}<input value={label} required maxLength={100} disabled={busy}
        onChange={(event) => { setLabel(event.target.value) }} /></label> : null}
      {editSource ? <>
        {catalogOpen ? <>
          <label>{t('selectSource')}<input type="search" placeholder={t('catalogSearch')} value={query} disabled={busy}
            onChange={(e)=>{setQuery(e.target.value);setCursor(null)}} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();if(!busy && !loadingCatalog && query.trim())void chooseSource(true)}}}/></label>
          {query.trim() ? <Button variant="outline" disabled={busy || loadingCatalog} onClick={()=>void chooseSource(true)}>{t('catalogSearch')}</Button> : null}
          <div className={css.scanBar}>
            <span role="status">{loadingCatalog ? t('scanning') : scanInfo ? t('scanDone', { count:scanInfo.documents,places:scanInfo.places }) : ''}</span>
            <Button size="sm" variant="outline" disabled={busy || loadingCatalog} onClick={()=>void scan('')}>{t('scanAgain')}</Button>
          </div>
          <div className={css.scanBar}>
            <input type="url" aria-label={t('scanFolderPlaceholder')} placeholder={t('scanFolderPlaceholder')} value={folderLink} disabled={busy}
              onChange={e=>setFolderLink(e.target.value)} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();if(!busy && folderLink.trim())openLink(folderLink)}}}/>
            <Button size="sm" variant="outline" disabled={busy || loadingCatalog || !folderLink.trim()} onClick={()=>openLink(folderLink)}>{t('scanFolderButton')}</Button>
          </div>
          <small className={css.meta}>{t('scanTip')}</small>
          <div className={css.pickerList}>
            {(()=>{
              const wanted=query.trim().toLocaleLowerCase()
              const groups=new Map<string,typeof catalog>()
              for (const item of catalog.filter(entry => entry.title.toLocaleLowerCase().includes(wanted))) {
                groups.set(item.location, [...(groups.get(item.location) ?? []), item])
              }
              return [...groups].map(([place,items])=><Fragment key={place}>
                <h4 className={css.pickerGroup}>{place} · {items.length}</h4>
                {items.map(item=><button key={item.url} type="button" disabled={busy} onClick={()=>{
                  setUrl(item.url);setCatalogOpen(false);setLabel(item.title.slice(0,100));void inspect(null,item.url)
                }}><span>{item.title}</span><small>{t(item.kind==='bitable'?'baseType':item.kind==='sheet'?'sheetType':'docType')}</small></button>)}
              </Fragment>)
            })()}
            {!loadingCatalog && !catalog.some(item=>item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ? t('catalogEmpty') : null}
            {cursor ? <Button disabled={busy} onClick={()=>void chooseSource(true,true)}>{t('cloudNext')}</Button> : null}
          </div>
        </> : null}
        {!catalogOpen && info?.source_type === 'bitable' ? <div className={css.structure}>
          <label>{t('cloudTable')}<select value={info.table_id} disabled={busy} onChange={(event) => { void inspect(event.target.value) }}>
            {info.tables.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <details className={css.fieldSettings} open>
            <summary className={css.fieldSummary}>{t('cloudFields')}{' '}
              <span className={css.meta}>{t('cloudFieldCount', { count: fields.size })}</span>
            </summary>
            <p className={css.meta}>{t('cloudFieldHint', { max: MAX_DISPLAY_FIELDS })}</p>
            <div className={css.fieldChoices} role="group" aria-label={t('cloudFields')}>
              {info.columns.map((col) => {
                const selected = fields.has(col.id)
                return <label className={css.fieldName} key={col.id}>
                  <input type="checkbox" checked={selected} disabled={busy || (!selected && fields.size >= MAX_DISPLAY_FIELDS)}
                    onChange={(event) => { choose(col.id, event.target.checked) }} />
                  <span>{col.label}</span>
                </label>
              })}
            </div>
          </details>
          {info.views.length ? <p className={css.meta}>{info.views.map(view => view.label).join(' · ')}</p> : null}
        </div> : null}
      </> : null}
      {error ? <p role="alert" className={css.problem}>{error}</p> : null}
      {operation ? <p role="status">{t(operation === 'inspect' ? 'cloudInspecting' : 'cloudSaving')}</p> : null}
    </form>
  </Modal>
}
