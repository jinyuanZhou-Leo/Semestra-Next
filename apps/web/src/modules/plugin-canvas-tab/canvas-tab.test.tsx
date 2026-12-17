import type { CourseLink, CourseOverview, NavTab } from '@semestra/api-client'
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
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { Scope } from '@/app/extensions'
import { ModuleRegistry, usePageStatuses } from '@/app/registry'
import { API, apiError, newQueryClient, renderWithQuery, server } from '@/test-utils'
import { countRenders, whenIdle } from '@/test-render-count'
import CanvasCoursePage from './CanvasCoursePage'
import canvasTab from './manifest'
import { homeView, navEntries, resolveLocation } from './navigation'
import { prefetchUiPrefs } from '@/app/ui-pref'
import { prefetchCanvasPage } from './prefetch'

const openImport = vi.hoisted(() =>
  vi.fn<(request: unknown) => Promise<null>>(() => Promise.resolve(null)),
)
vi.mock('@/modules/imports/launcher', () => ({ openImport }))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  openImport.mockClear()
})
afterAll(() => server.close())

const SCOPE: Scope = { kind: 'course', programId: 'p1', courseId: 'c1' }

function tab(kind: NavTab['kind'], label: string, overrides: Partial<NavTab> = {}): NavTab {
  return {
    external_id: overrides.external_id ?? kind,
    web_url: `https://q.utoronto.ca/courses/101/${kind}`,
    kind,
    label,
    position: 0,
    hidden: false,
    ...overrides,
  }
}

const NAV: NavTab[] = [
  tab('home', 'Home', { position: 1 }),
  tab('announcements', 'Announcements', { position: 2 }),
  tab('assignments', 'Assignments', { position: 3 }),
  tab('files', 'Files', { position: 4 }),
  tab('discussions', 'Discussions', { position: 5 }),
  tab('modules', 'Modules', { position: 6 }),
  tab('pages', 'Pages', { position: 7 }),
  tab('syllabus', 'Syllabus', { position: 8 }),
  tab('grades', 'Grades', { position: 9, hidden: true }),
  tab('external', 'Piazza', { position: 10, external_id: 'context_external_tool_7' }),
  tab('unknown', 'Collaborations', { position: 11, external_id: 'collaborations' }),
]

const LINK: CourseLink = {
  id: 'l1',
  course_id: 'c1',
  program_id: 'p1',
  connection_id: 'k1',
  provider: 'canvas',
  external_course_id: '101',
  features: ['announcements', 'assignments'],
  external_code: 'APS105H1',
  external_name: 'Computer Fundamentals',
  external_term: '2026 Fall',
  web_url: 'https://q.utoronto.ca/courses/101',
  sync_enabled: false,
  synced_at: null,
  sync_state: 'ok',
  created_at: '2026-09-01T10:00:00Z',
}

function overview(defaultView: string | null = 'feed'): CourseOverview {
  return {
    link: LINK,
    provider: 'canvas',
    provider_name: 'Canvas',
    features: ['navigation', 'announcements', 'assignments', 'modules', 'pages', 'syllabus'],
    course: {
      external_id: '101',
      name: 'Computer Fundamentals',
      code: 'APS105H1',
      term: '2026 Fall',
      default_view: defaultView,
      is_current: true,
    },
    navigation: NAV,
    default_view: defaultView,
    truncated: false,
  }
}

const ANNOUNCEMENTS = {
  items: [
    {
      external_id: 'a1',
      title: 'Midterm room change',
      html: '<p>See the <a href="https://q.utoronto.ca/courses/101/pages/rooms" data-lms-kind="page" data-lms-ref="rooms">rooms page</a>.</p><script>alert(1)</script>',
      text: 'See the rooms page.',
      author: 'Prof. Lee',
      posted_at: '2026-10-01T15:00:00Z',
      course_id: 'c1',
      web_url: 'https://q.utoronto.ca/courses/101/discussion_topics/a1',
      unread: true,
      attachments: [],
      targets: [],
    },
  ],
  pending: false,
}

let saved: Record<string, unknown> = {}
let display = 'simplified'

function lmsSettings() {
  return {
    namespace: 'lms',
    scope_type: 'account',
    scope_id: null,
    values: { allow_writes: false, display },
    sources: { allow_writes: 'default', display: 'account' },
    inherited: {},
  }
}
const puts = vi.fn<(key: string, value: unknown) => void>()

beforeEach(() => {
  saved = {}
  display = 'simplified'
  puts.mockClear()
  server.use(
    // The Program's platform names the syllabus import.
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: { id: 'k1', provider: 'canvas' },
        link_count: 1,
      }),
    ),
    // No syllabus import waiting (the syllabus button follows it).
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.post(`${API}/me/ui-state\\:get`, async ({ request }) => {
      const { keys = [], prefixes = [] } = (await request.json()) as {
        keys?: string[]
        prefixes?: string[]
      }
      const items = Object.fromEntries(
        Object.entries(saved).filter(
          ([key]) => keys.includes(key) || prefixes.some((p) => key.startsWith(p)),
        ),
      )
      return HttpResponse.json({ items })
    }),
    http.put(`${API}/me/ui-state/:key`, async ({ request, params }) => {
      const { value } = (await request.json()) as { value: unknown }
      puts(String(params.key), value)
      return HttpResponse.json({ ok: true })
    }),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: LINK, program_connection_id: 'k1' }),
    ),
    http.get(`${API}/courses/c1/lms`, () => HttpResponse.json(overview())),
    http.get(`${API}/courses/c1/lms/announcements`, () => HttpResponse.json(ANNOUNCEMENTS)),
    http.post(`${API}/courses/c1/lms/announcements/:id\\:read`, () =>
      HttpResponse.json({ ...ANNOUNCEMENTS.items[0], unread: false }),
    ),
    http.get(`${API}/me/settings/lms`, () => HttpResponse.json(lmsSettings())),
    http.get(`${API}/courses/c1/lms/quizzes`, () =>
      HttpResponse.json({ items: [], truncated: false }),
    ),
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [
          {
            purpose: 'extraction',
            available: true,
            source: 'default',
            provider_id: null,
            model: null,
          },
        ],
      }),
    ),
  )
})

