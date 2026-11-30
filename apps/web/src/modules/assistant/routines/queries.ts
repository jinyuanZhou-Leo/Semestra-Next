import type { RoutineOut } from '@semestra/api-client'
import { agentPresetListOptions, agentRoutineGetQueryKey } from '@semestra/api-client/react-query'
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
