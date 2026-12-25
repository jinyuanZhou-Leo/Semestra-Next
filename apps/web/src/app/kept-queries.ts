import type {
  EnsureQueryDataOptions,
  FetchQueryOptions,
  Query,
  QueryClient,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from '@tanstack/react-query'
import { accountProfileGetOptions } from '@semestra/api-client/react-query'
import type { KeptQueryMatch } from './extensions'
import type { KeepOptions } from './kept-store'
import { readQuery } from './query-client'

/**
 * Reads kept in the browser between visits. A module names them in its manifest (`keptQueries`):
 * a view opened again shows what it showed last time at once and fetches the current state behind
 * it. Every query looks for its kept copy through the same default `persister`, so every component
 * reading the same data (pages, cards, pickers) shares it. Kept reads belong to one account, are
 * shown before the server confirms who is signed in, and are dropped when what they describe is
 * replaced by something else (`dropKeptQueries`). Reads that depend on today's date are kept only
 * for the day they were read (`KeptQueries.sameDay`), or worked out again for the day they are
 * shown on (`KeptQueries.byDate`).
 *
 * The store itself (`kept-store.ts`: the persister and IndexedDB) loads with the signed-in layout
 * (`loadKeptQueries`), so the sign-in page does not download it; until then queries read as usual.
 */

type Store = typeof import('./kept-store')

let client: QueryClient | null = null
let store: Store | null = null
let loading: Promise<Store | null> | null = null
/** Named before the store loaded (`keepQueries`). */
const named: [readonly string[], KeepOptions][] = []

/**
 * Requests sent while the store was loading whose query then showed a kept copy: the read again
 * that follows the copy takes this answer instead of sending another request.
 */
const early = new WeakMap<Query, Promise<unknown>>()

/**
 * Every query's `persister`: the store's once it is loaded, a plain read before it starts loading.
 * A read while it loads does not wait for it to go out (a first visit has nothing kept): the
 * request starts at once, and the store decides whether a kept copy shows meanwhile. Like the
 * default it replaces, reads go through that default (`readQuery`), so every request gets the
 * same context.
 */
function keptQueryFn<T>(queryFn: QueryFunction<T>, context: QueryFunctionContext, query: Query) {
  return readQuery<T>((read) => keptRead(queryFn, read, query), context, query)
}

/** `keptQueryFn` past the shared default. */
function keptRead<T>(queryFn: QueryFunction<T>, context: QueryFunctionContext, query: Query) {
  const sent = early.get(query) as Promise<T> | undefined
  if (sent && store) {
    early.delete(query)
    return store.keptQueryFn(
      fromServer(() => sent, query),
      context,
      query,
    )
  }
  if (store) return store.keptQueryFn(fromServer(queryFn, query), context, query)
  if (!loading) return Promise.resolve(fromServer(queryFn, query)(context))
  const answer = Promise.resolve(queryFn(context))
  answer.catch(() => undefined) // handled by whoever takes it
  return loading.then((loaded) => {
    if (!loaded) return fromServer(() => answer, query)(context)
    let taken = false
    const take: QueryFunction<T> = () => {
      taken = true
      return answer
    }
    return loaded.keptQueryFn(fromServer(take, query), context, query).then((data) => {
      if (!taken) early.set(query, answer)
      return data
    })
  })
}

/**
 * Per query, its read's local step (`localQueryData`): settled with the kept copy it showed, or
 * with undefined once the store had none and the request went to the server.
 */
const local = new WeakMap<Query, { done: Promise<unknown>; settle: (data: unknown) => void }>()

/** The query's read goes to the server: there is nothing local to wait for. */
function toServer(query: Query): void {
  local.get(query)?.settle(undefined)
}

/** `queryFn`, recording that the read went to the server. */
function fromServer<T>(queryFn: QueryFunction<T>, query: Query): QueryFunction<T> {
  return (context) => {
    toServer(query)
    return queryFn(context)
  }
}

/**
 * Every query's `persister` as installed: `keptQueryFn` (through the shared default, `readQuery`),
 * recording the read's local step (`local`).
 */
function recordedRead<T>(queryFn: QueryFunction<T>, context: QueryFunctionContext, query: Query) {
  let settle: (data: unknown) => void = () => {}
  const done = new Promise<unknown>((resolve) => (settle = resolve))
  local.set(query, { done, settle })
  const answer = Promise.resolve(keptQueryFn(queryFn, context, query))
  answer.then(settle, () => settle(undefined))
  return answer
}

/**
 * What this browser already has for a read, without waiting for the server: the cache's data, or
 * the copy kept from the last visit once the store has restored it (IndexedDB: tens of ms);
 * undefined when it has neither (a first visit). Starts the read like `ensureQueryData`, whose
 * request goes on. For a route loader, so that a view opened again renders with what was kept
 * instead of a moment before it. Never waits for the server, and for the store only as long as
 * one call to IndexedDB may take (`SHORT_WAIT_MS`, `kept-store.ts`).
 */
export async function localQueryData<
  TQueryFnData,
  TError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: EnsureQueryDataOptions<TQueryFnData, TError, TData, TQueryKey>,
): Promise<TData | undefined> {
  queryClient.ensureQueryData(options).catch(() => undefined)
  const query = queryClient.getQueryCache().find({ queryKey: options.queryKey, exact: true })
  if (!query) return undefined
  if (query.state.data !== undefined) return query.state.data as TData
  return (await local.get(query)?.done) as TData | undefined
}

