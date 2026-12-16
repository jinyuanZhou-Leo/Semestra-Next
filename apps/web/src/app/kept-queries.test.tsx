import 'fake-indexeddb/auto'
import {
  academicsCourseGetOptions,
  academicsCourseListOptions,
  lmsCourseLinkListOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import { createStore, keys } from 'idb-keyval'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { API, apiError, newQueryClient, renderWithQuery, server } from '@/test-utils'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { Route as ProgramRoute } from '@/routes/_authed.p.$programId'
import {
  claimKeptQueries,
  forgetKeptQueries,
  installKeptQueries,
  keepQueries,
  loadKeptQueries,
  localQueryData,
} from './kept-queries'
import { HOST_KEPT_QUERIES } from './host/kept'
import { keptQueries } from './registry'
import { prefetchUiPrefs, useUiPref } from './ui-pref'

beforeAll(() => server.listen())
afterEach(async () => {
  server.resetHandlers()
  await forgetKeptQueries()
})

const COURSE = 'c1'

function Course() {
  const course = useQuery(academicsCourseGetOptions({ path: { course_id: COURSE } }))
  if (course.data) return <p>{course.data.code}</p>
  return <p>{course.isError ? 'failed' : 'loading'}</p>
}

/** Answers the course read with `code`, or holds the answer until `release` is called. */
function serve(answer: { code: string } | ReturnType<typeof apiError> | 'held') {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server.use(
    http.get(`${API}/courses/:id`, async () => {
      if (answer === 'held') {
        await held
        return HttpResponse.json({ code: 'Algebra 2' })
      }
      if ('code' in answer) return HttpResponse.json(answer)
      return HttpResponse.json(answer.body, { status: answer.status })
    }),
  )
  return { release }
}

/**
 * One opening of the app: a fresh cache over the same browser storage, then the server says
 * `userId` is signed in (`claimed`: already known before anything renders, as after signing in).
 */
async function visit(userId: string, { claimed = false } = {}) {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, ['academicsCourseGet'])
  void loadKeptQueries()
  const claim = claimKeptQueries(userId, queryClient)
  if (claimed) await claim
  return renderWithQuery(<Course />, queryClient)
}

async function stored(): Promise<number> {
  const all = await keys(createStore('semestra-kept-queries', 'queries'))
  return all.filter((key) => String(key).includes('academicsCourseGet')).length
}

describe('reads kept between visits', () => {
  it('shows what was read last time before the server answers, then the new answer', async () => {
    serve({ code: 'Algebra' })
    const first = await visit('u1')
    await screen.findByText('Algebra')
    await waitFor(async () => expect(await stored()).toBe(1))
    first.unmount()

    const { release } = serve('held')
    await visit('u1')
    expect(await screen.findByText('Algebra')).toBeInTheDocument()
    release()
    expect(await screen.findByText('Algebra 2')).toBeInTheDocument()
  })

  it('keeps a change written into the cache without a fetch', async () => {
    serve({ code: 'Algebra' })
    const first = await visit('u1')
    await screen.findByText('Algebra')
    const key = academicsCourseGetOptions({ path: { course_id: COURSE } }).queryKey
    first.queryClient.setQueryData(key, { code: 'Renamed' } as never)
    await screen.findByText('Renamed')
    await waitFor(async () => expect(await stored()).toBe(1))
    first.unmount()

    serve('held')
    await visit('u1')
    expect(await screen.findByText('Renamed')).toBeInTheDocument()
  })

  it('reads again what another account kept, and keeps none of it', async () => {
    serve({ code: 'Algebra' })
    const first = await visit('u1')
    await screen.findByText('Algebra')
    await waitFor(async () => expect(await stored()).toBe(1))
    first.unmount()

    // Another account signed in on this browser: nothing of the first one's is shown.
    const { release } = serve('held')
    await visit('u2', { claimed: true })
    expect(screen.getByText('loading')).toBeInTheDocument()
    await waitFor(async () => expect(await stored()).toBe(0))
    expect(screen.getByText('loading')).toBeInTheDocument()
    release()
    expect(await screen.findByText('Algebra 2')).toBeInTheDocument()
  })

  it('shows a read of today only on the day it was read', async () => {
    keepQueries([], { sameDay: ['academicsCourseGet'] })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 14, 9, 0))
      serve({ code: 'Algebra' })
      const first = await visit('u1')
      await screen.findByText('Algebra')
      await waitFor(async () => expect(await stored()).toBe(1))
      first.unmount()

      // Later the same day: shown.
      vi.setSystemTime(new Date(2026, 11, 14, 23, 50))
      serve('held')
      const second = await visit('u1')
      expect(await screen.findByText('Algebra')).toBeInTheDocument()
      second.unmount()

      // The next morning: yesterday's answer is not shown, and goes.
      vi.setSystemTime(new Date(2026, 11, 15, 7, 0))
      const { release } = serve('held')
      await visit('u1')
      await waitFor(async () => expect(await stored()).toBe(0))
      expect(screen.getByText('loading')).toBeInTheDocument()
      release()
      expect(await screen.findByText('Algebra 2')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a kept copy that the server no longer has (deleted elsewhere)', async () => {
    serve({ code: 'Algebra' })
    const first = await visit('u1')
    await screen.findByText('Algebra')
    await waitFor(async () => expect(await stored()).toBe(1))
    first.unmount()

    serve(apiError('academics.course_not_found', 404))
    await visit('u1')
    expect(await screen.findByText('failed')).toBeInTheDocument()
    expect(await stored()).toBe(0)
  })

  // Review of #754: the app reads through this persister, not the default one, so the page-switch
  // fix (`forQueryFn`) has to hold here too.
  it('keeps a request going when the view reading it is replaced by one reading the same', async () => {
    const log = { reads: 0, aborted: 0 }
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.get(`${API}/courses/:id`, async ({ request }) => {
        log.reads += 1
        request.signal.addEventListener('abort', () => (log.aborted += 1))
        await held
        return HttpResponse.json({ code: 'Algebra' })
      }),
    )
    const view = await visit('u1', { claimed: true })
    await waitFor(() => expect(log.reads).toBe(1))
    view.rerender(
      <QueryClientProvider client={view.queryClient}>
        <Course key="next" />
      </QueryClientProvider>,
    )
    release()
    expect(await screen.findByText('Algebra')).toBeInTheDocument()
    expect(log).toEqual({ reads: 1, aborted: 0 })
  })
})

