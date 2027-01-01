import type { Task, TaskList } from '@semestra/api-client'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { delay, http, HttpResponse } from 'msw'
import { beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { gradebook } from '@/modules/grading/test-data'
import { ImportHost } from '@/modules/imports/components/ImportHost'
import { builtInModules } from '@/app/registry'
import { API, apiError, newQueryClient, renderWithRouter, server } from '@/test-utils'
import { countRenders, whenIdle } from '@/test-render-count'
import { SidebarProvider } from '@/ui/sidebar'
import { Dialog, DialogContent, DialogTitle } from '@/ui/dialog'
import CounterCard from './cards/CounterCard'
import { DueWatch } from './DueWatcher'
import NewTaskButton from './cards/NewTaskButton'
import TodayCard from './cards/TodayCard'
import { flushCompletions } from './completion'
import CourseTasksSection from './mobile/CourseTasksSection'
import TasksMobilePage from './mobile/TasksMobilePage'
import TasksPage from './pages/TasksPage'
import { TaskDetail } from './components/TaskDetail'
import type { TaskActions } from './actions'
import tasksManifest from './manifest'
import { prefetchTasksPage } from './queries'
import { searchTasks } from './search'

const toastMock = vi.hoisted(() =>
  Object.assign(
    vi.fn<
      (message: string, options?: { action: { label: string; onClick: () => void } }) => void
    >(),
    { error: vi.fn<(message: string) => void>() },
  ),
)
vi.mock('sonner', () => ({ toast: toastMock }))

/** Where the page is narrow (always in jsdom) the title is the menu of lists. */
async function pickList(current: string, name: RegExp) {
  await userEvent.click(await screen.findByRole('button', { name: current }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name }))
}

const stamp = '2026-01-01T00:00:00Z'

function task(overrides: Partial<Task> & { id: string }): Task {
  return {
    program_id: 'p1',
    course_id: null,
    list_id: null,
    title: overrides.id,
    notes: '',
    due_date: null,
    due_time: null,
    priority: 'none',
    flagged: false,
    completed_at: null,
    position: 1,
    source_kind: null,
    source_ref: null,
    assessment_id: null,
    overdue: false,
    created_at: stamp,
    updated_at: stamp,
    ...overrides,
  } as Task
}

type Log = {
  creates: Record<string, unknown>[]
  completes: { id: string; body: unknown }[]
  updates: { id: string; body: Record<string, unknown> }[]
  deletes: string[]
  queries: Record<string, string>[]
}
let log: Log
let items: Task[]
let lists: TaskList[]
/** Holds task pages back, to see what the page shows while they load. */
let slow: boolean
/** The instants the backend's answers change by themselves, and how far its clock is behind. */
let changes: string[]
let serverLag: number
/** Its count of overdue tasks. */
let overdueCount: number
/** What it answers a save with: the term the task went to when the viewed term page lost it. */
let leftFor: { id: string; name: string } | null
/** What it says now: in how many seconds the first of those instants still to come by its clock is. */
const nextChangeIn = () => {
  const serverNow = Date.now() - serverLag
  const at = changes.map((iso) => Date.parse(iso)).find((t) => t > serverNow)
  return at === undefined ? 86_400 : Math.ceil((at - serverNow) / 1000)
}

beforeEach(() => {
  slow = false
  changes = []
  serverLag = 0
  overdueCount = 0
  leftFor = null
  toastMock.mockClear()
  log = { creates: [], completes: [], updates: [], deletes: [], queries: [] }
  items = [task({ id: 't1', title: 'Read chapter 3' }), task({ id: 't2', title: 'Lab report' })]
  lists = []
  server.use(
    ...academicsHandlers(defaultWorld()),
    http.get(`${API}/me/settings/tasks`, () =>
      HttpResponse.json({ namespace: 'tasks', values: {}, inherited: {} }),
    ),
    http.get(`${API}/programs/p1/task-lists`, () => HttpResponse.json({ items: lists })),
    // Text pasted into a new task and still being read or reviewed: none.
    http.get(`${API}/programs/p1/imports`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.get(`${API}/programs/p1/task-counts`, () =>
      HttpResponse.json({
        today: 0,
        overdue: overdueCount,
        next_change_in: nextChangeIn(),
        scheduled: 0,
        all: items.length,
        inbox: items.length,
        flagged: 0,
        completed: 0,
        lists: {},
        courses: {},
      }),
    ),
    http.get(`${API}/programs/p1/tasks`, async ({ request }) => {
      if (slow) await delay(200)
      const params = new URL(request.url).searchParams
      const finished = params.get('view') === 'completed' || params.get('completed') === 'only'
      const rows = items.filter((t) => (t.completed_at !== null) === finished)
      const limit = Number(params.get('limit') ?? 200)
      log.queries.push(Object.fromEntries(params))
      return HttpResponse.json({
        items: rows.slice(0, limit),
        next_cursor: rows.length > limit ? String(limit) : null,
        total: rows.length,
        next_change_in: nextChangeIn(),
      })
    }),
    http.post(`${API}/programs/p1/tasks`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      log.creates.push(body)
      const created = task({
        id: `n${log.creates.length}`,
        title: String(body.title),
        list_id: (body.list_id as string | undefined) ?? null,
      })
      items = [...items, created]
      return HttpResponse.json({ ...created, left_for: leftFor }, { status: 201 })
    }),
    http.patch(`${API}/tasks/:id`, async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>
      log.updates.push({ id: String(params.id), body })
      const current = items.find((t) => t.id === params.id)!
      const { viewing: _viewing, ...fields } = body
      const next = { ...current, ...fields } as Task
      items = items.map((t) => (t.id === next.id ? next : t))
      return HttpResponse.json({ ...next, left_for: leftFor })
    }),
    http.delete(`${API}/tasks/:id`, ({ params }) => {
      log.deletes.push(String(params.id))
      items = items.filter((t) => t.id !== params.id)
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(`${API}/tasks/:id\\:complete`, async ({ params, request }) => {
      const body = await request.json()
      log.completes.push({ id: String(params.id), body })
      items = items.filter((t) => t.id !== params.id)
      return HttpResponse.json(task({ id: String(params.id), completed_at: stamp }))
    }),
  )
})

/** The page as on a computer: in the app shell, whose sidebar provider the lists column uses. */
function renderTasksPage() {
  return renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'program', programId: 'p1' }} />
    </SidebarProvider>,
  )
}

test('a cold start fetches the remembered list only, not the default one first', async () => {
  server.use(
    http.post(`${API}/me/ui-state\\:get`, async () => {
      await delay(50)
      return HttpResponse.json({ items: { 'tasks.selection.p1': 'flagged' } })
    }),
  )
  renderTasksPage()
  await waitFor(() => expect(log.queries.length).toBeGreaterThan(0))
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
  expect(log.queries.map((q) => q.view)).toEqual(log.queries.map(() => 'flagged'))
})

test('the entry prefetch starts the remembered list, which the page then reads from the cache', async () => {
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () =>
      HttpResponse.json({
        items: {
          'tasks.selection.p1': 'flagged',
          'tasks.view.p1.flagged': { sort: 'due', doneOpen: null },
        },
      }),
    ),
  )
  const queryClient = newQueryClient()
  prefetchTasksPage({ kind: 'program', programId: 'p1' }, queryClient, {
    preload: false,
    modules: [],
  })
  await waitFor(() => expect(log.queries.length).toBeGreaterThan(0))
  renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'program', programId: 'p1' }} />
    </SidebarProvider>,
    queryClient,
  )
  expect(await screen.findByText('Read chapter 3')).toBeTruthy()
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
  // The open list of the remembered selection and sort was asked for once, by the prefetch.
  expect(log.queries.filter((q) => q.completed !== 'only' && q.view === 'flagged')).toHaveLength(1)
  expect(log.queries.filter((q) => q.view === 'flagged')[0]).toMatchObject({ sort: 'due' })
})

test("the entry prefetch asks for what the page's rows show, so nothing in them arrives later", async () => {
  const asked: string[] = []
  const listen = ({ request }: { request: Request }) => {
    const url = new URL(request.url)
    asked.push(`${request.method} ${url.pathname}${url.search}`)
  }
  server.events.on('request:start', listen)
  try {
    const queryClient = newQueryClient()
    prefetchTasksPage({ kind: 'program', programId: 'p1' }, queryClient, {
      preload: false,
      modules: builtInModules,
    })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const prefetched = new Set(asked)
    renderWithRouter(
      <SidebarProvider>
        <TasksPage scope={{ kind: 'program', programId: 'p1' }} />
      </SidebarProvider>,
      queryClient,
    )
    expect(await screen.findByText('Read chapter 3')).toBeTruthy()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    // The course tags (the Program's courses), the links to the platform and the settings were
    // asked for with the list, not by the rows once they showed.
    const rowReads = (request: string) => /\/courses\?|\/lms\/|\/me\/settings\/tasks/.test(request)
    expect([...prefetched].filter(rowReads)).toHaveLength(4)
    expect(asked.filter((request) => !prefetched.has(request)).filter(rowReads)).toEqual([])
  } finally {
    server.events.removeListener('request:start', listen)
  }
})

