import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, type HttpHandler } from 'msw'
import { Settings2 } from 'lucide-react'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { type ModuleManifest, defineModule, preloadable } from '@/app/extensions'
import { ModuleRegistry, builtInModules } from '@/app/registry'
import type { SettingsSchemaOut } from '@semestra/api-client'
import { buildNavigation, isNavigable } from '@/app/settings/groups'
import { loadSearchData, sectionRows } from '@/app/settings/search'
import { schemasFromTexts, sectionNamespaces } from '@/app/settings/test-schemas'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { gradebook, gradingScale } from '@/modules/grading/test-data'
import { AI_PURPOSES } from '@/hooks/use-ai-status'
import { setLocale } from '@/paraglide/runtime'
import { SHORT_WAIT_MS } from '@/lib/short-wait'
import { installApp, removeApp } from '@/modules/desktop/test-app'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'

// A pass-through mock: the dictionary is the real `pinyin-pro`; it counts the first import and
// can hold it back until a test lets it through.
const dictionary = vi.hoisted(() => ({
  imports: 0,
  release: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
}))
vi.mock('pinyin-pro', async (importOriginal) => {
  dictionary.imports += 1
  await dictionary.gate
  return importOriginal()
})

// The AI sections are loaded on demand. Loading them once here, not inside a test's wait, keeps
// a cold transform on a busy runner from timing a test out.
beforeAll(async () => {
  await Promise.all([
    import('@/modules/ai/settings/sections'),
    import('@/modules/assistant/settings/sections'),
  ])
}, 60_000)
afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setLocale('en', { reload: false })
  document.documentElement.removeAttribute('data-remounting')
  removeApp()
})

