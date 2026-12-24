import 'fake-indexeddb/auto'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test } from 'vitest'
import {
  claimKeptQueries,
  forgetKeptQueries,
  installKeptQueries,
  loadKeptQueries,
} from '@/app/kept-queries'
import { ModuleRegistry } from '@/app/registry'
import { localUiPref, prefetchUiPrefs } from '@/app/ui-pref'
import auth from '@/modules/auth/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { API, apiError, newQueryClient, server, user } from '@/test-utils'
import academics from '../manifest'
import { academicsHandlers, defaultWorld, program } from '../test-data'

afterEach(async () => {
  await forgetKeptQueries()
})

/** A visit to `/` on a browser that keeps things between visits. */
async function visit() {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, [])
  await loadKeptQueries()
  await claimKeptQueries(user.id, queryClient)
  return queryClient
}

test("a first run this browser remembers goes on while the account's UI state cannot be read", async () => {
  const world = { ...defaultWorld(), programs: [program()], terms: [], courses: [] }
  world.uiState = { 'onboarding.program_id': 'p1', 'onboarding.progress': { step: 'term' } }
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [] })),
    ...academicsHandlers(world),
  )
  await prefetchUiPrefs(await visit(), ['onboarding.'])
  // Written in the background: read back as the next visit would.
  await waitFor(async () =>
    expect(await localUiPref(await visit(), 'onboarding.program_id')).toEqual({ value: 'p1' }),
  )

  const e = apiError('common.internal', 500)
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json(e.body, { status: 500 })),
  )
  const queryClient = await visit()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <ModuleRegistry value={[auth, settings, academics]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  expect(await screen.findByRole('heading', { name: 'First term', level: 1 })).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/onboarding')
})