/**
 * The server's answer for a read, read now: never the copy kept from the last visit, nor a cached
 * answer however recent. For a read that decides something at once rather than only showing
 * (where `/` goes, whether a remembered term or course is still there): the one way to say a read
 * must be fresh (rather than `staleTime: 0`, which a kept copy would still answer). Asks with
 * `meta: { fresh: true }`; a read already showing a kept copy (or restoring one when this is
 * called) is read again.
 */
export async function serverQueryData<TQueryFnData, TError, TQueryKey extends QueryKey = QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<TQueryFnData, TError, TQueryFnData, TQueryKey>,
): Promise<TQueryFnData> {
  const data = await queryClient.fetchQuery({
    ...options,
    staleTime: 0,
    meta: { ...options.meta, fresh: true },
  })
  if (!isKeptCopy(queryClient, options.queryKey)) return data
  // oxlint-disable-next-line semestra/refresh-without-waiting -- a decision that must read the server
  await queryClient.refetchQueries(
    { queryKey: options.queryKey, exact: true },
    { throwOnError: true },
  )
  return queryClient.getQueryData(options.queryKey) as TQueryFnData
}

/**
 * The read as it is now, for deciding where the app opens. For most accounts that is the server's
 * answer (`serverQueryData`): another device or program may have changed the data since the last
 * visit. When nothing but this app reaches the server (`reachable`), what this browser kept is how
 * the app left it, so until the server first answers (one that starts with the app takes seconds)
 * the kept copy decides, and the answer follows behind it. Whatever is gone all the same is left
 * like anything deleted while shown (`useLeaveDeletedScope`): the server has answered by then, so
 * that is not decided by the same copy again. The request goes out at once for every account,
 * without waiting to learn from the store which kind this is.
 */
export async function currentQueryData<TQueryFnData, TError, TQueryKey extends QueryKey = QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<TQueryFnData, TError, TQueryFnData, TQueryKey>,
): Promise<TQueryFnData> {
  const answer = serverQueryData(queryClient, options)
  const keptOrAnswer = keptWhileStarting(queryClient, options.queryKey).then(
    (kept) => (kept as TQueryFnData | undefined) ?? answer,
  )
  return Promise.race([answer.catch(() => keptOrAnswer), keptOrAnswer])
}

/** The read's kept copy, now shown, when it is what decides (`currentQueryData`). */
async function keptWhileStarting(queryClient: QueryClient, queryKey: QueryKey): Promise<unknown> {
  const account = accountProfileGetOptions()
  const profile = await localQueryData(queryClient, account)
  if (profile?.reachable !== false || !isKeptCopy(queryClient, account.queryKey)) return undefined
  const query = queryClient.getQueryCache().find({ queryKey, exact: true })
  return query && store?.showKeptCopy(query)
}

