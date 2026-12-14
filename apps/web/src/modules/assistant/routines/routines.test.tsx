import type { PresetOut, RoutineOut, RoutineRunOut } from '@semestra/api-client'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, newQueryClient, renderWithRouter, server } from '@/test-utils'
import { SidebarProvider } from '@/ui/sidebar'
import { Toaster } from '@/ui/sonner'
import { loadRoutine } from './queries'
import { RoutinesPage } from './RoutinesPage'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const NOW = '2026-11-30T12:00:00Z'

function routine(overrides: Partial<RoutineOut> = {}): RoutineOut {
  return {
    id: 'r1',
    program_id: 'p1',
    title: 'Morning plan',
    prompt: 'Plan my day',
    references: [],
    schedule: {
      kind: 'weekly',
      time: '08:00',
      date: null,
      weekdays: ['mo', 'tu', 'we', 'th', 'fr'],
      day: null,
    },
    event: null,
    preset: null,
    permission: 'draft',
    enabled: true,
    next_run_at: '2026-12-01T13:00:00Z',
    last_run: null,
    unread: 0,
    conversations: 0,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  }
}

function run(overrides: Partial<RoutineRunOut> = {}): RoutineRunOut {
  return {
    id: 'u1',
    routine_id: 'r1',
    scheduled_for: '2026-11-30T13:00:00Z',
    manual: false,
    status: 'done',
    reason: null,
    skipped: [],
    session_id: 's1',
    unread: false,
    summary: 'Two classes and a quiz today.',
    trigger: null,
    ...overrides,
  }
}

const PRESETS: PresetOut[] = [
  {
    id: 'announcement_changes',
    title: 'Date changes in announcements',
    description: 'Lines up changed dates for you to review.',
    prompt: '/Use the LMS Read these new announcements for changed dates.',
    references: [{ kind: 'skill', id: 'use-lms', label: 'Use the LMS' }],
    schedule: null,
    event: { kind: 'announcement', course_ids: null, inbox: false, lead: null },
    permission: 'draft',
  },
  {
    id: 'daily_plan',
    title: 'Daily plan',
    description: "Today's classes and what to do first.",
    prompt: 'Plan my day.',
    references: [],
    permission: 'read',
    schedule: {
      kind: 'weekly',
      time: '08:00',
      date: null,
      weekdays: ['mo', 'tu', 'we', 'th', 'fr'],
      day: null,
    },
    event: null,
  },
]

const SKILLS = [
  {
    name: 'use-lms',
    title: { en: 'Use the LMS', 'zh-CN': '使用 LMS' },
    command: '/lms',
    description: 'Read the learning platform',
    module: 'lms',
  },
]