function renderPage(path = '/') {
  const queryClient = newQueryClient()
  const root = createRootRoute({ component: Outlet })
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    validateSearch: (search: Record<string, unknown>) => search as Record<string, string>,
    component: () => <CanvasCoursePage scope={SCOPE} />,
  })
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, queryClient }
}

// --- pure rules ------------------------------------------------------------------------------

test('opened from a link, the prefetch reads what the link shows, not where the tab was left', async () => {
  saved = { 'canvas-tab.location.c1': { tab: 'files' } }
  const asked = vi.fn<(path: string) => void>()
  server.use(
    http.get(`${API}/courses/c1/lms/announcements`, () => {
      asked('announcements')
      return HttpResponse.json(ANNOUNCEMENTS)
    }),
    http.get(`${API}/courses/c1/lms/folder`, () => {
      asked('folder')
      return HttpResponse.json({})
    }),
  )
  const queryClient = newQueryClient()
  await prefetchUiPrefs(queryClient, ['canvas-tab.'])
  const scope: Scope = { kind: 'course', programId: 'p1', courseId: 'c1' }
  prefetchCanvasPage(scope, queryClient, {
    preload: false,
    search: { tab: 'announcements', ref: 'a1' },
  })
  await waitFor(() => expect(asked).toHaveBeenCalledWith('announcements'))
  expect(asked).not.toHaveBeenCalledWith('folder')
})

test('the menu mirrors Canvas: native views, external tools, unknown tabs; discussions hidden', () => {
  const entries = navEntries(NAV)
  expect(entries.map((e) => e.label)).toEqual([
    'Home',
    'Announcements',
    'Assignments & grades',
    'Files',
    'Modules',
    'Pages',
    'Syllabus',
    'Piazza',
    'Collaborations',
  ])
  expect(entries.find((e) => e.label === 'Piazza')).toMatchObject({
    kind: 'external',
    key: 'tab:context_external_tool_7',
  })
  expect(entries.find((e) => e.label === 'Collaborations')?.kind).toBe('unknown')
  // Grades and quizzes open the one assignments view.
  expect(resolveLocation({ tab: 'grades' }, entries)).toMatchObject({
    kind: 'native',
    view: 'assignments',
  })
  expect(resolveLocation({ tab: 'quizzes' }, entries)).toMatchObject({ view: 'assignments' })
  expect(resolveLocation({ tab: 'tab:gone' }, entries)).toMatchObject({
    kind: 'native',
    view: 'home',
  })
})

test.each([
  ['wiki', 'front_page'],
  ['modules', 'modules'],
  ['syllabus', 'syllabus'],
  ['assignments', 'assignments'],
  ['feed', 'announcements'],
  [null, 'modules'],
] as const)('default_view %s opens %s', (value, view) => {
  expect(homeView(value)).toBe(view)
})

// --- availability ----------------------------------------------------------------------------

function PageStatus() {
  const statuses = usePageStatuses(SCOPE)
  return <p>{statuses.map((s) => `${s.page.id}:${s.status}`).join(',')}</p>
}

test.each([
  ['a Canvas link', [LINK], 'available'],
  ['no link', [], 'unavailable'],
  ['a link to another platform', [{ ...LINK, provider: 'moodle' }], 'unavailable'],
  ['a link of another course only', [{ ...LINK, course_id: 'c2' }], 'unavailable'],
])('the Canvas page with %s is %s', async (_, items, expected) => {
  server.use(http.get(`${API}/programs/p1/lms-links`, () => HttpResponse.json({ items })))
  renderWithQuery(
    <ModuleRegistry value={[canvasTab]}>
      <PageStatus />
    </ModuleRegistry>,
  )
  expect(screen.getByText('canvas:pending')).toBeInTheDocument()
  expect(await screen.findByText(`canvas:${expected}`)).toBeInTheDocument()
})

// --- the page --------------------------------------------------------------------------------

