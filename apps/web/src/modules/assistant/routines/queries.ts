import type { RoutineOut } from '@semestra/api-client'
import { agentRoutineGetQueryKey } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { invalidateOperations } from '@/app/api'

/** After a change made here: the routine as saved, then its list and runs read again. */
export function routineSaved(queryClient: QueryClient, routine: RoutineOut) {
  queryClient.setQueryData(agentRoutineGetQueryKey({ path: { id: routine.id } }), routine)
  void invalidateOperations(queryClient, ['agentRoutineList', 'agentRoutineRunList'])
}
