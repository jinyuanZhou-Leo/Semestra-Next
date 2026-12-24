import { RESTART } from '@semestra/desktop-bridge'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { FileText, NotebookPen } from 'lucide-react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineModule } from '@/app/extensions'
import { ModuleRegistry } from '@/app/registry'
import academics from '@/modules/academics/manifest'
import { closeNewTerm } from '@/modules/academics/new-term'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import settings from '@/modules/settings/manifest'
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

function mount(path: string) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <ModuleRegistry value={[settings, academics, notes, desktop]}>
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

test('a command of the menus does not take the page away from under an open dialog', async () => {
  const { bridge, choose } = installApp()
  const router = mount('/p/p1/notes')
  await screen.findByText('Notes page')
  await waitFor(() => expect(bridge.setMenu).toHaveBeenCalled())
  act(() => choose('new-term'))
  await screen.findByRole('dialog', { name: 'New term' })
  act(() => choose('new-task'))
  expect(router.state.location.pathname).toBe('/p/p1/notes')
  expect(screen.getByRole('dialog', { name: 'New term' })).toBeInTheDocument()
})

test('the app shows the changelog, starts again and follows the theme when it asks the page to', async () => {
  const { bridge, choose } = installApp()
  mount('/p/p1/notes')
  await waitFor(() =>
    expect(bridge.setAppearance).toHaveBeenLastCalledWith({ theme: 'system', locale: 'en' }),
  )
  await screen.findByText('Notes page')
  act(() => choose('changelog'))
  expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
  // Also over a dialog: the app asks after an update was downloaded.
  act(() => choose(RESTART))
  await waitFor(() => expect(bridge.restart).toHaveBeenCalled())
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
