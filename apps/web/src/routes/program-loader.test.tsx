import type { QueryClient } from '@tanstack/react-query'
import { http } from 'msw'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { HOST_KEPT_QUERIES } from '@/app/host/kept'
import { installKeptQueries, loadKeptQueries } from '@/app/kept-queries'
import { STORAGE_WAIT_MS } from '@/app/kept-store'
import { keptQueries } from '@/app/registry'
import { API, newQueryClient, server } from '@/test-utils'
import { Route } from './_authed.p.$programId'

// A browser whose IndexedDB never answers (as Safari's sometimes does on its first open): every
// kept read waits on it until the store gives up (`STORAGE_WAIT_MS`). Set before the store loads,
// which opens it on first use.
vi.stubGlobal('indexedDB', { open: () => ({}), deleteDatabase: () => ({}) })

beforeAll(() => server.listen())
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The Program route's loader for `/p/p1/today`, once the store has loaded. */
async function startLoader(): Promise<{ loaded: Promise<unknown> }> {
  // Nor does the server: the loader waits for neither for good.
  server.use(http.all(`${API}/*`, () => new Promise<never>(() => {})))
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, [
    ...HOST_KEPT_QUERIES,
    ...keptQueries().flatMap(({ operations }) => operations),
  ])
  await loadKeptQueries()
  const loader = Route.options.loader as unknown as (context: {
    context: { queryClient: QueryClient }
    params: { programId: string }
    location: { pathname: string; search: object }
  }) => Promise<unknown>
  const loaded = loader({
    context: { queryClient },
    params: { programId: 'p1' },
    location: { pathname: '/p/p1/today', search: {} },
  })
  return { loaded }
}

test('the desktop shell waits for kept copies STORAGE_WAIT_MS at most', async () => {
  vi.useFakeTimers()
  const { loaded } = await startLoader()
  await vi.advanceTimersByTimeAsync(STORAGE_WAIT_MS)
  // Settles once the shell's code is in: the kept copies never come.
  await expect(loaded).resolves.toBeUndefined()
})

test('the phone shell does not wait for kept copies', async () => {
  vi.useFakeTimers()
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as MediaQueryList)
  const { loaded } = await startLoader()
  // Settles with no time passing.
  await expect(loaded).resolves.toBeUndefined()
})
