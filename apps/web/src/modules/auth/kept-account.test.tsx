import 'fake-indexeddb/auto'
import type { UserOut } from '@semestra/api-client'
import { academicsCourseGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import { clear, createStore, get, keys, set } from 'idb-keyval'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'
import {
  dropKeptQueries,
  forgetKeptQueries,
  installKeptQueries,
  loadKeptQueries,
} from '@/app/kept-queries'
import { SHORT_WAIT_MS } from '@/lib/short-wait'
import { isSignedIn, setSignedIn } from '@/app/session-expiry'
import { prefetchUiPrefs, resetUiPrefs, updateUiPref, useUiPref } from '@/app/ui-pref'
import { API, apiError, newQueryClient, renderWithRouter, server, user } from '@/test-utils'
import { type UploadRow, uploads } from '@/modules/files/uploads'
import { AuthProvider } from './AuthProvider'
import { LoginFlow } from './components/LoginFlow'
import { ResetPasswordFlow } from './components/ResetPasswordFlow'
import { signedIn, signedOut } from './sign-in'

// What the browser keeps of an account (`app/kept-queries.ts`) shows before the server confirms
// who is signed in; these are the ways that confirmation can turn out otherwise.

afterEach(async () => {
  vi.restoreAllMocks()
  setSignedIn(false)
  await forgetKeptQueries()
})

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
    http.put(`${API}/me/ui-state/:key`, () => new HttpResponse(null, { status: 204 })),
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

const kept = createStore('semestra-kept-queries', 'queries')

async function stored(): Promise<string[]> {
  const all = await keys(kept)
  return all.map(String).filter((key) => key !== 'owner')
}

const owner = () => get<string>('owner', kept)

/** `location.assign` (a reload of the app), recorded instead of followed. */
function watchReloads() {
  const assign = vi.fn<(url: string) => void>()
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign })
  return assign
}

/** Lets this page's pending IndexedDB work (a write it may still try) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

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

test('a page opening on what another account kept claims it for the one the server confirms, without reloading', async () => {
  await adaWasHere()
  const reload = watchReloads()

  // Bob signed in on this browser meanwhile (another tab, closed before it kept anything).
  const { release } = serve({ me: other, code: 'held' })
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  let askedAgain = false
  server.use(
    http.get(`${API}/account/me`, async () => {
      await answered
      return HttpResponse.json(other)
    }),
    http.post(`${API}/me/ui-state\\:get`, async ({ request }) => {
      await answered
      // Read key by key: the UI state starting over once the store is Bob's.
      if ('keys' in ((await request.json()) as object)) askedAgain = true
      return HttpResponse.json({ items: {} })
    }),
  )
  const { queryClient } = open()
  // Ada's kept account shows until the server answers: it is not who this page has shown.
  await screen.findByText('Algebra · due')
  answer()
  release()

  await waitFor(async () => expect(await owner()).toBe(other.id))
  // What showed of Ada's is read again as Bob's.
  await waitFor(() => expect(askedAgain).toBe(true))
  expect(await screen.findByText('Algebra 2 · none')).toBeInTheDocument()
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  expect(reload).not.toHaveBeenCalled()
})

test('another account signing in on a page that showed one reloads it once, then the new one is kept', async () => {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const first = open()
  await screen.findByText('Algebra · due')
  await waitFor(async () => expect(await stored()).toHaveLength(3))
  await waitFor(() => expect(first.queryClient.isFetching()).toBe(0))
  const reload = watchReloads()

  // Bob signs in here, as in the session-expired dialog. What would follow the sign-in (going on,
  // retrying what failed for Ada) never runs: the page reloads as Bob.
  const after = vi.fn<() => void>()
  void signedIn(first.queryClient, other).then(after)
  await waitFor(() => expect(reload).toHaveBeenCalledExactlyOnceWith('/'))
  await settle()
  expect(after).not.toHaveBeenCalled()
  // Nothing of Ada's is left for the reloaded page to show.
  expect(await owner()).toBeUndefined()
  expect(await stored()).toEqual([])
  first.unmount()

  // The reload.
  serve({ me: other, code: 'Algebra 2' })
  open()
  expect(await screen.findByText('Algebra 2 · none')).toBeInTheDocument()
  await waitFor(async () => expect(await owner()).toBe(other.id))
  expect(reload).toHaveBeenCalledOnce()
})

const waitingUpload: UploadRow = {
  key: 'k1',
  name: 'notes.txt',
  status: 'queued',
  size: 5,
  loaded: 0,
}

test('files still to be uploaded are dropped when another account signs in on the page', async () => {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const { queryClient } = open()
  await screen.findByText('Algebra · due')
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  const reload = watchReloads()
  uploads.set({ rows: [waitingUpload] })
  // The same account again (its session had expired) goes on.
  await signedIn(queryClient, user)
  expect(uploads.get().rows).toHaveLength(1)
  let atReload: number | undefined
  reload.mockImplementation(() => void (atReload = uploads.get().rows.length))
  void signedIn(queryClient, other)
  await waitFor(() => expect(atReload).toBe(0))
})

test('files still to be uploaded are dropped when the page signs out', () => {
  uploads.set({ rows: [waitingUpload] })
  signedOut(newQueryClient())
  expect(uploads.get().rows).toEqual([])
})

/** Ada's page, open while Bob claims the browser's store in another tab. */
async function bobClaimsInAnotherTab() {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const page = open()
  await screen.findByText('Algebra · due')
  await waitFor(async () => expect(await stored()).toHaveLength(3))
  await waitFor(() => expect(page.queryClient.isFetching()).toBe(0))
  // Signed out and in as Bob in another tab: the store is his, with nothing in it yet.
  await clear(kept)
  await set('owner', other.id, kept)
  return page
}

