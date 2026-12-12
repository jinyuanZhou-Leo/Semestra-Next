import {
  lmsCourseLinkGetQueryKey,
  lmsCourseListQueryKey,
  lmsMaterialCountLeftQueryKey,
} from '@semestra/api-client/react-query'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import { FakeEventSource } from '@/test-event-source'
import lms from './manifest'

afterEach(() => {
  vi.useRealTimers()
})

test("a course's material counts are fetched again for its materials' files, not the user's own", () => {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  const stop = connectRealtime(queryClient, { modules: [lms] }, '/stream')
  const link = lmsCourseLinkGetQueryKey({ path: { course_id: 'c1' } })
  const other = lmsCourseLinkGetQueryKey({ path: { course_id: 'c2' } })
  const left = lmsMaterialCountLeftQueryKey({ query: { course_id: 'c1' } })
  const fresh = () => {
    for (const key of [link, other, left]) queryClient.setQueryData(key, {})
  }
  const stale = () =>
    [link, other, left].map((key) => queryClient.getQueryState(key)?.isInvalidated)
  const emit = (type: string, data: object) => {
    FakeEventSource.last().emit({ type, data })
    vi.advanceTimersByTime(COALESCE_MS)
  }

  fresh()
  emit('files.item.created', { item_ids: ['a'], course_id: 'c1', sourced: false })
  emit('files.item.updated', { item_id: 'a', course_id: 'c1', sourced: false })
  emit('files.item.deleted', { item_ids: ['a'], course_ids: ['c1', 'c2'], sourced: false })
  expect(stale()).toEqual([false, false, false])

  emit('files.item.updated', { item_id: 'b', course_id: 'c1', sourced: true })
  expect(stale()).toEqual([true, false, true])
  fresh()
  emit('files.item.deleted', { item_ids: ['b'], course_ids: ['c1', 'c2'], sourced: true })
  expect(stale()).toEqual([true, true, true])
  stop()
})

test("the platform's course list is read again when a course's code changes, not for other edits", () => {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  const stop = connectRealtime(queryClient, { modules: [lms] }, '/stream')
  const key = lmsCourseListQueryKey({ path: { program_id: 'p1' } })
  const stale = () => queryClient.getQueryState(key)?.isInvalidated
  const emit = (type: string, data: object) => {
    FakeEventSource.last().emit({ type, data })
    vi.advanceTimersByTime(COALESCE_MS)
  }

  queryClient.setQueryData(key, {})
  emit('academics.course.updated', { course_id: 'c1', program_id: 'p1', fields: ['color'] })
  expect(stale()).toBe(false)

  emit('academics.course.updated', {
    course_id: 'c1',
    program_id: 'p1',
    fields: ['code', 'subject_code'],
  })
  expect(stale()).toBe(true)
  stop()
})
