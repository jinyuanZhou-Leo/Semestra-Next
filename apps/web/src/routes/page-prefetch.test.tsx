import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, server, user } from '@/test-utils'

// The page's code never arrives, so what the page itself would read never goes out: every read
// below comes from the route starting the page's data.
const { loadCode } = vi.hoisted(() => ({
  loadCode: vi.fn<() => Promise<never>>(() => new Promise<never>(() => {})),
}))
vi.mock('@/app/registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/registry')>()),
  preloadProgramRoute: loadCode,
}))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

/** Requests for every course of the Program and for their grades (the page's table). */
let allCourses = 0
let grades = 0
beforeEach(() => {
  allCourses = 0
  grades = 0
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    http.get(`${API}/programs/:programId/courses`, ({ request }) => {
      if (!new URL(request.url).searchParams.has('term_id')) allCourses += 1
      return undefined // answered below
    }),
    http.get(`${API}/programs/:programId/course-grades`, () => {
      grades += 1
      return HttpResponse.json({ program_id: 'p1', max_points: 4, hide_grades: false, items: [] })
    }),
    ...academicsHandlers(defaultWorld()),
  )
})

// Review 2026-12-16 (V1 §3): a click on a link whose hover preload was still loading took over
// that preload's loader, which had been told it was a hover, so the page's data waited for the
// page to render.
test("a navigation that takes over a hover's loader still starts the page's data", async () => {
  const router = createRouter({
    routeTree,
    context: { queryClient: newQueryClient() },
    history: createMemoryHistory({ initialEntries: ['/p/p1/summary'] }),
  })
  // A hovered "Terms & courses" link loads the page's code and leaves its data for the click
  // (`prefetchTermsAndCourses`).
  void router.preloadRoute({ to: '/p/$programId/academics', params: { programId: 'p1' } })
  await vi.waitFor(() => expect(loadCode).toHaveBeenCalledTimes(1))
  expect({ allCourses, grades }).toEqual({ allCourses: 0, grades: 0 })
  // Its loader is running when the link is clicked.
  void router.navigate({ to: '/p/$programId/academics', params: { programId: 'p1' } })
  await vi.waitFor(() => expect({ allCourses, grades }).toEqual({ allCourses: 1, grades: 1 }))
  // The navigation took over the hover's loader instead of running its own.
  expect(loadCode).toHaveBeenCalledTimes(1)
})
