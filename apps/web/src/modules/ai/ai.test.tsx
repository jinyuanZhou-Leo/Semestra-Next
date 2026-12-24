import type {
  Assignment,
  LocalModels,
  Provider,
  PurposeStatus,
  UsageSummary,
} from '@semestra/api-client'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test, vi } from 'vitest'
import { AiRequired } from '@/components/AiRequired'
import { AI_PURPOSES } from '@/hooks/use-ai-status'
import { AuthContext } from '@/modules/auth/useAuth'
import {
  API,
  apiError,
  renderWithQuery,
  renderWithRouter,
  server,
  user as account,
} from '@/test-utils'
import { Button } from '@/ui/button'
import { Toaster } from '@/ui/sonner'
import ConnectAiStep from './onboarding/ConnectAiStep'
import { LocalModelsSection } from './settings/LocalModelsSection'
import { ModelsSection } from './settings/ModelsSection'
import { ProvidersSection } from './settings/ProvidersSection'
import { BudgetSection } from './settings/BudgetSection'
import { UsageSection, buckets, tokenTicks } from './settings/UsageSection'

function provider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: 'pv1',
    kind: 'anthropic',
    display_name: 'Anthropic',
    base_url: null,
    key_hint: 'sk-ant-…a1b2',
    capabilities: ['chat', 'tools', 'vision', 'structured'],
    capabilities_editable: false,
    enabled: true,
    max_concurrency: null,
    prompt_cache: '5m',
    last_checked_at: '2026-01-15T12:00:00Z',
    last_error_code: null,
    created_at: '2026-01-15T12:00:00Z',
    updated_at: '2026-01-15T12:00:00Z',
    ...overrides,
  }
}

type World = {
  providers: Provider[]
  assignments: Record<string, { provider_id: string; model: string }>
  params: Record<string, Assignment['params']>
  outdated: number
  /** This month's estimated cost and the monthly limit (null: none). */
  spent: number
  limit: number | null
}
let world: World
const requests: { method: string; path: string; body: unknown }[] = []

function statusItems(): PurposeStatus[] {
  return AI_PURPOSES.map((purpose) => {
    const own = world.assignments[purpose]
    // Like the backend: only the big providers have recommended models.
    const p = world.providers.find(
      (x) =>
        x.enabled &&
        (own
          ? x.id === own.provider_id
          : !['openai_compatible', 'openai_responses', 'anthropic_compatible', 'ollama'].includes(
              x.kind,
            )),
    )
    const ok =
      p !== undefined &&
      (own !== undefined || purpose !== 'embedding' || p.capabilities.includes('embedding'))
    return {
      purpose,
      available: ok,
      source: ok ? (own ? 'assignment' : 'default') : null,
      provider_id: ok ? p.id : null,
      provider_kind: ok ? p.kind : null,
      provider_name: ok ? p.display_name : null,
      model: ok ? (own?.model ?? 'claude-sonnet-5-5') : null,
    }
  })
}

function aiHandlers() {
  const record = async (request: Request) => {
    const url = new URL(request.url)
    const body = request.method === 'GET' ? undefined : await request.json().catch(() => undefined)
    requests.push({ method: request.method, path: url.pathname, body })
    return body as Record<string, unknown> | undefined
  }
  return [
    // Remembered view state (the usage table's grouping), none saved.
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({ ok: true })),
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: statusItems(),
        usage_limit: {
          monthly_limit_usd: world.limit,
          spent_usd: world.spent,
          reached: world.limit !== null && world.spent >= world.limit,
          resets_on: '2026-02-01',
        },
      }),
    ),
    http.patch(`${API}/me/settings/ai.usage`, async ({ request }) => {
      const body = (await record(request)) as { values: { monthly_limit_usd: number | null } }
      world.limit = body.values.monthly_limit_usd
      return HttpResponse.json({ namespace: 'ai.usage', values: body.values })
    }),
    http.get(`${API}/me/files/outdated`, () => HttpResponse.json({ count: world.outdated })),
    http.post(`${API}/me/files/outdated\\:reread`, async ({ request }) => {
      await record(request)
      const retried = world.outdated
      world.outdated = 0
      return HttpResponse.json({ retried })
    }),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: world.providers })),
    http.post(`${API}/ai/providers`, async ({ request }) => {
      const body = (await record(request))!
      if (body.api_key === 'bad')
        return HttpResponse.json(
          apiError('ai.provider_check_failed', 400, { reason: 'ai.invalid_key' }).body,
          { status: 400 },
        )
      const created = provider({
        id: `pv${world.providers.length + 1}`,
        kind: body.kind as Provider['kind'],
      })
      world.providers.push(created)
      return HttpResponse.json(created, { status: 201 })
    }),
    http.patch(`${API}/ai/providers/:id`, async ({ request, params }) => {
      const body = (await record(request))!
      const row = world.providers.find((p) => p.id === params.id)!
      Object.assign(row, body)
      return HttpResponse.json(row)
    }),
    http.delete(`${API}/ai/providers/:id`, async ({ request, params }) => {
      await record(request)
      world.providers = world.providers.filter((p) => p.id !== params.id)
      return HttpResponse.json({ id: params.id, cleared_purposes: [] })
    }),
    http.post(`${API}/ai/providers/:id\\:test`, async ({ request }) => {
      await record(request)
      return HttpResponse.json({
        ok: false,
        error_code: 'ai.invalid_key',
        checked_at: '2026-01-15T12:00:00Z',
      })
    }),
    http.get(`${API}/ai/providers/:id/models`, () =>
      HttpResponse.json({
        items: [
          { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
          { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
        ],
        manual_entry: false,
      }),
    ),
    http.get(`${API}/ai/assignments`, () =>
      HttpResponse.json({
        items: AI_PURPOSES.map((purpose): Assignment => ({
          purpose,
          provider_id: world.assignments[purpose]?.provider_id ?? null,
          model: world.assignments[purpose]?.model ?? null,
          params: world.params[purpose] ?? {},
          recommended:
            world.providers[0] && purpose !== 'embedding'
              ? { provider_id: world.providers[0].id, model: 'claude-sonnet-5-5' }
              : null,
        })),
      }),
    ),
    http.put(`${API}/ai/assignments`, async ({ request }) => {
      const body = (await record(request)) as {
        purpose: string
        provider_id: string | null
        model?: string
      }
      if (body.provider_id)
        world.assignments[body.purpose] = { provider_id: body.provider_id, model: body.model! }
      else delete world.assignments[body.purpose]
      return HttpResponse.json({ items: [] })
    }),
    http.put(`${API}/ai/assignments/params`, async ({ request }) => {
      const body = (await record(request)) as { purpose: string; params: Assignment['params'] }
      world.params[body.purpose] = body.params
      return HttpResponse.json({ items: [] })
    }),
  ]
}

