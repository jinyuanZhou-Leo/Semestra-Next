import {
  partialMatchKey,
  type Query,
  type QueryClient,
  type QueryFilters,
  type QueryKey,
  useQueryClient,
} from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { eventsStreamUrl } from '@/lib/api-extras'
import { CLIENT_ID } from './api'
import type {
  InvalidationTarget,
  KeptQueries,
  QueryMatch,
  RealtimeContribution,
  RealtimeUpdate,
} from './extensions'
import { HOST_REALTIME } from './host/realtime'
import { dropKeptQueries } from './kept-queries'
import { keptQueries, useModules } from './registry'

/**
 * Live updates (M00 §4.7): the API pushes `{type, data, origin?, origin_module?}` over SSE when
 * the user's data changes (another tab, the agent, a background job). Each module says what an
 * event does: queries to refetch (`realtimeInvalidations`), or, for an event that carries the
 * new values, how they are written into the cache with no request (`realtimeUpdates`).
 */

type Message = { type: string; data: unknown; origin?: string; origin_module?: string }

function operationId(queryKey: readonly unknown[]): unknown {
  // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
  return (queryKey[0] as { _id?: unknown } | undefined)?._id
}

/** Events arriving this close together are applied with one refetch per query. */
export const COALESCE_MS = 50

type Pending = { all: boolean; operations: Set<string>; matches: QueryMatch[] }

function collect(
  queryClient: QueryClient,
  pending: Pending,
  targets: readonly InvalidationTarget[],
  data: Readonly<Record<string, unknown>>,
) {
  for (const target of targets) {
    for (const item of typeof target === 'function' ? target(data, queryClient) : [target]) {
      if (typeof item === 'string') pending.operations.add(item)
      else pending.matches.push(item)
    }
  }
}

/** Queries that were fetching when an event changed their data, to refetch once that is done. */
const behind = new WeakSet<Query>()

function invalidate(queryClient: QueryClient, pending: Pending) {
  if (!pending.all && !pending.operations.size && !pending.matches.length) return
  const filters = pending.all
    ? undefined
    : {
        predicate: (query: Query) =>
          pending.operations.has(operationId(query.queryKey) as string) ||
          pending.matches.some((match) => partialMatchKey(query.queryKey, [match])),
      }
  // A request already on its way (a mutation's own refetch, say) is kept instead of being
  // cancelled and sent again (`cancelRefetch: false`). But it may have read the data before the
  // change, and its answer clears the invalidation: such a query is refetched once more when it
  // is done, or a list could stop one change short of the last event (299 of 300 files).
  for (const query of queryClient.getQueryCache().findAll(filters))
    refetchWhenDone(queryClient, query)
  void queryClient.invalidateQueries(filters, { cancelRefetch: false })
}

/** A query fetching now: once that request is done, it is fetched once more. */
function refetchWhenDone(queryClient: QueryClient, query: Query) {
  if (query.state.fetchStatus !== 'fetching' || behind.has(query)) return
  behind.add(query)
  const again = () => {
    behind.delete(query)
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    )
  }
  void query.promise?.then(again, again)
}

/**
 * Runs a module's `realtimeUpdates` entry. A query it writes to that is fetching meanwhile gets
 * the answer of a request sent before the event, which would replace what the event wrote (a file
 * back to "processing"); so the entry runs again on that answer once it lands, with no request.
 * Entries are written to be run again (they write the event's values; a snapshot compares its
 * age). The queries written to are the ones the entry names in `setQueriesData` / `setQueryData`.
 */
