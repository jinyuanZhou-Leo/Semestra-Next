import { type JsonValue, settingsUiStateGetMany, settingsUiStateSet } from '@semestra/api-client'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { keepValue, readKeptValue } from './kept-queries'

/**
 * UI state that survives a reload and follows the user across devices, such as a table's sort
 * order or a collapsed panel (M00 §4.7, M11 §5.5). Stored in `settings_ui_state`; it is not a
 * setting and never appears on a settings page.
 *
 * Reads share the TanStack Query cache (one entry per key). Keys requested in the same tick are
 * fetched in a single request, and the prefixes modules declare (`uiPrefPrefixes`) are
 * prefetched when the signed-in layout loads. Writes update the cache at once and are sent 300 ms after the last change.
 * A read never undoes a change made here while it was out (`newerHere`, for every read path).
 *
 * What the prefetch returned is kept in the browser with the kept reads (`kept-queries.ts`), so a
 * page opened again does not wait for it (which term is viewed decides most of what a page
 * reads): the kept values show first, and the answer replaces them when it arrives. Kept values
 * are only for showing, so they do not count as loaded: `readUiPref` and the hook's `loaded` wait
 * for the server's answer, so whatever acts on a value (a dialog shown once, a draft to start
 * from, a timer that ends, a change computed from the current value) acts on what the server
 * says. Callers that only show the value (which list a page shows, the query keys it reads) say
 * so with `displayOnly` and take a kept value as loaded.
 */

const WRITE_DELAY_MS = 300
const MAX_KEYS_PER_REQUEST = 200

/** `kept`: from the browser's copy (`restore`), not yet answered by the server. */
type Entry = { found: boolean; value: unknown; kept?: true }

/** The prefetch's answer as kept for the next visit: every stored key under `prefixes`. */
type Kept = { prefixes: readonly string[]; items: Record<string, unknown> }

const KEPT = 'ui-state'

type Waiter = { resolve: (entry: Entry) => void; reject: (error: unknown) => void }

type Store = {
  /** Values changed locally and not yet saved: they win over whatever the server says. */
  pending: Map<string, unknown>
  timers: Map<string, ReturnType<typeof setTimeout>>
  /** How often each key was written here; tells a refresh that a newer change happened meanwhile. */
  writes: Map<string, number>
  /** The save in progress per key: the next one for the same key waits for it. */
  inflight: Map<string, Promise<void>>
  /** Reads queued for the next batch. */
  waiting: Map<string, Waiter[]>
  batchScheduled: boolean
  prefetch: Promise<void> | null
  prefetchedPrefixes: readonly string[]
  /** The prefetch's answer, settled when it arrived or failed (`answered` says which). */
  answer: Promise<unknown> | null
  answered: boolean
  /** The kept values, once read (`restore`). */
  restored: Promise<Kept | undefined> | null
  /** What the next visit will show: the last answer with this tab's changes since. */
  kept: Kept | null
}

const stores = new WeakMap<QueryClient, Store>()

function storeOf(queryClient: QueryClient): Store {
  let store = stores.get(queryClient)
  if (!store) {
    store = {
      pending: new Map(),
      timers: new Map(),
      writes: new Map(),
      inflight: new Map(),
      waiting: new Map(),
      batchScheduled: false,
      prefetch: null,
      prefetchedPrefixes: [],
      answer: null,
      answered: false,
      restored: null,
      kept: null,
    }
    stores.set(queryClient, store)
    // Prefetched or kept entries have no observer until a component reads them; without this
    // they would be collected after the default 5 minutes and a later read would take them for
    // unset.
    queryClient.setQueryDefaults(['ui-pref'], { gcTime: Infinity })
    window.addEventListener('pagehide', () => flushUiPrefs(queryClient))
  }
  return store
}

const queryKeyFor = (key: string) => ['ui-pref', key] as const

/**
 * A stored value as far as it is already loaded (a prefetched prefix, or a component that read
 * it), without asking the server: for a page's `prefetch`, which must not wait.
 */