const preferences = {
  locale: null,
  theme: 'system',
  accent: 'blue',
  time_format: 'auto',
  week_start: 7,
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
    // The rest of the account's sections, empty.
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

function mount(path: string, modules: readonly ModuleManifest[] = builtInModules) {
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
  return router
}

// First in the file: the dictionary, once imported, stays for the rest of it.
test('the pinyin dictionary loads for a query of Latin letters, alongside the index, not for words', async () => {
  // Whether another device is signed in decides whether a row is found: that read is held, so
  // the index's sources are not in until the test lets it through.
  let answer = () => {}
  const sessions = new Promise<void>((resolve) => (answer = resolve))
  server.use(
    http.get(`${API}/account/sessions`, async () => {
      await sessions
      return HttpResponse.json({ items: [] })
    }),
  )
  mount('/?settings=account/preferences')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeVisible()
  const status = within(search.closest<HTMLElement>('[data-slot=sidebar]')!).getByRole('status')
  // Time stands still from here (only the timers are faked; `vi.waitUntil` keeps real ones), so
  // the held read is not given up on (`SHORT_WAIT_MS`) and the index stays out.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => search.focus())
    fireEvent.change(search, { target: { value: '主题' } })
    expect(screen.getByText('Loading…', { selector: 'p' })).toBeVisible()
    expect(dictionary.imports).toBe(0)

    // A Latin query starts the dictionary at once, alongside the reads the index waits for, not
    // after them. While either is on its way, the results say loading (to screen readers too),
    // not that nothing matches: one loading state.
    dictionary.gate = new Promise<void>((resolve) => (dictionary.release = resolve))
    fireEvent.change(search, { target: { value: 'zt' } })
    await vi.waitUntil(() => dictionary.imports === 1)
    expect(status).toHaveTextContent('Loading')
    answer()
    // The index is in (found by the characters themselves), the dictionary still on its way.
    fireEvent.change(search, { target: { value: '主题' } })
    await vi.waitUntil(() => status.textContent?.includes('Results:'))
    fireEvent.change(search, { target: { value: 'zt' } })
    expect(screen.getByText('Loading…', { selector: 'p' })).toBeVisible()
    expect(status).toHaveTextContent('Loading')
    dictionary.release?.()
    await vi.waitUntil(() => status.textContent?.includes('Results:'))
    expect(within(results()).getByRole('button', { name: /^Theme/ })).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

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

/** The `calendar` namespace as the server describes it: one select. */
const calendarSchema = {
  namespace: 'calendar',
  levels: ['account'],
  json_schema: {
    type: 'object',
    properties: {
      default_view: {
        type: 'string',
        enum: ['week', 'month', 'list', 'timetable'],
        default: 'week',
      },
    },
  },
}

/** The GET requests sent while `run` runs. */
async function requestsDuring(run: () => Promise<void>): Promise<string[]> {
  const sent: string[] = []
  const listen = ({ request }: { request: Request }) => {
    if (request.method === 'GET') sent.push(new URL(request.url).pathname)
  }
  server.events.on('request:start', listen)
  try {
    await run()
  } finally {
    server.events.removeListener('request:start', listen)
  }
  return sent
}

/** The search results in place of the sidebar's navigation. */
const results = () => screen.getByRole('navigation', { name: 'Search results' })

test('search lists the rows of custom and generated sections without rendering any section', async () => {
  server.use(
    http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [calendarSchema] })),
  )
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeVisible()
  // Focusing loads what the index is built from (the sections' rows, the namespace schemas,
  // whether the sections and rows that show only in some states show); then the results show.
  await userEvent.click(search)
  await userEvent.type(search, 'f')
  await screen.findByRole('navigation', { name: 'Search results' })
  await userEvent.clear(search)

  const typed = await requestsDuring(async () => {
    // A row of a custom section, with where it sits under its name.
    await userEvent.type(search, 'first day')
    const week = await within(results()).findByRole('button', { name: /First day of the week/ })
    expect(week).toHaveTextContent('General · Language and time')
    // A field of a generated (namespace) form, found by one of its choices.
    await userEvent.clear(search)
    await userEvent.type(search, 'timetable')
    expect(
      await within(results()).findByRole('button', { name: /Default view/ }),
    ).toBeInTheDocument()
  })
  // Typing sends nothing and mounts no section: the pane still shows the group it showed.
  expect(typed).toEqual([])
  expect(screen.queryByRole('heading', { name: 'Language and time' })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Calendar' })).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Profile' })).toBeVisible()
  // The navigation gives way to the results while there is a query.
  expect(screen.queryByRole('navigation', { name: 'Settings' })).not.toBeInTheDocument()

  // Screen readers hear how many results there are; the box names the list it filters.
  const sidebar = search.closest<HTMLElement>('[data-slot=sidebar]')!
  const status = within(sidebar).getByRole('status')
  expect(status).toHaveTextContent(
    `Results: ${results().querySelectorAll('[data-search-result]').length}`,
  )
  expect(document.getElementById(search.getAttribute('aria-controls') ?? '')).toContainElement(
    results(),
  )
  await userEvent.clear(search)
  await userEvent.type(search, 'zzqq')
  await waitFor(() => expect(status).toHaveTextContent('No matching settings'))
  expect(screen.getByText('No matching settings', { selector: 'p' })).toBeVisible()
  // Esc clears the search before it would close the dialog, and the navigation is back.
  await userEvent.keyboard('{Escape}')
  expect(search).toHaveValue('')
  expect(screen.getByRole('navigation', { name: 'Settings' })).toBeInTheDocument()
})

test('the index is built once for the levels listed, not again on every key', async () => {
  // A section whose help line counts how often it is read: building the index reads it.
  const read = vi.fn<() => string>(() => 'Counted help line')
  const probe = defineModule({
    id: 'probe',
    kind: 'core',
    name: () => 'Probe',
    description: () => 'Probe',
    icon: Settings2,
    settingsSections: [
      {
        id: 'probe',
        level: 'account',
        group: 'preferences',
        title: () => 'Probe',
        description: read,
        icon: Settings2,
        order: 99,
        component: preloadable(async () => ({ default: () => null })),
        search: null,
      },
    ],
  })
  mount('/?settings=account/account', [...builtInModules, probe])
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'p')
  const list = await screen.findByRole('navigation', { name: 'Search results' })
  await within(list).findByRole('button', { name: /^Probe/ })
  const once = read.mock.calls.length
  expect(once).toBeGreaterThan(0)
  await userEvent.type(search, 'robe')
  expect(within(results()).getByRole('button', { name: /^Probe/ })).toBeInTheDocument()
  expect(read).toHaveBeenCalledTimes(once)
})