test('the home of a feed course lists announcements; HTML is cleaned and Canvas links open in place', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms/pages/rooms`, () =>
      HttpResponse.json({
        external_id: '9',
        ref: 'rooms',
        title: 'Exam rooms',
        html: '<p>BA 1130</p>',
        web_url: 'https://q.utoronto.ca/courses/101/pages/rooms',
      }),
    ),
  )
  const { router } = renderPage()
  const nav = await screen.findByRole('navigation', { name: 'Course menu' })
  expect(within(nav).getByRole('button', { name: 'Files' })).toBeInTheDocument()
  expect(within(nav).queryByRole('button', { name: 'Discussions' })).toBeNull()
  expect(within(nav).getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page')

  await userEvent.click(
    await screen.findByRole('button', {
      name: /Midterm room change/,
    }),
  )
  expect(router.state.location.search).toMatchObject({ tab: 'announcements', ref: 'a1' })
  await waitFor(() =>
    expect(puts).toHaveBeenCalledWith('canvas-tab.location.c1', {
      tab: 'announcements',
      ref: 'a1',
    }),
  )
  expect(document.querySelector('script')).toBeNull()

  await userEvent.click(screen.getByRole('link', { name: 'rooms page' }))
  expect(await screen.findByText('BA 1130')).toBeInTheDocument()
  expect(router.state.location.search).toMatchObject({ tab: 'pages', ref: 'rooms' })
})

test('the display setting picks the look of Canvas HTML; the menu switches it on the page', async () => {
  display = 'original'
  server.use(
    http.get(`${API}/courses/c1/lms/announcements`, () =>
      HttpResponse.json({
        ...ANNOUNCEMENTS,
        items: [
          {
            ...ANNOUNCEMENTS.items[0],
            html: '<p style="color: rgb(0, 42, 92); position: fixed">Bring a pencil</p>',
            text: 'Bring a pencil',
          },
        ],
      }),
    ),
  )
  renderPage('/?tab=announcements&ref=a1')
  const text = await screen.findByText('Bring a pencil')
  expect(text).toHaveAttribute('style', 'color: rgb(0, 42, 92);')

  await userEvent.click(screen.getByRole('button', { name: 'Display: Canvas style' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Simplified' }))
  await waitFor(() => expect(screen.getByText('Bring a pencil')).not.toHaveAttribute('style'))
})

test('a wiki course opens on its front page', async () => {
  const refs: string[] = []
  server.use(
    http.get(`${API}/courses/c1/lms`, () => HttpResponse.json(overview('wiki'))),
    http.get(`${API}/courses/c1/lms/pages/:ref`, ({ params }) => {
      refs.push(String(params.ref))
      return HttpResponse.json({
        external_id: '2',
        ref: 'welcome',
        title: 'Welcome',
        front_page: true,
        html: '<p>Hello class</p>',
      })
    }),
  )
  renderPage()
  expect(await screen.findByText('Hello class')).toBeInTheDocument()
  expect(refs).toEqual(['@front'])
})

test('a wiki course without a front page shows its modules', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms`, () => HttpResponse.json(overview('wiki'))),
    http.get(`${API}/courses/c1/lms/pages/:ref`, () => {
      const { status, body } = apiError('lms.not_found', 404)
      return HttpResponse.json(body, { status })
    }),
    http.get(`${API}/courses/c1/lms/modules`, () =>
      HttpResponse.json({
        items: [{ external_id: 'm1', name: 'Week 1', position: 1, item_count: 0 }],
        truncated: false,
      }),
    ),
  )
  renderPage()
  expect(await screen.findByText('Week 1')).toBeInTheDocument()
})

test('an item this account may not see points to Canvas, not to the API token', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms/syllabus`, () => {
      const { status, body } = apiError('lms.forbidden', 403)
      return HttpResponse.json(body, { status })
    }),
  )
  renderPage('/?tab=syllabus')
  const alert = await screen.findByRole('alert')
  expect(within(alert).getByText("You can't view this")).toBeInTheDocument()
  expect(within(alert).getByRole('button', { name: 'Open in Canvas' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open connection settings' })).toBeNull()
})

test('tabs the app cannot show open straight in Canvas; a link to one gets a launch card', async () => {
  renderPage('/?tab=tab:context_external_tool_7')
  expect(
    await screen.findByText('This is an external tool. It only runs inside Canvas.'),
  ).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Launch in Canvas' })).toHaveAttribute(
    'href',
    'https://q.utoronto.ca/courses/101/external',
  )
  const nav = screen.getByRole('navigation', { name: 'Course menu' })
  expect(within(nav).getByRole('button', { name: 'Collaborations' })).toHaveAttribute(
    'href',
    'https://q.utoronto.ca/courses/101/unknown',
  )
})

test('the remembered place is restored and put in the URL', async () => {
  saved = { 'canvas-tab.location.c1': { tab: 'syllabus' } }
  server.use(
    http.get(`${API}/courses/c1/lms/syllabus`, () =>
      HttpResponse.json({ html: '<p>Grading: 40% final</p>', web_url: null }),
    ),
  )
  const { router } = renderPage()
  expect(await screen.findByText('Grading: 40% final')).toBeInTheDocument()
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'syllabus' }))
})

test('a link with a place wins over the remembered one and is remembered', async () => {
  saved = { 'canvas-tab.location.c1': { tab: 'syllabus' } }
  const { router } = renderPage('/?tab=announcements')
  expect(await screen.findByRole('button', { name: /Midterm room change/ })).toBeInTheDocument()
  await waitFor(() =>
    expect(puts).toHaveBeenCalledWith('canvas-tab.location.c1', { tab: 'announcements' }),
  )
  expect(router.state.location.search).toMatchObject({ tab: 'announcements' })
})

test('an invalid token leads to the connection settings', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms`, () => {
      const { status, body } = apiError('lms.invalid_credentials', 400)
      return HttpResponse.json(body, { status })
    }),
  )
  renderPage()
  expect(
    await screen.findByRole('button', { name: 'Open connection settings' }),
  ).toBeInTheDocument()
})

function assignmentHandlers(body: (path: string, body: unknown) => void) {
  return [
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [
          {
            external_id: 'x1',
            name: 'Lab 1',
            group_id: 'g1',
            group_name: 'Labs',
            group_weight: 20,
            points: 10,
            imported_as: null,
            import_action: 'import',
            state: 'unsubmitted',
            due_state: 'none',
          },
          {
            external_id: 'x2',
            name: 'Lab 2',
            group_id: 'g1',
            group_name: 'Labs',
            points: 10,
            imported_as: { kind: 'assessment', id: 'as1' },
            import_action: null,
            state: 'unsubmitted',
            due_state: 'none',
          },
          {
            external_id: 'x3',
            name: 'Reading',
            group_id: 'g1',
            group_name: 'Labs',
            points: 0,
            imported_as: { kind: 'task', id: 't3' },
            import_action: 'add_to_gradebook',
            state: 'unsubmitted',
            due_state: 'none',
          },
        ],
        new_ids: ['x1'],
        truncated: false,
      }),
    ),
    http.post(`${API}/courses/c1/lms/imports\\::kind`, async ({ request, params }) => {
      body(String(params.kind), await request.json())
      return HttpResponse.json({
        session_id: 's1',
        program_id: 'p1',
        count: 1,
      })
    }),
  ]
}