describe('what this browser has for a read, without the server (route loaders)', () => {
  const COURSE_READ = academicsCourseGetOptions({ path: { course_id: COURSE } })

  it('is the kept copy, before the server answers', async () => {
    serve({ code: 'Algebra' })
    const first = await visit('u1')
    await screen.findByText('Algebra')
    await waitFor(async () => expect(await stored()).toBe(1))
    first.unmount()

    const { release } = serve('held')
    const queryClient = newQueryClient()
    installKeptQueries(queryClient, ['academicsCourseGet'])
    void loadKeptQueries()
    void claimKeptQueries('u1', queryClient)
    expect(await localQueryData(queryClient, COURSE_READ)).toEqual({ code: 'Algebra' })
    expect(queryClient.getQueryData(COURSE_READ.queryKey)).toEqual({ code: 'Algebra' })
    release()
    await waitFor(() =>
      expect(queryClient.getQueryData(COURSE_READ.queryKey)).toEqual({ code: 'Algebra 2' }),
    )
  })

  it('is nothing on a first visit, without waiting for the server', async () => {
    const { release } = serve('held')
    const queryClient = newQueryClient()
    installKeptQueries(queryClient, ['academicsCourseGet'])
    void loadKeptQueries()
    void claimKeptQueries('u1', queryClient)
    expect(await localQueryData(queryClient, COURSE_READ)).toBeUndefined()
    // The read itself goes on.
    release()
    await waitFor(() =>
      expect(queryClient.getQueryData(COURSE_READ.queryKey)).toEqual({ code: 'Algebra 2' }),
    )
  })
})

