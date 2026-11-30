/** In-place viewer for an authorized workbench document. */
import { useRef, useState, type ReactNode } from 'react'
import { Button, FileTypeIcon, IconCloseOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { HrDocumentPreviewInput } from './slot-contract.ts'
import css from './HrDocumentPreview.module.css'

/**
 * Display an inline PDF while keeping its source list mounted.
 * @param props - the authorized file addresses and dialog controls.
 * @returns the document preview dialog.
 */
export function HrDocumentPreview({ title, iconPath, details, pdfUrl, originalUrl, printOnOpen, t, onClose }:
HrDocumentPreviewInput & PropsLocale<'hrShell'>): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null)
  const printOpened = useRef(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)

  function print(): void {
    const viewer = frame.current?.contentWindow
    viewer?.focus()
    viewer?.print()
  }

  return (
    <Modal open headless title={title} onClose={onClose} className={css.previewDialog ?? ''}>
      <div className={css.previewHeader}>
        <div className={css.previewIdentity}>
          <FileTypeIcon path={iconPath} size={28} />
          <div>
            <h2>{title}</h2>
            {details ? <span className={css.previewDetails}>{details}</span> : null}
          </div>
        </div>
        <div className={css.previewActions}>
          <a className={css.previewDownload} href={originalUrl}>{t('previewDownloadOriginal')}</a>
          <Button variant="outline" size="sm" disabled={status !== 'ready'} onClick={print}>{t('previewPrint')}</Button>
        </div>
        <Button className={css.previewClose} size="sm" data-modal-autofocus aria-label={t('previewClose')}
          icon={<IconCloseOutlineRegular size={16} />} onClick={onClose} />
      </div>
      <div className={css.previewBody} aria-busy={status === 'loading'}>
        <iframe key={attempt} ref={frame} className={css.previewFrame} data-ready={status === 'ready' || undefined}
          src={pdfUrl} title={title} tabIndex={0}
          onLoad={(event) => {
            const ready = event.currentTarget.contentDocument?.contentType === 'application/pdf'
            setStatus(ready ? 'ready' : 'failed')
            if (ready && printOnOpen && !printOpened.current) {
              printOpened.current = true
              requestAnimationFrame(print)
            }
          }}
          onError={() => { setStatus('failed') }} />
        {status === 'loading' ? <p className={css.previewStatus} role="status">{t('previewLoading')}</p> : null}
        {status === 'failed' ? <div className={css.previewStatus} role="alert">
          <p>{t('previewFailed')}</p>
          <Button variant="outline" size="sm" onClick={() => { setStatus('loading'); setAttempt(current => current + 1) }}>{t('retry')}</Button>
        </div> : null}
      </div>
    </Modal>
  )
}