export function cachedUiPref<T>(queryClient: QueryClient, key: string): T | undefined {
  const entry = queryClient.getQueryData<Entry>(queryKeyFor(key))
  return entry?.found ? (entry.value as T) : undefined
}

/** How often each of `keys` was written here so far, taken when a read goes out. */
function writesOf(store: Store, keys: Iterable<string>): Map<string, number> {
  return new Map([...keys].map((key) => [key, store.writes.get(key) ?? 0]))
}

/**
 * The one rule for every read's answer (a key's own read, the prefetch, a refresh): a change made
 * here while the request was out is newer than the answer, even if it has been saved since. Then
 * the answer is dropped and the value this tab shows stays; undefined when the answer applies.
 */
function newerHere(
  queryClient: QueryClient,
  key: string,
  writesBefore: ReadonlyMap<string, number>,
): Entry | undefined {
  const store = storeOf(queryClient)
  if (store.pending.has(key)) return { found: true, value: store.pending.get(key) }
  if ((store.writes.get(key) ?? 0) === (writesBefore.get(key) ?? 0)) return undefined
  return queryClient.getQueryData<Entry>(queryKeyFor(key))
}

async function sendBatch(queryClient: QueryClient) {
  const store = storeOf(queryClient)
  const batch = [...store.waiting]
  store.waiting.clear()
  store.batchScheduled = false
  for (let i = 0; i < batch.length; i += MAX_KEYS_PER_REQUEST) {
    const chunk = batch.slice(i, i + MAX_KEYS_PER_REQUEST)
    const keys = chunk.map(([key]) => key)
    const before = writesOf(store, keys)
    try {
      const { data } = await settingsUiStateGetMany({ body: { keys }, throwOnError: true })
      for (const [key, waiters] of chunk) {
        // The answer becomes the query's data, so a newer change here must be what it resolves to.
        const entry = newerHere(queryClient, key, before) ?? {
          found: key in data.items,
          value: data.items[key],
        }
        // A kept value this read replaces: the readers it was good enough for see the answer too.
        if (queryClient.getQueryData<Entry>(queryKeyFor(key))?.kept)
          queryClient.setQueryData<Entry>(queryKeyFor(key), entry)
        for (const w of waiters) w.resolve(entry)
      }
    } catch (error) {
      for (const [, waiters] of chunk) for (const w of waiters) w.reject(error)
    }
  }
}

const covers = (prefixes: readonly string[], key: string) =>
  prefixes.some((prefix) => key.startsWith(prefix))

/**
 * Puts the kept values into the cache, once per signed-in session; keys the cache already has
 * (an answer that came first, a change made here) stay. Keys under the kept prefixes that were
 * not kept count as unset until the answer says otherwise.
 */
function restore(queryClient: QueryClient): Promise<Kept | undefined> {
  const store = storeOf(queryClient)
  store.restored ??= readKeptValue<Kept>(KEPT).then((kept) => {
    // Too late: the answer came first.
    if (!kept || store.answered) return undefined
    for (const [key, value] of Object.entries(kept.items)) {
      if (store.pending.has(key) || queryClient.getQueryData(queryKeyFor(key))) continue
      queryClient.setQueryData<Entry>(queryKeyFor(key), { found: true, value, kept: true })
    }
    if (store.prefetchedPrefixes.length === 0) store.prefetchedPrefixes = kept.prefixes
    return kept
  })
  return store.restored
}

/** Records a value for the next visit, when it is under the kept prefixes. */
function remember(store: Store, key: string, entry: Entry) {
  if (!store.kept || !covers(store.kept.prefixes, key)) return
  const items = { ...store.kept.items }
  if (entry.found) items[key] = entry.value
  else delete items[key]
  store.kept = { prefixes: store.kept.prefixes, items }
  keepValue(KEPT, store.kept)
}

