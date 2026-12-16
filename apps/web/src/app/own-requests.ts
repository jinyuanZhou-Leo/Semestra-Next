import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query'
import { randomId } from '@/lib/random-id'

/**
 * This tab's requests to the API, so that an SSE event it caused is told from anyone else's
 * (M00 §4.7). Each request that changes data carries its own id (`X-Request-ID`; reads cause no events); the events a capability request
 * causes carry that id back as `origin`. `app/realtime.ts` then skips refetching a query this tab
 * fetched successfully after the request was answered (that answer came after the change was
 * committed, so the data already has it), and a query the mutation said shows that very
 * request's change (`markUpToDate`).
 *
 * "After" is a count, not a clock: every answer and every fetch that starts takes the next number
 * (`stamp`), so two of them always compare, and a test needs no timers.
 */

let count = 0

/** The next number of the tab's sequence of answers and fetch starts. */
export function stamp(): number {
  count += 1
  return count
}

/** Answered requests: their stamp. The oldest are forgotten (their events then just refetch). */
const answered = new Map<string, number>()
const KEEP = 500

/** Requests on their way: what waits for their answer. */
const waiting = new Map<string, (() => void)[]>()

export function requestSent(id: string) {
  waiting.set(id, [])
}

/** The request got its answer (or failed): its events from now on compare with this stamp. */
export function requestAnswered(id: string) {
  const runs = waiting.get(id)
  if (runs === undefined) return
  waiting.delete(id)
  answered.set(id, stamp())
  if (answered.size > KEEP) answered.delete(answered.keys().next().value as string)
  for (const run of runs) run()
}

/**
 * When this tab's request `id` was answered: its stamp, `'waiting'` while it is on its way, or
 * undefined when it is not this tab's (another tab's, the agent's, or forgotten).
 */
export function answeredAt(id: string): number | 'waiting' | undefined {
  return waiting.has(id) ? 'waiting' : answered.get(id)
}

/** Runs `run` once this tab's request `id`, on its way, is answered. */
export function whenAnswered(id: string, run: () => void) {
  waiting.get(id)?.push(run)
}

/** When each query's last successful fetch started, and when its last fetch started. */
const fetched = new WeakMap<Query, number>()
const fetching = new WeakMap<Query, number>()

/**
 * Stamps every fetch the cache starts, and counts it once it succeeds: a fetch that fails or is
 * cancelled leaves the data as it was. Returns the unsubscribe.
 */
export function trackFetches(queryClient: QueryClient): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return
    const { query, action } = event
    if (action.type === 'fetch') fetching.set(query, stamp())
    else if (action.type === 'success' && !action.manual) {
      const started = fetching.get(query)
      if (started !== undefined) fetched.set(query, started)
    }
  })
}

/** What a query read since the stamp `after`: all of it, a fetch still on its way, or nothing. */
export function readSince(query: Query, after: number): 'fetched' | 'fetching' | 'stale' {
  if ((fetched.get(query) ?? 0) > after) return 'fetched'
  if ((fetching.get(query) ?? 0) > after && query.state.fetchStatus === 'fetching')
    return 'fetching'
  return 'stale'
}

/** Queries that already show what a request of this tab changed: its id, per query. */
const covered = new WeakMap<Query, Set<string>>()

/** The request id each mutation call was sent with, by its variables (`withRequestId`). */
const sentWith = new WeakMap<object, string>()

type AnyMutationFn = (variables: never, context: never) => Promise<unknown>
type Call = (variables: { headers?: object }, context: unknown) => Promise<unknown>

/**
 * Wraps a generated mutation (`xMutation()`) so each call is sent with an id of its own, read on
 * success with `requestIdOf(variables)`: for a mutation that writes its answer into the cache
 * (`setQueryData`), or changed it before sending (optimistic), and then says so with
 * `markUpToDate`.
 */
export function withRequestId<O extends { mutationFn?: AnyMutationFn }>(options: O): O {
  const run = options.mutationFn as Call | undefined
  if (!run) return options
  const mutationFn: Call = (variables, context) => {
    const id = randomId()
    sentWith.set(variables, id)
    return run({ ...variables, headers: { ...variables.headers, 'X-Request-ID': id } }, context)
  }
  return { ...options, mutationFn }
}

/** An id for a call made straight through the SDK: send `headers` with it (as `withRequestId`). */
export function ownRequest(): { id: string; headers: { 'X-Request-ID': string } } {
  const id = randomId()
  return { id, headers: { 'X-Request-ID': id } }
}

/** The id a call of a `withRequestId` mutation was sent with. */
export function requestIdOf(variables: object): string | undefined {
  return sentWith.get(variables)
}

/**
 * Says that these queries already show everything request `id` changed, so its own events fetch
 * nothing more for them. Only that request's: another one's events still refetch them.
 */
export function markUpToDate(
  queryClient: QueryClient,
  id: string | undefined,
  filters: QueryFilters,
) {
  if (id === undefined) return
  for (const query of queryClient.getQueryCache().findAll(filters)) {
    const ids = covered.get(query) ?? new Set<string>()
    ids.add(id)
    if (ids.size > 50) ids.delete(ids.values().next().value as string)
    covered.set(query, ids)
  }
}

/** Whether `query` was said to show what request `id` changed. */
export function shows(query: Query, id: string): boolean {
  return covered.get(query)?.has(id) ?? false
}
