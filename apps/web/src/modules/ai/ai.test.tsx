import type { Assignment, Provider, PurposeStatus, UsageSummary } from '@semestra/api-client'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { type ReactNode, useState } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { AiRequired } from '@/components/AiRequired'
import { AuthContext } from '@/modules/auth/useAuth'
import { AI_PURPOSES } from '@/hooks/use-ai-status'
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
import { SectionFrame } from '@/app/settings/SettingsSections'
import { UsageSection, buckets, tokenTicks } from './settings/UsageSection'

function asUser(children: ReactNode, user = account) {
  return (
    <AuthContext value={{ user, isLoading: false, signOut: async () => undefined }}>
      {children}
    </AuthContext>
  )
}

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

test('saving an invalid concurrency opens Advanced and goes to the field', async () => {
  world.providers.push(provider())
  const user = userEvent.setup()
  renderWithRouter(<ProvidersSection />)
  await user.click(await screen.findByRole('button', { name: 'Actions for Anthropic' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
  const dialog = await screen.findByRole('dialog')
  const advanced = within(dialog).getByRole('button', { name: 'Advanced' })
  await user.click(advanced)
  await user.type(within(dialog).getByRole('spinbutton'), '99')
  await user.click(advanced)
  await waitFor(() => expect(within(dialog).queryByRole('spinbutton')).toBeNull())
  await user.click(within(dialog).getByRole('button', { name: 'Save' }))
  const field = within(dialog).getByRole('spinbutton')
  expect(field).toBeInvalid()
  expect(field).toHaveFocus()
  expect(within(dialog).getByRole('alert')).toBeVisible()
  expect(requests.filter((r) => r.method === 'PATCH')).toEqual([])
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
  renderWithQuery(asUser(<ModelsSection />))
  await waitFor(() => expect(modelBox('Reading documents')).toHaveTextContent('Claude Sonnet 5.5'))
  expect(modelBox('Reading documents')).toHaveTextContent('Auto')
  // Nothing serves embeddings: the box says so and the row explains why.
  expect(modelBox('Search')).toHaveTextContent('Unavailable')
  expect(
    screen.getByText('Not available: connect a provider that supports this.'),
  ).toBeInTheDocument()
})

test('a model is picked from one searchable list, and Auto goes back to the recommendation', async () => {
  world.providers.push(provider())
  const user = userEvent.setup()
  renderWithQuery(asUser(<ModelsSection />))
  await waitFor(() => expect(modelBox('Reading documents')).toHaveTextContent('Claude Sonnet 5.5'))
  await user.click(modelBox('Reading documents'))
  expect(await screen.findByRole('option', { name: /Auto \(recommended\)/ })).toHaveTextContent(
    'Currently Anthropic · Claude Sonnet 5.5',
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
  await waitFor(() => expect(modelBox('Reading documents')).toHaveTextContent('Claude Haiku 5.5'))
  expect(modelBox('Reading documents')).not.toHaveTextContent('Auto')

  await user.click(modelBox('Reading documents'))
  await user.click(await screen.findByRole('option', { name: /Auto \(recommended\)/ }))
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
  renderWithQuery(asUser(<ModelsSection />))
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
  renderWithQuery(asUser(<ModelsSection />))
  await waitFor(() => expect(modelBox('Reading scans')).toHaveTextContent('Unavailable'))
  expect(screen.queryByRole('button', { name: 'Read again' })).not.toBeInTheDocument()
})

test("a task's output limit is set under Advanced, and applies on Auto too", async () => {
  world.providers.push(provider())
  const user = userEvent.setup()
  renderWithQuery(asUser(<ModelsSection />))
  await user.click(await screen.findByRole('button', { name: 'Advanced' }))
  await user.type(
    screen.getByLabelText('Reading documents · most output per request'),
    '32000{Enter}',
  )
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      path: '/ai/assignments/params',
      body: { purpose: 'extraction', params: { max_tokens: 32000 } },
    }),
  )
  // Embeddings have no output to limit.
  expect(screen.queryByLabelText('Search · most output per request')).not.toBeInTheDocument()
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
  renderWithQuery(asUser(<ModelsSection />))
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
  renderWithQuery(asUser(<ModelsSection />))
  expect(
    await screen.findAllByText('Anthropic is unavailable. The provider account is out of credit.'),
  ).toHaveLength(5)
})

test('a local OCR model downloads from its row, which then shows the progress', async () => {
  let jobId: string | null = null
  const local = { ...statusItems().find((s) => s.purpose === 'ocr')! }
  Object.assign(local, { available: true, source: 'local', model: 'PP-OCRv6_medium' })
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [...statusItems().filter((s) => s.purpose !== 'ocr'), local],
        local: [
          {
            purpose: 'ocr',
            models: ['PP-OCRv6_small', 'PP-OCRv6_medium'],
            default: 'PP-OCRv6_medium',
            downloaded: ['PP-OCRv6_small'],
            downloading: [],
            download_job: jobId,
          },
        ],
      }),
    ),
    http.post(`${API}/ai/local-models/download`, async ({ request }) => {
      requests.push({
        method: 'POST',
        path: '/ai/local-models/download',
        body: await request.json(),
      })
      jobId = 'j1'
      return HttpResponse.json({ job_id: jobId })
    }),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json({
        id: 'j1',
        kind: 'ai.local_ocr.download',
        status: 'running',
        progress: 34,
        step: 'downloading',
        step_current: 45,
        step_total: 133,
        result: null,
        error_code: null,
        error_params: null,
        attempts: 1,
        max_attempts: 1,
        cancel_requested: false,
        created_at: '2026-01-15T12:00:00Z',
        started_at: '2026-01-15T12:00:00Z',
        finished_at: null,
      }),
    ),
  )
  const user = userEvent.setup()
  renderWithQuery(asUser(<ModelsSection />))
  expect(await screen.findByText('Not downloaded')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Download' }))
  expect(requests.at(-1)).toMatchObject({ body: { purpose: 'ocr', model: 'PP-OCRv6_medium' } })
  expect(await screen.findByText('45/133 MB')).toBeInTheDocument()
  expect(screen.queryByText('Not downloaded')).not.toBeInTheDocument()

  // The picker shows each local model's size, speed and accuracy.
  await user.click(modelBox('Reading scans'))
  const small = await screen.findByRole('option', { name: /^PP-OCRv6_small/ })
  expect(small).toHaveTextContent('30.2 MB')
  expect(small).toHaveTextContent('Speed: 2 of 3')
  expect(small).toHaveTextContent('Accuracy: 2 of 3')
})