beforeEach(() => {
  world = { providers: [], assignments: {}, params: {}, outdated: 0, spent: 3.42, limit: null }
  requests.length = 0
  server.use(...aiHandlers())
})

test('AiRequired greys out the entry and says beside it what is needed until AI is connected', async () => {
  const user = userEvent.setup()
  const { queryClient, router } = renderWithRouter(
    <AiRequired purpose="extraction">
      <Button>Import from syllabus</Button>
    </AiRequired>,
  )
  // Once the status is known the entry is disabled, with the reason in plain sight.
  expect(
    await screen.findByText(/Available once a model provider is connected/),
  ).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Import from syllabus' })).toBeDisabled()
  // The link opens the providers section of the account settings over the current page.
  await user.click(screen.getByRole('button', { name: 'Connect provider' }))
  expect(router.state.location.search).toEqual({ settings: 'account/ai-models' })
  expect(router.state.location.hash).toBe('ai-providers')

  world.providers.push(provider())
  await act(() => queryClient.invalidateQueries())
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Import from syllabus' })).toBeEnabled(),
  )
  expect(screen.queryByText(/Available once/)).not.toBeInTheDocument()
})

test('a link naming a provider opens its edit dialog, then lets go of it', async () => {
  world.providers.push(provider())
  const { router } = renderWithRouter(<ProvidersSection />, undefined, {
    path: '/',
    at: '/?settings=account/ai-providers&item=pv1',
  })
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('heading', { name: 'Edit provider' })).toBeInTheDocument()
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'account/ai-providers' }),
  )
})

test('only an Anthropic provider has a cache duration, and saves the choice with the form', async () => {
  world.providers.push(
    provider(),
    provider({ id: 'pv2', kind: 'openai', display_name: 'OpenAI', capabilities_editable: false }),
  )
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />, undefined, {
    path: '/',
    at: '/?settings=account/ai-providers&item=pv2',
  })
  let dialog = await screen.findByRole('dialog')
  expect(within(dialog).queryByText('Cache duration')).not.toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  await user.click(await screen.findByRole('button', { name: 'Actions for Anthropic' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
  dialog = await screen.findByRole('dialog')
  // A rarely changed choice: under Advanced, which stays closed while it is on the default.
  expect(within(dialog).queryByRole('combobox', { name: 'Cache duration' })).toBeNull()
  await user.click(within(dialog).getByRole('button', { name: 'Advanced' }))
  const cache = within(dialog).getByRole('combobox', { name: 'Cache duration' })
  expect(cache).toHaveTextContent('5 minutes')
  await user.click(cache)
  await user.click(await screen.findByRole('option', { name: '1 hour' }))
  await user.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PATCH',
      path: '/ai/providers/pv1',
      body: { prompt_cache: '1h' },
    }),
  )
})