test('the page lists the tasks and adds one from the header button with its chips', async () => {
  renderTasksPage()
  expect(await screen.findByText('Read chapter 3')).toBeTruthy()
  expect(screen.getByText('Lab report')).toBeTruthy()
  // The header's button comes first; the empty row at the end of the list is the other one.
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  const input = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.type(input, 'Write essay')
  await userEvent.click(within(input.closest('li')!).getByRole('button', { name: 'Flag' }))
  await userEvent.type(input, '{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toEqual({ title: 'Write essay', flagged: true })
  expect(await screen.findByText('Write essay')).toBeTruthy()
})

test('the Enter that ends a composition in Safari does not add the new task', async () => {
  renderTasksPage()
  await userEvent.click((await screen.findAllByRole('button', { name: 'New task' }))[0]!)
  const input = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.type(input, 'Write essay')
  // Safari: `compositionend` comes first, so only `keyCode` tells what this Enter was for.
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, isComposing: false })
  expect(input).toHaveValue('Write essay')
  expect(log.creates).toHaveLength(0)
})

/** The fall term page, where the server answers each save with `leftFor`. */
function renderFallPage() {
  return renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'term', programId: 'p1', termId: 't1' }} />
    </SidebarProvider>,
  )
}

const WINTER = { id: 't2', name: 'Winter 2026' }

/** The one toast so far: its text, and the button's label and click. */
async function theToast() {
  await waitFor(() => expect(toastMock).toHaveBeenCalledTimes(1))
  const [message, options] = toastMock.mock.calls[0]!
  if (!options) throw new Error('no button')
  return { message, label: options.action.label, open: options.action.onClick }
}

test('a task added on a term page that the server files under another term says which, with a way there', async () => {
  leftFor = WINTER
  const { router } = renderFallPage()
  expect(await screen.findByText('Read chapter 3')).toBeTruthy()
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Pay rent{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  // The page says where it is; the server says whether the task is still there.
  expect(log.creates[0]).toEqual({ title: 'Pay rent', viewing: { term_id: 't1', list_id: null } })
  const toast = await theToast()
  expect([toast.message, toast.label]).toEqual(['Added to Winter 2026', 'View term'])
  toast.open()
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/t/t2/tasks'))
})

test('a due date moved to another term in the details says where the task went', async () => {
  items = [task({ id: 't2', title: 'Lab report', due_date: '2025-12-15' })]
  const { router } = renderFallPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('button', { name: 'Due date' }))
  await pickDay(/January 10/, { nextMonth: true })
  leftFor = WINTER
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]!.body).toEqual({
    due_date: '2026-01-10',
    viewing: { term_id: 't1', list_id: null },
  })
  const toast = await theToast()
  expect(toast.message).toBe('Moved to Winter 2026')
  toast.open()
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/t/t2/tasks'))
})

test("a course changed in a task's row that moves it to another term says where it went", async () => {
  // A fall course's task due in early January; the full-year course puts it in winter.
  const world = defaultWorld()
  world.courses.push({
    ...world.courses[2]!,
    id: 'c4',
    code: 'CSC108H1',
    title: 'Programming',
    term_ids: ['t1'],
  })
  server.use(...academicsHandlers(world))
  items = [task({ id: 't2', title: 'Lab report', course_id: 'c4', due_date: '2026-01-08' })]
  renderFallPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Course' }))
  leftFor = WINTER
  await userEvent.click(await screen.findByRole('menuitem', { name: /ESC180Y1/ }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]!.body).toEqual({
    course_id: 'c3',
    viewing: { term_id: 't1', list_id: null },
  })
  expect((await theToast()).message).toBe('Moved to Winter 2026')
})

test("in a term's own list the page sends the list, and only the server's answer brings a toast", async () => {
  lists = [
    {
      id: 'l1',
      program_id: 'p1',
      term_id: 't1',
      name: 'Fall list',
      color: null,
      position: 1,
    } as TaskList,
  ]
  // A full-year course's task due in winter, shown in the fall list it was filed in.
  items = [
    task({
      id: 't2',
      title: 'Spring essay',
      list_id: 'l1',
      course_id: 'c3',
      due_date: '2026-02-10',
    }),
  ]
  renderFallPage()
  await pickList('All', /^Fall list/)
  expect(await screen.findByText('Spring essay')).toBeTruthy()
  // Added to the list: still in it, the server says (left_for null), so nothing is said.
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Spring quiz{Enter}')
  expect(await screen.findByText('Spring quiz')).toBeTruthy()
  expect(log.creates[0]).toMatchObject({ viewing: { term_id: 't1', list_id: 'l1' } })
  // Taken out of the list: now only winter shows it.
  await userEvent.click(screen.getByRole('button', { name: 'More actions for Spring essay' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('combobox', { name: 'List' }))
  await userEvent.click(await screen.findByRole('option', { name: 'Unsorted' }))
  leftFor = WINTER
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
  // The one toast is the move's: the add said nothing.
  expect((await theToast()).message).toBe('Moved to Winter 2026')
})

test('a course page does not ask whether a saved task left it: it shows every term of the course', async () => {
  renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'course', programId: 'p1', courseId: 'c3' }} />
    </SidebarProvider>,
  )
  expect(await screen.findByText('Read chapter 3')).toBeTruthy()
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Write essay{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).not.toHaveProperty('viewing')
})

test("a to-do that is a platform assignment opens the assignment's details from its row", async () => {
  server.use(
    http.get(`${API}/programs/p1/lms/assignment-targets`, () =>
      HttpResponse.json({
        items: [{ course_id: 'c1', assignment_id: 'a7', assessment_id: null, task_id: 't2' }],
      }),
    ),
  )
  const { router } = renderTasksPage()
  // Only the to-do that is an assignment has the button.
  await userEvent.click(await screen.findByRole('button', { name: 'Assignment details' }))
  expect(router.state.location.search).toEqual({ assignment: 'c1:a7' })
})

test('a to-do made from an announcement opens it from its row', async () => {
  server.use(
    http.get(`${API}/programs/p1/lms/announcement-tasks`, () =>
      HttpResponse.json({ items: [{ task_id: 't2', course_id: 'c1', announcement_id: 'n7' }] }),
    ),
  )
  const { router } = renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Announcement' }))
  await waitFor(() =>
    expect(router.state.location.href).toBe('/p/p1/c/c1/announcements?post=c1%3An7'),
  )
})

test("a to-do's details say how its assignment stands, from what the sync kept", async () => {
  server.use(
    http.get(`${API}/programs/p1/lms/assignment-targets`, () =>
      HttpResponse.json({
        items: [
          {
            course_id: 'c1',
            assignment_id: 'a7',
            assessment_id: null,
            task_id: 't2',
            state: 'offline',
            status: 'unsubmitted',
            missing: false,
            late: false,
            online: false,
            marks: [],
          },
        ],
      }),
    ),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: null, program_connection_id: null }),
    ),
    // The platform's name by the block (asked for once its code has loaded, so only when an
    // earlier test loaded it first).
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({ program_id: 'p1', connection_id: null, connection: null, link_count: 0 }),
    ),
  )
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  // Handed in on paper: never "not submitted".
  expect(await within(sheet).findByText('No online submission')).toBeInTheDocument()
})

