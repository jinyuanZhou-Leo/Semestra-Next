import 'fake-indexeddb/auto'
import type { UserOut } from '@semestra/api-client'
import { academicsCourseGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import { clear, createStore, get, keys, set } from 'idb-keyval'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { forgetKeptQueries, installKeptQueries, loadKeptQueries } from '@/app/kept-queries'
import { isSignedIn, setSignedIn } from '@/app/session-expiry'
import { prefetchUiPrefs, resetUiPrefs, useUiPref } from '@/app/ui-pref'
import { API, apiError, newQueryClient, renderWithRouter, server, user } from '@/test-utils'
import { AuthProvider } from './AuthProvider'
import { LoginFlow } from './components/LoginFlow'
import { ResetPasswordFlow } from './components/ResetPasswordFlow'

// What the browser keeps of an account (`app/kept-queries.ts`) shows before the server confirms
// who is signed in; these are the ways that confirmation can turn out otherwise.

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(async () => {
  server.resetHandlers()
  setSignedIn(false)
  await forgetKeptQueries()
})
afterAll(() => server.close())

const other: UserOut = { ...user, id: 'u2', email: 'bob@example.com', display_name: 'Bob' }

function Page() {
  const course = useQuery(academicsCourseGetOptions({ path: { course_id: 'c1' } }))
  const [sort] = useUiPref('tasks.sort', 'none')
  return (
    <p>
      {course.data?.code ?? 'loading'} · {sort}
    </p>
  )
}

/** Answers the app's reads; `held` ones wait for `release`. */
function serve({ me, code, sort }: { me: UserOut | 401; code: string | 'held'; sort?: string }) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server.use(
    http.get(`${API}/account/me`, () => {
      if (me !== 401) return HttpResponse.json(me)
      const e = apiError('common.unauthenticated', 401)
      return HttpResponse.json(e.body, { status: e.status })
    }),
    http.get(`${API}/courses/:id`, async () => {
      if (code === 'held') await held
      return HttpResponse.json({ code: code === 'held' ? 'Algebra 2' : code })
    }),
    http.post(`${API}/me/ui-state\\:get`, async () => {
      if (code === 'held') await held
      return HttpResponse.json({ items: sort ? { 'tasks.sort': sort } : {} })
    }),
  )
  return { release }
}

/** One opening of the app, as `main.tsx` and the signed-in layout start it. */
function open() {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, ['accountProfileGet', 'academicsCourseGet'])
  void loadKeptQueries()
  void prefetchUiPrefs(queryClient, ['tasks.'])
  return renderWithRouter(
    <AuthProvider>
      <Page />
    </AuthProvider>,
    queryClient,
  )
}

async function stored(): Promise<string[]> {
  const all = await keys(createStore('semestra-kept-queries', 'queries'))
  return all.map(String).filter((key) => key !== 'owner')
}

/** Ada used the app on this browser: her account, a course and a sort order are kept. */
async function adaWasHere() {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const first = open()
  await screen.findByText('Algebra · due')
  await waitFor(async () => expect(await stored()).toHaveLength(3))
  await waitFor(() => expect(first.queryClient.isFetching()).toBe(0))
  resetUiPrefs(first.queryClient)
  first.unmount()
  setSignedIn(false)
}

test('a kept session the server turns down shows nothing more, keeps nothing, and opens sign-in', async () => {
  await adaWasHere()

  // Revoked from another device meanwhile.
  serve({ me: 401, code: 'held' })
  const { router } = open()
  await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
  expect(router.state.location.search).toEqual({ redirect: '/' })
  expect(screen.queryByText(/Algebra/)).not.toBeInTheDocument()
  expect(await stored()).toEqual([])
  // Signed out, not "expired": no dialog asks to sign in again over the page.
  expect(isSignedIn()).toBe(false)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a kept session the server confirms counts as signed in', async () => {
  await adaWasHere()

  const { release } = serve({ me: user, code: 'held', sort: 'due' })
  const { queryClient } = open()
  expect(await screen.findByText('Algebra · due')).toBeInTheDocument()
  await waitFor(() => expect(isSignedIn()).toBe(true))
  release()
  expect(await screen.findByText('Algebra 2 · due')).toBeInTheDocument()
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
})

