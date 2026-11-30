/** Administrator view of workbench business roles. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, readAccess, saveAccess, type AccessAccount, type AccessCandidate, type AccessList, type AccessRole } from './api.ts'
import { AccessDirectory } from './AccessDirectory.tsx'
import css from './HrShellPage.module.css'

/** The administrative page id reserved by the shell. */
export const ACCESS_PAGE = 'access'

type Copy = PropsLocale<'hrShell'>['t']
const NON_ADMIN_ROLES = ['staff', 'reviewer'] as const
const ROLES = [...NON_ADMIN_ROLES, 'admin'] as const

/**
 * View and update account roles using the server revision.
 * @param props - locale, current administrator and session recovery callback.
 * @returns the access-management page.
 */
export function AccessPage({ t, actorId, reauth }: { readonly t: Copy; readonly actorId: string; readonly reauth: () => void }): ReactNode {
  const [access, setAccess] = useState<AccessList | null>(null)
  const [draft, setDraft] = useState<AccessAccount | null>(null)
  const [picking, setPicking] = useState(false)
  const [candidate, setCandidate] = useState<AccessCandidate | null>(null)
  const [reload, setReload] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [readIssue, setReadIssue] = useState('')
  const [notice, setNotice] = useState('')
  const separateRoleManagers = access?.separate_role_managers === true
  const roles = candidate && !separateRoleManagers ? NON_ADMIN_ROLES : ROLES
  const roleLabel = (role: AccessRole): string => t(separateRoleManagers && role === 'admin' ? 'accessFullHr' : role)

  useEffect(() => {
    const controller = new AbortController()
    setReadIssue('')
    void readAccess(controller.signal).then(setAccess, (error: unknown) => {
      if (controller.signal.aborted) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setReadIssue(error instanceof Error ? error.message : t('accessFailed'))
    })
    return () => { controller.abort() }
  }, [reload, reauth, t])

  function edit(account: AccessAccount, person: AccessCandidate | null = null): void {
    setPicking(false)
    setCandidate(person)
    setDraft(account)
    setConfirming(false)
    setIssue('')
    setNotice('')
  }

  function add(person: AccessCandidate | null): void {
    edit({
      open_id: person?.open_id ?? '', actor_id: '', name: person?.name ?? '',
      role: 'staff', revision: 0,
    }, person)
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!draft) return
    if ((draft.revision > 0 || candidate) && !confirming) {
      setConfirming(true)
      return
    }
    setBusy(true)
    setIssue('')
    try {
      await saveAccess(draft)
      setDraft(null)
      setNotice(t('accessSaved'))
      if (draft.actor_id === actorId) reauth()
      else setReload(value => value + 1)
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setIssue(error instanceof Error ? error.message : t('accessFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={css.access}>
      <header className={css.accessHeader}>
        <h1 className={css.title}>{t('access')}</h1>
        <Button variant="primary" disabled={!access} onClick={() => {
          if (access?.directory_configured) setPicking(true)
          else add(null)
        }}>
          {t('accessAdd')}
        </Button>
      </header>
      <p className={css.note}>{t('accessFeishuPolicy')}</p>
      {access?.directory_configured ? (
        <p className={css.note} role={access.department_roles_ready ? undefined : 'status'}>
          {t(access.department_roles_ready ? 'accessDepartmentHr' : 'accessDepartmentUnavailable')}
        </p>
      ) : null}
      {notice ? <p className={css.note} role="status">{notice}</p> : null}
      {readIssue ? <div role="alert" className={css.note}>
        {readIssue}{' '}<Button variant="outline" onClick={() => { setReload(value => value + 1) }}>{t('retry')}</Button>
      </div> : null}
      {!access && !readIssue ? <p className={css.note} role="status">{t('loading')}</p> : null}
      {access ? <ul className={css.accessList}>
        {access.items.map(account => (
          <li key={account.open_id}>
            <div>
              <span>{account.name} · {account.department_hr ? t('accessFullHr') : roleLabel(account.role)}
                {account.owner || (account.department_hr && !separateRoleManagers && account.role === 'admin') ? ` · ${t('accessOwner')}` : ''}
              </span>
            </div>
            <Button variant="outline" onClick={() => { edit(account) }}>{t('accessEdit')}</Button>
          </li>
        ))}
      </ul> : null}
      <Modal className="hr-workbench-dialog" open={picking || draft !== null} title={t(draft?.revision ? 'accessEdit' : 'accessAdd')} closeLabel={t('cancelAccess')}
        onClose={() => { if (!busy) { setPicking(false); setDraft(null) } }}>
        {picking && access ? (
          <AccessDirectory t={t} accounts={access.items} reauth={reauth} pick={add} enterManually={() => { add(null) }} />
        ) : null}
        {draft ? <form className={css.accessForm} onSubmit={(event) => { void submit(event) }}>
          {confirming ? <p role="status">{candidate
            ? t('accessGrantNotice', { name: draft.name, department: candidate.departments.join(' / '), role: roleLabel(draft.role) })
            : t('revokeNotice', { name: draft.name })}</p> : <>
            {candidate ? <p className={css.note}>{candidate.departments.join(' / ')}</p> : null}
            {draft.department_hr || candidate ? <p className={css.note}>{t('accessDepartmentRoleHint')}</p> : null}
            <label>{t('accessOpenId')}
              <input value={draft.open_id} required pattern="ou_[A-Za-z0-9_-]{1,117}" readOnly={draft.revision > 0 || candidate !== null} disabled={busy}
                onChange={(event) => { setDraft({ ...draft, open_id: event.target.value.trim() }) }} />
            </label>
            <label>{t('accessName')}
              <input value={draft.name} maxLength={100} required readOnly={candidate !== null} disabled={busy}
                onChange={(event) => { setDraft({ ...draft, name: event.target.value }) }} />
            </label>
            <label>{t('accessRole')}
              <select value={draft.role} disabled={busy}
                onChange={(event) => {
                  const role = roles.find(value => value === event.target.value)
                  if (role) setDraft({ ...draft, role })
                }}>
                {roles.map(role => <option key={role} value={role}>{roleLabel(role)}</option>)}
              </select>
              <span className={css.note}>{t(draft.role === 'admin' ? (separateRoleManagers ? 'accessFullHrHint' : 'adminHint')
                : draft.role === 'reviewer' ? 'reviewerHint' : 'staffHint')}</span>
            </label>
          </>}
          {issue ? <p role="alert" className={css.note}>{issue}</p> : null}
          <div className={css.accessActions}>
            <Button variant="outline" disabled={busy} onClick={() => {
              if (confirming) setConfirming(false)
              else setDraft(null)
            }}>{t(confirming ? 'accessBack' : 'cancelAccess')}</Button>
            <Button variant="primary" type="submit" disabled={busy || !draft.name.trim() || !draft.open_id}>
              {t(confirming ? 'accessConfirm' : candidate ? 'accessReviewGrant' : 'accessSave')}
            </Button>
          </div>
        </form> : null}
      </Modal>
    </section>
  )
}