/** Called at startup, before any query runs, with the host's own kept reads. */
export function installKeptQueries(queryClient: QueryClient, operations: readonly string[]): void {
  client = queryClient
  const defaults = queryClient.getDefaultOptions()
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, persister: recordedRead },
  })
  if (store) store.watchKeptQueries(queryClient)
  keepQueries(operations)
}

/**
 * Loads the store, once; called first thing by the signed-in layout (`/_authed`), before its
 * reads start. Resolves to null when it cannot load (reads then go to the server as usual).
 */
export function loadKeptQueries(): Promise<Store | null> {
  loading ??= import('./kept-store').then(
    (loaded) => {
      for (const [operations, options] of named.splice(0)) loaded.keepQueries(operations, options)
      if (client) loaded.watchKeptQueries(client)
      store = loaded
      return loaded
    },
    () => {
      loading = null
      return null
    },
  )
  return loading
}

/**
 * Keeps the reads of these operations (generated operation ids), at startup. `sameDay` names the
 * ones whose answer depends on today's date, `byDate` works it out again for another one. `complete` once every module has named its reads:
 * other reads stop looking for kept copies then.
 */
export function keepQueries(operations: readonly string[], options: KeepOptions = {}): void {
  if (store) store.keepQueries(operations, options)
  else named.push([operations, options])
}

/** Whether the query shows a kept copy the server has not answered for yet. */
export function isKeptCopy(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return store?.isKeptCopy(queryClient, queryKey) ?? false
}

/**
 * Called once the server has said who is signed in. The store becomes theirs: what another
 * account kept is deleted, and what this page showed of it starts over (the account itself
 * excepted, which the caller just read). Reads that arrived before the store was theirs (the
 * first visit after signing in) are kept now. Expired reads are dropped. Resolves to whether
 * another account's reads were replaced.
 */
export async function claimKeptQueries(userId: string, queryClient: QueryClient): Promise<boolean> {
  const loaded = await loadKeptQueries()
  return loaded ? loaded.claimKeptQueries(userId, queryClient) : false
}

/**
 * Deletes every kept read (on sign-out, or a session found gone), the owner first. Nothing more is
 * read or kept from the moment it is called. Resolves once deleted, or after `SHORT_WAIT_MS` in
 * all (the deletion goes on), at once when this visit already found IndexedDB not answering, so a
 * caller may wait for it; a later claim on this browser comes after it. With `keepFor`, what is kept stays when it already belongs to that account (another page
 * claimed it for them): for a page about to reload as them (`claimAccount`).
 */
export function forgetKeptQueries(keepFor?: string): Promise<void> {
  if (store) return store.forgetKeptQueries(keepFor)
  return loadKeptQueries().then((loaded) => loaded?.forgetKeptQueries(keepFor))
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
  const loaded = await loadKeptQueries()
  if (loaded) {
    await loaded.dropKeptQueries(queryClient, operations, matches)
    return
  }
  // Not a write: the caller waits for the queries to start over.
  // oxlint-disable-next-line semestra/refresh-without-waiting
  await Promise.all(operations.map((id) => queryClient.resetQueries({ queryKey: [{ _id: id }] })))
}

/**
 * What `keepValue` stored under `name`, for state that is not one query (the UI state, read in
 * batches). Undefined when nothing is kept, it is too old, or an older version wrote it, and
 * outside the signed-in layout (the store not loading).
 */
export async function readKeptValue<T>(name: string): Promise<T | undefined> {
  if (!loading) return undefined
  const loaded = await loading
  return loaded?.readKeptValue<T>(name)
}

/** Keeps `value` under `name` for the next visit (`readKeptValue`), in the signed-in layout. */
export function keepValue(name: string, value: unknown): void {
  if (store) store.keepValue(name, value)
  else void loading?.then((loaded) => loaded?.keepValue(name, value))
}
