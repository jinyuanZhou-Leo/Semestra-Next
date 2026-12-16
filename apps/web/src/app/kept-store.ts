import {
  type AsyncStorage,
  type PersistedQuery,
  experimental_createQueryPersister,
} from '@tanstack/query-persist-client-core'
import type {
  Query,
  QueryClient,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from '@tanstack/react-query'
import { type UseStore, clear, createStore, del, entries, get, set } from 'idb-keyval'
import { ApiError } from './api'
import type { KeptQueryMatch } from './extensions'

/**
 * The store behind `kept-queries.ts` (see there), loaded with the signed-in layout: TanStack's
 * query persister over IndexedDB, and values kept outside the query cache.
 */

/** How long a read is kept after it was last fetched. */
const MAX_AGE = 14 * 24 * 60 * 60 * 1000
/** The account the kept reads belong to; persisted queries are stored under `kept-<hash>`. */
const OWNER = 'owner'

// Opened on first use: importing this must not touch IndexedDB.
let db: UseStore | null = null
function store(): UseStore {
  db ??= createStore('semestra-kept-queries', 'queries')
  return db
}

// Whether an account owns the store: the one that signed in last on this browser, until the
// server confirms or replaces it (`claimKeptQueries`). Without an owner nothing is read or written.
let owned: Promise<boolean> | null = null
function ownership(): Promise<boolean> {
  owned ??= get<string>(OWNER, store()).then(
    (owner) => owner !== undefined,
    () => false, // private windows may refuse IndexedDB: nothing is kept then
  )
  return owned
}
async function ready(): Promise<UseStore | null> {
  return (await ownership()) ? store() : null
}

/** IndexedDB holds the query as it is (structured clone), so there is nothing to serialize. */
const storage: AsyncStorage<PersistedQuery> = {
  getItem: async (key) => {
    const s = await ready()
    return s ? get(key, s) : undefined
  },
  setItem: async (key, value) => {
    const s = await ready()
    if (s) await set(key, value, s)
  },
  removeItem: async (key) => {
    const s = await ready()
    if (s) await del(key, s)
  },
  entries: async () => {
    const s = await ready()
    return s ? entries<string, PersistedQuery>(s) : []
  },
}

const persister = experimental_createQueryPersister<PersistedQuery>({
  storage: typeof indexedDB === 'undefined' ? null : storage,
  maxAge: MAX_AGE,
  // A release may change a read's shape: what an older version kept is dropped, not shown.
  buster: SEMESTRA_VERSION,
  prefix: 'kept',
  // Read again by `keptQueryFn` instead, which handles the refetch failing.
  refetchOnRestore: false,
  serialize: (query) => ({
    ...query,
    // Only the data and when it was read: a failed refetch is not worth keeping.
    state: { ...query.state, error: null, fetchFailureReason: null, fetchMeta: null },
  }),
  deserialize: (copy) => {
    // Throwing drops the copy (the persister deletes what it cannot read).
    if (sameDay.has(operationOfKey(copy.queryKey) ?? '') && !today(copy.state.dataUpdatedAt)) {
      throw new Error('read on an earlier day')
    }
    return copy
  },
})

/** Whether `time` falls on today's date, here. */
function today(time: number): boolean {
  return new Date(time).toDateString() === new Date().toDateString()
}

/** The operations whose reads are kept (`keepQueries`). */
const kept = new Set<string>()
/** Of those, the ones that depend on today's date (`KeptQueries.sameDay`). */
const sameDay = new Set<string>()

function operationOfKey(queryKey: QueryKey): string | undefined {
  const head = queryKey[0] as { _id?: unknown } | undefined
  // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
  const id = head?._id
  return typeof id === 'string' ? id : undefined
}

function operationOf(query: Query): string | undefined {
  return operationOfKey(query.queryKey)
}

function isKept(query: Query): boolean {
  const id = operationOf(query)
  return id !== undefined && kept.has(id)
}

/** Queries showing a kept copy that the server has not answered for yet. */
const unconfirmed = new WeakSet<Query>()

/** Whether the modules have named their kept reads yet (`keepQueries` with `complete`). */
let complete = false

/** Shows a kept copy until the server answers: it is always read again, however recent. */
function restored(query: Query) {
  unconfirmed.add(query)
  // A failure shows on the query (and drops a copy found gone).
  setTimeout(() => void query.fetch().catch(() => undefined), 0)
}

/**
 * Every query's `persister` (installed by `kept-queries.ts`): kept reads are answered from the store when the
 * query has no data yet, then read again. Reads that start before the modules have named theirs
 * (the module registry loads alongside the first requests) look for a kept copy too.
 */
export function keptQueryFn<T>(
  queryFn: QueryFunction<T>,
  context: QueryFunctionContext,
  query: Query,
): Promise<T> {
  if (isKept(query)) {
    let fetched = false
    const fetch: QueryFunction<T> = (ctx) => {
      fetched = true
      return queryFn(ctx)
    }
    return persister.persisterFn(fetch as QueryFunction<unknown>, context, query).then((data) => {
      if (fetched) unconfirmed.delete(query)
      else restored(query)
      return data as T
    })
  }
  if (complete || query.state.data !== undefined || operationOf(query) === undefined) {
    unconfirmed.delete(query)
    return Promise.resolve(queryFn(context))
  }
  return persister
    .retrieveQuery<T>(query.queryHash, (copy) =>
      query.setState({ dataUpdatedAt: copy.state.dataUpdatedAt }),
    )
    .then((data) => {
      if (data === undefined) return queryFn(context)
      restored(query)
      return data
    })
}

/** See `keepQueries` in `kept-queries.ts`. */
export function keepQueries(
  operations: readonly string[],
  { sameDay: daily = [], complete: last = false }: KeepOptions = {},
): void {
  for (const id of operations) kept.add(id)
  for (const id of daily) sameDay.add(id)
  if (last) complete = true
}

export type KeepOptions = { sameDay?: readonly string[]; complete?: boolean }

/** Whether the query shows a kept copy the server has not answered for yet. */
export function isKeptCopy(queryClient: QueryClient, queryKey: QueryKey): boolean {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true })
  return query !== undefined && unconfirmed.has(query)
}

