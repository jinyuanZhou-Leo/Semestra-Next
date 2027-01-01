import type { EventType, Meeting, OneOffEvent, Occurrence, Section } from '@semestra/api-client'
import { QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { type ReactNode, forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import type { ModuleManifest } from '@/app/extensions'
import { COALESCE_MS } from '@/app/realtime'
import { ModuleRegistry } from '@/app/registry'
import { PHONE_QUERY } from '@/app/device'
import { todayDay } from '@/lib/day'
import academics from '@/modules/academics/manifest'
import { type World, academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import auth from '@/modules/auth/manifest'
import settings from '@/modules/settings/manifest'
import tasks from '@/modules/tasks/manifest'
import { routeTree } from '@/routeTree.gen'
import { FakeEventSource } from '@/test-event-source'
import { API, newQueryClient, renderWithRouter, server, user } from '@/test-utils'
import TodayCard from './cards/TodayCard'
import { TodaySubtitle } from './components/TodaySubtitle'
import { EventDialog } from './components/EventDialog'
import { MoveDialog } from './components/MoveDialog'
import { EventsTable } from './components/EventsTable'
import schedule from './manifest'
import { useEvents } from './queries'

/** FullCalendar does not lay out in jsdom; a stand-in exposes its props to the tests. */
type CalendarProps = {
  events: {
    id: string
    title: string
    display?: string
    extendedProps?: Record<string, unknown>
  }[]
  eventDrop: (info: unknown) => void
  select: (info: unknown) => void
  eventClick: (info: unknown) => void
  eventContent: (arg: unknown) => ReactNode
  datesSet: (info: unknown) => void
  initialDate: string
  slotMinTime: string
  slotMaxTime: string
  weekNumberHeaderContent: (arg: { date?: Date }) => string
}
const calendar = vi.hoisted(() => ({ props: null as CalendarProps | null, draws: 0 }))

vi.mock('@fullcalendar/react', () => ({
  default: forwardRef<unknown, CalendarProps>(function FakeCalendar(props, ref) {
    useEffect(() => {
      calendar.props = props
      calendar.draws += 1
    })
    useImperativeHandle(ref, () => ({
      getApi: () => ({ prev() {}, next() {}, gotoDate() {}, changeView() {} }),
    }))
    // Like FullCalendar, report the visible dates once when mounted: the week of `initialDate`.
    const reported = useRef(false)
    const { datesSet, initialDate } = props
    useEffect(() => {
      if (reported.current) return
      reported.current = true
      datesSet({
        start: new Date(2026, 0, 11),
        end: new Date(2026, 0, 18),
        view: {
          type: 'timeGridWeek',
          title: 'Jan 11 – 17, 2026',
          calendar: { getDate: () => new Date(`${initialDate}T00:00`) },
        },
      })
    }, [datesSet, initialDate])
    const shown = props.events.filter((e) => e.display !== 'background')
    return (
      <>
        <ul data-testid="calendar">
          {shown.map((e) => (
            <li key={e.id}>{e.title}</li>
          ))}
        </ul>
        {/* Like FullCalendar, the items' content is drawn inside the calendar's own tree. */}
        <div data-testid="calendar-content">
          {shown.map((e) => (
            <div key={e.id} data-event={e.id}>
              {props.eventContent({
                event: { ...e, allDay: true },
                view: { type: 'dayGridMonth' },
                timeText: '',
              })}
            </div>
          ))}
        </div>
      </>
    )
  }),
}))

const shots = vi.hoisted(() => ({ count: 0 }))
vi.mock('modern-screenshot', () => ({
  domToPng: async () => {
    shots.count += 1
    return 'data:image/png;base64,AAAA'
  },
}))

afterEach(() => {
  calendar.props = null
  shots.count = 0
  vi.restoreAllMocks()
})

const types: EventType[] = ['LEC', 'PRA', 'TUT'].map((code, position) => ({
  id: `et-${code}`,
  program_id: 'p1',
  code,
  name: code,
  color: null,
  icon: null,
  builtin: true,
  position,
}))

const meeting: Meeting = {
  id: 'm1',
  section_id: 's1',
  title: null,
  location: 'BA 1160',
  weekday: 1,
  start_time: '10:00:00',
  end_time: '11:00:00',
  enabled: true,
  source_kind: null,
  source_ref: null,
  exceptions: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const section: Section = {
  id: 's1',
  course_id: 'c1',
  term_id: 't2',
  section_code: 'LEC0101',
  type_code: 'LEC',
  instructor: null,
  recurrence: 'weekly',
  anchor_week: 1,
  start_week: 1,
  end_week: null,
  skip_breaks: true,
  meetings: [meeting],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const lecture: Occurrence = {
  id: 'schedule.meetings:m1:2026-01-12',
  source: 'schedule.meetings',
  kind: 'class',
  title: 'APS105H1',
  start_at: '2026-01-12T15:00:00Z',
  end_at: '2026-01-12T16:00:00Z',
  all_day: false,
  course_id: 'c1',
  type_code: 'LEC',
  location: 'BA 1160',
  color_ref: 'subject-1',
  status: null,
  ref: { entity: 'schedule.meeting', id: 'm1' },
  meta: { term_id: 't2', meeting_id: 'm1', original_date: '2026-01-12', week_number: 2 },
}

type Log = { requests: { method: string; path: string; body: unknown }[] }

function scheduleHandlers(log: Log) {
  const record = async (request: Request) => {
    const body: unknown = request.method === 'GET' ? null : await request.json().catch(() => null)
    log.requests.push({ method: request.method, path: new URL(request.url).pathname, body })
  }
  return [
    http.get(`${API}/programs/:id/event-types`, () => HttpResponse.json({ items: types })),
    http.get(`${API}/programs/:id/calendar`, () =>
      HttpResponse.json({
        timezone: 'America/Toronto',
        start: '2026-01-11',
        end: '2026-01-18',
        items: [lecture],
        weeks: [],
        breaks: [],
      }),
    ),
    http.get(`${API}/courses/:id/sections`, ({ params }) =>
      HttpResponse.json({ items: params.id === 'c1' ? [section] : [] }),
    ),
    http.get(`${API}/terms/:id/sections`, () => HttpResponse.json({ items: [section] })),
    http.get(`${API}/terms/:id/schedule-conflicts`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/:id/events`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/:id/calendar-feed`, () => HttpResponse.json({ feed: null })),
    http.get(`${API}/me/settings/calendar`, () =>
      HttpResponse.json({
        namespace: 'calendar',
        scope_type: 'term',
        scope_id: 't2',
        values: {},
        sources: {},
        inherited: {},
      }),
    ),
    http.get(`${API}/terms/:id/calendar-info`, ({ params }) =>
      HttpResponse.json({
        term_id: params.id,
        timezone: 'America/Toronto',
        week_start: 7,
        weeks: [
          { start_date: '2026-01-04', end_date: '2026-01-10', number: 1, break_info: null },
          { start_date: '2026-01-11', end_date: '2026-01-17', number: 2, break_info: null },
          {
            start_date: '2026-01-18',
            end_date: '2026-01-24',
            number: null,
            break_info: { id: 'b1', name: 'Reading week' },
          },
        ],
        today: '2026-01-12',
        today_week: 2,
      }),
    ),
    http.put(`${API}/meetings/:id/exceptions/:date`, async ({ request }) => {
      await record(request)
      return HttpResponse.json({ ...meeting, exceptions: [] })
    }),
    http.patch(`${API}/meetings/:id`, async ({ request }) => {
      await record(request)
      return HttpResponse.json(meeting)
    }),
    http.patch(`${API}/events/:id`, async ({ request }) => {
      await record(request)
      return HttpResponse.json({})
    }),
    http.put(`${API}/me/ui-state/:key`, async ({ request }) => {
      await record(request)
      return HttpResponse.json({ ok: true })
    }),
  ]
}

let world: World
let log: Log
beforeEach(() => {
  world = defaultWorld()
  log = { requests: [] }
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
    ...scheduleHandlers(log),
    ...academicsHandlers(world),
  )
})

function mount(
  path: string,
  modules: readonly ModuleManifest[] = [auth, settings, academics, schedule],
) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <ModuleRegistry value={modules}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  return { router, queryClient }
}

async function openCalendar(modules?: Parameters<typeof mount>[1]) {
  mount('/p/p1/t/t2/calendar', modules)
  await screen.findByText(
    'APS105H1',
    { selector: '[data-testid=calendar] li' },
    { timeout: 10_000 },
  )
}

test('the week view draws the hours of items outside the hours shown', async () => {
  // 06:30 – 07:30 and 22:30 – 23:30 in Toronto, outside the default 08:00 – 22:00.
  const at = (id: string, start_at: string, end_at: string) => ({
    ...lecture,
    id,
    title: id,
    start_at,
    end_at,
  })
  server.use(
    http.get(`${API}/programs/:id/calendar`, () =>
      HttpResponse.json({
        timezone: 'America/Toronto',
        start: '2026-01-11',
        end: '2026-01-18',
        items: [
          lecture,
          at('early', '2026-01-13T11:30:00Z', '2026-01-13T12:30:00Z'),
          at('late', '2026-01-14T03:30:00Z', '2026-01-14T04:30:00Z'),
        ],
        weeks: [],
        breaks: [],
      }),
    ),
  )
  mount('/p/p1/t/t2/calendar')
  await screen.findByText('early', { selector: '[data-testid=calendar] li' }, { timeout: 10_000 })
  expect(calendar.props).toMatchObject({ slotMinTime: '06:00', slotMaxTime: '24:00' })
})

test("opening and closing an item's details doesn't redraw the calendar", async () => {
  await openCalendar()
  // FullCalendar redraws every item when it gets new options; the details are the page's own.
  const draws = calendar.draws
  const item = screen.getByText('APS105H1', { selector: '[data-testid=calendar] li' })
  act(() =>
    calendar.props!.eventClick({
      event: { extendedProps: { occurrence: lecture } },
      el: item,
      jsEvent: { target: item },
    }),
  )
  await screen.findByRole('dialog')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(calendar.draws).toBe(draws)
})

function dropLecture(revert = vi.fn<() => void>()) {
  act(() =>
    calendar.props?.eventDrop({
      event: {
        extendedProps: { occurrence: lecture },
        start: new Date(2026, 0, 13, 14, 0),
        end: new Date(2026, 0, 13, 15, 0),
        allDay: false,
      },
      revert,
    }),
  )
  return revert
}

test('the week view asks for no meetings, events or feeds before they are needed', async () => {
  const gets: string[] = []
  const listen = ({ request }: { request: Request }) => {
    if (request.method === 'GET') gets.push(new URL(request.url).pathname)
  }
  server.events.on('request:start', listen)
  try {
    await openCalendar()
  } finally {
    server.events.removeListener('request:start', listen)
  }
  expect(gets).toContain('/programs/p1/calendar')
  expect(gets.filter((path) => /\/sections$|\/events$|\/calendar-feed$/.test(path))).toEqual([])
})

test('the calendar asks for the week it opens on without waiting for it to draw, then the weeks either side', async () => {
  const ranges: string[] = []
  const listen = ({ request }: { request: Request }) => {
    const url = new URL(request.url)
    // The route's prefetch reads the sources of every module in the app; this test registers a
    // few, so only the page's own requests (its two sources) are counted.
    if (
      url.pathname === '/programs/p1/calendar' &&
      url.searchParams.getAll('sources').length === 2
    ) {
      ranges.push(`${url.searchParams.get('start')}..${url.searchParams.get('end')}`)
    }
  }
  server.events.on('request:start', listen)
  try {
    await openCalendar()
    await waitFor(() => expect(ranges).toHaveLength(3))
  } finally {
    server.events.removeListener('request:start', listen)
  }
  // The term starts on Tue Jan 6, 2026; weeks start on Sunday in English.
  expect(ranges).toEqual([
    '2026-01-04..2026-01-11',
    '2025-12-28..2026-01-04',
    '2026-01-11..2026-01-18',
  ])
})

test('dragging a class asks whether to move only this one, which saves an exception', async () => {
  await openCalendar()
  dropLecture()
  const dialog = await screen.findByRole('alertdialog')
  expect(within(dialog).getByRole('button', { name: 'Whole section' })).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Only this class' }))
  await waitFor(() =>
    expect(log.requests).toContainEqual({
      method: 'PUT',
      path: '/meetings/m1/exceptions/2026-01-12',
      body: {
        kind: 'moved',
        new_date: '2026-01-13',
        new_start_time: '14:00',
        new_end_time: '15:00',
        new_location: 'BA 1160',
        note: null,
      },
    }),
  )
})

test('a to-do in the calendar is checked off in place, dragged to another day and created from "New"', async () => {
  const task: Occurrence = {
    id: 'tasks.due:t1',
    source: 'tasks.due',
    kind: 'task',
    title: 'Problem set 1',
    start_at: '2026-01-13T05:00:00Z',
    end_at: '2026-01-14T05:00:00Z',
    all_day: true,
    course_id: 'c1',
    color_ref: 'subject-1',
    status: null,
    ref: { entity: 'tasks.item', id: 't1' },
    meta: { term_id: 't2' },
  }
  server.use(
    http.get(`${API}/programs/:id/calendar`, () =>
      HttpResponse.json({
        timezone: 'America/Toronto',
        start: '2026-01-11',
        end: '2026-01-18',
        items: [lecture, task],
        weeks: [],
        breaks: [],
      }),
    ),
    http.post(`${API}/tasks/:id\\:complete`, async ({ request }) => {
      log.requests.push({
        method: 'POST',
        path: new URL(request.url).pathname,
        body: await request.json(),
      })
      return HttpResponse.json({})
    }),
    http.patch(`${API}/tasks/:id`, async ({ request }) => {
      log.requests.push({
        method: 'PATCH',
        path: new URL(request.url).pathname,
        body: await request.json(),
      })
      return HttpResponse.json({})
    }),
    http.post(`${API}/programs/:id/tasks`, async ({ request }) => {
      log.requests.push({
        method: 'POST',
        path: new URL(request.url).pathname,
        body: await request.json(),
      })
      return HttpResponse.json({}, { status: 201 })
    }),
  )
  await openCalendar([auth, settings, academics, schedule, tasks])
  await screen.findByText('Problem set 1', { selector: '[data-testid=calendar] li' })
  const event = calendar.props!.events.find((e) => e.id === task.id)!

  // The checkbox on the item saves at once and does not open the item's details.
  const box = within(await screen.findByTestId('calendar-content')).getByRole('checkbox', {
    name: 'Complete Problem set 1',
  })
  await userEvent.click(box)
  act(() => calendar.props!.eventClick({ event, jsEvent: { target: box } }))
  await waitFor(() =>
    expect(log.requests).toContainEqual({
      method: 'POST',
      path: '/tasks/t1:complete',
      body: { completed: true },
    }),
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  // Dragging moves its due date; an all-day drop leaves it without a time.
  act(() =>
    calendar.props!.eventDrop({
      event: { extendedProps: event.extendedProps, start: new Date(2026, 0, 15), allDay: true },
      revert: vi.fn<() => void>(),
    }),
  )
  await waitFor(() =>
    expect(log.requests).toContainEqual({
      method: 'PATCH',
      path: '/tasks/t1',
      body: { due_date: '2026-01-15', due_time: null },
    }),
  )

  // "New" can make a to-do instead of an event.
  await userEvent.click(screen.getByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Task' }))
  await within(dialog).findByPlaceholderText('Add notes', undefined, { timeout: 10_000 })
  await userEvent.type(within(dialog).getByLabelText('Title'), 'Read chapter 3')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(log.requests).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: '/programs/p1/tasks',
        body: expect.objectContaining({ title: 'Read chapter 3', due_time: '09:00' }),
      }),
    ),
  )
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('the week number beside the days is the term week of the first day shown, west of UTC too', async () => {
  // FullCalendar passes the local midnight of the first day shown; read in UTC it would be the
  // next day, and as a UTC marker the day before in Toronto (the previous term week).
  // `vi.unstubAllEnvs` removes TZ again where it was not set: putting back `undefined` would set
  // it to the string "undefined", which Node reads as UTC, and the later tests' times would be
  // read in another zone than the formatters already built (the week grid shifted 5 hours).
  vi.stubEnv('TZ', 'America/Toronto')
  try {
    await openCalendar()
    expect(calendar.props?.weekNumberHeaderContent({ date: new Date(2026, 0, 11) })).toBe('Week 2')
    // The break band already names a break week; the week label must not repeat it.
    expect(calendar.props?.weekNumberHeaderContent({ date: new Date(2026, 0, 18) })).toBe('')
  } finally {
    vi.unstubAllEnvs()
  }
})

test('"whole section" moves the meeting itself; closing the question puts the class back', async () => {
  await openCalendar()
  dropLecture()
  await userEvent.click(await screen.findByRole('button', { name: 'Whole section' }))
  await waitFor(() =>
    expect(log.requests).toContainEqual({
      method: 'PATCH',
      path: '/meetings/m1',
      body: { weekday: 2, start_time: '14:00', end_time: '15:00' },
    }),
  )

  const revert = dropLecture()
  await userEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
  )
  expect(revert).toHaveBeenCalled()
})

test.each(['Only this class', 'Whole section'])(
  'a class moved with "%s" shows at its new time with no event from the server',
  async (choice) => {
    const moved = { ...lecture, start_at: '2026-01-13T19:00:00Z', end_at: '2026-01-13T20:00:00Z' }
    let saved = false
    const save = () => {
      saved = true
      return HttpResponse.json({ ...meeting, exceptions: [] })
    }
    server.use(
      // No `calendar.changed` arrives (the live connection lags, or is reconnecting).
      http.put(`${API}/meetings/:id/exceptions/:date`, save),
      http.patch(`${API}/meetings/:id`, save),
      http.get(`${API}/programs/:id/calendar`, () =>
        HttpResponse.json({
          timezone: 'America/Toronto',
          start: '2026-01-11',
          end: '2026-01-18',
          items: [saved ? moved : lecture],
          weeks: [],
          breaks: [],
        }),
      ),
    )
    await openCalendar()
    dropLecture()
    await userEvent.click(await screen.findByRole('button', { name: choice }))
    await waitFor(() =>
      expect(
        calendar.props?.events.map(
          (e) => (e.extendedProps?.occurrence as Occurrence | undefined)?.start_at,
        ),
      ).toContain(moved.start_at),
    )
  },
)

const oneOff: Occurrence = {
  ...lecture,
  id: 'schedule.events:e1',
  source: 'schedule.events',
  kind: 'event',
  title: 'Study group',
  type_code: null,
  ref: { entity: 'schedule.event', id: 'e1' },
  meta: { term_id: 't2' },
}

const dueTask: Occurrence = {
  ...lecture,
  id: 'tasks.due:t1',
  source: 'tasks.due',
  kind: 'task',
  title: 'Problem set 1',
  start_at: '2026-01-13T05:00:00Z',
  end_at: '2026-01-14T05:00:00Z',
  all_day: true,
  type_code: null,
  location: null,
  ref: { entity: 'tasks.item', id: 't1' },
  meta: { term_id: 't2' },
}

/** The calendar serving `current()`, and how many times it was asked. */
function serveCalendar(current: () => Occurrence[]) {
  const asked = { count: 0 }
  server.use(
    http.get(`${API}/programs/:id/calendar`, () => {
      asked.count += 1
      return HttpResponse.json({
        timezone: 'America/Toronto',
        start: '2026-01-11',
        end: '2026-01-18',
        items: [lecture, ...current()],
        weeks: [],
        breaks: [],
      })
    }),
  )
  return asked
}

const shownStarts = () =>
  calendar.props?.events.map(
    (e) => (e.extendedProps?.occurrence as Occurrence | undefined)?.start_at,
  )

test('a one-off event or to-do dragged to another time shows there with no event from the server', async () => {
  let eventMoved = false
  let taskMoved = false
  const movedEvent = { ...oneOff, start_at: '2026-01-13T19:00:00Z', end_at: '2026-01-13T20:00:00Z' }
  const movedTask = { ...dueTask, start_at: '2026-01-15T05:00:00Z', end_at: '2026-01-16T05:00:00Z' }
  serveCalendar(() => [eventMoved ? movedEvent : oneOff, taskMoved ? movedTask : dueTask])
  server.use(
    // No `calendar.changed` arrives (the live connection lags, or is reconnecting).
    http.patch(`${API}/events/:id`, () => {
      eventMoved = true
      return HttpResponse.json({})
    }),
    http.patch(`${API}/tasks/:id`, () => {
      taskMoved = true
      return HttpResponse.json({})
    }),
  )
  await openCalendar([auth, settings, academics, schedule, tasks])
  await screen.findByText('Problem set 1', { selector: '[data-testid=calendar] li' })
  act(() =>
    calendar.props!.eventDrop({
      event: {
        extendedProps: { occurrence: oneOff },
        start: new Date(2026, 0, 13, 14, 0),
        end: new Date(2026, 0, 13, 15, 0),
        allDay: false,
      },
      revert: vi.fn<() => void>(),
    }),
  )
  await waitFor(() => expect(shownStarts()).toContain(movedEvent.start_at))
  act(() =>
    calendar.props!.eventDrop({
      event: { extendedProps: { occurrence: dueTask }, start: new Date(2026, 0, 15), allDay: true },
      revert: vi.fn<() => void>(),
    }),
  )
  await waitFor(() => expect(shownStarts()).toContain(movedTask.start_at))
})

test('an all-day event dragged onto a time gets an hour rather than no length', async () => {
  const sent = vi.fn<(body: unknown) => void>()
  const allDay: Occurrence = { ...oneOff, all_day: true }
  serveCalendar(() => [allDay])
  server.use(
    http.patch(`${API}/events/:id`, async ({ request }) => {
      sent(await request.json())
      return HttpResponse.json({})
    }),
  )
  await openCalendar()
  await screen.findByText('Study group', { selector: '[data-testid=calendar] li' })
  const setEnd = vi.fn<(end: Date) => void>()
  act(() =>
    calendar.props!.eventDrop({
      event: {
        extendedProps: { occurrence: allDay },
        start: new Date(2026, 0, 13, 14, 0),
        end: null,
        allDay: false,
        setEnd,
      },
      revert: vi.fn<() => void>(),
    }),
  )
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith({
      start_at: '2026-01-13T14:00:00',
      end_at: '2026-01-13T15:00:00',
      all_day: false,
    }),
  )
  // The block shows its hour at once.
  expect(setEnd).toHaveBeenCalledWith(new Date(2026, 0, 13, 15, 0))
})

test.each([
  { days: 'one day', until: new Date(2026, 0, 14), ends: '2026-01-13T10:00' },
  { days: 'two days', until: new Date(2026, 0, 15), ends: '2026-01-14T10:00' },
])('turning "All day" off for a new event of $days gives it times', async ({ until, ends }) => {
  const sent = vi.fn<(body: unknown) => void>()
  server.use(
    http.post(`${API}/programs/:id/events`, async ({ request }) => {
      sent(await request.json())
      return HttpResponse.json({})
    }),
  )
  await openCalendar()
  // Picked in the month view.
  act(() =>
    calendar.props!.select({
      start: new Date(2026, 0, 13),
      end: until,
      allDay: true,
      view: { calendar: { unselect() {} } },
    }),
  )
  const dialog = await screen.findByRole('dialog', {}, { timeout: 10_000 })
  await userEvent.type(within(dialog).getByLabelText('Title'), 'Review')
  await userEvent.click(within(dialog).getByRole('switch', { name: 'All day' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith(
      expect.objectContaining({ start_at: '2026-01-13T09:00', end_at: ends }),
    ),
  )
})

test('checking a to-do off in the calendar reads the calendar again with no event from the server', async () => {
  let done = false
  const asked = serveCalendar(() => [{ ...dueTask, status: done ? 'done' : null }])
  server.use(
    http.post(`${API}/tasks/:id\\:complete`, () => {
      done = true
      return HttpResponse.json({})
    }),
  )
  await openCalendar([auth, settings, academics, schedule, tasks])
  await screen.findByText('Problem set 1', { selector: '[data-testid=calendar] li' })
  const before = asked.count
  await userEvent.click(
    within(await screen.findByTestId('calendar-content')).getByRole('checkbox', {
      name: 'Complete Problem set 1',
    }),
  )
  await waitFor(() => expect(asked.count).toBe(before + 1))
})

test('moving a class on the calendar refetches the calendar through its echo, and not the class types', async () => {
  server.use(
    // As the API: the change's events, naming the request (`origin`), come before its answer.
    http.patch(`${API}/meetings/:id`, ({ request }) => {
      const origin = request.headers.get('X-Request-ID') ?? undefined
      for (const [type, data] of [
        ['schedule.section.updated', { course_id: 'c1', section_ids: ['s1'], program_id: 'p1' }],
        ['calendar.changed', { program_id: 'p1' }],
      ] as const)
        FakeEventSource.last().emit({ type, data, origin })
      return HttpResponse.json(meeting)
    }),
  )
  await openCalendar()
  const gets: string[] = []
  const listen = ({ request }: { request: Request }) => {
    if (request.method === 'GET') gets.push(new URL(request.url).pathname)
  }
  server.events.on('request:start', listen)
  try {
    dropLecture()
    await userEvent.click(await screen.findByRole('button', { name: 'Whole section' }))
    await waitFor(() => expect(gets).toContain('/programs/p1/calendar'))
    await act(() => new Promise((resolve) => setTimeout(resolve, COALESCE_MS * 2)))
  } finally {
    server.events.removeListener('request:start', listen)
  }
  expect(gets.filter((path) => path !== '/programs/p1/calendar')).toEqual([])
})

test('hiding a course in the filters hides its classes and is remembered per term', async () => {
  await openCalendar()
  await userEvent.click(screen.getByRole('checkbox', { name: 'APS105H1' }))
  await waitFor(() =>
    expect(screen.queryByText('APS105H1', { selector: '[data-testid=calendar] li' })).toBeNull(),
  )
  await waitFor(() =>
    expect(log.requests).toContainEqual({
      method: 'PUT',
      path: '/me/ui-state/calendar.filters.t2',
      body: {
        value: { sources: {}, hiddenCourses: ['c1'], hiddenTypes: [], showCancelled: null },
      },
    }),
  )
})

test('exporting the week as PNG renders it and saves the file', async () => {
  const clicks: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicks.push(this.download)
  })
  await openCalendar()
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /Image or PDF/ }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save PNG' }))
  await waitFor(() => expect(clicks).toEqual(['semestra-schedule.png']))
  expect(shots.count).toBe(1)
})