/** What is known of `key` without asking the server for it; undefined when nothing is. */
function known(queryClient: QueryClient, key: string, confirmed: boolean): Entry | undefined {
  const store = storeOf(queryClient)
  if (store.pending.has(key)) return { found: true, value: store.pending.get(key) }
  const cached = queryClient.getQueryData<Entry>(queryKeyFor(key))
  // (A kept value still there after the answer failed is asked for on its own.)
  if (cached && !(confirmed && cached.kept)) return cached
  // The prefetch listed every stored key under its prefixes: a key it did not return is unset.
  // Before its answer the kept copy says so.
  if (covers(store.prefetchedPrefixes, key)) {
    if (store.answered) return { found: false, value: undefined }
    if (!confirmed) return { found: false, value: undefined, kept: true }
  }
  return undefined
}

/** `confirmed`: what the server says, after the prefetch's answer (not a kept value). */
async function load(queryClient: QueryClient, key: string, confirmed = false): Promise<Entry> {
  const store = storeOf(queryClient)
  await store.prefetch
  await restore(queryClient)
  if (confirmed) await store.answer
  const entry = known(queryClient, key, confirmed)
  if (entry) return entry
  return new Promise<Entry>((resolve, reject) => {
    store.waiting.set(key, [...(store.waiting.get(key) ?? []), { resolve, reject }])
    // Everything requested during this tick goes out together.
    if (!store.batchScheduled) {
      store.batchScheduled = true
      setTimeout(() => void sendBatch(queryClient), 0)
    }
  })
}

/**
 * Fetch all keys under `prefixes` once per signed-in session; start it before the first screen
 * renders. Later calls (every navigation runs the layout's `beforeLoad`) return the same load.
 */
export function prefetchUiPrefs(
  queryClient: QueryClient,
  prefixes: readonly string[],
): Promise<void> {
  const store = storeOf(queryClient)
  if (store.prefetch) return store.prefetch
  // Every key may be under the prefixes, so take all writes so far.
  const before = new Map(store.writes)
  const answer = settingsUiStateGetMany({
    body: { prefixes: [...prefixes] },
    throwOnError: true,
  }).then(({ data }) => {
    const changed = (key: string) => newerHere(queryClient, key, before) !== undefined
    for (const [key, value] of Object.entries(data.items)) {
      if (!changed(key)) queryClient.setQueryData<Entry>(queryKeyFor(key), { found: true, value })
    }
    // Kept values the server no longer has (cleared on another device) go too.
    for (const [queryKey, entry] of queryClient.getQueriesData<Entry>({ queryKey: ['ui-pref'] })) {
      const key = queryKey[1] as string
      if (
        (entry?.found || entry?.kept) &&
        covers(prefixes, key) &&
        !(key in data.items) &&
        !changed(key)
      ) {
        queryClient.setQueryData<Entry>(queryKeyFor(key), { found: false, value: undefined })
      }
    }
    store.prefetchedPrefixes = prefixes
    store.answered = true
    store.kept = { prefixes, items: { ...data.items, ...Object.fromEntries(store.pending) } }
    keepValue(KEPT, store.kept)
  })
  let prefetch: Promise<void> | null = null
  store.answer = answer.catch(() => undefined)
  const settled = answer.then(
    () => true,
    () => {
      // Individual reads will try again, and so does the next navigation.
      if (store.prefetch === prefetch) store.prefetch = null
      return false
    },
  )
  prefetch = (async () => {
    const kept = await restore(queryClient)
    // Kept values for the same prefixes stand in until the answer comes.
    if (kept && prefixes.every((prefix) => kept.prefixes.includes(prefix))) return
    await settled
  })()
  store.prefetch = prefetch
  return prefetch
}

/**
 * Reads what was prefetched again, for a page that shows only now what was read long before (the
 * desktop app's spare window): other windows may have changed it. Resolves with the answer, and
 * also when it fails: the values stay as they were.
 */
