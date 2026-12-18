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
import type {
  Assessment,
  AssessmentCategory,
  AssessmentUpdateInputBody,
  CourseResult,
  Gradebook,
  GradingScale,
} from '@semestra/api-client'
import { invalidateOperationPrefixes, operationIdOf } from '@/app/api'
import { cacheChange } from '@/app/optimistic'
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

/**
 * A change shown at once in a course's gradebook (`optimistic`): the switches and choices of its
 * settings, an assessment's own fields. What the server works out from it (the course's total,
 * its letter) follows by refetch.
 */
export function gradebookChange(courseId: string, patch: (gradebook: Gradebook) => Gradebook) {
  return cacheChange<Gradebook>(
    { queryKey: gradingGradebookGetOptions({ path: { course_id: courseId } }).queryKey },
    patch,
  )
}

/** Every cached gradebook with `assessmentId` changed by `patch` (the rest left alone). */
export function assessmentChange(
  assessmentId: string,
  patch: (assessment: Assessment) => Assessment,
) {
  return cacheChange<Gradebook>(
    { predicate: (query) => operationIdOf(query.queryKey) === 'gradingGradebookGet' },
    (book) =>
      book.assessments.some((a) => a.id === assessmentId)
        ? {
            ...book,
            assessments: book.assessments.map((a) => (a.id === assessmentId ? patch(a) : a)),
          }
        : undefined,
  )
}

/**
 * An assessment with an edit applied as the server would store it, for showing it at once: a
 * score in points also gives its percentage, a percentage (or clearing) drops the points.
 */
export function editedAssessment(a: Assessment, body: AssessmentUpdateInputBody): Assessment {
  const fields = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  ) as Partial<Assessment>
  const next = { ...a, ...fields }
  if (body.points_earned != null && body.points_possible != null)
    next.score_percentage =
      body.points_possible > 0 ? (body.points_earned / body.points_possible) * 100 : null
  else if ('score_percentage' in fields) {
    next.points_earned = null
    next.points_possible = null
  }
  next.status = next.score_percentage === null ? 'pending' : 'graded'
  return next
}

/**
 * What the server just answered with (assessments and categories created or saved, the course's
 * result settings, assessments deleted), put into the course's cached gradebook: rows replaced in
 * place or added last, deleted ones taken out. So a dialog closes, or a control settles, with its
 * row already showing; what the server works out from it (totals, the letter) follows by refetch.
 */
export function putInGradebook(
  queryClient: QueryClient,
  courseId: string,
  change: {
    assessments?: readonly Assessment[]
    categories?: readonly AssessmentCategory[]
    result?: CourseResult
    removed?: readonly string[]
  },
) {
  const upsert = <T extends { id: string }>(rows: T[], saved: readonly T[] = []) =>
    saved.reduce(
      (list, row) =>
        list.some((r) => r.id === row.id)
          ? list.map((r) => (r.id === row.id ? row : r))
          : [...list, row],
      rows,
    )
  queryClient.setQueryData<Gradebook>(
    gradingGradebookGetOptions({ path: { course_id: courseId } }).queryKey,
    (book) =>
      book && {
        ...book,
        assessments: upsert(book.assessments, change.assessments).filter(
          (a) => !change.removed?.includes(a.id),
        ),
        categories: upsert(book.categories, change.categories),
        result: change.result ?? book.result,
      },
  )
}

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

/** A Program's scale as the server just saved it, so its table shows it as the dialog closes. */
export function putScale(queryClient: QueryClient, scale: GradingScale) {
  queryClient.setQueryData(
    gradingScaleGetOptions({ path: { program_id: scale.program_id } }).queryKey,
    scale,
  )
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

/**
 * Refetch everything the grading module shows, after a change made from this tab. A refetch
 * already running is kept rather than restarted, so quick edits in a row do not cancel each
 * other's reads.
 */
export function invalidateGrading(queryClient: QueryClient) {
  invalidateOperationPrefixes(queryClient, ['grading'], { cancelRefetch: false })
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
