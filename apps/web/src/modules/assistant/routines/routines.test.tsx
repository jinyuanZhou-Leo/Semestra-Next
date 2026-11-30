import type { RoutineOut, RoutineRunOut } from '@semestra/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, renderWithRouter, server } from '@/test-utils'
import { SidebarProvider } from '@/ui/sidebar'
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
    enabled: true,
    next_run_at: '2026-12-01T13:00:00Z',
    last_run: null,
    unread: 0,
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
    session_id: 's1',
    unread: false,
    summary: 'Two classes and a quiz today.',
    ...overrides,
  }
}

function serve(items: RoutineOut[], runs: RoutineRunOut[] = []) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const record = async (request: Request) => {
    const url = new URL(request.url)
    const body = request.method === 'GET' ? null : await request.json().catch(() => null)
    calls.push({ method: request.method, path: url.pathname.replace(/^.*\/agent/, '/agent'), body })
    return body as Record<string, unknown> | null
  }
  server.use(
    http.get(`${API}/agent/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/skills`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/routines`, () => HttpResponse.json({ items })),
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
    http.post(`${API}/agent/routines/:id\\:run`, async ({ request }) => {
      await record(request)
      // The run has its conversation by the time the runs are read again.
      runs.unshift(run({ id: 'u9', manual: true, status: 'running', session_id: 's9' }))
      return HttpResponse.json({ run_id: 'u9' })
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
  const calls = serve([routine()])
  show()
  expect(await screen.findByText('Morning plan')).toBeInTheDocument()
  expect(screen.getByText(/^Every weekday at 8:00 AM · Next Dec 1 8:00 AM$/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('switch', { name: 'Run Morning plan on schedule' }))
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: 'PATCH',
      path: '/agent/routines/r1',
      body: { enabled: false },
    }),
  )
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
      run({ unread: true }),
    ],
  )
  const navigate = show('r1')
  expect(await screen.findByText('Plan my day')).toBeInTheDocument()
  expect(screen.getByText('Two classes and a quiz today.')).toBeInTheDocument()
  expect(screen.getByText('New result')).toBeInTheDocument()
  expect(screen.getByText('Did not run: the previous run had not finished')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Nov 30 8:00 AM' }))
  expect(navigate.session).toHaveBeenCalledWith('s1')

  // Run now opens the run's conversation once it has one.
  await userEvent.click(screen.getByRole('button', { name: 'Run now' }))
  await waitFor(() => expect(navigate.session).toHaveBeenLastCalledWith('s9'))
  expect(calls).toContainEqual({ method: 'POST', path: '/agent/routines/r1:run', body: null })
})
