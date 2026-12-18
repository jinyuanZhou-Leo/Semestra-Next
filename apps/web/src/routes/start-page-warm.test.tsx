import type { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, newQueryClient, server, user } from '@/test-utils'

// `/` loads the code of the page it sends to (`/p/<id>/`'s start page) while the server's answers
// are on their way, instead of after them: one round trip fewer before the sidebar shows.
const imported = vi.hoisted(() => ({ requested: false, fail: false }))
vi.mock('@/modules/academics/start-page', () => {
  imported.requested = true
  if (imported.fail) throw new Error('Failed to fetch dynamically imported module: start-page')
  return { startPagePath: () => Promise.resolve('/p/p1/today') }
})
vi.mock('@/app/reload-once', () => ({
  reloadOnceIfMissing: vi.fn<(error: unknown) => boolean>(() => false),
}))

// Each test loads the route afresh so the module mock above is evaluated again with that test's flags
// (the mock factory runs on first import only).
let Route: typeof import('./_authed.index').Route
let reloadOnceIfMissing: typeof import('@/app/reload-once').reloadOnceIfMissing
beforeEach(async () => {
  imported.requested = false
  imported.fail = false
  vi.resetModules()
  ;({ Route } = await import('./_authed.index'))
  ;({ reloadOnceIfMissing } = await import('@/app/reload-once'))
})

type Hook = (context: {
  context: { queryClient: QueryClient }
  location: { href: string; searchStr: string; hash: string }
}) => Promise<unknown>

function open(queryClient: QueryClient, searchStr = '') {
  const beforeLoad = Route.options.beforeLoad as unknown as Hook
  return beforeLoad({
    context: { queryClient },
    location: { href: '/', searchStr, hash: '' },
  }).then(
    () => undefined,
    (thrown: { options?: { href: string } }) => thrown.options?.href ?? thrown,
  )
}

test('a start page chunk that fails to load does not stop `/` from redirecting', async () => {
  imported.fail = true
  const world = defaultWorld()
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(world),
  )
  expect(await open(newQueryClient())).toBe('/p/p1')
  await vi.waitFor(() => expect(reloadOnceIfMissing).toHaveBeenCalled())
})

test('requests the start page code before the Programs answer arrives', async () => {
  const world = defaultWorld()
  let answer!: () => void
  const held = new Promise<void>((resolve) => (answer = resolve))
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/programs`, async () => {
      await held
      return HttpResponse.json({ items: world.programs })
    }),
    ...academicsHandlers(world),
  )
  const result = open(newQueryClient())
  await vi.waitFor(() => expect(imported.requested).toBe(true))
  answer()
  expect(await result).toBe('/p/p1')
})

test('the installed app launch mark does not ride along to the Program', async () => {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(defaultWorld()),
  )
  expect(await open(newQueryClient(), '?source=pwa')).toBe('/p/p1')
  expect(await open(newQueryClient(), '?source=pwa&settings=account%2Fprofile')).toBe(
    '/p/p1?settings=account%2Fprofile',
  )
})
