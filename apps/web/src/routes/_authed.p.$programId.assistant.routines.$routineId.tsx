import {
  agentSessionListOptions,
  agentRoutineGetOptions,
  agentRoutineRunListOptions,
} from '@semestra/api-client/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { RoutinesPage } from '@/modules/assistant/routines/RoutinesPage'
import { useRoutinesNavigate } from '@/modules/assistant/routines/navigate'

/** One routine (M12 定时任务): its prompt and runs. */
export const Route = createFileRoute('/_authed/p/$programId/assistant/routines/$routineId')({
  loader: ({ context, params }) => {
    const { queryClient } = context
    void queryClient.prefetchQuery(agentSessionListOptions({ query: { limit: 100 } }))
    void queryClient.prefetchQuery(agentRoutineRunListOptions({ path: { id: params.routineId } }))
    // A deleted routine shows its own empty state instead of the route's error.
    return queryClient
      .ensureQueryData(agentRoutineGetOptions({ path: { id: params.routineId } }))
      .catch(() => undefined)
  },
  component: Routine,
})

function Routine() {
  const { programId, routineId } = Route.useParams()
  const navigate = useRoutinesNavigate(programId)
  return <RoutinesPage programId={programId} routineId={routineId} navigate={navigate} />
}
