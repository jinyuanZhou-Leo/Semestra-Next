import type { InvalidateQueryFilters, QueryClient } from '@tanstack/react-query'
import { atMost } from '@/lib/short-wait'
import { operationIdOf } from './api'

/**
 * Refetches the queries `filters` match and waits for them, `SHORT_WAIT_MS` at most (offline the
 * refetch pauses: the caller goes on without it). Only for a caller that cannot go on before the
 * fresh data (a page about to open reads it and has nothing else to show), or a write whose
 * answer cannot reasonably be written into what shows it (a section's weekly times and the
 * calendars around them): a write that can say what changed writes its answer into the cache
 * instead. `joinRunning` waits for a refetch of them already on its way (one the caller just
 * started) instead of starting it again.
 */
export function refreshed(
  queryClient: QueryClient,
  filters: InvalidateQueryFilters,
  { joinRunning = false }: { joinRunning?: boolean } = {},
): Promise<void> {
  // oxlint-disable-next-line semestra/refresh-without-waiting -- the one bounded wait
  return atMost(queryClient.invalidateQueries(filters, { cancelRefetch: !joinRunning }))
}

/** The cached reads of these generated operations, as filters for `refreshed`. */
export function operationsFilter(operationIds: readonly string[]): InvalidateQueryFilters {
  return { predicate: (query) => operationIds.includes(operationIdOf(query.queryKey)) }
}