test('ticked assignments open the import review', async () => {
  const body = vi.fn<(path: string, body: unknown) => void>()
  server.use(...assignmentHandlers(body))
  renderPage('/?tab=assignments')
  expect(await screen.findByText('Weight 20%')).toBeInTheDocument()
  // An imported row says where it is in Semestra, linking there, and cannot be ticked again.
  const lab2 = screen.getByText('Lab 2').closest('tr')!
  expect(within(lab2).getByRole('link', { name: 'In gradebook' })).toHaveAttribute(
    'href',
    '/p/p1/c/c1/grades?assessment=as1',
  )
  const lab1 = screen.getByText('Lab 1').closest('tr')!
  expect(within(lab1).getByText('Not added')).toBeInTheDocument()
  expect(within(lab2).getByRole('checkbox', { name: 'Select Lab 2' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  // The actions take the filters' place once something is ticked.
  const toolbar = screen.getByRole('toolbar', { name: 'Actions on the selected assignments' })
  expect(toolbar).toHaveAttribute('inert')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Select Lab 1' }))
  expect(toolbar).not.toHaveAttribute('inert')
  expect(within(toolbar).getByText('1 selected')).toBeInTheDocument()
  await userEvent.click(within(toolbar).getByRole('button', { name: 'Import' }))
  await waitFor(() => expect(body).toHaveBeenCalledWith('assignments', { external_ids: ['x1'] }))
  expect(openImport).toHaveBeenCalledWith(
    expect.objectContaining({ programId: 'p1', source: 'session', sessionId: 's1' }),
  )
})

test('a folded group leaves the selection and the import, and its ticks come back when it opens', async () => {
  const body = vi.fn<(path: string, body: unknown) => void>()
  server.use(...assignmentHandlers(body))
  renderPage('/?tab=assignments')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Select Lab 1' }))
  expect(screen.getByText('1 selected')).toBeInTheDocument()
  const group = screen.getByRole('button', { name: /^Labs/ })
  await userEvent.click(group)
  expect(screen.queryByText('1 selected')).not.toBeInTheDocument()
  expect(
    screen.getByRole('toolbar', { name: 'Actions on the selected assignments' }),
  ).toHaveAttribute('inert')
  expect(screen.queryByRole('checkbox', { name: 'Select group Labs' })).not.toBeInTheDocument()
  await userEvent.click(group)
  expect(screen.getByText('1 selected')).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: 'Select Lab 1' })).toBeChecked()
  const toolbar = screen.getByRole('toolbar', { name: 'Actions on the selected assignments' })
  await userEvent.click(within(toolbar).getByRole('button', { name: 'Import' }))
  await waitFor(() => expect(body).toHaveBeenCalledWith('assignments', { external_ids: ['x1'] }))
})

test('ticking an assignment renders its row, not the table', async () => {
  server.use(...assignmentHandlers(vi.fn()))
  renderPage('/?tab=assignments')
  await screen.findByRole('checkbox', { name: 'Select Lab 1' })
  await whenIdle()
  const renders = await countRenders(() =>
    userEvent.click(screen.getByRole('checkbox', { name: 'Select Lab 1' })),
  )
  expect(screen.getByText('1 selected')).toBeInTheDocument()
  expect(renders.get('AssignmentTable')).toBe(0)
  expect(renders.get('AssignmentRow')).toBe(1)
  // Its own box, its group's and the header's.
  expect(renders.get('SelectCheckbox')).toBe(3)
})

