import type { QueryClient } from '@tanstack/react-query'
import { flushUiPrefs } from '@/app/ui-pref'
import { desktopApp } from '@/lib/desktop'
import { atMost } from '@/lib/short-wait'
import { flushCompletions } from '@/modules/tasks/completion'
import { leaveEditing } from '@/modules/tasks/components/editor-exit'

/** Resolves once the changes on their way have been answered. */
function sent(queryClient: QueryClient): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (queryClient.isMutating() > 0) return
      stop()
      resolve()
    }
    const stop = queryClient.getMutationCache().subscribe(check)
    check()
  })
}

/** Starts Semestra again, which applies what was downloaded; what was just changed is saved. */
export async function restart(queryClient: QueryClient): Promise<void> {
  leaveEditing()
  await Promise.allSettled([
    flushUiPrefs(queryClient),
    flushCompletions(),
    atMost(sent(queryClient)),
  ])
  await desktopApp()?.restart()
}