test('adding a provider checks the key; a rejected key is explained in the form', async () => {
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />)
  expect(await screen.findByText('No provider connected yet.')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Add provider' }))
  const dialog = await screen.findByRole('dialog')
  // Step one: the services we know.
  await user.click(within(dialog).getByRole('button', { name: /^Anthropic/ }))
  expect(within(dialog).getByRole('heading', { name: 'Connect Anthropic' })).toBeInTheDocument()
  expect(
    within(dialog).getByRole('link', { name: 'Create an API key at console.anthropic.com' }),
  ).toHaveAttribute('href', 'https://console.anthropic.com/settings/keys')
  const save = within(dialog).getByRole('button', { name: 'Check and save' })
  expect(save).toBeDisabled()

  await user.type(within(dialog).getByLabelText('API key'), 'bad')
  await user.click(save)
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    "Couldn't verify the provider: The API key was rejected.",
  )

  await user.clear(within(dialog).getByLabelText('API key'))
  await user.type(within(dialog).getByLabelText('API key'), 'sk-ant-good')
  await user.click(save)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(requests.at(-1)).toMatchObject({
    method: 'POST',
    body: { kind: 'anthropic', api_key: 'sk-ant-good', base_url: null, capabilities: null },
  })
  expect(await screen.findByText('sk-ant-…a1b2', { exact: false })).toBeInTheDocument()
  // The key itself is never shown again.
  expect(screen.queryByText('sk-ant-good', { exact: false })).not.toBeInTheDocument()
})

test('an OpenAI-compatible endpoint asks for a URL, capabilities and a model for unserved tasks', async () => {
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />)
  await user.click(await screen.findByRole('button', { name: 'Add provider' }))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: /^Other compatible API/ }))
  // The format is the only protocol word left, and only here.
  expect(within(dialog).getByText('API format')).toBeInTheDocument()
  expect(within(dialog).getByLabelText('API key (optional)')).toBeInTheDocument()
  await user.type(within(dialog).getByLabelText('Base URL'), 'https://api.deepseek.com/v1')
  await user.click(within(dialog).getByRole('checkbox', { name: 'Read images' }))
  await user.type(within(dialog).getByLabelText('Model'), 'deepseek-chat')
  await user.click(within(dialog).getByRole('button', { name: 'Check and save' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  expect(requests[0]).toMatchObject({
    method: 'POST',
    body: {
      kind: 'openai_compatible',
      base_url: 'https://api.deepseek.com/v1',
      capabilities: ['chat', 'tools', 'vision'],
    },
  })
  // Nothing served these tasks yet, so the typed model now does (embedding was not ticked).
  const assigned = requests.filter((r) => r.method === 'PUT').map((r) => r.body)
  expect(assigned).toEqual(
    ['chat', 'extraction', 'title', 'vision', 'ocr'].map((purpose) => ({
      purpose,
      provider_id: 'pv1',
      model: 'deepseek-chat',
    })),
  )
})

test('a known service fills in its address, format and model; only the key is asked for', async () => {
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />)
  await user.click(await screen.findByRole('button', { name: 'Add provider' }))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: /^DeepSeek/ }))
  expect(within(dialog).queryByLabelText('Base URL')).not.toBeInTheDocument()
  expect(within(dialog).getByText('api.deepseek.com · deepseek-flash')).toBeInTheDocument()
  const save = within(dialog).getByRole('button', { name: 'Check and save' })
  // A hosted service always needs its key.
  expect(save).toBeDisabled()
  await user.type(within(dialog).getByLabelText('API key'), 'sk-deep')
  await user.click(save)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(requests[0]).toMatchObject({
    method: 'POST',
    body: {
      kind: 'anthropic_compatible',
      display_name: 'DeepSeek',
      base_url: 'https://api.deepseek.com/anthropic',
      api_key: 'sk-deep',
      capabilities: ['chat', 'tools'],
    },
  })
  const assigned = requests.filter((r) => r.method === 'PUT').map((r) => r.body)
  expect(assigned).toContainEqual({
    purpose: 'chat',
    provider_id: 'pv1',
    model: 'deepseek-flash',
  })
})

