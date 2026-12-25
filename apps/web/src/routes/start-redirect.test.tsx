import 'fake-indexeddb/auto'
import {
  academicsTermListOptions,
  accountProfileGetQueryKey,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { waitFor } from '@testing-library/react'
import { createStore, keys } from 'idb-keyval'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'
import { HOST_KEPT_QUERIES } from '@/app/host/kept'
import {
  claimKeptQueries,
  forgetKeptQueries,
  installKeptQueries,
  isKeptCopy,
  keepQueries,
  loadKeptQueries,
} from '@/app/kept-queries'
import academics from '@/modules/academics/manifest'
import { academicsHandlers, defaultWorld, program, term } from '@/modules/academics/test-data'
import { API, newQueryClient, server, user } from '@/test-utils'
import { prefetchUiPrefs } from '@/app/ui-pref'
import { startPagePath } from '@/modules/academics/start-page'
import { Route } from './_authed.index'
import { Route as OnboardingRoute } from './_authed.onboarding'

// `/` decides where to go by the server's answers, never by what the browser kept of them from
// the last visit (`app/kept-queries.ts`): a Program deleted or switched elsewhere meanwhile. Only
// an account no other device or program reaches opens by the kept copies.

afterEach(async () => {
  await forgetKeptQueries()
})

const KEPT = [
  ...HOST_KEPT_QUERIES,
  'academicsProgramList',
  'academicsProgramGet',
  'academicsTermList',
]

/** One opening of the app, as `main.tsx` and the signed-in layout start it. */
async function open(): Promise<QueryClient> {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, KEPT)
  await loadKeptQueries()
  await claimKeptQueries('u1', queryClient)
  return queryClient
}

/** Where `/` sends the browser. */
async function start(queryClient: QueryClient): Promise<string> {
  const beforeLoad = Route.options.beforeLoad as unknown as (context: {
    context: { queryClient: QueryClient }
    location: { href: string; searchStr: string; hash: string }
  }) => Promise<unknown>
  try {
    await beforeLoad({ context: { queryClient }, location: { href: '/', searchStr: '', hash: '' } })
  } catch (thrown) {
    return (thrown as { options: { href: string } }).options.href
  }
  throw new Error('`/` did not redirect')
}

/** Once the server has answered for every kept copy shown (the account read again, say). */
async function settled(queryClient: QueryClient) {
  await waitFor(() => {
    expect(isKeptCopy(queryClient, accountProfileGetQueryKey())).toBe(false)
    expect(queryClient.isFetching()).toBe(0)
  })
}

/** `/` on the next visit, once its reads have settled. */
async function startAgain(): Promise<string> {
  const queryClient = await open()
  const to = await start(queryClient)
  await settled(queryClient)
  return to
}

/** The last visit: Programs p1 and p2, p1 the one last opened. */
async function lastVisit(account = user) {
  const world = defaultWorld()
  world.programs = [program({ id: 'p1' }), program({ id: 'p2', name: 'Minor' })]
  world.activeProgramId = 'p1'
  serve(world, account)
  const queryClient = await open()
  await prefetchUiPrefs(queryClient, ['onboarding.'])
  expect(await start(queryClient)).toBe('/p/p1')
  await keptFor(queryClient, 'academicsProgramList')
  return world
}

/** Once a read of `operation` is kept for the next visit, and the reads have settled. */
async function keptFor(queryClient: QueryClient, operation: string) {
  await waitFor(async () => {
    const all = await keys(createStore('semestra-kept-queries', 'queries'))
    expect(all.some((key) => String(key).includes(operation))).toBe(true)
  })
  await settled(queryClient)
}

/** Answers as `world` says from now on. */
function serve(world: ReturnType<typeof defaultWorld>, account = user) {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(account)),
    ...academicsHandlers(world),
  )
}

test('does not open a Program deleted elsewhere since the last visit', async () => {
  const world = await lastVisit()
  world.programs = [program({ id: 'p2', name: 'Minor' })]
  world.activeProgramId = null
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(world),
  )
  expect(await startAgain()).toBe('/p/p2')
})

test('opens onboarding once every Program is gone', async () => {
  const world = await lastVisit()
  world.programs = []
  world.activeProgramId = null
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(world),
  )
  expect(await startAgain()).toBe('/onboarding')
})

test('opens the Program last opened on another device', async () => {
  const world = await lastVisit()
  world.activeProgramId = 'p2'
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(world),
  )
  expect(await startAgain()).toBe('/p/p2')
})

test('onboarding does not send back to `/` for Programs kept from the last visit', async () => {
  const world = await lastVisit()
  world.programs = []
  world.activeProgramId = null
  serve(world)
  const queryClient = await open()
  const beforeLoad = OnboardingRoute.options.beforeLoad as unknown as (context: {
    context: { queryClient: QueryClient }
    location: { href: string }
  }) => Promise<unknown>
  await expect(
    beforeLoad({ context: { queryClient }, location: { href: '/onboarding' } }),
  ).resolves.toBeUndefined()
  await settled(queryClient)
})

