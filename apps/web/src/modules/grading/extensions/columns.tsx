import type { CourseGrades } from '@semestra/api-client'
import { gradingCourseSummaryListOptions } from '@semestra/api-client/react-query'
import type { Course } from '@semestra/api-client'
import type { CourseColumn } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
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

/** The thresholds are written for a 4.0 scale (3.5 = 87.5 %, 3.0 = 75 %) and scaled to the Program's maximum. */
function atLeast(points: number) {
  return (course: Course, data: unknown) => {
    const max = grades(data)?.max_points
    const own = gradeOf(course, data)?.points
    if (max === undefined || own == null || gpaHidden(data)) return false
    return own >= (points / 4) * max - 1e-9
  }
}

/** The grade and GPA columns of the all-courses table and the term's course card (M03 §5.4). */
export const courseColumns: CourseColumn[] = [
  {
    id: 'grading.grade',
    header: m.grading_grade,
    query,
    showOnPhone: true,
    cell: (course, data) => {
      const grade = gradeOf(course, data)
      if (!grade) return <span className="text-muted-foreground">—</span>
      const percentage = grade.percentage ?? grade.current_percentage
      return (
        <HideGrades hidden={gpaHidden(data)}>
          <span className="tabular-nums">
            <PercentValue value={percentage} />
            {grade.letter && !gpaHidden(data) ? (
              <span className="ml-1.5 text-xs text-muted-foreground">{grade.letter}</span>
            ) : null}
          </span>
        </HideGrades>
      )
    },
    sortValue: (course, data) => {
      const grade = gradeOf(course, data)
      return grade && !gpaHidden(data) ? (grade.percentage ?? grade.current_percentage) : null
    },
  },
  {
    id: 'grading.gpa',
    header: m.grading_gpa,
    query,
    showInTermCard: true,
    cell: (course, data) => (
      <HideGrades hidden={gpaHidden(data)}>
        <GpaValue value={gradeOf(course, data)?.points} className="tabular-nums" />
      </HideGrades>
    ),
    cardCell: (course, data) =>
      gradeOf(course, data)?.points == null ? null : (
        <HideGrades hidden={gpaHidden(data)}>
          <GpaValue value={gradeOf(course, data)?.points} className="tabular-nums" />
        </HideGrades>
      ),
    sortValue: (course, data) => (gpaHidden(data) ? null : (gradeOf(course, data)?.points ?? null)),
    filter: [
      {
        id: 'grading.gpa_max',
        label: m.grading_filter_gpa_max,
        available,
        test: (course, data) => {
          const max = grades(data)?.max_points
          const own = gradeOf(course, data)?.points
          return max !== undefined && own != null && !gpaHidden(data) && own >= max - 1e-9
        },
      },
      { id: 'grading.gpa_3_5', label: m.grading_filter_gpa_3_5, test: atLeast(3.5), available },
      { id: 'grading.gpa_3_0', label: m.grading_filter_gpa_3_0, test: atLeast(3), available },
    ],
  },
]