test('onboarding: changing the provider removes the one before, once the new one works', async () => {
  world.providers = [provider({ kind: 'openai', display_name: 'OpenAI' })]
  const back = vi.fn<() => void>()
  const next = vi.fn<() => void>()
  renderWithRouter(
    <ConnectAiStep programId="p1" nav={{ back, next, skip: 'Skip' }} provides={new Set()} />,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Change' }))
  // "Back" leaves the change, not the step.
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(back).not.toHaveBeenCalled()
  await userEvent.click(await screen.findByRole('button', { name: 'Change' }))
  await userEvent.click(screen.getByRole('button', { name: /^Anthropic/ }))

  const key = await screen.findByLabelText('API key')
  await userEvent.type(key, 'bad')
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(world.providers.map((p) => p.display_name)).toEqual(['OpenAI'])

  await userEvent.clear(key)
  await userEvent.type(key, 'sk-ant')
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await waitFor(() => expect(next).toHaveBeenCalledOnce())
  expect(world.providers.map((p) => p.kind)).toEqual(['anthropic'])
})

test('a service with two sites asks which one the key is from and saves its default model', async () => {
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />)
  await user.click(await screen.findByRole('button', { name: 'Add provider' }))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: /^Kimi/ }))
  // The English interface starts on the international site.
  expect(within(dialog).getByRole('link', { name: /platform\.moonshot\.ai/ })).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Mainland China' }))
  expect(within(dialog).getByRole('link', { name: /platform\.moonshot\.cn/ })).toBeInTheDocument()
  await user.type(within(dialog).getByLabelText('API key'), 'sk-kimi')
  await user.click(within(dialog).getByRole('button', { name: 'Check and save' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(requests[0]).toMatchObject({
    method: 'POST',
    body: {
      kind: 'openai_compatible',
      display_name: 'Kimi',
      base_url: 'https://api.moonshot.cn/v1',
    },
  })
  // Only the key was typed, yet the tasks nothing served now have a model.
  const assigned = requests.filter((r) => r.method === 'PUT').map((r) => r.body)
  expect(assigned).toContainEqual({ purpose: 'chat', provider_id: 'pv1', model: 'kimi-k2.6' })
})

test('a provider row shows name, type and state; its menu tests, switches off and deletes', async () => {
  world.providers.push(provider())
  const user = userEvent.setup()
  renderWithRouter(
    <>
      <ProvidersSection />
      <Toaster />
    </>,
  )
  const table = await screen.findByRole('table')
  const row = within(table).getAllByRole('row')[1]!
  expect(within(row).getByText('Anthropic', { selector: '.font-medium' })).toBeInTheDocument()
  expect(within(row).getByText('Working')).toBeInTheDocument()
  // Actions live in one "⋯" menu instead of three buttons on the row.
  const menus = within(row)
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-haspopup') === 'menu')
  expect(menus).toHaveLength(1)

  const openMenu = () =>
    user.click(within(row).getByRole('button', { name: 'Actions for Anthropic' }))
  await openMenu()
  await user.click(await screen.findByRole('menuitem', { name: 'Test connection' }))
  expect(
    await screen.findByText('The API key was rejected. Check that it is correct and active.'),
  ).toBeInTheDocument()

  await openMenu()
  await user.click(await screen.findByRole('menuitem', { name: 'Turn off' }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({ method: 'PATCH', body: { enabled: false } }),
  )
  expect(await within(row).findByText('Off')).toBeInTheDocument()

  await openMenu()
  await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  const confirm = await screen.findByRole('alertdialog')
  await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
  expect(await screen.findByText('No provider connected yet.')).toBeInTheDocument()
  expect(requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/ai/providers/pv1' })
})

test('a failing provider names the problem in its badge and explains it on hover', async () => {
  world.providers.push(provider({ last_error_code: 'ai.invalid_key' }))
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />)
  const row = within(await screen.findByRole('table')).getAllByRole('row')[1]!
  await user.hover(within(row).getByText('Key rejected'))
  expect(
    await screen.findByText('The API key was rejected. Check that it is correct and active.'),
  ).toBeInTheDocument()
})

test('a provider whose account ran out of money says so in its badge', async () => {
  world.providers.push(provider({ last_error_code: 'ai.out_of_credit' }))
  renderWithRouter(<ProvidersSection />)
  const row = within(await screen.findByRole('table')).getAllByRole('row')[1]!
  expect(within(row).getByText('Out of credit')).toBeInTheDocument()
})

test('an error the badge has no word for shows "Error"', async () => {
  world.providers.push(provider({ last_error_code: 'ai.request_rejected' }))
  renderWithRouter(<ProvidersSection />)
  const row = within(await screen.findByRole('table')).getAllByRole('row')[1]!
  expect(within(row).getByText('Error')).toBeInTheDocument()
})

const modelBox = (purpose: string) => screen.getByRole('combobox', { name: `Model for ${purpose}` })

test('each task shows its model, marked Auto while it follows the recommendation', async () => {
  world.providers.push(provider())
  renderWithRouter(<ModelsSection />)
  await waitFor(() => expect(modelBox('Reading files')).toHaveTextContent('Claude Sonnet 5.5'))
  expect(modelBox('Reading files')).toHaveTextContent('Auto')
  // Nothing serves embeddings: the box says so and the row explains why.
  expect(modelBox('Search')).toHaveTextContent('Unavailable')
  expect(
    screen.getByText('Not available: connect a provider that supports this.'),
  ).toBeInTheDocument()
})

test('a model is picked from one searchable list, and Auto goes back to the recommendation', async () => {
  world.providers.push(provider())
  const user = userEvent.setup()
  renderWithRouter(<ModelsSection />)
  await waitFor(() => expect(modelBox('Reading files')).toHaveTextContent('Claude Sonnet 5.5'))
  await user.click(modelBox('Reading files'))
  expect(await screen.findByRole('option', { name: /^Auto/ })).toHaveTextContent(
    'Using Anthropic · Claude Sonnet 5.5 now',
  )
  await user.type(screen.getByPlaceholderText('Search models'), 'haiku')
  expect(screen.queryByRole('option', { name: /Claude Sonnet 5.5/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole('option', { name: /Claude Haiku 5.5/ }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      body: { purpose: 'extraction', provider_id: 'pv1', model: 'claude-haiku-5-5' },
    }),
  )
  await waitFor(() => expect(modelBox('Reading files')).toHaveTextContent('Claude Haiku 5.5'))
  expect(modelBox('Reading files')).not.toHaveTextContent('Auto')

  await user.click(modelBox('Reading files'))
  await user.click(await screen.findByRole('option', { name: /^Auto/ }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      body: { purpose: 'extraction', provider_id: null },
    }),
  )
})

test('PDFs read by an earlier version are read again from under OCR, after a confirmation', async () => {
  world.providers.push(provider())
  world.outdated = 3
  const user = userEvent.setup()
  renderWithRouter(<ModelsSection />)
  expect(await screen.findByText('PDFs read by an earlier version: 3')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Read again' }))
  // OCR is a provider's model here: reading again uses it.
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('PDFs to read again: 3')
  expect(dialog).toHaveTextContent('uses model credits')
  await user.click(within(dialog).getByRole('button', { name: 'Read again' }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({ method: 'POST', path: '/me/files/outdated:reread' }),
  )
  await waitFor(() =>
    expect(screen.queryByText('PDFs read by an earlier version: 3')).not.toBeInTheDocument(),
  )
})

test('PDFs read by an earlier version are not offered again while nothing can read them', async () => {
  world.providers.push(provider())
  world.outdated = 3
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: statusItems().map((item) =>
          item.purpose === 'ocr' ? { ...item, available: false, source: null } : item,
        ),
      }),
    ),
  )
  renderWithRouter(<ModelsSection />)
  await waitFor(() => expect(modelBox('Reading scans')).toHaveTextContent('Unavailable'))
  expect(screen.queryByRole('button', { name: 'Read again' })).not.toBeInTheDocument()
})

