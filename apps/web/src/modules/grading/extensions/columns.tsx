import type { CourseGrades } from '@semestra/api-client'
import type { ReactNode } from 'react'
import { gradingCourseSummaryListOptions } from '@semestra/api-client/react-query'
import type { Course } from '@semestra/api-client'
import type { CourseColumn } from '@/modules/academics/types'
import { formatGpa } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { GpaValue, HideGrades, PercentValue } from '../components/GradeValue'

const grades = (data: unknown) => data as CourseGrades | undefined

/** Each query result indexed once, not searched again for every cell. */
const indexes = new WeakMap<CourseGrades, Map<string, CourseGrades['items'][number]>>()

function gradeOf(course: Course, data: unknown) {
  const all = grades(data)
  if (!all) return undefined
  let index = indexes.get(all)
  if (!index) {
    index = new Map(all.items.map((item) => [item.course_id, item]))
    indexes.set(all, index)
  }
  return index.get(course.id)
}

/** With "hide grades" on, grades must not leak through ordering or threshold filters either. */
const gpaHidden = (data: unknown) => grades(data)?.hide_grades ?? false

const available = (data: unknown) => !gpaHidden(data)

const query = (programId: string) =>
  gradingCourseSummaryListOptions({ path: { program_id: programId } })

/** A point threshold on the Program's scale, for the filter's label (3.5 on 4.0, 4.38 on 5.0). */
function scaled(points: number, data: unknown): string {
  const max = grades(data)?.max_points ?? 4
  return formatGpa((points / 4) * max)
}

/** The thresholds are written for a 4.0 scale (3.5 = 87.5 %, 3.0 = 75 %) and scaled to the Program's maximum. */
function atLeast(points: number) {
  return (course: Course, data: unknown) => {
    const max = grades(data)?.max_points
    const own = gradeOf(course, data)?.points
    if (max === undefined || own == null || gpaHidden(data)) return false
    return own >= (points / 4) * max - 1e-9
  }
}

/**
 * A value of a course that is not finished yet (`status` from the server, the only source: with
 * "count unfinished courses" on, such a course has a percentage, points and a letter like a
 * finished one). Set apart in the secondary color, with a hint on hover.
 */
function Running({ hint, children }: { hint: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="text-muted-foreground" />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}

const running = (course: Course, data: unknown) => gradeOf(course, data)?.status === 'in_progress'

/** The grade and GPA columns of the all-courses table and the term's course card (M03 §5.4). */
export const courseColumns: CourseColumn[] = [
  {
    id: 'grading.grade',
    header: m.grading_grade,
    query,
    numeric: true,
    showOnPhone: true,
    cell: (course, data) => {
      const grade = gradeOf(course, data)
      if (!grade) return <span className="text-muted-foreground">—</span>
      const value = (
        <span className="tabular-nums">
          <PercentValue value={grade.percentage ?? grade.current_percentage} />
          {grade.letter && !gpaHidden(data) ? (
            <span className="ml-1.5 text-xs text-muted-foreground">{grade.letter}</span>
          ) : null}
        </span>
      )
      return (
        <HideGrades hidden={gpaHidden(data)}>
          {running(course, data) ? (
            <Running hint={m.grading_grade_current_hint()}>{value}</Running>
          ) : (
            value
          )}
        </HideGrades>
      )
    },
    canSort: available,
    sortValue: (course, data) => {
      const grade = gradeOf(course, data)
      return grade && !gpaHidden(data) ? (grade.percentage ?? grade.current_percentage) : null
    },
  },
  {
    id: 'grading.gpa',
    header: m.grading_gpa,
    query,
    numeric: true,
    // Whether there is a GPA, not whether it is shown: hidden grades keep the column (as •••).
    hasValue: (course, data) => gradeOf(course, data)?.points != null,
    showInTermCard: true,
    cell: (course, data) => {
      const points = gradeOf(course, data)?.points
      const value = <GpaValue value={points} className="tabular-nums" />
      return (
        <HideGrades hidden={gpaHidden(data)}>
          {running(course, data) && points != null ? (
            <Running hint={m.grading_gpa_current_hint()}>{value}</Running>
          ) : (
            value
          )}
        </HideGrades>
      )
    },
    cardCell: (course, data) =>
      gradeOf(course, data)?.points == null ? null : (
        <HideGrades hidden={gpaHidden(data)}>
          <GpaValue value={gradeOf(course, data)?.points} className="tabular-nums" />
        </HideGrades>
      ),
    canSort: available,
    sortValue: (course, data) => (gpaHidden(data) ? null : (gradeOf(course, data)?.points ?? null)),
    filter: [
      {
        id: 'grading.gpa_max',
        label: (data) => m.grading_filter_gpa_max({ value: scaled(4, data) }),
        available,
        test: (course, data) => {
          const max = grades(data)?.max_points
          const own = gradeOf(course, data)?.points
          return max !== undefined && own != null && !gpaHidden(data) && own >= max - 1e-9
        },
      },
      {
        id: 'grading.gpa_3_5',
        label: (data) => m.grading_filter_gpa_at_least({ value: scaled(3.5, data) }),
        test: atLeast(3.5),
        available,
      },
      {
        id: 'grading.gpa_3_0',
        label: (data) => m.grading_filter_gpa_at_least({ value: scaled(3, data) }),
        test: atLeast(3),
        available,
      },
    ],
  },
]