function runUpdate(
  queryClient: QueryClient,
  update: RealtimeUpdate,
  data: Readonly<Record<string, unknown>>,
) {
  const written: QueryFilters[] = []
  const recording = new Proxy(queryClient, {
    get(target, property) {
      if (property === 'setQueriesData')
        return (filters: QueryFilters, ...rest: [never, never?]) => {
          written.push(filters)
          return target.setQueriesData(filters, ...rest)
        }
      if (property === 'setQueryData')
        return (queryKey: QueryKey, ...rest: [never, never?]) => {
          written.push({ queryKey, exact: true })
          return target.setQueryData(queryKey, ...rest)
        }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  update(data, recording)
  const pending = new Set(
    written.flatMap((filters) =>
      queryClient.getQueryCache().findAll({ ...filters, fetchStatus: 'fetching' }),
    ),
  )
  for (const query of pending) {
    const again = () => update(data, queryClient)
    void query.promise?.then(again, () => undefined)
  }
}

export type RealtimeConfig = {
  /** The host's and the modules' reactions to events, in that order. */
  modules: readonly RealtimeContribution[]
  /** The modules' kept reads: an event in a `dropOn` drops the ones it names. */
  kept?: readonly KeptQueries[]
}

/**
 * The module's targets for this event, or none when this tab's own request to the module caused
 * it and the module listed the event in `realtimeSkipOwn` (its mutation updated the cache).
 */
function targetsOf(
  module: RealtimeContribution,
  message: Message,
): readonly InvalidationTarget[] | undefined {
  const own = message.origin === CLIENT_ID && message.origin_module === module.id
  if (own && module.realtimeSkipOwn?.includes(message.type)) return undefined
  return module.realtimeInvalidations?.[message.type]
}

/**
 * Opens the SSE connection. `config` is read when each event arrives, so it may change (a
 * plugin installed) without reconnecting. A burst of events (deleting a course sends several)
 * is coalesced into one refetch. The server replays what a reconnecting stream missed, or sends
 * `core.resync` when it cannot, so a reconnect itself refetches nothing.
 */
export function connectRealtime(
  queryClient: QueryClient,
  config: RealtimeConfig | (() => RealtimeConfig),
  url = eventsStreamUrl(),
): () => void {
  const read = typeof config === 'function' ? config : () => config
  const source = new EventSource(url, { withCredentials: true })
  let pending: Pending = { all: false, operations: new Set(), matches: [] }
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    timer = undefined
    const batch = pending
    pending = { all: false, operations: new Set(), matches: [] }
    invalidate(queryClient, batch)
  }
  source.onmessage = (event: MessageEvent<string>) => {
    let message: Message
    try {
      message = JSON.parse(event.data) as Message
    } catch {
      return
    }
    if (message.type === 'core.resync') {
      pending.all = true
      timer ??= setTimeout(flush, COALESCE_MS)
      return
    }
    const { modules, kept = [] } = read()
    const data = (message.data ?? {}) as Record<string, unknown>
    // Whoever caused it: a kept read of something that was replaced is never shown again.
    for (const { operations, dropOn } of kept) {
      const matches = dropOn?.[message.type]?.(data)
      if (matches?.length) void dropKeptQueries(queryClient, operations, matches)
    }
    // Targets first: a target function sees the cache as it was before the event's values.
    let refetch = false
    for (const module of modules) {
      const targets = targetsOf(module, message)
      if (!targets?.length) continue
      collect(queryClient, pending, targets, data)
      refetch = true
    }
    for (const module of modules) {
      const update = module.realtimeUpdates?.[message.type]
      if (update) runUpdate(queryClient, update, data)
    }
    if (refetch) timer ??= setTimeout(flush, COALESCE_MS)
  }
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    source.close()
  }
}

/** Keeps the SSE connection open while mounted (inside the signed-in layout). */
export function useRealtime() {
  const queryClient = useQueryClient()
  const modules = useModules()
  const config = useRef<RealtimeConfig>({ modules: HOST_REALTIME })
  useEffect(() => {
    config.current = { modules: [...HOST_REALTIME, ...modules], kept: keptQueries(modules) }
  }, [modules])
  // One connection for the session: installing a plugin only changes what events do.
  useEffect(() => connectRealtime(queryClient, () => config.current), [queryClient])
}