test('changing the local search model asks before indexing files again', async () => {
  const local = { ...statusItems().find((s) => s.purpose === 'embedding')! }
  Object.assign(local, { available: true, source: 'local', model: 'multilingual-e5-small' })
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [...statusItems().filter((s) => s.purpose !== 'embedding'), local],
        local: [
          {
            purpose: 'embedding',
            models: ['multilingual-e5-small', 'qwen3-embedding-0.6b'],
            default: 'multilingual-e5-small',
            downloaded: ['multilingual-e5-small'],
            downloading: [],
            download_job: null,
          },
        ],
      }),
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
  renderWithQuery(asUser(<ModelsSection />))
  await waitFor(() => expect(modelBox('Search')).toHaveTextContent('multilingual-e5-small'))
  await user.click(modelBox('Search'))
  await user.click(await screen.findByRole('option', { name: /^qwen3-embedding-0.6b/ }))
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

test('a failed local model download says why; deleting a downloaded one shows it as not downloaded', async () => {
  const [small, medium] = ['PP-OCRv6_small', 'PP-OCRv6_medium'] as const
  let downloaded: string[] = []
  let failed = true
  const job = {
    id: 'j1',
    kind: 'ai.local_ocr.download',
    progress: 100,
    step: 'downloading',
    step_current: 133,
    step_total: 133,
    result: null,
    error_params: null,
    attempts: 1,
    max_attempts: 1,
    cancel_requested: false,
    created_at: '2026-01-15T12:00:00Z',
    started_at: '2026-01-15T12:00:00Z',
    finished_at: '2026-01-15T12:01:00Z',
  }
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: statusItems(),
        local: [
          {
            purpose: 'ocr',
            models: [small, medium],
            default: medium,
            downloaded,
            sizes: Object.fromEntries(downloaded.map((model) => [model, 32 * 1024 * 1024])),
            downloading: [],
            download_job: null,
          },
        ],
      }),
    ),
    http.post(`${API}/ai/local-models/download`, () => {
      if (!failed) downloaded = [small]
      return HttpResponse.json({ job_id: failed ? 'j1' : 'j2' })
    }),
    http.post(`${API}/ai/local-models/delete`, () => {
      downloaded = []
      return HttpResponse.json({ ok: true })
    }),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json({
        ...job,
        status: 'failed',
        error_code: 'ai.local_ocr_download_failed',
      }),
    ),
    http.get(`${API}/jobs/j2`, () =>
      HttpResponse.json({ ...job, id: 'j2', status: 'succeeded', error_code: null }),
    ),
  )
  const pointer = userEvent.setup()
  renderWithQuery(asUser(<LocalModelsSection />, { ...account, signs_in: false }))
  const row = async () => (await screen.findByText(small)).closest('tr')!
  const choose = async (item: string) => {
    await pointer.click(within(await row()).getByRole('button', { name: `Actions for ${small}` }))
    await pointer.click(await screen.findByRole('menuitem', { name: item }))
  }
  // On the user's own computer nobody shares the models.
  expect(await screen.findByText('These models take 0 byte.')).toBeInTheDocument()

  await choose('Download')
  expect(await within(await row()).findByText(/Couldn't download the model/)).toBeInTheDocument()

  failed = false
  await choose('Download')
  expect(await screen.findByText('These models take 32 MB.')).toBeInTheDocument()
  await choose('Delete')
  const confirm = await screen.findByRole('alertdialog')
  await pointer.click(within(confirm).getByRole('button', { name: 'Delete' }))
  expect(await within(await row()).findByText('Not downloaded')).toBeInTheDocument()
})

