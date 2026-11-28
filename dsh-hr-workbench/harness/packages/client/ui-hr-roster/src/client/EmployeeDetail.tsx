/**
 * One employee's record beside the list: header with actions, then overview, details, materials and history tabs.
 * Sensitive values start hidden.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconCloseOutlineRegular, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import type { HrDetailGroup, HrEmployee } from './api.ts'
import { EmployeeDocuments, type DocumentEditor } from './EmployeeDocuments.tsx'
import { EmployeeHistory } from './EmployeeHistory.tsx'
import { detailViews, type DetailTab } from './roster-view.ts'
import css from './RosterPage.module.css'

/** Detail keys the service protects; shown only on request even for accounts that may see them. */
const SENSITIVE = new Set([
  'mobile', 'personal_email', 'birth_date', 'nationality', 'ethnicity', 'hukou_type', 'hukou_place', 'native_place',
  'home_address', 'political_status', 'marital_status', 'social_account', 'fund_account',
  'bank_name', 'bank_holder', 'bank_number', 'identity_type', 'identity_number', 'identity_end',
  'emergency_name', 'emergency_relation', 'emergency_phone',
])

/** How long a revealed sensitive value stays visible. */
const REVEAL_MS = 30_000

/** The tag tone for an employment status. */
export function statusTone(status: string): TagTone {
  if (status === '在职') return 'success'
  if (status === '试用期') return 'info'
  if (status.startsWith('待')) return 'warning'
  return 'neutral'
}

/** Copy the detail needs from the page's locale. */
export interface DetailLabels {
  readonly basic: string
  readonly show: string
  readonly hide: string
  readonly masked: string
  readonly none: string
  readonly close: string
  readonly fields: Readonly<Record<'number' | 'department' | 'job' | 'hireDate' | 'lastDay' | 'manager' | 'employmentType' | 'workLocation' | 'email', string>>
}

/** The proof this employee's status allows, if any. */
function proofFor(status: string): 'employment-proof' | 'departure-proof' | null {
  if (status === '离职') return 'departure-proof'
  return ['在职', '试用期', '待离职'].includes(status) ? 'employment-proof' : null
}

/**
 * Render the detail panel. Escape closes it and returns focus to the employee's row.
 * @param props - the employee, the service's detail layout, the open tab, copy, and the commands.
 * @returns the panel element.
 */
