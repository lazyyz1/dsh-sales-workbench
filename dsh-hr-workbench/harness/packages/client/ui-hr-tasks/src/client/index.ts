/** Contributes the Tasks navigation item and page into the HR shell's slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-hr-shell/client'
import { TasksPage, type TasksInjected } from './TasksPage.tsx'
import { createTasksSource } from './tasks-source.ts'
import { en, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** HR tasks copy. */
    hrTasks: keyof typeof en
  }
}

/** Services the feature uses. */
export const inject = ['slots', 'locale']

/**
 * Register into the shell's slots for as long as the shell panel exists.
 * @param ctx - Browser context with slot and locale services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('hrTasks', { en, zh }), 'hr-tasks: labels')
  const { source, load, create, edit, remove, complete, reopen } = createTasksSource()
  ctx.slots.inject('hr.home.agenda', () => ctx.slots.register({
    name: 'hr.home.agenda', locale: 'hrTasks',
    inject: (): TasksInjected => ({
      hooks: { tasks: source },
      load: (reauth: () => void) => { void load(reauth) },
      create, edit, remove, complete, reopen,
    }),
  }, TasksPage))
}