test('a checked-off task waits in place, can be unchecked, and is then completed', async () => {
  renderTasksPage()
  const check = await screen.findByRole('checkbox', { name: 'Complete Lab report' })
  await userEvent.click(check)
  expect(check).toBeChecked()
  // Unchecked while it waits: nothing is saved, even once the waits are flushed.
  await userEvent.click(check)
  expect(check).not.toBeChecked()
  await act(() => flushCompletions())
  await userEvent.click(check)
  await act(() => flushCompletions())
  expect(log.completes).toEqual([{ id: 't2', body: { completed: true } }])
})
test('text pasted into a new task is read for its dates and reviewed in its place', async () => {
  const pastedSession = {
    id: 's1',
    program_id: 'p1',
    source_kind: 'paste',
    source_meta: { pasted: { page: { scope: 'term', id: 'term1' } } },
    target: { kind: 'term', term_id: 'term1' },
    status: 'ready',
    job_id: null,
    source_refs: [],
    summary: { counts: { task: 2, event_patch: 1 }, accepted: {}, issues: {} },
    error_code: null,
    excerpt: 'Midterm: Oct 20 Lab 2 due Oct 24',
    created_at: stamp,
    updated_at: stamp,
    committed_at: null,
  }
  const draft = {
    session_id: 's1',
    decision: 'accept',
    issues: [],
    depends_on: [],
    result: null as { created_id: string } | null,
    evidence: {},
    confidence: {},
  }
  let detail = {
    ...pastedSession,
    items: [
      {
        ...draft,
        id: 'i1',
        type: 'task',
        position: 0,
        data: { title: 'Lab 2', due_date: '2026-10-24' },
        evidence: { due_date: { quote: 'Lab 2 due Oct 24' } },
        confidence: { due_date: 'medium' },
      },
      {
        ...draft,
        id: 'i2',
        type: 'task',
        position: 1,
        data: { title: 'Midterm', due_date: '2026-10-20' },
      },
      {
        ...draft,
        id: 'i3',
        type: 'event_patch',
        position: 2,
        data: {
          event_id: 'e1',
          label: 'Final exam',
          changes: { date: { old: '2026-12-10', new: '2026-12-12', apply: true } },
        },
      },
    ],
  }
  const created: Record<string, unknown>[] = []
  const decided: unknown[] = []
  let committed = false
  server.use(
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({ items: created.length ? [pastedSession] : [], next_cursor: null }),
    ),
    http.post(`${API}/programs/p1/imports`, async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json(detail, { status: 201 })
    }),
    http.get(`${API}/imports/s1`, () => HttpResponse.json(detail)),
    http.patch(`${API}/imports/s1/items/:itemId`, async ({ params, request }) => {
      const body = (await request.json()) as { decision?: string }
      decided.push({ id: params.itemId, ...body })
      detail = {
        ...detail,
        items: detail.items.map((i) =>
          i.id === params.itemId ? { ...i, decision: body.decision ?? i.decision } : i,
        ),
      }
      return HttpResponse.json(detail)
    }),
    http.post(`${API}/imports/s1:commit`, () => {
      committed = true
      items = [...items, task({ id: 'n1', title: 'Lab 2' })]
      detail = {
        ...detail,
        status: 'committed',
        items: detail.items.map((i) =>
          i.decision === 'accept' ? { ...i, result: { created_id: 'n1' } } : i,
        ),
      }
      return HttpResponse.json({ session: detail, created: 1, updated: 0, failed: 0 })
    }),
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [{ purpose: 'extraction', available: true, provider_id: 'pv1', reason: null }],
      }),
    ),
  )
  renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'term', programId: 'p1', termId: 'term1' }} />
      <ImportHost />
    </SidebarProvider>,
  )
  expect(await screen.findByText('Read chapter 3')).toBeTruthy()
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  const pasted = 'Midterm: Oct 20\nLab 2 due Oct 24'
  const title = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.click(title)
  await userEvent.paste('Old announcement\nQuiz Friday')
  expect(screen.getByRole('button', { name: 'Import from this text' })).toBeInTheDocument()
  // Editing the title withdraws the offer: it was for what the paste put there.
  await userEvent.type(title, '!')
  expect(screen.queryByRole('button', { name: 'Import from this text' })).toBeNull()

  await userEvent.clear(title)
  await userEvent.paste(pasted)
  await act(() => userEvent.click(screen.getByRole('button', { name: 'Import from this text' })))

  // Read right away, with nothing else to confirm, and reviewed in the list: no dialog.
  expect(await screen.findByText('Found 3 items in the pasted text')).toBeTruthy()
  // Everything here goes to the to-do list: no "Import to" choice that would take a row away.
  const lab = screen.getByDisplayValue('Lab 2').closest<HTMLElement>('[data-import-item]')!
  // (Its "More" holds only the place it has none of.)
  await userEvent.click(within(lab).getByRole('button', { name: 'More' }))
  expect(await screen.findByLabelText('Location')).toBeTruthy()
  expect(screen.queryByText('Import to')).toBeNull()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(created).toEqual([
    {
      source_kind: 'paste',
      target: { kind: 'term', term_id: 'term1' },
      text: pasted,
      // The page it was pasted on: the status line comes back to it.
      source_meta: { pasted: { page: { scope: 'term', id: 'term1' } } },
    },
  ])
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(log.creates).toHaveLength(0)
  // A value read uncertainly is pointed at below, as in the import dialog: it opens the words
  // it was read from, and can be kept as read.
  await userEvent.click(screen.getByRole('button', { name: '1 to check' }))
  expect(await screen.findByText('Lab 2 due Oct 24')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Looks right' })).toBeTruthy()

  // What AI read is not thrown away at one click, even untouched.
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Discard this import?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

  await userEvent.click(screen.getByRole('checkbox', { name: 'Import Midterm' }))
  await waitFor(() =>
    expect(decided).toEqual([{ id: 'i2', decision: 'reject', only_touched: true }]),
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Add 2 items' }))
  // Added: the to-do is in the list, marked for a moment, and the block is gone with nothing
  // left in its place.
  const added = await screen.findByRole('button', { name: 'Edit title: Lab 2' })
  expect(added.closest('li')).toHaveAttribute('data-just-added')
  await waitFor(() => expect(screen.queryByText('Found 3 items in the pasted text')).toBeNull())
  expect(committed).toBe(true)
})

test('an empty list says so, and the header button opens a new task in its place', async () => {
  items = []
  renderTasksPage()
  expect(await screen.findByText('No tasks here')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'New task' }))
  expect(screen.getByRole('textbox', { name: 'New task' })).toHaveFocus()
  expect(screen.queryByText('No tasks here')).toBeNull()
})

test('a list with only finished tasks says it is empty, under the row that counts them', async () => {
  items = [task({ id: 'd1', title: 'Done one', completed_at: stamp })]
  renderTasksPage()
  expect(await screen.findByRole('button', { name: /1 completed/ })).toBeTruthy()
  const empty = await screen.findByText('No tasks here')
  // Shown after the finished row, so that row stays where it was.
  expect(empty.closest('[data-slot="empty"]')).toHaveClass('order-last')
  // Opened, the finished tasks follow it right away instead of leaving it below them.
  await userEvent.click(screen.getByRole('button', { name: /1 completed/ }))
  expect(await screen.findByText('Done one')).toBeTruthy()
  expect(empty.closest('[data-slot="empty"]')).not.toHaveClass('order-last')
})

test('the Today card shows what is due and its add button adds a task due today', async () => {
  items = [task({ id: 't1', title: 'Pay fees', due_date: '2026-01-12' })]
  const props = {
    scope: { kind: 'program', programId: 'p1' },
    instanceId: 'i1',
    size: 'l',
    settings: undefined,
  } as const
  renderWithRouter(
    <>
      <NewTaskButton {...props} />
      <TodayCard {...props} />
    </>,
  )
  expect(await screen.findByText('Pay fees')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'New task' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Call home{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  const today = log.creates[0]?.due_date as string
  expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  // "every <day>" there starts on the next of its days, not on the card's today.
  const weekday = (new Date(`${today}T12:00:00`).getDay() + 2) % 7
  const name = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday]
  await userEvent.type(
    screen.getByRole('textbox', { name: 'New task' }),
    `Gym every ${name}{Enter}`,
  )
  await waitFor(() => expect(log.creates).toHaveLength(2))
  const due = log.creates[1]?.due_date as string
  expect(due).not.toBe(today)
  expect(new Date(`${due}T12:00:00`).getDay()).toBe(weekday)
})

const ONE_CARD = {
  scope: { kind: 'program', programId: 'p1' },
  instanceId: 'i1',
  size: 'l',
  settings: undefined,
} as const

/** Time passes in the page: the clock and the intervals are fake, requests are not. */
function fakeClock(now: string) {
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    now: Date.parse(now),
    shouldAdvanceTime: true,
  })
}

test("the Today card's prefetch starts what it first shows, settings included", async () => {
  const asked: string[] = []
  const listen = ({ request }: { request: Request }) => {
    const url = new URL(request.url)
    asked.push(`${request.method} ${url.pathname}${url.search}`)
  }
  server.events.on('request:start', listen)
  try {
    const queryClient = newQueryClient()
    const card = tasksManifest.cards?.find((c) => c.id === 'tasks.today')
    card?.prefetch?.(ONE_CARD.scope, queryClient)
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const prefetched = new Set(asked)
    renderWithRouter(<TodayCard {...ONE_CARD} />, queryClient)
    expect(await screen.findByText('Read chapter 3')).toBeTruthy()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const cardReads = (request: string) => /\/tasks\?|\/me\/settings\/tasks/.test(request)
    expect([...prefetched].filter(cardReads)).toHaveLength(2)
    expect(asked.filter((request) => !prefetched.has(request)).filter(cardReads)).toEqual([])
  } finally {
    server.events.removeListener('request:start', listen)
  }
})

