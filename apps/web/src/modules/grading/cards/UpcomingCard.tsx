import { gradingAssessmentUpcomingOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock } from 'lucide-react'
import { CardSkeleton } from '@/app/board/CardSkeleton'
import { CARD_DOT, CARD_LIST, CARD_META, CARD_ROW } from '@/app/board/card-ui'
import type { CardProps } from '@/app/extensions'
import { HistoryLink } from '@/components/HistoryLink'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { coursePath } from '@/modules/academics/paths'
import { useCourse, useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { dueLabel } from '@/modules/tasks/due'
import { useProgramToday } from '@/modules/tasks/queries'

// As many as fit whole: a medium card holds three rows, a large one eight.
const LIMIT: Record<string, number> = { m: 3, l: 8 }
const MOST = Math.max(...Object.values(LIMIT))

/** Ungraded assessments still to come, soonest first (M03 §5.3). */
export default function UpcomingCard({ scope, size }: CardProps) {
  const termId = scope.kind === 'term' ? scope.termId : undefined
  const courseId = scope.kind === 'course' ? scope.courseId : undefined
  // Only the read the scope needs: a course read without a course is a 404, which the app takes
  // as the course being gone.
  const termCourses = useCourses(scope.programId, termId, { enabled: !courseId }).data?.items
  const thisCourse = useCourse(courseId ?? '', { enabled: Boolean(courseId) }).data
  const courses = courseId ? (thisCourse ? [thisCourse] : []) : (termCourses ?? [])
  // One request for the whole scope, the same at every size (the server picks and orders them);
  // each size shows as many as fit.
  const upcoming = useQuery(
    gradingAssessmentUpcomingOptions({
      path: { program_id: scope.programId },
      query: { term_id: termId, course_id: courseId, limit: MOST },
    }),
  )
  const today = useProgramToday(scope.programId)
  const byId = new Map(courses.map((course) => [course.id, course]))
  const rows = (upcoming.data?.items ?? [])
    .flatMap((assessment) => {
      const course = byId.get(assessment.course_id)
      return course ? [{ assessment, course }] : []
    })
    .slice(0, LIMIT[size] ?? MOST)
  if (upcoming.isPending || (!courseId && !termCourses) || (courseId && !thisCourse)) {
    return <CardSkeleton />
  }
  if (rows.length === 0) {
    return (
      <Empty className="border-0 p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarClock aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.grading_upcoming_empty()}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <ul className={CARD_LIST}>
      {rows.map(({ assessment: a, course }) => (
        <li key={a.id}>
          <HistoryLink
            href={coursePath(scope.programId, course.id, 'grades', termId)}
            className={CARD_ROW}
          >
            {courseId ? null : (
              <span
                aria-hidden
                className={CARD_DOT}
                style={{ backgroundColor: courseColor(course) }}
              />
            )}
            <span className="min-w-0 flex-1 truncate">
              {a.title}
              {courseId ? null : (
                <span className="ml-1.5 text-xs text-muted-foreground">{courseLabel(course)}</span>
              )}
            </span>
            <span className={CARD_META}>{dueLabel(a, today)}</span>
          </HistoryLink>
        </li>
      ))}
    </ul>
  )
}
