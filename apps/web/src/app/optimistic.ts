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

/** Where one change stands in its scope (`optimistic`). */
type Turn = {
  /** The change before it with the same key: it is sent once that one has settled. */
  readonly previous: Promise<void>
  /** Lets the next change with the same key go. */
  /** Settles when this change has: the next change with the same key waits for it. */
  readonly own: Promise<void>
  readonly release: () => void
  readonly lane: string
}

/**
 * What one client's optimistic changes are waiting on. Kept per `QueryClient`, so tests (and
 * anything else with its own client) never wait on another client's changes.
 */
type Changes = {
  /** The last change of each lane (scope and key): the next one of the lane waits for it. */
  readonly tails: Map<string, Promise<void>>
  /** Changes of each lane, and of each scope, made and not yet settled. */
  readonly running: Map<string, number>
  /** Refetches put off while a newer change of the same scope was on its way, by scope. */
  readonly deferred: Map<string, (() => void)[]>
}

const changesByClient = new WeakMap<QueryClient, Changes>()

function changesOf(queryClient: QueryClient): Changes {
  let changes = changesByClient.get(queryClient)
  if (!changes) {
    changes = { tails: new Map(), running: new Map(), deferred: new Map() }
    changesByClient.set(queryClient, changes)
  }
  return changes
}

function count(running: Map<string, number>, key: string, by: 1 | -1): number {
  const next = (running.get(key) ?? 0) + by
  if (next > 0) running.set(key, next)
  else running.delete(key)
  return next
}

/** The turns taken by `mutate` calls whose request has not started yet, by their variables. */
const waiting = new WeakMap<object, Turn[]>()

export type OptimisticOptions<TData, TVariables> = {
  /**
   * What the changes are to (`tasks`, `gradebook:<course>`): refetches after a change wait until
   * no change of the scope is on its way (a refetch between two changes would show the first
   * one's result for a moment).
   */
  scope: string
  /**
   * What one change is to within the scope (a row's id). Changes with the same key are sent one
   * after another, in the order they were made, so the server ends with the last one; changes
   * of different keys go out together. Without it, every change of the scope has one key.
   */
  key?: (variables: TVariables) => string
  /** The cache as the change will leave it. */
  changes: (variables: TVariables) => readonly CacheChange[]
  /**
   * Writes the server's answer into the cache. Called with `latest: false` when a newer change
   * with the same key is on its way: its value already shows, so an older answer must not
   * replace it.
   */
  onSuccess?: (data: TData, variables: TVariables, latest: boolean) => void
  /** Starts the refetch of what the change touched, once no change of the scope is on its way. */
  refresh?: (variables: TVariables) => void
}

type Context = { snapshot: CacheSnapshot; turn: Turn }

/**
 * The options of an optimistic mutation: `changes(variables)` is applied to the cache as it is
 * called (`onMutate`), and rolled back with a toast if it fails (`onError`). Changes with one
 * key go to the server in order; an answer or a refetch never overwrites a newer change that is
 * still on its way. Use it through `useOptimisticMutation`, which has no room for a caller's own
 * callbacks to replace these.
 */
export function optimistic<TData, TError, TVariables extends object>(
  queryClient: QueryClient,
  options: Pick<UseMutationOptions<TData, TError, TVariables>, 'mutationFn'>,
  { scope, key, changes, onSuccess, refresh }: OptimisticOptions<TData, TVariables>,
): UseMutationOptions<TData, TError, TVariables, Context> {
  const state = changesOf(queryClient)
  const settle = (turn: Turn) => {
    count(state.running, turn.lane, -1)
    turn.release()
    if (state.tails.get(turn.lane) === turn.own) state.tails.delete(turn.lane)
  }
  return {
    mutationFn: async (variables, context) => {
      const turn = waiting.get(variables)?.shift()
      if (turn) await turn.previous
      if (!options.mutationFn) throw new Error('No mutationFn found')
      return options.mutationFn(variables, context)
    },
    // Runs as `mutate` is called (nothing is awaited before it), so the turns follow the clicks.
    onMutate: async (variables) => {
      const lane = `${scope}\u0000${key?.(variables) ?? ''}`
      let release = () => {}
      const own = new Promise<void>((resolve) => (release = resolve))
      const turn: Turn = {
        previous: state.tails.get(lane) ?? Promise.resolve(),
        own,
        release,
        lane,
      }
      state.tails.set(lane, own)
      count(state.running, lane, 1)
      count(state.running, scope, 1)
      waiting.set(variables, [...(waiting.get(variables) ?? []), turn])
      try {
        return { snapshot: await patchCached(queryClient, changes(variables)), turn }
      } catch (error) {
        // `onSettled` gets no context: the change lets the next one go here.
        const turns = waiting.get(variables) ?? []
        turns.splice(turns.indexOf(turn), 1)
        settle(turn)
        count(state.running, scope, -1)
        throw error
      }
    },
    onError: (error, _variables, context) => {
      restoreCached(queryClient, context?.snapshot)
      toastError(error)
    },
    // A newer change with the same key counts while this one is still running.
    onSuccess: (data, variables, context) =>
      onSuccess?.(data, variables, (state.running.get(context.turn.lane) ?? 0) <= 1),
    onSettled: (_data, _error, variables, context) => {
      if (!context) return
      settle(context.turn)
      const others = count(state.running, scope, -1)
      if (!refresh) return
      const later = state.deferred.get(scope) ?? []
      later.push(() => refresh(variables))
      if (others > 0) {
        state.deferred.set(scope, later)
        return
      }
      state.deferred.delete(scope)
      for (const run of later) run()
    },
  }
}

/**
 * An optimistic mutation (`optimistic`). Pass `onSuccess` and `refresh` in the second options;
 * there is no way to add an `onMutate`/`onError`/`onSuccess`/`onSettled` that would replace
 * the ones that keep the cache and the order right.
 *
 *     const update = useOptimisticMutation(withRequestId(xMutation()), {
 *       scope: `thing:${id}`,
 *       key: ({ path }) => path.row_id,
 *       changes: (vars) => [cacheChange(…)],
 *       refresh: () => invalidateX(queryClient),
 *     })
 */
export function useOptimisticMutation<TData, TError, TVariables extends object>(
  options: Pick<UseMutationOptions<TData, TError, TVariables>, 'mutationFn'>,
  optimisticOptions: OptimisticOptions<TData, TVariables>,
) {
  const queryClient = useQueryClient()
  return useMutation(optimistic(queryClient, options, optimisticOptions))
}