test('a page whose store another tab claimed for someone else keeps nothing more in it', async () => {
  const { queryClient } = await bobClaimsInAnotherTab()

  // This page has not read the account again (it does on focus, at most every minute): it still
  // shows Ada's, and changes some of it.
  queryClient.setQueryData(academicsCourseGetOptions({ path: { course_id: 'c1' } }).queryKey, {
    code: 'Geometry',
  } as never)
  await updateUiPref(queryClient, 'tasks.sort', () => 'name')
  expect(await screen.findByText('Geometry · name')).toBeInTheDocument()
  await settle()

  expect(await stored()).toEqual([])
  expect(await owner()).toBe(other.id)
})

test('a page that finds its store claimed for someone else reads who is signed in again at once', async () => {
  const { queryClient } = await bobClaimsInAnotherTab()
  const reload = watchReloads()
  serve({ me: other, code: 'Algebra 2' })

  // The next thing this page keeps finds the store is Bob's: it asks the server who is signed in
  // now rather than on its next focus, and opens the app afresh as him.
  await updateUiPref(queryClient, 'tasks.sort', () => 'name')
  await waitFor(() => expect(reload).toHaveBeenCalledExactlyOnceWith('/'))
  expect(await owner()).toBe(other.id)
})

test('another account confirmed on the same page keeps none of the page and opens the app afresh', async () => {
  const { queryClient } = await bobClaimsInAnotherTab()
  const reload = watchReloads()
  serve({ me: other, code: 'Algebra 2' })
  await queryClient.refetchQueries({ queryKey: accountProfileGetQueryKey() })

  await waitFor(() => expect(reload).toHaveBeenCalledWith('/'))
  // Whatever this page still does before it reloads, none of Ada's is kept as Bob's, and what
  // Bob's tab kept stays his.
  queryClient.setQueryData(['ui-pref', 'tasks.sort'], { found: true, value: 'name' })
  await queryClient.refetchQueries()
  await settle()
  expect(await stored()).toEqual([])
  expect(await owner()).toBe(other.id)
})

test('signing out deletes the owner first: a page closed before the rest is deleted shows none of it next time', async () => {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const first = open()
  await screen.findByText('Algebra · due')
  await waitFor(async () => expect(await stored()).toHaveLength(3))
  await waitFor(() => expect(first.queryClient.isFetching()).toBe(0))

  // The page closes before the copies are deleted.
  const unfinished = vi
    .spyOn(IDBObjectStore.prototype, 'clear')
    .mockReturnValue({} as IDBRequest<undefined>)
  signedOut(first.queryClient)
  await waitFor(async () => expect(await owner()).toBeUndefined())
  first.unmount()
  unfinished.mockRestore()

  const { release } = serve({ me: user, code: 'held' })
  open()
  expect(await screen.findByText('loading · none')).toBeInTheDocument()
  await settle()
  expect(screen.queryByText(/Algebra/)).not.toBeInTheDocument()
  release()
})

test('one slow call to IndexedDB is one read without it: what changes later is still kept', async () => {
  serve({ me: user, code: 'Algebra', sort: 'due' })
  const { queryClient } = open()
  await screen.findByText('Algebra · due')
  await waitFor(async () => expect(await stored()).toHaveLength(3))
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))

  // Walking every copy (here to drop some) takes longer than the wait, on a fake clock.
  const stalled = vi
    .spyOn(IDBObjectStore.prototype, 'getAll')
    .mockReturnValue({} as IDBRequest<unknown[]>)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const dropped = dropKeptQueries(queryClient, ['tasksItemQuery'], [{}])
  await vi.advanceTimersByTimeAsync(SHORT_WAIT_MS)
  await dropped
  vi.useRealTimers()
  stalled.mockRestore()

  const course = academicsCourseGetOptions({ path: { course_id: 'c1' } }).queryKey
  queryClient.setQueryData(course, { code: 'Geometry' } as never)
  await waitFor(async () => {
    const [copy] = (await stored()).filter((key) => key.includes('academicsCourseGet'))
    expect((await get<{ state: { data: { code: string } } }>(copy!, kept))?.state.data.code).toBe(
      'Geometry',
    )
  })
})
