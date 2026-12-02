import type { CourseAnnouncement, CourseLink } from '@semestra/api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Scope } from '@/app/extensions'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, newQueryClient, server } from '@/test-utils'
import { announcementSearch, hasAnnouncements } from '../announcements'
import AnnouncementsMobile from '../mobile/AnnouncementsMobile'
import AnnouncementsPage from './AnnouncementsPage'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const COURSE: Scope = { kind: 'course', programId: 'p1', courseId: 'c1' }
const TERM: Scope = { kind: 'term', programId: 'p1', termId: 't2' }

function post(id: string, overrides: Partial<CourseAnnouncement> = {}): CourseAnnouncement {
  return {
    external_id: id,
    course_id: 'c1',
    web_url: `https://q.utoronto.ca/courses/101/discussion_topics/${id}`,
    title: `Post ${id}`,
    html: `<p>Body of ${id}</p>`,
    text: `Body of ${id}`,
    author: 'Prof. Lee',
    posted_at: '2026-02-10T15:00:00Z',
    updated_at: null,
    unread: false,
    attachments: [],
    targets: [],
    ...overrides,
  }
}

const COURSE_POSTS = [
  post('1', {
    title: 'Midterm room change',
    html: '<p>We moved to <b>BA1160</b>.</p>',
    text: 'We moved to BA1160.',
    unread: true,
  }),
  post('2', { title: 'Welcome', posted_at: '2026-01-06T15:00:00Z' }),
]
const TERM_POSTS = [COURSE_POSTS[0]!, post('7', { title: 'Problem set 3 posted', course_id: 'c2' })]

function link(courseId: string, features: CourseLink['features']): CourseLink {
  return {
    id: `l-${courseId}`,
    course_id: courseId,
    program_id: 'p1',
    connection_id: 'k1',
    provider: 'canvas',
    external_course_id: '101',
    external_code: null,
    external_name: null,
    external_term: null,
    web_url: null,
    sync_enabled: true,
    synced_at: null,
    sync_state: 'ok',
    features,
    created_at: '2026-01-01T00:00:00Z',
  }
}

function mockApi({
  posts = COURSE_POSTS,
  notRead = null as string | null,
  display = 'simplified',
} = {}) {
  const marked: string[] = []
  const { flags, tasks } = Object.assign(sent, { flags: [], tasks: [] })
  server.use(
    http.post(
      `${API}/courses/:course/lms/announcements/:id\\:flag`,
      async ({ params, request }) => {
        const { flagged } = (await request.json()) as { flagged: boolean }
        flags.push(`${params.id}:${flagged}`)
        const found = posts.find((p) => p.external_id === params.id)!
        return HttpResponse.json({ ...found, flagged })
      },
    ),
    http.post(`${API}/courses/:course/lms/announcements/:id\\:task`, async ({ request }) => {
      const body = await request.json()
      tasks.push(body)
      return HttpResponse.json({ ...TODO, ...(body as object) })
    }),
    http.get(`${API}/me/settings/lms`, () =>
      HttpResponse.json({
        namespace: 'lms',
        scope_type: 'account',
        scope_id: null,
        values: { display },
        sources: {},
        inherited: {},
      }),
    ),
    ...academicsHandlers(defaultWorld()),
    http.get(`${API}/courses/:id/lms/announcements`, () =>
      HttpResponse.json({ items: posts, not_read: notRead }),
    ),
    http.get(`${API}/terms/:id/lms/announcements`, () =>
      HttpResponse.json({ items: TERM_POSTS, linked_course_ids: ['c1', 'c2'], not_read: null }),
    ),
    http.post(`${API}/courses/:course/lms/announcements/:id\\:read`, ({ params }) => {
      marked.push(`${params.course}:${params.id}`)
      const found = posts.find((p) => p.external_id === params.id)!
      return HttpResponse.json({ ...found, unread: false })
    }),
    http.get(`${API}/programs/:id/lms/announcements/unread`, () =>
      HttpResponse.json({ items: [] }),
    ),
    http.get(`${API}/courses/:id/lms-link`, ({ params }) =>
      HttpResponse.json({
        course_id: params.id,
        link: link(String(params.id), ['announcements']),
        program_connection_id: 'k1',
      }),
    ),
    http.get(`${API}/lms/providers`, () =>
      HttpResponse.json({
        items: [
          {
            kind: 'canvas',
            display_name: 'Canvas',
            features: ['announcements'],
            config_schema: {},
            credentials_schema: {},
          },
        ],
      }),
    ),
  )
  return marked
}

