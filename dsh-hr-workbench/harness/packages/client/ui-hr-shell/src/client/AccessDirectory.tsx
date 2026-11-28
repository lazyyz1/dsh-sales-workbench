/** Select a Feishu member from the administrator's approved directory scope. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, searchAccessCandidates, type AccessAccount, type AccessCandidate } from './api.ts'
import css from './HrShellPage.module.css'

/**
 * Search for a candidate before opening the role form.
 * @param props - localized copy, current accounts, session recovery and selection actions.
 * @returns the member picker.
 */
export function AccessDirectory({ t, accounts, reauth, pick, enterManually }: {
  readonly t: PropsLocale<'hrShell'>['t']
  readonly accounts: readonly AccessAccount[]
  readonly reauth: () => void
  readonly pick: (candidate: AccessCandidate) => void
  readonly enterManually: () => void
}): ReactNode {
  const [name, setName] = useState('')
  const [matches, setMatches] = useState<readonly AccessCandidate[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const pending = useRef<AbortController | null>(null)
  const existing = new Set(accounts.map(account => account.open_id))

  useEffect(() => () => { pending.current?.abort() }, [])

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const query = name.trim()
    if (!query || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setIssue('')
    setMatches(null)
    try {
      const items = await searchAccessCandidates(query, controller.signal)
      if (!controller.signal.aborted) setMatches(items)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof HrApiError && error.status === 401) reauth()
      else setIssue(error instanceof Error ? error.message : t('accessSearchFailed'))
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <form className={css.accessForm} onSubmit={(event) => { void submit(event) }}>
      <label>{t('accessSearchName')}
        <input value={name} maxLength={80} required disabled={busy} onChange={(event) => {
          setName(event.target.value)
          setMatches(null)
          setIssue('')
        }} />
      </label>
      <div className={css.accessActions}>
        <Button variant="primary" type="submit" disabled={busy || !name.trim()}>{t('accessSearch')}</Button>
        <Button variant="outline" onClick={enterManually}>{t('accessManual')}</Button>
      </div>
      {busy ? <p className={css.note} role="status">{t('accessSearching')}</p> : null}
      {issue ? <p role="alert" className={css.note}>{issue}</p> : null}
      {matches?.length === 0 ? <p className={css.note} role="status">{t('accessNoMatches')}</p> : null}
      {matches?.length ? <ul className={css.accessList}>
        {matches.map((candidate) => {
          const department = candidate.departments.join(' / ')
          return (
            <li key={candidate.open_id}>
              <div><span>{candidate.name}</span><span className={css.note}>{department}</span></div>
              {existing.has(candidate.open_id) ? <span className={css.note}>{t('accessAlreadyListed')}</span> : (
                <Button variant="outline" aria-label={t('accessSelectCandidate', { name: candidate.name, department })}
                  onClick={() => { pick(candidate) }}>{t('accessChoose')}</Button>
              )}
            </li>
          )
        })}
      </ul> : null}
    </form>
  )
}