test('a search index that cannot be built (a broken schema) still gives results, not endless loading', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // A form under a switch, whose schema the server sends broken: reading it throws.
  server.use(
    http.get(`${API}/me/settings-schemas`, () =>
      HttpResponse.json({
        items: [{ namespace: 'probe', levels: ['account'], json_schema: null }],
      }),
    ),
    http.get(`${API}/me/settings/probe`, () =>
      HttpResponse.json({ namespace: 'probe', values: {}, scope_type: 'account' }),
    ),
  )
  const probe = defineModule({
    id: 'probe',
    kind: 'core',
    name: () => 'Probe',
    description: () => 'Probe',
    icon: Settings2,
    settingsSections: [
      {
        id: 'probe',
        level: 'account',
        group: 'preferences',
        title: () => 'Probe',
        icon: Settings2,
        order: 99,
        component: preloadable(async () => ({ default: () => null })),
        search: async () => [{ namespace: 'probe', fields: { when: { detail: 'enabled' } } }],
      },
    ],
  })
  mount('/?settings=account/account', [...builtInModules, probe])
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'probe')
  const list = await screen.findByRole('navigation', { name: 'Search results' })
  expect(await within(list).findByRole('button', { name: /^Probe/ })).toBeInTheDocument()
  expect(screen.queryByText('Loading…', { selector: 'p' })).not.toBeInTheDocument()
})

test('a read that never answers holds search up for SHORT_WAIT_MS at most, then counts as shown', async () => {
  // Whether another device is signed in decides whether "Sign out all other devices" is found;
  // here that read never answers (a slow server, or offline: TanStack Query pauses it).
  let asked = () => {}
  const sessionsAsked = new Promise<void>((resolve) => {
    asked = resolve
  })
  server.use(
    http.get(`${API}/account/sessions`, () => {
      asked()
      return new Promise<never>(() => undefined)
    }),
  )
  mount('/?settings=account/preferences')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeVisible()
  // From here time stands still until the test moves it (only the timers are faked, so the
  // page's own work goes on; no userEvent or findBy: they wait on timers themselves).
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => search.focus())
    fireEvent.change(search, { target: { value: 'other devices' } })
    // While the index's sources are not in: a loading line, also for screen readers.
    expect(screen.getByText('Loading…', { selector: 'p' })).toBeVisible()
    const sidebar = search.closest<HTMLElement>('[data-slot=sidebar]')!
    expect(within(sidebar).getByRole('status')).toHaveTextContent('Loading…')
    // The clock moves only once the row's check has asked: the sections' rows and the checks
    // before it are in by then (they load without timers), so only the unanswered read is cut.
    await act(() => sessionsAsked)
    await act(() => vi.advanceTimersByTimeAsync(SHORT_WAIT_MS))
    // Not known: shown, so the result is there rather than nothing at all.
    expect(
      within(results()).getByRole('button', { name: /Sign out all other devices/ }),
    ).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'theme' } })
    expect(within(results()).getByRole('button', { name: /^Theme/ })).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('search matches the other language and pinyin initials too', async () => {
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.click(search)
  for (const query of ['theme', '主题', 'zt']) {
    await userEvent.clear(search)
    await userEvent.type(search, query)
    expect(
      await within(results()).findByRole('button', { name: /^Theme/ }, { timeout: 5000 }),
    ).toBeInTheDocument()
  }
})

