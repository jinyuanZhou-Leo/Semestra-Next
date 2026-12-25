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
import { type UseStore, clear, createStore, del, get, promisifyRequest } from 'idb-keyval'
import type { Program } from '@semestra/api-client'
import { ApiError, operationIdOf } from './api'
import { SHORT_WAIT_MS, atMost } from '@/lib/short-wait'
import type { KeptByDate, KeptQueryMatch } from './extensions'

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

const NO_ANSWER = 'IndexedDB does not answer'

/**
 * `call` to IndexedDB, failing once it has taken `SHORT_WAIT_MS`. IndexedDB usually answers in
 * tens of ms, but can be slow or never answer (Safari on its first open). A read or write that
 * fails so is one read or write without the store (the server answers as usual); only reading
 * who owns the store and claiming it decide whether this visit keeps anything (`unavailable`).
 */
function timed<T>(call: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(NO_ANSWER)), SHORT_WAIT_MS)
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

/**
 * Set once reading who owns the store, or claiming it, took longer than `SHORT_WAIT_MS`: this
 * visit keeps nothing, and nothing more waits on IndexedDB (route loaders, signing in).
 */
let unavailable = false

/** `timed`, and a call that takes too long makes the store unavailable for this visit. */
function deciding<T>(call: () => Promise<T>): Promise<T> {
  if (unavailable) return Promise.reject(new Error(NO_ANSWER))
  return timed(call).catch((error: unknown) => {
    if (error instanceof Error && error.message === NO_ANSWER) unavailable = true
    throw error
  })
}

/**
 * The account this page reads and keeps for: the store's owner as first read (the one that signed
 * in last on this browser), then the one the server confirmed (`claimKeptQueries`). Another page
 * may claim the store for someone else meanwhile (signed out and in as them in another tab): every
 * read and write checks the owner in the same transaction, and this page stops keeping anything
 * once it is not theirs.
 */
let account: string | undefined

// Whether an account owns the store, until the server confirms or replaces it
// (`claimKeptQueries`). Without an owner nothing is read or written.
let owned: Promise<boolean> | null = null
function ownership(): Promise<boolean> {
  owned ??= deciding(() => get<string>(OWNER, store())).then(
    (owner) => {
      account = owner
      return owner !== undefined
    },
    () => false, // private windows may refuse IndexedDB, or it does not answer: nothing is kept then
  )
  return owned
}

/**
 * `call` on the store's object store in one transaction, once the store is this page's account's
 * (`account`) and still is when the transaction starts; `fallback` when it is not (this page
 * stops keeping then), or IndexedDB fails or takes too long.
 */
async function withStore<T>(
  mode: IDBTransactionMode,
  call: (os: IDBObjectStore) => Promise<T>,
  fallback: T,
  { limit = true }: { limit?: boolean } = {},
): Promise<T> {
  if (!(await ownership())) return fallback
  const run = () =>
    store()(mode, (os) =>
      promisifyRequest(os.get(OWNER) as IDBRequest<string | undefined>).then((owner) => {
        if (owner === account) return call(os)
        accountChanged()
        return fallback
      }),
    )
  return (limit ? timed(run) : run()).catch(() => fallback)
}

/** The copy kept under `key` (see `withStore`). */
function read<T>(key: string): Promise<T | undefined> {
  return withStore('readonly', (os) => promisifyRequest(os.get(key) as IDBRequest<T>), undefined)
}

/** Keeps `value` under `key` (see `withStore`). */
function write(key: string, value: unknown): Promise<void> {
  return withStore(
    'readwrite',
    (os) => promisifyRequest(os.put(value, key)).then(() => {}),
    undefined,
  )
}

