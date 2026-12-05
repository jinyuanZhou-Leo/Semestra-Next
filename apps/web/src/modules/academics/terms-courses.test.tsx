import type { Course } from '@semestra/api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Percent } from 'lucide-react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { defineModule } from '@/app/extensions'
import { ModuleRegistry } from '@/app/registry'
import auth from '@/modules/auth/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'
import academics from './manifest'
import { type World, academicsHandlers, defaultWorld } from './test-data'
import { COURSE_COLUMNS, type CourseColumn } from './types'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

let world: World
let gradeReads = 0
beforeEach(() => {
  world = defaultWorld()
  gradeReads = 0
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
    // The route starts the course table's grade column (the grading module's) with the page.
    http.get(`${API}/programs/:programId/course-grades`, () => {
      gradeReads += 1
      return HttpResponse.json({
        program_id: 'p1',
        max_points: 4,
        hide_grades: false,
        gpa: null,
        average_percentage: null,
        credits_counted: 0,
        credits_earned: 0,
        credits_required: null,
        progress: null,
        graded_course_count: 0,
        term_count: 0,
        terms: [],
      })
    }),
    ...academicsHandlers(world),
  )
})

function mount(path: string, extra: ReturnType<typeof defineModule>[] = []) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <ModuleRegistry value={[auth, settings, academics, ...extra]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  return router
}

