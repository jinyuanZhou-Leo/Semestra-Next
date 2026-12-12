import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { useEffect } from 'react'
import { onClockTick } from '@/modules/schedule/time'
import { invalidateTasks, taskQueryKeys } from './queries'

/**
 * Whether the answer of a loaded list or count of the Program has changed by itself: the backend
 * said in how many seconds (`next_change_in`), counted here from when the answer arrived
 * (`dataUpdatedAt`) by this page's clock, so a clock off the server's does not matter. (The
 * page's own optimistic writes also move `dataUpdatedAt`; each is followed by a read.)
 */
function changed(queryClient: QueryClient, programId: string, now: number): boolean {
  return queryClient
    .getQueryCache()
    .findAll({
      type: 'active',
      predicate: (query) =>
        taskQueryKeys.watchesDue(query.queryKey) &&
        (query.queryKey[0] as { path?: { program_id?: string } }).path?.program_id === programId,
    })
    .some((query) => {
      const seconds = (query.state.data as { next_change_in?: number } | undefined)?.next_change_in
      return seconds !== undefined && query.state.dataUpdatedAt + seconds * 1000 <= now
    })
}

/**
 * Rendered once for the signed-in app (`overlays`). The backend decides what is due today and
 * overdue, and counts them; this reads the tasks of the open Program again once that answer has
 * changed by itself, so a page left open stays right. It looks on the shared clock tick
 * (`onClockTick`, every 30 s), not with a timer of its own set for the moment: a timer does not
 * run while the computer sleeps, the tick sees the time it woke to. It is the only place that
 * reads again, however many cards and lists show tasks.
 */
export function TaskDueWatcher() {
  const programId = (useParams({ strict: false }) as { programId?: string }).programId
  return programId ? <DueWatch programId={programId} /> : null
}

export function DueWatch({ programId }: { programId: string }) {
  const queryClient = useQueryClient()
  useEffect(
    () =>
      onClockTick(() => {
        if (changed(queryClient, programId, Date.now())) void invalidateTasks(queryClient)
      }),
    [programId, queryClient],
  )
  return null
}