test('a page left open past midnight moves to the new day, reads the tasks once and marks the day before overdue', async () => {
  // 23:59:40 on 11 January in the Program's zone (Toronto).
  fakeClock('2026-01-12T04:59:40Z')
  try {
    items = [task({ id: 't1', title: 'Pay fees', due_date: '2026-01-11' })]
    changes = ['2026-01-12T05:00:00Z', '2026-01-13T05:00:00Z']
    renderWithRouter(
      <>
        <DueWatch programId="p1" />
        <TodayCard {...ONE_CARD} />
        <TodayCard {...ONE_CARD} instanceId="i2" />
      </>,
    )
    const rows = await screen.findAllByText('Pay fees')
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(within(row.closest('li')!).getByText('Today')).toBeTruthy()
    const reads = () => log.queries.filter((q) => q.view === 'today').length
    const before = reads()

    // The backend counts it overdue from midnight on.
    items = [task({ id: 't1', title: 'Pay fees', due_date: '2026-01-11', overdue: true })]
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    for (const row of rows) {
      const li = row.closest('li')!
      expect(await within(li).findByText('Yesterday')).toBeTruthy()
      await waitFor(() => expect(li.querySelector('.text-destructive')).not.toBeNull())
    }
    // One read, not one per card.
    expect(reads()).toBe(before + 1)
  } finally {
    vi.useRealTimers()
  }
})

test('a task due today at a set time turns overdue, and is counted so, when its time passes', async () => {
  // 13:55 on 12 January in Toronto; the task is due at 14:00.
  fakeClock('2026-01-12T18:55:00Z')
  try {
    items = [task({ id: 't1', title: 'Hand in', due_date: '2026-01-12', due_time: '14:00:00' })]
    changes = ['2026-01-12T19:00:01Z', '2026-01-13T05:00:00Z']
    renderWithRouter(
      <>
        <DueWatch programId="p1" />
        <TodayCard {...ONE_CARD} />
      </>,
    )
    const title = await screen.findByText('Hand in')
    expect(title.closest('li')!.querySelector('.text-destructive')).toBeNull()
    const reads = log.queries.length

    // Nothing is asked for before the moment...
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000)
    })
    expect(log.queries.length).toBe(reads)
    // ...and the page asks on the clock's next tick (every 30 s) once it has passed, getting
    // the backend's answer.
    items = [
      task({
        id: 't1',
        title: 'Hand in',
        due_date: '2026-01-12',
        due_time: '14:00:00',
        overdue: true,
      }),
    ]
    await act(async () => {
      await vi.advanceTimersByTimeAsync(91_000)
    })
    await waitFor(() =>
      expect(title.closest('li')!.querySelector('.text-destructive')).not.toBeNull(),
    )
    expect(log.queries.length).toBeGreaterThan(reads)
  } finally {
    vi.useRealTimers()
  }
})

test('a clock ahead of the server reads the tasks once, when the server says they changed, not in a loop', async () => {
  // The page's clock is 2 minutes ahead: 13:59:50 in Toronto by the server's.
  fakeClock('2026-01-12T19:01:50Z')
  try {
    items = [task({ id: 't1', title: 'Hand in', due_date: '2026-01-12', due_time: '14:00:00' })]
    changes = ['2026-01-12T19:00:01Z', '2026-01-13T05:00:00Z']
    serverLag = 120_000
    renderWithRouter(
      <>
        <DueWatch programId="p1" />
        <TodayCard {...ONE_CARD} />
      </>,
    )
    const title = await screen.findByText('Hand in')
    const reads = () => log.queries.length
    const first = reads()
    items = [
      task({
        id: 't1',
        title: 'Hand in',
        due_date: '2026-01-12',
        due_time: '14:00:00',
        overdue: true,
      }),
    ]

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60_000)
    })
    await waitFor(() =>
      expect(title.closest('li')!.querySelector('.text-destructive')).not.toBeNull(),
    )
    expect(reads()).toBe(first + 1)
  } finally {
    vi.useRealTimers()
  }
})

test('after the computer slept past the change, the next tick of the clock reads the tasks once', async () => {
  // 20:00 on 12 January in Toronto: the day ends in 4 hours.
  fakeClock('2026-01-13T01:00:00Z')
  try {
    items = [task({ id: 't1', title: 'Pay fees', due_date: '2026-01-12' })]
    changes = ['2026-01-13T05:00:00Z', '2026-01-14T05:00:00Z']
    renderWithRouter(
      <>
        <DueWatch programId="p1" />
        <TodayCard {...ONE_CARD} />
      </>,
    )
    const title = await screen.findByText('Pay fees')
    const reads = () => log.queries.length
    const first = reads()
    items = [task({ id: 't1', title: 'Pay fees', due_date: '2026-01-12', overdue: true })]

    // Asleep overnight: the clock moves on, no timer runs.
    vi.setSystemTime(Date.parse('2026-01-13T12:00:00Z'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await waitFor(() =>
      expect(title.closest('li')!.querySelector('.text-destructive')).not.toBeNull(),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(reads()).toBe(first + 1)
  } finally {
    vi.useRealTimers()
  }
})

test('a board with only the counter card reads the counts again when a task goes overdue', async () => {
  fakeClock('2026-01-12T18:59:50Z')
  try {
    changes = ['2026-01-12T19:00:01Z', '2026-01-13T05:00:00Z']
    overdueCount = 0
    renderWithRouter(
      <>
        <DueWatch programId="p1" />
        <CounterCard
          scope={{ kind: 'term', programId: 'p1', termId: 't2' }}
          instanceId="i1"
          size="s"
          settings={undefined}
        />
      </>,
    )
    expect(await screen.findByText('2')).toBeTruthy()
    expect(screen.queryByText(/overdue/i)).toBeNull()
    overdueCount = 1
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(await screen.findByText(/1 overdue/i)).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

test('the counter card shows the open count', async () => {
  renderWithRouter(
    <CounterCard
      scope={{ kind: 'term', programId: 'p1', termId: 't2' }}
      instanceId="i1"
      size="s"
      settings={undefined}
    />,
  )
  expect(await screen.findByText('2')).toBeTruthy()
})

test('the completed view has one empty state and no add box', async () => {
  renderTasksPage()
  await pickList('All', /^Completed/)
  expect(await screen.findByText('Nothing completed yet')).toBeTruthy()
  expect(screen.queryByText('No tasks here')).toBeNull()
  expect(screen.queryByRole('button', { name: 'New task' })).toBeNull()
})

test('clearing completed tasks is offered only where it deletes what is listed', async () => {
  items = [
    task({ id: 't1', title: 'Open' }),
    task({ id: 't2', title: 'Done one', completed_at: stamp }),
  ]
  renderTasksPage()
  await screen.findByText('Open')
  await screen.findByRole('button', { name: /1 completed/ })
  expect(screen.queryByRole('button', { name: 'Clear completed' })).toBeNull()
  await pickList('All', /^Completed/)
  expect(await screen.findByRole('button', { name: 'Clear completed' })).toBeTruthy()
})

test('folded completed tasks are only counted, and long lists load more on demand', async () => {
  items = [
    ...Array.from({ length: 3 }, (_, n) => task({ id: `o${n}`, title: `Open ${n}` })),
    ...Array.from({ length: 4 }, (_, n) =>
      task({ id: `d${n}`, title: `Done ${n}`, completed_at: stamp }),
    ),
  ]
  renderTasksPage()
  // The total comes from the server, not from the rows loaded: one row is fetched for it.
  const folded = await screen.findByRole('button', { name: /4 completed/ })
  slow = true
  await userEvent.click(folded)
  // While the rows load the section stays where it is.
  expect(screen.getByRole('button', { name: /4 completed/ })).toBeTruthy()
  expect(log.queries.some((q) => q.completed === 'only' && q.limit === '1')).toBe(true)
  expect(await screen.findByText('Done 3')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
})

test('clicking a title edits it in place without opening the details dialog', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  const input = screen.getByRole('textbox', { name: 'Title' })
  await userEvent.clear(input)
  await userEvent.type(input, 'Lab report v2{Enter}')
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't2', body: { title: 'Lab report v2' } })
  expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull()
})

test('an open row shows notes and chips; opening another row saves it first', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Read chapter 3' }))
  const notes = screen.getByRole('textbox', { name: 'Notes' })
  expect(screen.getByRole('button', { name: 'Date' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Priority' })).toBeTruthy()
  await userEvent.type(notes, 'Sections 3.1 to 3.4')
  // Only one row is open: opening the next one closes and saves this one.
  await userEvent.click(screen.getByRole('button', { name: 'Edit title: Lab report' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't1', body: { notes: 'Sections 3.1 to 3.4' } })
  expect(screen.getAllByRole('textbox', { name: 'Title' })).toHaveLength(1)
  expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe(
    'Lab report',
  )
})

test('Esc throws away the edit, and a chip saves right away', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  const input = screen.getByRole('textbox', { name: 'Title' })
  await userEvent.type(input, ' draft')
  const row = input.closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Flag', pressed: false }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't2', body: { flagged: true } })
  await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
  expect(log.updates).toHaveLength(1)
})

test("a task's place is set from its chip", async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  const row = screen.getByRole('textbox', { name: 'Title' }).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Location' }))
  await userEvent.type(await screen.findByRole('textbox', { name: 'Location' }), ' EX 200 {Enter}')
  await waitFor(() => expect(log.updates).toEqual([{ id: 't2', body: { location: 'EX 200' } }]))
})

test('clicking outside saves; a title left empty deletes the task without asking', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  await userEvent.clear(screen.getByRole('textbox', { name: 'Title' }))
  await userEvent.click(document.body)
  await waitFor(() => expect(log.deletes).toEqual(['t2']))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(log.updates).toHaveLength(0)
})

test('checking off a row being edited keeps what was typed', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' v2')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Lab report' }))
  await waitFor(() => expect(log.updates).toEqual([{ id: 't2', body: { title: 'Lab report v2' } }]))
  await act(() => flushCompletions())
  expect(log.completes).toHaveLength(1)
})

test('Esc on a chip closes the row, and focus goes back to its title', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  screen.getByRole('button', { name: 'Date' }).focus()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Edit title: Lab report' }),
  )
  // Enter on the title opens it again; Enter in the field saves and gives focus back.
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{End} v2{Enter}')
  await waitFor(() => expect(log.updates).toEqual([{ id: 't2', body: { title: 'Lab report v2' } }]))
  expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Edit title: Lab report/)
})

