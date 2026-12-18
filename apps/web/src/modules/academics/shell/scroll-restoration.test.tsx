import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { expect, test } from 'vitest'
import { useScrollRestoration } from './scroll-restoration'

function Shell() {
  const scroller = useRef<HTMLDivElement>(null)
  useScrollRestoration(scroller)
  return (
    <div ref={scroller} data-testid="scroller">
      <Outlet />
    </div>
  )
}

const VIEWPORT = 100

/** A link or button navigating: a new history entry, once the router has settled on it. */
async function push(
  router: {
    history: { push: (to: string) => void }
    state: { location: { href: string }; status: string }
  },
  to: string,
) {
  act(() => router.history.push(to))
  await waitFor(() => {
    expect(router.state.location.href).toBe(to)
    expect(router.state.status).toBe('idle')
  })
}

/** jsdom has no layout: a scroller that clamps `scrollTop` to the content height set by the test. */
async function mount() {
  const root = createRootRoute({ component: Shell })
  const page = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>page {path}</p> })
  const router = createRouter({
    routeTree: root.addChildren([page('/'), page('/a'), page('/b')]),
    history: createMemoryHistory({ initialEntries: ['/a'] }),
  })
  render(<RouterProvider router={router} />)
  const scroller = await screen.findByTestId('scroller')
  const content = { height: 5000 }
  let top = 0
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, content.height - VIEWPORT))
    },
  })
  return { router, scroller, content }
}

test('a new page opens at the top, and Back puts the old one back where it was left', async () => {
  const { router, scroller } = await mount()
  scroller.scrollTop = 700
  await push(router, '/b')
  expect(scroller.scrollTop).toBe(0)
  await push(router, '/a')
  expect(scroller.scrollTop).toBe(0)
  scroller.scrollTop = 300
  await push(router, '/b')
  scroller.scrollTop = 40
  act(() => router.history.back())
  await waitFor(() => expect(scroller.scrollTop).toBe(300))
  // Forward again: the page left at 40 is back at 40.
  act(() => router.history.forward())
  await waitFor(() => expect(router.state.location.pathname).toBe('/b'))
  await waitFor(() => expect(scroller.scrollTop).toBe(40))
})

test('opening something with only the search (settings, a file) does not move the page', async () => {
  const { router, scroller } = await mount()
  scroller.scrollTop = 700
  await push(router, '/a?settings=account')
  expect(scroller.scrollTop).toBe(700)
  await push(router, '/a?settings=account#part')
  expect(scroller.scrollTop).toBe(700)
  // Back from there is the same page again: still not moved.
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.hash).toBe(''))
  expect(scroller.scrollTop).toBe(700)
})

test('the position of a page that is still short is restored once it has grown tall enough', async () => {
  const { router, scroller, content } = await mount()
  scroller.scrollTop = 700
  await push(router, '/b')
  content.height = 300 // a skeleton: too short to hold 700
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
  expect(scroller.scrollTop).toBe(200)
  content.height = 5000
  await waitFor(() => expect(scroller.scrollTop).toBe(700))
})

test('a user who scrolls while a position is being restored is not pulled back', async () => {
  const { router, scroller, content } = await mount()
  scroller.scrollTop = 700
  await push(router, '/b')
  content.height = 300
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
  scroller.scrollTop = 50
  act(() => {
    scroller.dispatchEvent(new WheelEvent('wheel'))
  })
  content.height = 5000
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(scroller.scrollTop).toBe(50)
})
