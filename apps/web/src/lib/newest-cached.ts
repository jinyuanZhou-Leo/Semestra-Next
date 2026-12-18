import type { QueryClient, QueryFilters } from '@tanstack/react-query'

/**
 * What the newest cached answer among the queries matching `filters` gives, for a
 * `placeholderData` that stands in for a query with a new key. `keepPreviousData` cannot do it
 * when the key changes the observer (`useQueries`, a query per id): the previous data belongs to
 * the observer. `pick` takes a query's data and returns what to show from it, or `undefined` when
 * that answer has nothing for this use; the newest query (by `dataUpdatedAt`) with something wins.
 */
export function newestCached<TData, TResult>(
  queryClient: QueryClient,
  filters: QueryFilters,
  pick: (data: TData) => TResult | undefined,
): TResult | undefined {
  return queryClient
    .getQueryCache()
    .findAll({ type: 'all', ...filters })
    .toSorted((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .map((query) => (query.state.data === undefined ? undefined : pick(query.state.data as TData)))
    .find((result) => result !== undefined)
}