test('opening a result shows its group, then highlights and focuses its row; the query stays', async () => {
  const router = mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'theme')
  await userEvent.click(await within(results()).findByRole('button', { name: /^Theme/ }))

  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'account/preferences' }),
  )
  expect(router.state.location.hash).toBe('appearance.theme')
  const row = await waitFor(() => {
    const element = document.getElementById('appearance.theme')
    expect(element).toHaveAttribute('data-search-target')
    return element!
  })
  expect(within(row).getByText('Theme')).toBeInTheDocument()
  // Its control takes the focus: the selected theme.
  await waitFor(() => expect(row).toContainElement(document.activeElement as HTMLElement))
  expect(document.activeElement).toHaveAttribute('aria-checked', 'true')
  expect(search).toHaveValue('theme')
  expect(within(results()).getByRole('button', { name: /^Theme/ })).toHaveAttribute(
    'aria-current',
    'true',
  )
})

test('a result folded away under More is unfolded, also when it is opened a second time', async () => {
  server.use(...theOtherState())
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'small tasks')
  const result = await within(results()).findByRole('button', { name: /^Small tasks/ })
  const box = { name: 'Model for Small tasks' }
  await userEvent.click(result)
  expect(await screen.findByRole('combobox', box)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  await waitFor(() => expect(screen.queryByRole('combobox', box)).not.toBeInTheDocument())
  await userEvent.click(result)
  expect(await screen.findByRole('combobox', box)).toBeVisible()
  // React knows as well: it folds again.
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  await waitFor(() => expect(screen.queryByRole('combobox', box)).not.toBeInTheDocument())
})

test('the arrow keys move from the search box through the results, Enter opens one', async () => {
  const router = mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'time')
  const found = await within(results()).findAllByRole('button')
  expect(found.length).toBeGreaterThan(1)

  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(found[0])
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(found[1])
  await userEvent.keyboard('{ArrowUp}{ArrowUp}')
  expect(document.activeElement).toBe(search)

  // Enter in the box opens the first result.
  const first = found[0]!.textContent
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(router.state.location.hash).not.toBe(''))
  expect(within(results()).getByRole('button', { current: true }).textContent).toBe(first)
})

test('the results are one Tab stop, like the navigation they replace', async () => {
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'time')
  const found = await within(results()).findAllByRole('button')
  expect(found.length).toBeGreaterThan(1)
  // Tab (past the box's clear button) goes to the first result, and Tab again leaves the list;
  // the arrows move inside it.
  expect(found.filter((button) => button.tabIndex === 0)).toEqual([found[0]])
  await userEvent.tab()
  expect(document.activeElement).toHaveAccessibleName('Clear search')
  await userEvent.tab()
  expect(document.activeElement).toBe(found[0])
  await userEvent.tab()
  expect(results()).not.toContainElement(document.activeElement as HTMLElement)
  // Once one is opened, it is the one Tab goes to.
  await userEvent.click(found[1]!)
  await waitFor(() => expect(found[1]).toHaveAttribute('aria-current', 'true'))
  expect(
    within(results())
      .getAllByRole('button')
      .filter((b) => b.tabIndex === 0),
  ).toEqual([found[1]])
})

test('Esc on a result empties the search and goes back to the box; the dialog stays open', async () => {
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'theme')
  await within(results()).findAllByRole('button')
  await userEvent.keyboard('{ArrowDown}')
  expect(results()).toContainElement(document.activeElement as HTMLElement)

  await userEvent.keyboard('{Escape}')
  expect(search).toHaveValue('')
  expect(document.activeElement).toBe(search)
  expect(screen.getByRole('navigation', { name: 'Settings' })).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('search leaves out the rows that do not show here: without a provider, no AI task', async () => {
  // No provider and no model of the server's (the handlers above): the models section lists no
  // task, so a word only a task's row holds finds nothing.
  mount('/?settings=account/account')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'handwritten')
  expect(await screen.findByText('No matching settings', { selector: 'p' })).toBeVisible()
  // The section itself is still found.
  await userEvent.clear(search)
  await userEvent.type(search, 'models')
  expect(
    await within(results()).findByRole('button', { name: /^Models in use/ }),
  ).toBeInTheDocument()
})

