/** Browse, preview and manage current and earlier versions of blank templates. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, FileTypeIcon, IconDownloadOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { fileAddress, HrApiError, previewAddress, printAddress, proofTemplateAddress, type HrTemplate, type NewTemplate } from './api.ts'
import { categoryLabels } from './locales.ts'
import { NewTemplateDialog } from './NewTemplateDialog.tsx'
import type { TemplatesSnapshot } from './templates-source.ts'
import css from './TemplatesPage.module.css'

/** Data and commands injected into the page. */
export interface TemplatesInjected {
  readonly hooks: { readonly templates: HostObservable<TemplatesSnapshot> }
  readonly load: (reauth: () => void) => void
  readonly add: (template: NewTemplate) => Promise<HrTemplate>
  readonly replace: (id: string, version: number, file: File, reauth: () => void) => Promise<boolean>
  readonly versions: (id: string, reauth: () => void) => Promise<readonly HrTemplate[] | null>
  readonly downloadZip: (ids: readonly string[]) => Promise<Blob>
}

type TemplatesPageProps = PropsRuntime<'hr.page'> & PropsLocale<'hrTemplates'> & InjectFace<TemplatesInjected> & PropsRenderFactories

// The service stores times in UTC and the workbench shows them in Singapore time, like its other pages.
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' })

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, and the injected source and commands.
 * @returns the page element.
 */