/** Bob signs in on Ada's browser by `signIn`, then opens the app. */
async function bobSignsIn(signIn: () => Promise<void>) {
  await adaWasHere()
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, ['accountProfileGet', 'academicsCourseGet'])
  await signIn()
  expect(await stored()).not.toContainEqual(expect.stringContaining('academicsCourseGet'))

  const { release } = serve({ me: other, code: 'held' })
  open()
  // Nothing of Ada's shows while Bob's reads are on their way.
  expect(await screen.findByText('loading · none')).toBeInTheDocument()
  release()
  expect(await screen.findByText('Algebra 2 · none')).toBeInTheDocument()
}

test('signing in as someone else removes what the browser kept of the last account', async () => {
  await bobSignsIn(async () => {
    const onSignedIn = vi.fn<(user: UserOut) => void>()
    server.use(
      http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
      http.post(`${API}/auth/password/login`, () =>
        HttpResponse.json({ status: 'signed_in', user: other }),
      ),
    )
    const { unmount } = renderWithRouter(<LoginFlow onSignedIn={onSignedIn} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a password' }))
    await userEvent.type(await screen.findByLabelText('Email'), 'bob@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2hunter2')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(other))
    unmount()
  })
})

test('resetting the password as someone else removes what the browser kept of the last account', async () => {
  await bobSignsIn(async () => {
    const onSignedIn = vi.fn<(user: UserOut) => void>()
    server.use(
      http.post(`${API}/auth/email/start`, () =>
        HttpResponse.json({ resend_in_seconds: 60, expires_in_seconds: 600 }),
      ),
      http.post(`${API}/auth/password/reset/verify`, () =>
        HttpResponse.json({ reset_token: 'srst_abc', expires_in_seconds: 900 }),
      ),
      http.post(`${API}/auth/password/reset`, () =>
        HttpResponse.json({ status: 'signed_in', user: other }),
      ),
    )
    const { unmount } = renderWithRouter(
      <ResetPasswordFlow initialEmail="bob@example.com" onSignedIn={onSignedIn} />,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Send code' }))
    await screen.findByText('Enter the code sent to bob@example.com.')
    await userEvent.keyboard('123456')
    await userEvent.type(await screen.findByLabelText('New password'), 'brand new pass 42')
    await userEvent.click(screen.getByRole('button', { name: 'Reset password and sign in' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(other))
    unmount()
  })
})

test('another account confirmed on the same page keeps none of the page and opens the app afresh', async () => {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const { queryClient } = open()
  await screen.findByText('Algebra · due')
  await waitFor(async () => expect(await stored()).toHaveLength(3))
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))

  // Signed out and in as Bob in another tab: the store is his, with nothing in it yet.
  const kept = createStore('semestra-kept-queries', 'queries')
  await clear(kept)
  await set('owner', other.id, kept)
  const assign = vi.fn<(url: string) => void>()
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign })
  serve({ me: other, code: 'Algebra 2' })
  await queryClient.refetchQueries({ queryKey: accountProfileGetQueryKey() })

  await waitFor(() => expect(assign).toHaveBeenCalledWith('/'))
  // Whatever this page still does before it reloads, none of Ada's is kept as Bob's: only Bob's
  // own account, as the server just answered it.
  queryClient.setQueryData(['ui-pref', 'tasks.sort'], { found: true, value: 'name' })
  await queryClient.refetchQueries()
  const [account, ...rest] = await stored()
  expect(rest).toEqual([])
  expect(account).toContain('accountProfileGet')
  const copy = await get<{ state: { data: UserOut } }>(account!, kept)
  expect(copy?.state.data.id).toBe(other.id)
  vi.restoreAllMocks()
})