test('a plugin installed while settings are open is found without opening them again', async () => {
  const plugin = defineModule({
    id: 'probe',
    kind: 'core',
    name: () => 'Probe',
    description: () => 'Probe',
    icon: Settings2,
    settingsSections: [
      {
        id: 'probe',
        level: 'account',
        group: 'preferences',
        title: () => 'Probe',
        icon: Settings2,
        order: 99,
        component: preloadable(async () => ({ default: () => null })),
        search: async () => [{ id: 'zebra', label: () => 'Zebra crossing' }],
      },
    ],
  })
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/?settings=account/account'] }),
  })
  const app = (modules: readonly ModuleManifest[]) => (
    <ModuleRegistry value={modules}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>
  )
  const { rerender } = render(app(builtInModules))
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'zebra')
  expect(await screen.findByText('No matching settings', { selector: 'p' })).toBeVisible()

  rerender(app([...builtInModules, plugin]))
  expect(await screen.findByRole('button', { name: /Zebra crossing/ })).toBeInTheDocument()
})

const lmsConnection = (programIds: string[]) => ({
  id: 'k1',
  provider: 'canvas',
  display_name: 'U of T Quercus',
  config: {},
  credentials_hint: {},
  has_credentials: true,
  account_name: 'Ada Student',
  status: 'connected',
  last_checked_at: null,
  last_error_code: null,
  program_ids: programIds,
  link_count: programIds.length,
  created_at: '2026-09-01T10:00:00Z',
  updated_at: '2026-09-01T10:00:00Z',
})

const caldav = (available: boolean) =>
  http.get(`${API}/programs/p1/caldav-connections`, () =>
    HttpResponse.json({
      available,
      server_url: available ? 'https://example.test/caldav/' : '',
      username: available ? 'ada' : '',
      items: [],
      task_notifications: false,
    }),
  )

/** What the Program, term and course sections read in both states below. */
const gradingHandlers = (basis: 'percentage' | 'pass_fail') => [
  http.get(`${API}/programs/:id/imports`, () =>
    HttpResponse.json({ items: [], next_cursor: null }),
  ),
  http.get(`${API}/programs/p1/grading-scale`, () => HttpResponse.json(gradingScale())),
  http.get(`${API}/grading/scale-presets`, () => HttpResponse.json({ items: [] })),
  http.get(`${API}/courses/c1/gradebook`, () =>
    HttpResponse.json(gradebook({ result: { ...gradebook().result, basis } })),
  ),
]

/** Every switch of every form on, so what sits under one shows. */
const everySwitchOn = (schemas: readonly SettingsSchemaOut[]) =>
  http.get(`${API}/me/settings/:namespace`, ({ params, request }) => {
    const search = new URL(request.url).searchParams
    const schema = schemas.find((item) => item.namespace === params.namespace)
    const properties = (schema?.json_schema.properties ?? {}) as Record<string, { type: string }>
    return HttpResponse.json({
      namespace: params.namespace,
      scope_type: search.get('scope_type') ?? 'account',
      scope_id: search.get('scope_id'),
      values: Object.fromEntries(
        Object.entries(properties)
          .filter(([, field]) => field.type === 'boolean')
          .map(([key]) => [key, true]),
      ),
      sources: {},
      inherited: {},
    })
  })

/**
 * One state for the test below: no Google sign-in, no AI provider, a graded course, the Program
 * bound to a platform and the course linked and syncing (its own rows and the materials form both
 * show), no CalDAV server, a browser without notifications, every switch on.
 */
