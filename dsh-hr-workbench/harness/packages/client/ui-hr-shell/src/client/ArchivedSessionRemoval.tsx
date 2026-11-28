/** Workbench-only action for removing an archived conversation. */
import { useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ContextMenuTargetMap } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { HrApiError, removeArchivedSession } from './api.ts'
import css from './ArchivedSessionRemoval.module.css'

type Target = ContextMenuTargetMap['session']
type ErrorKey = 'sessionRemoveArchiveFirst' | 'sessionRemoveUnavailable' | 'sessionRemoveUnconfirmed'

type DialogActions = {
  close: () => void
  confirm: (target: Target) => Promise<void>
}

type DialogProps = PropsLocale<'hrShell'> & DialogActions & { target: Target }

function RemovalDialog({ target, close, confirm, t }: DialogProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ErrorKey | null>(null)
  const cancel = () => { if (!pending) close() }
  const remove = async () => {
    setPending(true)
    setError(null)
    try {
      await confirm(target)
    } catch (reason) {
      setPending(false)
      if (reason instanceof HrApiError && reason.status === 409) setError('sessionRemoveArchiveFirst')
      else if (reason instanceof HrApiError && [403, 404].includes(reason.status)) setError('sessionRemoveUnavailable')
      else setError('sessionRemoveUnconfirmed')
    }
  }
  return <Modal open tone="warning" onClose={cancel} closeLabel={t('sessionRemoveCancel')}
    title={t('sessionRemove')} description={t('sessionRemoveBody', { title: target.displayTitle })}
    footer={<>
      <Button variant="outline" disabled={pending} onClick={cancel} data-modal-autofocus>{t('sessionRemoveCancel')}</Button>
      <Button variant="outline" className={css.confirm} disabled={pending} onClick={() => { void remove() }}>
        {t(pending ? 'sessionRemovePending' : 'sessionRemoveConfirm')}
      </Button>
    </>}
  >
    {error !== null && <p className={css.error} role="alert">{t(error)}</p>}
  </Modal>
}

type OverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'hrShell'> & InjectFace<DialogActions & {
  hooks: { target: HostObservable<Target | null> }
}>

function RemovalOverlay({ useTarget, ...props }: OverlayProps) {
  const target = useTarget(value => value)
  return target === null ? null : <RemovalDialog key={target.sessionId} target={target} {...props} />
}

function refreshSessionCatalogOnRemoval(ctx: Context): void {
  const workspaces = ctx.workspaces.list
  const membership = () => new Set(workspaces.getSnapshot().items.flatMap(workspace => workspace.sessionIds))
  let previous = membership()
  ctx.effect(() => workspaces.subscribe(() => {
    const next = membership()
    const removed = [...previous].filter(id => !next.has(id))
    previous = next
    if (removed.length === 0) return
    const refresh = async () => {
      await ctx.sessions.refresh()
      // A concurrent list request can have started under the previous membership.
      if (ctx.sessions.list.getSnapshot().ids.some(id => removed.includes(id))) await ctx.sessions.refresh()
    }
    void refresh().catch((error: unknown) => { ctx.logger.warn('HR Session catalog refresh failed: %s', error) })
  }), 'hr-shell: refresh Session list after membership removal')
}

/**
 * Contribute the action and confirmation to the existing session menu and frame overlay.
 * @param ctx - Workbench Client with workspace, access and menu services.
 */
export function registerArchivedSessionRemoval(ctx: Context): void {
  refreshSessionCatalogOnRemoval(ctx)
  const t = ctx.locale.bind('hrShell')
  const target = createSnapshotStore<Target | null>(null)
  const access = (item: Target) => ctx.remoteAccess.source('session', item.sessionId, 'workspace/unarchiveSession')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'hr.session.remove', target: 'session', order: 650,
    observe: item => [ctx.workspaces.list, ctx.locale, access(item)],
    resolve: item => access(item).getSnapshot() && ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(item.sessionId)
      ? [{ id: 'remove', label: t('sessionRemove'), icon: { key: 'workspace.delete' }, danger: true,
        separatorBefore: true, afterContent: true, run: () => { target.set(item) } }]
      : [],
  }), 'hr-shell: archived Session removal menu')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'hr.session.remove', locale: 'hrShell',
    inject: () => ({
      hooks: { target },
      close: () => { target.set(null) },
      confirm: async (item: Target) => {
        await removeArchivedSession(item.sessionId)
        if (target.getSnapshot() === item) target.set(null)
        ctx.contextMenus.notify(t('sessionRemoved'), true)
      },
    }),
  }, RemovalOverlay))
}