const TODO = {
  id: 't1',
  program_id: 'p1',
  term_id: null,
  course_id: 'c1',
  list_id: null,
  title: 'Check the new room',
  notes: '',
  location: null,
  due_date: null,
  due_time: null,
  repeat: null,
  priority: 'none',
  flagged: false,
  completed_at: null,
  position: 1,
  source_kind: 'lms_announcement',
  source_ref: 'lms:c1:announcement:1',
  assessment_id: null,
  overdue: false,
  created_at: '2026-02-10T15:00:00Z',
  updated_at: '2026-02-10T15:00:00Z',
}

/** What the page sent besides read marks, since the last `mockApi`. */
const sent: { flags: string[]; tasks: unknown[] } = { flags: [], tasks: [] }

function renderPage(scope: Scope, path = '/', Page = AnnouncementsPage) {
  const root = createRootRoute({ component: Outlet })
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    validateSearch: (search: Record<string, unknown>) => search as Record<string, string>,
    component: () => <Page scope={scope} />,
  })
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <QueryClientProvider client={newQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

test('nothing opens by itself; opening an unread one marks it read', async () => {
  const marked = mockApi()
  const router = renderPage(COURSE)
  const row = await screen.findByRole('button', { name: /Midterm room change/ })
  expect(within(row).getByText('Unread')).toBeInTheDocument()
  expect(within(row).getByText('We moved to BA1160.')).toBeInTheDocument()
  expect(screen.getByText('No announcement selected')).toBeInTheDocument()
  expect(marked).toEqual([])

  await userEvent.click(row)
  expect(await screen.findByRole('heading', { name: 'Midterm room change' })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({ post: 'c1:1' })
  await waitFor(() => expect(marked).toEqual(['c1:1']))
  await waitFor(() => expect(within(row).queryByText('Unread')).not.toBeInTheDocument())
  // Opening was a step: Back returns to the list.
  router.history.back()
  expect(await screen.findByText('No announcement selected')).toBeInTheDocument()
})

test('links and attachments open what Semestra has, the rest go to the platform', async () => {
  const file = { kind: 'file' as const, id: 'f1', course_id: 'c1', folder_id: 'd1' }
  mockApi({
    posts: [
      post('1', {
        title: 'Lab 1 is out',
        html:
          '<p><a href="https://q/files/77" data-lms-kind="file" data-lms-ref="77">notes</a> ' +
          '<a href="https://q/assignments/5" data-lms-kind="assignment" data-lms-ref="5">lab</a> ' +
          '<a href="https://q/pages/x" data-lms-kind="page" data-lms-ref="x">page</a> ' +
          '<a href="https://q/files/99" data-lms-kind="file" data-lms-ref="99">handout</a> ' +
          '<a href="https://piazza.com/class/aps105">forum</a></p>',
        targets: [
          { kind: 'file', ref: '77', target: file },
          {
            kind: 'assignment',
            ref: '5',
            target: { kind: 'assessment', id: 'a1', course_id: 'c1', folder_id: null },
          },
        ],
        attachments: [
          {
            external_id: '77',
            name: 'Notes.pdf',
            mime_type: 'application/pdf',
            size_bytes: 2048,
            file,
          },
          { external_id: '88', name: 'Rubric.pdf', mime_type: null, size_bytes: null, file: null },
        ],
      }),
    ],
  })
  const router = renderPage(COURSE, '/?post=c1:1')
  expect(await screen.findByRole('heading', { name: 'Lab 1 is out' })).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Open in Canvas' })).toHaveAttribute(
    'href',
    'https://q.utoronto.ca/courses/101/discussion_topics/1',
  )

  expect(screen.getByText('2 attachments')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /Notes\.pdf/ })).toHaveAttribute(
    'href',
    '/p/p1/c/c1/files?folder=d1&file=f1',
  )
  expect(screen.getByRole('link', { name: /Rubric\.pdf/ })).toHaveAttribute(
    'href',
    `${API}/courses/c1/lms/files/88/content`,
  )

  // Without a counterpart the link stays the platform's own; a file still opens through Semestra.
  expect(screen.getByRole('link', { name: 'page' })).toHaveAttribute('href', 'https://q/pages/x')
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  await userEvent.click(screen.getByRole('link', { name: 'handout' }))
  expect(opened).toHaveBeenCalledWith(
    `${API}/courses/c1/lms/files/99/content`,
    '_blank',
    'noopener,noreferrer',
  )
  opened.mockRestore()
  // An assignment opens its details over the page.
  await userEvent.click(screen.getByRole('link', { name: 'lab' }))
  await waitFor(() => expect(router.state.location.search).toMatchObject({ assignment: 'c1:5' }))
  // A link to another site asks first, as links elsewhere in the app do.
  await userEvent.click(await screen.findByRole('link', { name: 'forum' }))
  const leave = await screen.findByRole('alertdialog', { name: 'Open an external site?' })
  expect(leave).toHaveTextContent('https://piazza.com/class/aps105')
  await userEvent.click(within(leave).getByRole('button', { name: 'Cancel' }))
  await userEvent.click(await screen.findByRole('link', { name: 'notes' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c1/files'))
})

test("a course the sync hasn't read says why, and an ended term's course can be read now", async () => {
  mockApi({ posts: [], notRead: 'ended' })
  const synced: unknown[] = []
  server.use(
    http.post(`${API}/programs/p1/lms/sync`, async ({ request }) => {
      synced.push(await request.json())
      return HttpResponse.json({ queued: 1 })
    }),
  )
  renderPage(COURSE)
  expect(await screen.findByText("Announcements haven't synced yet")).toBeInTheDocument()
  expect(
    screen.getByText("This course's term has ended, so it no longer syncs on its own."),
  ).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Sync now' }))
  await waitFor(() => expect(synced).toEqual([{ course_id: 'c1', force: true }]))
})

test("a term shows every linked course's announcements and filters by course", async () => {
  mockApi()
  const router = renderPage(TERM)
  expect(await screen.findByRole('button', { name: /Problem set 3 posted/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Midterm room change/ })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('combobox', { name: 'Course' }))
  await userEvent.click(await screen.findByRole('option', { name: /MAT188H1/ }))
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /Midterm room change/ })).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('button', { name: /Problem set 3 posted/ })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({ course: 'c2' })
})

