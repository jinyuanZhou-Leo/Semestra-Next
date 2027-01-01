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
import { useAuth } from '@/modules/auth/useAuth'
import type {
  InvalidationTarget,
  KeptQueries,
  QueryKeyPrefix,
  QueryMatch,
  RealtimeContribution,
  RealtimeUpdate,
} from './extensions'
import { operationIdOf } from './api'
import { HOST_REALTIME } from './host/realtime'
import { openEventStream } from './event-stream'
import { dropKeptQueries } from './kept-queries'
import { answeredAt, readSince, shows, trackFetches, whenAnswered } from './own-requests'
import { keptQueries, useModules } from './registry'

/**
 * Live updates (M00 §4.7): the API pushes `{type, data, origin?}` over SSE when the user's data
 * changes (this tab, another tab, the agent, a background job). Each module says what an event
 * does: queries to refetch (`realtimeInvalidations`), or, for an event that carries the new
 * values, how they are written into the cache with no request (`realtimeUpdates`).
 *
 * An event this tab's own request caused (`origin` is the request's id, `app/own-requests.ts`)
 * refetches only what the tab has not fetched again since the answer: a mutation that refetched
 * or wrote what it changed is not followed by a second request for the same data, and one that
 * did not still gets its echo. No module lists its own events.
 */

type Message = { type: string; data: unknown; origin?: string }

/** Events arriving this close together are applied with one refetch per query. */
export const COALESCE_MS = 50

/**
 * One event's targets; `origin` is this tab's request that caused it, and `after` the stamp of
 * its answer: a query fetched since then already has the change.
 */
type Entry = { targets: (QueryKeyPrefix | QueryMatch)[]; after?: number; origin?: string }

type Pending = { all: boolean; entries: Entry[] }

const empty = (): Pending => ({ all: false, entries: [] })

function targetsOf(
  queryClient: QueryClient,
  targets: readonly InvalidationTarget[],
  data: Readonly<Record<string, unknown>>,
): (QueryKeyPrefix | QueryMatch)[] {
  return targets.flatMap((target) =>
    typeof target === 'function' ? target(data, queryClient) : [target],
  )
}

function matches(query: Query, target: QueryKeyPrefix | QueryMatch): boolean {
  return typeof target === 'string'
    ? operationIdOf(query.queryKey) === target
    : partialMatchKey(query.queryKey, [target])
}

/** Queries that were fetching when an event changed their data, to refetch once that is done. */
const behind = new WeakSet<Query>()

/**
 * What one event does to a query it names: refetch it; nothing, as it already shows the change
 * (fetched after the answer to this tab's request that caused it, or written with that answer);
 * or, while a fetch started after that answer is on its way, refetch only if that fetch fails.
 */
function need(query: Query, { after, origin }: Entry): 'refetch' | 'none' | 'unless-fetched' {
  if (after === undefined || origin === undefined) return 'refetch'
  if (shows(query, origin)) return 'none'
  const read = readSince(query, after)
  return read === 'fetched' ? 'none' : read === 'fetching' ? 'unless-fetched' : 'refetch'
}

function invalidate(queryClient: QueryClient, pending: Pending) {
  if (!pending.all && !pending.entries.length) return
  const needs = (query: Query) =>
    pending.entries
      .filter(({ targets }) => targets.some((target) => matches(query, target)))
      .map((entry) => need(query, entry))
  const filters = pending.all
    ? undefined
    : { predicate: (query: Query) => needs(query).includes('refetch') }
  if (!pending.all)
    for (const fetching of queryClient.getQueryCache().findAll({
      predicate: (query) => {
        const all = needs(query)
        return all.includes('unless-fetched') && !all.includes('refetch')
      },
    }))
      refetchIfFails(queryClient, fetching)
  // A request already on its way (a mutation's own refetch, say) is kept instead of being
  // cancelled and sent again (`cancelRefetch: false`). But it may have read the data before the
  // change, and its answer clears the invalidation: such a query is refetched once more when it
  // is done, or a list could stop one change short of the last event (299 of 300 files).
  for (const query of queryClient.getQueryCache().findAll(filters))
    refetchWhenDone(queryClient, query)
  void queryClient.invalidateQueries(filters, { cancelRefetch: false })
}

/** A query fetching now that already reads the change: fetched again only if that fails. */
function refetchIfFails(queryClient: QueryClient, query: Query) {
  void query.promise?.catch(() => {
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    )
  })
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
 * Listens to the SSE connection, which the account's tabs share (`event-stream.ts`). `config` is
 * read when each event arrives, so it may change (a plugin installed) without reconnecting. A
 * burst of events (deleting a course sends several) is coalesced into one refetch. The server replays what a reconnecting stream missed, or sends
 * `core.resync` when it cannot, so a reconnect itself refetches nothing.
 */
export function connectRealtime(
  queryClient: QueryClient,
  config: RealtimeConfig | (() => RealtimeConfig),
  url = eventsStreamUrl(),
  account = '',
): () => void {
  const read = typeof config === 'function' ? config : () => config
  const untrack = trackFetches(queryClient)
  let pending = empty()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    timer = undefined
    const batch = pending
    pending = empty()
    invalidate(queryClient, batch)
  }
  const add = (entry: Entry) => {
    pending.entries.push(entry)
    timer ??= setTimeout(flush, COALESCE_MS)
  }
  const close = openEventStream(url, account, (text) => {
    let message: Message
    try {
      message = JSON.parse(text) as Message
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
      const dropped = dropOn?.[message.type]?.(data)
      if (dropped?.length) void dropKeptQueries(queryClient, operations, dropped)
    }
    // Targets first: a target function sees the cache as it was before the event's values.
    const targets = modules.flatMap((module) =>
      targetsOf(queryClient, module.realtimeInvalidations?.[message.type] ?? [], data),
    )
    for (const module of modules) {
      const update = module.realtimeUpdates?.[message.type]
      if (update) runUpdate(queryClient, update, data)
    }
    if (!targets.length) return
    const { origin } = message
    const answered = origin === undefined ? undefined : answeredAt(origin)
    // This tab's request, still waiting for its answer (the event came first): what it refetches
    // is known once the answer is in.
    if (origin !== undefined && answered === 'waiting')
      whenAnswered(origin, () => add({ targets, origin, after: answeredAt(origin) as number }))
    else add({ targets, origin, after: answered === 'waiting' ? undefined : answered })
  })
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    untrack()
    close()
  }
}

/** Applies the server's events while mounted (inside the signed-in layout). */
export function useRealtime() {
  const queryClient = useQueryClient()
  const account = useAuth().user?.id
  const modules = useModules()
  const config = useRef<RealtimeConfig>({ modules: HOST_REALTIME })
  useEffect(() => {
    config.current = { modules: [...HOST_REALTIME, ...modules], kept: keptQueries(modules) }
  }, [modules])
  // One connection for the session: installing a plugin only changes what events do.
  useEffect(() => {
    if (account === undefined) return
    return connectRealtime(queryClient, () => config.current, eventsStreamUrl(), account)
  }, [queryClient, account])
}
