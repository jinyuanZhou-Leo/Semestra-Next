import type { Course, Program, Term } from '@semestra/api-client'
import {
  academicsCourseGetOptions,
  academicsProgramGetOptions,
  academicsProgramListOptions,
  academicsTermListOptions,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { operation, putInLists } from '@/app/cache-lists'

// Writing answers into the cached academics reads (M00 §4.7). Apart from `queries.ts`, which the
// sign-in page loads, so these stay out of its budget.

/**
 * Courses the server just answered with (created, or given another term), put into the cached
 * course lists that show them (their Program's, and each of their terms') and their own reads,
 * so a dialog or menu closes with them there and a second click cannot add them again; the
 * refetch the change starts then orders them as the server does.
 */
export function putCourses(queryClient: QueryClient, courses: readonly Course[]) {
  for (const course of courses)
    queryClient.setQueryData(
      academicsCourseGetOptions({ path: { course_id: course.id } }).queryKey,
      (cached) => (cached ? course : undefined),
    )
  putInLists(queryClient, operation('academicsCourseList'), courses, (key, course) => {
    const head = key[0] as {
      path?: { program_id?: string }
      query?: { term_id?: string; search?: string; subject_code?: string }
    }
    const query = head.query ?? {}
    return (
      head.path?.program_id === course.program_id &&
      !query.search &&
      !query.subject_code &&
      (!query.term_id || course.term_ids.includes(query.term_id))
    )
  })
}

/**
 * Puts a Program just created or saved into the cached list of Programs (a new one last: it is
 * ordered after the others) and its own read, so the switcher and its pages have it as soon as
 * it is saved.
 */
export function putProgram(queryClient: QueryClient, program: Program) {
  putInLists(queryClient, { queryKey: academicsProgramListOptions().queryKey }, [program])
  queryClient.setQueryData(
    academicsProgramGetOptions({ path: { program_id: program.id } }).queryKey,
    (cached) => (cached ? program : undefined),
  )
}

/**
 * Puts a term just created into its Program's cached list of terms, in date order (as the server
 * orders them), so its page can open at once; the refetch the creation starts then brings what
 * changed with it (which term is current).
 */
export function addTerm(queryClient: QueryClient, term: Term) {
  const key = academicsTermListOptions({ path: { program_id: term.program_id } }).queryKey
  queryClient.setQueryData(key, (list) => {
    if (!list || list.items.some((t) => t.id === term.id)) return undefined
    const order = (t: Term) => `${t.start_date} ${t.end_date} ${t.id}`
    const items = [...list.items, term].sort((a, b) => order(a).localeCompare(order(b)))
    return { ...list, items }
  })
}