test('the empty row at the end adds tasks one after another', async () => {
  renderTasksPage()
  // The header's button comes first; the empty row is the last one.
  await screen.findByText('Lab report')
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' }).at(-1)!)
  const input = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.type(input, 'Problem set 4{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toMatchObject({ title: 'Problem set 4' })
  // The field stays open for the next one; Esc drops what was typed.
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Never mind{Escape}')
  expect(screen.queryByRole('textbox', { name: 'New task' })).toBeNull()
  expect(log.creates).toHaveLength(1)
})

test('a new task shows with the answer to its save, while the refetch it starts is still out', async () => {
  renderTasksPage()
  await screen.findByText('Lab report')
  // From now on no list or count answers (M00 §4.7: refetches are started, not waited for).
  server.use(
    http.get(`${API}/programs/p1/tasks`, () => new Promise<never>(() => {})),
    http.get(`${API}/programs/p1/task-counts`, () => new Promise<never>(() => {})),
  )
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' }).at(-1)!)
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Problem set 4{Enter}')
  expect(await screen.findByText('Problem set 4')).toBeInTheDocument()
})

test('an edit to a task shows at once and goes back when the server refuses it', async () => {
  const noAnswer = () => {}
  let answer: (response: Response) => void = noAnswer
  server.use(
    http.patch(`${API}/tasks/:id`, () => new Promise<Response>((resolve) => (answer = resolve))),
  )
  renderTasksPage()
  const edit = await screen.findByRole('button', { name: 'Edit title: Read chapter 3' })
  // Lists no longer answer: what shows comes from the edit and its rollback alone.
  server.use(http.get(`${API}/programs/p1/tasks`, () => new Promise<never>(() => {})))
  await userEvent.click(edit)
  const title = screen.getByRole('textbox', { name: 'Title' })
  await userEvent.clear(title)
  await userEvent.type(title, 'Read chapter 4{Enter}')
  expect(await screen.findByText('Read chapter 4')).toBeInTheDocument()
  await waitFor(() => expect(answer).not.toBe(noAnswer))
  answer(
    HttpResponse.json(
      { error: { code: 'common.internal', params: {}, request_id: 'r' } },
      { status: 500 },
    ),
  )
  // Rolled back by the shared optimistic helper (`app/optimistic.ts`), which also toasts.
  expect(await screen.findByText('Read chapter 3')).toBeInTheDocument()
  expect(screen.queryByText('Read chapter 4')).toBeNull()
})

test('a new title sets the date, priority and course it names; a pressed word stays text', async () => {
  renderTasksPage()
  await screen.findByText('Lab report')
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  const input = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.type(input, 'Fri 5pm aps105 lab report !!!')
  const row = within(input.closest('li')!)
  // The date reader loads on first use.
  expect(await row.findByRole('button', { name: /5:00/ })).toBeTruthy()
  expect(row.getByRole('button', { name: /High/ })).toBeTruthy()
  expect(row.getByRole('button', { name: /APS105H1/ })).toBeTruthy()
  await userEvent.type(input, '{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toMatchObject({
    title: 'lab report',
    due_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    due_time: '17:00',
    priority: 'high',
    course_id: 'c1',
  })

  // The words are tinted on a copy laid over the field, hidden from screen readers.
  await userEvent.type(input, 'Fri lab report !!')
  await userEvent.click(
    await screen.findByRole('button', { name: 'Keep “Fri” as text', hidden: true }),
  )
  await userEvent.type(input, '{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(2))
  expect(log.creates[1]).toEqual({ title: 'Fri lab report', priority: 'medium' })
})

test('with smart parsing off the title is saved as typed', async () => {
  server.use(
    http.get(`${API}/me/settings/tasks`, () =>
      HttpResponse.json({ namespace: 'tasks', values: { smart_parsing: false }, inherited: {} }),
    ),
  )
  renderTasksPage()
  await screen.findByText('Lab report')
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  await userEvent.type(
    screen.getByRole('textbox', { name: 'New task' }),
    'Fri lab report !!!{Enter}',
  )
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toEqual({ title: 'Fri lab report !!!' })
})

test('"Edit details" opens the details dialog, and saving closes it', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('button', { name: 'High' }))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't2', body: { priority: 'high' } })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())
})

test('closing the details dialog with unsaved changes asks before dropping them', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('button', { name: 'High' }))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  const ask = await screen.findByRole('alertdialog', { name: 'Discard changes to this to-do?' })
  // Keeping on editing leaves the change in place.
  await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(within(sheet).getByRole('button', { name: 'High' }).getAttribute('aria-pressed')).toBe(
    'true',
  )
  await userEvent.keyboard('{Escape}')
  await userEvent.click(
    within(
      await screen.findByRole('alertdialog', { name: 'Discard changes to this to-do?' }),
    ).getByRole('button', { name: 'Discard' }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())
  expect(log.updates).toHaveLength(0)
})

test('without unsaved changes the details dialog closes right away', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test("a change made elsewhere while the details are open shows there and isn't the user's", async () => {
  const { queryClient } = renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  // A sync (or another device) moves the due date and changes the notes meanwhile.
  items = items.map((t) =>
    t.id === 't2' ? { ...t, due_date: '2026-02-20', notes: 'From the sync' } : t,
  )
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(within(sheet).getByDisplayValue('From the sync')).toBeTruthy())
  expect(within(sheet).getByRole('button', { name: 'Due date' }).textContent).toMatch(/Feb/)
  // Nothing of the user's: closing does not ask.
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test('saving the details sends only what the user changed, not what changed elsewhere', async () => {
  const { queryClient } = renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('button', { name: 'High' }))
  items = items.map((t) => (t.id === 't2' ? { ...t, due_date: '2026-02-20', notes: 'Synced' } : t))
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(within(sheet).getByDisplayValue('Synced')).toBeTruthy())
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't2', body: { priority: 'high' } })
})

test('a field the user changed keeps their value when it also changes elsewhere', async () => {
  const { queryClient } = renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.type(within(sheet).getByRole('textbox', { name: 'Notes' }), 'Mine')
  items = items.map((t) => (t.id === 't2' ? { ...t, due_date: '2026-02-20', notes: 'Synced' } : t))
  await act(() => queryClient.invalidateQueries())
  await waitFor(() =>
    expect(within(sheet).getByRole('button', { name: 'Due date' }).textContent).toMatch(/Feb/),
  )
  expect(within(sheet).getByDisplayValue('Mine')).toBeTruthy()
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't2', body: { notes: 'Mine' } })
})

test('a time set for a date cleared elsewhere is no change to save', async () => {
  items = [task({ id: 't2', title: 'Lab report', due_date: '2026-02-20' })]
  const { queryClient } = renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  fireEvent.change(within(sheet).getByLabelText('Time'), { target: { value: '09:30' } })
  items = items.map((t) => (t.id === 't2' ? { ...t, due_date: null } : t))
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(within(sheet).getByLabelText('Time')).toHaveProperty('disabled', true))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(log.updates).toHaveLength(0)
})

