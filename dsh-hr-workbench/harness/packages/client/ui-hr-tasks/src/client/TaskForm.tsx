/** The create and edit form for one task. */
import { useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HrEmployeeName, HrTask, TaskFields } from './api.ts'
import css from './TasksPage.module.css'

/** Copy the form needs from the page's locale. */
export interface FormLabels {
  readonly heading: string
  readonly title: string
  readonly owner: string
  readonly due: string
  readonly time: string
  readonly employee: string
  readonly noEmployee: string
  readonly save: string
  readonly cancel: string
  readonly titleRequired: string
}

/**
 * Render the form.
 * @param props - the task being edited (absent for a new one), choices, copy, and the commands.
 * @returns the form element.
 */
export function TaskForm({ task, owners, employees, defaultOwner, today, busy, labels, onSubmit, onCancel }: {
  readonly task: HrTask | null
  readonly owners: readonly { readonly id: string; readonly name: string }[]
  readonly employees: readonly HrEmployeeName[]
  readonly defaultOwner: string
  readonly today: string
  readonly busy: boolean
  readonly labels: FormLabels
  readonly onSubmit: (fields: TaskFields) => void
  readonly onCancel: () => void
}): ReactNode {
  const [title, setTitle] = useState(task?.title ?? '')
  const [owner, setOwner] = useState(task?.owner_id ?? defaultOwner)
  const [due, setDue] = useState(task?.due_date ?? today)
  const [time, setTime] = useState(task?.due_time ?? '')
  const [employee, setEmployee] = useState(task?.employee_id ?? '')
  const [invalid, setInvalid] = useState(false)

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (!title.trim()) { setInvalid(true); return }
    onSubmit({ title: title.trim(), owner_id: owner, employee_id: employee || null, due_date: due, due_time: time || null })
  }

  return (
    <form data-hr-form="" className={css.form} onSubmit={submit} aria-label={labels.heading}>
      <label className={css.formField}>
        <span>{labels.title}</span>
        <input className={css.input} value={title} maxLength={100} data-modal-autofocus aria-invalid={invalid || undefined}
          onChange={(event) => { setTitle(event.target.value); setInvalid(false) }} />
        {invalid ? <span className={css.invalid} role="alert">{labels.titleRequired}</span> : null}
      </label>
      <div className={css.formRow}>
        <label className={css.formField}>
          <span>{labels.owner}</span>
          <select className={css.input} value={owner} onChange={(event) => { setOwner(event.target.value) }}>
            {owners.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
        <label className={css.formField}>
          <span>{labels.due}</span>
          <input className={css.input} type="date" value={due} required onChange={(event) => { setDue(event.target.value) }} />
        </label>
        <label className={css.formField}>
          <span>{labels.time}</span>
          <input className={css.input} type="time" value={time} onChange={(event) => { setTime(event.target.value) }} />
        </label>
      </div>
      <label className={css.formField}>
        <span>{labels.employee}</span>
        <select className={css.input} value={employee} onChange={(event) => { setEmployee(event.target.value) }}>
          <option value="">{labels.noEmployee}</option>
          {employees.map(person => <option key={person.id} value={person.id}>{person.name} · {person.number}</option>)}
        </select>
      </label>
      <div className={css.formActions}>
        <Button variant="outline" onClick={onCancel} disabled={busy}>{labels.cancel}</Button>
        <Button variant="primary" type="submit" disabled={busy}>{labels.save}</Button>
      </div>
    </form>
  )
}