function serve(items: RoutineOut[], runs: RoutineRunOut[] = [], elsewhereOn = 0) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const record = async (request: Request) => {
    const url = new URL(request.url)
    const body = request.method === 'GET' ? null : await request.json().catch(() => null)
    calls.push({ method: request.method, path: url.pathname.replace(/^.*\/agent/, '/agent'), body })
    return body as Record<string, unknown> | null
  }
  server.use(
    http.get(`${API}/agent/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/skills`, () => HttpResponse.json({ items: SKILLS })),
    http.get(`${API}/programs/p1/file-names`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/routines`, () =>
      HttpResponse.json({
        items,
        enabled_count: items.filter((r) => r.enabled).length + elsewhereOn,
        enabled_limit: 10,
        enabled_elsewhere: elsewhereOn,
      }),
    ),
    http.get(`${API}/agent/routine-presets`, () => HttpResponse.json({ items: PRESETS })),
    http.get(`${API}/agent/routines/:id`, ({ params }) => {
      const found = items.find((r) => r.id === params.id)
      return found
        ? HttpResponse.json(found)
        : HttpResponse.json(
            { error: { code: 'common.not_found', params: {}, request_id: 'r' } },
            { status: 404 },
          )
    }),
    http.get(`${API}/agent/routines/:id/runs`, () => HttpResponse.json({ items: runs })),
    http.post(`${API}/agent/routines`, async ({ request }) => {
      const body = await record(request)
      return HttpResponse.json(routine({ id: 'r2', ...(body as Partial<RoutineOut>) }))
    }),
    http.patch(`${API}/agent/routines/:id`, async ({ request, params }) => {
      const body = await record(request)
      const found = items.find((r) => r.id === params.id)!
      return HttpResponse.json({ ...found, ...body })
    }),
    http.delete(`${API}/agent/routines/:id`, async ({ request }) => {
      await record(request)
      return HttpResponse.json({ deleted: true })
    }),
    http.post(`${API}/agent/routines/:id\\:run`, async ({ request }) => {
      await record(request)
      // The run has its conversation by the time the runs are read again.
      runs.unshift(run({ id: 'u9', manual: true, status: 'running', session_id: 's9' }))
      return HttpResponse.json({ run_id: 'u9' })
    }),
    http.post(`${API}/agent/routine-runs/:id\\:again`, async ({ request }) => {
      await record(request)
      runs.unshift(run({ id: 'u8', manual: true, status: 'running', session_id: 's8' }))
      return HttpResponse.json({ run_id: 'u8' })
    }),
    ...academicsHandlers(defaultWorld()),
  )
  return calls
}

function show(routineId: string | null = null) {
  const navigate = {
    session: vi.fn<(id: string | null) => void>(),
    routine: vi.fn<(id: string | null) => void>(),
  }
  renderWithRouter(
    <SidebarProvider>
      <RoutinesPage programId="p1" routineId={routineId} navigate={navigate} />
      <Toaster />
    </SidebarProvider>,
    undefined,
    { path: '/p/$programId/assistant/routines', at: '/p/p1/assistant/routines' },
  )
  return navigate
}

test('with no routines the page offers to create one', async () => {
  serve([])
  show()
  expect(await screen.findByText('No routines yet')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'New routine' }))
  expect(await screen.findByRole('dialog', { name: 'New routine' })).toBeInTheDocument()
})

test('the list shows when each routine runs and turns one off', async () => {
  const calls = serve([
    routine(),
    routine({
      id: 'r3',
      title: 'Clean up',
      permission: 'all',
      schedule: { kind: 'daily', time: '22:00', date: null, weekdays: [], day: null },
    }),
  ])
  show()
  expect(await screen.findByText('Morning plan')).toBeInTheDocument()
  // Only a routine that may delete is marked in the list.
  expect(screen.getAllByLabelText('Full access')).toHaveLength(1)
  expect(
    screen.getByText(/^Every weekday at 8:00 AM · Next Tue, Dec 1 8:00 AM$/),
  ).toBeInTheDocument()
  await userEvent.click(screen.getByRole('switch', { name: 'Enable Morning plan' }))
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: 'PATCH',
      path: '/agent/routines/r1',
      body: { enabled: false },
    }),
  )
})

test("the list says how many are on, as all Programs' when some are in other ones", async () => {
  serve([routine()], [], 6)
  show()
  expect(await screen.findByText('7/10 on across all Programs')).toBeInTheDocument()
})

test('the list says how many are on in short when all of them are in this Program', async () => {
  serve([routine(), routine({ id: 'r2', title: 'Other' })])
  show()
  expect(await screen.findByText('2/10 on')).toBeInTheDocument()
})

test('at the limit a new routine is made turned off, and one that is off cannot be turned on', async () => {
  const calls = serve([routine({ id: 'r3', title: 'Old', enabled: false })], [], 10)
  show()
  expect(await screen.findByRole('switch', { name: 'Enable Old' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await userEvent.click(screen.getByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  expect(
    within(dialog).getByText(/10 of 10 are on, so this one is created turned off/),
  ).toBeVisible()
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Weekly')
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Prompt' }), 'Review')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  // Whether it is made on is the server's to decide (off at the limit), as for Sem.
  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: '/agent/routines',
        body: expect.objectContaining({ title: 'Weekly' }),
      }),
    ),
  )
  const sent = calls.find((c) => c.method === 'POST' && c.path === '/agent/routines')
  expect(sent?.body).not.toHaveProperty('enabled')
})

test('deleting a routine says its run conversations move to Archived', async () => {
  const calls = serve([routine({ conversations: 3 }), routine({ id: 'r3', title: 'Clean up' })])
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'Actions for Morning plan' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('Its 3 run conversations will move to Archived.')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() =>
    expect(calls).toContainEqual({ method: 'DELETE', path: '/agent/routines/r1', body: null }),
  )
  // A routine that has not run has nothing to say about it.
  await userEvent.click(screen.getByRole('button', { name: 'Actions for Clean up' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  expect(await screen.findByRole('alertdialog')).not.toHaveTextContent(/archived/i)
})

test('turning on a once routine whose time has passed says so and offers to edit it', async () => {
  serve([
    routine({
      enabled: false,
      next_run_at: null,
      schedule: { kind: 'once', time: '08:00', date: '2026-11-29', weekdays: [], day: null },
    }),
  ])
  server.use(
    http.patch(`${API}/agent/routines/:id`, () =>
      HttpResponse.json(
        {
          error: {
            code: 'common.validation',
            params: { errors: [{ code: 'routine_time_passed' }] },
            request_id: 'r',
          },
        },
        { status: 422 },
      ),
    ),
  )
  show()
  await userEvent.click(await screen.findByRole('switch', { name: 'Enable Morning plan' }))
  expect(
    await screen.findByText("This routine's time has passed. Choose a new time to turn it on."),
  ).toBeInTheDocument()
  // A toast's own button (sonner's pointer handling is not in jsdom).
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(await screen.findByRole('dialog', { name: 'Edit routine' })).toBeInTheDocument()
})

test('a new weekly routine is created with the days and time chosen', async () => {
  const calls = serve([routine()])
  const navigate = show()
  await userEvent.click(await screen.findByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Weekly review')
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Prompt' }), 'Review my week')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Weekly' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(navigate.routine).toHaveBeenCalledWith('r2'))
  expect(calls).toContainEqual({
    method: 'POST',
    path: '/agent/routines',
    body: expect.objectContaining({
      program_id: 'p1',
      title: 'Weekly review',
      prompt: 'Review my week',
      schedule: {
        kind: 'weekly',
        time: '08:00',
        date: null,
        weekdays: ['mo', 'tu', 'we', 'th', 'fr'],
        day: null,
      },
    }),
  })
})

test('full access is taken only once confirmed, and a new routine is created with it', async () => {
  const calls = serve([routine()])
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Clean up')
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Prompt' }), 'Tidy my to-dos')
  const permission = within(dialog).getByRole('combobox', { name: 'Permissions' })
  expect(permission).toHaveTextContent('Create drafts')

  await userEvent.click(permission)
  await userEvent.click(await screen.findByRole('option', { name: /Full access/ }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Give this routine full access?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(permission).toHaveTextContent('Create drafts'))

  await userEvent.click(permission)
  await userEvent.click(await screen.findByRole('option', { name: /Full access/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Allow full access' }))
  await waitFor(() => expect(permission).toHaveTextContent('Full access'))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/agent/routines',
      body: expect.objectContaining({ title: 'Clean up', permission: 'all' }),
    }),
  )
})

test('a new routine can be created without a name, and the server names it', async () => {
  const calls = serve([routine()])
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Prompt' }), 'Tidy my to-dos')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
  const body = calls.find((c) => c.method === 'POST')?.body as Record<string, unknown>
  expect(body.prompt).toBe('Tidy my to-dos')
  expect(body).not.toHaveProperty('title')
  expect(within(dialog).queryByText('Required')).not.toBeInTheDocument()
})

test('a routine shows its runs, a skipped run says why, and Run now opens the new run', async () => {
  const calls = serve(
    [routine()],
    [
      run({
        id: 'u2',
        status: 'skipped',
        reason: 'agent.routine_running',
        session_id: null,
        summary: '',
      }),
      run({ unread: true, skipped: ['tasks.item.delete'] }),
      // Stopped at the time limit after Sem had answered part of it.
      run({
        id: 'u4',
        scheduled_for: '2026-11-27T13:00:00Z',
        status: 'failed',
        reason: 'agent.routine_time_limit',
        session_id: 's4',
        summary: 'Half of a plan',
      }),
    ],
  )
  const navigate = show('r1')
  expect(await screen.findByText('Plan my day')).toBeInTheDocument()
  // What it may do is on its page.
  expect(screen.getByText('Create drafts')).toBeInTheDocument()
  expect(screen.getByText('Two classes and a quiz today.')).toBeInTheDocument()
  expect(screen.getByText('New result')).toBeInTheDocument()
  expect(screen.getByText('Did not run: the previous run had not finished')).toBeInTheDocument()
  // What the routine's permission did not allow is listed with the run.
  expect(screen.getByText('Not allowed: Delete a task')).toBeInTheDocument()
  // A failed run says why, whatever Sem had answered; the answer is in its conversation.
  expect(screen.getByText('Did not finish: it ran for the one-hour maximum')).toBeInTheDocument()
  expect(screen.queryByText('Half of a plan')).not.toBeInTheDocument()
  // Each run is told by its day of the week too.
  expect(screen.getByRole('button', { name: 'Fri, Nov 27 8:00 AM' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Mon, Nov 30 8:00 AM' }))
  expect(navigate.session).toHaveBeenCalledWith('s1')

  // Run now opens the run's conversation once it has one.
  await userEvent.click(screen.getByRole('button', { name: 'Run now' }))
  await waitFor(() => expect(navigate.session).toHaveBeenLastCalledWith('s9'))
  expect(calls).toContainEqual({ method: 'POST', path: '/agent/routines/r1:run', body: null })
})

test('a routine on an event is created for the courses chosen', async () => {
  const calls = serve([routine()])
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Grades')
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Prompt' }), 'Explain it')
  await userEvent.click(within(dialog).getByRole('button', { name: 'On an event' }))
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'Event' }))
  await userEvent.click(await screen.findByRole('option', { name: /New grade or feedback/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Courses' }))
  await userEvent.click(await screen.findByRole('option', { name: 'MAT188H1' }))
  expect(within(dialog).getByRole('button', { name: 'Courses' })).toHaveTextContent('MAT188H1')
  await userEvent.keyboard('{Escape}')
  // Switching to times and back keeps what was chosen.
  await userEvent.click(within(dialog).getByRole('button', { name: 'On a schedule' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'On an event' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/agent/routines',
      body: expect.objectContaining({
        title: 'Grades',
        schedule: null,
        event: { kind: 'grade', course_ids: ['c2'], inbox: false, lead: null },
      }),
    }),
  )
})

test('a preset opens the new routine filled in, and one already added is not offered again', async () => {
  const calls = serve([routine({ preset: 'daily_plan' })])
  show()
  const card = await screen.findByRole('button', { name: /Date changes in announcements/ })
  expect(screen.queryByRole('button', { name: /Daily plan/ })).not.toBeInTheDocument()
  expect(card).toHaveTextContent('Lines up changed dates for you to review.')
  expect(card).toHaveTextContent('New announcement')
  await userEvent.click(card)
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue(
    'Date changes in announcements',
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/agent/routines',
      body: expect.objectContaining({
        preset: 'announcement_changes',
        prompt: '/Use the LMS Read these new announcements for changed dates.',
        references: [{ kind: 'skill', id: 'use-lms', label: 'Use the LMS' }],
        event: { kind: 'announcement', course_ids: null, inbox: false, lead: null },
      }),
    }),
  )
})

test('with every preset added there is no presets section', async () => {
  serve([
    routine({ preset: 'daily_plan' }),
    routine({ id: 'r3', title: 'Dates', preset: 'announcement_changes' }),
  ])
  show()
  await screen.findByText('Dates')
  expect(screen.queryByText('Presets')).not.toBeInTheDocument()
})

test('a routine on an event has no Run now: it runs when the event happens', async () => {
  const event = { kind: 'announcement' as const, course_ids: null, inbox: false, lead: null }
  serve([routine({ schedule: null, event, next_run_at: null })])
  show('r1')
  expect(await screen.findByText(/New announcement in any course/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument()
})

test('on a routine at the limit the enable switch is off from the first render', async () => {
  serve([routine({ id: 'r3', title: 'Old', enabled: false })], [], 10)
  const queryClient = newQueryClient()
  // What the route's loader reads before the page shows.
  await loadRoutine(queryClient, 'p1', 'r3')
  renderWithRouter(
    <SidebarProvider>
      <RoutinesPage
        programId="p1"
        routineId="r3"
        navigate={{
          session: vi.fn<(id: string | null) => void>(),
          routine: vi.fn<(id: string | null) => void>(),
        }}
      />
    </SidebarProvider>,
    queryClient,
    { path: '/p/$programId/assistant/routines', at: '/p/p1/assistant/routines' },
  )
  // The first time the switch is there, it already says it cannot be turned on.
  expect(await screen.findByRole('switch', { name: 'Enable Old' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('a saved routine can be given an empty name, and the server names it from the prompt', async () => {
  const calls = serve([routine()])
  show('r1')
  // A toast of an earlier test can have an Edit of its own: this one is in the routine's header.
  const header = (await screen.findByRole('heading', { level: 2, name: 'Morning plan' }))
    .parentElement!
  await userEvent.click(within(header.parentElement!).getByRole('button', { name: 'Edit' }))
  const dialog = await screen.findByRole('dialog', { name: 'Edit routine' })
  const name = within(dialog).getByRole('textbox', { name: 'Name' })
  expect(name).toHaveAttribute('placeholder', 'Leave empty to use the start of the prompt')
  await userEvent.clear(name)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
  expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ title: '' })
  expect(within(dialog).queryByText('Required')).not.toBeInTheDocument()
})

test('a run on events says what it ran on, and one with nothing new can run again', async () => {
  const item = (title: string) => ({
    event: 'announcement',
    course_id: 'c1',
    course: 'APS105H1',
    ref: `announcement:${title}`,
    title,
    url: '/p/p1/c/c1',
    at: NOW,
  })
  const event = { kind: 'announcement' as const, course_ids: null, inbox: false, lead: null }
  const calls = serve(
    [routine({ schedule: null, event, next_run_at: null })],
    [run({ id: 'u3', status: 'quiet', summary: '', trigger: [item('Lab moved'), item('Quiz')] })],
  )
  const navigate = show('r1')
  expect(await screen.findByText('New announcement in any course')).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Mon, Nov 30 8:00 AM · New announcement · 2' }),
  ).toBeInTheDocument()
  expect(screen.getByText('Nothing new · APS105H1: Lab moved · APS105H1: Quiz')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Run again' }))
  await waitFor(() => expect(navigate.session).toHaveBeenLastCalledWith('s8'))
  expect(calls).toContainEqual({ method: 'POST', path: '/agent/routine-runs/u3:again', body: null })
})

test('with no model connected, a run on events says why it cannot run again', async () => {
  const item = {
    event: 'announcement',
    course_id: 'c1',
    course: 'APS105H1',
    ref: 'announcement:Quiz',
    title: 'Quiz',
    url: '/p/p1/c/c1',
    at: NOW,
  }
  const event = { kind: 'announcement' as const, course_ids: null, inbox: false, lead: null }
  serve(
    [routine({ schedule: null, event, next_run_at: null })],
    [run({ id: 'u3', status: 'quiet', summary: '', trigger: [item] })],
  )
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [{ purpose: 'chat', available: false, reason: 'no_provider' }],
        usage_limit: { monthly_limit_usd: null, spent_usd: 0, reached: false, resets_on: null },
      }),
    ),
  )
  show('r1')
  expect(await screen.findByText(/Run again is unavailable/)).toHaveTextContent(
    'Available once a model provider is connected',
  )
  expect(screen.getByRole('button', { name: 'Run again' })).toBeDisabled()
})

test('the prompt takes skills with / and courses with @, and the routine keeps them', async () => {
  const calls = serve([routine()])
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'New' }))
  const dialog = await screen.findByRole('dialog', { name: 'New routine' })
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Announcements')
  const prompt = within(dialog).getByRole('textbox', { name: 'Prompt' })
  await userEvent.type(prompt, 'Check /')
  // Placed along the input, though the dialog's input has no input group around it.
  expect(await screen.findByRole('option', { name: /Use the LMS/ })).toBeVisible()
  await userEvent.click(await screen.findByRole('option', { name: /Use the LMS/ }))
  await userEvent.type(prompt, 'for @MAT')
  await userEvent.click(await screen.findByRole('option', { name: /MAT188H1/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/agent/routines',
      body: expect.objectContaining({
        references: [
          { kind: 'skill', id: 'use-lms', label: 'Use the LMS' },
          expect.objectContaining({ kind: 'course', label: 'MAT188H1' }),
        ],
      }),
    }),
  )
})

test('a failed run with any other error shows the error as its own sentence', async () => {
  serve(
    [routine()],
    [run({ status: 'failed', reason: 'ai.provider_unreachable', session_id: null, summary: '' })],
  )
  show('r1')
  expect(
    await screen.findByText("Did not finish. Couldn't connect to the AI provider."),
  ).toBeInTheDocument()
})

test('a skill no longer available fails the run, and the routine is not saved with it', async () => {
  const gone = { kind: 'skill' as const, id: 'gone', label: 'Gone' }
  const calls = serve(
    [routine({ prompt: '/Gone Plan my day', references: [gone] })],
    [run({ status: 'failed', reason: 'agent.skill_unavailable', session_id: null, summary: '' })],
  )
  show('r1')
  expect(
    await screen.findByText(
      'Did not finish: a skill in its prompt is no longer available; edit the routine to remove it',
    ),
  ).toBeInTheDocument()
  // The conversations' list has an Edit of its own: this one is in the routine's header.
  const header = screen.getByRole('heading', { level: 2, name: 'Morning plan' }).parentElement!
  await userEvent.click(within(header.parentElement!).getByRole('button', { name: 'Edit' }))
  const dialog = await screen.findByRole('dialog', { name: 'Edit routine' })
  expect(
    await within(dialog).findByText('/Gone is no longer available. Remove it from the prompt.'),
  ).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(calls.filter((c) => c.method === 'PATCH')).toEqual([])
})

test('a server error on a routine is not reported as the routine being gone, and can be retried', async () => {
  serve([routine()])
  let failing = true
  server.use(
    http.get(`${API}/agent/routines/r1`, () =>
      failing
        ? HttpResponse.json(
            { error: { code: 'unknown', params: {}, request_id: 'r' } },
            { status: 500 },
          )
        : HttpResponse.json(routine()),
    ),
  )
  show('r1')
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  expect(screen.queryByText('This routine no longer exists')).not.toBeInTheDocument()
  failing = false
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('heading', { name: 'Morning plan' })).toBeInTheDocument()
})

test('rows of the routine and run lists are tinted edge to edge inside a clipping frame', async () => {
  serve([routine()], [run()])
  show('r1')
  const runRow = (await screen.findByRole('button', { name: 'Mon, Nov 30 8:00 AM' })).closest(
    '[data-slot=item]',
  )
  expect(runRow).toHaveClass('rounded-none', 'hover:bg-muted/50')
  expect(runRow?.closest('[data-slot=item-group]')).toHaveClass('overflow-hidden')
})
