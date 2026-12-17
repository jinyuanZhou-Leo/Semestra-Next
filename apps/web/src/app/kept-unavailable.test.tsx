import type { UserOut } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { HOST_KEPT_QUERIES } from '@/app/host/kept'
import { installKeptQueries, loadKeptQueries } from '@/app/kept-queries'
import { STORAGE_WAIT_MS } from '@/app/kept-store'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { AuthProvider } from '@/modules/auth/AuthProvider'
import { LoginFlow } from '@/modules/auth/components/LoginFlow'
import { useAuth } from '@/modules/auth/useAuth'
import { Route as AuthedRoute } from '@/routes/_authed'
import { API, newQueryClient, renderWithRouter, server, user } from '@/test-utils'

// A browser whose IndexedDB never answers (as Safari's sometimes does on its first open). The
// visit goes on without kept reads once one call has taken `STORAGE_WAIT_MS`: nothing waits on
// IndexedDB for longer than that.
vi.stubGlobal('indexedDB', { open: () => ({}), deleteDatabase: () => ({}) })

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

/** One opening of the app, as `main.tsx` and the signed-in layout start it. */
async function open(): Promise<QueryClient> {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, HOST_KEPT_QUERIES)
  await loadKeptQueries()
  return queryClient
}

/** Waits a little longer than one call to IndexedDB may take. */
const PAST_THE_WAIT = { timeout: STORAGE_WAIT_MS + 2000 }

test('the signed-in layout opens', async () => {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(defaultWorld()),
  )
  const queryClient = await open()
  const loader = AuthedRoute.options.loader as unknown as (context: {
    context: { queryClient: QueryClient }
    location: { href: string }
  }) => Promise<unknown>
  let opened = false
  void loader({ context: { queryClient }, location: { href: '/' } }).then(() => (opened = true))
  await waitFor(() => expect(opened).toBe(true), PAST_THE_WAIT)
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
  const { router } = renderWithRouter(
    <AuthProvider>
      <SignOut />
    </AuthProvider>,
    await open(),
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }, PAST_THE_WAIT))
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
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(other), PAST_THE_WAIT)
})
