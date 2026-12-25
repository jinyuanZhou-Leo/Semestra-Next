import { QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Suspense } from 'react'
import { expect, test } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, newQueryClient, server, user } from '@/test-utils'
import { OwnWindow, preloadOwnWindow } from './OwnWindow'

// Alone in its file: nothing else may have loaded the page before.
test('the code of a window is there before its page renders: React would hold back a late one', async () => {
  await preloadOwnWindow('settings')
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    ...academicsHandlers(defaultWorld()),
  )
  const queryClient = newQueryClient()
  const root = createRootRoute({
    component: () => (
      <Suspense fallback="waiting">
        <OwnWindow kind="settings" />
      </Suspense>
    ),
  })
  const router = createRouter({ routeTree: root, history: createMemoryHistory() })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  )
  expect(screen.queryByText('waiting')).not.toBeInTheDocument()
})
