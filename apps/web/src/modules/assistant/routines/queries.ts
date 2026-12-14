import type { RoutineOut } from '@semestra/api-client'
import {
  agentPresetListOptions,
  agentRoutineGetOptions,
  agentRoutineGetQueryKey,
  agentRoutineListOptions,
  agentRoutineRunListOptions,
  agentSessionListOptions,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { invalidateOperations } from '@/app/api'
import { getLocale } from '@/paraglide/runtime'

/** After a change made here: the routine as saved, then its list and runs read again. */
export function routineSaved(queryClient: QueryClient, routine: RoutineOut) {
  queryClient.setQueryData(agentRoutineGetQueryKey({ path: { id: routine.id } }), routine)
  void invalidateOperations(queryClient, ['agentRoutineList', 'agentRoutineRunList'])
}

/** The presets, written in the app's language (the account's may differ until it syncs). */
export function presetsOptions() {
  return agentPresetListOptions({ query: { locale: getLocale() } })
}

/**
 * What a routine's page reads on its first render: the routine (a deleted one shows its own
 * empty state, so a failure is not thrown), and the list, whose counts decide whether its enable
 * switch can be turned on. The runs and conversations come with the page.
 */
export function loadRoutine(queryClient: QueryClient, programId: string, routineId: string) {
  void queryClient.prefetchQuery(agentSessionListOptions({ query: { limit: 100 } }))
  void queryClient.prefetchQuery(agentRoutineRunListOptions({ path: { id: routineId } }))
  return Promise.all([
    queryClient.ensureQueryData(agentRoutineGetOptions({ path: { id: routineId } })),
    queryClient.ensureQueryData(agentRoutineListOptions({ query: { program_id: programId } })),
  ]).catch(() => undefined)
}
