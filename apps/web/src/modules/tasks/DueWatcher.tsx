import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { useEffect } from 'react'
import { waitForDueChange } from './due-watch'
import { invalidateTasks, taskQueryKeys } from './queries'

/** What the loaded lists and counts of a Program say about when they next change. */
function loadedChanges(queryClient: QueryClient, programId: string): string[] {
  return queryClient
    .getQueryCache()
    .findAll({
      type: 'active',
      predicate: (query) =>
        taskQueryKeys.watchesDue(query.queryKey) &&
        (query.queryKey[0] as { path?: { program_id?: string } }).path?.program_id === programId,
    })
    .flatMap((query) => {
      const at = (query.state.data as { next_change_at?: string } | undefined)?.next_change_at
      return at ? [at] : []
    })
}

/**
 * Rendered once for the signed-in app (`overlays`). The backend decides what is due today and
 * overdue, and counts them; this reads the tasks of the open Program again at the moments that
 * answer changes by itself (`next_change_at` of what is shown), so a page left open stays right. It is the only
 * place that does, however many cards and lists show tasks.
 */
export function TaskDueWatcher() {
  const programId = (useParams({ strict: false }) as { programId?: string }).programId
  return programId ? <DueWatch programId={programId} /> : null
}

export function DueWatch({ programId }: { programId: string }) {
  const queryClient = useQueryClient()
  useEffect(() => {
    let timer: number | undefined
    const arm = () => {
      window.clearTimeout(timer)
      const wait = waitForDueChange(loadedChanges(queryClient, programId), Date.now())
      // What the read brings sets the next wait (the cache event below).
      if (wait !== null) timer = window.setTimeout(() => void invalidateTasks(queryClient), wait)
    }
    arm()
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && taskQueryKeys.watchesDue(event.query.queryKey)) arm()
    })
    return () => {
      stop()
      window.clearTimeout(timer)
    }
  }, [programId, queryClient])
  return null
}
