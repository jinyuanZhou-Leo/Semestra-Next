import { tasksItemCountQueryKey, tasksItemQueryQueryKey } from '@semestra/api-client/react-query'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import { FakeEventSource } from '@/test-event-source'
import tasks from './manifest'

afterEach(() => {
  vi.useRealTimers()
})

/** A term page's list and counts in Program p1, and the same in another Program. */
function connected() {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  const stop = connectRealtime(queryClient, { modules: [tasks] }, '/stream')
  const keys = [
    tasksItemQueryQueryKey({ path: { program_id: 'p1' }, query: { term_id: 't1' } }),
    tasksItemCountQueryKey({ path: { program_id: 'p1' }, query: { term_id: 't1' } }),
    tasksItemQueryQueryKey({ path: { program_id: 'p2' }, query: { term_id: 't9' } }),
    tasksItemCountQueryKey({ path: { program_id: 'p2' }, query: { term_id: 't9' } }),
  ]
  const emit = (type: string, data: object) => {
    for (const key of keys) queryClient.setQueryData(key, {})
    FakeEventSource.last().emit({ type, data })
    vi.advanceTimersByTime(COALESCE_MS)
    return keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)
  }
  return { emit, stop }
}

test("what a task's term is derived from changed: the Program's lists and counts are read again", () => {
  const { emit, stop } = connected()
  const p1 = [true, true, false, false]
  expect(emit('academics.term.created', { term_id: 't2', program_id: 'p1' })).toEqual(p1)
  expect(
    emit('academics.term.updated', { term_id: 't1', program_id: 'p1', fields: ['end_date'] }),
  ).toEqual(p1)
  expect(
    emit('academics.course.terms_changed', {
      course_id: 'c1',
      program_id: 'p1',
      term_ids: ['t1', 't2'],
      added: ['t2'],
      removed: [],
    }),
  ).toEqual(p1)
  expect(
    emit('academics.course.updated', { course_id: 'c1', program_id: 'p1', fields: ['code'] }),
  ).toEqual(p1)
  stop()
})

test("the Program's time zone changed: what is due today and overdue is read again", () => {
  const { emit, stop } = connected()
  expect(emit('academics.program.updated', { program_id: 'p1', fields: ['name'] })).toEqual([
    false,
    false,
    false,
    false,
  ])
  expect(emit('academics.program.updated', { program_id: 'p1', fields: ['timezone'] })).toEqual([
    true,
    true,
    false,
    false,
  ])
  stop()
})