test('each assignment shows the state and due state the server gives it', async () => {
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString()
  const gone = new Date(Date.now() - 3 * 86_400_000).toISOString()
  const row = (
    id: string,
    name: string,
    [state, dueState]: [string, string],
    submission: Record<string, unknown>,
    dueAt: string | null = soon,
  ) => ({
    external_id: id,
    name,
    group_id: 'g1',
    group_name: 'Labs',
    points: 10,
    due_at: dueAt,
    online: state !== 'offline',
    imported_as: null,
    import_action: 'import',
    state,
    // The server's marks for it (M09 3b marks), from the platform's flags.
    marks: (['missing', 'late'] as const).filter(
      (mark) => submission[mark] === true && !(mark === 'missing' && state === 'missing'),
    ),
    due_state: dueState,
    submission: { missing: false, late: false, excused: false, ...submission },
  })
  server.use(
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [
          row('e1', 'Excused lab', ['excused', 'none'], { status: 'excused', excused: true }),
          row('z1', 'Zeroed lab', ['graded', 'none'], {
            status: 'graded',
            missing: true,
            score: 0,
          }),
          row('l1', 'Late lab', ['submitted', 'none'], { status: 'submitted', late: true }),
          row('p1', 'Paper lab', ['offline', 'upcoming'], { status: 'unsubmitted' }),
          row('q1', 'Paper quiz', ['offline', 'past'], { status: 'unsubmitted' }, gone),
          row('n1', 'Paper essay', ['offline', 'none'], { status: 'unsubmitted' }, null),
          row(
            'm1',
            'Missed lab',
            ['missing', 'overdue'],
            { status: 'unsubmitted', missing: true },
            gone,
          ),
          row('d1', 'Overdue lab', ['unsubmitted', 'overdue'], { status: 'unsubmitted' }, gone),
          row('o1', 'Open lab', ['unsubmitted', 'upcoming'], { status: 'unsubmitted' }),
        ],
        new_ids: [],
        truncated: false,
      }),
    ),
    // A practice quiz has no assignment behind it: no state, and in no filter but All.
    http.get(`${API}/courses/c1/lms/quizzes`, () =>
      HttpResponse.json({
        items: [{ external_id: 'pq1', title: 'Practice quiz', due_at: soon, import_action: null }],
        truncated: false,
      }),
    ),
  )
  renderPage('/?tab=assignments')
  const cell = async (name: string) => within((await screen.findByText(name)).closest('tr')!)
  expect((await cell('Excused lab')).getByText('Excused')).toBeInTheDocument()
  // A zero for missing it: graded, with the missing marker beside it.
  expect((await cell('Zeroed lab')).getByText('Graded')).toBeInTheDocument()
  expect((await cell('Zeroed lab')).getByText('Missing')).toBeInTheDocument()
  expect((await cell('Late lab')).getByText('Late')).toBeInTheDocument()
  // How it is handed in is in its details: beside the due badge it would crowd the next column.
  // Without a due date there is no badge, so it says so here.
  expect((await cell('Paper lab')).queryByText('No online submission')).toBeNull()
  expect((await cell('Paper essay')).getByText('No online submission')).toBeInTheDocument()
  expect((await cell('Paper lab')).getByText(/Due in/)).toBeInTheDocument()
  expect((await cell('Paper quiz')).getByText('Past due')).toBeInTheDocument()
  expect((await cell('Missed lab')).getByText('Missing')).toBeInTheDocument()
  expect((await cell('Missed lab')).queryByText('Overdue')).toBeNull()
  expect((await cell('Overdue lab')).getByText('Overdue')).toBeInTheDocument()
  expect((await cell('Open lab')).getByText(/Due in/)).toBeInTheDocument()
  expect((await cell('Practice quiz')).queryByText(/Due in|Not submitted/)).toBeNull()
  const all = [
    'Practice quiz',
    'Excused lab',
    'Zeroed lab',
    'Late lab',
    'Paper lab',
    'Paper quiz',
    'Missed lab',
    'Overdue lab',
    'Open lab',
  ]
  const shown = () => all.filter((name) => screen.queryByText(name) !== null)
  // The gradebook's four filters: a missing one is still to do; work handed in off the platform
  // waits for its grade once its due date is past; an excused one is only in All.
  await userEvent.click(screen.getByRole('button', { name: 'Graded' }))
  expect(shown()).toEqual(['Zeroed lab'])
  await userEvent.click(screen.getByRole('button', { name: 'Awaiting grade' }))
  expect(shown()).toEqual(['Late lab', 'Paper quiz'])
  await userEvent.click(screen.getByRole('button', { name: 'To do' }))
  expect(shown()).toEqual(['Paper lab', 'Missed lab', 'Overdue lab', 'Open lab'])
})

test('assignments without a due date or a score go last whichever way the column sorts', async () => {
  const row = (id: string, name: string, dueAt: string | null, score: number | null) => ({
    external_id: id,
    name,
    group_id: 'g1',
    group_name: 'Labs',
    points: 10,
    due_at: dueAt,
    imported_as: null,
    import_action: 'import',
    state: score === null ? 'unsubmitted' : 'graded',
    due_state: 'none',
    submission: { status: score === null ? 'unsubmitted' : 'graded', score },
  })
  server.use(
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [
          row('a', 'Lab A', '2026-02-01T00:00:00Z', 6),
          row('b', 'Lab B', null, null),
          row('c', 'Lab C', '2026-01-01T00:00:00Z', 9),
        ],
        new_ids: [],
        truncated: false,
      }),
    ),
    http.get(`${API}/courses/c1/lms/quizzes`, () =>
      HttpResponse.json({ items: [], truncated: false }),
    ),
  )
  renderPage('/?tab=assignments')
  await screen.findByText('Lab B')
  const order = () => screen.getAllByText(/^Lab [ABC]$/).map((cell) => cell.textContent)
  // Earliest first, then the latest first.
  await userEvent.click(screen.getByRole('button', { name: 'Due' }))
  expect(order()).toEqual(['Lab C', 'Lab A', 'Lab B'])
  await userEvent.click(screen.getByRole('button', { name: 'Due' }))
  expect(order()).toEqual(['Lab A', 'Lab C', 'Lab B'])
  // The highest score first, then the lowest.
  await userEvent.click(screen.getByRole('button', { name: 'Score' }))
  expect(order()).toEqual(['Lab C', 'Lab A', 'Lab B'])
  await userEvent.click(screen.getByRole('button', { name: 'Score' }))
  expect(order()).toEqual(['Lab A', 'Lab C', 'Lab B'])
})

test('a first assignment without a due date does not decide the direction of the Due column', async () => {
  const row = (id: string, name: string, dueAt: string | null) => ({
    external_id: id,
    name,
    group_id: 'g1',
    group_name: 'Labs',
    points: 10,
    due_at: dueAt,
    imported_as: null,
    import_action: 'import',
    state: 'unsubmitted',
    due_state: 'none',
  })
  server.use(
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [
          row('a', 'Lab A', null),
          row('b', 'Lab B', '2026-02-01T00:00:00Z'),
          row('c', 'Lab C', '2026-01-01T00:00:00Z'),
        ],
        new_ids: [],
        truncated: false,
      }),
    ),
    http.get(`${API}/courses/c1/lms/quizzes`, () =>
      HttpResponse.json({ items: [], truncated: false }),
    ),
  )
  renderPage('/?tab=assignments')
  await screen.findByText('Lab A')
  const order = () => screen.getAllByText(/^Lab [ABC]$/).map((cell) => cell.textContent)
  await userEvent.click(screen.getByRole('button', { name: 'Due' }))
  expect(order()).toEqual(['Lab C', 'Lab B', 'Lab A'])
  await userEvent.click(screen.getByRole('button', { name: 'Due' }))
  expect(order()).toEqual(['Lab B', 'Lab C', 'Lab A'])
})

