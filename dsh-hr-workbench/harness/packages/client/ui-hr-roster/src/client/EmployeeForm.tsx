/** The add and edit form for one employee: basic fields, then the service's detail groups. */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { EmployeeFields, HrDetailField, HrEmployee, HrEmployeeOptions, RegistrationFields } from './api.ts'
import css from './EmployeeForm.module.css'

/** Copy the form needs from the page's locale. */
export interface FormLabels {
  readonly heading: string
  readonly basic: string
  readonly name: string
  readonly number: string
  readonly department: string
  readonly job: string
  readonly status: string
  readonly hireDate: string
  readonly lastDay: string
  readonly manager: string
  readonly employmentType: string
  readonly workLocation: string
  readonly email: string
  readonly save: string
  readonly cancel: string
  readonly select: string
  readonly required: string
  readonly locked: string
  readonly datePlaceholder: string
  readonly dateInvalid: string
  readonly calendar: string
}

type Values = Record<string, string>
const BASIC = ['department', 'job', 'status', 'hire_date', 'last_day', 'employment_type', 'manager', 'email', 'work_location'] as const
const DATES = new Set<string>(['hire_date', 'last_day'])

/** Canonicalize a year-first date, preserving a blank and rejecting nonexistent days. */
function normalizeDate(value: string): string | undefined {
  const text = value.trim()
  if (!text) return ''
  const match = /^(\d{4})([-./])(\d{1,2})\2(\d{1,2})$/.exec(text)
  if (!match || match[1] === '0000') return undefined
  const date = `${match[1]}-${match[3]?.padStart(2, '0')}-${match[4]?.padStart(2, '0')}`
  const day = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(day.valueOf()) || !day.toISOString().startsWith(`${date}T`) ? undefined : date
}

/** Detail values come back as strings or numbers; the form keeps them all as text. */
function initial(person: HrEmployee | null): Values {
  const values: Values = { name: person?.name ?? '', number: person?.number ?? '', status: person?.status ?? '在职' }
  for (const key of BASIC) values[key] ??= String(person?.[key] ?? '')
  for (const [key, value] of Object.entries(person?.details ?? {})) values[`details.${key}`] = value == null ? '' : String(value)
  return values
}

/**
 * Render the form.
 * @param props - the employee being edited (absent for a new one), the service's choices, copy, and the commands.
 * @returns the form element.
 */
