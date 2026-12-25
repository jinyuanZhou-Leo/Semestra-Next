import 'fake-indexeddb/auto'
import { academicsCourseGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import { createStore, keys } from 'idb-keyval'
import { http, HttpResponse } from 'msw'
import { afterAll, expect, it, vi } from 'vitest'
import { API, newQueryClient, renderWithQuery, server } from '@/test-utils'

// Each opening of the app is a fresh copy of the kept-reads modules (`vi.resetModules`), as a
// page load is: what one page named does not carry over to the next.

afterAll(() => vi.useRealTimers())

function Course() {
  const course = useQuery(academicsCourseGetOptions({ path: { course_id: 'c1' } }))
  return <p>{course.data?.code ?? 'loading'}</p>
}

/** Answers the course read with `code`, held until `release` when `held`. */
function serve(code: string, { held = false } = {}) {
  let release = () => {}
  const waiting = held ? new Promise<void>((resolve) => (release = resolve)) : null
  server.use(
    http.get(`${API}/courses/:id`, async () => {
      await waiting
      return HttpResponse.json({ code })
    }),
  )
  return { release }
}

/** One page load: `named` says whether the modules have named their reads yet. */
async function visit({ named }: { named: boolean }) {
  vi.resetModules()
  const kept = await import('./kept-queries')
  const queryClient = newQueryClient()
  kept.installKeptQueries(queryClient, [])
  const name = () =>
    kept.keepQueries(['academicsCourseGet'], { sameDay: ['academicsCourseGet'], complete: true })
  if (named) name()
  void kept.loadKeptQueries()
  const claimed = kept.claimKeptQueries('u1', queryClient)
  return { ...renderWithQuery(<Course />, queryClient), name, claimed }
}

async function stored(): Promise<number> {
  const all = await keys(createStore('semestra-kept-queries', 'queries'))
  return all.filter((key) => String(key).includes('academicsCourseGet')).length
}

it("hides yesterday's copy of a read of today before the modules have named it", async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 14, 9, 0))
  serve('Algebra')
  const first = await visit({ named: true })
  await screen.findByText('Algebra')
  await waitFor(async () => expect(await stored()).toBe(1))
  first.unmount()

  // The next morning the read starts before the module registry has loaded (the Program route's
  // loader reads alongside its download): nothing has named it as one of today yet.
  vi.setSystemTime(new Date(2026, 11, 15, 7, 0))
  const { release } = serve('Algebra 2', { held: true })
  await visit({ named: false })
  await waitFor(async () => expect(await stored()).toBe(0))
  expect(screen.getByText('loading')).toBeInTheDocument()
  release()
  expect(await screen.findByText('Algebra 2')).toBeInTheDocument()
})

it('keeps a read the server answered before the modules had named it', async () => {
  serve('Algebra')
  const kept = await visit({ named: false })
  await screen.findByText('Algebra')
  await kept.claimed
  expect(await stored()).toBe(0)
  kept.name()
  await waitFor(async () => expect(await stored()).toBe(1))
})