test('ICS export leaves out the courses hidden in the filters', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  URL.createObjectURL ??= () => 'blob:x'
  URL.revokeObjectURL ??= () => {}
  const urls: URL[] = []
  server.use(
    http.get(`${API}/programs/:id/calendar.ics`, ({ request }) => {
      urls.push(new URL(request.url))
      return new HttpResponse('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', {
        headers: { 'content-type': 'text/calendar' },
      })
    }),
  )
  await openCalendar()
  await userEvent.click(screen.getByRole('checkbox', { name: 'APS105H1' }))
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /Calendar file/ }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Download .ics' }))
  await waitFor(() => expect(urls).toHaveLength(1))
  expect(urls[0]?.searchParams.getAll('exclude_course_ids')).toEqual(['c1'])
})

test('the filter button marks hidden items only while those courses and types still exist', async () => {
  // Hidden before the course and the type were deleted.
  world.uiState['calendar.filters.t2'] = {
    sources: {},
    hiddenCourses: ['gone'],
    hiddenTypes: ['et-gone'],
    showCancelled: null,
  }
  await openCalendar()
  expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Lecture' }))
  expect(
    await screen.findByRole('button', { name: 'Filters (some items hidden)' }),
  ).toBeInTheDocument()
})

test('hiding a class type hides its classes and leaves them out of the .ics export', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  URL.createObjectURL ??= () => 'blob:x'
  URL.revokeObjectURL ??= () => {}
  const urls: URL[] = []
  server.use(
    http.get(`${API}/programs/:id/calendar.ics`, ({ request }) => {
      urls.push(new URL(request.url))
      return new HttpResponse('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', {
        headers: { 'content-type': 'text/calendar' },
      })
    }),
  )
  await openCalendar()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Lecture' }))
  await waitFor(() =>
    expect(screen.queryByText('APS105H1', { selector: '[data-testid=calendar] li' })).toBeNull(),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /Calendar file/ }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Download .ics' }))
  await waitFor(() => expect(urls).toHaveLength(1))
  expect(urls[0]?.searchParams.getAll('exclude_type_codes')).toEqual(['LEC'])
})

