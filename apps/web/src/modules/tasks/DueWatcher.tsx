import type { Task } from '@semestra/api-client'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useProgram } from '@/modules/academics/queries'
import { nextDueChange } from './due-watch'
import { invalidateTasks, taskQueryKeys } from './queries'

/** The unfinished tasks the loaded lists of a Program hold. */
function loadedTasks(queryClient: QueryClient, programId: string): Task[] {
  return queryClient
    .getQueryCache()
    .findAll({
      predicate: (query) =>
        taskQueryKeys.isItemQuery(query.queryKey) &&
        (query.queryKey[0] as { path?: { program_id?: string } }).path?.program_id === programId,
    })
    .flatMap((query) => (query.state.data as { items?: Task[] } | undefined)?.items ?? [])
}

/**
 * Rendered once for the signed-in app (`overlays`). The backend decides what is due today and
 * overdue, and counts them; this reads the tasks of the open Program again at the moments that
 * answer changes by itself (see `nextDueChange`), so a page left open stays right. It is the only
 * place that does, however many cards and lists show tasks.
 */
export function TaskDueWatcher() {
  const programId = (useParams({ strict: false }) as { programId?: string }).programId
  return programId ? <DueWatch programId={programId} /> : null
}

export function DueWatch({ programId }: { programId: string }) {
  const timezone = useProgram(programId).data?.timezone
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!timezone) return
    let timer: number | undefined
    const arm = () => {
      window.clearTimeout(timer)
      const at = nextDueChange(loadedTasks(queryClient, programId), timezone, Date.now())
      if (at === null) return
      timer = window.setTimeout(() => {
        void invalidateTasks(queryClient)
        arm()
      }, at - Date.now())
    }
    arm()
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && taskQueryKeys.isItemQuery(event.query.queryKey)) arm()
    })
    return () => {
      stop()
      window.clearTimeout(timer)
    }
  }, [programId, timezone, queryClient])
  return null
}