test('the last page is not opened in a term deleted since the last visit', async () => {
  const world = defaultWorld()
  world.uiState = { 'academics.last_page.p1': '/p/p1/t/t1/calendar' }
  serve(world)
  const first = await open()
  expect(await startPagePath(first, 'p1', 'last')).toBe('/p/p1/t/t1/calendar')
  await keptFor(first, 'academicsTermList')

  world.terms = world.terms.filter((t) => t.id !== 't1')
  serve(world)
  const queryClient = await open()
  expect(await startPagePath(queryClient, 'p1', 'last')).toBe('/p/p1/today')
  await settled(queryClient)
})

test('the start page goes by the UI state kept from the last visit, without waiting for it again', async () => {
  const world = defaultWorld()
  world.uiState = {
    'academics.last_page.p1': '/p/p1/t/t1/calendar',
    'academics.viewing_term.p1': 't1',
  }
  serve(world)
  const first = await open()
  await prefetchUiPrefs(first, ['academics.'])
  await waitFor(async () => {
    const all = await keys(createStore('semestra-kept-queries', 'queries'))
    expect(all).toContain('value-ui-state')
  })

  // The UI state is slow to answer this time; where it points is still checked with the server.
  serve(world)
  server.use(http.post(`${API}/me/ui-state\\:get`, () => new Promise<never>(() => {})))
  const queryClient = await open()
  void prefetchUiPrefs(queryClient, ['academics.'])
  expect(await startPagePath(queryClient, 'p1', 'last')).toBe('/p/p1/t/t1/calendar')
  expect(await startPagePath(queryClient, 'p1', 'grades')).toBe('/p/p1/t/t1/grades')
})

/** An account kept on this computer: only this app reaches its server, which starts with it. */
const own = { ...user, signs_in: false, reachable: false }

/** Holds every request until the returned function is called: the server is still starting. */
function starting() {
  let answer = () => {}
  const started = new Promise<void>((resolve) => (answer = resolve))
  server.use(
    http.all(`${API}/*`, async () => {
      await started
    }),
  )
  return answer
}

test('an account only this app reaches opens where it was, before its server answers', async () => {
  const world = await lastVisit(own)
  serve(world, own)
  const started = starting()
  const queryClient = await open()
  expect(await start(queryClient)).toBe('/p/p1')
  started()
  await settled(queryClient)
})

test('such an account opened for the first time waits for its server', async () => {
  serve(defaultWorld(), own)
  const started = starting()
  const queryClient = await open()
  const to = start(queryClient)
  started()
  expect(await to).toBe('/p/p1')
  await settled(queryClient)
})

test('such an account goes by its server once that has answered', async () => {
  const world = await lastVisit(own)
  world.programs = [program({ id: 'p2', name: 'Minor' })]
  world.activeProgramId = null
  serve(world, own)
  const started = starting()
  const queryClient = await open()
  expect(await start(queryClient)).toBe('/p/p1')
  started()
  await settled(queryClient)
  // What `useLeaveDeletedScope` does once p1 is found gone.
  expect(await start(queryClient)).toBe('/p/p2')
})

test('such an account opens in its term on a later day too, before its server answers', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    // A Sunday, the day before t2 begins: t1 runs.
    vi.setSystemTime(new Date('2026-01-04T17:00:00Z'))
    const world = defaultWorld()
    world.uiState = { 'academics.last_page.p1': '/p/p1/t/t2/calendar' }
    world.terms = [
      term({ id: 't1', start_date: '2025-09-01', end_date: '2026-01-04', is_current: true }),
      term({ id: 't2', start_date: '2026-01-05', end_date: '2026-04-30' }),
      term({ id: 't3', start_date: '2026-09-01', end_date: '2026-12-20' }),
    ]
    serve(world, own)
    keepQueries([], { byDate: academics.keptQueries?.byDate, complete: true })
    const first = await open()
    await prefetchUiPrefs(first, ['academics.', 'onboarding.'])
    await start(first)
    expect(await startPagePath(first, 'p1', 'grades')).toBe('/p/p1/t/t1/grades')
    await keptFor(first, 'academicsProgramGet')
    await keptFor(first, 'academicsTermList')

    vi.setSystemTime(new Date('2026-01-05T17:00:00Z'))
    const started = starting()
    const queryClient = await open()
    void prefetchUiPrefs(queryClient, ['academics.', 'onboarding.'])
    expect(await start(queryClient)).toBe('/p/p1')
    expect(await startPagePath(queryClient, 'p1', 'last')).toBe('/p/p1/t/t2/calendar')
    // The term that has begun since, not the next one to start.
    expect(await startPagePath(queryClient, 'p1', 'grades')).toBe('/p/p1/t/t2/grades')
    const terms = queryClient.getQueryData(
      academicsTermListOptions({ path: { program_id: 'p1' } }).queryKey,
    )
    expect(terms?.items.filter((t) => t.is_current).map((t) => t.id)).toEqual(['t2'])
    started()
    await settled(queryClient)
  } finally {
    vi.useRealTimers()
  }
})
