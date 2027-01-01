import { academicsTermGetWeeksOptions } from '@semestra/api-client/react-query'
import { QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { FileText, NotebookPen } from 'lucide-react'
import { useEffect } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineModule, type ModuleManifest } from '@/app/extensions'
import { ModuleRegistry } from '@/app/registry'
import { PHONE_QUERY } from '@/app/device'
import { COALESCE_MS } from '@/app/realtime'
import auth from '@/modules/auth/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { FakeEventSource } from '@/test-event-source'
import { API, newQueryClient, renderWithRouter, server, user } from '@/test-utils'
import academics from './manifest'
import { TermBasicsSection } from './settings/TermSettings'
import { closeNewTerm, openNewTerm as openNewTermDialog } from './new-term'
import { type World, academicsHandlers, defaultWorld, term } from './test-data'
import { type CourseDraft, TERM_WIZARD_IMPORT_SOURCES, type TermWizardImportSource } from './types'

afterEach(() => {
  sessionStorage.clear()
  // "New term" is an app-wide overlay: one a test left open must not cover the next test's app.
  closeNewTerm()
  vi.unstubAllGlobals()
})

/** A course page for the hotkey test; not available on c2, so switching there opens the overview. */
const notes = defineModule({
  id: 'notes',
  kind: 'plugin',
  name: () => 'Notes',
  description: () => 'Notes',
  icon: NotebookPen,
  pages: [
    {
      id: 'notes',
      scopes: ['course'],
      title: () => 'Notes',
      icon: FileText,
      component: () => <p>Notes page</p>,
      mobile: { component: () => <p>Notes on a phone</p> },
      order: 50,
      isAvailable: (scope) => scope.kind !== 'course' || scope.courseId !== 'c2',
    },
  ],
})

/** A Program page with a phone version. */
const lists = defineModule({
  id: 'lists',
  kind: 'plugin',
  name: () => 'Lists',
  description: () => 'Lists',
  icon: NotebookPen,
  pages: [
    {
      id: 'lists',
      scopes: ['program'],
      title: () => 'Lists',
      icon: FileText,
      component: () => <p>Lists page</p>,
      mobile: { component: () => <p>Lists on a phone</p>, tab: { order: 0 } },
      order: 60,
    },
  ],
})

const openAssistant = vi.fn<() => void>()
// The conversation the fake page shows, which the Sem tab goes back to.
let semSession: string | null = null
const semListeners = new Set<() => void>()

function SemOnAPhone({ sessionId }: { sessionId: string | null }) {
  useEffect(() => {
    semSession = sessionId
    for (const listener of semListeners) listener()
  }, [sessionId])
  return <p>Sem on a phone: {sessionId ?? 'new'}</p>
}

/** An assistant with a full page and a side panel. */
const assistant = defineModule({
  id: 'assistant',
  kind: 'core',
  name: () => 'Sem',
  description: () => 'Sem',
  icon: NotebookPen,
  assistant: {
    open: openAssistant,
    panel: { subscribe: () => () => {}, isOpen: () => false },
    page: {
      subscribe: (listener) => {
        semListeners.add(listener)
        return () => void semListeners.delete(listener)
      },
      sessionId: () => semSession,
    },
    Dock: ({ children }) => <>{children}</>,
    mobile: SemOnAPhone,
  },
})

