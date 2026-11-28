/** Who is signed in to the HR service: one observable snapshot and the commands that change it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { chooseAccount, readSession, recordFeishuActivity, signOutFeishu, type HrAccount } from './api.ts'

/** Result codes the service appends to the landing address after a failed Feishu sign-in. */
const LOGIN_FAILURES = ['state', 'cancelled', 'provider', 'denied'] as const
type LoginFailure = (typeof LOGIN_FAILURES)[number]
const ACCESS_FIELDS = [
  'id', 'view_sensitive', 'maintain_templates', 'review_employee_imports', 'export_sensitive', 'manage_access', 'manage_sync',
  'view_attendance', 'manage_attendance',
] as const

/** Which failure, if any, the page was opened with; the code is consumed so a reload does not repeat it. */
function takeLoginFailure(): LoginFailure | undefined {
  const url = new URL(location.href)
  const code = url.searchParams.get('login')
  if (code === null) return undefined
  url.searchParams.delete('login')
  history.replaceState(history.state, '', url)
  return LOGIN_FAILURES.find(item => item === code)
}

/** What the shell draws around the pages. */
export type SessionSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'error'; readonly message: string }
  | {
    readonly status: 'signin'
    readonly authMode: 'mock' | 'feishu'
    readonly accounts: readonly HrAccount[]
    readonly feishuQuickLogin: boolean
    readonly failure?: LoginFailure
  }
  | {
    readonly status: 'ready'
    readonly authMode: 'mock' | 'feishu'
    readonly actor: HrAccount
    readonly accounts: readonly HrAccount[]
    /** How often an open panel checks its workbench session. */
    readonly accessCheckSeconds: number | null
    readonly documentReauthRequired: boolean
    /** Counts each successful read; pages read their data again when it changes. */
    readonly epoch: number
  }

/**
 * Create the session source with its commands.
 * @returns the observable and its commands.
 */
export function createSessionSource() {
  const store = createSnapshotStore<SessionSnapshot>({ status: 'loading' })
  let generation = 0
  let epoch = 0
  let pendingFailure = takeLoginFailure()
  let checking = false
  let lastActivity = -Infinity

  async function load(): Promise<void> {
    const mine = ++generation
    const publish = (next: SessionSnapshot): void => { if (mine === generation) store.set(next) }
    // Keep the pages mounted while a signed-in session is only being confirmed again.
    if (store.getSnapshot().status !== 'ready') publish({ status: 'loading' })
    try {
      const session = await readSession()
      if (mine !== generation) return
      if (!session.available) {
        publish({ status: 'unavailable' })
        return
      }
      const authMode = session.auth_mode ?? 'mock'
      if (!session.actor) {
        const failure = pendingFailure
        pendingFailure = undefined
        publish({ status: 'signin', authMode, accounts: session.accounts ?? [],
          feishuQuickLogin: authMode === 'feishu' && session.feishu_quick_login === true,
          ...(failure ? { failure } : {}) })
        return
      }
      publish({ status: 'ready', authMode, actor: session.actor, accounts: session.accounts ?? [],
        documentReauthRequired: session.feishu_document_reauth_required === true,
        accessCheckSeconds: session.access_check_seconds ?? null, epoch: ++epoch })
      activity()
    } catch (error) {
      publish({ status: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  async function checkAccess(): Promise<void> {
    const before = store.getSnapshot()
    if (checking || before.status !== 'ready' || !before.accessCheckSeconds) return
    checking = true
    try {
      const session = await readSession()
      if (store.getSnapshot() === before) {
        if (ACCESS_FIELDS.some(key => session.actor?.[key] !== before.actor[key])) location.reload()
        else if (before.documentReauthRequired !== (session.feishu_document_reauth_required === true)) {
          store.set({ ...before, documentReauthRequired: session.feishu_document_reauth_required === true })
        }
      }
    } catch (error) {
      console.warn('HR workbench login check failed:', error instanceof Error ? error.name : 'unavailable')
    } finally {
      checking = false
    }
  }

  function activity(): void {
    const session = store.getSnapshot()
    const now = performance.now()
    if (session.status !== 'ready' || session.authMode !== 'feishu' || now - lastActivity < 60_000) return
    lastActivity = now
    void recordFeishuActivity().catch(() => { void checkAccess() })
  }

  async function run(action: () => Promise<unknown>): Promise<void> {
    ++generation
    store.set({ status: 'loading' })
    try {
      await action()
    } catch (error) {
      store.set({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      return
    }
    await load()
  }

  return {
    source: store,
    load,
    checkAccess,
    activity,
    signIn: (account: string) => run(() => chooseAccount(account)),
    signOut: () => run(signOutFeishu),
  }
}