function boundToAPlatform(schemas: readonly SettingsSchemaOut[]) {
  const connection = lmsConnection(['p1'])
  return [
    everySwitchOn(schemas),
    ...gradingHandlers('percentage'),
    caldav(false),
    http.get(`${API}/programs/p1/lms/courses`, () =>
      HttpResponse.json({ connection_id: 'k1', provider: 'canvas', truncated: false, items: [] }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection] })),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({ program_id: 'p1', connection_id: 'k1', connection, link_count: 1 }),
    ),
    http.get(`${API}/programs/p1/lms/sync/summary`, () => HttpResponse.json({ synced_at: null })),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({
        course_id: 'c1',
        program_connection_id: 'k1',
        materials: { local: 0, online: 0 },
        link: {
          id: 'l1',
          course_id: 'c1',
          program_id: 'p1',
          connection_id: 'k1',
          provider: 'canvas',
          external_course_id: '101',
          features: [],
          external_code: 'APS105H1',
          external_name: 'Computer Fundamentals',
          external_term: '2026 Fall',
          web_url: 'https://q.utoronto.ca/courses/101',
          sync_enabled: true,
          synced_at: null,
          sync_state: 'ok',
          created_at: '2026-09-01T10:00:00Z',
        },
      }),
    ),
  ]
}

/**
 * The other state, showing what the first does not: Google sign-in, another signed-in device, an
 * AI provider, a pass/fail course, a Program not bound to the platform it could be, materials
 * left from an earlier sync, a backup waiting to be restored, a CalDAV server, a browser that can
 * get notifications (`withNotifications`), the desktop app around the page, every switch off.
 */
function theOtherState() {
  const session = (id: string, here: boolean) => ({
    id,
    kind: 'web',
    user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0 Safari/537.36',
    ip: '1.2.3.4',
    created_at: '2026-01-01T00:00:00Z',
    last_used_at: '2026-01-02T10:00:00Z',
    expires_at: '2026-02-01T00:00:00Z',
    current: here,
  })
  const provider = {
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
  }
  const backup = {
    id: 'i1',
    status: 'uploaded',
    size_bytes: 1000,
    preview: {
      exported_at: '2026-01-10T08:00:00Z',
      app_version: '0.1.0',
      include_files: false,
      files_bytes: 0,
      counts: {},
      programs: [{ id: 'p1', name: 'Engineering', term_count: 1, course_count: 1 }],
      quota_exceeded: false,
      unknown_modules: [],
    },
    report: null,
    error_code: null,
    job_id: null,
    created_at: '2026-01-15T12:00:00Z',
    expires_at: '2026-01-16T12:00:00Z',
  }
  return [
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: 'cid' })),
    http.get(`${API}/account/sessions`, () =>
      HttpResponse.json({ items: [session('s1', true), session('s2', false)] }),
    ),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: [provider] })),
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [],
        usage_limit: {
          monthly_limit_usd: null,
          spent_usd: 0,
          reached: false,
          resets_on: '2026-02-01',
        },
        local: [
          {
            purpose: 'embedding',
            models: ['multilingual-e5-small'],
            default: 'multilingual-e5-small',
            downloaded: [],
            sizes: {},
            downloading: [],
            download_job: null,
          },
        ],
      }),
    ),
    http.get(`${API}/ai/providers/:id/models`, () =>
      HttpResponse.json({ items: [], manual_entry: true }),
    ),
    http.get(`${API}/ai/assignments`, () =>
      HttpResponse.json({
        items: AI_PURPOSES.map((purpose) => ({
          purpose,
          provider_id: null,
          model: null,
          params: {},
          recommended: null,
        })),
      }),
    ),
    http.post(`${API}/me/ui-state\\:get`, () =>
      HttpResponse.json({ items: { 'portability.restore': 'i1', ...settingUp().uiState } }),
    ),
    http.get(`${API}/me/imports/:id`, () => HttpResponse.json(backup)),
    http.get(`${API}/me/lms/materials/held`, () =>
      HttpResponse.json({ courses: 1, local: 2, online: 0 }),
    ),
    http.get(`${API}/me/notifications/config`, () =>
      HttpResponse.json({ public_key: 'k', app_on: false }),
    ),
    ...gradingHandlers('pass_fail'),
    caldav(true),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [lmsConnection([])] })),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({ program_id: 'p1', connection_id: null, connection: null, link_count: 0 }),
    ),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({
        course_id: 'c1',
        program_connection_id: null,
        materials: null,
        link: null,
      }),
    ),
  ]
}

