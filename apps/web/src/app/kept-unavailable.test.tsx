import type { UserOut } from '@semestra/api-client'
import { academicsProgramListOptions } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'
import { HOST_KEPT_QUERIES } from '@/app/host/kept'
import { currentQueryData, installKeptQueries, loadKeptQueries } from '@/app/kept-queries'
import { SHORT_WAIT_MS } from '@/lib/short-wait'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { AuthProvider } from '@/modules/auth/AuthProvider'
import { LoginFlow } from '@/modules/auth/components/LoginFlow'
import { useAuth } from '@/modules/auth/useAuth'
import { Route as AuthedRoute } from '@/routes/_authed'
import { API, newQueryClient, renderWithRouter, server, user } from '@/test-utils'

// A browser whose IndexedDB never answers (as Safari's sometimes does on its first open). The
// visit goes on without kept reads once reading who owns them, or claiming them, has taken
// `SHORT_WAIT_MS`: nothing waits on IndexedDB for longer than that. The clock is a fake one
// moved past the wait, so these take no real second each.
vi.stubGlobal('indexedDB', { open: () => ({}), deleteDatabase: () => ({}) })

afterEach(() => {
  vi.useRealTimers()
})

/** One opening of the app, as `main.tsx` and the signed-in layout start it. */
async function open(): Promise<QueryClient> {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, HOST_KEPT_QUERIES)
  await loadKeptQueries()
  return queryClient
}

/** Moves the fake clock past the wait on IndexedDB, until `check` passes. */
const pastTheWait = (check: () => void) =>
  vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(SHORT_WAIT_MS)
    check()
  })

test('the signed-in layout opens', async () => {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(defaultWorld()),
  )
  vi.useFakeTimers()
  const queryClient = await open()
  const loader = AuthedRoute.options.loader as unknown as (context: {
    context: { queryClient: QueryClient }
    location: { href: string }
  }) => Promise<unknown>
  let opened = false
  void loader({ context: { queryClient }, location: { href: '/' } }).then(() => (opened = true))
  await pastTheWait(() => expect(opened).toBe(true))
})

test('where the app opens is asked at once, and once', async () => {
  let reads = 0
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/programs`, () => {
      reads += 1
      return HttpResponse.json({ items: [] })
    }),
  )
  vi.useFakeTimers()
  const queryClient = await open()
  let answer: unknown
  void currentQueryData(queryClient, academicsProgramListOptions()).then((a) => (answer = a))
  // Well before the wait on IndexedDB is over.
  await vi.advanceTimersByTimeAsync(SHORT_WAIT_MS / 4)
  await vi.waitFor(() => expect(answer).toEqual({ items: [] }), { interval: 0 })
  await pastTheWait(() => expect(queryClient.isFetching()).toBe(0))
  expect(reads).toBe(1)
})

function SignOut() {
  const { user: signedIn, signOut } = useAuth()
  return signedIn ? <button onClick={() => void signOut()}>Sign out</button> : null
}

test('signing out leaves', async () => {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.post(`${API}/auth/logout`, () => HttpResponse.json({ ok: true })),
  )
  vi.useFakeTimers()
  const { router } = renderWithRouter(
    <AuthProvider>
      <SignOut />
    </AuthProvider>,
    await open(),
  )
  await pastTheWait(() => screen.getByRole('button', { name: 'Sign out' }))
  vi.useRealTimers()
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
})

test('signing in goes on', async () => {
  const other: UserOut = { ...user, id: 'u2' }
  server.use(
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.post(`${API}/auth/password/login`, () =>
      HttpResponse.json({ status: 'signed_in', user: other }),
    ),
  )
  const onSignedIn = vi.fn<(user: UserOut) => void>()
  renderWithRouter(<LoginFlow onSignedIn={onSignedIn} />, await open())
  await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a password' }))
  await userEvent.type(await screen.findByLabelText('Email'), 'bob@example.com')
  await userEvent.type(screen.getByLabelText('Password'), 'hunter2hunter2')
  // Typing above on the real clock; the sign-in and what it waits for on the fake one.
  vi.useFakeTimers()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await pastTheWait(() => expect(onSignedIn).toHaveBeenCalledWith(other))
})
