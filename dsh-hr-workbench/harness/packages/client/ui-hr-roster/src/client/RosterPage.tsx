/** The Employees page: filters, the list, and the selected employee's detail beside it. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { confirmRegistration, HrApiError, previewRegistration, type ArchiveImpact, type EmployeeFields, type HrEmployee, type RegistrationFields } from './api.ts'
import { EmployeeDetail, statusTone, type DetailLabels } from './EmployeeDetail.tsx'
import { EmployeeForm, type FormLabels } from './EmployeeForm.tsx'
import type { RosterSnapshot } from './roster-source.ts'
import { ON_ROLL_FILTER, type RosterViewHandle } from './roster-view.ts'
import formCss from './EmployeeForm.module.css'
import css from './RosterPage.module.css'

/** Data and commands injected into the page. */
export interface RosterInjected {
  readonly hooks: { readonly roster: HostObservable<RosterSnapshot> }
  /** Read the roster again; `reauth` is the shell's session check for a 401. */
  readonly load: (reauth: () => void, archived: boolean) => void
  readonly readArchive: (id: string) => Promise<ArchiveImpact>
  readonly archive: (id: string, preview: ArchiveImpact, reason: string, reauth: () => void) => Promise<{ saved: true } | null>
  /** Each change resolves to the saved employee, or null when the service refused it. */
  readonly add: (fields: EmployeeFields, reauth: () => void) => Promise<HrEmployee | null>
  readonly edit: (id: string, revision: number, fields: EmployeeFields, reauth: () => void) => Promise<HrEmployee | null>
}

type RosterPageProps = PropsRuntime<'hr.page'> & PropsLocale<'hrRoster'> & InjectFace<RosterInjected>
  & PropsStore<RosterViewHandle> & PropsRenderFactories & PropsRenderSlots<'hr.roster.sync'>

const ON_ROLL = new Set(['在职', '试用期', '待离职'])
const PAGE_SIZE = 20

/**
 * Render the page for the current snapshot.
 * @param props - the shell's page share, locale, and the injected source.
 * @returns the page element.
 */