export function EmployeeDetail({
  person, groups, categories, labels, t, reauth, tab, onTab, renderFactorySlot,
  openTasks, openArchive, openFeishu, onArchive, editLabel, onEdit, onClose,
}: {
  readonly person: HrEmployee
  readonly groups: readonly HrDetailGroup[]
  readonly categories: readonly string[]
  readonly labels: DetailLabels
  readonly t: PropsLocale<'hrRoster'>['t']
  readonly reauth: () => void
  readonly tab: DetailTab
  readonly onTab: (tab: DetailTab) => void
  readonly renderFactorySlot: PropsRenderFactories['renderFactorySlot']
  readonly openTasks: () => void
  readonly openArchive: () => void
  readonly openFeishu?: (() => void) | undefined
  readonly onArchive?: (() => void) | undefined
  readonly editLabel: string
  readonly onEdit: () => void
  readonly onClose: () => void
}): ReactNode {
  const panel = useRef<HTMLElement>(null)
  const [editor, setEditor] = useState<{ readonly kind: DocumentEditor; readonly serial: number } | null>(null)
  useEffect(() => { panel.current?.focus({ preventScroll: true }) }, [])
  const close = (): void => {
    onClose()
    document.querySelector<HTMLElement>(`[data-employee="${CSS.escape(person.id)}"]`)?.focus()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    close()
  }
  const proof = proofFor(person.status)
  const basics: readonly (readonly [string, string])[] = [
    [labels.fields.number, person.number], [labels.fields.department, person.department], [labels.fields.job, person.job],
    [labels.fields.hireDate, person.hire_date],
    ...(person.last_day ? [[labels.fields.lastDay, person.last_day] as const] : []),
    [labels.fields.manager, person.manager],
    [labels.fields.employmentType, person.employment_type],
    [labels.fields.workLocation, person.work_location], [labels.fields.email, person.email],
  ]
  const subtitle = [person.number, person.department, person.job].filter(Boolean).join(' · ')
  return (
    <aside ref={panel} className={css.detail} aria-label={person.name} tabIndex={-1} onKeyDown={onKeyDown}>
      <header className={css.detailHead}>
        <span className={css.avatarLarge} aria-hidden="true">{person.name.slice(0, 1)}</span>
        <div className={css.detailTitle}>
          <div className={css.detailNameRow}>
            <h2 className={css.detailName}>{person.name}</h2>
            <Tag tone={statusTone(person.status)}>{person.status}</Tag>
          </div>
          {subtitle ? <p className={css.detailSubtitle}>{subtitle}</p> : null}
        </div>
        <div className={css.detailActions}>
          {person.voided_at ? (onArchive ? <Button variant="primary" onClick={onArchive}>{t('restoreEmployee')}</Button> : null)
            : <Button variant="primary" onClick={onEdit}>{editLabel}</Button>}
          {!person.voided_at ? renderFactorySlot('hr.ui.more', {
            label: t('moreActions'),
            items: [
              ...proof ? [{ id: proof, label: t(proof === 'employment-proof' ? 'employmentProof' : 'departureProof') }] : [],
              { id: 'upload', label: t('upload') },
              ...openFeishu ? [{ id: 'feishu', label: t('prepareFeishu') }] : [],
              { id: 'tasks', label: t('openEmployeeTasks'), separatorBefore: true },
              ...onArchive ? [{ id: 'void', label: t('voidEmployee'), separatorBefore: true }] : [],
            ],
            onSelect: (id) => {
              if (id === 'tasks') { openTasks(); return }
              if (id === 'feishu') { openFeishu?.(); return }
              if (id === 'void') { onArchive?.(); return }
              onTab('materials')
              setEditor(current => ({ kind: id as DocumentEditor, serial: (current?.serial ?? 0) + 1 }))
            },
          }) : null}
          <button type="button" className={css.iconButton} aria-label={labels.close} title={labels.close} onClick={close}>
            <IconCloseOutlineRegular size={16} />
          </button>
        </div>
      </header>
      {person.source ? <p className={css.detailSource}>
        {t('recordSource', { source: t(person.source === 'feishu' ? 'sourceFeishu' : 'sourceLocal') })}
      </p> : null}
      {person.voided_at ? <p className={css.detailSource}>
        {t('archivedBy', { actor: person.voided_by ?? '', date: new Date(person.voided_at).toLocaleString(undefined, { timeZone: 'Asia/Singapore' }),
          reason: person.void_reason ?? '' })}
      </p> : null}
      <div className={css.tabs} role="tablist" aria-label={person.name}>
        {detailViews.map(view => (
          <button key={view} id={`hr-employee-tab-${view}`} className={css.tab} type="button" role="tab" aria-selected={tab === view}
            aria-controls="hr-employee-tabpanel" onClick={() => { onTab(view) }}>{t(view)}</button>
        ))}
      </div>
      <div className={css.detailBody} id="hr-employee-tabpanel" role="tabpanel" aria-labelledby={`hr-employee-tab-${tab}`}>
        {tab === 'overview' ? (
          <section className={css.section}>
            <h3 className={css.groupTitle}>{labels.basic}</h3>
            <dl className={css.fields}>
              {basics.map(([label, value]) => (
                <div key={label} className={css.field}><dt>{label}</dt><dd>{value || labels.none}</dd></div>
              ))}
            </dl>
            {!person.voided_at ? <button type="button" className={css.textButton} onClick={openArchive}>{t('openArchived')}</button> : null}
          </section>
        ) : null}
        {tab === 'details' ? <Details groups={groups} person={person} labels={labels} t={t} /> : null}
        {tab === 'materials' ? (
          <EmployeeDocuments key={editor?.serial ?? 0} person={person} categories={categories} t={t} reauth={reauth}
            initialEditor={editor?.kind ?? null} />
        ) : null}
        {tab === 'history' ? <EmployeeHistory id={person.id} t={t} reauth={reauth} openTasks={person.voided_at ? undefined : openTasks} /> : null}
      </div>
    </aside>
  )
}

/** Every detail group expanded, with a jump list to reach a group without scrolling past the others. */
function Details({ groups, person, labels, t }: {
  readonly groups: readonly HrDetailGroup[]
  readonly person: HrEmployee
  readonly labels: DetailLabels
  readonly t: PropsLocale<'hrRoster'>['t']
}): ReactNode {
  if (!groups.length) return <p className={css.note}>{t('noDetails')}</p>
  return (
    <>
      <nav className={css.jumpList} aria-label={t('details')}>
        {groups.map(group => (
          <button key={group.key} type="button" className={css.jump}
            onClick={() => { document.getElementById(`hr-group-${group.key}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }}>
            {group.label}
          </button>
        ))}
      </nav>
      {groups.map(group => (
        <section key={group.key} id={`hr-group-${group.key}`} className={css.section}>
          <h3 className={css.groupTitle}>{group.label}</h3>
          <dl className={css.fields}>
            {group.fields.map(field => (
              <div key={field.key} className={css.field}>
                <dt>{field.label}</dt>
                <dd><Value value={person.details?.[field.key]} sensitive={SENSITIVE.has(field.key)} labels={labels} /></dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  )
}

/** A value; a protected one is masked until revealed, and hides itself again after a while. */
function Value({ value, sensitive, labels }: {
  readonly value: string | null | undefined
  readonly sensitive: boolean
  readonly labels: DetailLabels
}): ReactNode {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => { setShown(false) }, REVEAL_MS)
    return () => { clearTimeout(timer) }
  }, [shown])
  if (!value) return labels.none
  if (!sensitive) return value
  return (
    <span className={css.secret}>
      <span aria-label={shown ? undefined : labels.masked}>{shown ? value : '••••••'}</span>
      <button type="button" className={css.revealButton} onClick={() => { setShown(!shown) }}>{shown ? labels.hide : labels.show}</button>
    </span>
  )
}