export function EmployeeForm({ person, options, busy, labels, prefill, feishuLabel, onSubmit, onCancel }: {
  readonly person: HrEmployee | null
  readonly options: HrEmployeeOptions
  readonly busy: boolean
  readonly labels: FormLabels
  readonly prefill: RegistrationFields | undefined
  readonly feishuLabel?: string | undefined
  readonly onSubmit: (fields: EmployeeFields, prepareFeishu: boolean) => void
  readonly onCancel: () => void
}): ReactNode {
  const [start] = useState<Values>(() => Object.assign(initial(person), prefill))
  const [values, setValues] = useState<Values>(start)
  const [invalid, setInvalid] = useState(false)
  const [invalidDate, setInvalidDate] = useState<{ readonly key: string } | null>(null)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!invalidDate) return
    const input = form.current?.elements.namedItem(invalidDate.key)
    if (!(input instanceof HTMLInputElement)) return
    const group = input.closest('details')
    if (group) group.open = true
    input.focus({ preventScroll: true })
    input.closest('[data-employee-date-field]')?.scrollIntoView({ block: 'nearest' })
  }, [invalidDate])
  // Basic information and the HR-owned detail keys belong to Feishu HR for a linked employee.
  const linked = person?.source === 'feishu'
  const owned = new Set(linked ? options.feishu_detail_fields ?? [] : [])
  const set = (key: string, value: string): void => {
    setValues(current => ({ ...current, [key]: value }))
    setInvalid(false)
    setInvalidDate(current => current?.key === key ? null : current)
  }
  const dateInput = (key: string, label: string): ReactNode => (
    <EmployeeDateField key={key} name={key} label={label} value={values[key] ?? ''} invalid={invalidDate?.key === key}
      labels={labels} onChange={(value) => { set(key, value) }} />
  )

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!person && (!values.name?.trim() || !values.number?.trim())) { setInvalid(true); return }
    const fields: Record<string, unknown> = {}
    const details: Record<string, string | number | null> = {}
    // An edit sends only what changed, so values the account cannot see or Feishu owns are never sent back.
    const changed = (key: string): boolean => person === null ? Boolean(values[key]) : values[key] !== start[key]
    const dateKeys = [
      ...(linked ? [] : DATES),
      ...(options.detail_groups ?? []).flatMap(group => group.fields.filter(field => field.input === 'date' && !owned.has(field.key))
        .map(field => `details.${field.key}`)),
    ]
    const dates = new Map<string, string | null>()
    for (const key of dateKeys) {
      if (!changed(key)) continue
      const normalized = normalizeDate(values[key] ?? '')
      if (normalized === undefined) { setInvalidDate({ key }); return }
      dates.set(key, normalized || null)
    }
    for (const key of ['name', 'number', ...BASIC]) {
      if (!changed(key) || (linked && key !== 'name' && key !== 'number')) continue
      fields[key] = DATES.has(key) ? dates.get(key) : values[key]
    }
    for (const group of options.detail_groups ?? []) {
      for (const field of group.fields) {
        const key = `details.${field.key}`
        if (!changed(key) || owned.has(field.key)) continue
        details[field.key] = field.input === 'date' ? dates.get(key) ?? null
          : !values[key] ? null : field.input === 'number' ? Number(values[key]) : values[key]
      }
    }
    if (Object.keys(details).length) fields.details = details
    const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null
    onSubmit(fields as EmployeeFields, submitter instanceof HTMLButtonElement && submitter.name === 'prepare-feishu')
  }

  const basicLabels: Record<(typeof BASIC)[number], string> = {
    department: labels.department, job: labels.job, status: labels.status, hire_date: labels.hireDate, last_day: labels.lastDay,
    employment_type: labels.employmentType, manager: labels.manager, email: labels.email, work_location: labels.workLocation,
  }
  const basicInput = (key: (typeof BASIC)[number]): ReactNode => {
    if (DATES.has(key)) return dateInput(key, basicLabels[key])
    const choices = key === 'status' ? options.statuses : key === 'employment_type' ? options.employment_types : undefined
    return (
      <label key={key} className={css.field}>
        <span>{basicLabels[key]}</span>
        {choices ? (
          <select className={css.input} value={values[key]} disabled={linked} onChange={(event) => { set(key, event.target.value) }}>
            {key === 'employment_type' ? <option value="">{labels.select}</option> : null}
            {choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
          </select>
        ) : (
          <input className={css.input} type={key === 'email' ? 'email' : 'text'} value={values[key]}
            maxLength={240} disabled={linked} onChange={(event) => { set(key, event.target.value) }} />
        )}
      </label>
    )
  }

  return (
    <form ref={form} data-hr-form="" className={css.form} onSubmit={submit} aria-label={labels.heading}>
      {linked ? <p className={css.hint} role="note">{labels.locked}</p> : null}
      {!linked ? <fieldset className={css.group}>
        <legend className={css.legend}>{labels.basic}</legend>
        <div className={css.grid}>
          <label className={css.field}>
            <span>{labels.name}</span>
            <input className={css.input} value={values.name} maxLength={100} data-modal-autofocus aria-invalid={invalid || undefined}
              disabled={linked} onChange={(event) => { set('name', event.target.value) }} />
          </label>
          <label className={css.field}>
            <span>{labels.number}</span>
            <input className={css.input} value={values.number} maxLength={40} aria-invalid={invalid || undefined}
              disabled={person !== null} onChange={(event) => { set('number', event.target.value) }} />
          </label>
          {BASIC.map(basicInput)}
        </div>
        {invalid ? <span className={css.invalid} role="alert">{labels.required}</span> : null}
      </fieldset> : null}
      {(options.detail_groups ?? []).filter(group => group.fields.some(field => !owned.has(field.key))).map((group, index) => (
        <details key={group.key} className={css.details} open={linked && index === 0 ? true : undefined}>
          <summary className={css.summary}>{group.label}</summary>
          <div className={css.grid}>
            {group.fields.filter(field => !owned.has(field.key)).map(field => field.input === 'date' ? dateInput(`details.${field.key}`, field.label) : (
              <DetailInput key={field.key} field={field} value={values[`details.${field.key}`] ?? ''} select={labels.select}
                disabled={owned.has(field.key)} onChange={(value) => { set(`details.${field.key}`, value) }} />
            ))}
          </div>
        </details>
      ))}
      <div className={css.actions}>
        <Button variant="outline" onClick={onCancel} disabled={busy}>{labels.cancel}</Button>
        <Button variant="primary" type="submit" disabled={busy}>{labels.save}</Button>
        {feishuLabel ? <Button variant="outline" type="submit" name="prepare-feishu" disabled={busy}>{feishuLabel}</Button> : null}
      </div>
    </form>
  )
}

