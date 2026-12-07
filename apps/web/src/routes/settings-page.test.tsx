import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { setLocale } from '@/paraglide/runtime'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
// The AI sections are loaded on demand. Loading them once here, not inside a test's wait, keeps
// a cold transform on a busy runner from timing a test out.
beforeAll(async () => {
  await Promise.all([
    import('@/modules/ai/settings/sections'),
    import('@/modules/assistant/settings/sections'),
  ])
}, 60_000)
afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
  setLocale('en', { reload: false })
  document.documentElement.removeAttribute('data-remounting')
})
afterAll(() => server.close())

const preferences = {
  locale: null,
  theme: 'system',
  accent: 'blue',
  time_format: 'auto',
  week_start: 0,
  reduce_motion: 'system',
  active_program_id: null,
  updated_at: null,
}

let current: typeof preferences
let patches: Record<string, unknown>[]
beforeEach(() => {
  current = { ...preferences }
  patches = []
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/healthz`, () => HttpResponse.json({ status: 'ok' })),
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.get(`${API}/account/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/account/tokens`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/mcp-changes`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/tools`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/preferences`, () =>
      HttpResponse.json({ auto_approve: [], mcp_allow_destructive: false }),
    ),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    // The rest of the account's sections, empty (search renders every one).
    http.get(`${API}/ai/assignments`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/files/outdated`, () => HttpResponse.json({ count: 0 })),
    http.get(`${API}/ai/usage`, () =>
      HttpResponse.json({
        since: '2026-01-01T00:00:00Z',
        until: '2026-01-31T00:00:00Z',
        totals: {
          calls: 0,
          errors: 0,
          input_tokens: 0,
          cached_tokens: 0,
          output_tokens: 0,
          cost_usd: 0,
        },
        cost_complete: true,
        by_day: [],
        by_purpose: [],
        by_module: [],
        by_model: [],
      }),
    ),
    http.get(`${API}/agent/memories`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/lms/providers`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/lms/materials/held`, () =>
      HttpResponse.json({ courses: 0, local: 0, online: 0 }),
    ),
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 0, by_module: {} }),
    ),
    http.get(`${API}/files-usage/breakdown`, () =>
      HttpResponse.json({ by_course: [], by_type: [] }),
    ),
    http.get(`${API}/me/data-counts`, () => HttpResponse.json({ tables: {}, limits: {} })),
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/preferences`, () => HttpResponse.json(current)),
    http.patch(`${API}/me/preferences`, async ({ request }) => {
      const patch = (await request.json()) as Record<string, unknown>
      patches.push(patch)
      current = { ...current, ...patch }
      return HttpResponse.json(current)
    }),
    // No Programs: `/` leads to onboarding, which keeps `?settings=`.
    ...academicsHandlers({ ...defaultWorld(), programs: [] }),
  )
})

function mount(path: string) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

