/** Availability of the Feishu employee roster on the administration page. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { readSettings } from './api.ts'

/** A failed availability check keeps the navigation entry reachable for recovery. */
export type SyncAvailability = 'unknown' | 'available' | 'absent'

/**
 * Create the availability source and its check.
 * @returns the observable and the command that reads it again.
 */
export function createSyncAvailability() {
  const store = createSnapshotStore<SyncAvailability>('unknown')
  let generation = 0

  /** Read the roster configuration for the current account. */
  async function check(): Promise<void> {
    const mine = ++generation
    const settings = await readSettings().catch(() => null)
    if (mine !== generation) return
    store.set(settings ? (settings.configured ? 'available' : 'absent') : 'unknown')
  }

  return { source: store, check }
}
