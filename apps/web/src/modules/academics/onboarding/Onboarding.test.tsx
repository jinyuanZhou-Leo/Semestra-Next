import type { Program } from '@semestra/api-client'
import { academicsProgramListQueryKey } from '@semestra/api-client/react-query'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FileText } from 'lucide-react'
import { http, HttpResponse } from 'msw'
import { Suspense } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PHONE_QUERY } from '@/app/device'
import { defineModule, type ModuleManifest } from '@/app/extensions'
import { ModuleRegistry, builtInModules } from '@/app/registry'
import auth from '@/modules/auth/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { FakeEventSource } from '@/test-event-source'
import { API, apiError, newQueryClient, renderWithRouter, server, user } from '@/test-utils'
import academics from '../manifest'
import { type World, academicsHandlers, defaultWorld, program } from '../test-data'
import {
  ONBOARDING_STEPS,
  type OnboardingStep,
  PROGRAM_SETUP_FIELDS,
  type ProgramSetupField,
  TERM_WIZARD_IMPORT_SOURCES,
  type TermWizardImportSource,
} from '../types'
import { StepFrame, SummaryIcon, SummaryRow } from './StepFrame'

const toastError = vi.hoisted(() => vi.fn<(message: string) => void>())
vi.mock('sonner', async (original) => {
  const { toast, ...rest } = await original<typeof import('sonner')>()
  return { ...rest, toast: Object.assign(toast, { error: toastError }) }
})

/** A step of another module, set up or not. */
const tools: OnboardingStep = {
  id: 'tools',
  order: 100,
  icon: FileText,
  title: () => 'Connect tools',
  description: () => 'Tools',
  component: ({ nav }) => <StepFrame nav={nav}>Tools to connect</StepFrame>,
  summary: ({ onOpen }) => (
    <SummaryRow
      media={<SummaryIcon icon={FileText} />}
      title="Connect tools"
      done={false}
      onOpen={onOpen}
    />
  ),
}

let applied: unknown[]
let failApply: boolean
const scale: ProgramSetupField = {
  id: 'scale',
  order: 0,
  component: ({ value, onChange }) => (
    <button type="button" onClick={() => onChange('letters')}>
      Scale: {String(value ?? 'percent')}
    </button>
  ),
  apply: async (_, value) => {
    if (failApply) throw new Error('500')
    applied.push(value)
  },
}

const others = (extensions: ModuleManifest['extensions']) =>
  defineModule({
    id: 'others',
    kind: 'core',
    name: () => 'Others',
    description: () => 'Others',
    icon: FileText,
    extensions,
  })

