import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { QueryClient } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import type { InvalidationTarget, RealtimeContribution, RealtimeUpdate } from './extensions'
import { HOST_REALTIME } from './host/realtime'
import { builtInModules, keptQueries } from './registry'

/**
 * What the app refreshes over SSE is written in one place per module (`realtimeInvalidations`,
 * `realtimeUpdates`, `keptQueries.dropOn`), against the events the API declares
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
 * Events no page shows anything of: what the server does on them is enough. Each says why; a new
 * event goes either into a module's `realtimeInvalidations` / `realtimeUpdates` or here.
 */
const NOTHING_TO_REFRESH: Record<string, string> = {
  'agent.proposals.created': 'the conversation streams its cards itself',
  'agent.routine.finished': 'a run also sends agent.routine.updated, which refetches',
  'core.job.finished': 'core.job.progress carries the same end of the job',
  'imports.session.committing': 'a commit always goes on to imports.session.committed',
  'plugins.purged': 'plugins.uninstalled refetches what the plugin showed',
}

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
  // Changed only by the user's own action in the same view, which refetches it.
  accountProfileGet: 'changed by the account sections, which write their answer into it',
  accountReauthStatus: 'changed by the re-authentication dialog, which writes its answer',
  accountPasskeyList: 'changed by the passkeys section, which refetches it',
  accountTokenList: 'changed by the connections section, which refetches it',
  agentMcpChangeList: "an MCP connection's recent changes, read when its dialog opens",
  agentPreferenceGet: "changed by Sem's settings sections, which write their answer",
  agentMemoryList:
    'changed by Sem in a conversation (which refetches it when it ends) or the memory section',
  portabilityExportList: 'changed by the export section, which refetches it while an export runs',
  portabilityImportGet: 'one uploaded backup, changed by the restore section that shows it',
  pomodoroSessionSummarize: 'sessions are recorded by the timer, which refetches it',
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

test('every event the API declares refreshes something, or says why it need not', () => {
  const reacted = new Set(contributions().flatMap(handled))
  const missing = [...EVENTS].filter((type) => !reacted.has(type) && !(type in NOTHING_TO_REFRESH))
  expect(missing).toEqual([])
  // An entry for an event that is handled after all, or no longer exists, goes.
  const stale = Object.keys(NOTHING_TO_REFRESH).filter(
    (type) => reacted.has(type) || !EVENTS.has(type),
  )
  expect(stale).toEqual([])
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
