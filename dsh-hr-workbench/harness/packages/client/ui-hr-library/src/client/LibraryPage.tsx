/** The Library page: search, category filter, the list of originals, and an inline preview. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, FileTypeIcon, IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { fileAddress, previewAddress, type HrLibraryItem, type LibraryQuery, type LibraryView } from './api.ts'
import { LibraryEditor, type DocumentEdit } from './LibraryEditor.tsx'
import type { LibrarySnapshot } from './library-source.ts'
import css from './LibraryPage.module.css'
import { MaterialGaps } from './MaterialGaps.tsx'

/** Data and commands injected into the page. */
export interface LibraryInjected {
  readonly hooks: { readonly library: HostObservable<LibrarySnapshot> }
  readonly load: (query: LibraryQuery, reauth: () => void) => void
}

type LibraryPageProps = PropsRuntime<'hr.page'> & PropsLocale<'hrLibrary'> & InjectFace<LibraryInjected> & PropsRenderFactories

/** A file name the icon can classify when the title carries no extension. */
function iconPath(item: HrLibraryItem): string {
  if (/\.[A-Za-z0-9]{2,5}$/.test(item.title)) return item.title
  const kind = item.kind.toLowerCase()
  return kind.includes('word') ? 'file.docx' : kind.includes('excel') ? 'file.xlsx' : kind.includes('pdf') ? 'file.pdf'
    : kind.includes('图片') || kind.includes('image') ? 'file.png' : item.title
}

// The service stores times in UTC and the workbench shows them in Singapore time, like its other pages.
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' })
const views = ['employee', 'office', 'archived'] as const
const viewLabels = { employee: 'employeeMaterials', office: 'office', archived: 'archivedDocuments' } as const
const emptyLabels = { employee: 'emptyEmployeeLibrary', office: 'emptyOfficeLibrary', archived: 'emptyArchive' } as const

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
}

/** Stable tone index 0-4 for a category label, so the same category always gets the same color. */
function toneOf(category: string): number {
  let sum = 0
  for (const char of category) sum += char.charCodeAt(0)
  return sum % 5
}

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, and the injected source.
 * @returns the page element.
 */