test("a task's output limit is set under More, and applies on Auto too", async () => {
  world.providers.push(provider())
  const user = userEvent.setup()
  renderWithRouter(<ModelsSection />)
  await user.click(await screen.findByRole('button', { name: 'More' }))
  await user.click(screen.getByRole('button', { name: 'Set' }))
  const dialog = await screen.findByRole('dialog', { name: 'Output limit' })
  await user.type(within(dialog).getByLabelText('Reading files'), '32000{Enter}')
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      path: '/ai/assignments/params',
      body: { purpose: 'extraction', params: { max_tokens: 32000 } },
    }),
  )
  // Embeddings have no output to limit.
  expect(within(dialog).queryByLabelText('Search')).not.toBeInTheDocument()
})

test('an endpoint that lists no models takes the name typed into the search box', async () => {
  world.providers.push(
    provider({
      kind: 'openai_compatible',
      display_name: 'My server',
      base_url: 'https://llm.example.com/v1',
      capabilities: ['chat', 'tools'],
    }),
  )
  server.use(
    http.get(`${API}/ai/providers/:id/models`, () =>
      HttpResponse.json({ items: [], manual_entry: true }),
    ),
  )
  const user = userEvent.setup()
  renderWithRouter(<ModelsSection />)
  await user.click(await screen.findByRole('combobox', { name: 'Model for Sem' }))
  await user.type(await screen.findByPlaceholderText('Search or type a model name'), 'qwen3')
  await user.click(await screen.findByRole('option', { name: 'Use “qwen3”' }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      body: { purpose: 'chat', provider_id: 'pv1', model: 'qwen3' },
    }),
  )
})

test('a task whose provider is failing says so under it', async () => {
  world.providers.push(provider({ last_error_code: 'ai.out_of_credit' }))
  renderWithRouter(<ModelsSection />)
  expect(
    await screen.findAllByText('Anthropic is unavailable. The provider account is out of credit.'),
  ).toHaveLength(5)
})

/** The status where Semestra runs `purpose` itself with `model`, as `entry` describes. */
function localStatus(model: string, entry: Partial<LocalModels> & Pick<LocalModels, 'purpose'>) {
  const items = statusItems().map((item): PurposeStatus =>
    item.purpose === entry.purpose ? { ...item, available: true, source: 'local', model } : item,
  )
  const local: LocalModels = {
    models: [],
    default: model,
    downloaded: [],
    sizes: {},
    downloading: [],
    download_job: null,
    ...entry,
  }
  return { items, local: [local] }
}

const SEARCH_MODELS = ['multilingual-e5-small', 'qwen3-embedding-0.6b']

