import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'

// `semestra/refresh-without-waiting` (scripts/oxlint-plugin.mjs, M00 §4.7): a write's refetch is
// started, never waited for. Run on a sample of each shape it stops and each it lets through.

const web = path.resolve(import.meta.dirname, '../..')
const oxlint = path.resolve(web, '../../node_modules/.bin/oxlint')
const dir = mkdtempSync(path.join(tmpdir(), 'refresh-guard-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const SAMPLE = `
declare const queryClient: { invalidateQueries(f?: unknown): Promise<void>; refetchQueries(f?: unknown): Promise<void> }
declare const query: { refetch(): Promise<void> }
declare function invalidateTasks(q: unknown): void
declare function refreshed(q: unknown, f: unknown): Promise<void>
declare function save(): Promise<void>
declare function useMutation(o: unknown): void
const refresh = () => invalidateTasks(queryClient)
function done() { void queryClient.invalidateQueries(); refresh() }
const saveThenRefresh = async () => { await save(); refresh() }
const settle = () => { refresh(); return refreshed(queryClient, {}) }

export const stopped = [
  useMutation({ onSuccess: async () => { await invalidateTasks(queryClient) } }), // awaited helper
  useMutation({ onSuccess: () => { return invalidateTasks(queryClient) } }), // returned helper
  useMutation({ onSettled: () => queryClient.invalidateQueries() }), // the client's promise
  useMutation({ onSuccess: () => Promise.all([queryClient.refetchQueries()]) }), // inside Promise.all
  async () => { await Promise.all([invalidateTasks(queryClient)]) },
  async () => { await refresh() }, // a wrapper of this file that only starts a refetch
  async () => { await done() }, // the same, through another wrapper
  async () => { await query.refetch() }, // a query's own refetch
]

export const allowed = [
  useMutation({ onSuccess: () => invalidateTasks(queryClient) }), // the helper returns void
  useMutation({ onSuccess: () => { void queryClient.invalidateQueries() } }),
  async () => { await refreshed(queryClient, {}) }, // the one named way to wait
  async () => { const later = async () => { await Promise.resolve() }; void invalidateTasks(queryClient); await later() },
  async () => { await saveThenRefresh() }, // it saves first: awaiting it means something
  async () => { await settle() }, // it waits with refreshed
  useMutation({ onSuccess: () => refresh() }),
]
`

function lint(filename: string): string[] {
  writeFileSync(
    path.join(dir, '.oxlintrc.json'),
    JSON.stringify({
      jsPlugins: [path.join(web, 'scripts/oxlint-plugin.mjs')],
      rules: { 'semestra/refresh-without-waiting': 'error' },
    }),
  )
  writeFileSync(path.join(dir, filename), SAMPLE)
  const run = spawnSync(
    oxlint,
    ['-c', path.join(dir, '.oxlintrc.json'), '--format', 'unix', filename],
    {
      cwd: dir,
      encoding: 'utf8',
    },
  )
  return run.stdout
    .split('\n')
    .filter((line) => line.includes('refresh-without-waiting'))
    .map((line) => line.split(':')[1] ?? '')
}

test('a refetch awaited or returned from a write is stopped, a started one is not', () => {
  // One report per stopped line (lines 14–21 of the sample), none for the allowed ones.
  expect(lint('sample.ts')).toEqual(['14', '15', '16', '17', '18', '19', '20', '21'])
})

test('tests may wait for refetches', () => {
  expect(lint('sample.test.ts')).toEqual([])
})
