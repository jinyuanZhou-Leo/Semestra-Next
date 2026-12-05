import {
  academicsCourseGetOptions,
  gradingAssessmentUpcomingOptions,
  gradingGradebookGetOptions,
  gradingScaleGetOptions,
  gradingScaleListPresetsOptions,
  gradingSummaryProgramOptions,
  gradingSummaryTermOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query'
import { type ModuleManifest, type Scope, preloadExtensions } from '@/app/extensions'
import { FIELD_ORIGINS } from '@/components/field-origins'
import { courseListOptions } from '@/modules/academics/queries'
import {
  ASSESSMENT_ACTIONS,
  ASSESSMENT_COLUMNS,
  ASSESSMENT_IMPORT_SOURCES,
  type AssessmentColumn,
} from './types'

type AssessmentQuery = NonNullable<AssessmentColumn['query']>

export function useGradebook(courseId: string) {
  return useQuery({
    ...gradingGradebookGetOptions({ path: { course_id: courseId } }),
  })
}

/** Unfinished courses count as the Program's setting says (the server reads it). */
function termGradesOptions(termId: string) {
  return gradingSummaryTermOptions({ path: { term_id: termId } })
}

/** `termId` undefined (a Program without terms yet) asks for nothing. */
export function useTermGrades(termId: string | undefined) {
  return useQuery({
    ...termGradesOptions(termId ?? ''),
    enabled: termId !== undefined,
    placeholderData: keepPreviousData,
  })
}

/**
 * `PageContribution.prefetch` of the grades page: the gradebook, or the term's summary. Entering
 * the page also starts what the gradebook shows next to it: the grading scale (target picker) and
 * the `query` of every contributed column, row action and import source, which their cells read.
 * A hovered link (`preload`) only gets the gradebook: it may never be followed.
 */
export function prefetchGradesPage(
  scope: Scope,
  queryClient: QueryClient,
  { preload, modules }: { preload: boolean; modules: readonly ModuleManifest[] },
) {
  if (scope.kind === 'course') {
    void queryClient.prefetchQuery(
      gradingGradebookGetOptions({ path: { course_id: scope.courseId } }),
    )
    if (preload) return
    const course = { programId: scope.programId, courseId: scope.courseId }
    void queryClient.prefetchQuery(
      gradingScaleGetOptions({ path: { program_id: scope.programId } }),
    )
    // The buttons other modules put beside the assessment dialog's fields.
    void preloadExtensions(modules, FIELD_ORIGINS)
    for (const point of [ASSESSMENT_COLUMNS, ASSESSMENT_ACTIONS, ASSESSMENT_IMPORT_SOURCES]) {
      for (const module of modules) {
        const contributions = (module.extensions?.[point] ?? []) as { query?: AssessmentQuery }[]
        for (const { query } of contributions) {
          if (query) void queryClient.prefetchQuery(query(course))
        }
      }
    }
  } else if (scope.kind === 'term') {
    void queryClient.prefetchQuery(termGradesOptions(scope.termId))
  }
}

/** The cards' data (`CardContribution.prefetch`): what each reads for the scope it is shown in. */
export function prefetchCourseSummary(scope: Scope, queryClient: QueryClient) {
  if (scope.kind !== 'course') return
  void queryClient.prefetchQuery(
    gradingGradebookGetOptions({ path: { course_id: scope.courseId } }),
  )
}

export function prefetchTermSummary(scope: Scope, queryClient: QueryClient) {
  if (scope.kind !== 'term') return
  void queryClient.prefetchQuery(termGradesOptions(scope.termId))
}

export function prefetchProgramGrades(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(programGradesOptions(scope.programId))
}

/** How many upcoming assessments each size shows: as many as fit whole. */
export const UPCOMING_LIMIT: Record<string, number> = { m: 3, l: 8 }
/** What the card asks for: as many as its largest size shows. */
export const UPCOMING_MOST = Math.max(...Object.values(UPCOMING_LIMIT))

/** Ungraded assessments to come in a term or a course, for the upcoming card. */
export function upcomingOptions(scope: Scope) {
  return gradingAssessmentUpcomingOptions({
    path: { program_id: scope.programId },
    query: {
      term_id: scope.kind === 'term' ? scope.termId : undefined,
      course_id: scope.kind === 'course' ? scope.courseId : undefined,
      limit: UPCOMING_MOST,
    },
  })
}

export function prefetchUpcoming(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(upcomingOptions(scope))
  if (scope.kind === 'term') {
    void queryClient.prefetchQuery(courseListOptions(scope.programId, scope.termId))
  } else if (scope.kind === 'course') {
    void queryClient.prefetchQuery(
      academicsCourseGetOptions({ path: { course_id: scope.courseId } }),
    )
  }
}

function programGradesOptions(programId: string) {
  return gradingSummaryProgramOptions({ path: { program_id: programId } })
}

export function useProgramGrades(programId: string) {
  return useQuery({
    ...programGradesOptions(programId),
  })
}

export function useGradingScale(programId: string) {
  return useQuery({
    ...gradingScaleGetOptions({ path: { program_id: programId } }),
    enabled: programId !== '',
  })
}

export function useScalePresets() {
  return useQuery({ ...gradingScaleListPresetsOptions(), staleTime: Infinity })
}

function operationId(queryKey: readonly unknown[]): string {
  // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
  return String((queryKey[0] as { _id?: unknown } | undefined)?._id ?? '')
}

/**
 * Refetch everything the grading module shows, after a change made from this tab. A refetch
 * already running is kept rather than restarted, so quick edits in a row do not cancel each
 * other's reads.
 */
export function invalidateGrading(queryClient: QueryClient) {
  return queryClient.invalidateQueries(
    { predicate: (query) => operationId(query.queryKey).startsWith('grading') },
    { cancelRefetch: false },
  )
}

/** `prefetch` of the grading settings sections (M11 §5.2). */
export const settingsPrefetch = {
  program: (scope: Scope | undefined, queryClient: QueryClient) =>
    Promise.all([
      queryClient.ensureQueryData(
        gradingScaleGetOptions({ path: { program_id: scope?.programId ?? '' } }),
      ),
      queryClient.ensureQueryData({ ...gradingScaleListPresetsOptions(), staleTime: Infinity }),
    ]),
  course: (scope: Scope | undefined, queryClient: QueryClient) =>
    queryClient.ensureQueryData(
      gradingGradebookGetOptions({
        path: { course_id: scope?.kind === 'course' ? scope.courseId : '' },
      }),
    ),
}
