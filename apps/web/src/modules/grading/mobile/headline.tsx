import type { Gradebook } from '@semestra/api-client'
import type { ReactNode } from 'react'
import { m } from '@/paraglide/messages'
import { GpaValue, PercentValue } from '../components/GradeValue'
import { ResultText } from '../components/PassFailResult'
import { headline } from '../display'

/**
 * A course's grade as the phone shows it (M17 §9), the same one the desktop's grades page shows:
 * the pass/fail result for a pass/fail course, else the gradebook's grade so far (or final).
 * `settled` is true once the final grade or result is known.
 */
export function phoneGrade(data: Gradebook): {
  label: string
  value: ReactNode
  gpa: ReactNode | null
  settled: boolean
} {
  const { summary: s, result } = data
  if (result.basis === 'pass_fail') {
    const settled = s.status === 'passed' || s.status === 'failed'
    return {
      label: settled ? m.grading_official_result() : m.grading_pass_fail_result(),
      value:
        s.status === 'passed' || s.status === 'failed' ? (
          <ResultText status={s.status} />
        ) : (
          m.grading_pass_fail_pending()
        ),
      gpa: null,
      settled,
    }
  }
  const { final, percentage, letter, points } = headline(s)
  return {
    label: final ? m.grading_final_grade() : m.grading_current_grade(),
    value: s.weights_ok || s.overridden ? <PercentValue value={percentage} /> : '—',
    gpa: <GpaValue value={points} letter={letter} letterClassName="ml-1.5" />,
    settled: final,
  }
}
