import { gradingGradebookGetOptions } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { Scope, SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const programGrading: readonly SettingsSearchRow[] = [
  { id: 'scale', label: m.grading_scale },
  {
    id: 'year-rule',
    label: m.grading_year_rule,
    description: m.grading_year_rule_hint,
    options: [m.grading_year_rule_end_term, m.grading_year_rule_split],
  },
  {
    id: 'forecast',
    label: m.grading_default_forecast,
    description: m.grading_default_forecast_hint,
  },
  {
    id: 'round',
    label: m.grading_round_before_lookup,
    description: m.grading_round_before_lookup_hint,
  },
  { id: 'hide-grades', label: m.grading_hide_grades, description: m.grading_hide_grades_hint },
  // The `grading` namespace form under the rows, found from its schema.
  { namespace: 'grading' },
  { id: 'categories', label: m.grading_default_categories },
]

/** Whether the course is graded pass/fail. */
async function passFail(scope: Scope | undefined, queryClient: QueryClient): Promise<boolean> {
  const courseId = scope?.kind === 'course' ? scope.courseId : ''
  const gradebook = await queryClient.ensureQueryData({
    ...gradingGradebookGetOptions({ path: { course_id: courseId } }),
    retry: false,
  })
  return gradebook.result.basis === 'pass_fail'
}

export const courseGrading: readonly SettingsSearchRow[] = [
  {
    id: 'basis',
    label: m.grading_basis,
    description: m.grading_basis_hint,
    options: [m.grading_basis_percentage, m.grading_basis_pass_fail],
  },
  // A pass/fail course has a pass line, a graded one whether it counts in the GPA.
  {
    id: 'pass-line',
    label: m.grading_pass_line,
    available: passFail,
  },
  {
    id: 'in-gpa',
    label: m.grading_in_gpa,
    description: m.grading_in_gpa_hint,
    available: async (scope, queryClient) => !(await passFail(scope, queryClient)),
  },
  { id: 'forecast', label: m.grading_forecast_model, description: m.grading_forecast_model_hint },
  { id: 'categories', label: m.grading_categories },
]
