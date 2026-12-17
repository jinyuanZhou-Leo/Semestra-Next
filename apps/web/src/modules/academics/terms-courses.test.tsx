import type { Course, CourseGrade } from '@semestra/api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Percent } from 'lucide-react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { defineModule } from '@/app/extensions'
import { ModuleRegistry } from '@/app/registry'
import auth from '@/modules/auth/manifest'
import grading from '@/modules/grading/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'
import { countRenders, whenIdle } from '@/test-render-count'
import academics from './manifest'
import { type World, academicsHandlers, defaultWorld } from './test-data'
import { COURSE_COLUMNS, type CourseColumn } from './types'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

let world: World
let gradeReads = 0
/** What the course-grades read answers, and (when set) what it waits for first. */
let courseGrades: { hide_grades: boolean; items: CourseGrade[] }
let gradesGate: Promise<void> | null
beforeEach(() => {
  world = defaultWorld()
  gradeReads = 0
  courseGrades = { hide_grades: false, items: [] }
  gradesGate = null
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
    http.get(`${API}/programs/:programId/course-grades`, async () => {
      gradeReads += 1
      await gradesGate
      return HttpResponse.json({ program_id: 'p1', max_points: 4, ...courseGrades })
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

/** The page's list: "All courses" and the terms, grouped by date. */
const termList = () => screen.findByRole('navigation', { name: 'Terms' })

test('the old All courses address opens All courses', async () => {
  const router = mount('/p/p1/courses')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/academics'))
  expect(search(router)).toEqual({ term: 'all' })
  expect(await screen.findByRole('link', { name: 'Computer Fundamentals' })).toBeInTheDocument()
  expect(within(await termList()).getByRole('button', { name: 'All courses' })).toHaveAttribute(
    'aria-current',
    'true',
  )
})

test('addresses from the tabbed page still open what they showed', async () => {
  // The courses tab was all courses; with a term it was that term's courses.
  let router = mount('/p/p1/academics?tab=courses')
  await waitFor(() => expect(search(router)).toEqual({ term: 'all' }))
  cleanup()
  router = mount('/p/p1/academics?tab=courses&term=t1')
  await waitFor(() => expect(search(router)).toEqual({ term: 't1' }))
  expect(await screen.findByRole('heading', { name: 'Fall 2025' })).toBeInTheDocument()
  cleanup()
  router = mount('/p/p1/academics?tab=terms')
  await waitFor(() => expect(search(router)).toEqual({}))
})

test('the terms tab selects the current term and shows its courses', async () => {
  mount('/p/p1/academics')
  const list = await termList()
  const items = within(list).getAllByRole('button', { name: /Fall 2025|Winter 2026/ })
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

test('the list picks a term or all courses; the table has no term filter of its own', async () => {
  const router = mount('/p/p1/academics')
  const list = await termList()
  await userEvent.click(within(list).getByRole('button', { name: /Fall 2025/ }))
  await waitFor(() => expect(search(router).term).toBe('t1'))
  // Only the year-long course runs in Fall 2025.
  expect(await screen.findByRole('link', { name: 'Year-long design' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Linear Algebra' })).not.toBeInTheDocument()

  await userEvent.click(within(list).getByRole('button', { name: 'All courses' }))
  await waitFor(() => expect(search(router)).toEqual({ term: 'all' }))
  expect(await screen.findByRole('link', { name: 'Linear Algebra' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Terms' })).toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'Term' })).not.toBeInTheDocument()

  await userEvent.click(within(list).getByRole('button', { name: /Fall 2025/ }))
  await waitFor(() => expect(search(router)).toEqual({ term: 't1' }))
})

test('a term can be made the current one, and follows the calendar again', async () => {
  mount('/p/p1/academics?term=t1')
  expect(await screen.findByRole('heading', { name: 'Fall 2025' })).toBeInTheDocument()
  const pane = screen.getByRole('region', { name: 'Fall 2025' })
  // "Now" marks the current term in the list only, not again in the title.
  const fall = within(await termList()).getByRole('button', { name: /Fall 2025/ })
  const more = within(pane).getByRole('button', { name: 'More actions' })
  await userEvent.click(more)
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Set as current term' }))
  expect(await within(fall).findByText('Now')).toBeInTheDocument()
  expect(within(pane).queryByText('Now')).not.toBeInTheDocument()
  await userEvent.click(more)
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Follow the calendar' }))
  await waitFor(() => expect(within(fall).queryByText('Now')).not.toBeInTheDocument())
})

test('the term list only selects: its operations live in the title menu, once', async () => {
  mount('/p/p1/academics?term=t1')
  await screen.findByRole('heading', { name: 'Fall 2025' })
  const list = await termList()
  expect(within(list).queryAllByRole('button', { name: /current term|Pin|Unpin/ })).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'More actions' }))
  for (const name of ['Pin to sidebar', 'Term settings', 'Delete term']) {
    expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument()
  }
})

test('selecting rows puts the batch actions in place of the search and filters', async () => {
  mount('/p/p1/academics?term=all')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  const searchBox = screen.getByRole('searchbox', { name: 'Search courses' })
  const filters = searchBox.closest<HTMLElement>('div:has(> [data-slot=input-group])')!
  const toolbar = screen.getByRole('toolbar', { hidden: true })
  // Both live in one grid cell, so the row keeps its height and the table never moves.
  expect(filters.parentElement).toBe(toolbar.parentElement)
  expect(within(filters).getByRole('combobox', { name: 'Subject' })).toBeInTheDocument()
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

test('checking a course renders that row, and asking about one renders none', async () => {
  mount('/p/p1/academics?term=all')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await whenIdle()
  const checking = await countRenders(() =>
    userEvent.click(screen.getByRole('checkbox', { name: 'Select APS105H1' })),
  )
  expect(screen.getByRole('toolbar')).toHaveTextContent('1 selected')
  expect(checking.get('CoursesTable')).toBe(0)
  expect(checking.get('CourseRow')).toBe(1)
  // The table renders again for the dialog; its rows and columns stay what they were.
  await userEvent.click(screen.getByRole('button', { name: 'Actions for MAT188H1' }))
  const asking = await countRenders(async () => {
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete course' }))
    await screen.findByRole('alertdialog')
  })
  expect(asking.get('CoursesTable')).toBeGreaterThan(0)
  expect(asking.get('CourseRow')).toBe(0)
})

test('batch delete asks first, then deletes the selected courses', async () => {
  const deleted: string[] = []
  server.use(
    http.delete(`${API}/courses/:id`, ({ params }) => {
      deleted.push(String(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  )
  mount('/p/p1/academics?term=all')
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
  mount('/p/p1/academics?term=all', [gpa])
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
  mount('/p/p1/academics?term=all')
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
  mount('/p/p1/academics?term=all')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  await userEvent.click(screen.getByRole('button', { name: 'Actions for APS105H1' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete course' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(deleted).toEqual([])
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete course' }))
  await waitFor(() => expect(deleted).toEqual(['c1']))
})

test('the page has one Add course button, and New term sits with the term list', async () => {
  for (const path of ['/p/p1/academics?term=all', '/p/p1/academics?term=t1']) {
    mount(path)
    const list = await termList()
    expect(screen.getAllByRole('button', { name: 'Add course' })).toHaveLength(1)
    expect(within(list).getByRole('button', { name: 'New term' })).toBeInTheDocument()
    cleanup()
  }
})

test("an empty term points at the page's Add course instead of adding a second one", async () => {
  world.courses = world.courses.filter((c) => !c.term_ids.includes('t1'))
  mount('/p/p1/academics?term=t1')
  expect(await screen.findByText('No courses in this term')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Add course' })).toHaveLength(1)
})

test('a column with no value in the term is left out there, and kept in All courses', async () => {
  const points = defineModule({
    id: 'fake-points',
    kind: 'core',
    name: () => 'Fake points',
    description: () => '',
    icon: Percent,
    extensions: {
      [COURSE_COLUMNS]: [
        {
          id: 'fake.points',
          header: () => 'Points',
          numeric: true,
          hasValue: (c: Course) => c.id === 'c3',
          cell: (c: Course) => (c.id === 'c3' ? '4.00' : '—'),
        },
      ] satisfies CourseColumn[],
    },
  })
  // Fall 2025 has the year-long course, the only one with a value.
  mount('/p/p1/academics?term=t1', [points])
  await screen.findByRole('link', { name: 'Year-long design' })
  expect(screen.getByRole('columnheader', { name: 'Points' })).toBeInTheDocument()
  cleanup()

  // Without the year-long course, no course in Winter 2026 has a value.
  world.courses = world.courses.filter((c) => c.id !== 'c3')
  mount('/p/p1/academics?term=t2', [points])
  await screen.findByRole('link', { name: 'Linear Algebra' })
  expect(screen.queryByRole('columnheader', { name: 'Points' })).not.toBeInTheDocument()
  cleanup()

  mount('/p/p1/academics?term=all', [points])
  await screen.findByRole('link', { name: 'Linear Algebra' })
  expect(screen.getByRole('columnheader', { name: 'Points' })).toBeInTheDocument()
})

test("the route's prefetch starts the grade column, which the table then reads from the cache", async () => {
  mount('/p/p1/academics?term=all')
  expect(await screen.findByText('Add course')).toBeInTheDocument()
  await waitFor(() => expect(gradeReads).toBe(1))
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(gradeReads).toBe(1)
})

function grade(
  course: Course,
  overrides: Omit<Partial<CourseGrade>, 'attributed_credits'>,
): CourseGrade {
  return {
    course_id: course.id,
    code: course.code,
    title: course.title,
    alias: null,
    credits: 0.5,
    include_in_gpa: true,
    basis: 'percentage',
    status: 'completed',
    percentage: null,
    current_percentage: null,
    points: null,
    letter: null,
    counts_in_gpa: true,
    year_long: false,
    attributed_credits: null,
    ...overrides,
  }
}

const courseById = (id: string) => world.courses.find((c) => c.id === id)!

test('a grade of a running course is set apart, even when it already counts like a final one', async () => {
  // "Count unfinished courses" gives a running course a percentage and points: only status says.
  courseGrades.items = [
    grade(courseById('c2'), { status: 'in_progress', percentage: 81, points: 3.7, letter: 'A-' }),
    grade(courseById('c1'), { status: 'completed', percentage: 92, points: 4, letter: 'A+' }),
  ]
  mount('/p/p1/academics?term=t2', [grading])
  await settle()
  const running = within(await screen.findByRole('row', { name: /MAT188H1/ }))
  const finished = within(screen.getByRole('row', { name: /APS105H1/ }))
  expect(running.getByText('81%').closest('[data-slot=tooltip-trigger]')).not.toBeNull()
  expect(running.getByText('3.70').closest('[data-slot=tooltip-trigger]')).not.toBeNull()
  expect(finished.getByText('92%').closest('[data-slot=tooltip-trigger]')).toBeNull()
  expect(finished.getByText('4.00').closest('[data-slot=tooltip-trigger]')).toBeNull()
  await userEvent.hover(running.getByText('81%'))
  expect(
    await screen.findByText("Current grade; the course isn't finished yet"),
  ).toBeInTheDocument()
})

test("a term's table waits for the GPAs, so the GPA column never pops in", async () => {
  let release = () => {}
  gradesGate = new Promise<void>((resolve) => (release = resolve))
  courseGrades.items = [grade(courseById('c3'), { percentage: 85, points: 3.7, letter: 'A-' })]
  mount('/p/p1/academics?term=t1', [grading])
  expect(await screen.findByRole('heading', { name: 'Fall 2025' })).toBeInTheDocument()
  await settle()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  release()
  expect(await screen.findByRole('columnheader', { name: 'GPA' })).toBeInTheDocument()
})

test('hidden grades keep the GPA column, concealed', async () => {
  courseGrades = {
    hide_grades: true,
    items: [grade(courseById('c3'), { percentage: 85, points: 3.7, letter: 'A-' })],
  }
  mount('/p/p1/academics?term=t1', [grading])
  expect(await screen.findByRole('columnheader', { name: 'GPA' })).toBeInTheDocument()
  expect(screen.queryByText('3.70')).not.toBeInTheDocument()
  // Their order would give the grades away, so the headings do not sort.
  expect(screen.queryByRole('button', { name: 'GPA' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Grade' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Title' })).toBeInTheDocument()
})

test('the grade and GPA columns sort, with courses that have none last either way', async () => {
  courseGrades.items = [
    grade(courseById('c1'), { percentage: 92, points: 4, letter: 'A+' }),
    grade(courseById('c2'), { percentage: 81, points: 3.7, letter: 'A-' }),
    grade(courseById('c3'), { status: 'in_progress' }),
  ]
  mount('/p/p1/academics?term=all', [grading])
  await screen.findByRole('link', { name: 'Linear Algebra' })
  await settle()
  const order = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('link')[0]?.textContent)
  for (const column of ['Grade', 'GPA']) {
    // Highest first, like the other number columns.
    await userEvent.click(screen.getByRole('button', { name: column }))
    expect(order()).toEqual(['Computer Fundamentals', 'Linear Algebra', 'Year-long design'])
    await userEvent.click(screen.getByRole('button', { name: column }))
    expect(order()).toEqual(['Linear Algebra', 'Computer Fundamentals', 'Year-long design'])
  }
})

test('a course without a code goes last whichever way the codes sort', async () => {
  world.courses = world.courses.map((c) => (c.id === 'c2' ? { ...c, code: null } : c))
  mount('/p/p1/academics?term=all')
  await screen.findByRole('searchbox', { name: 'Search courses' })
  await settle()
  const order = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('link')[0]?.textContent)
  await userEvent.click(screen.getByRole('button', { name: 'Code' }))
  expect(order()).toEqual(['Computer Fundamentals', 'Year-long design', 'Linear Algebra'])
  await userEvent.click(screen.getByRole('button', { name: 'Code' }))
  expect(order()).toEqual(['Year-long design', 'Computer Fundamentals', 'Linear Algebra'])
})

test('grades that arrive after the table is sorted by grade still put it in order', async () => {
  // The sort keys come with the rows: the rows must change when the grades do, not only the courses.
  let release = () => {}
  gradesGate = new Promise<void>((resolve) => (release = resolve))
  courseGrades.items = [
    grade(courseById('c1'), { percentage: 70, points: 2.7, letter: 'B-' }),
    grade(courseById('c2'), { percentage: 81, points: 3.7, letter: 'A-' }),
    grade(courseById('c3'), { percentage: 92, points: 4, letter: 'A+' }),
  ]
  mount('/p/p1/academics?term=all', [grading])
  await screen.findByRole('link', { name: 'Linear Algebra' })
  await settle()
  const order = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('link')[0]?.textContent)
  const before = order()
  await userEvent.click(screen.getByRole('button', { name: 'Grade' }))
  expect(order()).toEqual(before)
  release()
  await waitFor(() =>
    expect(order()).toEqual(['Year-long design', 'Linear Algebra', 'Computer Fundamentals']),
  )
})
