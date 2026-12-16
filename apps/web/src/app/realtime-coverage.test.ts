import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { QueryClient } from '@tanstack/react-query'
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