test('details opened again while still fading out start from the task, not the earlier changes', async () => {
  const props = {
    task: task({ id: 't2', title: 'Lab report' }),
    lists: [],
    courses: [],
    actions: {} as TaskActions,
    onOpenChange: () => {},
  }
  let setOpen: (open: boolean) => void = () => {}
  function Harness() {
    const [open, set] = useState(true)
    setOpen = set
    return <TaskDetail {...props} open={open} />
  }
  renderWithRouter(<Harness />)
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(sheet).getByRole('button', { name: 'High' }))
  // Closed (changes discarded) and opened again before it unmounted: the same component.
  act(() => setOpen(false))
  act(() => setOpen(true))
  const again = await screen.findByRole('dialog', { name: 'To-do details' })
  expect(within(again).getByRole('button', { name: 'High' }).getAttribute('aria-pressed')).toBe(
    'false',
  )
})

test("an assessment's task keeps its title, date and course, and shows its gradebook row", async () => {
  items = [
    task({
      id: 't3',
      title: 'APS105H1 · Final exam',
      course_id: 'c1',
      due_date: '2026-03-02',
      assessment_id: 'a2',
    }),
  ]
  server.use(
    http.get(`${API}/courses/c1/gradebook`, () => HttpResponse.json(gradebook())),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: null, program_connection_id: null }),
    ),
  )
  renderTasksPage()
  await userEvent.click(
    await screen.findByRole('button', { name: 'Edit title: APS105H1 · Final exam' }),
  )
  const title = screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement
  expect(title.readOnly).toBe(true)
  const row = title.closest('li')!
  expect(within(row).getByRole('button', { name: /Mar/ })).toHaveProperty('disabled', true)
  expect(within(row).getByRole('button', { name: 'APS105H1' })).toHaveProperty('disabled', true)
  // The rest still saves.
  await userEvent.click(within(row).getByRole('button', { name: 'Flag', pressed: false }))
  await waitFor(() => expect(log.updates).toEqual([{ id: 't3', body: { flagged: true } }]))
  await userEvent.type(title, '{Escape}')

  await userEvent.click(
    screen.getByRole('button', { name: 'More actions for APS105H1 · Final exam' }),
  )
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  // Title, due date and course follow the assessment: plain text, not fields.
  expect(within(sheet).queryByRole('textbox', { name: 'Title' })).toBeNull()
  expect(
    within(sheet).getByText('APS105H1 · Final exam', { selector: '.font-medium' }),
  ).toBeVisible()
  expect(within(sheet).queryByRole('combobox', { name: 'Course' })).toBeNull()
  // The assessment it belongs to: category, weight, score, and its row in the gradebook.
  expect(await within(sheet).findByText('Exam · 60% of the grade · Not graded')).toBeTruthy()
  expect(within(sheet).getByText('Open').closest('a')?.getAttribute('href')).toBe(
    '/p/p1/c/c1/grades?assessment=a2',
  )
})

test('selecting a task or opening its details renders that row, not the list', async () => {
  renderTasksPage()
  const row = (await screen.findByText('Lab report')).closest('li')!
  await whenIdle()
  let renders = await countRenders(() => userEvent.click(row))
  expect(row.hasAttribute('data-selected')).toBe(true)
  expect(renders.get('TaskRow')).toBe(1)
  await userEvent.click(screen.getByRole('button', { name: 'More actions for Read chapter 3' }))
  const edit = await screen.findByRole('menuitem', { name: 'Edit details' })
  await whenIdle()
  // The task it opens becomes the selected one: the two rows whose selection changed.
  renders = await countRenders(async () => {
    await userEvent.click(edit)
    await screen.findByRole('dialog', { name: 'To-do details' })
    await whenIdle()
  })
  expect(renders.get('TaskRow')).toBe(2)
})