/** IndexedDB holds the query as it is (structured clone), so there is nothing to serialize. */
const storage: AsyncStorage<KeptCopy> = {
  getItem: (key) => read<KeptCopy>(key),
  setItem: write,
  removeItem: (key) =>
    withStore('readwrite', (os) => promisifyRequest(os.delete(key)).then(() => {}), undefined),
  // Walks every copy (cleaning up, dropping matches): as slow as there are copies, so not limited.
  entries: () =>
    withStore(
      'readonly',
      (os) =>
        Promise.all([promisifyRequest(os.getAllKeys()), promisifyRequest(os.getAll())]).then(
          ([keys, values]) => keys.map((key, i): [string, KeptCopy] => [String(key), values[i]]),
        ),
      [],
      { limit: false },
    ),
}

/**
 * A kept read as stored. `day`, on a read that depends on today's date (`KeptQueries.sameDay` and
 * `byDate`): the date it was read on where its Program is (the browser's time zone when nothing
 * names one). On another date the copy is not shown, or, with `byDate`, shown as worked out for
 * that date. It is written into the copy when the read is kept: by then the modules have named
 * their reads (a read is kept only once named, and how it depends on the date is named with it),
 * whereas the copy may be read back before they have (the Program route's loader runs alongside
 * the module registry's download).
 */
type KeptCopy = PersistedQuery & { day?: { timeZone: string; date: string; byDate: boolean } }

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
    const id = operationIdOf(query.queryKey)
    if (sameDay.has(id) || byDate.has(id)) {
      const timeZone = timeZoneOf(query.queryKey, query.state.data)
      const date = dateIn(timeZone, query.state.dataUpdatedAt)
      copy.day = { timeZone, date, byDate: byDate.has(id) }
    }
    return copy
  },
  deserialize: async (copy) => {
    if (!copy.day) return copy
    const today = dateIn(copy.day.timeZone, Date.now())
    if (today === copy.day.date) return copy
    // The module registry may still be loading. It is as good as there: a copy only outlives its
    // day in the version that kept it, whose code this browser has.
    if (copy.day.byDate && !complete) await atMost(completed)
    const on = copy.day.byDate ? byDate.get(operationIdOf(copy.queryKey)) : undefined
    // Throwing drops the copy (the persister deletes what it cannot read).
    if (!on) throw new Error('read on an earlier day')
    return { ...copy, state: { ...copy.state, data: on(copy.state.data, today) } }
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
/** And the ones worked out again for another date (`KeptQueries.byDate`). */
const byDate = new Map<string, KeptByDate>()

function isKept(query: Query): boolean {
  return kept.has(operationIdOf(query.queryKey))
}

/** Queries showing a kept copy that the server has not answered for yet. */
const unconfirmed = new WeakSet<Query>()

/** Whether the modules have named their kept reads yet (`keepQueries` with `complete`). */
let complete = false
let markComplete = () => {}
/** Resolves once they have. */
const completed = new Promise<void>((resolve) => (markComplete = resolve))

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
      unconfirmed.delete(query) // a copy shown meanwhile (`showKeptCopy`)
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

/**
 * Shows the query's kept copy while its read is on its way to the server (a `fresh` one never looks
 * for it). Resolves to what the query shows then: undefined without a copy.
 */
export async function showKeptCopy(query: Query): Promise<unknown> {
  if (query.state.data !== undefined) return query.state.data
  const data = await persister.retrieveQuery(query.queryHash, (copy) => {
    if (unconfirmed.has(query)) query.setState({ dataUpdatedAt: copy.state.dataUpdatedAt })
  })
  // The server may have answered meanwhile.
  if (data === undefined || query.state.data !== undefined) return query.state.data
  query.setState({ data, status: 'success', error: null })
  // Read again when the read failed before the copy was there.
  if (query.state.fetchStatus === 'idle') restored(query)
  else unconfirmed.add(query)
  return data
}

/** Keeps what this page shows of the kept reads, as far as the server has answered for it. */
function keepConfirmed(): void {
  for (const query of client?.getQueryCache().findAll({ predicate: isKept }) ?? []) {
    if (query.state.status === 'success' && !unconfirmed.has(query))
      void persister.persistQuery(query).catch(() => undefined)
  }
}

/** See `keepQueries` in `kept-queries.ts`. */
export function keepQueries(
  operations: readonly string[],
  { sameDay: daily = [], byDate: dated = {}, complete: last = false }: KeepOptions = {},
): void {
  for (const id of operations) kept.add(id)
  for (const id of daily) sameDay.add(id)
  for (const [id, on] of Object.entries(dated)) byDate.set(id, on)
  if (last) {
    complete = true
    markComplete()
    // The ones the server answered before they were named.
    keepConfirmed()
  }
}

export type KeepOptions = {
  sameDay?: readonly string[]
  byDate?: Readonly<Record<string, KeptByDate>>
  complete?: boolean
}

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
      void atMost(persister.removeQueries({ queryKey: query.queryKey, exact: true })).then(() => {
        void queryClient.resetQueries({ queryKey: query.queryKey, exact: true })
      })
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
  const copy = await read<KeptValue>(VALUE_PREFIX + name)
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
  void write(VALUE_PREFIX + name, copy)
}

