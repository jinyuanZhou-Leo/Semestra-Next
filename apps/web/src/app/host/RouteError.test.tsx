import { QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { ApiError } from '@/app/api'
import { preloadable } from '@/app/extensions'
import { newQueryClient } from '@/test-utils'
import { RouteError } from './RouteError'

test('a page whose loader fails shows the error and a retry inside the layout, not instead of it', async () => {
  let failing = true
  const root = createRootRoute({ component: Outlet })
  const shell = createRoute({
    getParentRoute: () => root,
    id: 'shell',
    component: () => (
      <>
        <nav>Sidebar</nav>
        <Outlet />
      </>
    ),
  })
  const page = createRoute({
    getParentRoute: () => shell,
    path: '/routines',
    loader: () => {
      if (failing) throw new ApiError('network', {}, 0)
    },
    component: () => <h1>Routines</h1>,
  })
  const router = createRouter({
    routeTree: root.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ['/routines'] }),
    defaultErrorComponent: RouteError,
  })
  render(
    <QueryClientProvider client={newQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach the server")
  expect(screen.getByText('Sidebar')).toBeInTheDocument()
  failing = false
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('heading', { name: 'Routines' })).toBeInTheDocument()
  expect(screen.getByText('Sidebar')).toBeInTheDocument()
})

test('retry loads again the code of a component the page renders itself, not just the route', async () => {
  let attempts = 0
  const Page = preloadable(async () => {
    attempts += 1
    if (attempts === 1) throw new Error('NetworkError when attempting to fetch resource')
    return { default: () => <h1>Settings</h1> }
  })
  const root = createRootRoute({ component: Outlet })
  const page = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => (
      <main>
        <Page />
      </main>
    ),
  })
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    defaultErrorComponent: RouteError,
  })
  render(
    <QueryClientProvider client={newQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
  expect(attempts).toBe(2)
})
