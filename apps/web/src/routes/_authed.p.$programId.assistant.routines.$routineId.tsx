import { createFileRoute } from '@tanstack/react-router'
import { loadRoutine } from '@/modules/assistant/routines/queries'
import { RoutinesPage } from '@/modules/assistant/routines/RoutinesPage'
import { useRoutinesNavigate } from '@/modules/assistant/routines/navigate'

/** One routine (M12 自动任务): its prompt and runs. */
export const Route = createFileRoute('/_authed/p/$programId/assistant/routines/$routineId')({
  loader: ({ context, params }) =>
    loadRoutine(context.queryClient, params.programId, params.routineId),
  component: Routine,
})

function Routine() {
  const { programId, routineId } = Route.useParams()
  const navigate = useRoutinesNavigate(programId)
  return <RoutinesPage programId={programId} routineId={routineId} navigate={navigate} />
}