test('Enter opens the selected task, but a focused button keeps Enter for itself', async () => {
  renderTasksPage()
  const row = (await screen.findByText('Lab report')).closest('li')!
  await userEvent.click(row)
  expect(row.hasAttribute('data-selected')).toBe(true)
  // Focus on a button: Enter presses the button (opens its menu), not the details panel.
  screen.getByRole('button', { name: 'More actions for Read chapter 3' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('menuitem', { name: 'Edit details' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull()
  await userEvent.keyboard('{Escape}')
  // The menu gives focus back to its button when it has closed: blur only after that.
  const trigger = screen.getByRole('button', { name: 'More actions for Read chapter 3' })
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  // Nothing focused: Enter opens the selected task.
  trigger.blur()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('dialog', { name: 'To-do details' })).toBeTruthy()
})

test('a dated task repeats from its chip, and its row is marked', async () => {
  items = [task({ id: 't1', title: 'Weekly reading', due_date: '2026-01-16' })]
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Weekly reading' }))
  const row = within(screen.getByRole('textbox', { name: 'Title' }).closest('li')!)
  await userEvent.click(row.getByRole('button', { name: 'Repeat' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Weekly' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({
    id: 't1',
    body: { repeat: { frequency: 'weekly', interval: 1, weekdays: [], until: null } },
  })
  await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '{Enter}')
  expect(await screen.findByText('Weekly')).toBeTruthy()
})

test('"every …" in a new title makes it repeat, due on the next of its days', async () => {
  renderTasksPage()
  await screen.findByText('Lab report')
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  const input = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.type(input, 'reading every Mon and Wed{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toMatchObject({
    title: 'reading',
    due_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    repeat: { frequency: 'weekly', weekdays: ['mo', 'we'] },
  })
  // Picking another repeat by hand keeps the date that came with the typed one.
  await userEvent.type(input, 'reading every Fri')
  await userEvent.click(await screen.findByRole('button', { name: 'Every Fri' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Daily' }))
  await userEvent.type(input, '{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(2))
  expect(log.creates[1]).toMatchObject({
    due_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    repeat: { frequency: 'daily' },
  })
})

/** Picks a day in the calendar of the popover a button just opened. */
async function pickDay(day: RegExp, { nextMonth = false } = {}) {
  const popover = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-slot="popover-content"]')
    if (!el) throw new Error('no calendar open')
    return el
  })
  if (nextMonth) {
    await userEvent.click(within(popover).getByRole('button', { name: /next month/i }))
  }
  await userEvent.click(within(popover).getByRole('button', { name: day }))
}

test('the custom repeat dialog keeps a new task open while it is used', async () => {
  renderTasksPage()
  await screen.findByText('Lab report')
  await userEvent.click(screen.getAllByRole('button', { name: 'New task' })[0]!)
  const input = screen.getByRole('textbox', { name: 'New task' })
  await userEvent.type(input, 'reading every Fri')
  await userEvent.click(await screen.findByRole('button', { name: 'Every Fri' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Custom…' }))
  const dialog = await screen.findByRole('dialog', { name: 'Repeat' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Month' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'End repeat' }))
  await pickDay(/ 24/, { nextMonth: true })
  expect(within(dialog).getByRole('button', { name: 'End repeat' }).textContent).toMatch(/24/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Repeat' })).toBeNull())
  expect(screen.getByRole('textbox', { name: 'New task' })).toBeTruthy()
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), '{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toMatchObject({
    repeat: { frequency: 'monthly', until: expect.stringMatching(/-24$/) },
  })
})

test('an open row stays open through its custom repeat dialog, even a click on its backdrop', async () => {
  items = [task({ id: 't1', title: 'Weekly reading', due_date: '2026-01-16' })]
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Weekly reading' }))
  const row = within(screen.getByRole('textbox', { name: 'Title' }).closest('li')!)
  await userEvent.click(row.getByRole('button', { name: 'Repeat' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Custom…' }))
  await screen.findByRole('dialog', { name: 'Repeat' })
  // The backdrop closes the dialog only.
  await userEvent.click(document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!)
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Repeat' })).toBeNull())
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeTruthy()
  await userEvent.click(row.getByRole('button', { name: 'Repeat' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Custom…' }))
  const dialog = await screen.findByRole('dialog', { name: 'Repeat' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({
    id: 't1',
    body: { repeat: { frequency: 'weekly', interval: 1, weekdays: [], until: null } },
  })
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeTruthy()
})

test("saving a custom repeat inside the details dialog doesn't save or close the details", async () => {
  items = [task({ id: 't1', title: 'Weekly reading', due_date: '2026-01-16' })]
  renderTasksPage()
  await userEvent.click(
    await screen.findByRole('button', { name: 'More actions for Weekly reading' }),
  )
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const details = await screen.findByRole('dialog', { name: 'To-do details' })
  // Already changed, so a submit reaching the details form would save.
  await userEvent.click(within(details).getByRole('button', { name: 'High' }))
  await userEvent.click(within(details).getByRole('button', { name: 'Repeat' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Custom…' }))
  const repeat = await screen.findByRole('dialog', { name: 'Repeat' })
  await userEvent.click(within(repeat).getByRole('button', { name: 'Month' }))
  await userEvent.click(within(repeat).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Repeat' })).toBeNull())
  // The custom repeat's Save only fills in the field: the details stay open, nothing is saved.
  expect(screen.getByRole('dialog', { name: 'To-do details' })).toBe(details)
  expect(log.updates).toHaveLength(0)
  expect(within(details).getByRole('button', { name: 'Repeat' }).textContent).toMatch(/Monthly/)
  await userEvent.click(within(details).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toMatchObject({
    id: 't1',
    body: { priority: 'high', repeat: { frequency: 'monthly' } },
  })
})

test('custom repeat days are saved in week order, whatever order they were picked in', async () => {
  items = [task({ id: 't1', title: 'Weekly reading', due_date: '2026-01-16' })]
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Weekly reading' }))
  const row = within(screen.getByRole('textbox', { name: 'Title' }).closest('li')!)
  await userEvent.click(row.getByRole('button', { name: 'Repeat' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Custom…' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Repeat' }))
  await userEvent.click(dialog.getByRole('button', { name: 'Wednesday' }))
  await userEvent.click(dialog.getByRole('button', { name: 'Monday' }))
  await userEvent.click(dialog.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toMatchObject({
    body: { repeat: { frequency: 'weekly', weekdays: ['mo', 'we', 'fr'] } },
  })
})

test('a dialog opened elsewhere closes the open row, saving it', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' v2')
  render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Elsewhere</DialogTitle>
      </DialogContent>
    </Dialog>,
  )
  await userEvent.click(await screen.findByRole('heading', { name: 'Elsewhere' }))
  await waitFor(() => expect(log.updates).toEqual([{ id: 't2', body: { title: 'Lab report v2' } }]))
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
})

test('a cancelled press (a touch that scrolled) does not keep the row open when focus leaves', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Lab report' }))
  const title = screen.getByRole('textbox', { name: 'Title' })
  await userEvent.type(title, ' v2')
  fireEvent.pointerDown(title)
  fireEvent.pointerCancel(title)
  act(() => screen.getByRole('button', { name: 'More actions for Read chapter 3' }).focus())
  await waitFor(() => expect(log.updates).toEqual([{ id: 't2', body: { title: 'Lab report v2' } }]))
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
})

test('the due date cannot move past the end of its repeat', async () => {
  items = [
    task({
      id: 't1',
      title: 'Weekly reading',
      due_date: '2026-01-16',
      repeat: { frequency: 'weekly', interval: 1, weekdays: [], until: '2026-01-23' },
    }),
  ]
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Weekly reading' }))
  const row = within(screen.getByRole('textbox', { name: 'Title' }).closest('li')!)
  await userEvent.click(row.getByRole('button', { name: /Jan 16/ }))
  await pickDay(/January 20/)
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({ id: 't1', body: { due_date: '2026-01-20' } })
  await userEvent.click(row.getByRole('button', { name: /Jan 20/ }))
  const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!
  expect(within(popover).getByRole('button', { name: /January 23/ })).toHaveProperty(
    'disabled',
    false,
  )
  expect(within(popover).getByRole('button', { name: /January 30/ })).toHaveProperty(
    'disabled',
    true,
  )
})

test('the details set and clear when a repeat ends', async () => {
  items = [
    task({
      id: 't1',
      title: 'Weekly reading',
      due_date: '2026-01-16',
      repeat: { frequency: 'weekly', interval: 1, weekdays: [], until: null },
    }),
  ]
  renderTasksPage()
  await userEvent.click(
    await screen.findByRole('button', { name: 'More actions for Weekly reading' }),
  )
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  const end = within(sheet).getByRole('button', { name: 'End repeat' })
  expect(end.textContent).toMatch(/Never/)
  await userEvent.click(end)
  await pickDay(/January 30/)
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(1))
  expect(log.updates[0]).toEqual({
    id: 't1',
    body: { repeat: { frequency: 'weekly', interval: 1, weekdays: [], until: '2026-01-30' } },
  })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())

  await userEvent.click(screen.getByRole('button', { name: 'More actions for Weekly reading' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const again = await screen.findByRole('dialog', { name: 'To-do details' })
  await userEvent.click(within(again).getByRole('button', { name: 'End repeat' }))
  const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!
  await userEvent.click(await within(popover).findByRole('button', { name: 'Never' }))
  await userEvent.click(within(again).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(log.updates).toHaveLength(2))
  expect(log.updates[1]).toEqual({
    id: 't1',
    body: { repeat: { frequency: 'weekly', interval: 1, weekdays: [], until: null } },
  })
})

test('tasks in no list are called Unsorted', async () => {
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'All' }))
  expect(await screen.findByRole('menuitemradio', { name: /^Unsorted/ })).toBeTruthy()
  expect(screen.queryByText('Inbox')).toBeNull()
})

test('a list picked in the lists column opens, and the column marks it', async () => {
  lists = [
    {
      id: 'l1',
      program_id: 'p1',
      term_id: null,
      name: 'Personal',
      color: null,
      icon: null,
      position: 1,
      created_at: stamp,
      updated_at: stamp,
    } as TaskList,
  ]
  renderTasksPage()
  const column = await screen.findByRole('navigation', { name: 'Lists' })
  await userEvent.click(await within(column).findByRole('button', { name: 'Personal' }))
  expect(await screen.findByRole('region', { name: 'Personal' })).toBeTruthy()
  expect(within(column).getByRole('button', { name: 'Personal' })).toHaveAttribute(
    'aria-current',
    'true',
  )
})

const many = () =>
  Array.from({ length: 300 }, (_, i) =>
    task({ id: `m${i}`, title: `Task ${String(i + 1).padStart(3, '0')}`, position: i + 1 }),
  )

test('a long list renders only the rows near the screen, and says how long it is', async () => {
  items = many()
  renderTasksPage()
  const first = (await screen.findByText('Task 001')).closest('li')!
  expect(first.getAttribute('aria-posinset')).toBe('1')
  expect(first.getAttribute('aria-setsize')).toBe('300')
  const rendered = document.querySelectorAll('li[data-task-id]').length
  expect(rendered).toBeGreaterThan(0)
  expect(rendered).toBeLessThan(100)
  expect(screen.queryByText('Task 300')).toBeNull()
})

test('the row being edited stays rendered when the list scrolls away from it', async () => {
  items = many()
  renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit title: Task 001' }))
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeTruthy()

  // jsdom has no layout: scroll the page by hand, the list moving up with it.
  const scroller = document.scrollingElement ?? document.documentElement
  const list = screen.getByText('Task 002').closest('ul')!
  const offset = 199 * 44
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => offset })
  list.getBoundingClientRect = () => ({ top: -offset }) as DOMRect
  act(() => scroller.dispatchEvent(new Event('scroll')))
  expect(await screen.findByText('Task 200')).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeTruthy()
  // The rows in between are not rendered for it.
  expect(screen.queryByText('Task 080')).toBeNull()
})

test('on a phone the tasks are grouped by due date, checked off in place and edited in a drawer', async () => {
  items = [
    task({ id: 't1', title: 'Midterm review', due_date: '2020-01-06', overdue: true }),
    task({ id: 't2', title: 'Email TA' }),
  ]
  renderWithRouter(<TasksMobilePage scope={{ kind: 'program', programId: 'p1' }} />)
  const overdue = await screen.findByRole('list', { name: 'Overdue' })
  expect(within(overdue).getByText('Midterm review')).toBeTruthy()
  expect(within(screen.getByRole('list', { name: 'No date' })).getByText('Email TA')).toBeTruthy()

  await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Email TA' }))
  await act(() => flushCompletions())
  expect(log.completes).toEqual([{ id: 't2', body: { completed: true } }])

  await userEvent.click(screen.getByRole('button', { name: 'New task' }))
  const adding = await screen.findByRole('dialog')
  await userEvent.type(within(adding).getByRole('textbox', { name: 'New task' }), 'Write essay')
  await userEvent.click(within(adding).getByRole('button', { name: 'Flag' }))
  await userEvent.click(within(adding).getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toEqual({ title: 'Write essay', flagged: true })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  await userEvent.click(screen.getByText('Midterm review'))
  const sheet = await screen.findByRole('dialog')
  await userEvent.click(within(sheet).getByRole('button', { name: 'High' }))
  await waitFor(() => expect(log.updates).toEqual([{ id: 't1', body: { priority: 'high' } }]))
})

test.each([
  ['computer', 'tasks.selection.p1'],
  ['phone', 'tasks.phone_selection'],
])('on a %s a remembered list deleted elsewhere gives way to All', async (device, pref) => {
  // It was the only list.
  lists = []
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () =>
      HttpResponse.json({ items: { [pref]: 'list:gone' } }),
    ),
  )
  const scope = { kind: 'program', programId: 'p1' } as const
  renderWithRouter(
    device === 'phone' ? (
      <TasksMobilePage scope={scope} />
    ) : (
      <SidebarProvider>
        <TasksPage scope={scope} />
      </SidebarProvider>
    ),
  )
  expect(await screen.findByText('Lab report')).toBeInTheDocument()
  await waitFor(() => expect(log.queries.at(-1)).not.toHaveProperty('list_id'))
  // Named as the list it shows: the phone's line under the title, the computer's heading.
  const named =
    device === 'phone'
      ? await screen.findAllByText(/^All · /)
      : screen.getAllByRole('heading', { name: 'All' })
  expect(named[0]).toBeInTheDocument()
})

test("on a phone a course's overview lists all its to-dos, however many there are", async () => {
  items = many()
  renderWithRouter(<CourseTasksSection programId="p1" courseId="c1" />)
  const list = await screen.findByRole('list', { name: 'Tasks' })
  expect(within(list).getByText('Task 300')).toBeInTheDocument()
})

test('a link to a task opens its details, also when the list on screen does not hold it', async () => {
  const done = task({ id: 't9', title: 'Old lab', completed_at: stamp })
  server.use(http.get(`${API}/tasks/t9`, () => HttpResponse.json(done)))
  const { router } = renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'program', programId: 'p1' }} />
    </SidebarProvider>,
    undefined,
    { path: '/', at: '/?task=t9' },
  )
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  expect(within(sheet).getByDisplayValue('Old lab')).toBeInTheDocument()
  // The link is not repeated by a reload or by going back.
  await waitFor(() => expect(router.state.location.search).toEqual({}))
})

test('a link for a new task opens its row, also over the list of what is done', async () => {
  const { router } = renderWithRouter(
    <SidebarProvider>
      <TasksPage scope={{ kind: 'program', programId: 'p1' }} />
    </SidebarProvider>,
    undefined,
    { path: '/', at: '/?new=1' },
  )
  const row = () => screen.findByRole('textbox', { name: 'New task' })
  expect(await row()).toHaveFocus()
  await waitFor(() => expect(router.state.location.search).toEqual({}))

  await userEvent.click(screen.getByRole('button', { name: /^Completed/ }))
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'New task' })).toBeNull())
  await act(() => router.navigate({ to: '/', search: { new: 2 } }))
  expect(await row()).toHaveFocus()
})

test('a task that left the list opens again from a link after its details were closed', async () => {
  const { queryClient, router } = renderTasksPage()
  await userEvent.click(await screen.findByRole('button', { name: 'More actions for Lab report' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }))
  const sheet = await screen.findByRole('dialog', { name: 'To-do details' })
  const lab = items.find((t) => t.id === 't2')!
  await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'To-do details' })).toBeNull())
  // Moved off this list elsewhere; a link (the command palette) then opens it again.
  items = items.filter((t) => t.id !== 't2')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(screen.queryByText('Lab report')).toBeNull())
  server.use(
    http.get(`${API}/tasks/t2`, async () => {
      await delay(20)
      return HttpResponse.json(lab)
    }),
  )
  await act(() => router.navigate({ to: '/', search: { task: 't2' } }))
  const again = await screen.findByRole('dialog', { name: 'To-do details' })
  expect(within(again).getByDisplayValue('Lab report')).toBeInTheDocument()
})

