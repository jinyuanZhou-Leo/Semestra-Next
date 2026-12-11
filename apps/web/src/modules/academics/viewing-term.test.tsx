import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { newQueryClient, server } from '@/test-utils'
import { useCurrentTerm } from './current-term'
import { academicsHandlers, course, defaultWorld, term } from './test-data'
import { TermDayWatch } from './TermDayWatcher'
import { viewedTerm } from './viewing-term'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

test("a course's address asks for the course's term, not the current one", async () => {
  const world = defaultWorld()
  // Fall 2025 is over; the course only ran in it, and the address says nothing more.
  world.courses.push(course({ id: 'c4', code: 'CSC108H1', term_ids: ['t1'] }))
  server.use(...academicsHandlers(world))
  const queryClient = newQueryClient()
  expect((await viewedTerm(queryClient, 'p1', '/p/p1/c/c4'))?.id).toBe('t1')
  // A year-long course opened from a term's page shows that term.
  expect((await viewedTerm(queryClient, 'p1', '/p/p1/c/c3', 't1'))?.id).toBe('t1')
  expect((await viewedTerm(queryClient, 'p1', '/p/p1/c/c3'))?.id).toBe('t2')
  // Elsewhere nothing is asked for.
  expect((await viewedTerm(queryClient, 'p1', '/p/p1/today'))?.id).toBe('t2')
})

test('a page left open past midnight reads the terms again: the term that started is current, and the week is the new one', async () => {
  const world = defaultWorld() // the Program is in America/Toronto
  // Before the day changes no term is current: t1, which starts tomorrow, is the next one.
  world.terms = [
    term({ id: 't1', start_date: '2026-09-01', end_date: '2026-12-20' }),
    term({ id: 't2', start_date: '2027-01-05', end_date: '2027-04-30' }),
  ]
  server.use(...academicsHandlers(world))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-01T03:59:40Z')) // 23:59:40 on August 31st in Toronto
  // The timer that watches the day (30 s); the test fires it instead of waiting.
  const ticks: (() => void)[] = []
  const realSetInterval = window.setInterval.bind(window)
  vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
    ticks.push(fn)
    return realSetInterval(fn, ms)
  }) as typeof window.setInterval)
  const queryClient = newQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  // Every term the hook has shown, in order: the sidebar must never flash another one.
  const shown: string[] = []
  const { result } = renderHook(
    () => {
      const current = useCurrentTerm('p1')
      if (current.term) shown.push(current.term.id)
      return current
    },
    {
      wrapper: ({ children }) =>
        wrapper({
          children: (
            <>
              <TermDayWatch programId="p1" />
              {children}
            </>
          ),
        }),
    },
  )
  await waitFor(() => expect(result.current.term?.id).toBe('t1'))
  expect(result.current.term?.this_week).toBeNull()

  // The server now says what it says for September 1st.
  world.terms = [
    term({
      id: 't1',
      start_date: '2026-09-01',
      end_date: '2026-12-20',
      is_current: true,
      this_week: { start_date: '2026-08-31', end_date: '2026-09-06', number: 1, break_info: null },
    }),
    world.terms[1]!,
  ]
  vi.setSystemTime(new Date('2026-09-01T04:00:10Z')) // 00:00:10 on September 1st in Toronto
  act(() => ticks.forEach((tick) => tick()))
  await waitFor(() => expect(result.current.term?.this_week?.number).toBe(1))
  expect(result.current.term?.id).toBe('t1')
  expect(new Set(shown)).toEqual(new Set(['t1']))
})