/**
 * Called once, when the store loads. A kept read changed in the cache without a fetch (a mutation
 * writing its answer, an event's new values) counts as confirmed and is kept as it now shows, so
 * the next visit does not open on the state before the change. A kept copy whose refetch finds it
 * gone (404) is deleted and its query starts over, failing as it would have without the copy.
 */
export function watchKeptQueries(queryClient: QueryClient): void {
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || !isKept(event.query)) return
    const { action, query } = event
    if (action.type === 'success' && action.manual) {
      unconfirmed.delete(query)
      void persister.persistQuery(query).catch(() => undefined)
    } else if (
      action.type === 'error' &&
      unconfirmed.has(query) &&
      action.error instanceof ApiError &&
      action.error.status === 404
    ) {
      unconfirmed.delete(query)
      void persister
        .removeQueries({ queryKey: query.queryKey, exact: true })
        .catch(() => undefined)
        .then(() => queryClient.resetQueries({ queryKey: query.queryKey, exact: true }))
    }
  })
}

/** A value kept outside the query cache (`keepValue`), with the version that wrote it. */
type KeptValue = { buster: string; at: number; value: unknown }

const VALUE_PREFIX = 'value-'

/**
 * What `keepValue` stored under `name`, for state that is not one query (the UI state, read in
 * batches). Undefined when nothing is kept, it is too old, or an older version wrote it. Like the
 * kept reads it belongs to the account that signed in last, and is shown before the server
 * confirms who is signed in.
 */
export async function readKeptValue<T>(name: string): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined
  try {
    const s = await ready()
    const copy = s ? await get<KeptValue>(VALUE_PREFIX + name, s) : undefined
    if (!copy || copy.buster !== SEMESTRA_VERSION || Date.now() - copy.at > MAX_AGE)
      return undefined
    return copy.value as T
  } catch {
    return undefined
  }
}

/** What this page kept with `keepValue`: written again once the store is claimed. */
const keptValues = new Map<string, KeptValue>()

/** Keeps `value` under `name` for the next visit (`readKeptValue`). */
export function keepValue(name: string, value: unknown): void {
  if (typeof indexedDB === 'undefined') return
  const copy: KeptValue = { buster: SEMESTRA_VERSION, at: Date.now(), value }
  keptValues.set(name, copy)
  void ready()
    .then((s) => (s ? set(VALUE_PREFIX + name, copy, s) : undefined))
    .catch(() => undefined)
}

/** See `claimKeptQueries` in `kept-queries.ts`. */
export async function claimKeptQueries(userId: string, queryClient: QueryClient): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false
  // Where the 2.0 betas kept LMS reads: nothing clears it any more, so it goes now.
  indexedDB.deleteDatabase('semestra-lms')
  let replaced = false
  owned = (async () => {
    const s = store()
    const owner = await get<string>(OWNER, s)
    if (owner !== userId) {
      await clear(s)
      await set(OWNER, userId, s)
      replaced = owner !== undefined
      // This page's UI state was the other account's.
      if (replaced) keptValues.clear()
    }
    return true
  })().catch(() => false) // private windows may refuse IndexedDB: nothing is kept then
  void persister.persisterGc().catch(() => undefined)
  return owned.then((ok) => {
    if (!ok) return false
    // Kept before the store was theirs (or into the copy just cleared).
    for (const [name, copy] of keptValues)
      void set(VALUE_PREFIX + name, copy, store()).catch(() => undefined)
    for (const query of queryClient.getQueryCache().findAll({ predicate: isKept })) {
      if (replaced && operationOf(query) !== ACCOUNT) {
        // Shown from another account's copy: read again (the store is theirs now, and empty).
        void queryClient.resetQueries({ queryKey: query.queryKey, exact: true })
      } else if (query.state.status === 'success' && !unconfirmed.has(query)) {
        void persister.persistQuery(query).catch(() => undefined)
      }
    }
    return replaced
  })
}

/** The signed-in account's own read (`/account/me`). */
const ACCOUNT = 'accountProfileGet'

/** Deletes every kept read (on sign-out). */
export async function forgetKeptQueries(): Promise<void> {
  owned = Promise.resolve(false)
  keptValues.clear()
  if (typeof indexedDB === 'undefined') return
  await clear(store()).catch(() => undefined)
}

/**
 * Drops the reads of `operations` that match (`{ path: { course_id } }`; `{}` is all of them):
 * the kept copies are deleted and the queries start over, so views on screen load anew and the
 * rest show nothing old when opened. For when a read stopped describing the same thing, e.g. a
 * course linked to another one on its platform; data that merely changed is refetched instead.
 */
export async function dropKeptQueries(
  queryClient: QueryClient,
  operations: readonly string[],
  matches: readonly KeptQueryMatch[],
): Promise<void> {
  const keys = operations.flatMap((id) => matches.map((match) => [{ ...match, _id: id }]))
  // The kept copies go first: a query that starts over before that is restored from its copy.
  await Promise.all(
    keys.map((queryKey) => persister.removeQueries({ queryKey }).catch(() => undefined)),
  )
  await Promise.all(keys.map((queryKey) => queryClient.resetQueries({ queryKey })))
}