/** Runs `run` in a browser that can get notifications, not asked yet (jsdom has no Web Push). */
async function withNotifications<T>(run: () => Promise<T>): Promise<T> {
  const pending = new Promise<never>(() => {})
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: () => pending,
      ready: pending,
      addEventListener() {},
      removeEventListener() {},
    },
  })
  vi.stubGlobal('PushManager', {})
  vi.stubGlobal('Notification', { permission: 'default' })
  try {
    return await run()
  } finally {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  }
}

/** Onboarding that made its Program stays on screen: a page with little of its own to load. */
const settingUp = () => ({ ...defaultWorld(), uiState: { 'onboarding.program_id': 'p1' } })

/**
 * Opens every group of every level in one state and compares the index with the pane: what the
 * index offers is there to open, and every row on screen is in the index (or says it is left
 * out). Returns the problems and the rows the index offered.
 */
async function compareIndexWithPane(state: readonly HttpHandler[], page = '/onboarding?') {
  const namespaces = await sectionNamespaces()
  // The namespaces the sections read: a form of one search is not told about has no schema
  // here and shows nothing, so it is caught by its read instead.
  const read = new Set<string>()
  server.use(
    http.get(`${API}/me/settings/:namespace`, ({ params }) => {
      read.add(String(params.namespace))
    }),
    ...state,
    http.get(`${API}/me/settings-schemas`, () =>
      HttpResponse.json({ items: schemasFromTexts(namespaces) }),
    ),
    ...academicsHandlers(settingUp()),
  )
  const scopes = {
    account: undefined,
    program: { kind: 'program', programId: 'p1' },
    term: { kind: 'term', programId: 'p1', termId: 't2' },
    course: { kind: 'course', programId: 'p1', courseId: 'c1' },
  } as const
  const router = mount(`${page}settings=account/account`)
  await screen.findByRole('navigation', { name: 'Settings' })
  const contributions = builtInModules
    .flatMap((module) => module.settingsSections ?? [])
    .filter((section) => section.shown?.(user) ?? true)
  const queryClient = newQueryClient()
  const data = await loadSearchData(contributions, scopes, queryClient)
  const offered = new Set<string>()
  const problems: string[] = []
  for (const level of ['account', 'program', 'term', 'course'] as const) {
    for (const group of buildNavigation(contributions, level)) {
      const scope = scopes[level]
      const scopeId =
        scope?.kind === 'program'
          ? scope.programId
          : scope && (scope.kind === 'term' ? scope.termId : scope.courseId)
      await act(() =>
        router.history.replace(
          `${page}settings=${level}/${group.id}${scopeId ? `&scope=${scopeId}` : ''}`,
        ),
      )
      const pane = await waitFor(() => {
        const found = document.getElementById(group.sections[0]!.id)?.closest('main')
        expect(found).toBeTruthy()
        return found!
      })
      const sections = group.sections.filter((section) => !data.hidden.has(section.id))
      // Forward: what the index offers is there to open.
      const expected = sections.flatMap((section) =>
        sectionRows(section, data).map((row) => ({
          id: `${section.id}.${row.id}`,
          title: row.title,
        })),
      )
      for (const { id } of expected) offered.add(id)
      const missing = () => expected.filter(({ id }) => document.getElementById(id) === null)
      // Waits until all are there; what is still missing after that is reported below.
      await waitFor(() => {
        if (missing().length > 0) throw new Error('not yet')
      }).catch(() => undefined)
      for (const { id } of missing()) problems.push(`${id}: not on screen`)
      for (const { id, title } of expected) {
        const text = document.getElementById(id)?.textContent
        if (text != null && !text.includes(title)) problems.push(`${id}: not "${title}"`)
      }
      for (const section of group.sections) {
        const element = document.getElementById(section.id)
        // A section the index leaves out shows nothing (`SectionFrame` hides it when empty).
        if (data.hidden.has(section.id)) {
          if (element?.querySelector(':scope > div:not(:empty)')) {
            problems.push(`${section.id}: left out of the index, but shows`)
          }
          continue
        }
        offered.add(section.id)
        const rows = sectionRows(section, data)
        // Backward: a searchable section's every row and block is in the index, or says it is
        // left out; a row inside a block or row that does is covered by it (a scale's bands). A
        // section with `search: null` leaves out all of its own.
        if (section.search === null) continue
        for (const row of element?.querySelectorAll('[data-settings-row], [data-settings-block]') ??
          []) {
          const id = row.getAttribute('data-search-id')
          const covered = row.parentElement?.closest('[data-search-id], [data-search-skip]')
          if (id === null && !row.hasAttribute('data-search-skip') && !covered) {
            problems.push(`${section.id}: "${row.textContent?.slice(0, 40)}" has no searchId`)
          } else if (id !== null && !rows.some((found) => found.id === id)) {
            problems.push(`${section.id}.${id}: not in the index`)
          }
        }
      }
      // A result opens `#<id>`: two elements with one id would open the wrong one.
      const ids = [...pane.querySelectorAll('[id]')].map((element) => element.id)
      for (const twice of new Set(ids.filter((id, at) => ids.indexOf(id) !== at))) {
        problems.push(`${level}/${group.id}: #${twice} twice`)
      }
    }
  }
  for (const namespace of read) {
    if (!namespaces.includes(namespace)) problems.push(`${namespace}: a form not declared`)
  }
  cleanup()
  return { problems, offered, data }
}