/** See `claimKeptQueries` in `kept-queries.ts`. */
export async function claimKeptQueries(userId: string, queryClient: QueryClient): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false
  // Where the 2.0 betas kept LMS reads: nothing clears it any more, so it goes now.
  indexedDB.deleteDatabase('semestra-lms')
  let replaced = false
  owned = (async () => {
    // One transaction: of pages claiming at once, the last one's account owns what is kept.
    const owner = await deciding(() =>
      store()('readwrite', async (os) => {
        const before = await promisifyRequest(os.get(OWNER) as IDBRequest<string | undefined>)
        // From now on what this page keeps is theirs (`withStore` checks against it).
        account = userId
        if (before !== userId) {
          os.clear()
          os.put(userId, OWNER)
          await promisifyRequest(os.transaction)
        }
        return before
      }),
    )
    replaced = owner !== undefined && owner !== userId
    // This page's UI state was the other account's.
    if (replaced) keptValues.clear()
    return true
  })().catch(() => false) // private windows may refuse IndexedDB, or it does not answer
  void persister.persisterGc().catch(() => undefined)
  return owned.then((ok) => {
    if (!ok) return false
    // Kept before the store was theirs (or into the copy just cleared).
    for (const [name, copy] of keptValues) void write(VALUE_PREFIX + name, copy)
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

/**
 * Another page claimed the store (signed in as someone else, or signed out): this page keeps
 * nothing more, and reads who is signed in again at once, so that the switch (`claimAccount`: a
 * reload as the new account) or the sign-out happens now, not only when it is next refocused.
 */
function accountChanged(): void {
  stopKeeping()
  void client?.invalidateQueries({
    predicate: (query) => operationIdOf(query.queryKey) === ACCOUNT,
  })
}

/** See `stopKeeping` in `kept-queries.ts`. */
export function stopKeeping(): void {
  owned = Promise.resolve(false)
  keptValues.clear()
}

/** See `forgetKeptQueries` in `kept-queries.ts`. */
export async function forgetKeptQueries(keepFor?: string): Promise<void> {
  // Decided already that IndexedDB does not answer on this visit: nothing to wait for.
  const skip = unavailable
  stopKeeping()
  if (typeof indexedDB === 'undefined' || skip) return
  const s = store()
  // Reading the owner, then deleting: one wait for both, not one for each.
  await atMost(
    (async () => {
      if (keepFor !== undefined && (await get<string>(OWNER, s)) === keepFor) return
      // The owner goes first, in its own transaction: when the page closes before the rest is
      // deleted, the next visit finds no owner and shows none of it. (Both start now, in this
      // order, so a claim after this one comes after both.)
      const owner = del(OWNER, s)
      await Promise.all([owner, clear(s)])
    })(),
  )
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
  await atMost(Promise.all(keys.map((queryKey) => persister.removeQueries({ queryKey }))))
  // oxlint-disable-next-line semestra/refresh-without-waiting -- not a write: the caller waits for the queries to start over
  await Promise.all(keys.map((queryKey) => queryClient.resetQueries({ queryKey })))
}
