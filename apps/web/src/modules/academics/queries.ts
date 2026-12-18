import type { Course, CoursePage, Program, Term } from '@semestra/api-client'
import {
  academicsCourseGetOptions,
  academicsCourseListOptions,
  academicsProgramGetOptions,
  academicsProgramListOptions,
  academicsTermGetOptions,
  academicsTermListOptions,
} from '@semestra/api-client/react-query'
import {
  partialMatchKey,
  type QueryClient,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { invalidateOperationPrefixes } from '@/app/api'
import { operation, putInLists } from '@/app/cache-lists'
import { changedFields } from '@/app/changed-fields'
import { newestCached } from '@/lib/newest-cached'
import { atMost } from '@/lib/short-wait'
import { type ModuleManifest, type QueryMatch, type Scope, preload } from '@/app/extensions'
import {
  COURSE_COLUMNS,
  COURSE_INFO_FILLS,
  COURSE_INFO_ROWS,
  type CourseColumn,
  type CourseInfoFill,
  type CourseInfoRow,
} from './types'

export function usePrograms() {
  return useQuery(academicsProgramListOptions())
}

export function useProgram(programId: string | undefined) {
  return useQuery({
    ...academicsProgramGetOptions({ path: { program_id: programId ?? '' } }),
    enabled: programId !== undefined,
  })
}

/**
 * The Program's time zone (M02), which calendar times are shown in and the backend counts "today"
 * in; undefined until the Program has loaded. A caller that needs a zone before then falls back
 * itself (the tasks module to this device's).
 */
export function useProgramTimezone(programId: string | undefined): string | undefined {
  return useProgram(programId).data?.timezone
}

export function useTerms(programId: string) {
  return useQuery({
    ...academicsTermListOptions({ path: { program_id: programId } }),
    enabled: programId !== '',
  })
}

/** The terms card's data (`CardContribution.prefetch`). */
export function prefetchTerms(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(
    academicsTermListOptions({ path: { program_id: scope.programId } }),
  )
}

/** Every course of a Program, or of one term (the list is small; one page of up to 500). */
export function courseListOptions(programId: string, termId?: string) {
  return academicsCourseListOptions({
    path: { program_id: programId },
    query: { limit: 500, ...(termId ? { term_id: termId } : {}) },
  })
}

/** See `courseListOptions`; `enabled: false` waits (e.g. until the term is known). */
export function useCourses(programId: string, termId?: string, { enabled = true } = {}) {
  return useQuery({
    ...courseListOptions(programId, termId),
    enabled: enabled && programId !== '',
  })
}

/**
 * The course as the lists already read have it (the sidebar's, the courses table's): the same
 * `Course` the course's own read returns, newest list first. Not from a list for a deleted or
 * moved course's sake: it only stands in until the course's own answer.
 */
function listedCourse(queryClient: QueryClient, courseId: string): Course | undefined {
  return newestCached(
    queryClient,
    { queryKey: [{ _id: 'academicsCourseList' }] },
    (page: CoursePage) => page.items.find((c) => c.id === courseId),
  )
}

/**
 * `listed`: until the course's own answer comes, stand in with the course from a list already in
 * the cache (`isPlaceholderData`), so a page opened cold (⌘K, a link not hovered first) shows the
 * course's header at once. Only for what is shown: whatever decides something (the course is gone,
 * it is in another Program, the term to remember) waits for the real answer, and a failed answer
 * replaces the stand-in with the error.
 */
export function useCourse(courseId: string, { enabled = true, listed = false } = {}) {
  const queryClient = useQueryClient()
  return useQuery({
    ...academicsCourseGetOptions({ path: { course_id: courseId } }),
    enabled,
    placeholderData: listed ? () => listedCourse(queryClient, courseId) : undefined,
  })
}

/** Refetch everything the academics module shows, after a change made from this tab. */
export function invalidateAcademics(queryClient: QueryClient) {
  invalidateOperationPrefixes(queryClient, ['academics'])
}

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

/**
 * What a term's change shows in, of what this module reads (`fields`, M00 §4.7): its name shows
 * in the term list and the term only; its dates and breaks also number its weeks, and its dates
 * order each course's terms (`term_ids`, `end_term_id`). No Program reads anything of a term but
 * how many it has. Both the change's event (`academics.term.updated`) and the tab that made it
 * (`invalidateTermChange`) refresh these.
 */
export function termChangeTargets(data: Readonly<Record<string, unknown>>): QueryMatch[] {
  const has = changedFields(data)
  const term = { term_id: data.term_id }
  const program = { program_id: data.program_id }
  const targets: QueryMatch[] = [
    { _id: 'academicsTermList', path: program },
    { _id: 'academicsTermGet', path: term },
  ]
  if (has('start_date', 'end_date', 'breaks', 'count_break_weeks'))
    targets.push({ _id: 'academicsTermGetWeeks', path: term })
  if (has('start_date', 'end_date'))
    targets.push({ _id: 'academicsCourseList', path: program }, { _id: 'academicsCourseGet' })
  return targets
}

/**
 * After this tab saved `fields` of a term, whose answer was written into the term's query:
 * refetches the rest of what the change shows here at once, without waiting for its echo. Other
 * modules' views of the term (calendar, grades, to-dos) follow the event, as for any change.
 */
export function invalidateTermChange(
  queryClient: QueryClient,
  term: Pick<Term, 'id' | 'program_id'>,
  fields: readonly string[],
) {
  const targets = termChangeTargets({
    term_id: term.id,
    program_id: term.program_id,
    fields,
  }).filter(({ _id }) => _id !== 'academicsTermGet')
  void queryClient.invalidateQueries({
    predicate: (query) => targets.some((target) => partialMatchKey(query.queryKey, [target])),
  })
}

/** Courses of one term in the order of the term's list (the server already sorted them). */
export function coursesOfTerm(courses: readonly Course[], termId: string): Course[] {
  return courses.filter((c) => c.term_ids.includes(termId))
}

/** The Program to open: the remembered one if it still exists, else the first. */
export function pickProgram(
  programs: readonly Program[],
  activeProgramId: string | null | undefined,
): Program | undefined {
  return programs.find((p) => p.id === activeProgramId) ?? programs[0]
}

/**
 * The term a course page belongs to in the breadcrumb (M02 §5.5): the one the user came from
 * (`fromTerm`) when the course runs in it, else its term that is current, else its last term.
 */
export function courseTermId(
  course: Pick<Course, 'term_ids' | 'end_term_id'>,
  terms: readonly Term[] | undefined,
  fromTerm: string | undefined,
): string {
  if (fromTerm && course.term_ids.includes(fromTerm)) return fromTerm
  const current = terms?.find((t) => t.is_current && course.term_ids.includes(t.id))
  return current?.id ?? course.end_term_id
}

/** The term's courses card: its courses and its extra columns' data (`CardContribution.prefetch`). */
export function prefetchTermCourses(
  scope: Scope,
  queryClient: QueryClient,
  { modules }: { modules: readonly ModuleManifest[] },
) {
  if (scope.kind !== 'term') return
  void queryClient.prefetchQuery(courseListOptions(scope.programId, scope.termId))
  prefetchCourseColumns(scope.programId, queryClient, modules, (column) => column.showInTermCard)
}

/** What the columns that other modules add to a course table read (`CourseColumn.query`). */
function prefetchCourseColumns(
  programId: string,
  queryClient: QueryClient,
  modules: readonly ModuleManifest[],
  wanted: (column: CourseColumn) => boolean | undefined = () => true,
) {
  for (const module of modules) {
    for (const column of (module.extensions?.[COURSE_COLUMNS] ?? []) as readonly CourseColumn[]) {
      if (wanted(column) && column.query) void queryClient.prefetchQuery(column.query(programId))
    }
  }
}

/** "Terms & courses" (`preloadProgramRoute`): the terms, every course and the columns' data. */
export function prefetchTermsAndCourses(
  scope: Scope,
  queryClient: QueryClient,
  { preload, modules }: { preload: boolean; modules: readonly ModuleManifest[] },
) {
  // A hovered link may never be followed: the columns (the grades among them) wait for the click.
  if (preload) return
  prefetchTerms(scope, queryClient)
  void queryClient.prefetchQuery(courseListOptions(scope.programId))
  prefetchCourseColumns(scope.programId, queryClient, modules)
}

/**
 * Resolves once every extra row of the course info card has its code and data (or failed), after
 * `SHORT_WAIT_MS` at the latest: the rows' data (`CourseInfoRow.prefetch`) may read an LMS, and a
 * slow platform must not hold up the course's facts. The card renders when this query has data; the
 * board's prefetch starts the same query, so the rows load along with the card's code.
 */
export function courseInfoRowsReadyOptions(
  rows: readonly CourseInfoRow[],
  course: { programId: string; courseId: string },
  queryClient: QueryClient,
) {
  return {
    queryKey: ['academics', 'courseInfoRowsReady', course.courseId, rows.map((row) => row.id)],
    queryFn: () =>
      atMost(
        Promise.all([
          ...rows.map((row) => row.prefetch?.(course, queryClient).catch(() => undefined)),
          ...rows.map((row) => preload(row.component)),
        ]),
      ).then(() => true),
    // Only the first showing waits; afterwards each row follows its own queries.
    staleTime: Infinity,
  }
}

/** The course info card (`CardContribution.prefetch`): its extra rows' data. */
export function prefetchCourseInfo(
  scope: Scope,
  queryClient: QueryClient,
  { modules }: { modules: readonly ModuleManifest[] },
) {
  if (scope.kind !== 'course') return
  const rows = modules
    .flatMap((module) => (module.extensions?.[COURSE_INFO_ROWS] ?? []) as readonly CourseInfoRow[])
    .toSorted((a, b) => a.order - b.order)
  const course = { programId: scope.programId, courseId: scope.courseId }
  void queryClient.prefetchQuery(courseInfoRowsReadyOptions(rows, course, queryClient))
}

/**
 * What the extension columns asked for with `CourseColumn.query`, keyed by column id. The list
 * of columns may change when a plugin is installed, which `useQueries` allows.
 */
export function useColumnData(
  columns: readonly CourseColumn[],
  programId: string,
): { data: ReadonlyMap<string, unknown>; pending: ReadonlySet<string> } {
  // `combine` runs again only when a result (or the list of columns) changes, so the table that
  // reads the map gets the same one back while nothing changed.
  return useQueries({
    queries: columns.map((column) =>
      column.query
        ? column.query(programId)
        : { queryKey: ['academics', 'column-without-data', column.id], enabled: false },
    ),
    combine: (results) => ({
      data: new Map(columns.map((column, i) => [column.id, results[i]?.data])),
      // A column without a query has nothing to wait for (its disabled query stays pending).
      pending: new Set(
        columns.filter((column, i) => column.query && results[i]?.isPending).map((c) => c.id),
      ),
    }),
  })
}

/**
 * `prefetch` of the settings sections (M11 §5.2): what each reads for the scope it is shown for.
 * Programs, terms and courses are usually cached already by the pages.
 */
export const settingsPrefetch = {
  program: (scope: Scope | undefined, queryClient: QueryClient) =>
    queryClient.ensureQueryData(
      academicsProgramGetOptions({ path: { program_id: scope?.programId ?? '' } }),
    ),
  subjectColors: (scope: Scope | undefined, queryClient: QueryClient) =>
    Promise.all([
      settingsPrefetch.program(scope, queryClient),
      queryClient.ensureQueryData(courseListOptions(scope?.programId ?? '')),
    ]),
  programDanger: (scope: Scope | undefined, queryClient: QueryClient) =>
    Promise.all([
      settingsPrefetch.program(scope, queryClient),
      queryClient.ensureQueryData(academicsProgramListOptions()),
    ]),
  term: (scope: Scope | undefined, queryClient: QueryClient) =>
    queryClient.ensureQueryData(
      academicsTermGetOptions({ path: { term_id: scope?.kind === 'term' ? scope.termId : '' } }),
    ),
  course: (scope: Scope | undefined, queryClient: QueryClient) =>
    queryClient.ensureQueryData(
      academicsCourseGetOptions({
        path: { course_id: scope?.kind === 'course' ? scope.courseId : '' },
      }),
    ),
  // Above the fields: what other modules offer to fill them in ("Read from a file").
  courseBasics: (
    scope: Scope | undefined,
    queryClient: QueryClient,
    { modules }: { modules: readonly ModuleManifest[] },
  ) =>
    Promise.all([
      ...modules.flatMap((module) =>
        ((module.extensions?.[COURSE_INFO_FILLS] ?? []) as readonly CourseInfoFill[]).map((fill) =>
          preload(fill.component),
        ),
      ),
      settingsPrefetch.course(scope, queryClient),
      queryClient.ensureQueryData(
        academicsTermListOptions({ path: { program_id: scope?.programId ?? '' } }),
      ),
    ]),
}
