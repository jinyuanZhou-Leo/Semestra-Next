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

/** One query `patchCached` changed: what it held before, and what the change wrote. */
type Written = { readonly key: QueryKey; readonly before: unknown; readonly written: unknown }

/** What `patchCached` changed: `restoreCached` puts it back. */
export type CacheSnapshot = readonly Written[]

/** The cached queries a change would change, with their key. */
function changing(queryClient: QueryClient, { filters, patch }: CacheChange): QueryKey[] {
  return queryClient
    .getQueriesData(filters)
    .filter(([key, data]) => data !== undefined && patch(data as never, key) !== undefined)
    .map(([key]) => key)
}

/**
 * Applies `changes` to the cache and returns what it changed. Only the queries a change alters
 * are touched: their fetches on the way are cancelled first (so an answer read before the change
 * cannot overwrite it), and each is patched again from what it holds once that is done. A query
 * the change leaves alone keeps its fetch, an initial load included.
 */
export async function patchCached(
  queryClient: QueryClient,
  changes: readonly CacheChange[],
): Promise<CacheSnapshot> {
  const keys = changes.map((change) => changing(queryClient, change))
  await Promise.all(
    keys.flat().map((queryKey) => queryClient.cancelQueries({ queryKey, exact: true })),
  )
  const snapshot: Written[] = []
  changes.forEach(({ patch }, i) => {
    for (const key of keys[i]!) {
      const before = queryClient.getQueryData(key)
      if (before === undefined) continue
      const next = patch(before as never, key)
      if (next === undefined) continue
      snapshot.push({ key, before, written: queryClient.setQueryData(key, next) })
    }
  })
  return snapshot
}

/**
 * Puts back what `patchCached` changed, where the cache still holds what it wrote. A query
 * written since (another change, an answer) keeps that: the refetch after the change settles
 * brings it to the server's state.
 */
export function restoreCached(queryClient: QueryClient, snapshot: CacheSnapshot | undefined) {
  for (const { key, before, written } of [...(snapshot ?? [])].reverse())
    if (queryClient.getQueryData(key) === written) queryClient.setQueryData(key, before)
}

const mutationKeyOf = (scope: string) => ['optimistic', scope] as const

/** Refetches put off while a newer change of the same scope was on its way, by scope. */
const deferred = new Map<string, (() => void)[]>()

export type OptimisticOptions<TData, TVariables> = {
  /**
   * What the changes are to (`tasks`, `gradebook:<course>`): changes of one scope are sent one
   * after another, in the order they were made, so the server ends with the last one. Each still
   * shows at once.
   */
  scope: string
  /** The cache as the change will leave it. */
  changes: (variables: TVariables) => readonly CacheChange[]
  /**
   * Writes the server's answer into the cache. Called with `latest: false` when a newer change
   * of the scope is on its way: its value already shows, so an older answer must not replace it.
   */
  onSuccess?: (data: TData, variables: TVariables, latest: boolean) => void
  /**
   * Starts the refetch of what the change touched, once no newer change of the scope is on its
   * way (a refetch between two changes would show the first one's result for a moment).
   */
  refresh?: (variables: TVariables) => void
}

/**
 * Makes a mutation optimistic: `changes(variables)` is applied to the cache as it is called
 * (`onMutate`), and rolled back with a toast if it fails (`onError`). Changes of one `scope` go
 * to the server in order; an answer or a refetch never overwrites a newer change that is still
 * on its way. Do not add your own `onMutate`/`onError`/`onSuccess`/`onSettled`: pass `onSuccess`
 * and `refresh` here.
 *
 *     useMutation(
 *       optimistic(queryClient, withRequestId(xMutation()), {
 *         scope: `thing:${id}`,
 *         changes: (vars) => [cacheChange(…)],
 *         refresh: () => invalidateX(queryClient),
 *       }),
 *     )
 */
export function optimistic<TData, TError, TVariables>(
  queryClient: QueryClient,
  options: Pick<UseMutationOptions<TData, TError, TVariables>, 'mutationFn'>,
  { scope, changes, onSuccess, refresh }: OptimisticOptions<TData, TVariables>,
): UseMutationOptions<TData, TError, TVariables, CacheSnapshot> {
  const mutationKey = mutationKeyOf(scope)
  /** Whether a newer change of the scope waits (this one counts itself while it runs). */
  const newer = () => queryClient.isMutating({ mutationKey, exact: true }) > 1
  return {
    mutationFn: options.mutationFn,
    mutationKey,
    scope: { id: `optimistic:${scope}` },
    onMutate: (variables) => patchCached(queryClient, changes(variables)),
    onError: (error, _variables, snapshot) => {
      restoreCached(queryClient, snapshot)
      toastError(error)
    },
    onSuccess: (data, variables) => onSuccess?.(data, variables, !newer()),
    onSettled: (_data, _error, variables) => {
      if (!refresh) return
      const waiting = deferred.get(scope) ?? []
      waiting.push(() => refresh(variables))
      if (newer()) {
        deferred.set(scope, waiting)
        return
      }
      deferred.delete(scope)
      for (const run of waiting) run()
    },
  }
}
