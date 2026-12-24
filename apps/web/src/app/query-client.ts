import type {
  DefaultOptions,
  Query,
  QueryFunction,
  QueryCache,
  QueryFunctionContext,
} from '@tanstack/react-query'
import { desktopApp } from '@/lib/desktop'
import { ApiError } from './api'

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: {
      /**
       * Stop the request when nothing reads the query anymore (typing into a search: the answer
       * to the previous text is no longer wanted). See `forQueryFn`.
       */
      cancelWhenUnused?: boolean
      /**
       * Wait for the server: never show the copy kept from the last visit (`kept-queries.ts`),
       * for a read that decides something at once (where `/` goes) rather than only showing.
       */
      fresh?: boolean
    }
  }
}

/**
 * Up to three retries for what may pass on its own (no connection, a server error, too many
 * requests). A request the server refused (not found, forbidden, invalid) fails at once: asking
 * again gives the same answer, and a page about something just deleted would wait seconds.
 */
function retryable(failureCount: number, error: unknown): boolean {
  const status = error instanceof ApiError ? error.status : 0
  return failureCount < 3 && (status < 400 || status >= 500 || status === 408 || status === 429)
}

/** One per query, aborted when the query leaves the cache (`forQueryFn`). */
const removal = new WeakMap<Query, AbortController>()
/** The caches whose removals abort their queries' requests. */
const watched = new WeakSet<QueryCache>()

/**
 * The context a query function is called with. A request keeps going when the last component
 * reading the query unmounts: on a page switch the old page unmounts before the new one mounts,
 * and the new one usually reads the same data (it prefetched it), so stopping the request there
 * only sent it again. TanStack Query does this for query functions that leave the abort signal
 * alone, but the generated ones always read it, so they get a signal of their own instead, aborted
 * only when the query leaves the cache (`clear()` on signing out, `removeQueries`, garbage
 * collection): nothing can show the answer then. `cancelQueries` still works as usual: the query
 * goes back to what it had, and the late answer is dropped. A query whose request should stop
 * when nothing reads it sets `meta: { cancelWhenUnused: true }`.
 *
 * Not for infinite queries: TanStack Query calls their query function once per page with a
 * context of its own, so their requests still stop on unmount (the app has none).
 */
export function forQueryFn(context: QueryFunctionContext, query: Query): QueryFunctionContext {
  if (query.meta?.cancelWhenUnused) return context
  const cache = context.client.getQueryCache()
  if (!watched.has(cache)) {
    watched.add(cache)
    cache.subscribe((event) => {
      if (event.type !== 'removed') return
      removal.get(event.query)?.abort()
      removal.delete(event.query)
    })
  }
  let controller = removal.get(query)
  if (!controller) {
    controller = new AbortController()
    removal.set(query, controller)
  }
  // Not spread: reading the context's `signal` is what makes TanStack Query abort the request.
  const { client, queryKey, meta } = context
  return { client, queryKey, meta, signal: controller.signal }
}

/**
 * Every query's default `persister`, and the one place queries get `forQueryFn`'s context:
 * `installKeptQueries` replaces it with one that reads through it.
 */
export function readQuery<T>(
  queryFn: QueryFunction<T>,
  context: QueryFunctionContext,
  query: Query,
) {
  return queryFn(forQueryFn(context, query))
}

/**
 * Query defaults for the app (and the tests). Changes made elsewhere (another tab, the agent, a
 * job) arrive over SSE and refetch what they touch (app/realtime.ts), so data a page just loaded
 * or prefetched is not fetched again on mount, nor when the window regains focus (M00 §4.7). Data
 * that changes without an event (AI usage, say) sets `refetchOnMount: 'always'` and
 * `refetchOnWindowFocus: true`.
 *
 * While the computer is offline, TanStack Query holds back saves, and the retries of a read that
 * failed. The desktop app's server is on the same computer, so there nothing waits (M19 §4). In a
 * browser `networkMode` stays unset: naming the default for saves would also hold back the first
 * try of a read, which is what shows the copy kept from the last visit.
 */
export function queryDefaults() {
  const network = desktopApp() ? ({ networkMode: 'always' } as const) : {}
  return {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: retryable,
      persister: readQuery,
      ...network,
    },
    mutations: network,
  } satisfies DefaultOptions
}