test('on a holiday the Today subtitle greets first, unless holiday touches are off', async () => {
  // Lunar New Year 2027 in the Program's time zone (Toronto); in UTC it is already the next day.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-02-07T03:00:00Z'))
  server.use(
    http.get(`${API}/programs/:id/today`, () =>
      HttpResponse.json({
        day: '2027-02-06',
        timezone: 'America/Toronto',
        week: null,
        items: [],
        upcoming: [],
        tasks: [],
      }),
    ),
  )
  const scope = { kind: 'program', programId: 'p1' } as const
  world.holidayTouches = true
  const first = renderWithRouter(<TodaySubtitle scope={scope} />)
  expect(await screen.findByText('Happy Lunar New Year')).toBeInTheDocument()
  first.unmount()
  world.holidayTouches = false
  renderWithRouter(<TodaySubtitle scope={scope} />)
  expect(await screen.findByText(/February 6, 2027/)).toBeInTheDocument()
  expect(screen.queryByText('Happy Lunar New Year')).not.toBeInTheDocument()
  vi.useRealTimers()
})

test("the today card shows the now line after the day's last class", async () => {
  server.use(
    http.get(`${API}/programs/:id/today`, () =>
      HttpResponse.json({
        day: '2026-01-12',
        timezone: 'America/Toronto',
        week: null,
        items: [lecture],
        upcoming: [],
        tasks: [],
      }),
    ),
  )
  // The card links to the calendar.
  renderWithRouter(
    <TodayCard
      scope={{ kind: 'program', programId: 'p1' }}
      instanceId="c1"
      size="xl"
      settings={undefined}
    />,
  )
  const line = await screen.findByRole('separator', { name: 'Now' })
  expect(line.closest('li')).toBe(screen.getAllByRole('listitem').at(-1))
})

