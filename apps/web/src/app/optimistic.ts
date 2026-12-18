import type { QueryClient, QueryFilters, QueryKey, UseMutationOptions } from '@tanstack/react-query'
import { toastError } from '@/lib/errors'

/**
 * A change that shows the moment it is made (M00 §4.7): a switch, a checkbox, a moved or deleted
 * row. The cached data it shows in is changed before the request is sent and put back, with a
 * toast, when the server refuses it. What the server works out from it (a course's total, a
 * count) still arrives by refetch.
 */
export type CacheChange = {
  /** The cached queries the change shows in. */
  filters: QueryFilters
  /** Their data with the change, or `undefined` to leave one as it is. */
  patch: (data: never, queryKey: QueryKey) => unknown
}

/** One `CacheChange`, typed by the data of the queries it matches. */
export function cacheChange<T>(
  filters: QueryFilters,
  patch: (data: T, queryKey: QueryKey) => T | undefined,
): CacheChange {
  return { filters, patch: patch as CacheChange['patch'] }
}

/** What the changed queries held before: `restoreCached` puts it back. */
export type CacheSnapshot = readonly (readonly [QueryKey, unknown])[]

/**
 * Applies `changes` to the cache: their queries' fetches on the way are cancelled first, so an
 * answer read before the change cannot overwrite it. Returns what they held.
 */
export async function patchCached(
  queryClient: QueryClient,
  changes: readonly CacheChange[],
): Promise<CacheSnapshot> {
  await Promise.all(changes.map(({ filters }) => queryClient.cancelQueries(filters)))
  const snapshot: (readonly [QueryKey, unknown])[] = []
  for (const { filters, patch } of changes)
    for (const [key, data] of queryClient.getQueriesData({ ...filters })) {
      if (data === undefined) continue
      const next = patch(data as never, key)
      if (next === undefined) continue
      snapshot.push([key, data])
      queryClient.setQueryData(key, next)
    }
  return snapshot
}

/** Puts back what `patchCached` changed. */
export function restoreCached(queryClient: QueryClient, snapshot: CacheSnapshot | undefined) {
  for (const [key, data] of snapshot ?? []) queryClient.setQueryData(key, data)
}

/**
 * Makes a mutation optimistic: `changes(variables)` is applied to the cache as it is called
 * (`onMutate`), and rolled back with a toast if it fails (`onError`). Put the mutation's own
 * `onSuccess`/`onSettled` after it, not an `onError` (that would drop the rollback):
 *
 *     useMutation({
 *       ...optimistic(queryClient, withRequestId(xMutation()), (vars) => [cacheChange(…)]),
 *       onSettled: () => invalidateX(queryClient),
 *     })
 */
export function optimistic<TData, TError, TVariables>(
  queryClient: QueryClient,
  options: Pick<UseMutationOptions<TData, TError, TVariables>, 'mutationFn'>,
  changes: (variables: TVariables) => readonly CacheChange[],
): UseMutationOptions<TData, TError, TVariables, CacheSnapshot> {
  return {
    mutationFn: options.mutationFn,
    onMutate: (variables) => patchCached(queryClient, changes(variables)),
    onError: (error, _variables, snapshot) => {
      restoreCached(queryClient, snapshot)
      toastError(error)
    },
  }
}