export function TemplatesPage({
  t, actor, epoch, reauth, useTemplates, load, add, replace, versions, downloadZip, renderFactorySlot,
}: TemplatesPageProps): ReactNode {
  const state = useTemplates(snapshot => snapshot)
  useEffect(() => { load(reauth) }, [epoch])
  const picker = useRef<HTMLInputElement>(null)
  const target = useRef<HrTemplate | null>(null)
  const [notice, setNotice] = useState('')
  const [adding, setAdding] = useState(false)
  const [selectedCategories, setSelectedCategories] = useState<readonly string[]>([])
  const [selection, setSelection] = useState<readonly string[] | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [zipError, setZipError] = useState('')
  const downloadPending = useRef(false)
  const [open, setOpen] = useState<{ readonly id: string; readonly items: readonly HrTemplate[] } | null>(null)
  const [preview, setPreview] = useState<HrTemplate | null>(null)
  const [historyError, setHistoryError] = useState('')
  const ready = state.status === 'ready' ? state : null
  const busy = ready?.busy ?? false
  const canMaintain = actor.maintain_templates === true
  const groups = new Map<string, HrTemplate[]>(ready?.categories.map(category => [category, []]))
  for (const template of ready?.templates ?? []) {
    const group = groups.get(template.category)
    if (group) group.push(template)
    else groups.set(template.category, [template])
  }
  const availableGroups = [...groups].filter(([, items]) => items.length > 0)
  const allCategories = selectedCategories.length === 0
  const visibleGroups = allCategories ? availableGroups : availableGroups.filter(([category]) => selectedCategories.includes(category))
  const categoryLabel = (category: string): string => {
    const key = categoryLabels.get(category)
    return key ? t(key) : category
  }

  async function downloadSelection(): Promise<void> {
    if (!selection?.length || downloadPending.current) return
    downloadPending.current = true
    setDownloading(true)
    setZipError('')
    try {
      const blob = await downloadZip(selection)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = t('zipName')
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
      setSelection(null)
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setZipError(error instanceof HrApiError ? error.message : t('zipFailed'))
    } finally {
      downloadPending.current = false
      setDownloading(false)
    }
  }

  const toggle = async (template: HrTemplate): Promise<void> => {
    setHistoryError('')
    if (open?.id === template.id) { setOpen(null); return }
    try {
      const items = await versions(template.id, reauth)
      if (items) setOpen({ id: template.id, items })
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : t('historyFailed'))
    }
  }
  const choose = async (file: File | undefined): Promise<void> => {
    const template = target.current
    if (picker.current) picker.current.value = ''
    if (!file || !template) return
    setNotice('')
    if (!file.name.toLowerCase().endsWith(`.${template.extension}`)) { setNotice(t('wrongType', { extension: template.extension })); return }
    if (await replace(template.id, template.version, file, reauth)) {
      setNotice(t('replaced', { title: template.title, version: template.version + 1 }))
      setOpen(null)
    }
  }

  return (
    <div className={css.page}>
      <header className={css.heading}>
        <div>
          <h1 className={css.title}>{t('title')}</h1>
          <p className={css.note}>{t('subtitle')}</p>
        </div>
        {ready ? (
          <div className={css.headerActions}>
            {selection ? <span className={css.note} role="status">{t('selectedTemplates', { count: selection.length })}</span> : null}
            {(ready.templates.length > 0 || selection) ? (
              <Button variant="outline" disabled={busy || downloading} onClick={() => {
                setZipError('')
                setSelection(selection ? null : [])
              }}>{t(selection ? 'cancel' : 'batchDownload')}</Button>
            ) : null}
            {selection ? (
              <Button variant="primary" disabled={downloading || !selection.length} onClick={() => { void downloadSelection() }}>
                {t(downloading ? 'preparingZip' : 'downloadZip')}
              </Button>
            ) : canMaintain ? (
              <Button variant="primary" disabled={busy} onClick={() => { setAdding(true) }}>{t('add')}</Button>
            ) : null}
          </div>
        ) : null}
      </header>
      {adding && canMaintain && ready ? (
        <NewTemplateDialog categories={ready.categories} add={add} t={t} reauth={reauth}
          onClose={() => { setAdding(false) }} onSaved={(item) => {
            setAdding(false)
            setNotice(t('added', { title: item.title }))
          }} />
      ) : null}
      {preview ? renderFactorySlot('hr.ui.documentPreview', {
        title: preview.title, iconPath: `template.${preview.extension}`, details: t('version', { version: preview.version }),
        pdfUrl: previewAddress(preview), originalUrl: fileAddress(preview, preview.version), onClose: () => { setPreview(null) },
      }) : null}
      <input ref={picker} className={css.hidden} type="file" tabIndex={-1} aria-hidden="true" onChange={(event) => { void choose(event.target.files?.[0]) }} />
      {notice ? <p className={css.note} role="status">{notice}</p> : null}
      {ready?.problem ? <p className={css.problem} role="alert">{ready.problem}</p> : null}
      {historyError ? <p className={css.problem} role="alert">{historyError}</p> : null}
      {zipError ? <p className={css.problem} role="alert">{zipError}</p> : null}
      {state.status === 'loading' ? <section className={css.list}>{renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 5 })}</section> : null}
      {state.status === 'error' ? (
        <section className={css.list}>
          {renderFactorySlot('hr.ui.state', { kind: 'error', message: state.message, action: { label: t('retry'), onClick: () => { load(reauth) } } })}
        </section>
      ) : null}
      {ready ? (
        <div className={css.categoryChoices} role="group" aria-label={t('filterCategories')}>
          <button type="button" className={css.categoryChoice} aria-pressed={allCategories}
            onClick={() => { setSelectedCategories([]) }}>{t('allCategories')}</button>
          {[...groups.keys()].map(category => (
            <button key={category} type="button" className={css.categoryChoice} aria-pressed={selectedCategories.includes(category)}
              onClick={() => {
                setSelectedCategories(current => current.includes(category)
                  ? current.filter(value => value !== category) : [...current, category])
              }}>{categoryLabel(category)}</button>
          ))}
        </div>
      ) : null}
      {ready ? (
        <section className={css.list} aria-label={t('title')}>
          {visibleGroups.length === 0 ? renderFactorySlot('hr.ui.state', {
            kind: 'empty', message: t(allCategories ? 'empty' : 'noCategoryResults'),
          }) : (
            visibleGroups.map(([category, items]) => {
              return (
                <section key={category} className={css.group}>
                  <h2 className={css.groupTitle}>{categoryLabel(category)}</h2>
                  <ul className={css.rows}>
                    {items.map((template) => {
                      const proof = proofTemplateAddress(template.id)
                      const expanded = open?.id === template.id
                      return (
                        <li key={template.id} className={css.item} data-selected={selection?.includes(template.id) || undefined}>
                          <div className={css.row}>
                            {selection ? (
                              <input className={css.templateCheckbox} type="checkbox"
                                aria-label={t('selectTemplate', { title: template.title })} disabled={downloading}
                                checked={selection.includes(template.id)} onChange={(event) => {
                                  const checked = event.target.checked
                                  setZipError('')
                                  setSelection(current => current && (checked
                                    ? [...current, template.id] : current.filter(id => id !== template.id)))
                                }} />
                            ) : null}
                            <button type="button" className={css.templateTrigger} aria-haspopup="dialog"
                              aria-label={t('previewTemplate', { title: template.title })} onClick={() => { setPreview(template) }}>
                              <FileTypeIcon path={`template.${template.extension}`} size={28} />
                              <span className={css.main}>
                                <span className={css.rowTitle}>{template.title}</span>
                                <span className={css.meta}>
                                  {[template.usage, t('version', { version: template.version }),
                                    t('updatedBy', { name: template.updated_by, time: timeFormat.format(new Date(template.updated_at)) })].filter(Boolean).join(' · ')}
                                </span>
                              </span>
                            </button>
                            <div className={css.actions}>
                              <a className={`${css.iconButton} ${css.printButton}`} href={printAddress(template)}
                                aria-label={t('printTemplate', { title: template.title })}>{t('print')}</a>
                              <a className={css.iconButton} href={fileAddress(template)} aria-label={t('download')} title={t('download')}>
                                <IconDownloadOutlineRegular size={16} />
                              </a>
                              {renderFactorySlot('hr.ui.more', {
                                label: t('moreActions'), disabled: busy,
                                items: [
                                  { id: 'history', label: expanded ? t('hideHistory') : t('history') },
                                  ...proof ? [{ id: 'fillable', label: t('downloadFillable') }] : [],
                                  ...canMaintain ? [{ id: 'replace', label: t('replace'), separatorBefore: true }] : [],
                                ],
                                onSelect: (id) => {
                                  if (id === 'history') void toggle(template)
                                  else if (id === 'fillable' && proof) location.assign(proof)
                                  else if (id === 'replace') { target.current = template; picker.current?.click() }
                                },
                              })}
                            </div>
                          </div>
                          {busy && target.current?.id === template.id ? <p className={css.rowNote} role="status">{t('replacing')}</p> : null}
                          {expanded ? (
                            <ul className={css.versions} aria-label={t('history')}>
                              {open.items.map(item => (
                                <li key={item.version} className={css.versionRow}>
                                  <button type="button" className={css.versionName} aria-haspopup="dialog"
                                    aria-label={t('previewVersion', { version: item.version })} onClick={() => { setPreview(item) }}>
                                    {t('version', { version: item.version })}
                                    {item.version === template.version ? <Tag tone="success">{t('current')}</Tag> : null}
                                  </button>
                                  <span className={css.meta}>{t('updatedBy', { name: item.updated_by, time: timeFormat.format(new Date(item.updated_at)) })}</span>
                                  {item.publication && <a className={css.meta} href={item.publication.audit_url} target="_blank" rel="noreferrer">
                                    {t('reviewPublication')}
                                  </a>}
                                  <a className={css.iconButton} href={fileAddress(template, item.version)} aria-label={t('download')} title={t('download')}>
                                    <IconDownloadOutlineRegular size={16} />
                                  </a>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })
          )}
        </section>
      ) : null}
    </div>
  )
}