export function RosterPage({
  t, actor, epoch, reauth, initialFilter, navigate, useRoster, load, add, edit, readArchive, archive, useStore, actions,
  renderFactorySlot, renderSlot,
}: RosterPageProps): ReactNode {
  const snapshot = useRoster(current => current)
  const [archivedView, setArchivedView] = useState(false)
  const state = snapshot.status === 'ready' && snapshot.archived !== archivedView ? { status: 'loading' as const } : snapshot
  useEffect(() => { load(reauth, archivedView) }, [epoch, archivedView])
  // Another page opened this one for an employee: show everyone so that employee is in the list.
  useEffect(() => {
    if (!initialFilter) return
    actions.setStatus('')
    actions.select(initialFilter)
  }, [initialFilter])
  const [form, setForm] = useState<{ readonly person: HrEmployee | null } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [registration, setRegistration] = useState<{
    readonly file: File
    readonly fields: RegistrationFields
    readonly uncertain: readonly string[]
    readonly method: 'word' | 'text' | 'ocr'
  } | null>(null)
  const [scanUrl, setScanUrl] = useState('')
  useEffect(() => {
    if (!registration || registration.method === 'word') {
      setScanUrl('')
      return
    }
    const url = URL.createObjectURL(registration.file)
    setScanUrl(url)
    return () => { URL.revokeObjectURL(url) }
  }, [registration])
  const [registrationBusy, setRegistrationBusy] = useState(false)
  const [registrationIssue, setRegistrationIssue] = useState('')
  const [saved, setSaved] = useState('')
  const [archiving, setArchiving] = useState<{
    readonly person: HrEmployee
    readonly preview?: ArchiveImpact
    readonly issue?: string
  } | null>(null)
  const [reason, setReason] = useState('')
  const query = useStore(view => view.query)
  const department = useStore(view => view.department)
  const status = useStore(view => view.status)
  const page = useStore(view => view.page)
  const selectedId = useStore(view => view.selectedId)
  const tab = useStore(view => view.tab)
  const employees = state.status === 'ready' ? state.data.employees : []
  const departments = useMemo(() => [...new Set(employees.map(person => person.department).filter(Boolean))].sort(), [employees])
  const statuses = useMemo(() => [...new Set(employees.map(person => person.status).filter(Boolean))], [employees])
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return employees.filter(person =>
      (!department || person.department === department)
      && (archivedView || !status || (status === ON_ROLL_FILTER ? ON_ROLL.has(person.status) : person.status === status))
      && (!needle || [person.name, person.number, person.department, person.job].some(value => value.toLocaleLowerCase().includes(needle))))
  }, [employees, query, department, status, archivedView])
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const visible = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const selected = employees.find(person => person.id === selectedId) ?? null
  const labels: DetailLabels = {
    basic: t('basic'), show: t('show'), hide: t('hide'), masked: t('masked'), none: t('none'), close: t('close'),
    fields: {
      number: t('number'), department: t('department'), job: t('job'), hireDate: t('hireDate'), lastDay: t('lastDay'), manager: t('manager'),
      employmentType: t('employmentType'), workLocation: t('workLocation'), email: t('email'),
    },
  }
  const formLabels: FormLabels = {
    heading: form?.person ? t('formEdit', { name: form.person.name }) : t('formNew'), basic: t('basic'), name: t('name'),
    number: t('number'), department: t('department'), job: t('job'), status: t('status'), hireDate: t('hireDate'),
    lastDay: t('lastDay'), manager: t('manager'), employmentType: t('employmentType'), workLocation: t('workLocation'),
    email: t('email'), save: t('save'), cancel: t('cancel'), select: t('select'), required: t('nameRequired'), locked: t('lockedByHr'),
    datePlaceholder: t('datePlaceholder'), dateInvalid: t('dateInvalid'), calendar: t('calendar'),
  }
  const prepareForFeishu = (id: string): void => { navigate('imports', `feishu-employee-${id}`) }
  const canPrepareFeishu = actor.review_employee_imports === true && actor.export_sensitive === true
    && state.status === 'ready' && state.data.directory_source === 'feishu'
  const submit = async (fields: EmployeeFields, prepareFeishu: boolean): Promise<void> => {
    if (!form) return
    let result: HrEmployee | null
    if (registration) {
      setRegistrationIssue('')
      setRegistrationBusy(true)
      try {
        result = await confirmRegistration(registration.file, fields)
        setRegistration(null)
        load(reauth, false)
      } catch (error) {
        if (error instanceof HrApiError && error.status === 401) reauth()
        else setRegistrationIssue(error instanceof Error ? error.message : t('filesFailed'))
        return
      } finally {
        setRegistrationBusy(false)
      }
    } else {
      result = form.person ? await edit(form.person.id, form.person.revision, fields, reauth) : await add(fields, reauth)
    }
    if (!result) return
    setForm(null)
    setSaved(t('saved', { name: result.name }))
    actions.select(result.id)
    if (prepareFeishu) prepareForFeishu(result.id)
  }
  async function chooseRegistration(file: File | undefined): Promise<void> {
    if (picker.current) picker.current.value = ''
    if (!file) return
    setRegistrationIssue('')
    setSaved('')
    setRegistrationBusy(true)
    try {
      const draft = await previewRegistration(file)
      setRegistration({ file, ...draft })
      setForm({ person: null })
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setRegistrationIssue(error instanceof Error ? error.message : t('filesFailed'))
    } finally {
      setRegistrationBusy(false)
    }
  }
  function closeForm(): void {
    setRegistration(null)
    setRegistrationIssue('')
    setForm(null)
  }
  async function openArchiveAction(person: HrEmployee): Promise<void> {
    setReason('')
    setArchiving({ person })
    try {
      const preview = await readArchive(person.id)
      if (Boolean(preview.voided_at) !== Boolean(person.voided_at)) {
        load(reauth, archivedView)
        setArchiving(current => current?.person.id === person.id ? { person, issue: t('archiveRetry') } : current)
        return
      }
      setArchiving(current => current?.person.id === person.id ? { person, preview } : current)
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setArchiving(current => current?.person.id === person.id ? { person, issue: error instanceof Error ? error.message : t('filesFailed') } : current)
    }
  }
  const saveArchive = async (): Promise<void> => {
    if (!archiving?.preview) return
    const { person, preview } = archiving
    if (await archive(person.id, preview, reason.trim(), reauth)) {
      actions.select(null)
      setArchiving(null)
      setSaved(t(preview.voided_at ? 'restoredNotice' : 'voidedNotice', { name: person.name }))
    } else {
      setArchiving({ person, issue: t('archiveRetry') })
    }
  }
  const busy = registrationBusy || (state.status === 'ready' && state.busy)
  const startAdd = (): void => { setSaved(''); setRegistrationIssue(''); setForm({ person: null }) }
  const filtered = Boolean(query || department || (status && status !== ON_ROLL_FILTER))
  const connection = state.status === 'ready'
    ? state.data.directory_source === 'feishu' ? 'configured' : 'notConfigured'
    : state.status === 'loading' ? 'loading' : 'unavailable'
  // The fixture store also records a timestamp when it seeds sample data.
  const lastSyncedAt = state.status === 'ready' && connection === 'configured' ? state.data.last_synced_at || null : null
  return (
    <div className={css.page}>
      <header className={css.head}>
        <div className={css.heading}>
          <h1 className={css.title}>{t(archivedView ? 'archivedRoster' : 'title')}</h1>
          <p className={css.subtitle}>{state.status === 'ready' ? t('count', { shown: shown.length, total: employees.length }) : t('subtitle')}</p>
        </div>
        {state.status === 'ready' || archivedView ? (
          <div className={css.headAction}>
            {archivedView || (state.status === 'ready' && actor.review_employee_imports && state.data.employee_options) ? <Button variant="outline" disabled={busy}
              onClick={() => { actions.clearFilters(); actions.select(null); setSaved(''); setArchivedView(!archivedView) }}>
              {t(archivedView ? 'backToRoster' : 'archivedRoster')}
            </Button> : null}
            {!archivedView && state.status === 'ready' ? <>
              <input type="file" hidden tabIndex={-1} ref={picker} accept=".docx,.pdf,.png,.jpg,.jpeg" aria-label={t('registration')}
                onChange={(event) => { void chooseRegistration(event.target.files?.[0]) }} />
              {renderFactorySlot('hr.ui.more', {
                label: t('moreActions'), trigger: 'button', disabled: busy,
                items: [
                  { id: 'registration', label: t('registration') },
                  { id: 'imports', label: t('importExport'), separatorBefore: true },
                ],
                onSelect: (id) => {
                  if (id === 'registration') picker.current?.click()
                  else navigate('imports')
                },
              })}
              <Button variant="primary" disabled={busy} onClick={startAdd}>{t('add')}</Button>
            </> : null}
          </div>
        ) : null}
        {renderSlot('hr.roster.sync', { connection, lastSyncedAt, navigate })}
      </header>
      {saved ? <p className={css.note} role="status">{saved}</p> : null}
      {registrationIssue && !form ? <p className={css.problem} role="alert">{registrationIssue}</p> : null}
      {state.status === 'ready' && state.problem ? <p className={css.problem} role="alert">{state.problem}</p> : null}
      {state.status === 'loading' ? <section className={css.list}>{renderFactorySlot('hr.ui.state', { kind: 'loading', rows: 6 })}</section> : null}
      {state.status === 'error' || state.status === 'archiveUnavailable' ? (
        <section className={css.list}>
          {renderFactorySlot('hr.ui.state', { kind: 'error', message: state.status === 'archiveUnavailable' ? t('archiveUnavailable') : state.message,
            action: { label: t('retry'), onClick: () => { load(reauth, archivedView) } } })}
        </section>
      ) : null}
      {state.status === 'ready' ? (
        <div className={css.layout} data-open={selected ? 'true' : undefined}>
          <section className={css.list} aria-label={t('title')}>
            <div className={css.toolbar}>
              <input className={css.search} type="search" value={query} placeholder={t('search')} aria-label={t('search')}
                onChange={(event) => { actions.setQuery(event.target.value) }} />
              <select className={css.select} value={department} aria-label={t('department')} onChange={(event) => { actions.setDepartment(event.target.value) }}>
                <option value="">{t('allDepartments')}</option>
                {departments.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              {!archivedView ? <select className={css.select} value={status} aria-label={t('status')} onChange={(event) => { actions.setStatus(event.target.value) }}>
                <option value="">{t('allStatuses')}</option>
                <option value={ON_ROLL_FILTER}>{t('onRoll')}</option>
                {statuses.map(name => <option key={name} value={name}>{name}</option>)}
              </select> : null}
            </div>
            {shown.length === 0 ? renderFactorySlot('hr.ui.state', employees.length
              ? { kind: 'empty', message: t('empty'), action: filtered ? { label: t('clearFilters'), onClick: actions.clearFilters } : undefined }
              : archivedView ? { kind: 'empty', message: t('emptyArchive') }
                : { kind: 'empty', message: t('emptyRoster'), action: { label: t('add'), onClick: startAdd } }) : (
              <div className={css.tableScroller} role="region" aria-label={t('title')} tabIndex={0}>
                <table className={css.table}>
                  <thead>
                    <tr>
                      <th scope="col">{t('name')}</th><th scope="col">{t('number')}</th><th scope="col">{t('department')}</th>
                      <th scope="col">{t('job')}</th><th scope="col">{t('status')}</th><th scope="col">{t('hireDate')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(person => <Row key={person.id} person={person} selected={person.id === selectedId} none={t('none')}
                      onSelect={(id) => { actions.select(id === selectedId ? null : id, tab) }} />)}
                  </tbody>
                </table>
              </div>
            )}
            {shown.length ? <div className={css.pagerRow}>
              {renderFactorySlot('hr.ui.pager', { page: currentPage, pageCount, total: shown.length, onPage: actions.setPage })}
            </div> : null}
          </section>
          {selected ? (
            <EmployeeDetail key={selected.id} person={selected} groups={state.data.employee_options?.detail_groups ?? []} labels={labels}
              categories={state.data.categories} t={t} reauth={reauth} tab={tab} onTab={actions.setTab}
              renderFactorySlot={renderFactorySlot}
              openTasks={() => { navigate('tasks', selected.id) }}
              openArchive={() => { navigate('library', selected.id) }}
              openFeishu={!archivedView && canPrepareFeishu && selected.source === 'local' && /^[a-f0-9]{32}$/.test(selected.id) ? () => { prepareForFeishu(selected.id) } : undefined}
              onArchive={actor.review_employee_imports && state.data.employee_options
                ? () => { void openArchiveAction(selected) } : undefined}
              editLabel={t(selected.source === 'feishu' ? 'editSupplement' : 'editRecord')} onEdit={() => { setSaved(''); setForm({ person: selected }) }}
              onClose={() => { actions.select(null) }} />
          ) : null}
        </div>
      ) : null}
      {archiving ? <Modal className="hr-workbench-dialog" open onClose={() => { if (!busy) setArchiving(null) }}
        title={t(archiving.person.voided_at ? 'restoreEmployee' : 'voidEmployee')} closeLabel={t('close')}>
        <form className={formCss.form} onSubmit={(event) => { event.preventDefault(); void saveArchive() }}>
          <p className={css.note}>{archiving.person.name} · {archiving.person.number}</p>
          {archiving.issue ? <p className={css.problem} role="alert">{state.status === 'ready' && state.problem ? state.problem : archiving.issue}</p> : null}
          {archiving.preview ? <>
            <p className={css.note}>{t('recordSource', { source: t(archiving.preview.source === 'feishu' ? 'sourceFeishu' : 'sourceLocal') })}</p>
            <p className={css.note}>{t('archiveImpact', archiving.preview.counts)}</p>
            <p className={css.note}>{t(archiving.preview.voided_at ? 'restoreHint' : 'voidHint')}</p>
            {!archiving.preview.voided_at ? <label className={formCss.field}>{t('voidReason')}
              <input className={formCss.input} value={reason} maxLength={160} required disabled={busy}
                onChange={(event) => { setReason(event.target.value) }} />
            </label> : null}
          </> : !archiving.issue ? <p className={css.note} role="status">{t('archiveLoading')}</p> : null}
          <div className={formCss.actions}>
            <Button variant="outline" disabled={busy} onClick={() => { setArchiving(null) }}>{t('cancel')}</Button>
            {archiving.issue ? <Button variant="outline" disabled={busy} onClick={() => { void openArchiveAction(archiving.person) }}>{t('retry')}</Button> : null}
            {archiving.preview ? <Button variant="primary" type="submit" disabled={busy || (!archiving.preview.voided_at && !reason.trim())}>
              {t(archiving.preview.voided_at ? 'restoreEmployee' : 'voidEmployee')}
            </Button> : null}
          </div>
        </form>
      </Modal> : null}
      {state.status === 'ready' ? (
        <Modal open={form !== null} onClose={() => { if (!busy) closeForm() }}
          title={registration ? t(registration.method === 'word' ? 'registrationReview' : 'scanRegistrationReview') : formLabels.heading} closeLabel={t('cancel')}
          className={`hr-workbench-dialog ${formCss.dialog ?? ''}`}>
          {registration ? <p className={css.note}>{t('registrationHint', { file: registration.file.name })}</p> : null}
          {registration?.uncertain.length ? <p className={css.note} role="status">{t('scanUncertain')}</p> : null}
          {scanUrl ? <a className={css.textButton} href={scanUrl} target="_blank" rel="noreferrer">{t('scanOriginal')}</a> : null}
          {registrationIssue ? <p className={css.problem} role="alert">{registrationIssue}</p> : null}
          {form ? (
            <EmployeeForm key={form.person?.id ?? 'new'} person={form.person} options={state.data.employee_options ?? {}} busy={busy}
              prefill={registration?.fields} labels={formLabels} feishuLabel={canPrepareFeishu && !form.person ? t('saveAndPrepareFeishu') : undefined}
              onSubmit={(fields, prepareFeishu) => { void submit(fields, prepareFeishu) }} onCancel={closeForm} />
          ) : null}
        </Modal>
      ) : null}
    </div>
  )
}

function Row({ person, selected, none, onSelect }: {
  readonly person: HrEmployee
  readonly selected: boolean
  readonly none: string
  readonly onSelect: (id: string) => void
}): ReactNode {
  return (
    <tr className={css.row} data-selected={selected ? 'true' : undefined} onClick={() => { onSelect(person.id) }}>
      <td>
        <button type="button" className={css.nameButton} aria-pressed={selected} data-employee={person.id}
          onClick={(event) => { event.stopPropagation(); onSelect(person.id) }}>
          <span className={css.avatar} aria-hidden="true">{person.name.slice(0, 1)}</span>
          <span className={css.nameText}>{person.name}</span>
        </button>
      </td>
      <td className={css.number}>{person.number || none}</td>
      <td>{person.department || none}</td>
      <td>{person.job || none}</td>
      <td><Tag tone={statusTone(person.status)}>{person.status}</Tag></td>
      <td className={css.number}>{person.hire_date || none}</td>
    </tr>
  )
}
