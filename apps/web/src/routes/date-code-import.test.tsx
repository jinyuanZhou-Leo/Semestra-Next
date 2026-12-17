import type { QueryClient } from '@tanstack/react-query'
import {
  accountProfileGetOptions,
  settingsPreferenceGetOptions,
} from '@semestra/api-client/react-query'
import { http } from 'msw'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { HOST_KEPT_QUERIES } from '@/app/host/kept'
import { installKeptQueries, loadKeptQueries } from '@/app/kept-queries'
import { STORAGE_WAIT_MS } from '@/app/kept-store'
import { keptQueries } from '@/app/registry'
import { reloadOnceIfMissing } from '@/app/reload-once'
import { API, newQueryClient, server, user } from '@/test-utils'
import { Route as ProgramRoute } from './_authed.p.$programId'
import { Route as StartRoute } from './_authed.p.$programId.index'

// The date code these routes import on use (kept off the sign-in page) fails to load: a chunk
// gone after a deploy, or no network. jsdom cannot fail a real chunk, and Vitest wraps a failing
// mock in its own error, so whether an error is a missing chunk is decided here; telling one
// apart is `reload-once.test.ts`'s.
// The registry imports this code too; only the routes' later imports of it fail.
vi.doMock('@/modules/academics/viewing-term', () => {
  throw new Error('offline')
})
vi.doMock('@/modules/academics/start-page', () => {
  throw new Error('offline')
})
vi.mock('@/app/reload-once', () => ({
  reloadOnceIfMissing: vi.fn<(error: unknown) => boolean>(() => false),
}))

vi.stubGlobal('indexedDB', { open: () => ({}), deleteDatabase: () => ({}) })

beforeAll(() => server.listen())
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.mocked(reloadOnceIfMissing).mockReset().mockReturnValue(false)
})

type Hook = (context: {
  context: { queryClient: QueryClient }
  params: { programId: string }
  location: { pathname: string; href: string; search: object; searchStr: string; hash: string }
}) => Promise<unknown>

const location = { pathname: '/p/p1', href: '/p/p1', search: {}, searchStr: '', hash: '' }

/** Settles (resolved or rejected) or stays pending, without waiting on it for good. */
async function outcome(promise: Promise<unknown>) {
  const settled = promise.then(
    () => 'resolved',
    () => 'rejected',
  )
  return Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 50, 'pending'))])
}

test('the Program route opens with the sidebar loading itself when its term code fails to load', async () => {
  vi.useFakeTimers()
  // Kept copies and answers that never come (as in `program-loader.test.tsx`).
  server.use(http.all(`${API}/*`, () => new Promise<never>(() => {})))
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, [
    ...HOST_KEPT_QUERIES,
    ...keptQueries().flatMap(({ operations }) => operations),
  ])
  await loadKeptQueries()
  const loader = ProgramRoute.options.loader as unknown as Hook
  const loaded = loader({ context: { queryClient }, params: { programId: 'p1' }, location })
  await vi.advanceTimersByTimeAsync(STORAGE_WAIT_MS)
  await expect(loaded).resolves.toBeUndefined()
  expect(reloadOnceIfMissing).toHaveBeenCalledOnce()
})

function startPage(queryClient = newQueryClient()) {
  queryClient.setQueryData(accountProfileGetOptions().queryKey, user)
  queryClient.setQueryData(settingsPreferenceGetOptions().queryKey, {} as never)
  const beforeLoad = StartRoute.options.beforeLoad as unknown as Hook
  return beforeLoad({ context: { queryClient }, params: { programId: 'p1' }, location })
}

test('a start-page chunk gone after a deploy reloads the page, the route waiting meanwhile', async () => {
  vi.mocked(reloadOnceIfMissing).mockReturnValue(true)
  expect(await outcome(startPage())).toBe('pending')
  expect(reloadOnceIfMissing).toHaveBeenCalledOnce()
})

test('any other failure to load the start page is the route error it was', async () => {
  // (Vitest's error for the failed mock, with the failure as its cause.)
  await expect(startPage()).rejects.toMatchObject({ cause: new Error('offline') })
  expect(reloadOnceIfMissing).toHaveBeenCalledOnce()
})
