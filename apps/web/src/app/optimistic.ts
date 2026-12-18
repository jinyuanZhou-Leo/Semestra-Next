import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryFilters,
  type QueryKey,
  type UseMutationOptions,
} from '@tanstack/react-query'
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

export type OptimisticOptions<TData, TVariables> = {
  /**
   * What the changes are to (`gradebook:<course>`, `tasks`): the mutation's TanStack `scope`.
   * Changes of one scope go to the server one after another, in the order they were made, so it
   * ends with the last one; each shows in the cache as it is made all the same.
   */
  scope: string
  /** The cache as the change will leave it. */
  changes: (variables: TVariables) => readonly CacheChange[]
  /**
   * Writes the server's answer into the cache. Called with `latest: false` when a newer change of
   * the scope is still on its way: its value already shows, so an older answer must not replace
   * it.
   */
  onSuccess?: (data: TData, variables: TVariables, latest: boolean) => void
  /**
   * Starts the refetch of what the change touched, after the last change of the scope (a refetch
   * between two changes would show the first one's result for a moment). It must not throw.
   */
  refresh?: (variables: TVariables) => void
}

type Context = { snapshot: CacheSnapshot }

/**
 * The options of an optimistic mutation, TanStack's "concurrent optimistic updates" with a
 * mutation `scope`: `changes(variables)` is applied to the cache as `mutate` is called
 * (`onMutate` runs before a scoped mutation waits for its turn), and rolled back with a toast if
 * the server refuses it (`onError`). The callbacks run while the mutation still counts as
 * pending, so "the only pending mutation of the scope" means no newer change is on its way.
 * Use it through `useOptimisticMutation`, which has no room for a caller's own callbacks.
 */
export function optimistic<TData, TError, TVariables>(
  queryClient: QueryClient,
  options: Pick<UseMutationOptions<TData, TError, TVariables>, 'mutationFn'>,
  { scope, changes, onSuccess, refresh }: OptimisticOptions<TData, TVariables>,
): UseMutationOptions<TData, TError, TVariables, Context> {
  const last = () =>
    queryClient.isMutating({ predicate: (m) => m.options.scope?.id === scope }) === 1
  return {
    ...options,
    scope: { id: scope },
    onMutate: async (variables) => ({
      snapshot: await patchCached(queryClient, changes(variables)),
    }),
    onError: (error, _variables, context) => {
      restoreCached(queryClient, context?.snapshot)
      toastError(error)
    },
    onSuccess: (data, variables) => onSuccess?.(data, variables, last()),
    onSettled: (_data, _error, variables) => {
      if (!refresh || !last()) return
      // A throw here would make TanStack run `onError` and `onSettled` a second time.
      try {
        refresh(variables)
      } catch (error) {
        void Promise.reject(error)
      }
    },
  }
}

/**
 * An optimistic mutation (`optimistic`). Pass `onSuccess` and `refresh` in the second options;
 * there is no way to add an `onMutate`/`onError`/`onSuccess`/`onSettled` that would replace
 * the ones that keep the cache right.
 *
 *     const update = useOptimisticMutation(withRequestId(xMutation()), {
 *       scope: `thing:${id}`,
 *       changes: (vars) => [cacheChange(…)],
 *       refresh: () => invalidateX(queryClient),
 *     })
 */
export function useOptimisticMutation<TData, TError, TVariables>(
  options: Pick<UseMutationOptions<TData, TError, TVariables>, 'mutationFn'>,
  optimisticOptions: OptimisticOptions<TData, TVariables>,
) {
  const queryClient = useQueryClient()
  return useMutation(optimistic(queryClient, options, optimisticOptions))
}
