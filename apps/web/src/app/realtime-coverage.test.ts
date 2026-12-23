import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { type Query, QueryClient, type QueryFilters, type QueryKey } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import type { InvalidationTarget, RealtimeContribution, RealtimeUpdate } from './extensions'
import { HOST_REALTIME } from './host/realtime'
import { builtInModules, keptQueries } from './registry'

/**
 * What the app refreshes over SSE is written in one place per module (`realtimeInvalidations`,
 * `realtimeUpdates`, `keptQueries.dropOn`), against the events the API pushes
 * (`packages/api-client/events.json`, from `events.declare`). These tests keep the two sides
 * together, so a new event or a new read cannot be forgotten (M00 §4.7).
 */

const ROOT = path.resolve(import.meta.dirname, '../../../..')
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')

const EVENTS = new Set(
  (JSON.parse(read('packages/api-client/events.json')) as { events: string[] }).events,
)

type Spec = { paths: Record<string, Record<string, { operationId?: string }>> }
const camel = (id: string) => id.replace(/[._-](\w)/g, (_, c: string) => c.toUpperCase())
const READS = new Set(
  Object.values((JSON.parse(read('packages/api-client/openapi.json')) as Spec).paths).flatMap(
    (ops) => (ops.get?.operationId ? [camel(ops.get.operationId)] : []),
  ),
)

/**
 * Reads whose data no event changes, or that refetch on their own terms; each says why. A new
 * read goes either into some event's targets or here.
 */
const NOT_EVENT_DRIVEN: Record<string, string> = {
  // Fixed for a running server, or computed from the request alone.
  authConfig: 'the server configuration',
  settingsSchemaList: 'the settings schemas, fixed for a running server',
  gradingScaleListPresets: 'built-in presets',
  lmsProviderList: 'built-in providers',
  agentPresetList: 'built-in routine presets',
  accountAuthorizationGet: 'one OAuth consent request, read once on its page',
  filesContent: "a file's bytes never change under the same id",
  // Searches typed by the user: each query string is a new read.
  gradingAssessmentFind: 'a search, run as the user types',
  tasksItemFind: 'a search, run as the user types',
  // Read when a dialog or section opens; a change made elsewhere shows the next time it opens.
  accountReauthStatus: 'read when a sensitive action asks to confirm the password again',
  accountTokenList: 'read when the connections section opens; its own changes refetch it',
  agentMcpChangeList: "read when a connection's recent changes dialog opens",
  portabilityExportList: 'read when the export section opens; polled while an export runs',
  portabilityImportGet: 'one uploaded backup, read while the restore section shows it',
  pomodoroSessionSummarize: 'read when the card mounts; its own timer refetches it',
  // Changes with every call, upload or tick: read when shown, or polled.
  aiUsageSummarize: 'grows with every model call; read when the usage section opens',
  filesOutdatedCount: 'polled while files are being re-embedded',
  coreStorageGet: 'grows with every write; read when the storage section opens',
  filesUsageBreakdown: 'read each time the storage section opens',
  portabilityDataCountGet: 'read each time the storage section opens',
}

function contributions(): RealtimeContribution[] {
  return [...HOST_REALTIME, ...builtInModules]
}

const handled = (module: RealtimeContribution) => [
  ...Object.keys(module.realtimeInvalidations ?? {}),
  ...Object.keys(module.realtimeUpdates ?? {}),
]

test('every event a module reacts to is one the API declares', () => {
  const unknown = contributions().flatMap((module) =>
    handled(module)
      .filter((type) => !EVENTS.has(type))
      .map((type) => `${module.id}: ${type}`),
  )
  const dropOn = keptQueries(builtInModules)
    .flatMap((kept) => Object.keys(kept.dropOn ?? {}))
    .filter((type) => !EVENTS.has(type))
  expect([...unknown, ...dropOn]).toEqual([])
})

/**
 * The API pushes only events some page reads: one that only the server's subscribers act on is
 * declared `browser=False` (`events.declare`), with the reason beside it, and is not sent.
 */
test('every event the API pushes refreshes something', () => {
  const reacted = new Set([
    ...contributions().flatMap(handled),
    ...keptQueries(builtInModules).flatMap((kept) => Object.keys(kept.dropOn ?? {})),
  ])
  expect([...EVENTS].filter((type) => !reacted.has(type))).toEqual([])
})