test('saving a multi-day all-day event keeps its last day', async () => {
  const studyDays: OneOffEvent = {
    id: 'e1',
    program_id: 'p1',
    term_id: null,
    course_id: null,
    type_code: null,
    title: 'Study days',
    // Oct 1–3 in Toronto: the stored end is the midnight after the last day.
    start_at: '2026-10-01T04:00:00Z',
    end_at: '2026-10-04T04:00:00Z',
    all_day: true,
    start_date: '2026-10-01',
    end_date: '2026-10-03',
    location: null,
    note: null,
    source_kind: null,
    source_ref: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
  render(
    <QueryClientProvider client={newQueryClient()}>
      <EventDialog
        programId="p1"
        timezone="America/Toronto"
        event={studyDays}
        open
        onOpenChange={() => {}}
      />
    </QueryClientProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(log.requests).toContainEqual(
      expect.objectContaining({
        method: 'PATCH',
        path: '/events/e1',
        body: expect.objectContaining({
          start_date: '2026-10-01',
          end_date: '2026-10-03',
          all_day: true,
        }),
      }),
    ),
  )
})

const fieldTrip: OneOffEvent = {
  id: 'e2',
  program_id: 'p1',
  term_id: null,
  course_id: null,
  type_code: null,
  title: 'Field trip',
  // Oct 1 10:00 to Oct 3 12:00 in Toronto.
  start_at: '2026-10-01T14:00:00Z',
  end_at: '2026-10-03T16:00:00Z',
  all_day: false,
  start_date: null,
  end_date: null,
  location: null,
  note: null,
  source_kind: null,
  source_ref: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

function renderEventDialog(event?: OneOffEvent) {
  render(
    <QueryClientProvider client={newQueryClient()}>
      <EventDialog
        programId="p1"
        timezone="America/Toronto"
        event={event}
        open
        onOpenChange={() => {}}
      />
    </QueryClientProvider>,
  )
}

const sentTimes = () =>
  log.requests.map(({ body }) => {
    const { start_at, end_at } = body as { start_at: string; end_at: string }
    return [start_at, end_at]
  })

test('saving an unchanged multi-day event sends its times back', async () => {
  renderEventDialog(fieldTrip)
  await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
  await waitFor(() => expect(sentTimes()).toEqual([['2026-10-01T10:00', '2026-10-03T12:00']]))
})

test("moving an event's first day moves its last day with it", async () => {
  renderEventDialog(fieldTrip)
  await userEvent.click(await screen.findByRole('button', { name: 'Starts' }))
  await userEvent.click(await screen.findByRole('button', { name: /October 5th/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(sentTimes()).toEqual([['2026-10-05T10:00', '2026-10-07T12:00']]))
})

/** A new event opened without a calendar slot (course page), with a title and its first day. */
async function startNewEvent() {
  server.use(
    http.post(`${API}/programs/:id/events`, async ({ request }) => {
      log.requests.push({ method: 'POST', path: 'events', body: await request.json() })
      return HttpResponse.json(fieldTrip)
    }),
  )
  renderEventDialog()
  await userEvent.type(await screen.findByLabelText('Title'), 'Review')
  await userEvent.click(screen.getByRole('button', { name: 'Starts' }))
  // The calendar opens on the current month.
  await userEvent.click(await screen.findByRole('button', { name: /15th/ }))
}

test('an end time without an end day is on the first day', async () => {
  await startNewEvent()
  fireEvent.change(screen.getByLabelText('Starts', { selector: 'input' }), {
    target: { value: '10:00' },
  })
  await userEvent.type(screen.getByLabelText('Ends', { selector: 'input' }), '11:00')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  const day = `${todayDay().slice(0, 7)}-15`
  await waitFor(() => expect(sentTimes()).toEqual([[`${day}T10:00`, `${day}T11:00`]]))
})

test('a timed event asks for its start time', async () => {
  await startNewEvent()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Required')).toBeInTheDocument()
  expect(log.requests).toEqual([])
})

test('moving one class asks for a start time', async () => {
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MoveDialog
        target={{
          meetingId: 'm1',
          originalDate: '2026-01-12',
          date: '2026-01-13',
          start: '10:00',
          end: '11:00',
          location: '',
          note: '',
        }}
        open
        onOpenChange={() => {}}
      />
    </QueryClientProvider>,
  )
  await userEvent.clear(await screen.findByLabelText('Starts', { selector: 'input' }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Required')).toBeInTheDocument()
  expect(screen.queryByText('The end must be after the start.')).not.toBeInTheDocument()
  expect(log.requests).toEqual([])
})

test('the course schedule shows a full-width week, one row per section, and add buttons above', async () => {
  mount('/p/p1/c/c1/schedule')
  const week = await screen.findByRole('region', { name: 'Week' }, { timeout: 10_000 })
  // The Program's whole week and day (08:00–22:00, with the closing hour line), not only the
  // hours with classes; the 10:00–11:00 lecture is titled by type and section.
  expect(within(week).getByTestId('grid-item')).toHaveTextContent('LEC0101')
  expect(within(week).getByText('9:00 AM', { exact: false })).toBeInTheDocument()
  expect(within(week).getAllByText('10:00 PM', { exact: false }).length).toBeGreaterThan(1)
  expect(within(week).getByText('Sat')).toBeInTheDocument()

  // A section is one row; expanding it lists its times.
  expect(screen.queryByRole('button', { name: 'Actions for LEC0101, Monday' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Show the times of LEC0101' }))
  expect(screen.getByRole('button', { name: 'Actions for LEC0101, Monday' })).toBeInTheDocument()

  expect(screen.getByText('No one-off events yet')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add section' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Add one-off event' }))
  expect(await screen.findByRole('dialog', { name: 'Add one-off event' })).toBeInTheDocument()
})

test('"keep only this section" keeps all its days and hides the other sections in one request', async () => {
  const wednesday = { ...meeting, id: 'm1b', weekday: 3 }
  const other = {
    ...section,
    id: 's2',
    section_code: 'LEC0201',
    meetings: [{ ...meeting, id: 'm2', section_id: 's2', weekday: 2 }],
  }
  server.use(
    http.get(`${API}/courses/:id/sections`, () =>
      HttpResponse.json({ items: [{ ...section, meetings: [meeting, wednesday] }, other] }),
    ),
    http.put(`${API}/courses/:id/meetings\\:enabled`, async ({ request }) => {
      log.requests.push({
        method: 'PUT',
        path: new URL(request.url).pathname,
        body: await request.json(),
      })
      return HttpResponse.json({ items: [] })
    }),
  )
  mount('/p/p1/c/c1/schedule')
  await userEvent.click(
    await screen.findByRole('button', { name: 'Actions for LEC0101' }, { timeout: 10_000 }),
  )
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Keep only this section' }))
  await waitFor(() =>
    expect(log.requests.filter((r) => r.method === 'PUT' && r.path.endsWith(':enabled'))).toEqual([
      {
        method: 'PUT',
        path: '/courses/c1/meetings:enabled',
        body: { meeting_ids: ['m1', 'm1b'], enabled: true, other_meeting_ids: ['m2'] },
      },
    ]),
  )
})

test('a new section is saved with all its times in one request', async () => {
  server.use(
    http.put(`${API}/courses/:id/sections`, async ({ request }) => {
      log.requests.push({
        method: 'PUT',
        path: new URL(request.url).pathname,
        body: await request.json(),
      })
      return HttpResponse.json({ ...section, id: 's2', section_code: 'LEC0201' })
    }),
  )
  mount('/p/p1/c/c1/schedule')
  await screen.findByRole('button', { name: 'Actions for LEC0101' }, { timeout: 10_000 })
  await userEvent.click(screen.getByRole('button', { name: 'Add section' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add section' })
  // The code starts as the type's next one after LEC0101.
  expect(within(dialog).getByLabelText('Section')).toHaveValue('LEC0102')
  // The second time starts from the first: the next day, same hours.
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add a time' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  const saves = () => log.requests.filter((r) => r.path === '/courses/c1/sections')
  await waitFor(() => expect(saves()).toHaveLength(1))
  const body = saves()[0]!.body as {
    section_id: string | null
    section_code: string
    type_code: string
    weeks: unknown
    times: Array<{ meeting_id: string | null; weekday: number }>
  }
  expect([body.section_id, body.section_code, body.type_code]).toEqual([null, 'LEC0102', 'LEC'])
  // Weeks stay hidden on "Whole term": every week, breaks skipped.
  expect(body.weeks).toEqual({
    recurrence: 'weekly',
    anchor_week: null,
    start_week: 1,
    end_week: null,
    skip_breaks: true,
  })
  expect(body.times.map((t) => [t.meeting_id, t.weekday])).toEqual([
    [null, 1],
    [null, 2],
  ])
})

test('the "Add a time" row of the section dialog fills its table cell, inside the clipping frame', async () => {
  mount('/p/p1/c/c1/schedule')
  await screen.findByRole('button', { name: 'Actions for LEC0101' }, { timeout: 10_000 })
  await userEvent.click(screen.getByRole('button', { name: 'Add section' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add section' })
  const row = within(dialog).getByRole('button', { name: 'Add a time' })
  // A padded cell would leave the tint as a square floating inside the frame, off its corners.
  expect(row.closest('td')).toHaveClass('p-0')
  expect(row).toHaveClass('rounded-none', 'hover:bg-muted/50')
  expect(row.closest('.overflow-hidden')).toHaveClass('rounded-2xl', 'border')
})

test("editing a section into another section's code merges it after a confirmation", async () => {
  const other = {
    ...section,
    id: 's2',
    section_code: 'LEC0102',
    meetings: [{ ...meeting, id: 'm2', section_id: 's2', weekday: 2 }],
  }
  server.use(
    http.get(`${API}/courses/:id/sections`, () => HttpResponse.json({ items: [section, other] })),
    http.put(`${API}/courses/:id/sections`, async ({ request }) => {
      log.requests.push({
        method: 'PUT',
        path: new URL(request.url).pathname,
        body: await request.json(),
      })
      return HttpResponse.json(section)
    }),
  )
  mount('/p/p1/c/c1/schedule')
  await userEvent.click(
    await screen.findByRole('button', { name: 'Actions for LEC0102' }, { timeout: 10_000 }),
  )
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit section' }))
  const dialog = await screen.findByRole('dialog', { name: 'Edit section' })
  const code = within(dialog).getByLabelText('Section')
  await userEvent.clear(code)
  await userEvent.type(code, 'LEC0101')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Merge into LEC0101' }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Merge into LEC0101?' })
  const saves = () => log.requests.filter((r) => r.path === '/courses/c1/sections')
  expect(saves()).toHaveLength(0)
  await userEvent.click(within(confirm).getByRole('button', { name: 'Merge into LEC0101' }))
  await waitFor(() => expect(saves()).toHaveLength(1))
  expect(saves()[0]!.body).toMatchObject({ section_id: 's2', section_code: 'LEC0101', merge: true })
})

const labReport = {
  id: 'lab',
  program_id: 'p1',
  term_id: null,
  course_id: null,
  list_id: null,
  title: 'Lab report',
  notes: '',
  due_date: '2026-01-13',
  due_time: null,
  priority: 'none',
  flagged: false,
  completed_at: null,
  position: 1,
  source_kind: null,
  source_ref: null,
  assessment_id: null,
  overdue: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

/**
 * jsdom lays nothing out, so Embla would see every slide at 0 and never move: each slide of the
 * strip is given the strip's width, side by side.
 */
function layOutCarousel() {
  const slot = (el: HTMLElement) => el.dataset.slot ?? el.parentElement?.dataset.slot
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return slot(this)?.startsWith('carousel') ? 320 : 0
  })
  const left = vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.slot !== 'carousel-item') return 0
    return [...this.parentElement!.children].indexOf(this) * 320
  })
  onTestFinished(() => {
    width.mockRestore()
    left.mockRestore()
  })
}

test('on a phone the week strip opens another day, and "Today" comes back', async () => {
  layOutCarousel()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  server.use(
    http.get(`${API}/programs/:id/today`, () =>
      HttpResponse.json({
        day: '2026-01-12',
        timezone: 'America/Toronto',
        week: null,
        items: [lecture],
        upcoming: [],
        tasks: [],
      }),
    ),
    http.get(`${API}/programs/:id/task-lists`, () => HttpResponse.json({ items: [] })),
    // One task, due on the 13th.
    http.get(`${API}/programs/:id/tasks`, ({ request }) => {
      const query = new URL(request.url).searchParams
      const from = query.get('due_from')
      const to = query.get('due_to')
      const due = from && to && from <= '2026-01-13' && '2026-01-13' <= to
      return HttpResponse.json({
        items: due ? [labReport] : [],
        next_cursor: null,
      })
    }),
  )
  const { router } = mount('/p/p1/today?date=not-a-day', [
    auth,
    settings,
    academics,
    schedule,
    tasks,
  ])
  // A date in the address that is not a real day is today.
  expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
  await act(() => router.navigate({ href: '/p/p1/today' }))
  expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
  await userEvent.click(await screen.findByRole('button', { name: /January 13/ }))
  expect(await screen.findByRole('heading', { name: 'January 13' })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({ date: '2026-01-13' })
  // Its task checks off as on today.
  expect(await screen.findByRole('checkbox', { name: 'Complete Lab report' })).toBeInTheDocument()
  // Browsing the weeks leaves the day shown.
  await userEvent.click(screen.getByRole('button', { name: 'Next week' }))
  expect(router.state.location.search).toEqual({ date: '2026-01-13' })
  expect(screen.getByRole('heading', { name: 'January 13' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /January 14/ }))
  expect(await screen.findByText('Nothing on this day')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Today' }))
  expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({})
  // Only the weeks around the shown one are slides, however far it browses.
  const slides = () => document.querySelectorAll('[data-slot=carousel-item]').length
  expect(slides()).toBeLessThanOrEqual(5)
  const shows = (week: string) =>
    waitFor(() =>
      expect(
        screen.getByRole('button', { name: new RegExp(`${week},`) }).closest('[inert]'),
      ).toBeNull(),
    )
  // Five weeks on goes once round the five slides, past the seam where the last wraps to the
  // first; one back crosses it the other way.
  for (const week of ['January 18', 'January 25', 'February 1', 'February 8', 'February 15']) {
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }))
    await shows(week)
  }
  await userEvent.click(screen.getByRole('button', { name: 'Previous week' }))
  await shows('February 8')
  await userEvent.click(screen.getByRole('button', { name: /February 10/ }))
  expect(await screen.findByRole('heading', { name: 'February 10' })).toBeInTheDocument()
  expect(slides()).toBeLessThanOrEqual(5)
  // A day further away than the slides, from the address, brings its week.
  await act(() => router.navigate({ href: '/p/p1/today?date=2026-06-02' }))
  expect(await screen.findByRole('heading', { name: 'June 2' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /June 3/ }).closest('[inert]')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Today' }))
  expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /January 13/ }).closest('[inert]')).toBeNull()
  expect(slides()).toBeLessThanOrEqual(5)
})

test('on a phone a day of another week is not called empty before its tasks are read', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  let finish = () => {}
  const read = new Promise<void>((resolve) => (finish = resolve))
  server.use(
    http.get(`${API}/programs/:id/today`, () =>
      HttpResponse.json({
        day: '2026-01-12',
        timezone: 'America/Toronto',
        week: null,
        items: [],
        upcoming: [],
        tasks: [],
      }),
    ),
    http.get(`${API}/programs/:id/task-lists`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/:id/tasks`, async ({ request }) => {
      const from = new URL(request.url).searchParams.get('due_from')
      const other = from !== null && from > '2026-01-14'
      if (other) await read
      return HttpResponse.json({
        items: other ? [{ ...labReport, due_date: '2026-01-21' }] : [],
        next_cursor: null,
        total: other ? 1 : 0,
      })
    }),
  )
  const { router } = mount('/p/p1/today?date=2026-01-14', [
    auth,
    settings,
    academics,
    schedule,
    tasks,
  ])
  expect(await screen.findByText('Nothing on this day')).toBeInTheDocument()
  await act(() => router.navigate({ href: '/p/p1/today?date=2026-01-21' }))
  expect(await screen.findByRole('heading', { name: 'January 21' })).toBeInTheDocument()
  // The week's calendar is there (the subtitle comes from it); its tasks are not.
  expect(await screen.findByText(/^Wednesday/)).toBeInTheDocument()
  expect(screen.queryByText('Nothing on this day')).not.toBeInTheDocument()
  finish()
  expect(await screen.findByRole('checkbox', { name: 'Complete Lab report' })).toBeInTheDocument()
})

describe('a new one-off event (M00 §4.7: refetches are started, not waited for)', () => {
  const created: OneOffEvent = {
    id: 'e9',
    program_id: 'p1',
    term_id: null,
    course_id: 'c1',
    type_code: null,
    title: 'Midterm review',
    start_at: '2026-01-14T15:00:00Z',
    end_at: '2026-01-14T16:00:00Z',
    all_day: false,
    start_date: null,
    end_date: null,
    location: null,
    note: null,
    source_kind: null,
    source_ref: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }

  /** The course's events, and the dialog adding one to them. */
  function Harness({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    const events = useEvents('p1', { course_id: 'c1' })
    return (
      <>
        <ul aria-label="Events">
          {(events.data?.items ?? []).map((e) => (
            <li key={e.id}>{e.title}</li>
          ))}
        </ul>
        <EventDialog
          programId="p1"
          timezone="America/Toronto"
          courseId="c1"
          slot={{ start: '2026-01-14T10:00', end: '2026-01-14T11:00', allDay: false }}
          open
          onOpenChange={onOpenChange}
        />
      </>
    )
  }

  async function addEvent(onSaved?: () => void) {
    const onOpenChange = vi.fn<(open: boolean) => void>()
    let loaded = false
    server.use(
      // The list loads once; every refetch after the save never answers.
      http.get(`${API}/programs/:id/events`, async () => {
        if (loaded) await new Promise(() => {})
        loaded = true
        return HttpResponse.json({ items: [] })
      }),
      http.post(`${API}/programs/:id/events`, () => {
        onSaved?.()
        return HttpResponse.json(created)
      }),
    )
    render(
      <QueryClientProvider client={newQueryClient()}>
        <Harness onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(loaded).toBe(true))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Title'), 'Midterm review')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    return onOpenChange
  }

  test('closes with the answer and lists the event, while the refetch it starts is still out', async () => {
    const onOpenChange = await addEvent()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(
      within(screen.getByRole('list', { name: 'Events', hidden: true })).getByText(
        'Midterm review',
      ),
    ).toBeInTheDocument()
  })

  test('closes even when the connection drops right after the save (the refetch pauses)', async () => {
    onTestFinished(() => onlineManager.setOnline(true))
    const onOpenChange = await addEvent(() => onlineManager.setOnline(false))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })
})

test('a deleted one-off event leaves the course table as its dialog closes, while the refetch is still out', async () => {
  const event: OneOffEvent = {
    id: 'e9',
    program_id: 'p1',
    term_id: null,
    course_id: 'c1',
    type_code: null,
    title: 'Midterm review',
    start_at: '2026-01-14T15:00:00Z',
    end_at: '2026-01-14T16:00:00Z',
    all_day: false,
    start_date: null,
    end_date: null,
    location: null,
    note: null,
    source_kind: null,
    source_ref: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
  let loaded = false
  server.use(
    // The list loads once; every refetch after the delete never answers.
    http.get(`${API}/programs/:id/events`, async () => {
      if (loaded) await new Promise(() => {})
      loaded = true
      return HttpResponse.json({ items: [event] })
    }),
    http.delete(`${API}/events/:id`, () => new HttpResponse(null, { status: 204 })),
  )
  function Harness() {
    const events = useEvents('p1', { course_id: 'c1' })
    return (
      <EventsTable
        events={events.data?.items ?? []}
        types={[]}
        timezone="America/Toronto"
        onEdit={() => {}}
      />
    )
  }
  render(
    <QueryClientProvider client={newQueryClient()}>
      <Harness />
    </QueryClientProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Actions for Midterm review' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete event' }))
  const dialog = await screen.findByRole('alertdialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete event' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  expect(screen.queryByText('Midterm review')).not.toBeInTheDocument()
})