let world: World
let created: unknown[]
let updated: unknown[]
beforeEach(() => {
  toastError.mockClear()
  world = { ...defaultWorld(), programs: [], terms: [], courses: [] }
  created = []
  updated = []
  applied = []
  failApply = false
  const boards = http.get(`${API}/layouts/boards/:kind/:id`, () =>
    HttpResponse.json({
      scope_type: 'program',
      scope_id: 'p1',
      customized: false,
      updated_at: null,
      cards: [],
    }),
  )
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.get(`${API}/account/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/account/tokens`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    boards,
    http.post(`${API}/programs`, async ({ request }) => {
      const body = (await request.json()) as Partial<Program>
      created.push(body)
      world.programs.push(program({ name: body.name, institution: body.institution }))
      return HttpResponse.json(world.programs.at(-1))
    }),
    http.patch(`${API}/programs/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Partial<Program>
      updated.push({ id: params.id, ...body })
      Object.assign(
        world.programs.find((p) => p.id === params.id)!,
        body,
      )
      return HttpResponse.json(world.programs.find((p) => p.id === params.id))
    }),
    ...academicsHandlers(world),
  )
})
afterEach(() => vi.unstubAllGlobals())

function mount(path: string, extensions: ModuleManifest['extensions'] = {}) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const view = render(
    <ModuleRegistry value={[auth, settings, academics, others(extensions)]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  return { router, queryClient, ...view }
}

const heading = (name: string) => screen.findByRole('heading', { name, level: 1 })
const press = async (name: string) =>
  userEvent.click(await screen.findByRole('button', { name, exact: true } as { name: string }))

/** The first term's step, once it has read that there is none. */
async function termForm() {
  await heading('First term')
  await screen.findByLabelText('Name')
}

/** From the first step to the Program's, filled in. */
async function fillProgram() {
  await heading('Welcome to Semestra')
  await press('Continue')
  await heading('Program')
  await userEvent.type(screen.getByLabelText('Name'), 'Physics')
}

/** An account whose onboarding made p1 and is at `step`. */
function underWay(step: string) {
  world.programs = [program()]
  world.uiState['onboarding.program_id'] = 'p1'
  world.uiState['onboarding.progress'] = { step }
}

test('closing the tab after the Program carries on where it was, until it is finished', async () => {
  const first = mount('/onboarding', { [ONBOARDING_STEPS]: [tools] })
  await fillProgram()
  await press('Continue')
  await heading('Connect tools')
  await waitFor(() =>
    expect(world.uiState).toMatchObject({
      'onboarding.program_id': 'p1',
      'onboarding.progress': { step: 'tools' },
    }),
  )
  first.unmount()

  const { router } = mount('/', { [ONBOARDING_STEPS]: [tools] })
  await heading('Connect tools')
  expect(router.state.location.pathname).toBe('/onboarding')
  await press('Skip')
  await termForm()
  await press('Add later')
  await heading("You're all set")
  await press('Get started')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
  await waitFor(() =>
    expect(world.uiState).toMatchObject({
      'onboarding.program_id': null,
      'onboarding.progress': null,
      'onboarding.tour_done': false,
    }),
  )
})

test('an account that finished it is not sent back, and cannot open it again', async () => {
  world.programs = [program()]
  const { router } = mount('/onboarding')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
})

test('what was typed for the Program is kept when going back before saving it', async () => {
  mount('/onboarding')
  await fillProgram()
  await press('Back')
  await heading('Welcome to Semestra')
  await press('Continue')
  await heading('Program')
  expect(screen.getByLabelText('Name')).toHaveValue('Physics')
  expect(created).toEqual([])
})

test('coming back to the Program edits it; a setup field that fails to save is said and tried again', async () => {
  underWay('program')
  world.uiState['onboarding.progress'] = {
    step: 'program',
    appliedSetup: { scale: 'percent' },
  }
  mount('/onboarding', { [PROGRAM_SETUP_FIELDS]: [scale], [ONBOARDING_STEPS]: [tools] })
  await heading('Program')
  await press('Scale: percent')
  failApply = true
  await press('Continue')
  await waitFor(() => expect(toastError).toHaveBeenCalledOnce())
  expect(await heading('Program')).toBeInTheDocument()

  failApply = false
  await press('Continue')
  await heading('Connect tools')
  expect(applied).toEqual(['letters'])
  expect(created).toEqual([])
})

test("the Program step takes another tab's Program instead of making a second one", async () => {
  mount('/onboarding', { [ONBOARDING_STEPS]: [tools] })
  await fillProgram()
  // Another tab gets past this step first.
  world.programs = [program({ name: 'From the other tab' })]
  world.uiState['onboarding.program_id'] = 'p1'
  await press('Continue')
  await heading('Connect tools')
  expect(created).toEqual([])
  expect(updated).toEqual([expect.objectContaining({ id: 'p1', name: 'Physics' })])
})

test('the Program step leaves when the account was set up somewhere else meanwhile', async () => {
  const { router } = mount('/onboarding')
  await fillProgram()
  world.programs = [program({ name: 'Finished on another computer' })]
  await press('Continue')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
  expect(created).toEqual([])
  expect(updated).toEqual([])
})

test('a backup restored from the first step ends onboarding when the settings close', async () => {
  const { router, queryClient } = mount('/onboarding')
  await heading('Welcome to Semestra')
  await press('Have a backup? Restore from it')
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ settings: 'account/data' }),
  )
  // The restore brings a Program; the settings stay until the user has read its result.
  world.programs = [program({ name: 'From the backup' })]
  await act(() => queryClient.refetchQueries({ queryKey: academicsProgramListQueryKey() }))
  expect(router.state.location.pathname).toBe('/onboarding')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
})

// The desktop app restores in the settings' own window, and a browser may close the dialog while
// the import runs: this page never navigates, it only hears that the account changed.
test('a backup restored somewhere else ends onboarding with nothing to click', async () => {
  const { router } = mount('/onboarding')
  await heading('Welcome to Semestra')
  world.programs = [program({ name: 'From the backup' })]
  act(() => FakeEventSource.last().emit({ type: 'core.resync', data: {} }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
})

test("another tab's first run does not take this one out of onboarding", async () => {
  const { router } = mount('/onboarding')
  await heading('Welcome to Semestra')
  world.programs = [program()]
  world.uiState['onboarding.program_id'] = 'p1'
  act(() => FakeEventSource.last().emit({ type: 'core.resync', data: {} }))
  // Its Program is this run's too now, so a backup is no longer offered.
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /backup/ })).not.toBeInTheDocument(),
  )
  expect(router.state.location.pathname).toBe('/onboarding')
})

test('a marker that could not be read is read again at the next refresh', async () => {
  const { router } = mount('/onboarding')
  await heading('Welcome to Semestra')
  let reads = 0
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => {
      reads += 1
      return HttpResponse.error()
    }),
  )
  world.programs = [program({ name: 'From the backup' })]
  const resync = () => act(() => FakeEventSource.last().emit({ type: 'core.resync', data: {} }))
  resync()
  await waitFor(() => expect(reads).toBe(1))
  // Unread is never taken for finished.
  expect(router.state.location.pathname).toBe('/onboarding')
  server.resetHandlers(...server.listHandlers().slice(1))
  resync()
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
})

test('moving about in the settings after a restore does not end onboarding under them', async () => {
  world.uiState['onboarding.progress'] = { step: 'welcome', program: { name: 'Physics' } }
  const { router, queryClient } = mount('/onboarding')
  await heading('Welcome to Semestra')
  await press('Have a backup? Restore from it')
  await screen.findByRole('dialog')
  world.programs = [program({ name: 'From the backup' })]
  await act(() => queryClient.refetchQueries({ queryKey: academicsProgramListQueryKey() }))
  await act(() => router.navigate({ to: '.', search: { settings: 'account/general' } }))
  expect(router.state.location.pathname).toBe('/onboarding')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
  // Nothing of the first run stays behind.
  await waitFor(() => expect(world.uiState['onboarding.progress']).toBeNull())
})

test('a backup is not offered once there is a Program to finish setting up', async () => {
  underWay('welcome')
  mount('/onboarding')
  await heading('Welcome to Semestra')
  expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /backup/ })).not.toBeInTheDocument()
})

test('the Program is taken up when the answer to creating it was lost', async () => {
  mount('/onboarding', { [ONBOARDING_STEPS]: [tools] })
  await fillProgram()
  server.use(
    http.post(`${API}/programs`, () => {
      world.programs.push(program({ name: 'Physics' }))
      return HttpResponse.error()
    }),
  )
  await press('Continue')
  await waitFor(() => expect(toastError).toHaveBeenCalled())
  await press('Continue')
  await heading('Connect tools')
  expect(world.programs).toHaveLength(1)
  await waitFor(() => expect(world.uiState['onboarding.program_id']).toBe('creating'))
})

test('without a way to note that it is being created, no Program is; trying again goes on', async () => {
  const noted: unknown[] = []
  let failing = true
  server.use(
    http.put(`${API}/me/ui-state/:key`, async ({ params, request }) => {
      const { value } = (await request.json()) as { value: unknown }
      if (params.key === 'onboarding.program_id') noted.push([value, created.length])
      if (failing) return HttpResponse.error()
      world.uiState[String(params.key)] = value
      return HttpResponse.json({ key: params.key, value })
    }),
  )
  mount('/onboarding', { [ONBOARDING_STEPS]: [tools] })
  await fillProgram()
  await press('Continue')
  await waitFor(() => expect(toastError).toHaveBeenCalled())
  expect(await heading('Program')).toBeInTheDocument()
  expect(created).toEqual([])

  failing = false
  await press('Continue')
  await heading('Connect tools')
  await waitFor(() => expect(world.uiState['onboarding.program_id']).toBe('p1'))
  expect(noted).toEqual([
    ['creating', 0],
    ['creating', 0],
    ['p1', 1],
  ])
})

test('it carries on when only the note that the Program is being created was saved', async () => {
  underWay('tools')
  world.uiState['onboarding.program_id'] = 'creating'
  const { router } = mount('/', { [ONBOARDING_STEPS]: [tools] })
  await heading('Connect tools')
  expect(router.state.location.pathname).toBe('/onboarding')
})

test('a restored backup is not taken for a Program that was never created', async () => {
  world.uiState['onboarding.program_id'] = 'creating'
  const { router, queryClient } = mount('/onboarding')
  await heading('Welcome to Semestra')
  await press('Have a backup? Restore from it')
  await waitFor(() => expect(world.uiState['onboarding.program_id']).toBeNull())
  await screen.findByRole('dialog')
  world.programs = [program({ name: 'From the backup' })]
  await act(() => queryClient.refetchQueries({ queryKey: academicsProgramListQueryKey() }))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/today'))
})

test('nothing is concluded when the note cannot be read: the Program step stays and says so', async () => {
  const { router } = mount('/onboarding')
  await fillProgram()
  world.programs = [program({ name: 'From another tab' })]
  server.use(http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.error()))
  await press('Continue')
  await waitFor(() => expect(toastError).toHaveBeenCalled())
  expect(router.state.location.pathname).toBe('/onboarding')
  expect(created).toEqual([])
  expect(updated).toEqual([])
})

test('a step that turns out not to be offered makes way for the next one, not the term', async () => {
  underWay('welcome')
  let answers = false
  const ai: OnboardingStep = {
    ...tools,
    id: 'ai',
    order: 50,
    title: () => 'Connect AI',
    status: {
      queries: () => [
        {
          queryKey: ['ai-status'],
          queryFn: () => {
            if (!answers) throw new Error('500')
            return { offered: false }
          },
          retry: false,
        },
      ],
      read: ([status]) => ({ offered: (status as { offered: boolean }).offered, provides: [] }),
    },
  }
  world.uiState['onboarding.progress'] = { step: 'program', order: 10 }
  const { queryClient } = mount('/onboarding', { [ONBOARDING_STEPS]: [ai, tools] })
  await heading('Program')
  await press('Continue')
  await heading('Connect AI')
  answers = true
  await act(() => queryClient.refetchQueries({ queryKey: ['ai-status'] }))
  expect(await heading('Connect tools')).toBeInTheDocument()
})

test('the end offers a way back to what was skipped, and "Back" from there returns to it', async () => {
  underWay('done')
  mount('/onboarding', { [ONBOARDING_STEPS]: [tools] })
  await heading("You're all set")
  await press('Set up: Connect tools')
  await heading('Connect tools')
  await press('Skip')
  await heading("You're all set")
  await press('Set up: First term')
  await termForm()
  await press('Back')
  expect(await heading("You're all set")).toHaveFocus()
})

test('on a phone it ends on Today, and says nothing of the tour', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  underWay('done')
  world.terms = defaultWorld().terms
  const { router } = mount('/onboarding')
  await heading("You're all set")
  expect(screen.queryByText(/tour/)).not.toBeInTheDocument()
  await press('Get started')
  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/p\/p1/))
  expect(router.state.location.pathname).not.toMatch(/\/t\//)
})

/** An import source like the learning platform's, that knows when its courses run. */
const platform = (termDates: TermWizardImportSource['termDates']): TermWizardImportSource => ({
  id: 'platform',
  title: () => 'Platform',
  icon: FileText,
  launch: async () => [],
  termDates,
})
const dates = { start: '2026-09-08', end: '2026-12-22', from: 'Canvas' }

test("the first term opens with the platform's dates, and creates it with them", async () => {
  underWay('term')
  const { router } = mount('/onboarding', {
    [TERM_WIZARD_IMPORT_SOURCES]: [platform(async () => dates)],
  })
  await heading('First term')
  expect(await screen.findByText(/Filled in from your Canvas courses/)).toBeInTheDocument()
  expect(screen.getByLabelText('Name')).toHaveValue('Fall 2026')
  await press('Continue')
  await screen.findByRole('heading', { name: 'Courses', level: 2 })
  await press('Create term')
  await heading("You're all set")
  expect(world.termCreates).toEqual([
    expect.objectContaining({
      name: 'Fall 2026',
      start_date: '2026-09-08',
      end_date: '2026-12-22',
    }),
  ])
  await press('Go to my term')
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/t/t1'))
})

test("the platform's dates never replace the user's, nor count as something typed", async () => {
  underWay('term')
  let answer: (found: typeof dates) => void = () => {}
  const later = new Promise<typeof dates>((resolve) => {
    answer = resolve
  })
  mount('/onboarding', { [TERM_WIZARD_IMPORT_SOURCES]: [platform(() => later)] })
  await heading('First term')
  await userEvent.type(await screen.findByLabelText('Name'), 'My term')
  await act(async () => answer(dates))
  expect(await screen.findByText(/Filled in from your Canvas courses/)).toBeInTheDocument()
  expect(screen.getByLabelText('Name')).toHaveValue('My term')
  await waitFor(() =>
    expect(world.uiState['academics.term_wizard.p1']).toMatchObject({ name: 'My term', start: '' }),
  )
})

const contributed = builtInModules.flatMap(
  (module) => (module.extensions?.[ONBOARDING_STEPS] ?? []) as OnboardingStep[],
)
test.each(contributed.map((step) => [step.id, step] as const))(
  'the %s step can be left and tried again when nothing it reads answers',
  async (_, step) => {
    const e = apiError('common.internal', 500)
    server.use(http.all(`${API}/*`, () => HttpResponse.json(e.body, { status: 500 })))
    const back = vi.fn<() => void>()
    const next = vi.fn<() => void>()
    renderWithRouter(
      <Suspense>
        <step.component programId="p1" nav={{ back, next, skip: 'Skip' }} provides={new Set()} />
      </Suspense>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(next).toHaveBeenCalledOnce()
    expect(back).toHaveBeenCalledOnce()
    await waitFor(() =>
      expect(screen.queryAllByRole('button', { name: 'Retry' })).toHaveLength(step.status ? 1 : 0),
    )
  },
)
