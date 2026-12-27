import { CHANGELOG, SETTINGS } from '@semestra/desktop-bridge'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { FileText, NotebookPen } from 'lucide-react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineModule } from '@/app/extensions'
import { ModuleRegistry } from '@/app/registry'
import { cachedUiPref } from '@/app/ui-pref'
import academics from '@/modules/academics/manifest'
import { closeNewTerm } from '@/modules/academics/new-term'
import { academicsHandlers, defaultWorld, program } from '@/modules/academics/test-data'
import settings from '@/modules/settings/manifest'
import tasks from '@/modules/tasks/manifest'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'
import desktop from './manifest'
import { installApp, removeApp } from './test-app'

const notes = defineModule({
  id: 'notes',
  kind: 'plugin',
  name: () => 'Notes',
  description: () => 'Notes',
  icon: NotebookPen,
  pages: [
    {
      id: 'notes',
      scopes: ['program'],
      title: () => 'Notes',
      icon: FileText,
      component: () => <p>Notes page</p>,
      order: 50,
    },
  ],
})

beforeEach(() => {
  server.use(
    http.get(`${API}/programs/p1/imports`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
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
    ...academicsHandlers(defaultWorld()),
  )
})
afterEach(() => {
  closeNewTerm()
  removeApp()
  vi.unstubAllGlobals()
})

/** The page the app was last asked to open in a window of its own. */
const opened = (bridge: ReturnType<typeof installApp>['bridge']) =>
  bridge.openWindow.mock.lastCall?.[0].url

function mount(path: string) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <ModuleRegistry value={[settings, academics, tasks, notes, desktop]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  return router
}

test('the menus of the app hold the commands of the page on screen, and do them', async () => {
  const { bridge, choose } = installApp()
  const router = mount('/p/p1/c/c1')
  const item = (id: string) =>
    Object.values(bridge.setMenu.mock.lastCall?.[0] ?? {})
      .flat(2)
      .find((entry) => entry.id === id)
  await waitFor(() => expect(item('course-next')?.enabled).toBe(true))
  // The first course of its term.
  expect(item('course-previous')?.enabled).toBe(false)
  expect(item('page:notes')).toMatchObject({ label: 'Notes', enabled: true })

  act(() => choose('course-next'))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/c/c2'))
  await waitFor(() => expect(item('course-previous')?.enabled).toBe(true))
  act(() => choose('page:notes'))
  expect(await screen.findByText('Notes page')).toBeInTheDocument()

  expect(item('sidebar')?.label).toBe('Hide Sidebar')
  act(() => choose('sidebar'))
  await waitFor(() => expect(item('sidebar')?.label).toBe('Show Sidebar'))
})

test('a command of the app that leaves a new task half typed saves it, like a click elsewhere', async () => {
  const added: unknown[] = []
  server.use(
    http.get(`${API}/me/settings/tasks`, () =>
      HttpResponse.json({ namespace: 'tasks', values: {}, inherited: {} }),
    ),
    http.get(`${API}/programs/p1/task-lists`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/p1/task-counts`, () =>
      HttpResponse.json({ next_change_in: 86_400, lists: {}, courses: {} }),
    ),
    http.get(`${API}/programs/p1/tasks`, () =>
      HttpResponse.json({ items: [], next_cursor: null, total: 0, next_change_in: 86_400 }),
    ),
    http.post(`${API}/programs/p1/tasks`, async ({ request }) => {
      const { title } = (await request.json()) as { title: string }
      added.push(title)
      const task = { id: title, program_id: 'p1', title, notes: '', priority: 'none', position: 1 }
      return HttpResponse.json(task, { status: 201 })
    }),
  )
  const { choose, goTo, save } = installApp()
  const router = mount('/p/p1/tasks?new=1')
  const row = () => screen.findByRole('textbox', { name: 'New task' })
  await userEvent.type(await row(), 'Read chapter 3')
  // Beside the page: it goes on being written.
  act(() => choose('sidebar'))
  expect(await row()).toHaveValue('Read chapter 3')

  act(() => choose('new-task'))
  await waitFor(() => expect(added).toEqual(['Read chapter 3']))
  await waitFor(async () => expect(await row()).toHaveValue(''))

  await userEvent.type(await row(), 'Lab report')
  act(() => choose('page:notes'))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/notes'))
  await waitFor(() => expect(added).toEqual(['Read chapter 3', 'Lab report']))

  act(() => choose('new-task'))
  await userEvent.type(await row(), 'Email the TA')
  // A clicked notification.
  act(() => goTo('/p/p1/notes'))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/notes'))
  await waitFor(() => expect(added).toEqual(['Read chapter 3', 'Lab report', 'Email the TA']))

  act(() => choose('new-task'))
  await userEvent.type(await row(), 'Pay fees')
  // The window closes, or the app restarts or quits.
  await act(save)
  expect(added).toEqual(['Read chapter 3', 'Lab report', 'Email the TA', 'Pay fees'])
})

test('nothing from outside the page takes it away from under an open dialog', async () => {
  const { bridge, choose, goTo } = installApp()
  const router = mount('/p/p1/notes')
  await screen.findByText('Notes page')
  await waitFor(() => expect(bridge.setMenu).toHaveBeenCalled())
  act(() => choose('new-term'))
  await screen.findByRole('dialog', { name: 'New term' })
  act(() => choose('new-task'))
  // A clicked notification, or a link in the settings window.
  act(() => goTo('/p/p1/c/c1'))
  expect(router.state.location.pathname).toBe('/p/p1/notes')
  expect(screen.getByRole('dialog', { name: 'New term' })).toBeInTheDocument()
})

test('the app shows the changelog and follows the theme when it asks the page to', async () => {
  const { bridge, choose } = installApp()
  mount('/p/p1/notes')
  await waitFor(() =>
    expect(bridge.setAppearance).toHaveBeenLastCalledWith({ theme: 'system', locale: 'en' }),
  )
  await screen.findByText('Notes page')
  // Also over a dialog: it has nothing to do with this page.
  act(() => choose('new-term'))
  await screen.findByRole('dialog', { name: 'New term' })
  act(() => choose(CHANGELOG))
  expect(opened(bridge)).toBe('/window/settings?program=p1&settings=account%2Fabout')
})

test('the settings open in a window of their own, also from a link, and leave the page as it is', async () => {
  const { bridge, choose } = installApp()
  const router = mount('/p/p1/c/c1?settings=course/general')
  await waitFor(() =>
    expect(opened(bridge)).toBe('/window/settings?program=p1&course=c1&settings=course%2Fgeneral'),
  )
  await waitFor(() => expect(router.state.location.href).toBe('/p/p1/c/c1'))
  await waitFor(() => expect(bridge.setMenu).toHaveBeenCalled())
  act(() => choose(SETTINGS))
  expect(opened(bridge)).toBe('/window/settings?program=p1&course=c1&settings=account')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a window of its own shows nothing but its page: the main window opens the others', async () => {
  const { bridge, goTo } = installApp()
  const router = mount('/window/settings?program=p1&settings=account/about')
  await userEvent.click(await screen.findByRole('button', { name: 'Show again' }))
  expect(bridge.openInMain).toHaveBeenCalledWith('/p/p1/today?tour=true')
  expect(router.state.location.pathname).toBe('/window/settings')

  // Opened again from another page, for something else.
  act(() => goTo('/window/settings?program=p1&settings=program/general'))
  expect(await screen.findByRole('heading', { name: 'General' })).toBeInTheDocument()
  expect(router.history.length).toBe(1)
  // The menus are the main window's.
  expect(bridge.setMenu).not.toHaveBeenCalled()
})

test('the settings asked for again stay as they are, and nothing takes them from under a dialog', async () => {
  // Two: the last Program cannot be deleted.
  const world = { ...defaultWorld(), programs: [program(), program({ id: 'p2', name: 'Minor' })] }
  server.use(...academicsHandlers(world))
  const { goTo } = installApp()
  const router = mount('/window/settings?program=p1&settings=program/general&scope=p1')
  await userEvent.click(await screen.findByRole('button', { name: 'Delete program' }))
  const dialog = await screen.findByRole('alertdialog')
  await act(async () => goTo('/window/settings?program=p1&settings=account/about'))
  expect(dialog).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  // The app's own Settings item, chosen on another page.
  await act(async () => goTo('/window/settings?program=p2&settings=account'))
  expect(router.state.location.search).toMatchObject({ settings: 'program/general' })
  act(() => goTo('/window/settings?program=p1&settings=account/about'))
  expect(await screen.findByRole('heading', { name: 'About' })).toBeInTheDocument()
})

test('a window made beforehand shows nothing, and then the page it is opened for', async () => {
  const { goTo } = installApp()
  const router = mount('/window/spare')
  await waitFor(() => expect(router.state.status).toBe('idle'))
  await waitFor(() => expect(router.state.matches.at(-1)?.status).toBe('success'))
  expect(document.body).toHaveTextContent(/^$/)
  // No group is named: here there is none on screen to stay at.
  act(() => goTo('/window/settings?program=p1&settings=account'))
  await waitFor(() => expect(router.state.location.pathname).toBe('/window/settings'))
  expect(await screen.findByRole('navigation')).toBeInTheDocument()
  expect(router.history.length).toBe(1)
})

test('a window made beforehand shows its page as the other windows have left it since', async () => {
  let items: Record<string, unknown> = { 'files.preview_contents': true }
  server.use(http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items })))
  const { goTo } = installApp()
  const router = mount('/window/spare')
  const { queryClient } = router.options.context
  const sidebar = () => cachedUiPref(queryClient, 'files.preview_contents')
  await waitFor(() => expect(sidebar()).toBe(true))
  await waitFor(() => expect(router.state.matches.at(-1)?.status).toBe('success'))

  // Collapsed in another preview.
  items = { 'files.preview_contents': false }
  const seen: unknown[] = []
  router.subscribe('onBeforeNavigate', () => seen.push(sidebar()))
  act(() => goTo('/window/settings?program=p1&settings=account'))
  await waitFor(() => expect(seen).not.toEqual([]))
  expect(seen[0]).toBe(false)
  expect(await screen.findByRole('navigation')).toBeInTheDocument()
})

test('the settings of a Program that is gone go on with another one', async () => {
  installApp()
  const router = mount('/window/settings?program=gone&settings=program/general&scope=gone')
  expect(await screen.findByDisplayValue(program().name)).toBeInTheDocument()
  expect(router.state.location.search).toMatchObject({ scope: 'p1' })
})

test('a setting changed just before the page goes is saved', async () => {
  const names: unknown[] = []
  server.use(
    http.patch(`${API}/programs/p1`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      names.push(body.name)
      return HttpResponse.json(program(body))
    }),
  )
  const { save } = installApp()
  mount('/window/settings?program=p1&settings=program/general&scope=p1')
  const name = await screen.findByDisplayValue(program().name)
  await userEvent.clear(name)
  await userEvent.type(name, 'Physics')
  await act(save)
  expect(names).toEqual(['Physics'])
})

test('a browser has no pages of windows: their address leads into Semestra', async () => {
  const router = mount('/window/settings?settings=account')
  await waitFor(() => expect(router.state.location.pathname).not.toContain('/window'))
})

test('a narrow window of the app keeps the desktop layout, with its menu and Back and Forward', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  const { bridge } = installApp({ platform: 'win32' })
  mount('/p/p1/notes')
  await screen.findByText('Notes page')
  await userEvent.click(screen.getByRole('button', { name: 'Menu' }))
  expect(bridge.showMenu).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled()
})

test('a browser, which has them itself, shows no menu and no Back and Forward', async () => {
  mount('/p/p1/notes')
  await screen.findByText('Notes page')
  for (const name of ['Menu', 'Back', 'Forward'])
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
})