export function LibraryPage({
  t, actor, epoch, reauth, initialFilter, useLibrary, load, navigate, renderFactorySlot,
}: LibraryPageProps): ReactNode {
  const state = useLibrary(snapshot => snapshot)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<LibraryQuery>(() => {
    const link = /^(active|archived):(employee|office):([a-f0-9]{32})?$/.exec(initialFilter)
    const archived = actor.review_employee_imports === true && link?.[1] === 'archived'
    return {
      q: '', category: '', employee: link ? link[3] ?? '' : initialFilter === 'gaps' ? '' : initialFilter, page: 1,
      view: archived ? 'archived' : link?.[2] === 'office' ? 'office' : 'employee',
      ...(archived && link?.[2] === 'office' ? { archivedSection: 'office' as const } : {}),
    }
  })
  const [notice, setNotice] = useState('')
  const [gaps, setGaps] = useState(() => initialFilter === 'gaps' && actor.review_employee_imports === true)
  const [editing, setEditing] = useState<DocumentEdit | null>(null)
  const [previewing, setPreviewing] = useState<{ readonly item: HrLibraryItem; readonly printOnOpen: boolean } | null>(null)
  const archived = filter.view === 'archived'
  useEffect(() => { load(filter, reauth) }, [epoch, filter])

  function selectView(view: LibraryView): void {
    setQuery('')
    setNotice('')
    setFilter({ view, q: '', category: '', employee: '', page: 1 })
  }

  if (gaps) {
    return <div className={css.page}>
      <MaterialGaps t={t} reauth={reauth} renderFactorySlot={renderFactorySlot} onBack={() => { setGaps(false) }}
        openEmployee={(id) => { navigate('roster', id) }} />
    </div>
  }
  const canViewGaps = actor.review_employee_imports === true
  const canUpload = state.status === 'ready' && !archived && (filter.view === 'employee' || actor.maintain_templates)
  return (
    <div className={css.page}>
      <header className={css.heading}>
        <div>
          <h1 className={css.title}>{t('title')}</h1>
          <p className={css.note}>{t('subtitle')}</p>
        </div>
        {canViewGaps || canUpload ? <div className={css.headerActions}>
          {canViewGaps ? <Button variant="outline" onClick={() => { setGaps(true) }}>{t('gaps')}</Button> : null}
          {canUpload ? <Button variant="primary" onClick={() => {
            setNotice(''); setEditing({ kind: 'upload', section: filter.view === 'office' ? 'office' : 'employee', employee: filter.employee })
          }}>{t('upload')}</Button> : null}
        </div> : null}
      </header>
      <div className={css.sections} role="group" aria-label={t('destination')}>
        {views.filter(view => view !== 'archived' || actor.review_employee_imports).map(view =>
          <button key={view} type="button" aria-pressed={filter.view === view} onClick={() => { selectView(view) }}>
            {t(viewLabels[view])}
            {state.status === 'ready' && state.data.tab_counts ? <span>{state.data.tab_counts[view]}</span> : null}
          </button>)}
      </div>
      {notice ? <p className={css.note} role="status">{notice}</p> : null}
      {state.status === 'loading' ? <section className={css.list}>{renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 6 })}</section> : null}
      {state.status === 'error' ? (
        <section className={css.list}>
          {renderFactorySlot('hr.ui.state', { kind: 'error', message: state.message, action: { label: t('retry'), onClick: () => { load(filter, reauth) } } })}
        </section>
      ) : null}
      {state.status === 'ready' ? (
        <>
          {state.data.incomplete ? <p className={css.warning} role="status">{t('incomplete')}</p> : null}
          <section className={css.list} aria-label={t('title')}>
            <form className={css.filters} onSubmit={(event) => {
              event.preventDefault()
              setFilter({ ...filter, q: query.trim(), page: 1 })
            }}>
              <input className={css.search} type="search" value={query} placeholder={t('search')} aria-label={t('search')}
                maxLength={150} onChange={(event) => {
                  setQuery(event.target.value)
                  if (!event.target.value && filter.q) setFilter({ ...filter, q: '', page: 1 })
                }} />
              <Button type="submit" variant="outline">{t('searchButton')}</Button>
              <select className={css.select} value={filter.category} aria-label={t('allCategories')}
                onChange={(event) => { setFilter({ ...filter, category: event.target.value, page: 1 }) }}>
                <option value="">{t('allCategories')}</option>
                {state.data.categories.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              {filter.view !== 'office' && !filter.archivedSection ? <select className={css.select} value={filter.employee} aria-label={t('employee')}
                onChange={(event) => { setFilter({ ...filter, employee: event.target.value, page: 1 }) }}>
                <option value="">{t(archived ? 'allArchiveOwners' : 'allEmployees')}</option>
                {state.data.employees.map(person => <option key={person.id} value={person.id}>{person.name} · {person.number}</option>)}
              </select> : null}
            </form>
            {state.query !== filter ? renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 3 })
              : state.data.items.length === 0 ? renderFactorySlot('hr.ui.state', filter.q || filter.category || filter.employee
                ? { kind: 'empty', message: t('empty'), action: { label: t('clearFilters'), onClick: () => { setQuery(''); setFilter({ ...filter, q: '', category: '', employee: '', page: 1 }) } } }
                : { kind: 'empty', message: t(emptyLabels[filter.view]) }) : (
                <ul className={css.rows}>
                  {state.data.items.map((item) => {
                    const manage = item.can_manage && item.revision !== undefined
                    return (
                      <li key={`${item.source}:${item.id}`} className={archived ? `${css.row} ${css.archivedRow}` : css.row}>
                        <FileTypeIcon path={iconPath(item)} size={28} />
                        <div className={css.main}>
                          <div className={css.titleLine}>
                            {archived ? <span className={css.rowTitle}>{item.title}</span>
                              : <button type="button" className={css.rowTitle} title={item.title} aria-haspopup="dialog"
                                onClick={() => { setPreviewing({ item, printOnOpen: false }) }}>{item.title}</button>}
                            {item.employee_id && item.employee_name ? (
                              <button type="button" className={css.employee} onClick={() => { navigate('roster', item.employee_id ?? '') }}>
                                {item.employee_name}{item.employee_number ? ` · ${item.employee_number}` : ''}
                              </button>
                            ) : null}
                          </div>
                          <span className={css.meta}>
                            <span className={css.category} data-tone={toneOf(item.category)}>{item.category}</span>
                            <span title={t('savedBy', { name: item.saved_by, time: timeFormat.format(new Date(item.saved_at)) })}>
                              {[item.size ? sizeText(item.size) : '', timeFormat.format(new Date(item.saved_at))].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                        </div>
                        <div className={css.actions}>
                          {!archived && <>
                            <button type="button" className={`${css.iconButton} ${css.printButton}`} aria-haspopup="dialog"
                              aria-label={t('printDocument', { title: item.title })} onClick={() => { setPreviewing({ item, printOnOpen: true }) }}>
                              {t('print')}
                            </button>
                            <a className={css.iconButton} href={fileAddress(item, true)} aria-label={t('download')} title={t('download')}>
                              <IconDownloadOutlineRegular size={16} />
                            </a>
                          </>}
                          {archived ? manage && <>
                            <Button variant="outline" onClick={() => { setEditing({ kind: 'restore', item }) }}>
                              {t('restoreDocument')}
                            </Button>
                            <Button variant="outline" className={css.destructive} onClick={() => { setEditing({ kind: 'delete', item }) }}>
                              {t('deleteDocument')}
                            </Button>
                          </> : manage ? renderFactorySlot('hr.ui.more', {
                            label: t('moreActions'),
                            items: [
                              { id: 'category', label: t('changeCategory') },
                              { id: 'void', label: t('voidDocument'), danger: true, separatorBefore: true },
                            ],
                            onSelect: (id) => { setEditing({ kind: id === 'void' ? 'void' : 'category', item }) },
                          }) : <span className={css.actionSpacer} aria-hidden="true" />}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            {state.query === filter && state.data.total ? <div className={css.pagerRow}>
              {renderFactorySlot('hr.ui.pager', {
                page: state.data.page, pageCount: state.data.pages, total: state.data.total,
                onPage: (page) => { setFilter({ ...filter, page }) },
              })}
            </div> : null}
          </section>
          {previewing ? renderFactorySlot('hr.ui.documentPreview', {
            title: previewing.item.title, iconPath: iconPath(previewing.item),
            details: [previewing.item.employee_name, previewing.item.employee_number, previewing.item.category].filter(Boolean).join(' · '),
            pdfUrl: previewAddress(previewing.item), originalUrl: fileAddress(previewing.item, true),
            printOnOpen: previewing.printOnOpen, onClose: () => { setPreviewing(null) },
          }) : null}
          {editing ? <LibraryEditor edit={editing} library={state.data} officeAllowed={actor.maintain_templates === true} t={t}
            reauth={reauth} onClose={() => { setEditing(null) }} onSaved={(message) => {
              setEditing(null)
              setNotice(message)
              load(filter, reauth)
            }} /> : null}
        </>
      ) : null}
    </div>
  )
}