/** The operation ids a function's code names. */
const named = (fn: InvalidationTarget | RealtimeUpdate) =>
  [...fn.toString().matchAll(/['"]([a-z][A-Za-z]+)['"]/g)]
    .map((match) => match[1] ?? '')
    .filter((id) => READS.has(id))

/** Operation ids a target can name: what it returns for a few payloads, and what its code names. */
function operationsOf(target: InvalidationTarget): string[] {
  if (typeof target === 'string') return [target]
  const anything = new Proxy({}, { get: () => 'x' }) as Record<string, unknown>
  const returned = [{}, anything].flatMap((data) => {
    const out = target(data, new QueryClient())
    return Array.isArray(out)
      ? out.map((item: unknown) =>
          // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
          typeof item === 'string' ? item : (item as { _id: string })._id,
        )
      : []
  })
  return [...named(target), ...returned].filter((id) => READS.has(id))
}

/** Every generated read the app's code calls (`xOptions`, `xQueryKey`, `{ _id: 'x' }`). */
function readsUsed(): Map<string, string> {
  const used = new Map<string, string>()
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name)
      if (statSync(file).isDirectory()) {
        if (name !== 'ui' && name !== 'paraglide' && !name.startsWith('_template')) walk(file)
        continue
      }
      if (!/\.tsx?$/.test(name) || /\.test\.tsx?$|test-|\.gen\.ts$/.test(name)) continue
      const text = readFileSync(file, 'utf8')
      const pattern =
        /\b([a-z][A-Za-z]+?)(?:Options|QueryKey|InfiniteOptions)\(|_id: '([a-z][A-Za-z]+)'/g
      for (const match of text.matchAll(pattern)) {
        const id = match[1] ?? match[2] ?? ''
        if (READS.has(id) && !used.has(id)) used.set(id, path.relative(ROOT, file))
      }
    }
  }
  walk(path.resolve(import.meta.dirname, '..'))
  return used
}

test('every read the app makes is refreshed by some event, or says why it need not', () => {
  const refreshed = new Set(
    contributions().flatMap((module) => [
      ...Object.values(module.realtimeInvalidations ?? {})
        .flat()
        .flatMap(operationsOf),
      ...Object.values(module.realtimeUpdates ?? {}).flatMap(named),
    ]),
  )
  const used = readsUsed()
  const missing = [...used]
    .filter(([id]) => !refreshed.has(id) && !(id in NOT_EVENT_DRIVEN))
    .map(([id, file]) => `${id} (${file})`)
  expect(missing).toEqual([])
  const stale = Object.keys(NOT_EVENT_DRIVEN).filter((id) => refreshed.has(id) || !used.has(id))
  expect(stale).toEqual([])
})

/**
 * For each `realtimeUpdates` entry: an event, and cached queries the entry looks at but must
 * leave as they were (a list without the event's row, a row newer than the event's snapshot).
 */
const UNCHANGED: Record<string, { data: Record<string, unknown>; cached: [QueryKey, unknown][] }> =
  {
    'core.job.progress': {
      data: { job_id: 'j1', kind: 'files.process', listed: false, status: 'running', progress: 40 },
      cached: [[[{ _id: 'coreJobList' }], { items: [{ id: 'j2' }], next_cursor: null }]],
    },
    'files.document.status': {
      data: { item: { id: 'f1', course_id: 'c1', updated_at: '2026-12-01T00:00:00Z' } },
      cached: [
        [[{ _id: 'filesItemList', path: { course_id: 'c1' } }], { items: [{ id: 'f2' }] }],
        [[{ _id: 'filesItemListPinned' }], { items: [] }],
        [
          [{ _id: 'filesItemGet', path: { item_id: 'f1' } }],
          { id: 'f1', course_id: 'c1', updated_at: '2026-12-02T00:00:00Z' },
        ],
      ],
    },
    // Shown by the desktop app (nothing in a browser); it writes to no query.
    'notifications.message': { data: {}, cached: [] },
  }

/**
 * An updater returns `undefined` for a query it does not change: TanStack writes anything else,
 * and the same data written back counts as a new answer, so a query an earlier event made stale
 * would look freshly fetched and never be refetched (M00 §4.7).
 */
test('every realtime update leaves a query it does not change untouched', () => {
  const updates = contributions().flatMap((module) => Object.entries(module.realtimeUpdates ?? {}))
  expect(updates.map(([type]) => type).toSorted()).toEqual(Object.keys(UNCHANGED).toSorted())
  for (const [type, update] of updates) {
    const { data, cached } = UNCHANGED[type] ?? { data: {}, cached: [] }
    const queryClient = new QueryClient()
    for (const [key, value] of cached) queryClient.setQueryData(key, value)
    void queryClient.invalidateQueries()
    const before = cached.map(([key]) => queryClient.getQueryState(key))
    const looked = new Set<Query>()
    const look = (filters: QueryFilters) => {
      for (const query of queryClient.getQueryCache().findAll(filters)) looked.add(query)
    }
    const setQueriesData = queryClient.setQueriesData.bind(queryClient)
    const setQueryData = queryClient.setQueryData.bind(queryClient)
    queryClient.setQueriesData = ((filters: QueryFilters, ...rest: [never, never?]) => {
      look(filters)
      return setQueriesData(filters, ...rest)
    }) as typeof queryClient.setQueriesData
    queryClient.setQueryData = ((queryKey: QueryKey, ...rest: [never, never?]) => {
      look({ queryKey, exact: true })
      return setQueryData(queryKey, ...rest)
    }) as typeof queryClient.setQueryData

    update(data, queryClient)
    for (const [index, [key]] of cached.entries()) {
      const query = queryClient.getQueryCache().find({ queryKey: key, exact: true })
      expect(query && looked.has(query), `${type} looks at ${JSON.stringify(key)}`).toBe(true)
      expect(queryClient.getQueryState(key), `${type} leaves ${JSON.stringify(key)}`).toBe(
        before[index],
      )
    }
  }
})
