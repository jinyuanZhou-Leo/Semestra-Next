import { QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import grading from '@/modules/grading/manifest'
import schedule from '@/modules/schedule/manifest'
import tasks from '@/modules/tasks/manifest'
import { FakeEventSource } from '@/test-event-source'
import academics from './manifest'

afterEach(() => {
  vi.useRealTimers()
})

const KEYS: Record<string, QueryKey> = {
  terms: [{ _id: 'academicsTermList', path: { program_id: 'p1' } }],
  term: [{ _id: 'academicsTermGet', path: { term_id: 't1' } }],
  weeks: [{ _id: 'academicsTermGetWeeks', path: { term_id: 't1' } }],
  program: [{ _id: 'academicsProgramGet', path: { program_id: 'p1' } }],
  courses: [{ _id: 'academicsCourseList', path: { program_id: 'p1' }, query: { term_id: 't1' } }],
  today: [{ _id: 'calendarTodayGet', path: { program_id: 'p1' } }],
  calendar: [{ _id: 'calendarOccurrenceList', path: { program_id: 'p1' } }],
  sections: [{ _id: 'scheduleSectionListForTerm', path: { term_id: 't1' } }],
  grades: [{ _id: 'gradingSummaryTerm', path: { term_id: 't1' } }],
  gpaByTerm: [{ _id: 'gradingSummaryProgram', path: { program_id: 'p1' } }],
  clashes: [{ _id: 'scheduleConflictList', path: { term_id: 't1' } }],
  tasks: [{ _id: 'tasksItemQuery', path: { program_id: 'p1' } }],
}

/** Which of `KEYS` a term change with these `fields` (none: not listed) makes refetch. */
function refetchedFor(fields?: string[]) {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  const close = connectRealtime(
    queryClient,
    { modules: [academics, schedule, grading, tasks] },
    '/stream',
  )
  for (const key of Object.values(KEYS)) queryClient.setQueryData(key, {})
  FakeEventSource.last().emit({
    type: 'academics.term.updated',
    data: { term_id: 't1', program_id: 'p1', ...(fields && { fields }) },
  })
  vi.advanceTimersByTime(COALESCE_MS)
  close()
  return Object.keys(KEYS).filter((name) => queryClient.getQueryState(KEYS[name]!)?.isInvalidated)
}

test("a term's name refetches only the term, the today page and the GPA by term, which show it", () => {
  expect(refetchedFor(['name'])).toEqual(['terms', 'term', 'today', 'gpaByTerm'])
})

test("a term's breaks renumber its weeks and move its classes and clashes, and no grade or task", () => {
  expect(refetchedFor(['breaks'])).toEqual([
    'terms',
    'term',
    'weeks',
    'today',
    'calendar',
    'sections',
    'clashes',
  ])
})

test("a term's dates also order the courses' terms, which grades and tasks follow", () => {
  expect(refetchedFor(['start_date'])).toEqual(
    Object.keys(KEYS).filter((name) => name !== 'program'),
  )
})

test('a term change that does not list its fields may have changed anything (M00 §4.7)', () => {
  expect(refetchedFor()).toEqual(Object.keys(KEYS).filter((name) => name !== 'program'))
})