test('with no provider the models section is left out: the providers section above leads on', async () => {
  const { container } = renderWithRouter(asUser(<ModelsSection />))
  await new Promise((resolve) => setTimeout(resolve, 50))
  await waitFor(() => expect(container).toBeEmptyDOMElement())
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
})

const usageSection = {
  id: 'ai-usage',
  level: 'account' as const,
  title: () => 'Usage',
  order: 1,
  search: null,
  component: UsageSection,
}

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
  const { container } = renderWithQuery(<SectionFrame section={usageSection} />)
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
  expect(rows()).toEqual(['Sem10 (1 failed)34,000$0.20', 'Reading documents211,000—'])
  await user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Tokens' }))
  expect(rows()[0]).toContain('Reading documents')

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
  renderWithQuery(<SectionFrame section={usageSection} />)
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

test('the budget opened again while a new limit is being saved shows the new limit', async () => {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server.use(http.patch(`${API}/me/settings/ai.usage`, () => held.then(() => undefined)))
  const user = userEvent.setup()
  function Reopened() {
    const [opened, setOpened] = useState(0)
    return (
      <>
        <button type="button" onClick={() => setOpened(opened + 1)}>
          Reopen
        </button>
        <BudgetSection key={opened} />
      </>
    )
  }
  renderWithQuery(<Reopened />)
  await user.type(await screen.findByRole('textbox', { name: 'Monthly limit' }), '5')
  await user.click(screen.getByRole('button', { name: 'Reopen' }))
  release()
  await waitFor(() => expect(requests).toHaveLength(1))
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Monthly limit' })).toHaveValue('5'),
  )
  // Leaving the field sends nothing: it holds what is saved, not the limit from before.
  await user.click(screen.getByRole('textbox', { name: 'Monthly limit' }))
  await user.tab()
  expect(requests).toHaveLength(1)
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
  renderWithQuery(<SectionFrame section={usageSection} />)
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
  renderWithQuery(<SectionFrame section={usageSection} />)
  expect(await screen.findByText('No AI requests in the last 30 days.')).toBeInTheDocument()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: '13 months' }))
  expect(await screen.findByText('No AI requests yet.')).toBeInTheDocument()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
})