test('local search models are named by what they are good for; changing asks before indexing again', async () => {
  const e5 = 'multilingual-e5-small'
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json(
        localStatus(e5, { purpose: 'embedding', models: SEARCH_MODELS, downloaded: [e5] }),
      ),
    ),
    http.get(`${API}/files-usage`, () =>
      HttpResponse.json({
        used_bytes: 0,
        files_bytes: 0,
        quota_bytes: 0,
        max_upload_bytes: 0,
        vector_files: 3,
      }),
    ),
  )
  const user = userEvent.setup()
  renderWithRouter(<ModelsSection />)
  await waitFor(() => expect(modelBox('Search')).toHaveTextContent('Local · Standard'))
  await user.click(modelBox('Search'))
  expect(await screen.findByRole('option', { name: /^Auto/ })).toHaveTextContent(
    'Using Local · Standard now',
  )
  expect(screen.getByRole('option', { name: /^Standard/ })).toHaveTextContent('Downloaded')
  const better = screen.getByRole('option', { name: /^More accurate/ })
  expect(better).toHaveTextContent('609.5 MB')
  await user.click(better)
  // Files already have vectors from the other model.
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('Files to index again with the new model: 3')
  expect(requests.some((r) => r.method === 'PUT')).toBe(false)
  await user.click(within(dialog).getByRole('button', { name: 'Change' }))
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      body: { purpose: 'embedding', provider_id: null, model: 'qwen3-embedding-0.6b' },
    }),
  )
})

test('local models are downloaded and deleted in their dialog', async () => {
  const [small, medium] = ['PP-OCRv6_small', 'PP-OCRv6_medium'] as const
  let downloaded: string[] = [small]
  let failed = false
  const job = {
    id: 'j1',
    kind: 'ai.local_ocr.download',
    status: 'running',
    progress: 34,
    step: 'downloading',
    step_current: 45,
    step_total: 133,
    result: null,
    error_code: null as string | null,
    error_params: null,
    attempts: 1,
    max_attempts: 1,
    cancel_requested: false,
    created_at: '2026-01-15T12:00:00Z',
    started_at: '2026-01-15T12:00:00Z',
    finished_at: null,
  }
  const record = async (request: Request) => {
    requests.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: await request.json(),
    })
  }
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json(
        localStatus(small, {
          purpose: 'ocr',
          models: [small, medium],
          downloaded,
          sizes: Object.fromEntries(downloaded.map((model) => [model, 32 * 1024 * 1024])),
        }),
      ),
    ),
    http.post(`${API}/ai/local-models/download`, async ({ request }) => {
      await record(request)
      return HttpResponse.json({ job_id: 'j1' })
    }),
    http.post(`${API}/ai/local-models/delete`, async ({ request }) => {
      await record(request)
      downloaded = []
      return HttpResponse.json({ ok: true })
    }),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json(
        failed ? { ...job, status: 'failed', error_code: 'ai.local_ocr_download_failed' } : job,
      ),
    ),
  )
  const pointer = userEvent.setup()
  const { queryClient } = renderWithRouter(
    <AuthContext value={{ user: account, isLoading: false, signOut: async () => undefined }}>
      <LocalModelsSection />
    </AuthContext>,
  )
  expect(await screen.findByText('1 · 32 MB')).toBeInTheDocument()
  await pointer.click(screen.getByRole('button', { name: 'Manage' }))
  const dialog = await screen.findByRole('dialog', { name: 'Local models' })
  expect(within(dialog).getByText('In use')).toBeInTheDocument()

  await pointer.click(within(dialog).getByRole('button', { name: 'Download More accurate' }))
  expect(requests.at(-1)).toMatchObject({ body: { purpose: 'ocr', model: medium } })
  expect(await within(dialog).findByText('45/133 MB')).toBeInTheDocument()
  // A download that failed says why, and can be started again.
  failed = true
  void queryClient.invalidateQueries()
  expect(await within(dialog).findByText(/Couldn't download the model/)).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Download More accurate' })).toBeEnabled()

  await pointer.click(within(dialog).getByRole('button', { name: 'Delete Faster' }))
  const confirm = await screen.findByRole('alertdialog')
  expect(confirm).toHaveTextContent('It downloads again the next time a scan needs it.')
  await pointer.click(within(confirm).getByRole('button', { name: 'Delete' }))
  expect(requests.at(-1)).toMatchObject({ body: { purpose: 'ocr', model: small } })
  expect(await within(dialog).findByRole('button', { name: 'Download Faster' })).toBeInTheDocument()
})

test('tasks beyond the everyday ones are under More, unless one has a model of its own', async () => {
  world.providers.push(provider())
  world.assignments.title = { provider_id: 'pv1', model: 'claude-haiku-5-5' }
  const user = userEvent.setup()
  renderWithRouter(<ModelsSection />)
  await waitFor(() => expect(modelBox('Small tasks')).toHaveTextContent('Claude Haiku 5.5'))
  expect(screen.queryByRole('combobox', { name: 'Model for Reading images' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'More' }))
  expect(modelBox('Reading images')).toHaveTextContent('Same as “Reading files”')
  // A row stays where it is while it is changed.
  await user.click(modelBox('Reading images'))
  await user.click(await screen.findByRole('option', { name: /Claude Haiku 5.5/ }))
  await waitFor(() => expect(modelBox('Reading images')).toHaveTextContent('Claude Haiku 5.5'))
  // What Auto would go back to is still named by what it does.
  await user.click(modelBox('Reading images'))
  await screen.findByRole('option', { name: /^Same as “Reading files”/ })
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'More' }))
  expect(screen.queryByRole('combobox', { name: 'Model for Reading images' })).toBeNull()
})