test('a to-do can join the gradebook through the review', async () => {
  const body = vi.fn<(path: string, body: unknown) => void>()
  server.use(...assignmentHandlers(body))
  renderPage('/?tab=assignments')
  const reading = (await screen.findByText('Reading')).closest('tr')!
  expect(within(reading).getByRole('link', { name: 'In Tasks' })).toHaveAttribute(
    'href',
    '/p/p1/c/c1/tasks',
  )
  await userEvent.click(within(reading).getByRole('button', { name: 'More for Reading' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Add to gradebook' }))
  await waitFor(() => expect(body).toHaveBeenCalledWith('gradebook', { external_ids: ['x3'] }))
  expect(openImport).toHaveBeenCalledWith(
    expect.objectContaining({ programId: 'p1', source: 'session', sessionId: 's1' }),
  )
})

test('a module file can be saved to the course files', async () => {
  const saves = vi.fn<(url: string) => void>()
  server.use(
    http.get(`${API}/courses/c1/lms/modules`, () =>
      HttpResponse.json({
        items: [{ external_id: 'm1', name: 'Week 1', position: 1, item_count: 1 }],
        truncated: false,
      }),
    ),
    http.get(`${API}/courses/c1/lms/modules/m1/items`, () =>
      HttpResponse.json({
        items: [
          {
            external_id: 'i1',
            title: 'Slides.pdf',
            kind: 'file',
            target: { kind: 'file', ref: 'f1' },
          },
        ],
        truncated: false,
      }),
    ),
    http.post(`${API}/courses/c1/lms/files/f1\\:save`, ({ request }) => {
      saves(request.url)
      return HttpResponse.json({ file_item_id: 'fi1', name: 'Slides.pdf', stored: true })
    }),
  )
  renderPage('/?tab=modules&ref=m1')
  await userEvent.click(await screen.findByRole('button', { name: 'Save Slides.pdf in Semestra' }))
  await waitFor(() => expect(saves).toHaveBeenCalled())
  expect(screen.getByRole('button', { name: 'Download Slides.pdf' })).toHaveAttribute(
    'href',
    `${API}/courses/c1/lms/files/f1/content?download=true`,
  )
})

test('reading the syllabus opens its review', async () => {
  const started = vi.fn<() => void>()
  server.use(
    http.get(`${API}/courses/c1/lms/syllabus`, () =>
      HttpResponse.json({ html: '<p>Grading: 40% final</p>', web_url: null }),
    ),
    http.post(`${API}/courses/c1/lms/imports\\:syllabus`, () => {
      started()
      return HttpResponse.json({ session_id: 's2', program_id: 'p1', count: 0 })
    }),
  )
  renderPage('/?tab=syllabus')
  await userEvent.click(await screen.findByRole('button', { name: 'Read syllabus' }))
  await waitFor(() =>
    expect(openImport).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'session', sessionId: 's2' }),
    ),
  )
  expect(started).toHaveBeenCalledOnce()
})

test('opening an unread announcement marks it read', async () => {
  const reads = vi.fn<() => void>()
  server.use(
    http.post(`${API}/courses/c1/lms/announcements/a1\\:read`, () => {
      reads()
      return HttpResponse.json({ ...ANNOUNCEMENTS.items[0], unread: false })
    }),
  )
  renderPage('/?tab=announcements&ref=a1')
  expect(await screen.findByRole('heading', { name: 'Midterm room change' })).toBeInTheDocument()
  await waitFor(() => expect(reads).toHaveBeenCalledOnce())
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(await screen.findByText('Midterm room change')).toBeInTheDocument()
  expect(screen.queryByText('Unread')).toBeNull()
})

test('an announcement lists its attachments: the course copy, or the file on Canvas', async () => {
  const attached = {
    ...ANNOUNCEMENTS.items[0],
    unread: false,
    attachments: [
      {
        external_id: 'f1',
        name: 'Rooms.pdf',
        mime_type: 'application/pdf',
        size_bytes: 2048,
        file: { kind: 'file', id: 'i1', course_id: 'c1', folder_id: null },
      },
      { external_id: 'f2', name: 'Seating.xlsx', mime_type: null, size_bytes: null, file: null },
    ],
  }
  server.use(
    http.get(`${API}/courses/c1/lms/announcements`, () =>
      HttpResponse.json({ ...ANNOUNCEMENTS, items: [attached] }),
    ),
  )
  renderPage('/?tab=announcements&ref=a1')
  const copy = (await screen.findByText('Rooms.pdf')).closest('a')!
  expect(copy).toHaveAttribute('href', expect.stringContaining('/p/p1/c/c1/files'))
  const online = screen.getByText('Seating.xlsx').closest('a')!
  expect(online).toHaveAttribute(
    'href',
    expect.stringContaining('/courses/c1/lms/files/f2/content'),
  )
  expect(online).toHaveAttribute('target', '_blank')
})

test('an assignment opens its details over the list', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [
          {
            external_id: 'x1',
            name: 'Essay',
            points: 20,
            imported_as: null,
            import_action: 'import',
            state: 'unsubmitted',
            due_state: 'none',
          },
        ],
        truncated: false,
      }),
    ),
  )
  const { router } = renderPage('/?tab=assignments')
  await userEvent.click(await screen.findByText('Essay'))
  expect(router.state.location.search).toEqual({ tab: 'assignments', assignment: 'c1:x1' })
})