test('the page is there only where the platform has announcements', () => {
  const data = { items: [link('c1', ['announcements']), link('c2', ['assignments'])] }
  expect(hasAnnouncements(COURSE, data)).toBe(true)
  expect(hasAnnouncements({ ...COURSE, courseId: 'c2' }, data)).toBe(false)
  expect(hasAnnouncements({ ...COURSE, courseId: 'c3' }, data)).toBe(false)
  expect(hasAnnouncements(TERM, data)).toBe(true)
  expect(hasAnnouncements(TERM, { items: [link('c2', ['assignments'])] })).toBe(false)
})

test('the command palette finds announcements by their text and opens them on the page', async () => {
  mockApi()
  const requests: string[] = []
  server.events.on('request:start', ({ request }) => {
    requests.push(new URL(request.url).pathname)
  })
  server.use(
    http.get(`${API}/programs/p1/lms-links`, ({ request }) =>
      HttpResponse.json({
        items: new URL(request.url).searchParams.get('term_id')
          ? [link('c1', ['announcements']), link('c2', ['announcements'])]
          : [link('c1', ['announcements'])],
      }),
    ),
  )
  const queryClient = newQueryClient()
  const search = (query: string, scope: Scope) =>
    announcementSearch.search(query, scope, queryClient)
  const hits = await search('ba1160', COURSE)
  expect(hits).toEqual([
    expect.objectContaining({
      title: 'Midterm room change',
      to: '/p/p1/c/c1/announcements?post=c1%3A1',
    }),
  ])
  // Typing on reads the same list again from the cache.
  await search('midterm', COURSE)
  expect(requests.filter((path) => path.endsWith('/lms/announcements'))).toHaveLength(1)
  // An unlinked course has no page, and nothing is asked of the platform for it.
  expect(await search('welcome', { ...COURSE, courseId: 'c3' })).toEqual([])
  expect(requests).not.toContain('/courses/c3/lms/announcements')
  const termHits = await search('problem set', TERM)
  expect(termHits.map((h) => h.to)).toEqual(['/p/p1/t/t2/announcements?post=c2%3A7'])
  expect(await search('welcome', { kind: 'program', programId: 'p1' })).toEqual([])
  server.events.removeAllListeners()
})

test('the display follows the account setting and a pick stays for the next announcement', async () => {
  mockApi({
    display: 'original',
    posts: [
      post('1', {
        title: 'First',
        html: '<p style="color: rgb(0, 42, 92)">One</p>',
        text: 'One',
      }),
      post('2', {
        title: 'Second',
        html: '<p style="color: rgb(0, 42, 92)">Two</p>',
        text: 'Two',
      }),
    ],
  })
  renderPage(COURSE, '/?post=c1:1')
  await screen.findByRole('heading', { name: 'First' })
  const article = () => screen.getByRole('article')
  await waitFor(() =>
    expect(within(article()).getByText('One')).toHaveAttribute('style', 'color: rgb(0, 42, 92)'),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Display: Canvas style' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Simplified' }))
  await waitFor(() => expect(within(article()).getByText('One')).not.toHaveAttribute('style'))
  await userEvent.click(screen.getByRole('button', { name: /Second/ }))
  expect(await within(article()).findByText('Two')).not.toHaveAttribute('style')
})