test('with no provider the models section is left out: the providers section above leads on', async () => {
  const { container } = renderWithRouter(<ModelsSection />)
  await new Promise((resolve) => setTimeout(resolve, 50))
  await waitFor(() => expect(container).toBeEmptyDOMElement())
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
})

const usage: UsageSummary = {
  since: '2025-12-17T00:00:00Z',
  until: '2026-01-15',
  totals: {
    calls: 12,
    errors: 1,
    input_tokens: 40_000,
    cached_tokens: 10_000,
    output_tokens: 5_000,
    cost_usd: 0.21,
  },
  cost_complete: false,
  by_day: [
    {
      date: '2026-01-14',
      purpose: 'chat',
      calls: 10,
      input_tokens: 30_000,
      output_tokens: 4_000,
      cost_usd: 0.2,
      cost_complete: true,
    },
    {
      date: '2026-01-15',
      purpose: 'extraction',
      calls: 2,
      input_tokens: 10_000,
      output_tokens: 1_000,
      cost_usd: null,
      cost_complete: false,
    },
  ],
  by_purpose: [
    {
      key: 'chat',
      calls: 10,
      errors: 1,
      input_tokens: 30_000,
      cached_tokens: 10_000,
      output_tokens: 4_000,
      cost_usd: 0.2,
      cost_complete: true,
    },
    {
      key: 'extraction',
      calls: 2,
      errors: 0,
      input_tokens: 10_000,
      cached_tokens: 0,
      output_tokens: 1_000,
      cost_usd: null,
      cost_complete: false,
    },
  ],
  by_module: [
    {
      key: 'agent',
      calls: 12,
      errors: 1,
      input_tokens: 40_000,
      cached_tokens: 10_000,
      output_tokens: 5_000,
      cost_usd: 0.21,
      cost_complete: false,
    },
  ],
  by_model: [
    {
      key: 'anthropic/claude-sonnet-5-5',
      calls: 10,
      errors: 1,
      input_tokens: 30_000,
      cached_tokens: 10_000,
      output_tokens: 4_000,
      cost_usd: 0.2,
      cost_complete: true,
    },
    {
      key: 'ollama/qwen3:8b',
      calls: 2,
      errors: 0,
      input_tokens: 10_000,
      cached_tokens: 0,
      output_tokens: 1_000,
      cost_usd: 0,
      cost_complete: true,
    },
  ],
}

test('usage shows totals, a chart per day and a table that can be grouped and sorted', async () => {
  const queries: URLSearchParams[] = []
  server.use(
    http.get(`${API}/ai/usage`, ({ request }) => {
      queries.push(new URL(request.url).searchParams)
      return HttpResponse.json(usage)
    }),
  )
  const user = userEvent.setup()
  const { container } = renderWithQuery(<UsageSection />)
  expect(await screen.findByText('at least $0.21')).toBeInTheDocument()
  // Over the chat calls only: 10k of their 30k input tokens came from the prompt cache.
  expect(screen.getByText('Cache hit rate').nextSibling).toHaveTextContent('33.3%')
  expect(queries[0]?.get('days')).toBe('30')
  expect(queries[0]?.get('tz')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Tokens per day' })).toBeInTheDocument()
  expect(container.querySelector('[data-slot="chart"]')).toBeInTheDocument()

  // The table is remounted per grouping, so look it up each time.
  const rows = () =>
    within(screen.getByRole('table'))
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent)
  expect(rows()).toEqual(['Sem10 (1 failed)34,000$0.20', 'Reading files211,000—'])
  await user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Tokens' }))
  expect(rows()[0]).toContain('Reading files')

  const model = screen.getByRole('button', { name: 'Model' })
  await user.click(model)
  expect(model).toHaveAttribute('aria-pressed', 'true')
  expect(rows()).toEqual([
    'claude-sonnet-5-5 (Anthropic)10 (1 failed)34,000$0.20',
    'qwen3:8b (Ollama)211,000$0.00',
  ])

  await user.click(screen.getByRole('button', { name: '13 months' }))
  await waitFor(() => expect(queries.at(-1)?.has('days')).toBe(false))
  await user.click(screen.getByRole('button', { name: '7 days' }))
  await waitFor(() => expect(queries.at(-1)?.get('days')).toBe('7'))
})