/** The app subtree remounts once when the saved language arrives; wait it out before clicking. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)))

const search = (router: ReturnType<typeof mount>) =>
  router.state.location.search as Record<string, string>

test('the old All courses address opens the courses tab', async () => {
  const router = mount('/p/p1/courses')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/academics'))
  expect(search(router)).toEqual({ tab: 'courses' })
  expect(await screen.findByRole('link', { name: 'Computer Fundamentals' })).toBeInTheDocument()
  expect(screen.getByRole('tab', { name: 'Courses', selected: true })).toBeInTheDocument()
})

test('the terms tab selects the current term and shows its courses', async () => {
  mount('/p/p1/academics')
  const list = await screen.findByRole('list', { name: 'Terms' })
  const items = within(list).getAllByRole('button')
  // Newest first, the current one marked and selected.
  expect(
    items.map((item) => within(item).getAllByText(/Fall 2025|Winter 2026/)[0]?.textContent),
  ).toEqual(['Winter 2026', 'Fall 2025'])
  expect(items[0]).toHaveAttribute('aria-current', 'true')
  await settle()
  expect(await screen.findByRole('link', { name: 'Linear Algebra' })).toBeInTheDocument()
  // The term column is gone: this view is about one term.
  expect(screen.queryByRole('columnheader', { name: 'Terms' })).not.toBeInTheDocument()
})

test('picking a term selects it and carries over to the courses tab as its filter', async () => {
  const router = mount('/p/p1/academics')
  const list = await screen.findByRole('list', { name: 'Terms' })
  await userEvent.click(within(list).getByRole('button', { name: /Fall 2025/ }))
  await waitFor(() => expect(search(router).term).toBe('t1'))
  // Only the year-long course runs in Fall 2025.
  expect(await screen.findByRole('link', { name: 'Year-long design' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Linear Algebra' })).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('tab', { name: 'Courses' }))
  await waitFor(() => expect(search(router).tab).toBe('courses'))
  expect(search(router).term).toBe('t1')
  expect(await screen.findByRole('combobox', { name: 'Term' })).toHaveTextContent('Fall 2025')
  expect(screen.queryByRole('link', { name: 'Linear Algebra' })).not.toBeInTheDocument()
})

test('a term can be made the current one, and follows the calendar again', async () => {
  mount('/p/p1/academics?term=t1')
  expect(await screen.findByRole('heading', { name: 'Fall 2025' })).toBeInTheDocument()
  const pane = screen.getByRole('region', { name: 'Fall 2025' })
  const more = within(pane).getByRole('button', { name: 'More actions' })
  await userEvent.click(more)
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Set as current term' }))
  expect(await within(pane).findByText('Now')).toBeInTheDocument()
  await userEvent.click(more)
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Follow the calendar' }))
  await waitFor(() => expect(within(pane).queryByText('Now')).not.toBeInTheDocument())
})

test('the term list only selects: its operations live in the title menu, once', async () => {
  mount('/p/p1/academics?term=t1')
  await screen.findByRole('heading', { name: 'Fall 2025' })
  const list = screen.getByRole('list', { name: 'Terms' })
  expect(within(list).queryAllByRole('button', { name: /current term|Pin|Unpin/ })).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'More actions' }))
  for (const name of ['Pin to sidebar', 'Term settings', 'Delete term']) {
    expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument()
  }
})

test('selecting rows puts the batch actions in place of the search and filters', async () => {
  mount('/p/p1/academics?tab=courses')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  const searchBox = screen.getByRole('searchbox', { name: 'Search courses' })
  const filters = searchBox.closest<HTMLElement>('div:has(> [data-slot=input-group])')!
  const toolbar = screen.getByRole('toolbar', { hidden: true })
  // Both live in one grid cell, so the row keeps its height and the table never moves.
  expect(filters.parentElement).toBe(toolbar.parentElement)
  expect(within(filters).getByRole('combobox', { name: 'Term' })).toBeInTheDocument()
  expect(toolbar).toHaveAttribute('inert')

  await userEvent.click(screen.getByRole('checkbox', { name: 'Select APS105H1' }))
  await waitFor(() => expect(toolbar).not.toHaveAttribute('inert'))
  expect(filters).toHaveAttribute('inert')
  expect(within(toolbar).getByText('1 selected')).toBeInTheDocument()
  expect(within(toolbar).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: 'Select APS105H1' }).closest('tr')).toHaveAttribute(
    'data-state',
    'selected',
  )
  expect(searchBox.closest('[inert]')).toBe(filters)

  await userEvent.click(within(toolbar).getByRole('button', { name: 'Clear selection' }))
  await waitFor(() => expect(toolbar).toHaveAttribute('inert'))
  expect(filters).not.toHaveAttribute('inert')

  await userEvent.click(screen.getByRole('checkbox', { name: 'Select MAT188H1' }))
  await waitFor(() => expect(toolbar).not.toHaveAttribute('inert'))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(toolbar).toHaveAttribute('inert'))
  expect(screen.getByRole('checkbox', { name: 'Select MAT188H1' })).not.toBeChecked()
})

test('batch delete asks first, then deletes the selected courses', async () => {
  const deleted: string[] = []
  server.use(
    http.delete(`${API}/courses/:id`, ({ params }) => {
      deleted.push(String(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  )
  mount('/p/p1/academics?tab=courses')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Select APS105H1' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Select MAT188H1' }))
  const toolbar = screen.getByRole('toolbar')
  await userEvent.click(within(toolbar).getByRole('button', { name: 'Delete' }))
  const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 courses?' })
  expect(deleted).toEqual([])
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(deleted.toSorted()).toEqual(['c1', 'c2']))
})

test('each column that contributes filters gets its own dropdown', async () => {
  const gpa = defineModule({
    id: 'fake-gpa',
    kind: 'core',
    name: () => 'Fake GPA',
    description: () => '',
    icon: Percent,
    extensions: {
      [COURSE_COLUMNS]: [
        {
          id: 'fake.gpa',
          header: () => 'GPA',
          cell: () => null,
          filter: [
            { id: 'fake.high', label: () => 'GPA ≥ 3.5', test: (c: Course) => c.id === 'c1' },
            { id: 'fake.hidden', label: () => 'Hidden', test: () => true, available: () => false },
          ],
        },
      ] satisfies CourseColumn[],
    },
  })
  mount('/p/p1/academics?tab=courses', [gpa])
  await screen.findByRole('link', { name: 'Linear Algebra' })
  await settle()
  const dropdown = screen.getByRole('combobox', { name: 'GPA' })
  expect(dropdown).toHaveTextContent('Any GPA')
  await userEvent.click(dropdown)
  expect(screen.queryByRole('option', { name: 'Hidden' })).not.toBeInTheDocument()
  await userEvent.click(await screen.findByRole('option', { name: 'GPA ≥ 3.5' }))
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'Linear Algebra' })).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('link', { name: 'Computer Fundamentals' })).toBeInTheDocument()
})

test('a course is pinned from its row menu and then shows a pin mark', async () => {
  mount('/p/p1/academics?tab=courses')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  const menu = screen.getByRole('button', { name: 'Actions for APS105H1' })
  await userEvent.click(menu)
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Pin to sidebar' }))
  expect(
    await within(screen.getByRole('row', { name: /APS105H1/ })).findByText('Pinned'),
  ).toBeInTheDocument()
  expect(menu.isConnected).toBe(true)
  await userEvent.click(menu)
  expect(await screen.findByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument()
})

test('a single course is deleted from its row menu after a confirmation', async () => {
  const deleted: string[] = []
  server.use(
    http.delete(`${API}/courses/:id`, ({ params }) => {
      deleted.push(String(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  )
  mount('/p/p1/academics?tab=courses')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  await userEvent.click(screen.getByRole('button', { name: 'Actions for APS105H1' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete course' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(deleted).toEqual([])
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete course' }))
  await waitFor(() => expect(deleted).toEqual(['c1']))
})

test('each tab has exactly one Add course control, and the header button follows the tab', async () => {
  mount('/p/p1/academics?tab=courses')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  expect(screen.getAllByRole('button', { name: 'Add course' })).toHaveLength(1)
  expect(screen.queryByText('New term')).not.toBeInTheDocument()
})

test("the terms tab has New term in the header and Add course under the term's table", async () => {
  mount('/p/p1/academics?term=t1')
  await screen.findByRole('heading', { name: 'Fall 2025' })
  expect(await screen.findByText('New term')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Add course' })).toHaveLength(1)
})

test("the route's prefetch starts the grade column, which the table then reads from the cache", async () => {
  mount('/p/p1/academics?tab=courses')
  expect(await screen.findByText('Add course')).toBeInTheDocument()
  await waitFor(() => expect(gradeReads).toBe(1))
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(gradeReads).toBe(1)
})
