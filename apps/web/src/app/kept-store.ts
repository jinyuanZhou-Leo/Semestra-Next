import {
  type AsyncStorage,
  type PersistedQuery,
  experimental_createQueryPersister,
} from '@tanstack/query-persist-client-core'
import {
  type Query,
  type QueryClient,
  type QueryFunction,
  type QueryFunctionContext,
  type QueryKey,
  notifyManager,
} from '@tanstack/react-query'
import { type UseStore, clear, createStore, del, entries, get, set } from 'idb-keyval'
import type { Program } from '@semestra/api-client'
import { ApiError, operationIdOf } from './api'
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

/**
 * How long one call to IndexedDB may take. It usually answers in tens of ms, but can be slow or
 * never answer (Safari on its first open). A call that takes longer makes this visit one without
 * kept reads: nothing more is read or written, and reads go to the server as usual. Everything
 * waiting on the store (route loaders, signing in, signing out) so waits this long at most.
 */
export const STORAGE_WAIT_MS = 1000

/** Set once IndexedDB took too long (`STORAGE_WAIT_MS`): nothing more is read or written. */
let unavailable = false

/** `call` to IndexedDB, failing when it takes too long or IndexedDB already did this visit. */
function guarded<T>(call: () => Promise<T>): Promise<T> {
  if (unavailable) return Promise.reject(new Error('IndexedDB does not answer'))
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      unavailable = true
      owned = Promise.resolve(false)
      reject(new Error('IndexedDB does not answer'))
    }, STORAGE_WAIT_MS)
    call().then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

// Whether an account owns the store: the one that signed in last on this browser, until the
// server confirms or replaces it (`claimKeptQueries`). Without an owner nothing is read or written.
let owned: Promise<boolean> | null = null
function ownership(): Promise<boolean> {
  owned ??= guarded(() => get<string>(OWNER, store())).then(
    (owner) => owner !== undefined,
    () => false, // private windows may refuse IndexedDB, or it does not answer: nothing is kept then
  )
  return owned
}

/**
 * `call` on the store once an account owns it; `fallback` when none does, or IndexedDB fails or
 * takes too long.
 */
async function withStore<T>(call: (s: UseStore) => Promise<T>, fallback: T): Promise<T> {
  if (!(await ownership())) return fallback
  return guarded(() => call(store())).catch(() => fallback)
}

/** IndexedDB holds the query as it is (structured clone), so there is nothing to serialize. */
const storage: AsyncStorage<KeptCopy> = {
  getItem: (key) => withStore((s) => get<KeptCopy>(key, s), undefined),
  setItem: (key, value) => withStore((s) => set(key, value, s), undefined),
  removeItem: (key) => withStore((s) => del(key, s), undefined),
  entries: () => withStore((s) => entries<string, KeptCopy>(s), []),
}

/**
 * A kept read as stored. `day`, on a read that depends on today's date (`KeptQueries.sameDay`):
 * the date it was read on where its Program is (the browser's time zone when nothing names one).
 * The copy is shown on that date only. It is written into the copy when the read is kept: by then
 * the modules have named their reads (a read is kept only once named, and `sameDay` is named with
 * it), whereas the copy may be read back before they have (the Program route's loader runs
 * alongside the module registry's download).
 */
type KeptCopy = PersistedQuery & { day?: { timeZone: string; date: string } }

const persister = experimental_createQueryPersister<KeptCopy>({
  storage: typeof indexedDB === 'undefined' ? null : storage,
  maxAge: MAX_AGE,
  // A release may change a read's shape: what an older version kept is dropped, not shown.
  buster: SEMESTRA_VERSION,
  prefix: 'kept',
  // Read again by `keptQueryFn` instead, which handles the refetch failing.
  refetchOnRestore: false,
  serialize: (query) => {
    const copy: KeptCopy = {
      ...query,
      // Only the data and when it was read: a failed refetch is not worth keeping.
      state: { ...query.state, error: null, fetchFailureReason: null, fetchMeta: null },
    }
    if (sameDay.has(operationIdOf(query.queryKey))) {
      const timeZone = timeZoneOf(query.queryKey, query.state.data)
      copy.day = { timeZone, date: dateIn(timeZone, query.state.dataUpdatedAt) }
    }
    return copy
  },
  deserialize: (copy) => {
    // Throwing drops the copy (the persister deletes what it cannot read).
    if (copy.day && dateIn(copy.day.timeZone, Date.now()) !== copy.day.date) {
      throw new Error('read on an earlier day')
    }
    return copy
  },
})

/**
 * The time zone of the Program a read is about: its own `timezone` (the today page, a term's
 * weeks), else its Program's (named in the read's path or by its data) as this page has read it;
 * the browser's when neither is known.
 */