let world: World
beforeEach(() => {
  world = defaultWorld()
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/plugins/catalog`, () =>
      HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      ),
    ),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    http.get(`${API}/layouts/boards/:kind/:id`, () =>
      HttpResponse.json({
        scope_type: 'program',
        scope_id: 'p1',
        customized: false,
        updated_at: null,
        cards: [],
      }),
    ),
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    // The Account group of the settings, which opens first.
    http.get(`${API}/account/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/account/tokens`, () => HttpResponse.json({ items: [] })),
    // Pages these tests open on the way (a term's calendar, Sem's conversations), empty.
    http.get(`${API}/programs/:id/calendar`, () =>
      HttpResponse.json({
        timezone: 'America/Toronto',
        start: '2025-08-31',
        end: '2025-09-07',
        items: [],
        weeks: [],
        breaks: [],
      }),
    ),
    http.get(`${API}/agent/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/routines`, () => HttpResponse.json({ items: [] })),
    ...academicsHandlers(world),
  )
})

function mount(path: string, extra: ModuleManifest[] = []) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const view = render(
    <ModuleRegistry value={[auth, settings, academics, notes, lists, assistant, ...extra]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  return { router, queryClient, ...view }
}

test('/ opens the remembered Program, else the first one', async () => {
  world.programs.push({ ...world.programs[0]!, id: 'p2', name: 'Minor in Music' })
  world.activeProgramId = 'p2'
  const { router } = mount('/')
  // …on its start page, Today by default.
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p2/today'))
})

test('a term start page opens in the term the sidebar shows; "last page" where the user left', async () => {
  world.startPage = 'calendar'
  world.uiState['academics.viewing_term.p1'] = 't1'
  const first = mount('/p/p1')
  await waitFor(() => expect(first.router.state.location.pathname).toBe('/p/p1/t/t1/calendar'))
  first.unmount()

  world.startPage = 'last'
  world.uiState['academics.last_page.p1'] = '/p/p1/c/c2'
  const second = mount('/p/p1')
  await waitFor(() => expect(second.router.state.location.pathname).toBe('/p/p1/c/c2'))
  second.unmount()

  // A course deleted since then sends the user to Today.
  world.uiState['academics.last_page.p1'] = '/p/p1/c/gone'
  const { router } = mount('/p/p1')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
})

test('/ without any Program starts onboarding', async () => {
  world.programs = []
  const { router } = mount('/')
  await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding'))
  expect(await screen.findByRole('heading', { name: 'Welcome to Semestra' })).toBeInTheDocument()
  // Signing up asked for the name.
  expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
})

test('onboarding asks an account made without signing up for its name', async () => {
  world.programs = []
  let me = { ...user, email: null, display_name: '', signs_in: false }
  const saved: unknown[] = []
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(me)),
    http.patch(`${API}/account/profile`, async ({ request }) => {
      const body = (await request.json()) as { display_name: string }
      saved.push(body)
      me = { ...me, ...body }
      return HttpResponse.json(me)
    }),
  )
  const first = mount('/onboarding')
  expect(await screen.findByLabelText('Name')).toHaveValue('')
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByText('Enter a name.')).toBeInTheDocument()
  await userEvent.type(screen.getByLabelText('Name'), ' Sam ')
  expect(screen.queryByText('Enter a name.')).not.toBeInTheDocument()

  // Changing the language starts the page again; what was typed is still there.
  await waitFor(() => expect(world.uiState['onboarding.progress']).toMatchObject({ name: ' Sam ' }))
  first.unmount()
  mount('/onboarding')
  expect(await screen.findByLabelText('Name')).toHaveValue(' Sam ')
  await userEvent.type(screen.getByLabelText('Name'), '{Enter}')
  expect(await screen.findByRole('heading', { name: 'Program' })).toBeInTheDocument()

  // Going back shows the name, and going on again has nothing to save.
  await userEvent.click(await screen.findByRole('button', { name: 'Back' }))
  await screen.findByRole('heading', { name: 'Welcome to Semestra' })
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByRole('heading', { name: 'Program' })).toBeInTheDocument()
  expect(saved).toEqual([{ display_name: 'Sam' }])
})

/** The button with the term's name above the sidebar's pages, which switches the term. */
async function termSwitcher(nav: HTMLElement, name: string) {
  return within(nav).findByRole('button', { name: new RegExp(`^${name}`) })
}

test("the sidebar shows the current term's pages and courses, and leaves other terms out", async () => {
  mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  expect(await termSwitcher(nav, 'Winter 2026')).toBeInTheDocument()
  expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/p/p1/t/t2')
  expect(await within(nav).findByRole('link', { name: /APS105H1/ })).toHaveAttribute(
    'href',
    '/p/p1/c/c1?fromTerm=t2',
  )
  expect(within(nav).queryByRole('link', { name: /Fall 2025/ })).not.toBeInTheDocument()
  expect(within(nav).getAllByRole('link', { name: /ESC180Y1/ })).toHaveLength(1)
  expect(within(nav).queryByText('Pinned')).not.toBeInTheDocument()
})

test('a term the user chose as current replaces the one of today in the sidebar', async () => {
  world.uiState['academics.current_term.p1'] = 't1'
  mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  expect(await termSwitcher(nav, 'Fall 2025')).toBeInTheDocument()
  expect(await within(nav).findByRole('link', { name: /ESC180Y1/ })).toHaveAttribute(
    'href',
    '/p/p1/c/c3?fromTerm=t1',
  )
  expect(within(nav).queryByRole('button', { name: /^Winter 2026/ })).not.toBeInTheDocument()
})

test('a chosen current term that no longer exists falls back to the term of today', async () => {
  world.uiState['academics.current_term.p1'] = 'deleted'
  mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  expect(await termSwitcher(nav, 'Winter 2026')).toBeInTheDocument()
})

test("the Program's summary is at the bottom of the sidebar, titled like its entry", async () => {
  mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  expect(await within(nav).findByRole('link', { name: 'Academic summary' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(within(nav).getByRole('link', { name: 'Terms & courses' })).toBeInTheDocument()
  expect(await screen.findByRole('heading', { level: 1, name: 'Academic summary' })).toBeTruthy()
})

test('another term stays in the sidebar on other pages until the user goes back', async () => {
  const { router } = mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  await userEvent.click(await termSwitcher(nav, 'Winter 2026'))
  const fall = await screen.findByRole('menuitem', { name: /Fall 2025/ })
  expect(fall).toHaveAttribute('href', '/p/p1/t/t1')
  expect(screen.getByRole('menuitem', { name: /Winter 2026\s*Current/ })).toBeInTheDocument()
  await userEvent.click(fall)

  // The term page is titled by its page, names its term and has no tab bar.
  expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
  expect(screen.getByText(/^Fall 2025 ·/)).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Notes' })).not.toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Pin to sidebar' })).toBeInTheDocument()

  // Another page keeps that term in the sidebar.
  await act(() => router.navigate({ href: '/p/p1/summary' }))
  expect(await termSwitcher(nav, 'Fall 2025')).toBeInTheDocument()
  expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/p/p1/t/t1')
  await userEvent.click(
    within(nav).getByRole('button', { name: 'Back to the current term (Winter 2026)' }),
  )
  expect(await termSwitcher(nav, 'Winter 2026')).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/p/p1/summary')
  expect(
    within(nav).queryByRole('button', { name: /Back to the current term/ }),
  ).not.toBeInTheDocument()
})

test('on the icon rail the hidden term switcher lets clicks through to the entry above it', async () => {
  mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  // The label slides up behind the entry above it (`-mt-8`) when the sidebar is folded. The
  // courses' label isn't there then: the rail shows a separator and a Courses entry instead.
  expect(await termSwitcher(nav, 'Winter 2026')).toHaveClass(
    'group-data-[collapsible=icon]:pointer-events-none',
  )
})

test("on the icon rail the term's courses are one entry whose menu opens them", async () => {
  const { router } = mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  await within(nav).findByRole('link', { name: /APS105H1/ })
  await userEvent.keyboard('{Control>}b{/Control}')
  await userEvent.click(await within(nav).findByRole('button', { name: 'Courses' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /APS105H1/ }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c1'))
  expect(within(nav).getByRole('button', { name: 'Courses' })).toHaveAttribute('data-active')
  await userEvent.keyboard('{Control>}b{/Control}')
})

/** Holds the answer of `GET /courses/:id` until `release()`; `title` is what it will say. */
function holdCourse(title: string | null) {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.get(`${API}/courses/:id`, async ({ params }) => {
      await held
      const found = world.courses.find((c) => c.id === params.id)
      if (!found || title === null)
        return HttpResponse.json(
          { error: { code: 'common.not_found', params: {}, request_id: 'r' } },
          { status: 404 },
        )
      return HttpResponse.json({ ...found, title })
    }),
  )
  return release
}

test("a course opened before its own answer shows its name from the sidebar's list, then the answer", async () => {
  const { router } = mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  await within(nav).findByRole('link', { name: /APS105H1/ })
  const release = holdCourse('Fundamentals, renamed')
  await act(() => router.navigate({ href: '/p/p1/c/c1' }))
  // The course's answer is still out: the page header is there, not a spinner over everything.
  expect(await screen.findByRole('heading', { name: 'APS105H1' })).toBeInTheDocument()
  expect(screen.queryByText('Fundamentals, renamed')).not.toBeInTheDocument()
  release()
  // What the server says replaces the list's copy.
  expect(await screen.findByText('Fundamentals, renamed')).toBeInTheDocument()
})

test('a course the list still has but the server no longer does is not shown as if it were there', async () => {
  const { router } = mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  await within(nav).findByRole('link', { name: /APS105H1/ })
  const release = holdCourse(null)
  await act(() => router.navigate({ href: '/p/p1/c/c1' }))
  expect(await screen.findByRole('heading', { name: 'APS105H1' })).toBeInTheDocument()
  release()
  // The real answer decides: the page leaves for the Program (M02 §5.1), the header does not stay.
  await waitFor(() => expect(router.state.location.pathname).not.toBe('/p/p1/c/c1'))
})

test("a past term's course page puts that term in the sidebar, and it stays there", async () => {
  const { router } = mount('/p/p1/c/c3?fromTerm=t1')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  expect(await termSwitcher(nav, 'Fall 2025')).toBeInTheDocument()
  expect(await within(nav).findByRole('link', { name: /ESC180Y1/ })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await act(() => router.navigate({ href: '/p/p1/summary' }))
  expect(await termSwitcher(nav, 'Fall 2025')).toBeInTheDocument()
})

test('a term pinned from its page sits under Pinned, unfolds to its courses and unpins', async () => {
  mount('/p/p1/t/t1')
  await userEvent.click(await screen.findByRole('button', { name: 'Pin to sidebar' }))
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  // While the sidebar shows that term, its pin waits.
  expect(within(nav).queryByText('Pinned')).not.toBeInTheDocument()
  await userEvent.click(
    await within(nav).findByRole('button', { name: 'Back to the current term (Winter 2026)' }),
  )
  expect(await within(nav).findByText('Pinned')).toBeInTheDocument()
  expect(within(nav).getByRole('link', { name: 'Fall 2025' })).toHaveAttribute('href', '/p/p1/t/t1')
  // The term's courses: once in the courses group, once more after unfolding the pin.
  expect(within(nav).getAllByRole('link', { name: /ESC180Y1/ })).toHaveLength(1)
  await userEvent.click(within(nav).getByRole('button', { name: 'Show courses' }))
  await waitFor(() =>
    expect(within(nav).getAllByRole('link', { name: /ESC180Y1/ })).toHaveLength(2),
  )
  await userEvent.click(within(nav).getByRole('button', { name: 'More for Fall 2025' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Unpin' }))
  await waitFor(() => expect(within(nav).queryByText('Pinned')).not.toBeInTheDocument())
})

test('pinned terms and courses keep their order and move with the menu', async () => {
  world.uiState['academics.pinned.p1'] = [
    { kind: 'course', id: 'c2' },
    { kind: 'term', id: 't1' },
    // A pin of the current term waits until it stops being current; a deleted course is skipped.
    { kind: 'term', id: 't2' },
    { kind: 'course', id: 'gone' },
  ]
  mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  const pinned = (await within(nav).findByText('Pinned')).closest('[data-slot="sidebar-group"]')
  const rows = () =>
    within(pinned as HTMLElement)
      .getAllByRole('link')
      .map((link) => link.textContent)
  await waitFor(() => expect(rows()).toEqual(['MAT188H1', 'Fall 2025']))
  await userEvent.click(within(nav).getByRole('button', { name: 'More for MAT188H1' }))
  expect(await screen.findByRole('menuitem', { name: 'Move up' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await userEvent.click(screen.getByRole('menuitem', { name: 'Move down' }))
  await waitFor(() => expect(rows()).toEqual(['Fall 2025', 'MAT188H1']))
})

test('with a single Program the Program menu still offers a new one', async () => {
  mount('/p/p1')
  await userEvent.click(await screen.findByRole('button', { name: 'Switch program' }))
  expect(await screen.findByRole('menuitem', { name: 'New program' })).toBeInTheDocument()
  expect(screen.getByRole('menuitem', { name: /Computer Engineering/ })).toHaveAttribute(
    'href',
    '/p/p1',
  )
})

test('a Program without terms has a single way to add one in the sidebar', async () => {
  world.terms = []
  world.courses = []
  const { router } = mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  expect(await within(nav).findAllByRole('button', { name: 'New term' })).toHaveLength(1)
  expect(within(nav).getByText('Pages')).toBeInTheDocument()
  // A dialog over the page, not a page of its own.
  await userEvent.click(within(nav).getByRole('button', { name: 'New term' }))
  const dialog = await screen.findByRole('dialog', { name: 'New term' })
  expect(within(dialog).getByRole('button', { name: 'Dates' })).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/p/p1/summary')
})

test('signing out from the account menu asks first', async () => {
  mount('/p/p1')
  await userEvent.click(await screen.findByRole('button', { name: 'Account menu' }))
  const signOut = await screen.findByRole('menuitem', { name: 'Sign out' })
  // Settings sits in the sidebar and New program in the Program switcher; the menu repeats neither.
  expect(screen.queryByRole('menuitem', { name: /settings|new program/i })).not.toBeInTheDocument()
  await userEvent.click(signOut)
  const dialog = await screen.findByRole('alertdialog')
  expect(within(dialog).getByRole('heading', { name: 'Sign out?' })).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
})

test('Cmd/Ctrl+↓ opens the next course of the term and keeps the page', async () => {
  const { router } = mount('/p/p1/c/c3/notes?fromTerm=t2')
  expect(await screen.findByText('Notes page')).toBeInTheDocument()
  // The term's courses have loaded (the sidebar shares the query).
  await screen.findByRole('link', { name: /MAT188H1/ })
  // The term's order is c1, c2, c3: ↑ from c3 goes to c2, which has no notes page.
  fireEvent.keyDown(document.body, { key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true })
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c2'))
  expect(router.state.location.search).toEqual({ fromTerm: 't2' })
  expect(
    await screen.findAllByRole('link', { name: 'MAT188H1', current: 'page' }),
  ).not.toHaveLength(0)
  // ↑ again reaches c1, which has notes; a held key inside 150 ms is ignored.
  await new Promise((resolve) => setTimeout(resolve, 160))
  fireEvent.keyDown(document.body, { key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true })
  fireEvent.keyDown(document.body, { key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true })
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c1'))
  await new Promise((resolve) => setTimeout(resolve, 160))
  fireEvent.keyDown(document.body, { key: 'ArrowDown', code: 'ArrowDown', ctrlKey: true })
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c2'))
})

// Review 2026-12-16 (V1 §6): the course a switch opened started loading only once the arrow was
// pressed, at least one round trip behind.
test('holding Cmd/Ctrl preloads the courses next to this one, and each switch the next ones', async () => {
  const boards: string[] = []
  server.use(
    http.get(`${API}/layouts/boards/course/:id`, ({ params }) => {
      boards.push(String(params.id))
      return undefined // answered by the handler of every board
    }),
  )
  const { router } = mount('/p/p1/c/c1?fromTerm=t2')
  await screen.findByRole('link', { name: /MAT188H1/ })
  await waitFor(() => expect(boards).toEqual(['c1']))

  // The term's order is c1, c2, c3: c1 has only c2 next to it.
  fireEvent.keyDown(document.body, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
  await waitFor(() => expect(boards).toEqual(['c1', 'c2']))
  // A held key repeats its keydown; that preloads nothing more.
  fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true, repeat: true })

  // Still held, ↓ opens c2 and preloads c3 for the next ↓.
  fireEvent.keyDown(document.body, { key: 'ArrowDown', code: 'ArrowDown', ctrlKey: true })
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c2'))
  await waitFor(() => expect(boards).toContain('c3'))
  expect(boards.filter((id) => id === 'c2')).toEqual(['c2'])
})

test('course links in the sidebar keep the open tab unless the preference is off', async () => {
  mount('/p/p1/c/c3/notes?fromTerm=t2')
  // The link names the tab once each course's pages are known, after the link itself shows.
  await waitFor(() =>
    expect(screen.getByRole('link', { name: /APS105H1/ })).toHaveAttribute(
      'href',
      '/p/p1/c/c1/notes?fromTerm=t2',
    ),
  )
  // c2 has no notes page.
  expect(screen.getByRole('link', { name: /MAT188H1/ })).toHaveAttribute(
    'href',
    '/p/p1/c/c2?fromTerm=t2',
  )
  cleanup()

  world.keepCourseTab = false
  mount('/p/p1/c/c3/notes?fromTerm=t2')
  await waitFor(() =>
    expect(screen.getByRole('link', { name: /APS105H1/ })).toHaveAttribute(
      'href',
      '/p/p1/c/c1?fromTerm=t2',
    ),
  )
})

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

function dayButtonName(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  const date = new Date(year, month - 1, day)
  const mod100 = day % 100
  const suffix =
    mod100 >= 11 && mod100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th')
  const weekday = date.toLocaleDateString('en-US', { weekday: 'long' })
  return `${weekday}, ${MONTHS[month - 1]} ${day}${suffix}, ${year}`
}

/** Opens the date picker labeled `name` and chooses `iso` (`yyyy-MM-dd`). */
/** Opens the range picker `name` and clicks the first and the last day of the range. */
async function pickDates(name: string | RegExp, start: string, end: string) {
  await userEvent.click(screen.getByRole('button', { name }))
  for (const iso of [start, end]) await clickDay(iso)
}

async function clickDay(iso: string) {
  const [year, month] = iso.split('-').map(Number) as [number, number]
  const target = year * 12 + (month - 1)
  const label = new RegExp(`^${dayButtonName(iso)}`)
  for (let i = 0; i < 36; i++) {
    const day = screen.queryByRole('button', { name: label })
    if (day) {
      await userEvent.click(day)
      return
    }
    // Two months are shown; the first one decides the direction.
    const caption = screen.getAllByText(new RegExp(`^(${MONTHS.join('|')}) \\d{4}$`))[0]!
    const [monthName, yearText] = caption.textContent!.split(' ')
    const shown = Number(yearText) * 12 + MONTHS.indexOf(monthName!)
    await userEvent.click(
      screen.getByRole('button', {
        name: shown < target ? 'Go to the Next Month' : 'Go to the Previous Month',
      }),
    )
  }
  throw new Error(`could not find ${iso} in the date picker`)
}

/** Opens "New term" as its entry points do, once the page is there. */
async function openNewTerm() {
  await screen.findByRole('navigation', { name: 'Main navigation' })
  act(() => openNewTermDialog('p1'))
  return within(await screen.findByRole('dialog', { name: 'New term' }))
}

test('the term wizard keeps its draft on the server and creates the term in one request', async () => {
  world.terms = []
  world.courses = []
  const first = mount('/p/p1/summary')
  let dialog = await openNewTerm()
  // Without dates only the dates are asked for: the name is suggested from them.
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  expect(dialog.getAllByText('Required')).toHaveLength(1)
  await pickDates('Dates', '2026-09-08', '2026-12-20')
  await userEvent.keyboard('{Escape}')
  expect(dialog.getByLabelText('Name')).toHaveValue('Fall 2026')
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  await userEvent.click(await dialog.findByRole('button', { name: 'Add course' }))
  await userEvent.type(dialog.getByLabelText('Title, row 1'), 'Signals')
  // Closing with something typed asks; "Keep draft" keeps it.
  await userEvent.click(dialog.getByRole('button', { name: 'Back' }))
  await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Keep draft' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() =>
    expect(world.uiState['academics.term_wizard.p1']).toMatchObject({ name: 'Fall 2026' }),
  )
  first.unmount()

  // Another tab or device: the same draft, and the entry says so.
  const { router } = mount('/p/p1/summary')
  const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
  await userEvent.click(await within(nav).findByRole('button', { name: 'Continue new term' }))
  dialog = within(await screen.findByRole('dialog', { name: 'New term' }))
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  expect(await dialog.findByLabelText('Title, row 1')).toHaveValue('Signals')
  expect(dialog.getByText('Fall 2026 · New courses: 1')).toBeInTheDocument()
  await userEvent.click(dialog.getByRole('button', { name: 'Create term' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/t/t1'))
  expect(world.termCreates).toEqual([
    expect.objectContaining({
      name: 'Fall 2026',
      start_date: '2026-09-08',
      end_date: '2026-12-20',
      courses: [expect.objectContaining({ title: 'Signals', planned_terms: 1 })],
      continue_course_ids: [],
    }),
  ])
  await waitFor(() => expect(world.uiState['academics.term_wizard.p1']).toBeNull())
})

test('a term that overlaps another is said while editing and asked about once on creating', async () => {
  mount('/p/p1/summary')
  const dialog = await openNewTerm()
  await pickDates('Dates', '2026-04-20', '2026-08-14')
  await userEvent.keyboard('{Escape}')
  expect(await dialog.findByText('Overlaps Winter 2026')).toBeInTheDocument()
  // Allowed: Next goes on.
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  await userEvent.click(await dialog.findByRole('button', { name: 'Create term' }))
  const confirm = within(await screen.findByRole('alertdialog'))
  expect(confirm.getByRole('heading', { name: 'Create this term anyway?' })).toBeInTheDocument()
  expect(confirm.getByText('Overlaps Winter 2026')).toBeInTheDocument()
  await userEvent.click(confirm.getByRole('button', { name: 'Go back' }))
  expect(world.termCreates).toEqual([])
  await userEvent.click(dialog.getByRole('button', { name: 'Create term' }))
  await userEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Create anyway' }),
  )
  await waitFor(() => expect(world.termCreates).toHaveLength(1))
})

test('a break with a name but no dates stops the wizard instead of being dropped', async () => {
  mount('/p/p1/summary')
  const dialog = await openNewTerm()
  await pickDates('Dates', '2026-09-08', '2026-12-20')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(dialog.getByRole('button', { name: 'Add break' }))
  await userEvent.type(dialog.getByRole('textbox', { name: 'Break name' }), 'Reading week')
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  expect(dialog.getByText('Each break needs a name and dates.')).toBeInTheDocument()
  expect(dialog.queryByRole('button', { name: 'Create term' })).not.toBeInTheDocument()
})

test('discarding the draft forgets it', async () => {
  world.uiState['academics.term_wizard.p1'] = {
    step: 0,
    name: 'Fall 2026',
    nameEdited: true,
    start: '2026-09-08',
    end: '2026-12-20',
  }
  mount('/p/p1/summary')
  const dialog = await openNewTerm()
  expect(dialog.getByLabelText('Name')).toHaveValue('Fall 2026')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
  await waitFor(() => expect(world.uiState['academics.term_wizard.p1']).toBeNull())
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

/** An import source like the LMS's: each import is a new session; a course keeps its ref. */
function fakeImports() {
  const calls = {
    next: [] as CourseDraft[][],
    restored: [] as (CourseDraft | null)[],
    restoreFails: 0,
    created: [] as { draft: CourseDraft; courseId: string }[],
    discarded: 0,
  }
  const source: TermWizardImportSource = {
    id: 'fake',
    title: () => 'Fake LMS',
    icon: FileText,
    launch: async () => calls.next.shift() ?? [],
    restore: async (drafts) => {
      if (calls.restoreFails > 0) {
        calls.restoreFails--
        throw new Error('500')
      }
      return drafts.map((_, i) => calls.restored[i] ?? null)
    },
    onCoursesCreated: async (mapping) => void calls.created.push(...mapping),
    onDraftDiscarded: async () => void calls.discarded++,
  }
  const module = defineModule({
    id: 'fake-imports',
    kind: 'core',
    name: () => 'Fake imports',
    description: () => 'Fake imports',
    icon: FileText,
    extensions: { [TERM_WIZARD_IMPORT_SOURCES]: [source] },
  })
  return { calls, module }
}

const calculus = (session: string, description?: string): CourseDraft => ({
  code: 'MAT137',
  title: 'Calculus',
  description,
  source: { kind: 'lms', ref: 'lms:c:7' },
  extras: { session },
})

async function importFake(dialog: ReturnType<typeof within>) {
  await userEvent.click(dialog.getByRole('button', { name: /From existing material/ }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /Fake LMS/ }))
}

test('a course imported again replaces its row instead of being listed twice', async () => {
  world.terms = []
  const { calls, module } = fakeImports()
  calls.next = [[calculus('s1')], [calculus('s2')]]
  mount('/p/p1/summary', [module])
  const dialog = await openNewTerm()
  await pickDates('Dates', '2026-09-08', '2026-12-20')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  await importFake(dialog)
  expect(await dialog.findByLabelText('Title, row 1')).toHaveValue('Calculus')
  await importFake(dialog)
  await waitFor(() => expect(calls.next).toEqual([]))
  expect(dialog.queryByLabelText('Title, row 2')).not.toBeInTheDocument()
  await userEvent.click(dialog.getByRole('button', { name: 'Create term' }))
  await waitFor(() => expect(world.termCreates).toHaveLength(1))
  await waitFor(() => expect(calls.created).toHaveLength(1))
  expect(calls.created[0]!.draft.extras).toEqual({ session: 's2' })
  // The imports the draft no longer uses go with it.
  expect(calls.discarded).toBe(1)
})

test('a kept draft stores imported courses by reference and reads them back to create', async () => {
  world.terms = []
  const { calls, module } = fakeImports()
  const long = 'A long course description. '.repeat(185)
  calls.next = [Array.from({ length: 4 }, (_, i) => ({ ...calculus('s1', long), code: `C${i}` }))]
  const first = mount('/p/p1/summary', [module])
  let dialog = await openNewTerm()
  await pickDates('Dates', '2026-09-08', '2026-12-20')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(dialog.getByRole('button', { name: 'Next' }))
  await importFake(dialog)
  expect(await dialog.findByLabelText('Title, row 4')).toHaveValue('Calculus')
  await waitFor(() =>
    expect(world.uiState['academics.term_wizard.p1']).toMatchObject({ rows: expect.any(Array) }),
  )
  await waitFor(() =>
    expect(JSON.stringify(world.uiState['academics.term_wizard.p1'])).toContain('"C3"'),
  )
  // Well under the 16 KB a UI state value may take, though the descriptions are 20 KB.
  const stored = JSON.stringify(world.uiState['academics.term_wizard.p1'])
  expect(stored).not.toContain('long course description')
  expect(new Blob([stored]).size).toBeLessThan(4000)
  first.unmount()
  closeNewTerm()

  // Reopened: three come back from their import; the fourth's import is gone, which is said.
  calls.restored = [0, 1, 2].map((i) => ({ ...calculus('s1', long), code: `C${i}` }))
  mount('/p/p1/summary', [module])
  dialog = await openNewTerm()
  expect(await dialog.findByText(/^The import of C3 is no longer available\./)).toBeInTheDocument()
  await userEvent.click(dialog.getByRole('button', { name: 'Create term' }))
  await waitFor(() => expect(world.termCreates).toHaveLength(1))
  const courses = (world.termCreates[0] as { courses: { description: string | null }[] }).courses
  expect(courses.map((c) => c.description)).toEqual([long, long, long, null])
  // Only the three that still have their import get what it brought.
  await waitFor(() => expect(calls.created).toHaveLength(3))
})

test('a kept draft whose imports cannot be read back is not created until they are', async () => {
  world.terms = []
  world.uiState['academics.term_wizard.p1'] = {
    step: 1,
    name: 'Fall 2026',
    nameEdited: true,
    start: '2026-09-08',
    end: '2026-12-20',
    rows: [
      {
        key: 'r1',
        code: 'MAT137',
        title: 'Calculus',
        credits: '',
        yearLong: false,
        sourceId: 'fake',
        draft: { title: 'Calculus', source: calculus('s1').source, extras: { session: 's1' } },
      },
    ],
  }
  const { calls, module } = fakeImports()
  calls.restoreFails = 1
  calls.restored = [calculus('s1', 'Limits.')]
  mount('/p/p1/summary', [module])
  const dialog = await openNewTerm()
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    "Couldn't read the imported courses back.",
  )
  expect(dialog.getByRole('button', { name: 'Create term' })).toBeDisabled()
  await userEvent.click(dialog.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Create term' })).toBeEnabled())
  expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
  await userEvent.click(dialog.getByRole('button', { name: 'Create term' }))
  await waitFor(() => expect(world.termCreates).toHaveLength(1))
  const courses = (world.termCreates[0] as { courses: { description: string | null }[] }).courses
  expect(courses.map((c) => c.description)).toEqual(['Limits.'])
})

test('a year-long course waiting for a term is continued only when chosen', async () => {
  world.courses.push({
    ...world.courses[0]!,
    id: 'c4',
    code: 'MAT137Y1',
    title: 'Calculus',
    term_ids: ['t2'],
    end_term_id: 't2',
    planned_terms: 2,
  })
  mount('/p/p1/summary')
  await openNewTerm()
  await pickDates('Dates', '2026-09-08', '2026-12-20')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: 'Next' }))
  // Offered in a menu, not added: a short term in between would be wrong to fill.
  expect(screen.queryByText('Calculus')).not.toBeInTheDocument()
  await userEvent.click(await screen.findByRole('button', { name: 'Continue a year-long course' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /MAT137Y1/ }))
  expect(screen.getByRole('button', { name: 'Don’t continue MAT137Y1' })).toBeInTheDocument()
  // Every course that could continue is in; the menu goes away.
  expect(
    screen.queryByRole('button', { name: 'Continue a year-long course' }),
  ).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Create term' }))
  await waitFor(() =>
    expect(world.termCreates).toEqual([expect.objectContaining({ continue_course_ids: ['c4'] })]),
  )
})

test('on a phone a Program opens in the phone shell, without the desktop sidebar (M17)', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  const { router } = mount('/p/p1')
  // The Program opens its first tab.
  expect(await screen.findByText('Lists on a phone')).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/p/p1/lists')
  expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument()
  const tabs = screen.getByRole('navigation', { name: 'Tabs' })
  expect(within(tabs).getByRole('link', { name: 'Lists' })).toHaveAttribute('aria-current', 'page')

  // A page without a phone version asks for a computer and leads back to the first tab.
  await act(() => router.navigate({ href: '/p/p1/t/t2' }))
  expect(await screen.findByText('Open this on a computer')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Open Lists' }))
  expect(await screen.findByText('Lists on a phone')).toBeInTheDocument()

  // Sem is the tab after the pages, and goes back to the conversation last open. (Its route
  // reads the conversation on the way; this stand-in page does not show it.)
  server.use(
    http.get(`${API}/agent/sessions/:id`, () =>
      HttpResponse.json({ error: { code: 'common.not_found', params: {} } }, { status: 404 }),
    ),
  )
  await act(() => router.navigate({ href: '/p/p1/assistant/s1' }))
  expect(await screen.findByText('Sem on a phone: s1')).toBeInTheDocument()
  await userEvent.click(within(tabs).getByRole('link', { name: 'Lists' }))
  await userEvent.click(within(tabs).getByRole('link', { name: 'Sem' }))
  expect(await screen.findByText('Sem on a phone: s1')).toBeInTheDocument()

  await userEvent.click(within(tabs).getByRole('button', { name: 'More' }))
  const more = await screen.findByRole('dialog')
  expect(within(more).getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  expect(within(more).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
})

test("on a phone the courses tab lists the term's courses, each opening its pages (M17)", async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  const { router } = mount('/p/p1/lists')
  const tabs = within(await screen.findByRole('navigation', { name: 'Tabs' }))
  await userEvent.click(tabs.getByRole('link', { name: 'Courses' }))
  await userEvent.click(await screen.findByRole('link', { name: /APS105H1/ }))
  // The course opens with its pages as segments; the courses tab stays the current one.
  expect(await screen.findByRole('heading', { name: 'APS105H1' })).toBeInTheDocument()
  expect(tabs.getByRole('link', { name: 'Courses' })).toHaveAttribute('aria-current', 'page')
  const pages = within(screen.getByRole('group', { name: 'Course pages' }))
  await userEvent.click(pages.getByRole('button', { name: 'Notes' }))
  expect(await screen.findByText('Notes on a phone')).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/p/p1/c/c1/notes')
  // A page with no phone version in a course (Lists is a Program page) is not among them.
  expect(pages.queryByRole('button', { name: 'Lists' })).not.toBeInTheDocument()
  // Back is where the courses are: "Terms & courses", at its desktop address.
  await userEvent.click(screen.getAllByRole('link', { name: 'Courses' })[0]!)
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/academics'))
  expect(await screen.findByRole('link', { name: /APS105H1/ })).toBeInTheDocument()

  // A link from a notification keeps its query on the way to the first tab.
  await act(() => router.navigate({ href: '/p/p1?import=s1' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/lists'))
  expect(router.state.location.search).toEqual({ import: 's1' })
})

/** The sidebar's "Settings", the only settings button a page has. */
async function settingsButton() {
  const found = await screen.findByRole('button', { name: 'Settings' })
  expect(found.closest('[data-slot="sidebar"]')).not.toBeNull()
  return found
}

/** The settings dialog once its title names `place` (the scope and group shown). */
async function settingsAt(place: string | RegExp) {
  const dialog = await screen.findByRole('dialog', { name: 'Settings' })
  await waitFor(() => expect(dialog.querySelector('main > header')).toHaveTextContent(place))
  return dialog
}

/**
 * The term's "Name" field, once the term's group shows. The header names the term as soon as the
 * path resolves, while the pane keeps the group shown before it (the Program's, which has a
 * "Name" field too) until the term's code and data are in (M11 §5.2).
 */
async function termNameField(dialog: HTMLElement) {
  return waitFor(() => {
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    expect(name).toHaveValue('Winter 2026')
    return name
  })
}

/** A section of the settings sidebar, by its heading (the Program's name, "Terms & courses"). */
function navSection(dialog: HTMLElement, heading: string) {
  const label = [...dialog.querySelectorAll('[data-slot="sidebar-group-label"]')].find(
    (l) => l.textContent === heading,
  )
  if (!label) throw new Error(`no sidebar section ${heading}`)
  return within(label.closest<HTMLElement>('[data-slot="sidebar-group"]')!)
}

test("a term page's settings are listed in the sidebar's Settings, and Back closes them", async () => {
  const { router } = mount('/p/p1/t/t2')
  // Once the page's header is up: it has no settings button of its own.
  await screen.findByRole('button', { name: 'Pin to sidebar' })
  await userEvent.click(await settingsButton())
  const dialog = await screen.findByRole('dialog', { name: 'Settings' })
  const section = await waitFor(() => navSection(dialog, 'Terms & courses'))
  await userEvent.click(await section.findByRole('button', { name: 'General' }))
  await settingsAt('Winter 2026')
  expect(router.state.location.pathname).toBe('/p/p1/t/t2')
  expect(router.state.location.search).toEqual({ settings: 'term/general', scope: 't2' })

  // Back goes to the page without the dialog.
  act(() => router.history.back())
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(router.state.location.search).toEqual({})
})

test('the sidebar Settings entry opens the account settings and closing leaves the page', async () => {
  const { router } = mount('/p/p1/summary')
  await userEvent.click(await settingsButton())
  const dialog = await screen.findByRole('dialog', { name: 'Settings' })
  expect(router.state.location.search).toEqual({ settings: 'account' })

  // Switching groups replaces the entry instead of stacking history.
  await userEvent.click(await within(dialog).findByRole('button', { name: 'About' }))
  expect(router.state.location.search).toEqual({ settings: 'account/about' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(router.state.location.pathname).toBe('/p/p1/summary')
  expect(router.state.location.search).toEqual({})
})

test('old settings links open the dialog over the scope page', async () => {
  const { router } = mount('/p/p1/c/c1/settings/general')
  await settingsAt(/APS105H1/)
  expect(router.state.location.pathname).toBe('/p/p1/c/c1')
  expect(router.state.location.search).toEqual({ settings: 'course/general' })
})

test('a level the page does not have opens on the current term, with the course still to pick', async () => {
  mount('/p/p1?settings=term/general')
  const dialog = await settingsAt('Winter 2026')
  const section = navSection(dialog, 'Terms & courses')
  expect(section.getByRole('button', { name: /^Term\s*· Winter 2026$/ })).toBeInTheDocument()
  // The term's settings are the entry under its row.
  expect(section.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'page')
  expect(section.getByRole('button', { name: /^Course\s*· Choose…$/ })).toBeInTheDocument()
})

test('new term dates that overlap another term are saved only after asking', async () => {
  const saved: unknown[] = []
  server.use(
    http.patch(`${API}/terms/t2`, async ({ request }) => {
      saved.push(await request.json())
      return HttpResponse.json(world.terms[1])
    }),
  )
  mount('/p/p1?settings=term/general')
  await termNameField(await settingsAt('Winter 2026'))
  await pickDates(/^Dates/, '2025-12-01', '2026-04-30')
  const confirm = within(await screen.findByRole('alertdialog'))
  expect(confirm.getByRole('heading', { name: 'Save these dates anyway?' })).toBeInTheDocument()
  expect(confirm.getByText('Overlaps Fall 2025')).toBeInTheDocument()
  await userEvent.click(confirm.getByRole('button', { name: 'Save anyway' }))
  await waitFor(() =>
    expect(saved).toEqual([
      expect.objectContaining({ start_date: '2025-12-01', end_date: '2026-04-30' }),
    ]),
  )
})

test('renaming a term writes the answer and refetches only the term list, once, echo included', async () => {
  server.use(
    // As the API: the change's event, naming the request (`origin`) and what changed, comes
    // before its answer.
    http.patch(`${API}/terms/t2`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      world.terms[1] = { ...world.terms[1]!, name: body.name }
      FakeEventSource.last().emit({
        type: 'academics.term.updated',
        data: { term_id: 't2', program_id: 'p1', fields: ['name'] },
        origin: request.headers.get('X-Request-ID') ?? undefined,
      })
      return HttpResponse.json(world.terms[1])
    }),
  )
  const { queryClient } = mount('/p/p1?settings=term/general')
  const dialog = await settingsAt('Winter 2026')
  const name = await termNameField(dialog)
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  const gets: string[] = []
  const listen = ({ request }: { request: Request }) => {
    if (request.method === 'GET') gets.push(new URL(request.url).pathname)
  }
  server.events.on('request:start', listen)
  try {
    fireEvent.change(name, { target: { value: 'Spring 2026' } })
    fireEvent.blur(name)
    await waitFor(() => expect(gets).toContain('/programs/p1/terms'))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    await act(() => new Promise((resolve) => setTimeout(resolve, COALESCE_MS * 2)))
  } finally {
    server.events.removeListener('request:start', listen)
  }
  expect(gets).toEqual(['/programs/p1/terms'])
  expect(world.terms[1]?.name).toBe('Spring 2026')
})

test('a renamed term shows its new name outside the settings with no event from the server', async () => {
  server.use(
    // No `academics.term.updated` arrives (the live connection lags, or is reconnecting).
    http.patch(`${API}/terms/t2`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      world.terms[1] = { ...world.terms[1]!, name: body.name }
      return HttpResponse.json(world.terms[1])
    }),
  )
  mount('/p/p1?settings=term/general')
  const dialog = await settingsAt('Winter 2026')
  const name = await termNameField(dialog)
  fireEvent.change(name, { target: { value: 'Spring 2026' } })
  fireEvent.blur(name)
  await waitFor(() =>
    expect(screen.getAllByText('Spring 2026').some((text) => !dialog.contains(text))).toBe(true),
  )
})

test('new term dates refetch its weeks and the courses with no event from the server', async () => {
  const gets = { weeks: 0, courses: 0 }
  server.use(
    // No `academics.term.updated` arrives (the live connection lags, or is reconnecting).
    http.patch(`${API}/terms/t2`, async ({ request }) => {
      world.terms[1] = { ...world.terms[1]!, ...((await request.json()) as object) }
      return HttpResponse.json(world.terms[1])
    }),
    http.get(`${API}/terms/t2/calendar-info`, ({ params }) => {
      gets.weeks += 1
      return HttpResponse.json({
        term_id: params.id,
        timezone: 'America/Toronto',
        week_start: 7,
        weeks: [],
        today: null,
        today_week: null,
      })
    }),
    http.get(`${API}/programs/p1/courses`, () => {
      gets.courses += 1
      return HttpResponse.json({ items: world.courses, next_cursor: null })
    }),
  )
  const { queryClient } = mount('/p/p1?settings=term/general')
  // Something shows the term's week numbers (the calendar's header, a course's term list).
  const weeks = new QueryObserver(
    queryClient,
    academicsTermGetWeeksOptions({ path: { term_id: 't2' } }),
  ).subscribe(() => undefined)
  await termNameField(await settingsAt('Winter 2026'))
  await waitFor(() => expect(gets.weeks).toBe(1))
  await waitFor(() => expect(gets.courses).toBeGreaterThan(0))
  const before = { ...gets }
  await pickDates(/^Dates/, '2026-01-12', '2026-04-24')
  await waitFor(() => expect(gets.weeks).toBe(before.weeks + 1))
  await waitFor(() => expect(gets.courses).toBe(before.courses + 1))
  weeks()
})

test("search finds a setting of the page's course from the account settings, and opens it", async () => {
  const { router } = mount('/p/p1/c/c1?settings=account')
  const dialog = await screen.findByRole('dialog', { name: 'Settings' })
  await userEvent.type(await within(dialog).findByRole('searchbox'), 'terms')
  const results = within(dialog).getByRole('navigation', { name: 'Search results' })
  const found = await within(results).findByRole('button', { name: /^Terms.*APS105H1/ })
  // Where it is: the course, its group and its section.
  expect(found).toHaveTextContent(/APS105H1.* · General/)
  await userEvent.click(found)
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'course/general', scope: 'c1' }),
  )
  await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Terms' })).toHaveFocus())
})

test('the sidebar switches levels and courses in the same dialog, with the scope in the URL', async () => {
  const { router } = mount('/p/p1/c/c1?settings=course/general')
  const dialog = await settingsAt(/APS105H1/)

  await userEvent.click(
    await navSection(dialog, 'Computer Engineering').findByRole('button', { name: 'General' }),
  )
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'program/general', scope: 'p1' }),
  )
  expect(router.state.location.pathname).toBe('/p/p1/c/c1')

  await userEvent.click(
    navSection(dialog, 'Terms & courses').getByRole('button', { name: /^Course\s*·/ }),
  )
  await userEvent.click(await screen.findByRole('option', { name: /MAT188H1/ }))
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'course/general', scope: 'c2' }),
  )
  await settingsAt(/MAT188H1/)
})

test('a course deleted while the dialog shows it falls back to its term and leaves the URL', async () => {
  const { router, queryClient } = mount('/p/p1/c/c1?settings=course/general&scope=c2')
  await settingsAt(/MAT188H1/)

  // As the course's danger zone does: delete it, then refresh the academic queries.
  world.courses = world.courses.filter((c) => c.id !== 'c2')
  await act(() => queryClient.invalidateQueries())
  await settingsAt('Winter 2026')
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'term/general', scope: 't2' }),
  )
  expect(router.state.location.pathname).toBe('/p/p1/c/c1')
})

test('a page whose course, term or Program was deleted elsewhere moves up to one that exists', async () => {
  world.programs.push({ ...world.programs[0]!, id: 'p2', name: 'Minor in Music' })
  const { router, queryClient } = mount('/p/p1/c/c1')
  await screen.findAllByText(/APS105H1/)

  // As Sem or another tab does: the course goes, and its events refetch what showed it.
  world.courses = world.courses.filter((c) => c.id !== 'c1')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))

  await act(() => router.navigate({ href: '/p/p1/t/t2' }))
  world.terms = world.terms.filter((t) => t.id !== 't2')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))

  world.programs = world.programs.filter((p) => p.id !== 'p1')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p2/today'))
})

test('a term created elsewhere opens before the term list has caught up', async () => {
  const { router, queryClient } = mount('/p/p1/today')
  await screen.findAllByText(/APS105H1/)

  // As Sem does: the term exists, and its link is followed before the list was read again.
  world.terms.push({ ...world.terms[0]!, id: 't9', name: 'Summer 2026' })
  await act(() => router.navigate({ href: '/p/p1/t/t9' }))
  await act(() => queryClient.invalidateQueries())
  expect(await screen.findAllByText('Summer 2026')).not.toHaveLength(0)
  expect(router.state.location.pathname).toBe('/p/p1/t/t9')
})

test("another Program deleted while the dialog shows it falls back to the page's Program", async () => {
  world.programs.push({ ...world.programs[0]!, id: 'p2', name: 'Minor in Music' })
  const { router, queryClient } = mount('/p/p1/today?settings=program/general&scope=p2')
  await settingsAt(/Minor in Music/)

  world.programs = world.programs.filter((p) => p.id !== 'p2')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'program/general', scope: 'p1' }),
  )
  expect(router.state.location.pathname).toBe('/p/p1/today')
})

test('a link with a scope opens that course from any page', async () => {
  mount('/p/p1?settings=course/general&scope=c3')
  const dialog = await settingsAt(/ESC180Y1/)
  expect(within(dialog).getByRole('button', { name: /^Course\s*· ESC180Y1/ })).toBeInTheDocument()
})

test("on Sem's page the side panel button continues the conversation there", async () => {
  openAssistant.mockClear()
  mount('/p/p1/assistant')
  const button = await screen.findByRole('button', { name: 'Continue in side panel' })
  await userEvent.click(button)
  expect(openAssistant).toHaveBeenCalledOnce()
})

test('a course takes any terms, and spans the terms picked', async () => {
  const saved: unknown[] = []
  server.use(
    http.put(`${API}/courses/:id/terms`, async ({ request, params }) => {
      const body = (await request.json()) as { term_ids: string[]; planned_terms: number }
      saved.push(body)
      const course = world.courses.find((c) => c.id === params.id)!
      Object.assign(course, body, { end_term_id: body.term_ids.at(-1) })
      return HttpResponse.json(course)
    }),
  )
  mount('/p/p1/c/c1?settings=course/general')
  const dialog = await settingsAt(/APS105H1/)
  await userEvent.click(await within(dialog).findByRole('combobox', { name: 'Terms' }))
  await userEvent.click(await screen.findByRole('option', { name: 'Fall 2025' }))
  await waitFor(() => expect(saved).toEqual([{ term_ids: ['t1', 't2'], planned_terms: 2 }]))
  expect(within(dialog).queryByRole('switch', { name: 'Year-long course' })).not.toBeInTheDocument()
})

test("leaving a term asks first when the course's schedule there is deleted with it", async () => {
  const previews: unknown[] = []
  const saved: unknown[] = []
  let deleted = [
    { kind: 'schedule.sections', count: 1 },
    { kind: 'schedule.meetings', count: 3 },
  ]
  server.use(
    http.post(`${API}/courses/:id/terms\\:preview`, async ({ request }) => {
      previews.push(await request.json())
      return HttpResponse.json({ removed_term_ids: ['t2'], deleted })
    }),
    http.put(`${API}/courses/:id/terms`, async ({ request }) => {
      saved.push(await request.json())
      return HttpResponse.json(world.courses.find((c) => c.id === 'c3'))
    }),
  )
  mount('/p/p1/c/c3?settings=course/general')
  const dialog = await settingsAt(/ESC180Y1/)
  const removeWinter = async () => {
    await within(dialog).findByRole('combobox', { name: 'Terms' })
    const chip = [...dialog.querySelectorAll<HTMLElement>('[data-slot="combobox-chip"]')].find(
      (c) => c.textContent === 'Winter 2026',
    )!
    await userEvent.click(within(chip).getByRole('button'))
  }

  await removeWinter()
  const confirm = await screen.findByRole('alertdialog', {
    name: 'Remove this course from Winter 2026?',
  })
  expect(confirm).toHaveTextContent(
    'Its schedule in Winter 2026 will be deleted, including 1 section and 3 class times.',
  )
  expect(previews).toEqual([{ term_ids: ['t1'] }])
  await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  expect(saved).toEqual([])
  expect(dialog.querySelectorAll('[data-slot="combobox-chip"]')).toHaveLength(2)

  await removeWinter()
  await userEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
  )
  await waitFor(() => expect(saved).toEqual([{ term_ids: ['t1'], planned_terms: 1 }]))

  // Nothing there to lose: saved at once. (The fake server kept the course in both terms.)
  saved.length = 0
  deleted = []
  await removeWinter()
  await waitFor(() => expect(saved).toEqual([{ term_ids: ['t1'], planned_terms: 1 }]))
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

test('an unfinished break row does not hold back the other rows', async () => {
  const fall = { id: 'b1', name: 'Fall break', start_date: '2026-02-16', end_date: '2026-02-20' }
  const week = { id: 'b2', name: 'Reading week', start_date: '2026-03-09', end_date: '2026-03-13' }
  const saved: unknown[] = []
  world.terms = [term({ id: 't2', breaks: [fall, week] })]
  server.use(
    http.patch(`${API}/terms/:id`, async ({ request }) => {
      saved.push(await request.json())
      return HttpResponse.json(world.terms[0])
    }),
  )
  renderWithRouter(<TermBasicsSection scope={{ kind: 'term', programId: 'p1', termId: 't2' }} />)
  // A new row without dates has never been saved; a saved one can lose its name for a moment.
  await userEvent.click(await screen.findByRole('button', { name: 'Add break' }))
  const names = () => screen.getAllByRole('textbox', { name: 'Break name' })
  await userEvent.type(names()[2]!, 'Exams')
  await userEvent.clear(names()[1]!)
  await userEvent.click(screen.getByRole('button', { name: 'Remove Fall break' }))
  await waitFor(() => expect(saved).toEqual([{ breaks: [week] }]), { timeout: 3000 })
})
