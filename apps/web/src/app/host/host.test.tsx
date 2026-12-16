import { useQuery } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CircleAlert, School, Timer } from 'lucide-react'
import { http, HttpResponse } from 'msw'
import { act, type ReactElement, useSyncExternalStore } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import template from '@/modules/_template/manifest'
import { FakeEventSource } from '@/test-event-source'
import { API, renderWithRouter, server } from '@/test-utils'
import { SidebarProvider } from '@/ui/sidebar'
import type { Scope, StatusItem, StatusRank } from '../extensions'
import { useRealtime } from '../realtime'
import { ModuleRegistry, useExtensions } from '../registry'
import { Board } from '../board/Board'
import { StatusBar } from './StatusBar'
import { useSeenFailures } from './status-lifecycle'
import { ScopeNav } from './ScopeNav'
import { ScopePage } from './ScopePage'
import { PluginSettingsSections, SettingsSections } from '../settings/SettingsSections'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

// What the host reads besides the module's own data: a default nav, no UI state, default settings.
beforeEach(() => {
  server.use(
    http.get(`${API}/layouts/nav/:kind`, ({ params }) =>
      HttpResponse.json({ scope_type: params.kind, order: [], hidden: [] }),
    ),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/me/settings/plugin.template`, () =>
      HttpResponse.json({
        namespace: 'plugin.template',
        scope_type: 'account',
        scope_id: null,
        values: {},
        sources: {},
        inherited: {},
      }),
    ),
  )
})

const scope: Scope = { kind: 'term', programId: 'p1', termId: 't1' }

const job = {
  id: 'j1',
  kind: 'files.parse',
  status: 'running',
  progress: 40,
  step: 'parsing',
  step_current: 2,
  step_total: 5,
  result: null,
  error_code: null,
  error_params: null,
  attempts: 1,
  max_attempts: 3,
  cancel_requested: false,
  created_at: '2026-01-01T00:00:00Z',
  started_at: '2026-01-01T00:00:01Z',
  finished_at: null,
}

function withTemplate(ui: ReactElement) {
  return renderWithRouter(<ModuleRegistry value={[template]}>{ui}</ModuleRegistry>)
}

test('scope nav lists the pages of the scope with links', async () => {
  withTemplate(<ScopeNav scope={scope} activePageId="template" />)
  const link = await screen.findByRole('link', { name: 'Background tasks' })
  expect(link).toHaveAttribute('href', '/p/p1/t/t1/template')
  expect(link).toHaveAttribute('aria-current', 'page')
})

test('a page renders, follows job progress events, and can cancel a job', async () => {
  let current = job
  let cancelled = false
  let listCalls = 0
  server.use(
    http.get(`${API}/jobs`, () => {
      listCalls += 1
      return HttpResponse.json({ items: [current], next_cursor: null })
    }),
    http.get(`${API}/jobs/j1`, () => HttpResponse.json(current)),
    http.post(`${API}/jobs/j1/cancel`, () => {
      cancelled = true
      return HttpResponse.json({ ...job, cancel_requested: true })
    }),
  )
  function Live() {
    useRealtime()
    return <ScopePage scope={scope} pageId="template" />
  }
  withTemplate(<Live />)

  expect(await screen.findByText('files.parse')).toBeInTheDocument()
  expect(screen.getByRole('progressbar', { name: 'Working… 2/5' })).toHaveAttribute(
    'aria-valuenow',
    '40',
  )

  const progress = { job_id: 'j1', kind: 'files.parse', status: 'running', progress: 60 }
  FakeEventSource.last().emit({
    type: 'core.job.progress',
    data: { ...progress, step: 'parsing', step_current: 3, step_total: 5 },
  })
  expect(await screen.findByRole('progressbar', { name: 'Working… 3/5' })).toBeInTheDocument()
  expect(listCalls).toBe(1) // patched in place, not refetched

  current = { ...job, status: 'succeeded', progress: 100 }
  FakeEventSource.last().emit({
    type: 'core.job.progress',
    data: { ...progress, status: 'succeeded' },
  })
  expect(await screen.findAllByText('Done')).not.toHaveLength(0)

  current = job
  FakeEventSource.last().emit({
    type: 'core.job.progress',
    data: { ...progress, status: 'running' },
  })
  await userEvent.click(await screen.findByRole('button', { name: 'Stop task files.parse' }))
  await waitFor(() => expect(cancelled).toBe(true))
})

test('unknown page ids show the unavailable state', async () => {
  withTemplate(<ScopePage scope={scope} pageId="nope" />)
  expect(await screen.findByText('Page unavailable')).toBeInTheDocument()
})

test('list errors show a retry button', async () => {
  let fail = true
  server.use(
    http.get(`${API}/jobs`, () =>
      fail
        ? HttpResponse.json(
            { error: { code: 'common.unavailable', params: {}, request_id: 'r' } },
            { status: 503 },
          )
        : HttpResponse.json({ items: [], next_cursor: null }),
    ),
  )
  withTemplate(<ScopePage scope={scope} pageId="template" />)
  expect(await screen.findByText('This feature is currently unavailable.')).toBeInTheDocument()
  fail = false
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('No background tasks yet.')).toBeInTheDocument()
})

test('cards render on the grid with their data', async () => {
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 1024, quota_bytes: 52_428_800, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json({
        scope_type: 'term',
        scope_id: 't1',
        customized: false,
        updated_at: null,
        cards: [
          { instance_id: 'c1', card_id: 'template.storage', size: 'm', x: 0, y: 0, settings: {} },
        ],
      }),
    ),
  )
  withTemplate(<Board scope={scope} board="scope" />)
  expect(await screen.findByText('Storage')).toBeInTheDocument()
  expect(await screen.findByTestId('storage-usage')).toHaveTextContent('1 kB of 50 MB used')
})

test('account settings sections render by level and generate their form from the backend', async () => {
  const values = { compact: false }
  server.use(
    http.get(`${API}/me/settings-schemas`, () =>
      HttpResponse.json({
        items: [
          {
            namespace: 'plugin.template',
            levels: ['account'],
            plugin_id: 'template',
            json_schema: {
              type: 'object',
              properties: { compact: { type: 'boolean', default: false } },
            },
          },
        ],
      }),
    ),
    http.get(`${API}/me/settings/plugin.template`, () =>
      HttpResponse.json({
        namespace: 'plugin.template',
        scope_type: 'account',
        scope_id: null,
        values,
        sources: { compact: 'default' },
        inherited: {},
      }),
    ),
  )
  // The template's section belongs to a plugin: it shows on the plugin's page, not in the
  // account navigation.
  withTemplate(<PluginSettingsSections pluginId="template" />)
  expect(await screen.findByRole('switch', { name: 'Compact task list' })).not.toBeChecked()
})

test('plugin sections stay out of the account navigation level listing', async () => {
  withTemplate(<SettingsSections level="account" />)
  await waitFor(() => expect(screen.queryByText('Template settings')).not.toBeInTheDocument())
})

test('the status bar shows running jobs and module items, and hides empty lines', async () => {
  // The second job waits for its provider.
  const waiting = { ...job, id: 'j2', waiting: { reason: 'ai.provider_busy', until: null } }
  server.use(
    http.get(`${API}/jobs`, () => HttpResponse.json({ items: [job, waiting], next_cursor: null })),
  )
  const timer = {
    ...template,
    id: 'timer',
    statusItems: [
      {
        id: 'timer.running',
        order: 1,
        load: async () => () => ({ icon: Timer, label: '12:00 left', to: '/' }),
      },
      { id: 'timer.idle', order: 2, load: async () => () => null },
    ],
  }
  renderWithRouter(
    <ModuleRegistry value={[timer]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  const bar = await screen.findByRole('list', { name: 'In progress' })
  expect(await screen.findByText('1 running, 1 waiting')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '12:00 left' })).toHaveAttribute('href', '/')
  // Lines with nothing to show stay in place, closed (they open with a height transition).
  expect(bar.querySelectorAll('li[data-shown="true"]')).toHaveLength(2)
})

test('a line that changes state shows only its new icon and text', async () => {
  server.use(http.get(`${API}/jobs`, () => HttpResponse.json({ items: [], next_cursor: null })))
  const states: StatusItem[] = [
    { icon: School, label: 'Synced' },
    { icon: School, label: 'Syncing', spin: true },
    { icon: CircleAlert, label: 'Reconnect', tone: 'error' },
    { icon: School, label: 'Synced again' },
  ]
  let index = 0
  const listeners = new Set<() => void>()
  const sync = {
    ...template,
    id: 'sync',
    statusItems: [
      {
        id: 'sync.line',
        order: 1,
        load: async () => () =>
          states[
            useSyncExternalStore(
              (listener) => {
                listeners.add(listener)
                return () => void listeners.delete(listener)
              },
              () => index,
            )
          ] ?? null,
      },
    ],
  }
  renderWithRouter(
    <ModuleRegistry value={[sync]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  await screen.findByText('Synced')
  const line = document.querySelector('[data-status-line="sync.line"]') as HTMLElement
  for (const [i, state] of states.entries()) {
    act(() => {
      index = i
      for (const listener of listeners) listener()
    })
    expect(line).toHaveTextContent(new RegExp(`^${state.label}$`))
    expect(line.querySelectorAll('svg')).toHaveLength(1)
  }
})

test('a line whose code fails to load leaves the others alone and comes back later', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(http.get(`${API}/jobs`, () => HttpResponse.json({ items: [], next_cursor: null })))
  let attempts = 0
  const lines = {
    ...template,
    id: 'lines',
    statusItems: [
      {
        id: 'flaky',
        order: 1,
        load: async () => {
          attempts += 1
          if (attempts === 1) throw new Error('offline')
          return () => ({ icon: School, label: 'Synced' })
        },
      },
      { id: 'timer', order: 2, load: async () => () => ({ icon: Timer, label: '12:00 left' }) },
    ],
  }
  renderWithRouter(
    <ModuleRegistry value={[lines]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  expect(await screen.findByText('12:00 left')).toBeInTheDocument()
  expect(screen.queryByText('Synced')).not.toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(await screen.findByText('Synced')).toBeInTheDocument()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('extension points collect contributions from every module', () => {
  function Probe() {
    return <p>{useExtensions<string>('academics.courseColumns').join(',')}</p>
  }
  const contributor = { ...template, id: 'x', extensions: { 'academics.courseColumns': ['grade'] } }
  render(
    <ModuleRegistry value={[template, contributor]}>
      <Probe />
    </ModuleRegistry>,
  )
  expect(screen.getByText('grade')).toBeInTheDocument()
})

function shownLines(bar: HTMLElement) {
  return [...bar.querySelectorAll<HTMLElement>('li[data-shown="true"]')]
    .sort((x, y) => Number(x.style.order) - Number(y.style.order))
    .map((li) => li.textContent)
}

function renderLines(Panel?: StatusItem['Panel']) {
  server.use(http.get(`${API}/jobs`, () => HttpResponse.json({ items: [], next_cursor: null })))
  const line = (id: string, label: string, rank?: StatusRank, panel?: StatusItem['Panel']) => ({
    id,
    order: 1,
    load: async () => () => ({ icon: Timer, label, rank, Panel: panel }),
  })
  const lines = {
    ...template,
    id: 'lines',
    statusItems: [
      line('a', 'Synced', 'idle', Panel),
      line('b', 'Timer'),
      line('c', '2 to review', 'attention'),
      line('d', 'Reconnect', 'error'),
    ],
  }
  renderWithRouter(
    <ModuleRegistry value={[lines]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  return screen.findByRole('list', { name: 'In progress' })
}

const OVERFLOWED = ['Reconnect', '2 to review', '2 more · Timer, Synced']

test('past three lines the last one names the rest, ranked by what needs the user', async () => {
  const bar = await renderLines()
  await waitFor(() => expect(shownLines(bar)).toEqual(OVERFLOWED))
})

test('a line in the overflow opens its own panel, and the bar moves again once it closes', async () => {
  const user = userEvent.setup()
  const bar = await renderLines(({ onClose }) => (
    <button type="button" onClick={onClose}>
      Done
    </button>
  ))
  await waitFor(() => expect(shownLines(bar)).toEqual(OVERFLOWED))
  await user.click(screen.getByRole('button', { name: /2 more/ }))
  const more = (await screen.findByText('Also in progress')).parentElement as HTMLElement
  await user.click(within(more).getByRole('button', { name: 'Synced' }))
  await waitFor(() => expect(shownLines(bar)).toContain('Synced'))
  // Closed by the panel itself, not by the popover.
  await user.click(await screen.findByRole('button', { name: 'Done' }))
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument(),
  )
  await user.hover(bar)
  await user.unhover(bar)
  await waitFor(() => expect(shownLines(bar)).toEqual(OVERFLOWED))
})

/** A line driven by a test: its hook reads `state()`, re-rendered on `set`. */
function renderDriven(useLine: () => StatusItem | null) {
  server.use(
    http.get(`${API}/jobs`, () => HttpResponse.json({ items: [], next_cursor: null })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({ ok: true })),
  )
  const lines = {
    ...template,
    id: 'driven',
    statusItems: [{ id: 'driven', order: 1, load: async () => useLine }],
  }
  renderWithRouter(
    <ModuleRegistry value={[lines]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  return () => document.querySelector('[data-status-line="driven"]') as HTMLElement
}

function ClosePanel({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" onClick={onClose}>
      Done
    </button>
  )
}

test('a line stays with its panel while the panel is open, and goes once it closes', async () => {
  const user = userEvent.setup()
  let ended = false
  const listeners = new Set<() => void>()
  const line = renderDriven(() => {
    const over = useSyncExternalStore(
      (listener) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      () => ended,
    )
    return over ? null : { icon: School, label: 'Reading', Panel: ClosePanel }
  })
  await user.click(await screen.findByRole('button', { name: 'Reading' }))
  await screen.findByRole('button', { name: 'Done' })
  act(() => {
    ended = true
    for (const listener of listeners) listener()
  })
  expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  expect(line()).toHaveAttribute('data-shown', 'true')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  // The bar holds still while the pointer is over it.
  const bar = screen.getByRole('list', { name: 'In progress' })
  await user.hover(bar)
  await user.unhover(bar)
  await waitFor(() => expect(line()).toHaveAttribute('data-shown', 'false'))
})

test('a line fetches what its panel reads on hover, and the panel opens once it is there', async () => {
  const user = userEvent.setup()
  const queryKey = ['panel-data']
  const fetched = vi.fn<() => void>()
  let arrive: (value: string) => void = () => undefined
  function DataPanel() {
    const data = useQuery({ queryKey, queryFn: () => '', enabled: false }).data
    return <p>{data ? `Loaded ${data}` : 'Empty'}</p>
  }
  renderDriven(() => ({
    icon: School,
    label: 'Reading',
    Panel: DataPanel,
    prefetch: (queryClient) =>
      queryClient.prefetchQuery({
        queryKey,
        queryFn: () => {
          fetched()
          return new Promise<string>((resolve) => (arrive = resolve))
        },
      }),
  }))
  const line = await screen.findByRole('button', { name: 'Reading' })
  await user.hover(line)
  expect(fetched).toHaveBeenCalledTimes(1)
  await user.click(line)
  // Not open while what it reads is on its way.
  expect(screen.queryByText('Empty')).not.toBeInTheDocument()
  act(() => arrive('3 files'))
  expect(await screen.findByText('Loaded 3 files')).toBeInTheDocument()
  expect(fetched).toHaveBeenCalledTimes(1)
})

test('the failures a panel listed count as seen once it closes', async () => {
  const user = userEvent.setup()
  const saved = vi.fn<(key: unknown, body: unknown) => void>()
  const line = renderDriven(() => {
    const seen = useSeenFailures()
    return seen.includes('job-1')
      ? null
      : {
          icon: CircleAlert,
          tone: 'error',
          label: '1 failed',
          Panel: ClosePanel,
          failures: ['job-1'],
        }
  })
  server.use(
    http.put(`${API}/me/ui-state/:key`, async ({ params, request }) => {
      saved(params.key, await request.json())
      return HttpResponse.json({ ok: true })
    }),
  )
  await user.click(await screen.findByRole('button', { name: '1 failed' }))
  // Not on open: the line would change while the user reads it.
  expect(line()).toHaveAttribute('data-shown', 'true')
  await user.click(await screen.findByRole('button', { name: 'Done' }))
  // The bar holds still while the pointer is over it.
  const bar = screen.getByRole('list', { name: 'In progress' })
  await user.hover(bar)
  await user.unhover(bar)
  await waitFor(() => expect(line()).toHaveAttribute('data-shown', 'false'))
  await waitFor(() =>
    expect(saved).toHaveBeenCalledWith('layout.status_seen_failures', expect.anything()),
  )
  expect(JSON.stringify(saved.mock.calls[0]?.[1])).toContain('job-1')
})

test('a file dragged onto a page that takes it shows where it goes, and the drop hands it over', async () => {
  server.use(http.get(`${API}/jobs`, () => HttpResponse.json({ items: [], next_cursor: null })))
  const onDrop = vi.fn<(scope: Scope, files: File[]) => void>()
  const withDrop = {
    ...template,
    fileDrops: [
      {
        id: 'notes',
        pages: ['term/template'],
        accept: { 'text/plain': ['.txt'] },
        label: () => 'Drop to import notes',
        onDrop,
      },
    ],
  }
  renderWithRouter(
    <ModuleRegistry value={[withDrop]}>
      <ScopePage scope={scope} pageId="template" />
    </ModuleRegistry>,
  )
  expect(await screen.findByText('No background tasks yet.')).toBeInTheDocument()
  const file = new File(['hi'], 'notes.txt', { type: 'text/plain' })
  const items = [{ kind: 'file', type: 'text/plain' }]
  // Outside the page's area (the sidebar, a dialog) is not the page's drop zone.
  fireEvent.dragEnter(document.body, { dataTransfer: { types: ['Files'], items } })
  expect(screen.queryByText('Drop to import notes')).not.toBeInTheDocument()

  const page = screen.getByText('No background tasks yet.')
  fireEvent.dragEnter(page, { dataTransfer: { types: ['Files'], items } })
  expect(await screen.findByText('Drop to import notes')).toBeInTheDocument()
  // Moving over the page's own elements keeps the overlay.
  fireEvent.dragEnter(page.parentElement!, { dataTransfer: { types: ['Files'], items } })
  fireEvent.dragLeave(page, { dataTransfer: { types: ['Files'], items } })
  expect(screen.getByText('Drop to import notes')).toBeInTheDocument()

  fireEvent.drop(page, { dataTransfer: { types: ['Files'], items, files: [file] } })
  expect(onDrop).toHaveBeenCalledWith(scope, [file])
  expect(screen.queryByText('Drop to import notes')).not.toBeInTheDocument()
})
