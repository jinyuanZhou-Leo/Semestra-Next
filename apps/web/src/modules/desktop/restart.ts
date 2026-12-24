import type { QueryClient } from '@tanstack/react-query'
import { flushUiPrefs } from '@/app/ui-pref'
import { desktopApp } from '@/lib/desktop'
import { flushCompletions } from '@/modules/tasks/completion'

/** Starts Semestra again, which applies what was downloaded; what was just changed is saved. */
export async function restart(queryClient: QueryClient): Promise<void> {
  await Promise.allSettled([flushUiPrefs(queryClient), flushCompletions()])
  await desktopApp()?.restart()
}
