import type { QueryClient } from '@tanstack/react-query'
import { flushUiPrefs } from '@/app/ui-pref'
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

/** Saves what was changed last; resolves once the server has it. The app waits only so long. */
export async function save(queryClient: QueryClient): Promise<void> {
  leaveEditing()
  const completed = flushCompletions()
  // What waits a moment before it saves (a setting, a card's options) does so now.
  window.dispatchEvent(new Event('pagehide'))
  await Promise.all([completed, flushUiPrefs(queryClient), sent(queryClient)])
}
