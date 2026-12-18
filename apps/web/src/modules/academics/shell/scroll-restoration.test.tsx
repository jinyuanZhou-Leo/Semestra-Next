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
import { afterEach, expect, test, vi } from 'vitest'
import { MAX_REMEMBERED, remember, useScrollRestoration } from './scroll-restoration'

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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Animation frames that run only when the test says so. */
function manualFrames() {
  let next = 1
  const queue = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    queue.set(next, callback)
    return next++
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id))
  return {
    pending: () => queue.size,
    flush() {
      const due = [...queue.values()]
      queue.clear()
      for (const callback of due) callback(performance.now())
    },
  }
}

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
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => <p id={path === '/b' ? 'part' : undefined}>page {path}</p>,
    })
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

test('a new page with a #place opens at the top, then shows the place if the page has it', async () => {
  const { router, scroller } = await mount()
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {
    scroller.scrollTop = 123
  })
  scroller.scrollTop = 700
  await push(router, '/b#part')
  expect(scroller.scrollTop).toBe(123)
  // A place the page does not have: it is at the top, not where the last page was left.
  scroller.scrollTop = 700
  await push(router, '/a#missing')
  expect(scroller.scrollTop).toBe(0)
})

test('the position of a page that is still short is restored once it has grown tall enough', async () => {
  const { router, scroller, content } = await mount()
  scroller.scrollTop = 700
  await push(router, '/b')
  content.height = 300 // a skeleton: too short to hold 700
  const frames = manualFrames()
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
  expect(scroller.scrollTop).toBe(200)
  expect(frames.pending()).toBe(1)
  content.height = 5000
  frames.flush()
  expect(scroller.scrollTop).toBe(700)
  expect(frames.pending()).toBe(0)
})

test('a user who scrolls while a position is being restored is not pulled back', async () => {
  const { router, scroller, content } = await mount()
  scroller.scrollTop = 700
  await push(router, '/b')
  content.height = 300
  const frames = manualFrames()
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
  expect(frames.pending()).toBe(1)
  scroller.scrollTop = 50
  act(() => {
    scroller.dispatchEvent(new WheelEvent('wheel'))
  })
  expect(frames.pending()).toBe(0)
  content.height = 5000
  frames.flush()
  expect(scroller.scrollTop).toBe(50)
})

test('only the most recent entries are remembered', () => {
  const positions = new Map<string, number>()
  for (let i = 0; i < MAX_REMEMBERED + 5; i++) remember(positions, `k${i}`, i)
  expect(positions.size).toBe(MAX_REMEMBERED)
  expect(positions.has('k0')).toBe(false)
  expect(positions.get(`k${MAX_REMEMBERED + 4}`)).toBe(MAX_REMEMBERED + 4)
  // Leaving an entry again makes it the newest, not the next to be forgotten.
  remember(positions, 'k5', 99)
  remember(positions, 'extra', 1)
  expect(positions.get('k5')).toBe(99)
  expect(positions.has('k6')).toBe(false)
})
