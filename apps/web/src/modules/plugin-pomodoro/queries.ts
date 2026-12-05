import { pomodoroSessionSummarizeOptions } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { Scope } from '@/app/extensions'
import { courseListOptions } from '@/modules/academics/queries'

export function pomodoroTodayOptions(programId: string) {
  return pomodoroSessionSummarizeOptions({ query: { program_id: programId } })
}

/** The timer card's data (`CardContribution.prefetch`): today's sessions and the course choices. */
export function prefetchPomodoro(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(pomodoroTodayOptions(scope.programId))
  void queryClient.prefetchQuery(courseListOptions(scope.programId))
}
