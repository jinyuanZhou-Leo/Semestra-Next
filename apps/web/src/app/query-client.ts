import type {
  DefaultOptions,
  Query,
  QueryFunction,
  QueryFunctionContext,
} from '@tanstack/react-query'
import { ApiError } from './api'

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: {
      /**
       * Stop the request when nothing reads the query anymore (typing into a search: the answer
       * to the previous text is no longer wanted). See `forQueryFn`.
       */
      cancelWhenUnused?: boolean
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

/**
 * The context a query function is called with. A request keeps going when the last component
 * reading the query unmounts: on a page switch the old page unmounts before the new one mounts,
 * and the new one usually reads the same data (it prefetched it), so stopping the request there
 * only sent it again. TanStack Query does this for query functions that leave the abort signal
 * alone, but the generated ones always read it, so they get a signal nothing aborts instead.
 * `cancelQueries` still works as usual: the query goes back to what it had, and the late answer
 * is dropped. A query whose request should stop sets `meta: { cancelWhenUnused: true }`.
 */
export function forQueryFn(context: QueryFunctionContext, query: Query): QueryFunctionContext {
  if (query.meta?.cancelWhenUnused) return context
  // Not spread: reading the context's `signal` is what makes TanStack Query abort the request.
  const { client, queryKey, meta, pageParam, direction } = context
  return { client, queryKey, meta, pageParam, direction, signal: new AbortController().signal }
}

/** Every query's default `persister`; `installKeptQueries` replaces it with one that does more. */
function readQuery<T>(queryFn: QueryFunction<T>, context: QueryFunctionContext, query: Query) {
  return queryFn(forQueryFn(context, query))
}

/**
 * Query defaults for the app (and the tests). Changes made elsewhere (another tab, the agent, a
 * job) arrive over SSE and refetch what they touch (app/realtime.ts), so data a page just loaded
 * or prefetched is not fetched again on mount, nor when the window regains focus (M00 §4.7). Data
 * that changes without an event (AI usage, say) sets `refetchOnMount: 'always'` and
 * `refetchOnWindowFocus: true`.
 */
export const QUERY_DEFAULTS = {
  queries: {
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: retryable,
    persister: readQuery,
  },
} satisfies DefaultOptions