test('a flag finds an announcement again; search and the flag narrow the list', async () => {
  mockApi()
  const api = sent
  renderPage(COURSE)
  await userEvent.click(await screen.findByRole('button', { name: /Welcome/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Flag' }))
  await waitFor(() => expect(api.flags).toEqual(['2:true']))
  const welcome = screen.getByRole('button', { name: /Welcome/ })
  expect(within(welcome).getByLabelText('Flagged')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Unflag' })).toHaveAttribute('aria-pressed', 'true')

  await userEvent.click(screen.getByRole('switch', { name: 'Flagged only' }))
  expect(screen.queryByRole('button', { name: /Midterm room change/ })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Welcome/ })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('switch', { name: 'Flagged only' }))

  // The text is searched too, not only the titles.
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search announcements' }), 'BA1160')
  expect(screen.getByRole('button', { name: /Midterm room change/ })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Welcome/ })).not.toBeInTheDocument()
  // Esc empties the box, as every search box does.
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('searchbox', { name: 'Search announcements' })).toHaveValue('')
  expect(screen.getByRole('button', { name: /Welcome/ })).toBeInTheDocument()
})

test('an announcement becomes a to-do in its course, once', async () => {
  mockApi()
  const api = sent
  renderPage(COURSE, '/?post=c1:1')
  await userEvent.click(await screen.findByRole('button', { name: 'Add to to-dos' }))
  const title = await screen.findByRole('textbox', { name: 'To-do' })
  expect(title).toHaveValue('Midterm room change')
  await userEvent.clear(title)
  await userEvent.type(title, 'Check the new room')
  await userEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(api.tasks).toMatchObject([{ title: 'Check the new room' }]))
  expect(await screen.findByRole('button', { name: 'View to-do' })).toBeInTheDocument()
})

test('a link to an announcement deleted on the platform says it was deleted', async () => {
  mockApi()
  renderPage(COURSE, '/?post=c1:99')
  expect(await screen.findByText('Announcement deleted')).toBeInTheDocument()
  expect(await screen.findByText('This announcement was deleted from Canvas.')).toBeInTheDocument()
  // The list is still there to pick another.
  expect(screen.getByRole('button', { name: /Welcome/ })).toBeInTheDocument()
})

test('the to-do made from an announcement is its to-do row: changes show at once, save once', async () => {
  const saved: Record<string, unknown>[] = []
  let release = () => {}
  mockApi({ posts: [{ ...COURSE_POSTS[0]!, task_id: 't1' }, COURSE_POSTS[1]!] })
  server.use(
    http.get(`${API}/tasks/:id`, () => HttpResponse.json(TODO)),
    http.patch(`${API}/tasks/:id`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      saved.push(body)
      // The server answers only once the change has been seen on screen.
      await new Promise<void>((resolve) => (release = resolve))
      return HttpResponse.json({ ...TODO, ...body })
    }),
  )
  const router = renderPage(COURSE, '/?post=c1:1')
  await userEvent.click(await screen.findByRole('button', { name: 'View to-do' }))
  const popover = await screen.findByRole('dialog')
  await userEvent.click(
    within(popover).getByRole('button', { name: 'Edit title: Check the new room' }),
  )
  const flag = within(popover).getByRole('button', { name: 'Flag' })
  await userEvent.click(flag)
  expect(within(popover).getByRole('button', { name: 'Flagged' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  release()
  const title = within(popover).getByRole('textbox', { name: 'Title' })
  expect(title).toHaveAttribute('maxlength')
  await userEvent.clear(title)
  await userEvent.type(title, 'Room BA1160{Enter}')
  await waitFor(() => expect(saved).toHaveLength(2))
  release()
  expect(saved).toEqual([{ flagged: true }, { title: 'Room BA1160' }])

  await userEvent.click(within(popover).getByRole('button', { name: 'Open in Tasks' }))
  await waitFor(() => expect(router.state.location.href).toBe('/p/p1/c/c1/tasks?task=t1'))
})

test('on a phone the buttons say what they do, and "flagged only" with none flagged says so', async () => {
  mockApi()
  renderPage(COURSE, '/', AnnouncementsMobile)
  await userEvent.click(await screen.findByRole('switch', { name: 'Flagged only' }))
  expect(screen.getByText('No matching announcements')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  await userEvent.click(screen.getByRole('button', { name: /Welcome/ }))
  // No tooltips on a phone: the names are on the buttons.
  expect(await screen.findByRole('button', { name: 'Flag' })).toHaveTextContent('Flag')
  expect(screen.getByRole('button', { name: 'Add to to-dos' })).toHaveTextContent('Add to to-dos')
})