test('modules show progress, prerequisites, locks and what finishing an item takes', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms/modules`, () =>
      HttpResponse.json({
        items: [
          { external_id: 'm1', name: 'Week 1', position: 1, item_count: 1, state: 'completed' },
          {
            external_id: 'm2',
            name: 'Week 2',
            position: 2,
            item_count: 1,
            state: 'locked',
            prerequisite_module_ids: ['m1'],
            require_sequential_progress: true,
          },
        ],
        truncated: false,
      }),
    ),
    http.get(`${API}/courses/c1/lms/modules/m2/items`, () =>
      HttpResponse.json({
        items: [
          {
            external_id: 'i2',
            title: 'Quiz 2',
            kind: 'quiz',
            target: { kind: 'quiz', ref: 'q2' },
            locked: true,
            lock_explanation: 'Finish Week 1 first.',
            completion: { type: 'min_score', min_score: 7, completed: false },
            due_at: '2026-01-10T12:00:00Z',
            due_state: 'overdue',
          },
        ],
        truncated: false,
      }),
    ),
  )
  renderPage('/?tab=modules&ref=m2')
  expect(await screen.findByText('Completed')).toBeInTheDocument()
  expect(screen.getByText('Locked')).toBeInTheDocument()
  expect(
    await screen.findByText('Finish first: Week 1 · Items must be done in order'),
  ).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Finish Week 1 first.' })).toBeInTheDocument()
  // Past due and not done, as the server says (table 3d): the mark and the date say so in red.
  expect(screen.getByRole('button', { name: 'Score at least 7: Overdue' })).toBeInTheDocument()
})

test('inline module items show without asking for them again', async () => {
  const itemReads = vi.fn<() => void>()
  server.use(
    http.get(`${API}/courses/c1/lms/modules`, () =>
      HttpResponse.json({
        items: [
          {
            external_id: 'm1',
            name: 'Week 1',
            position: 1,
            item_count: 1,
            items: [{ external_id: 'i1', title: 'Reading list', kind: 'page' }],
          },
        ],
        truncated: false,
      }),
    ),
    http.get(`${API}/courses/c1/lms/modules/:id/items`, () => {
      itemReads()
      return HttpResponse.json({ items: [], truncated: false })
    }),
  )
  renderPage('/?tab=modules&ref=m1')
  expect(await screen.findByText('Reading list')).toBeInTheDocument()
  expect(itemReads).not.toHaveBeenCalled()
})

test('Refresh drops the course cache once; later reads use the cache again', async () => {
  const refreshes = vi.fn<() => void>()
  const reads: string[] = []
  server.use(
    http.post(`${API}/courses/c1/lms\\:refresh`, () => {
      refreshes()
      return HttpResponse.json({ course_id: 'c1', link: LINK, program_connection_id: 'k1' })
    }),
    http.get(`${API}/courses/c1/lms/announcements`, ({ request }) => {
      reads.push(new URL(request.url).search)
      return HttpResponse.json(ANNOUNCEMENTS)
    }),
  )
  renderPage('/?tab=announcements')
  await screen.findByRole('button', { name: /Midterm room change/ })
  const nav = screen.getByRole('navigation', { name: 'Course menu' })
  await userEvent.click(within(nav).getByRole('button', { name: 'Refresh' }))
  await waitFor(() => expect(reads).toHaveLength(2))
  expect(refreshes).toHaveBeenCalledOnce()
  expect(reads).toEqual(['', ''])
})

test('a refresh that fails keeps what the view showed under the notice', async () => {
  let fail = false
  server.use(
    http.post(`${API}/courses/c1/lms\\:refresh`, () =>
      HttpResponse.json({ course_id: 'c1', link: LINK, program_connection_id: 'k1' }),
    ),
    http.get(`${API}/courses/c1/lms/announcements`, () => {
      if (!fail) return HttpResponse.json(ANNOUNCEMENTS)
      const { status, body } = apiError('lms.rate_limited', 429)
      return HttpResponse.json(body, { status })
    }),
  )
  renderPage('/?tab=announcements')
  await screen.findByRole('button', { name: /Midterm room change/ })
  fail = true
  const nav = screen.getByRole('navigation', { name: 'Course menu' })
  await userEvent.click(within(nav).getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible()
  expect(screen.getByRole('button', { name: /Midterm room change/ })).toBeVisible()
})

test('the files tab browses folders and searches by name', async () => {
  const root = {
    external_id: 'f0',
    name: 'course files',
    path: '',
    files_count: 0,
    folders_count: 1,
  }
  const lectures = {
    external_id: 'f1',
    name: 'Lectures',
    path: 'Lectures',
    parent_id: 'f0',
    files_count: 1,
    folders_count: 0,
  }
  server.use(
    http.get(`${API}/courses/c1/lms/folders`, ({ request }) => {
      const id = new URL(request.url).searchParams.get('folder_id')
      return HttpResponse.json(
        id === 'f1'
          ? {
              folder: lectures,
              trail: [root, lectures],
              folders: [],
              files: [{ external_id: 'd1', name: 'week1.pptx', size_bytes: 2048 }],
            }
          : { folder: root, trail: [root], folders: [lectures], files: [] },
      )
    }),
    http.get(`${API}/courses/c1/lms/files`, () =>
      HttpResponse.json({
        items: [{ external_id: 'd9', name: 'syllabus.docx' }],
        truncated: false,
      }),
    ),
  )
  renderPage('/?tab=files')
  await userEvent.click(await screen.findByRole('button', { name: /Lectures/ }))
  expect(await screen.findByText('week1.pptx')).toBeInTheDocument()
  const trail = screen.getByRole('navigation', { name: 'breadcrumb' })
  expect(within(trail).getByRole('button', { name: 'Files' })).toBeInTheDocument()
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search course files' }), 'syl')
  expect(await screen.findByText('syllabus.docx')).toBeInTheDocument()
})

test('files of unknown size go last whichever way the size sorts', async () => {
  const root = { external_id: 'f0', name: 'course files', path: '', files_count: 3 }
  server.use(
    http.get(`${API}/courses/c1/lms/folders`, () =>
      HttpResponse.json({
        folder: root,
        trail: [root],
        folders: [],
        files: [
          { external_id: 'd1', name: 'big.pdf', size_bytes: 2048 },
          { external_id: 'd2', name: 'unknown.pdf', size_bytes: null },
          { external_id: 'd3', name: 'small.pdf', size_bytes: 100 },
        ],
      }),
    ),
  )
  renderPage('/?tab=files')
  await screen.findByText('unknown.pdf')
  const order = () => screen.getAllByText(/\.pdf$/).map((cell) => cell.textContent)
  await userEvent.click(screen.getByRole('button', { name: 'Size' }))
  expect(order()).toEqual(['big.pdf', 'small.pdf', 'unknown.pdf'])
  await userEvent.click(screen.getByRole('button', { name: 'Size' }))
  expect(order()).toEqual(['small.pdf', 'big.pdf', 'unknown.pdf'])
})

test('the updated column lists the most recent files first, then the oldest', async () => {
  const root = { external_id: 'f0', name: 'course files', path: '', files_count: 3 }
  server.use(
    http.get(`${API}/courses/c1/lms/folders`, () =>
      HttpResponse.json({
        folder: root,
        trail: [root],
        folders: [],
        files: [
          { external_id: 'd1', name: 'old.pdf', updated_at: '2026-01-01T00:00:00Z' },
          { external_id: 'd2', name: 'new.pdf', updated_at: '2026-03-01T00:00:00Z' },
          { external_id: 'd3', name: 'never.pdf', updated_at: null },
        ],
      }),
    ),
  )
  renderPage('/?tab=files')
  await screen.findByText('never.pdf')
  const order = () => screen.getAllByText(/\.pdf$/).map((cell) => cell.textContent)
  await userEvent.click(screen.getByRole('button', { name: 'Updated' }))
  expect(order()).toEqual(['new.pdf', 'old.pdf', 'never.pdf'])
  await userEvent.click(screen.getByRole('button', { name: 'Updated' }))
  expect(order()).toEqual(['old.pdf', 'new.pdf', 'never.pdf'])
})

test('a PowerPoint opens as text, slide by slide', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms/files/d1`, () =>
      HttpResponse.json({
        external_id: 'd1',
        name: 'week1.pptx',
        mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      }),
    ),
    http.get(`${API}/courses/c1/lms/files/d1/preview`, () =>
      HttpResponse.json({
        name: 'week1.pptx',
        mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        kind: 'pptx',
        pages: ['# Intro', 'Pointers'],
        truncated: false,
      }),
    ),
    http.get(`${API}/courses/c1/lms/folders`, () =>
      HttpResponse.json({
        folder: { external_id: 'f0', name: 'course files', path: '' },
        trail: [],
        folders: [],
        files: [{ external_id: 'd1', name: 'week1.pptx' }],
      }),
    ),
  )
  renderPage('/?tab=files')
  await userEvent.click(await screen.findByRole('button', { name: 'week1.pptx' }))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByRole('heading', { name: 'Intro' })).toBeInTheDocument()
  expect(within(dialog).getByText('Slide 2')).toBeInTheDocument()
  expect(within(dialog).getByText('Pointers')).toBeInTheDocument()
})

