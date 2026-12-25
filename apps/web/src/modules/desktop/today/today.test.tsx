import type { Occurrence, Task } from '@semestra/api-client'
import type { DesktopState } from '@semestra/desktop-bridge'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { ModuleRegistry } from '@/app/registry'
import academics from '@/modules/academics/manifest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import schedule from '@/modules/schedule/manifest'
import settings from '@/modules/settings/manifest'
import tasks from '@/modules/tasks/manifest'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'
import desktop from '../manifest'
import { installApp, removeApp } from '../test-app'

const PANEL = '/window/today/panel/p1'
/** Monday 12 January 2026, 13:35 in Toronto. */
const NOW = '2026-01-12T18:35:00Z'

const occurrence = (change: Partial<Occurrence> & { id: string }) =>
  ({
    source: 'schedule.meetings',
    kind: 'class',
    title: 'MAT137',
    type_code: 'LEC',
    course_id: 'c1',
    start_at: '2026-01-12T19:00:00Z',
    end_at: '2026-01-12T20:00:00Z',
    all_day: false,
    location: 'MP 203',
    status: 'scheduled',
    ref: {},
    ...change,
  }) as Occurrence

const task = (change: Partial<Task> & { id: string }) =>
  ({
    program_id: 'p1',
    course_id: null,
    list_id: null,
    title: change.id,
    notes: '',
    due_date: '2026-01-12',
    due_time: null,
    priority: 'none',
    flagged: false,
    completed_at: null,
    overdue: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...change,
  }) as Task

