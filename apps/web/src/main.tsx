import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './app/api'
import { HOST_KEPT_QUERIES } from './app/host/kept'
import { keepQueries, watchKeptQueries } from './app/kept-queries'
import { QUERY_DEFAULTS } from './app/query-client'
import { RouteError } from './app/host/RouteError'
import { initSentry } from './app/sentry'
import './app/theme.css'
import { routeTree } from './routeTree.gen'

void initSentry()

const queryClient = new QueryClient({ defaultOptions: QUERY_DEFAULTS })
// What was shown last time shows at once when the app is opened again (before any read starts).
keepQueries(HOST_KEPT_QUERIES)
watchKeptQueries(queryClient)
const router = createRouter({
  routeTree,
  context: { queryClient },
  // Hovering or focusing a link loads the next page's code (see `preloadPage`); the query cache
  // decides what is fresh, so the router keeps no copy of its own.
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  // While the next page's code loads the current page stays on screen, with NavigationProgress
  // along the top; no pending component, so the router never swaps the page for a blank one.
  defaultPendingComponent: undefined,
  // A loader or page that throws shows the error where the page would be (the shell stays).
  defaultErrorComponent: RouteError,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

// The boot screen in index.html stays until the first page has rendered (and painted).
const stopBoot = router.subscribe('onRendered', () => {
  stopBoot()
  requestAnimationFrame(() => document.getElementById('boot')?.remove())
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
