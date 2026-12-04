import { CardSkeleton } from '@/app/board/CardSkeleton'
import { CardStat } from '@/app/board/CardStat'
import type { CardProps } from '@/app/extensions'
import { HistoryLink } from '@/components/HistoryLink'
import { coursePath } from '@/modules/academics/paths'
import { m } from '@/paraglide/messages'
import { Concealed, GpaValue, HideGrades, PercentValue } from '../components/GradeValue'
import { ResultText } from '../components/PassFailResult'
import { requiredText } from '../components/Stat'
import { headline, percentText } from '../display'
import { useGradebook } from '../queries'

/** Current or final grade, GPA and the average still needed (M03 §5.3); deadlines are the
 * upcoming card's. */
export default function CourseSummaryCard({ scope, size }: CardProps) {
  const courseId = scope.kind === 'course' ? scope.courseId : ''
  const { data } = useGradebook(courseId)
  if (!data) return <CardSkeleton />
  const { summary: s, scale, result } = data
  const passFail = result.basis === 'pass_fail'
  const { final, percentage: grade, letter, points } = headline(s)
  const value =
    s.status === 'passed' || s.status === 'failed' ? (
      <ResultText status={s.status} />
    ) : s.weights_ok || s.overridden ? (
      <PercentValue value={grade} animated />
    ) : (
      '—'
    )
  return (
    <HideGrades hidden={scale.hide_grades}>
      <HistoryLink
        href={coursePath(scope.programId, courseId, 'grades')}
        className="-mx-2 -my-1 flex h-full rounded-xl px-2 py-1 transition-colors hover:bg-muted/50"
      >
        <CardStat
          className="flex-1"
          label={
            size === 's'
              ? final
                ? m.grading_final_grade()
                : m.grading_current_grade()
              : final
                ? m.grading_final()
                : m.grading_current()
          }
          value={value}
          footer={
            <>
              {/* A pass/fail course has no GPA: its pass line instead. */}
              {passFail ? (
                <p>
                  {m.grading_pass_line()}{' '}
                  <span className="text-foreground tabular-nums">
                    {percentText(s.pass_threshold)}
                  </span>
                </p>
              ) : (
                <p>
                  {m.grading_gpa()}{' '}
                  {data.include_in_gpa ? (
                    <GpaValue
                      value={points}
                      letter={letter}
                      letterClassName="ml-1.5"
                      className="text-foreground"
                      animated
                    />
                  ) : (
                    <span className="text-foreground">{m.grading_not_in_gpa()}</span>
                  )}
                </p>
              )}
              {size === 'm' ? (
                <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-0.5">
                  {/* Nothing is left to aim for once the course is finished. */}
                  {data.finished ? null : (
                    <>
                      <dt>{m.grading_target_needed()}</dt>
                      <dd className="font-medium text-foreground">
                        <Concealed>{requiredText(s)}</Concealed>
                      </dd>
                    </>
                  )}
                </dl>
              ) : null}
            </>
          }
        />
      </HistoryLink>
    </HideGrades>
  )
}