function timeZoneOf(queryKey: QueryKey, data: unknown): string {
  const about = data as { timezone?: unknown; program_id?: unknown } | null | undefined
  if (typeof about?.timezone === 'string') return about.timezone
  const path = (queryKey[0] as { path?: { program_id?: unknown } } | undefined)?.path
  const programId = path?.program_id ?? about?.program_id
  const program = typeof programId === 'string' ? programRead(programId) : undefined
  return program?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** The Program as this page has read it (on its own or in the list of Programs). */
function programRead(programId: string): Program | undefined {
  for (const query of client?.getQueryCache().getAll() ?? []) {
    const id = operationIdOf(query.queryKey)
    const data = query.state.data as Program | { items: Program[] } | undefined
    if (!data) continue
    const programs = id === 'academicsProgramGet' ? [data as Program] : []
    if (id === 'academicsProgramList') programs.push(...(data as { items: Program[] }).items)
    const program = programs.find((p) => p.id === programId)
    if (program) return program
  }
  return undefined
}

/** The date (YYYY-MM-DD) at `time` in `timeZone`, or in the browser's when that is not one. */
function dateIn(timeZone: string, time: number): string {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' } as const
  try {
    return new Intl.DateTimeFormat('en-CA', { ...options, timeZone }).format(time)
  } catch {
    return new Intl.DateTimeFormat('en-CA', options).format(time)
  }
}

/** The page's query client (`watchKeptQueries`). */
let client: QueryClient | null = null

/** The operations whose reads are kept (`keepQueries`). */
const kept = new Set<string>()
/** Of those, the ones that depend on today's date (`KeptQueries.sameDay`). */
const sameDay = new Set<string>()

function isKept(query: Query): boolean {
  return kept.has(operationIdOf(query.queryKey))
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
 * (the module registry loads alongside the first requests) look for a kept copy too. A query with
 * `meta: { fresh: true }` never shows a kept copy: it waits for the server (its answer is kept).
 */
export function keptQueryFn<T>(
  queryFn: QueryFunction<T>,
  context: QueryFunctionContext,
  query: Query,
): Promise<T> {
  if (query.meta?.fresh) {
    unconfirmed.delete(query)
    return Promise.resolve(queryFn(context)).then((data) => {
      // Once the answer is in the cache, as the persister does it.
      if (isKept(query))
        notifyManager.schedule(() => void persister.persistQuery(query).catch(() => undefined))
      return data
    })
  }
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
  if (complete || query.state.data !== undefined || operationIdOf(query.queryKey) === '') {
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
  client = queryClient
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
  const copy = await withStore((s) => get<KeptValue>(VALUE_PREFIX + name, s), undefined)
  if (!copy || copy.buster !== SEMESTRA_VERSION || Date.now() - copy.at > MAX_AGE) return undefined
  return copy.value as T
}

/** What this page kept with `keepValue`: written again once the store is claimed. */
const keptValues = new Map<string, KeptValue>()

/** Keeps `value` under `name` for the next visit (`readKeptValue`). */
export function keepValue(name: string, value: unknown): void {
  if (typeof indexedDB === 'undefined') return
  const copy: KeptValue = { buster: SEMESTRA_VERSION, at: Date.now(), value }
  keptValues.set(name, copy)
  void withStore((s) => set(VALUE_PREFIX + name, copy, s), undefined)
}

/** See `claimKeptQueries` in `kept-queries.ts`. */
export async function claimKeptQueries(userId: string, queryClient: QueryClient): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false
  // Where the 2.0 betas kept LMS reads: nothing clears it any more, so it goes now.
  indexedDB.deleteDatabase('semestra-lms')
  let replaced = false
  owned = (async () => {
    const s = store()
    const owner = await guarded(() => get<string>(OWNER, s))
    if (owner !== userId) {
      await guarded(() => clear(s))
      await guarded(() => set(OWNER, userId, s))
      replaced = owner !== undefined
      // This page's UI state was the other account's.
      if (replaced) keptValues.clear()
    }
    return true
  })().catch(() => false) // private windows may refuse IndexedDB, or it does not answer
  void persister.persisterGc().catch(() => undefined)
  return owned.then((ok) => {
    if (!ok) return false
    // Kept before the store was theirs (or into the copy just cleared).
    for (const [name, copy] of keptValues)
      void withStore((s) => set(VALUE_PREFIX + name, copy, s), undefined)
    for (const query of queryClient.getQueryCache().findAll({ predicate: isKept })) {
      if (replaced && operationIdOf(query.queryKey) !== ACCOUNT) {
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

/** See `stopKeeping` in `kept-queries.ts`. */
export function stopKeeping(): void {
  owned = Promise.resolve(false)
  keptValues.clear()
}

/** See `forgetKeptQueries` in `kept-queries.ts`. */
export async function forgetKeptQueries(): Promise<void> {
  stopKeeping()
  if (typeof indexedDB === 'undefined') return
  await guarded(() => clear(store())).catch(() => undefined)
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