test('the settings dialog groups sections in a navigation and shows the chosen group', async () => {
  const router = mount('/?settings=account/preferences')
  const nav = await screen.findByRole('navigation', { name: 'Settings' })

  expect(within(nav).getByRole('button', { name: 'Account' })).toBeInTheDocument()
  expect(within(nav).getByRole('button', { name: 'General' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(within(nav).getByRole('button', { name: 'About' })).toBeInTheDocument()
  // Deleting the account is with the account, not with the data.
  expect(within(nav).getByRole('button', { name: 'Storage and backup' })).toBeInTheDocument()
  // Sessions and API tokens are part of Account; groups sit under headings.
  expect(within(nav).queryByRole('button', { name: 'Security' })).not.toBeInTheDocument()
  expect(within(nav).getByText('Personal')).toBeInTheDocument()
  expect(within(nav).getByText('System')).toBeInTheDocument()
  // The sections of the open group are rendered on the right.
  expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeInTheDocument()
  expect(await screen.findByRole('heading', { name: 'Language and time' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Profile' })).not.toBeInTheDocument()

  await userEvent.click(within(nav).getByRole('button', { name: 'Account' }))
  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({ settings: 'account/account' })
  expect(router.state.location.pathname).toBe('/onboarding')
})

test('the sidebar is one Tab stop: the arrow keys move between its entries', async () => {
  mount('/?settings=account/preferences')
  const nav = await screen.findByRole('navigation', { name: 'Settings' })
  const entries = within(nav).getAllByRole('button')
  const general = within(nav).getByRole('button', { name: 'General' })
  expect(entries.filter((b) => b.tabIndex === 0)).toEqual([general])

  general.focus()
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(entries[entries.indexOf(general) + 1])
  await userEvent.keyboard('{Home}')
  expect(document.activeElement).toBe(entries[0])
})

test('searching shows the sections of every group whose text holds the words', async () => {
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeVisible()

  // A row inside a section is found, not only section titles.
  await userEvent.type(search, 'first day')
  expect(await screen.findByRole('heading', { name: 'Language and time' })).toBeVisible()
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Profile', hidden: true })).not.toBeVisible(),
  )
  // Only the matching row of the section shows (the others are marked, which hides them), under
  // where it lives.
  expect(screen.getByText('General', { selector: 'p' })).toBeVisible()
  const clock = screen.getByText('Clock', { selector: 'label' }).closest('[data-settings-row]')
  expect(clock).toHaveAttribute('data-search-miss')
  // While searching, no entry of the sidebar is the one on screen.
  const nav = screen.getByRole('navigation', { name: 'Settings' })
  expect(within(nav).queryByRole('button', { current: 'page' })).not.toBeInTheDocument()

  await userEvent.type(search, ' zzqq')
  expect(await screen.findByText('No matching settings')).toBeInTheDocument()

  // Esc clears the search before it would close the dialog.
  await userEvent.keyboard('{Escape}')
  expect(search).toHaveValue('')
  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeVisible()
})

test('an unknown group shows the first one instead of an empty dialog', async () => {
  mount('/?settings=account/nope')
  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeInTheDocument()
})

test('choosing a theme and an accent color applies them at once and saves them', async () => {
  mount('/?settings=account/preferences')
  await userEvent.click(await screen.findByRole('radio', { name: /Dark/ }))
  await userEvent.click(screen.getByRole('radio', { name: 'Violet' }))

  expect(document.documentElement).toHaveClass('dark')
  expect(document.documentElement).toHaveAttribute('data-accent', 'violet')
  await waitFor(() => expect(patches).toEqual([{ theme: 'dark' }, { accent: 'violet' }]))
})

test('the theme previews follow the accent color and the chosen swatch shows a check', async () => {
  current = { ...preferences, accent: 'violet' }
  mount('/?settings=account/preferences')
  const group = await screen.findByRole('radiogroup', { name: 'Theme' })
  const previews = () => group.querySelectorAll('[data-accent]')
  // "System" shows two windows, "Light" and "Dark" one each.
  expect(previews()).toHaveLength(4)
  for (const preview of previews()) expect(preview).toHaveAttribute('data-accent', 'violet')

  await userEvent.click(screen.getByRole('radio', { name: 'Green' }))
  for (const preview of previews()) expect(preview).toHaveAttribute('data-accent', 'green')

  // The check is the radio's indicator span (see `.color-swatch` in theme.css).
  const green = screen.getByRole('radio', { name: 'Green' })
  expect(green.querySelector('[data-slot=radio-group-indicator] > span')).not.toBeNull()
})

test('the saved preferences are applied when the signed-in app loads', async () => {
  current = { ...preferences, theme: 'dark', accent: 'rose', reduce_motion: 'on' }
  mount('/?settings=account/preferences')
  await screen.findByRole('navigation', { name: 'Settings' })
  await waitFor(() => expect(document.documentElement).toHaveAttribute('data-accent', 'rose'))
  expect(document.documentElement).toHaveClass('dark')
  expect(document.documentElement).toHaveAttribute('data-reduce-motion', 'on')
})

test('the saved language replaces the interface language without a reload', async () => {
  current = { ...preferences, locale: 'zh-CN' as never }
  mount('/?settings=account/preferences')
  expect(await screen.findByRole('navigation', { name: '设置' })).toBeInTheDocument()
  expect(document.documentElement.lang).toBe('zh-CN')
})

test('a language picked while signed out becomes the account language at sign-in', async () => {
  setLocale('zh-CN', { reload: false })
  localStorage.setItem('semestra.locale-chosen', '1')
  mount('/?settings=account/preferences')
  await waitFor(() => expect(patches).toEqual([{ locale: 'zh-CN' }]))
  expect(localStorage.getItem('semestra.locale-chosen')).toBeNull()
})

test('changing the language in settings switches the page and saves it', async () => {
  mount('/?settings=account/preferences')
  await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
  await userEvent.click(await screen.findByRole('option', { name: '简体中文' }))
  // The app re-mounts in the new language; the open dialog must not play its entrance again.
  expect(document.documentElement).toHaveAttribute('data-remounting')
  expect(await screen.findByRole('navigation', { name: '设置' })).toBeInTheDocument()
  await waitFor(() => expect(patches).toEqual([{ locale: 'zh-CN' }]))
})

test('the 24-hour clock preference reaches the formatters', async () => {
  current = { ...preferences, time_format: '24h' }
  mount('/?settings=account/preferences')
  await screen.findByRole('navigation', { name: 'Settings' })
  const { formatTime } = await import('@/lib/format')
  await waitFor(() => expect(formatTime('2026-01-01T15:30:00')).toBe('15:30'))
})

test('an old link to a merged group opens the group that took it in', async () => {
  // Sessions and API tokens used to have their own Security group.
  mount('/?settings=account/security#sessions')
  const nav = await screen.findByRole('navigation', { name: 'Settings' })
  expect(within(nav).getByRole('button', { name: 'Account' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(await screen.findByRole('heading', { name: 'Devices' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument()
})

test('old links to the single AI page open the AI page that now holds the section', async () => {
  mount('/?settings=account/ai')
  const nav = await screen.findByRole('navigation', { name: 'Settings' })
  expect(within(nav).getByRole('button', { name: 'Models' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(within(nav).getByRole('button', { name: 'Sem' })).toBeInTheDocument()
  expect(await screen.findByRole('heading', { name: 'AI providers' })).toBeInTheDocument()
})

test('an old AI link with a section lands on the page holding it', async () => {
  mount('/?settings=account/ai#assistant-mcp')
  const nav = await screen.findByRole('navigation', { name: 'Settings' })
  expect(within(nav).getByRole('button', { name: 'API & MCP' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(await screen.findByRole('heading', { name: 'MCP server' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'AI providers' })).not.toBeInTheDocument()
})

test('moving to other settings inside the dialog does not make Close step back to them', async () => {
  const router = mount('/')
  await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding'))
  router.history.push('/onboarding?settings=account/ai-models', { settingsOpened: true })
  const dialog = await screen.findByRole('dialog')

  const nav = await within(dialog).findByRole('navigation', { name: 'Settings' })
  await userEvent.click(within(nav).getByRole('button', { name: 'Sem' }))
  await waitFor(() => expect(router.state.location.search).toEqual({ settings: 'account/ai-sem' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(router.state.location.search).toEqual({})
})
