/** Review fields opened directly from a template catalog entry. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { actOnLibraryRecognition, HrApiError, openLibraryRecognition, readHrContractWord,
  type HrLibraryRecognition as Recognition, type HrReviewAction } from './api.ts'
import { HrTemplateChoices } from './HrTemplateChoices.tsx'
import css from './HrReviewTail.module.css'

/**
 * Open and bind a standalone review to the selected template.
 * @param props - Catalog selection, navigation and locale.
 * @returns Loading, review or outcome for this selection.
 */
export function HrLibraryRecognition({ id, back, t }: PropsLocale<'hrShell'> & { id: string; back: () => void }) {
  const [saved, setSaved] = useState<Recognition>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [attempt, setAttempt] = useState(0)

  function describe(error: unknown): string {
    return error instanceof HrApiError ? error.message : t('reviewUnknown')
  }

  useEffect(() => {
    const controller = new AbortController()
    void openLibraryRecognition(id, controller.signal).then((result) => {
      if (!controller.signal.aborted) setSaved(result)
    }, (error: unknown) => {
      if (!controller.signal.aborted) setProblem(describe(error))
    })
    return () => { controller.abort() }
  }, [id, attempt])

  async function dispatch(action: HrReviewAction): Promise<void> {
    if (!saved) return
    setBusy(true)
    setProblem(undefined)
    try {
      const review = await actOnLibraryRecognition(saved.session_id, saved.review.id, action)
      setSaved({ ...saved, review })
    } catch (error) {
      setProblem(describe(error))
    } finally {
      setBusy(false)
    }
  }

  async function download(): Promise<boolean> {
    if (!saved) return false
    setBusy(true)
    setProblem(undefined)
    try {
      const url = URL.createObjectURL(await readHrContractWord(saved.session_id, saved.review.id, saved.review.version, true))
      const link = document.createElement('a')
      link.href = url
      link.download = 'template-preview.docx'
      link.click()
      setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
      return true
    } catch (error) {
      setProblem(describe(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  const review = saved?.review
  return <section className={css.card} aria-label={t('templateRecognitionTitle')}>
    <header className={css.header}>
      <strong>{t('templateRecognitionTitle')}</strong>
      <Button disabled={busy} onClick={back}>{t('templateBack')}</Button>
    </header>
    {problem && <p role="alert">{problem}</p>}
    {!review && !problem && <p role="status">{t('reviewLoading')}</p>}
    {!review && problem && <Button onClick={() => { setProblem(undefined); setAttempt(value => value + 1) }}>{t('retry')}</Button>}
    {review?.template_draft && <HrTemplateChoices key={review.version} draft={review.template_draft} version={review.version}
      busy={busy} dispatch={dispatch} download={download} t={t} />}
    {review?.status === 'stale' && <p role="alert">{t('templateTargetChanged')}</p>}
    {review?.status === 'expired' && <p role="alert">{t('reviewExpired')}</p>}
    {review?.status === 'cancelled' && <p role="status">{t('reviewCancelled')}</p>}
    {review?.receipt?.documents?.map(item => <a key={item.href} href={item.href}>{item.name}</a>)}
    {review?.status === 'applied' && <p role="status">{t('reviewApplied')}</p>}
  </section>
}