let ahead: Occurrence[]
let due: Task[]
let coming: Task[]
let failing: boolean

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) })
  ahead = [
    occurrence({ id: 'cancelled', title: 'OFF101', status: 'cancelled' }),
    occurrence({ id: 'next' }),
    occurrence({
      id: 'later',
      title: 'CSC148',
      type_code: 'TUT',
      location: 'BA 3185',
      start_at: '2026-01-12T21:00:00Z',
      end_at: '2026-01-12T22:00:00Z',
    }),
    occurrence({
      id: 'tomorrow',
      title: 'PSY100',
      start_at: '2026-01-13T14:00:00Z',
      end_at: '2026-01-13T15:00:00Z',
    }),
  ]
  due = [task({ id: 't1', title: 'Read chapter 5', due_date: '2026-01-11', overdue: true })]
  coming = [task({ id: 't2', title: 'Problem set 4', due_date: '2026-01-13' })]
  failing = false
  const page = (items: Task[]) => ({
    items,
    next_cursor: null,
    total: items.length,
    next_change_in: 86_400,
  })
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [], installed: [] })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    http.get(`${API}/layouts/boards/:kind/:id`, () =>
      HttpResponse.json({
        scope_type: 'course',
        scope_id: 'c1',
        customized: false,
        updated_at: null,
        cards: [],
      }),
    ),
    http.get(`${API}/programs/p1/calendar`, () =>
      failing
        ? HttpResponse.json(
            { error: { code: 'common.internal', params: {}, request_id: 'r' } },
            { status: 500 },
          )
        : HttpResponse.json({ items: ahead, weeks: [], timezone: 'America/Toronto' }),
    ),
    http.get(`${API}/programs/p1/tasks`, ({ request }) =>
      HttpResponse.json(
        page(new URL(request.url).searchParams.get('view') === 'today' ? due : coming),
      ),
    ),
    http.get(`${API}/programs/p1/imports`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.get(`${API}/programs/p1/task-lists`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/p1/task-counts`, () =>
      HttpResponse.json({ today: 0, overdue: 0, next_change_in: 86_400, lists: {}, courses: {} }),
    ),
    ...academicsHandlers(defaultWorld()),
  )
})
afterEach(() => {
  removeApp()
  vi.useRealTimers()
})

function mount(path: string) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <ModuleRegistry value={[settings, academics, schedule, tasks, desktop]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  return router
}

test('the panel shows what is next today and the tasks due soon, and opens them in the main window', async () => {
  const { bridge } = installApp()
  const router = mount(PANEL)
  const next = await screen.findByRole('region', { name: 'Next class' })
  expect(within(next).getByText('in 25 minutes')).toBeInTheDocument()
  expect(within(next).getByText('MP 203')).toBeInTheDocument()
  const later = screen.getByRole('region', { name: 'Later today' })
  const rows = within(later).getAllByRole('button')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toHaveTextContent(/TUT.*CSC148.*BA 3185/)
  expect(screen.queryByText(/OFF101|PSY100/)).not.toBeInTheDocument()

  await userEvent.click(within(next).getByRole('button', { name: /MAT137/ }))
  expect(bridge.openInMain).toHaveBeenLastCalledWith('/p/p1/c/c1/schedule')
  await userEvent.click(screen.getByRole('button', { name: 'Problem set 4' }))
  expect(bridge.openInMain).toHaveBeenLastCalledWith('/p/p1/tasks?task=t2')
  await userEvent.click(screen.getByRole('button', { name: 'Open Semestra' }))
  expect(bridge.openInMain).toHaveBeenLastCalledWith()
  await userEvent.click(screen.getByRole('button', { name: 'Settings' }))
  expect(bridge.openWindow.mock.lastCall?.[0].url).toContain('/window/settings')
  expect(router.state.location.pathname).toBe(PANEL)
})

test('nothing in the panel has a tooltip, and its marks are still named', async () => {
  installApp()
  ahead = [occurrence({ id: 'next', meta: { conflicts_with: ['other'] } })]
  coming = [
    task({
      id: 't2',
      title: 'Problem set 4',
      due_date: '2026-01-13',
      repeat: { frequency: 'weekly' },
    }),
  ]
  mount(PANEL)
  await screen.findByText('Problem set 4')
  expect(screen.getByText('Time conflict')).toBeInTheDocument()
  expect(screen.getByText(/week/i, { selector: '.sr-only' })).toBeInTheDocument()
  expect(document.querySelector('[data-slot="tooltip-trigger"]')).toBeNull()
})

test('a task is checked off in the panel', async () => {
  installApp()
  const done: unknown[] = []
  server.use(
    http.post(`${API}/tasks/:id\\:complete`, ({ params }) => {
      done.push(params.id)
      due = []
      return HttpResponse.json(task({ id: 't1', completed_at: NOW }))
    }),
  )
  mount(PANEL)
  const [first] = await screen.findAllByRole('checkbox')
  await userEvent.click(first!)
  // Saved after five seconds, in which it can be unchecked (`completion.ts`).
  await waitFor(() => expect(done).toEqual(['t1']), { timeout: 10_000 })
  await waitFor(() => expect(screen.queryByText('Read chapter 5')).not.toBeInTheDocument(), {
    timeout: 5000,
  })
  expect(screen.getByText('Problem set 4')).toBeInTheDocument()
})

test('the time to the next class is right when the panel is seen again', async () => {
  installApp()
  mount(PANEL)
  expect(await screen.findByText('in 25 minutes')).toBeInTheDocument()
  vi.setSystemTime(Date.parse(NOW) + 20 * 60_000)
  act(() => void fireEvent.focus(window))
  expect(await screen.findByText('in 5 minutes')).toBeInTheDocument()
})

test('the panel says how high it is as soon as its content is there, before anything is drawn', async () => {
  // As high as its rows; the observer, which hears of what is drawn, is a stub here.
  const height = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return 100 + 50 * this.querySelectorAll('li').length
    })
  onTestFinished(() => void vi.restoreAllMocks())
  const { bridge } = installApp()
  mount(PANEL)
  await screen.findByText('Read chapter 5')
  expect(height).toHaveBeenCalled()
  expect(bridge.fitPanel).toHaveBeenLastCalledWith(250)
})

test('the next day starts with what is there, without waiting for its reads', async () => {
  installApp()
  mount(PANEL)
  await screen.findByText('Problem set 4')
  const never = () => new Promise<never>(() => undefined)
  server.use(
    http.get(`${API}/programs/p1/calendar`, never),
    http.get(`${API}/programs/p1/tasks`, never),
  )
  vi.setSystemTime(Date.parse(NOW) + 12 * 60 * 60_000)
  act(() => void fireEvent.focus(window))
  expect(await screen.findByText('PSY100')).toBeInTheDocument()
  expect(screen.getByText('Problem set 4')).toBeInTheDocument()
})

test.each(['/programs/p1', '/programs/p1/courses'])(
  'the panel can try again when %s could not be read',
  async (path) => {
    installApp()
    let broken = true
    server.use(
      http.get(`${API}${path}`, () =>
        broken
          ? HttpResponse.json(
              { error: { code: 'common.internal', params: {}, request_id: 'r' } },
              { status: 500 },
            )
          : undefined,
      ),
    )
    mount(PANEL)
    const again = await screen.findByRole('button', { name: 'Retry' })
    broken = false
    await userEvent.click(again)
    expect(await screen.findByText('Problem set 4')).toBeInTheDocument()
  },
)

test('with nothing to come the panel says so, and what could not be read can be tried again', async () => {
  installApp()
  ahead = []
  due = []
  coming = []
  failing = true
  mount(PANEL)
  const again = await screen.findByRole('button', { name: 'Retry' })
  failing = false
  await userEvent.click(again)
  expect(await screen.findByText('No class in the next two weeks')).toBeInTheDocument()
  expect(screen.getByText('Nothing due in the next 7 days')).toBeInTheDocument()
})

/** What the page gave the app last. */
const given = (bridge: ReturnType<typeof installApp>['bridge']) => bridge.setTray.mock.lastCall?.[0]

test('the main window gives the app the panel of its Program, without reading what it shows', async () => {
  const { bridge } = installApp()
  mount('/p/p1/c/c1')
  await waitFor(() => expect(given(bridge)).toEqual({ panel: PANEL, menu: [] }))
})

test('where there is only a menu it lists the same, and opens it', async () => {
  const { bridge } = installApp({ platform: 'linux', tray: 'menu' })
  due = Array.from({ length: 6 }, (_, i) => task({ id: `d${i}` }))
  mount('/p/p1/c/c1')
  await waitFor(() => expect(given(bridge)?.menu).toHaveLength(2))
  const [classes, todos] = given(bridge)!.menu
  expect(classes).toEqual([
    { label: 'Next class · in 25 minutes' },
    {
      label: expect.stringMatching(/^(14:00|2:00.PM) {2}MAT137 · LEC · MP 203$/),
      url: '/p/p1/c/c1/schedule',
    },
    { label: expect.stringMatching(/CSC148 · TUT · BA 3185$/), url: '/p/p1/c/c1/schedule' },
  ])
  expect(todos).toHaveLength(7)
  expect(todos![1]).toEqual({ label: 'd0 · Today', url: '/p/p1/tasks?task=d0' })
  expect(todos![6]).toEqual({ label: '2 more in Tasks', url: '/p/p1/tasks' })
})

test('an app without the icon, or with it hidden, is given nothing', async () => {
  const hidden: Partial<DesktopState> = {
    settings: { openAtLogin: false, keepRunning: true, trayIcon: false },
  }
  const { bridge, become } = installApp(hidden)
  mount('/p/p1/c/c1')
  await waitFor(() => expect(bridge.setMenu).toHaveBeenCalled())
  expect(given(bridge)).toBeFalsy()
  act(() => become({ settings: { openAtLogin: false, keepRunning: true, trayIcon: true } }))
  await waitFor(() => expect(given(bridge)?.panel).toBe(PANEL))
})