describe("the Program's sidebar, opened again", () => {
  const SIDEBAR_READS = [
    'academicsProgramGet',
    'academicsTermList',
    'academicsCourseList',
    'lmsCourseLinkList',
  ]
  /** What the app keeps: the host's reads and the modules' (`keptQueries`). */
  const KEPT = [...HOST_KEPT_QUERIES, ...keptQueries().flatMap(({ operations }) => operations)]

  /** One opening of the app, as the signed-in layout starts it, and the Program route's loader. */
  function openProgram(pathname = '/p/p1/today') {
    const queryClient = newQueryClient()
    installKeptQueries(queryClient, KEPT)
    void loadKeptQueries()
    void claimKeptQueries('u1', queryClient)
    void prefetchUiPrefs(queryClient, ['academics.'])
    const loader = ProgramRoute.options.loader as unknown as (context: {
      context: { queryClient: QueryClient }
      params: { programId: string }
      location: { pathname: string; search: object }
    }) => Promise<unknown>
    const shown = loader({
      context: { queryClient },
      params: { programId: 'p1' },
      location: { pathname, search: {} },
    })
    return { queryClient, shown }
  }

  /** The current term's courses and its links (which decide whether 公告 is listed). */
  function sidebarData(queryClient: ReturnType<typeof newQueryClient>) {
    return {
      courses: queryClient.getQueryData(
        academicsCourseListOptions({
          path: { program_id: 'p1' },
          query: { limit: 500, term_id: 't2' },
        }).queryKey,
      ),
      links: queryClient.getQueryData(
        lmsCourseLinkListOptions({ path: { program_id: 'p1' }, query: { term_id: 't2' } }).queryKey,
      ),
    }
  }

  function serveProgram() {
    server.use(
      ...academicsHandlers(defaultWorld()),
      http.get(`${API}/programs/:id/lms-links`, () => HttpResponse.json({ items: [] })),
      http.get(`${API}/layouts/nav/:kind`, ({ params }) =>
        HttpResponse.json({ scope_type: params.kind, order: [], hidden: [] }),
      ),
    )
  }

  /** Holds every answer until `release`. */
  function holdServer() {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.all(`${API}/*`, async () => {
        await held
        // Answered by the handlers behind this one.
        return undefined
      }),
    )
    return { release }
  }

  it('has what it lists for its term in the cache before the server answers', async () => {
    serveProgram()
    const first = openProgram()
    await first.shown
    await waitFor(async () => {
      const all = (await keys(createStore('semestra-kept-queries', 'queries'))).map(String)
      for (const id of [...SIDEBAR_READS, 'ui-state'])
        expect(all.some((key) => key.includes(id))).toBe(true)
    })

    const { release } = holdServer()
    const again = openProgram()
    await again.shown
    const { courses, links } = sidebarData(again.queryClient)
    expect(courses).toMatchObject({ items: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] })
    expect(links).toEqual({ items: [] })
    release()
    await waitFor(() => expect(again.queryClient.isFetching()).toBe(0))
  })

  it("has a course's tabs too, opened at the course", async () => {
    serveProgram()
    const first = openProgram('/p/p1/c/c1/overview')
    await first.shown
    await waitFor(async () => {
      const all = (await keys(createStore('semestra-kept-queries', 'queries'))).map(String)
      expect(all.some((key) => key.includes('academicsCourseGet'))).toBe(true)
      // The Program's links without a term: what the course's tabs (announcements) read.
      expect(all.filter((key) => key.includes('lmsCourseLinkList'))).toHaveLength(2)
    })

    const { release } = holdServer()
    const again = openProgram('/p/p1/c/c1/overview')
    await again.shown
    expect(
      again.queryClient.getQueryData(
        lmsCourseLinkListOptions({ path: { program_id: 'p1' } }).queryKey,
      ),
    ).toEqual({ items: [] })
    release()
    await waitFor(() => expect(again.queryClient.isFetching()).toBe(0))
  })

  it('does not wait for the server on a first visit', async () => {
    serveProgram()
    const { release } = holdServer()
    const { queryClient, shown } = openProgram()
    await shown
    expect(sidebarData(queryClient)).toEqual({ courses: undefined, links: undefined })
    release()
    // The reads go on: the term's courses and links follow.
    await waitFor(() => expect(sidebarData(queryClient).links).toEqual({ items: [] }))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  })
})

function Sort() {
  const [sort] = useUiPref('tasks.sort', 'none')
  return <p>{sort}</p>
}

/** Answers the UI state read with `items`, after `release` when `held`. */
function serveUiState(items: Record<string, unknown>, { held = false } = {}) {
  let release = () => {}
  const waiting = held ? new Promise<void>((resolve) => (release = resolve)) : null
  server.use(
    http.post(`${API}/me/ui-state\\:get`, async () => {
      await waiting
      return HttpResponse.json({ items })
    }),
  )
  return { release }
}

/** One opening of the app, as the signed-in layout starts it. */
function open(userId: string) {
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, [])
  void loadKeptQueries()
  void claimKeptQueries(userId, queryClient)
  void prefetchUiPrefs(queryClient, ['tasks.'])
  return renderWithQuery(<Sort />, queryClient)
}

async function keptUiState(): Promise<boolean> {
  const all = await keys(createStore('semestra-kept-queries', 'queries'))
  return all.some((key) => String(key).includes('ui-state'))
}

function Seen() {
  const [seen, , loaded] = useUiPref('tasks.seen', false, { confirmed: true })
  return <p>{loaded ? `seen ${String(seen)}` : 'waiting'}</p>
}

describe('UI state kept between visits', () => {
  it('counts as loaded for what acts once only after the server answered', async () => {
    serveUiState({ 'tasks.sort': 'due' })
    const first = open('u1')
    await screen.findByText('due')
    await waitFor(async () => expect(await keptUiState()).toBe(true))
    first.unmount()

    // Seen on another device meanwhile; the kept copy does not have it.
    const { release } = serveUiState({ 'tasks.sort': 'due', 'tasks.seen': true }, { held: true })
    const { queryClient } = open('u1')
    renderWithQuery(<Seen />, queryClient)
    expect(await screen.findByText('due')).toBeInTheDocument()
    expect(screen.getByText('waiting')).toBeInTheDocument()
    release()
    expect(await screen.findByText('seen true')).toBeInTheDocument()
  })

  it('shows the last answer before the server answers, then follows the answer', async () => {
    serveUiState({ 'tasks.sort': 'due' })
    const first = open('u1')
    await screen.findByText('due')
    await waitFor(async () => expect(await keptUiState()).toBe(true))
    first.unmount()

    // Cleared on another device meanwhile: the kept value shows until the answer says so.
    const { release } = serveUiState({}, { held: true })
    open('u1')
    expect(await screen.findByText('due')).toBeInTheDocument()
    release()
    expect(await screen.findByText('none')).toBeInTheDocument()
  })
})
