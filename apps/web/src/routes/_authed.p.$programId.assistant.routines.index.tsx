import { agentRoutineListOptions, agentSessionListOptions } from '@semestra/api-client/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { preload } from '@/app/extensions'
import { RoutineDialog } from '@/modules/assistant/on-demand'
import { RoutinesPage } from '@/modules/assistant/routines/RoutinesPage'
import { presetsOptions } from '@/modules/assistant/routines/queries'
import { useRoutinesNavigate } from '@/modules/assistant/routines/navigate'
import { OnDemand } from '@/components/OnDemand'

/**
 * The routines of a Program (M12 自动任务) on the assistant page. `?new` opens the dialog for a
 * new one (the command palette's "New routine").
 */
export const Route = createFileRoute('/_authed/p/$programId/assistant/routines/')({
  validateSearch: (search: Record<string, unknown>): { new?: true } =>
    search.new === true || search.new === 'true' || search.new === 1 ? { new: true } : {},
  loader: ({ context, params, location }) => {
    // `?new` opens the dialog with the page.
    if ((location.search as { new?: true }).new) void preload(RoutineDialog)
    // The conversations column starts with the page, as on the chat page.
    void context.queryClient.prefetchQuery(agentSessionListOptions({ query: { limit: 100 } }))
    // The presets below the list come with it, so the page does not grow once they arrive.
    return Promise.all([
      context.queryClient.ensureQueryData(
        agentRoutineListOptions({ query: { program_id: params.programId } }),
      ),
      context.queryClient.ensureQueryData(presetsOptions()),
    ])
  },
  component: Routines,
})

function Routines() {
  const { programId } = Route.useParams()
  const creating = Route.useSearch().new === true
  const navigate = useRoutinesNavigate(programId)
  const navigateHere = useNavigate({ from: Route.fullPath })
  // Mounted the first time `?new` opens it, then kept, so it fades out when closed.
  const [opened, setOpened] = useState(creating)
  if (creating && !opened) setOpened(true)
  return (
    <>
      <RoutinesPage programId={programId} routineId={null} navigate={navigate} />
      {opened ? (
        <OnDemand open={creating} onFailed={() => void navigateHere({ search: {}, replace: true })}>
          <RoutineDialog
            programId={programId}
            routine={null}
            open={creating}
            onOpenChange={(open) => !open && void navigateHere({ search: {}, replace: true })}
            onOpenChangeComplete={() => {}}
            onSaved={(saved) => navigate.routine(saved.id)}
          />
        </OnDemand>
      ) : null}
    </>
  )
}