test('a usage row with an unknown cost stays last whichever way the cost sorts', async () => {
  server.use(http.get(`${API}/ai/usage`, () => HttpResponse.json(usage)))
  const user = userEvent.setup()
  renderWithQuery(<UsageSection />)
  const table = await screen.findByRole('table')
  const names = () =>
    within(screen.getByRole('table'))
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent?.slice(0, 3))
  await user.click(within(table).getByRole('button', { name: 'Cost' }))
  expect(names()).toEqual(['Sem', 'Rea'])
  await user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Cost' }))
  expect(names()).toEqual(['Sem', 'Rea'])
})

test('the budget limit is an amount or none, and says when AI is paused', async () => {
  const user = userEvent.setup()
  renderWithQuery(<BudgetSection />)
  const input = await screen.findByRole('textbox', { name: 'Monthly limit' })
  expect(input).toHaveAttribute('placeholder', 'No limit')
  expect(screen.getByText('$3.42')).toBeInTheDocument() // used this month, without a bar
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()

  await user.type(input, '0')
  await user.tab()
  expect(screen.getByText('Enter an amount above 0.')).toBeInTheDocument()
  expect(requests).toEqual([])

  await user.clear(input)
  await user.type(input, '3{Enter}')
  await waitFor(() =>
    expect(requests).toEqual([
      {
        method: 'PATCH',
        path: '/me/settings/ai.usage',
        body: { scope_type: 'account', values: { monthly_limit_usd: 3 } },
      },
    ]),
  )
  expect(
    await screen.findByText('Limit reached. AI features are paused until Feb 1, 2026.'),
  ).toBeInTheDocument()
  expect(screen.getByText('$3.42 used')).toBeInTheDocument()
  expect(screen.getByText('Limit reached')).toBeInTheDocument()

  await user.clear(input)
  await user.type(input, '5{Enter}')
  expect(await screen.findByText('$1.58 left')).toBeInTheDocument()
  expect(screen.getByText('Resets on Feb 1, 2026.')).toBeInTheDocument()

  await user.clear(input)
  await user.tab()
  await waitFor(() =>
    expect(requests.at(-1)?.body).toEqual({
      scope_type: 'account',
      values: { monthly_limit_usd: null },
    }),
  )
  await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument())
})

test('usage bars are days, or weeks over long ranges, with tokens per purpose', () => {
  const days = buckets(usage)
  expect(days).toHaveLength(30)
  expect(days.at(-2)).toMatchObject({
    start: '2026-01-14',
    end: '2026-01-14',
    chat: 34_000,
    tokens: 34_000,
    calls: 10,
    cost: 0.2,
    costComplete: true,
  })
  expect(days.at(-1)).toMatchObject({ extraction: 11_000, cost: null, costComplete: false })
  expect(days[0]).not.toHaveProperty('chat')

  // 2025-06-01 is a Sunday, the first day of the week in English.
  const weeks = buckets({ ...usage, since: '2025-06-01T00:00:00Z' })
  expect(weeks[0]).toMatchObject({ start: '2025-06-01', end: '2025-06-07' })
  // A first call midweek: the first bar starts that day and ends with its week.
  const midweek = buckets({ ...usage, since: '2025-06-04T00:00:00Z' })
  expect(midweek[0]).toMatchObject({ start: '2025-06-04', end: '2025-06-07' })
  expect(midweek[1]).toMatchObject({ start: '2025-06-08', end: '2025-06-14' })
  // Jan 14 and 15 fall in the last, partial week.
  expect(weeks.at(-1)).toMatchObject({ end: '2026-01-15', tokens: 45_000, calls: 12 })
})

test('the usage axis is evenly spaced in round steps', () => {
  expect(tokenTicks(37_600)).toEqual([0, 10_000, 20_000, 30_000, 40_000])
  expect(tokenTicks(45_000)).toEqual([0, 10_000, 20_000, 30_000, 40_000, 50_000])
  expect(tokenTicks(900)).toEqual([0, 200, 400, 600, 800, 1000])
  expect(tokenTicks(3)).toEqual([0, 1, 2, 3])
  expect(tokenTicks(11)).toEqual([0, 5, 10, 15])
  expect(tokenTicks(0)).toEqual([0])
})

test('usage over a long range is drawn a week per bar', async () => {
  server.use(
    http.get(`${API}/ai/usage`, () =>
      HttpResponse.json({ ...usage, since: '2025-06-01T00:00:00Z' }),
    ),
  )
  renderWithQuery(<UsageSection />)
  expect(await screen.findByRole('heading', { name: 'Tokens per week' })).toBeInTheDocument()
})

test('usage without any requests says so', async () => {
  server.use(
    http.get(`${API}/ai/usage`, () =>
      HttpResponse.json({
        ...usage,
        totals: { calls: 0, errors: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 },
        cost_complete: true,
        by_day: [],
        by_purpose: [],
        by_module: [],
        by_model: [],
      }),
    ),
  )
  renderWithQuery(<UsageSection />)
  expect(await screen.findByText('No AI requests in the last 30 days.')).toBeInTheDocument()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: '13 months' }))
  expect(await screen.findByText('No AI requests yet.')).toBeInTheDocument()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
})
