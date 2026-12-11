import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query'

/**
 * This tab's requests to the API, so that an SSE event it caused is told from anyone else's
 * (M00 §4.7). Each request carries its own id (`X-Request-ID`); the events a capability request
 * causes carry that id back as `origin`. `app/realtime.ts` then skips refetching a query this tab
 * fetched again after the request was answered: that answer came after the change was committed,
 * so the data already has it.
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

/** When each query last started a fetch, or took an answer written into it (`markUpToDate`). */
const started = new WeakMap<Query, number>()

/** Stamps every fetch the cache starts; returns the unsubscribe. */
export function trackFetches(queryClient: QueryClient): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'fetch') started.set(event.query, stamp())
  })
}

/**
 * Says, once a request of this tab is answered, that these queries already show everything it
 * changed: a mutation that writes its answer into the cache (`setQueryData`), or wrote the change
 * before sending it (optimistic), calls this on success instead of refetching, so the request's
 * own events fetch nothing more. Events of anyone else's change still refetch them.
 */
export function markUpToDate(queryClient: QueryClient, filters: QueryFilters) {
  const at = stamp()
  for (const query of queryClient.getQueryCache().findAll(filters)) started.set(query, at)
}

/** Whether `query` was fetched (or written with an answer) after the stamp `after`. */
export function fetchedAfter(query: Query, after: number): boolean {
  return (started.get(query) ?? 0) > after
}
