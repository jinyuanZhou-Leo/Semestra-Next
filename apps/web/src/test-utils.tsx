import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, render } from '@testing-library/react'
import { setupServer } from 'msw/node'
import type { ReactElement } from 'react'
import { afterAll, afterEach } from 'vitest'
import '@/app/api'
import { queryDefaults } from '@/app/query-client'
import { ThemeProvider } from '@/app/theme'
import { resetUiPrefs } from '@/app/ui-pref'

export const API = 'http://localhost:8000'

export const server = setupServer()

// A request without a handler fails the test that made it, instead of only logging (the test
// then ran against a network error it didn't mean to test). Give the screen every endpoint it
// calls; `academicsHandlers` covers the signed-in shell.
const unhandled: string[] = []
server.events.on('request:unhandled', ({ request }) => {
  unhandled.push(`${request.method} ${request.url}`)
})
function reportUnhandled() {
  const found = unhandled.splice(0)
  if (found.length > 0) throw new Error(`Requests without a handler:\n${found.join('\n')}`)
}
afterEach(reportUnhandled)
// A request the file's last test set off as it ended arrives after that test's check: it fails
// the file here, instead of going unreported (2.19.0: the phone's to-do lists in announcements).
afterAll(reportUnhandled)

/**
 * The clients the test made, emptied after it: a request still going stops then (`forQueryFn`)
 * instead of reaching the next test's handlers. So do UI state changes still waiting for their
 * save delay: sent later, they would land in the next test's backend (a list picked at the end
 * of one test opened the next test's page on that list).
 */
const clients = new Set<QueryClient>()
afterEach(() => {
  // Unmounted first (`cleanup` runs again in test-setup, doing nothing then): a query emptied
  // while a component still reads it would be fetched again.
  cleanup()
  for (const client of clients) {
    client.clear()
    resetUiPrefs(client)
  }
  clients.clear()
})

export function newQueryClient() {
  const defaults = queryDefaults()
  const client = new QueryClient({
    defaultOptions: {
      queries: { ...defaults.queries, retry: false },
      mutations: { ...defaults.mutations, retry: false },
    },
  })
  clients.add(client)
  return client
}

export function renderWithQuery(ui: ReactElement, queryClient = newQueryClient()) {
  return {
    queryClient,
    ...render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>),
  }
}

export const user = {
  id: 'u1',
  email: 'ada@example.com',
  display_name: 'Ada',
  avatar_url: null,
  locale: 'en',
  has_password: true,
  has_passkey: false,
  signs_in: true,
  reachable: true,
  connectable: true,
  connect_origin: null,
  identities: [],
  created_at: '2026-01-01T00:00:00Z',
}

export function apiError(code: string, status: number, params: Record<string, unknown> = {}) {
  return { status, body: { error: { code, params, request_id: 'r' } } }
}

/** Renders `ui` as the index route of a throwaway router (needed by <Link> and navigation). */
export function renderWithRouter(
  ui: ReactElement,
  queryClient = newQueryClient(),
  /** Render under a route with params instead of `/`, e.g. `{ path: '/p/$programId', at: '/p/p1' }`. */
  route: { path: string; at: string } = { path: '/', at: '/' },
) {
  const root = createRootRoute({ component: Outlet })
  const index = createRoute({ getParentRoute: () => root, path: route.path, component: () => ui })
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: [route.at] }),
    // Only that route exists here; a navigation elsewhere (sign-out to /login, say) leaves this marker,
    // so a test that ends up somewhere unexpected can see it.
    defaultNotFoundComponent: () => <p data-testid="not-found">Not found</p>,
  })
  return {
    queryClient,
    router,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    ),
  }
}