/** Keep the displayed date independent of the browser calendar's regional format. */
function EmployeeDateField({ name, label, value, invalid, labels, onChange }: {
  readonly name: string
  readonly label: string
  readonly value: string
  readonly invalid: boolean
  readonly labels: Pick<FormLabels, 'datePlaceholder' | 'dateInvalid' | 'calendar'>
  readonly onChange: (value: string) => void
}): ReactNode {
  const id = useId()
  const picker = useRef<HTMLInputElement>(null)
  const normalized = normalizeDate(value)
  const hasPicker = typeof HTMLInputElement !== 'undefined' && typeof HTMLInputElement.prototype.showPicker === 'function'
  return (
    <div className={css.field} data-employee-date-field="">
      <label htmlFor={id}>{label}</label>
      <div className={css.dateControl}>
        <input id={id} name={name} type="text" className={css.input} autoComplete="off" value={value}
          placeholder={labels.datePlaceholder} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={(event) => { onChange(event.target.value) }}
          onBlur={() => { if (normalized !== undefined && normalized !== value) onChange(normalized) }} />
        {hasPicker ? <>
          <input ref={picker} type="date" className={css.nativeDate} tabIndex={-1} aria-hidden="true" value={normalized ?? ''}
            onChange={(event) => { onChange(event.target.value) }} />
          <button type="button" className={css.calendarButton} aria-label={`${label} · ${labels.calendar}`}
            onClick={() => { picker.current?.showPicker() }}>{labels.calendar}</button>
        </> : null}
      </div>
      {invalid ? <span className={css.dateError} id={`${id}-error`} role="alert">{labels.dateInvalid}</span> : null}
    </div>
  )
}

function DetailInput({ field, value, select, disabled, onChange }: {
  readonly field: HrDetailField
  readonly value: string
  readonly select: string
  readonly disabled: boolean
  readonly onChange: (value: string) => void
}): ReactNode {
  const wide = field.input === 'textarea'
  return (
    <label className={wide ? `${css.field} ${css.wide}` : css.field}>
      <span>{field.label}</span>
      {field.input === 'select' ? (
        <select className={css.input} value={value} disabled={disabled} onChange={(event) => { onChange(event.target.value) }}>
          <option value="">{select}</option>
          {(field.options ?? []).map(choice => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      ) : field.input === 'textarea' ? (
        <textarea className={css.input} rows={3} value={value} maxLength={field.max_length} disabled={disabled}
          onChange={(event) => { onChange(event.target.value) }} />
      ) : (
        <input className={css.input} type={field.input === 'text' || !field.input ? 'text' : field.input} value={value}
          min={field.input === 'number' ? 0 : undefined} maxLength={field.max_length} disabled={disabled}
          onChange={(event) => { onChange(event.target.value) }} />
      )}
    </label>
  )
}