export async function reloadUiPrefs(queryClient: QueryClient): Promise<void> {
  const store = storeOf(queryClient)
  if (store.answered) {
    store.prefetch = null
    void prefetchUiPrefs(queryClient, store.prefetchedPrefixes)
  }
  await store.answer
}

/**
 * Forgets what was prefetched, for the next user in this tab (sign-out). Call after clearing the
 * query cache and after `flushUiPrefs`.
 */
export function resetUiPrefs(queryClient: QueryClient) {
  // A client that never used UI state has nothing to forget.
  const store = stores.get(queryClient)
  if (!store) return
  store.prefetch = null
  store.prefetchedPrefixes = []
  store.answer = null
  store.answered = false
  store.restored = null
  store.kept = null
  store.writes.clear()
  // Normally empty (sign-out flushes first); not after deleting the account, which does not.
  for (const timer of store.timers.values()) clearTimeout(timer)
  store.timers.clear()
  store.pending.clear()
}

async function send(queryClient: QueryClient, key: string) {
  const store = storeOf(queryClient)
  if (!store.pending.has(key)) return
  const value = store.pending.get(key)
  try {
    await settingsUiStateSet({
      path: { key },
      body: { value: value as JsonValue },
      throwOnError: true,
    })
  } catch {
    // Not worth interrupting anyone for a sort order. The value stays in this tab's cache.
  } finally {
    if (store.pending.get(key) === value) store.pending.delete(key)
  }
}

/** Saves the key's pending value, after the save already in progress for it (if any). */
async function save(queryClient: QueryClient, key: string) {
  const store = storeOf(queryClient)
  clearTimeout(store.timers.get(key))
  store.timers.delete(key)
  // One request per key at a time, so the newest value is always the one the server ends with.
  const run = (store.inflight.get(key) ?? Promise.resolve()).then(() => send(queryClient, key))
  store.inflight.set(key, run)
  await run
  if (store.inflight.get(key) === run) store.inflight.delete(key)
}

/** Send every change that is still waiting for its delay (leaving the page, sign-out). */
export function flushUiPrefs(queryClient: QueryClient): Promise<void[]> {
  const store = storeOf(queryClient)
  return Promise.all([...store.pending.keys()].map((key) => save(queryClient, key)))
}

/**
 * Re-reads keys from the server, for state that other tabs or devices may have changed (a timer
 * shown in two tabs). A value this tab changed and has not saved yet is kept.
 */
export function refreshUiPrefs(queryClient: QueryClient, keys: readonly string[]): Promise<void> {
  // The cached value stays; the next focus tries again.
  return refetchUiPrefs(queryClient, keys).catch(() => undefined)
}

/** `refreshUiPrefs` for what must not go on with an old value: rejects when the read fails. */
export async function refetchUiPrefs(
  queryClient: QueryClient,
  keys: readonly string[],
): Promise<void> {
  const store = storeOf(queryClient)
  const stale = keys.filter((key) => !store.pending.has(key))
  if (stale.length === 0) return
  const before = writesOf(store, stale)
  const { data } = await settingsUiStateGetMany({ body: { keys: stale }, throwOnError: true })
  for (const key of stale) {
    if (newerHere(queryClient, key, before)) continue
    const found = key in data.items
    const entry = { found, value: found ? data.items[key] : undefined }
    queryClient.setQueryData<Entry>(queryKeyFor(key), entry)
    remember(store, key, entry)
  }
}

/**
 * Saves a value that something else depends on: resolves once the server has it, and rejects
 * (leaving the value as it was) when it could not be saved.
 */
export async function saveUiPref(
  queryClient: QueryClient,
  key: string,
  value: JsonValue,
): Promise<void> {
  const store = storeOf(queryClient)
  // After what is still on its way for the key, so that this value is the one that stays.
  await save(queryClient, key)
  await settingsUiStateSet({ path: { key }, body: { value }, throwOnError: true })
  store.writes.set(key, (store.writes.get(key) ?? 0) + 1)
  queryClient.setQueryData<Entry>(queryKeyFor(key), { found: true, value })
  remember(store, key, { found: true, value })
}