test('a PDF the platform will not hand over leaves no sidebar waiting for its pages', async () => {
  server.use(
    http.get(`${API}/courses/c1/lms/files/d2`, () =>
      HttpResponse.json({ external_id: 'd2', name: 'notes.pdf', mime_type: 'application/pdf' }),
    ),
    http.get(`${API}/courses/c1/lms/files/d2/content`, () =>
      HttpResponse.json({ error: { code: 'lms.forbidden', params: {} } }, { status: 403 }),
    ),
    http.get(`${API}/courses/c1/lms/folders`, () =>
      HttpResponse.json({
        folder: { external_id: 'f0', name: 'course files', path: '' },
        trail: [],
        folders: [],
        files: [{ external_id: 'd2', name: 'notes.pdf' }],
      }),
    ),
  )
  renderPage('/?tab=files')
  await userEvent.click(await screen.findByRole('button', { name: 'notes.pdf' }))
  const dialog = await screen.findByRole('dialog')
  await waitFor(() =>
    expect(within(dialog).queryByRole('button', { name: /sidebar/i })).not.toBeInTheDocument(),
  )
  expect(dialog.querySelector('[aria-busy="true"]')).toBeNull()
})

test('the assignments view tells the age of what the sync kept, not of the course read', async () => {
  const kept = new Date(Date.now() - 3 * 3600_000).toISOString()
  server.use(
    http.get(`${API}/courses/c1/lms`, () =>
      HttpResponse.json({ ...overview(), fetched_at: new Date().toISOString() }),
    ),
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [],
        new_ids: [],
        truncated: false,
        source: 'mirror',
        as_of: kept,
      }),
    ),
  )
  renderPage('/?tab=assignments')
  const nav = await screen.findByRole('navigation', { name: 'Course menu' })
  expect(await within(nav).findByText(/^Updated .*3 hours/)).toBeInTheDocument()
  expect(within(nav).queryByText('Updated just now')).toBeNull()
})