test('in two states between them showing every row, the index offers exactly what the pane shows', async () => {
  const schemas = schemasFromTexts(await sectionNamespaces())
  const first = await compareIndexWithPane(boundToAPlatform(schemas))
  // The desktop app, which shows the settings in a window of their own.
  installApp()
  const second = await withNotifications(() =>
    compareIndexWithPane(theOtherState(), '/window/settings?program=p1&'),
  )
  expect(first.problems).toEqual([])
  expect(second.problems).toEqual([])
  // Every section and row that shows only in some states shows in one of the two, so each
  // `available` above was checked against the pane at least once.
  const everything = {
    ...first.data,
    rows: new Map([...first.data.rows, ...second.data.rows]),
    hidden: new Set<string>(),
  }
  const all = builtInModules
    .flatMap((module) => module.settingsSections ?? [])
    .filter(isNavigable)
    .flatMap((section) => [
      section.id,
      ...sectionRows(section, everything).map((row) => `${section.id}.${row.id}`),
    ])
  const neither = all.filter((id) => !first.offered.has(id) && !second.offered.has(id))
  expect(neither).toEqual([])
}, 120_000)

test("another course picked while typing: its results wait for its own data, not the last one's", async () => {
  // APS105 (c1) is graded pass/fail, so it has a pass mark; MAT188 (c2) is graded on percentages,
  // and its gradebook answers when the test says so.
  let answer = () => undefined as void
  const answered = new Promise<void>((resolve) => {
    answer = resolve
  })
  server.use(
    http.get(`${API}/courses/c2/gradebook`, async () => {
      await answered
      return HttpResponse.json(gradebook())
    }),
    http.get(`${API}/courses/c2/lms-link`, () =>
      HttpResponse.json({
        course_id: 'c2',
        program_connection_id: null,
        materials: null,
        link: null,
      }),
    ),
    ...theOtherState(),
    ...academicsHandlers(settingUp()),
  )
  const router = mount('/onboarding?settings=course/general&scope=c1')
  const search = await screen.findByRole('searchbox', { name: 'Search settings' })
  await userEvent.type(search, 'pass mark')
  expect(await within(results()).findByRole('button', { name: /Pass mark/ })).toBeInTheDocument()

  await act(() => router.history.replace('/onboarding?settings=course/general&scope=c2'))
  // What shows in APS105 says nothing about MAT188: no pass mark from it, a loading line instead.
  expect(screen.queryByRole('button', { name: /Pass mark/ })).not.toBeInTheDocument()
  expect(screen.getByText('Loading…', { selector: 'p' })).toBeVisible()
  answer()
  expect(await screen.findByText('No matching settings', { selector: 'p' })).toBeVisible()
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