function write(queryClient: QueryClient, key: string, value: unknown) {
  const store = storeOf(queryClient)
  store.pending.set(key, value)
  store.writes.set(key, (store.writes.get(key) ?? 0) + 1)
  queryClient.setQueryData<Entry>(queryKeyFor(key), { found: true, value })
  remember(store, key, { found: true, value })
  clearTimeout(store.timers.get(key))
  store.timers.set(
    key,
    setTimeout(() => void save(queryClient, key), WRITE_DELAY_MS),
  )
}

/**
 * Changes a key that no mounted hook owns (state of another card, say): `change` gets the current
 * value (undefined when nothing is stored) and returns the new one, or undefined to leave it.
 */
export async function updateUiPref<T>(
  queryClient: QueryClient,
  key: string,
  change: (current: T | undefined) => T | undefined,
): Promise<void> {
  try {
    const entry = await load(queryClient, key, true)
    const next = change(entry.found ? (entry.value as T) : undefined)
    if (next !== undefined) write(queryClient, key, next)
  } catch {
    // The value could not be read; leave the key as it is.
  }
}

/**
 * The stored value of `key`, or undefined when nothing is stored: the server's (it waits for the
 * load). With `displayOnly` it may be the kept one (see above).
 */
export async function readUiPref<T>(
  queryClient: QueryClient,
  key: string,
  { displayOnly = false }: { displayOnly?: boolean } = {},
): Promise<T | undefined> {
  const entry = await load(queryClient, key, !displayOnly)
  return entry.found ? (entry.value as T) : undefined
}

/**
 * What this browser already has of `key` (the cache, or the copy kept from the last visit), never
 * waiting for the server: `{ value }`, whose value is undefined when nothing is stored, or
 * undefined when it has nothing (a first visit). For a route loader (see `localQueryData`).
 */
export async function localUiPref<T>(
  queryClient: QueryClient,
  key: string,
): Promise<{ value: T | undefined } | undefined> {
  await restore(queryClient)
  const entry = known(queryClient, key, false)
  return entry && { value: entry.found ? (entry.value as T) : undefined }
}

/**
 * `const [sort, setSort] = useUiPref('tasks.sort', 'due')`. Key naming: `<module>.<what>`,
 * plus `.<scopeId>` for per-scope state (pass `scope` to append it). The default is used while
 * loading and when nothing has been saved. The value may be the kept one at first (see above).
 * The third item says whether the server's value has been read, for what acts on the value. A key
 * that failed to load counts as read with the default, unless a value was kept for it: that one
 * stays unread until the server answers (the next navigation asks again), so nothing acts on a
 * kept value while offline. With `displayOnly` a kept value counts too, for what only shows it,
 * such as queries whose key depends on it (so they do not run once with the default). The setter
 * also takes a function of the current value (undefined when nothing is stored), for a value
 * several parts of a screen each change a field of.
 */
export function useUiPref<T>(
  key: string,
  defaultValue: T,
  options: { scope?: string; displayOnly?: boolean } = {},
): [T, (value: T | ((current: T | undefined) => T)) => void, boolean] {
  const queryClient = useQueryClient()
  const fullKey = options.scope ? `${key}.${options.scope}` : key
  const { data, isPending } = useQuery({
    queryKey: queryKeyFor(fullKey),
    queryFn: () => load(queryClient, fullKey),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
  const set = useCallback(
    (value: T | ((current: T | undefined) => T)) => {
      if (typeof value !== 'function') return write(queryClient, fullKey, value)
      const entry = known(queryClient, fullKey, false)
      const current = entry?.found ? (entry.value as T) : undefined
      write(queryClient, fullKey, (value as (current: T | undefined) => T)(current))
    },
    [queryClient, fullKey],
  )
  const loaded = !isPending && (options.displayOnly === true || !data?.kept)
  return [data?.found ? (data.value as T) : defaultValue, set, loaded]
}