test('the command palette lists open tasks before finished ones that match better', async () => {
  const candidate = (id: string, completed: boolean) => ({
    task_id: id,
    title: `Lab ${id}`,
    course_id: null,
    due_date: null,
    completed,
    source_kind: null,
    assessment_id: null,
    score: completed ? 1 : 0.8,
  })
  const finished = ['d1', 'd2', 'd3', 'd4', 'd5'].map((id) => candidate(id, true))
  server.use(
    http.get(`${API}/programs/p1/task-matches`, ({ request }) => {
      const all = new URL(request.url).searchParams.get('include_completed') === 'true'
      return HttpResponse.json({
        items: all ? finished : [candidate('o1', false)],
      })
    }),
  )
  const { queryClient } = renderWithRouter(<p />)
  const found = await searchTasks('lab', { kind: 'program', programId: 'p1' }, queryClient)
  expect(found.map((r) => r.id)).toEqual(['o1', 'd1', 'd2', 'd3', 'd4'])
})

/** Creating a task waits for the returned function, then fails; the next ones are saved. */
function failNextCreate(): () => void {
  let fail: () => void = () => {}
  const held = new Promise<void>((resolve) => (fail = resolve))
  server.use(
    http.post(
      `${API}/programs/:id/tasks`,
      () =>
        held.then(() => HttpResponse.json(apiError('common.internal', 500).body, { status: 500 })),
      {
        once: true,
      },
    ),
  )
  return fail
}

const todayCard = () => (
  <>
    <NewTaskButton {...ONE_CARD} />
    <TodayCard {...ONE_CARD} />
    <p>Elsewhere</p>
  </>
)

test('a new task that cannot be saved after its row closed opens the row again with all of it', async () => {
  const fail = failNextCreate()
  renderWithRouter(todayCard())
  await userEvent.click(await screen.findByRole('button', { name: 'New task' }))
  await userEvent.type(await screen.findByRole('textbox', { name: 'New task' }), 'Call home !!')
  await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), 'Ask about the trip')
  await userEvent.click(screen.getByText('Elsewhere'))
  expect(screen.queryByRole('textbox', { name: 'New task' })).toBeNull()
  fail()
  expect(await screen.findByRole('textbox', { name: 'New task' })).toHaveValue('Call home !!')
  expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Ask about the trip')
  // It took no focus, and going on elsewhere neither sends it again nor closes it.
  expect(screen.getByRole('textbox', { name: 'New task' })).not.toHaveFocus()
  await userEvent.click(screen.getByText('Elsewhere'))
  expect(log.creates).toHaveLength(0)
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), '{Enter}')
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toMatchObject({ title: 'Call home', notes: 'Ask about the trip' })
  expect(log.creates[0]?.priority).toBe('medium')
  // Open for the next one, as after any Enter; then it closes for good.
  expect(screen.getByRole('textbox', { name: 'New task' })).toHaveValue('')
  await userEvent.click(screen.getByText('Elsewhere'))
  expect(screen.queryByRole('textbox', { name: 'New task' })).toBeNull()
})

test('a new task that cannot be saved waits where it was typed, also when that was left', async () => {
  const fail = failNextCreate()
  const queryClient = newQueryClient()
  const first = renderWithRouter(todayCard(), queryClient)
  await userEvent.click(await screen.findByRole('button', { name: 'New task' }))
  await userEvent.type(await screen.findByRole('textbox', { name: 'New task' }), 'Call home')
  await userEvent.click(screen.getByText('Elsewhere'))
  first.unmount()
  fail()
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  renderWithRouter(todayCard())
  const title = await screen.findByRole('textbox', { name: 'New task' })
  expect(title).toHaveValue('Call home')
  await userEvent.type(title, '{Escape}')
  expect(screen.queryByRole('textbox', { name: 'New task' })).toBeNull()
})

test('a new task that cannot be saved does not replace the next one being typed', async () => {
  const fail = failNextCreate()
  const queryClient = newQueryClient()
  renderWithRouter(todayCard(), queryClient)
  await userEvent.click(await screen.findByRole('button', { name: 'New task' }))
  const title = await screen.findByRole('textbox', { name: 'New task' })
  await userEvent.type(title, 'Call home{Enter}Pay rent')
  fail()
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  expect(title).toHaveValue('Pay rent')
  await userEvent.click(screen.getByText('Elsewhere'))
  await waitFor(() => expect(log.creates.map((c) => c.title)).toEqual(['Pay rent']))
  expect(await screen.findByRole('textbox', { name: 'New task' })).toHaveValue('Call home')
  await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), '{Escape}')
})

test('on a phone a new task that cannot be saved opens its drawer again with all of it', async () => {
  const fail = failNextCreate()
  renderWithRouter(<TasksMobilePage scope={{ kind: 'program', programId: 'p1' }} />)
  await userEvent.click(await screen.findByRole('button', { name: 'New task' }))
  await userEvent.type(await screen.findByRole('textbox', { name: 'New task' }), 'Call home')
  await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), 'Ask about the trip')
  await userEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fail()
  expect(await screen.findByRole('textbox', { name: 'New task' })).toHaveValue('Call home')
  expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Ask about the trip')
  await userEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(log.creates).toHaveLength(1))
  expect(log.creates[0]).toMatchObject({ title: 'Call home', notes: 'Ask about the trip' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
