import 'fake-indexeddb/auto'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { waitFor } from '@testing-library/react'
import { createStore, keys } from 'idb-keyval'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { HOST_KEPT_QUERIES } from '@/app/host/kept'
import {
  claimKeptQueries,
  forgetKeptQueries,
  installKeptQueries,
  isKeptCopy,
  loadKeptQueries,
} from '@/app/kept-queries'
import { academicsHandlers, defaultWorld, program } from '@/modules/academics/test-data'
import { API, newQueryClient, server, user } from '@/test-utils'
import { Route } from './_authed.index'

// `/` decides where to go by the server's answers, never by what the browser kept of them from
// the last visit (`app/kept-queries.ts`): a Program deleted or switched elsewhere meanwhile.

beforeAll(() => server.listen())
afterEach(async () => {
  server.resetHandlers()
  await forgetKeptQueries()
})

const KEPT = [...HOST_KEPT_QUERIES, 'academicsProgramList']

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
async function lastVisit() {
  const world = defaultWorld()
  world.programs = [program({ id: 'p1' }), program({ id: 'p2', name: 'Minor' })]
  world.activeProgramId = 'p1'
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(world),
  )
  const queryClient = await open()
  expect(await start(queryClient)).toBe('/p/p1')
  // Kept for the next visit.
  await waitFor(async () => {
    const all = await keys(createStore('semestra-kept-queries', 'queries'))
    expect(all.some((key) => String(key).includes('academicsProgramList'))).toBe(true)
  })
  await settled(queryClient)
  return world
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
