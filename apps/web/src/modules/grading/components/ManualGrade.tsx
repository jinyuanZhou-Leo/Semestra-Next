import type { Gradebook } from '@semestra/api-client'
import { gradingCourseResultUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toastError } from '@/lib/errors'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { invalidateGrading } from '../queries'
import { parseDecimal } from '../score'
import { GpaValue } from './GradeValue'
import { InlineInput } from './InlineInput'

/**
 * The course has no gradebook (M03 §2): one small card where the final grade is typed in, or for
 * a pass/fail course its result picked, and a way back to the gradebook.
 */
export function ManualGrade({ gradebook }: { gradebook: Gradebook }) {
  const queryClient = useQueryClient()
  const { result, summary: s } = gradebook
  const update = useMutation({
    ...gradingCourseResultUpdateMutation(),
    onError: toastError,
    onSuccess: () => invalidateGrading(queryClient),
  })
  const patch = (body: Parameters<typeof update.mutate>[0]['body']) =>
    update.mutate({ path: { course_id: gradebook.course_id }, body })
  const passFail = result.basis === 'pass_fail'
  const label = passFail ? m.grading_pass_fail_result() : m.grading_final_grade()

  return (
    <div className="flex flex-col items-start">
      <section aria-label={label} className="w-full max-w-md rounded-2xl border border-border p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        {passFail ? (
          <ToggleGroup
            aria-label={label}
            className={`${SEGMENTED} mt-2`}
            value={[result.pass_fail_result ?? 'pending']}
            onValueChange={([next]) =>
              next &&
              patch({ pass_fail_result: next === 'pending' ? null : (next as 'pass' | 'fail') })
            }
          >
            <ToggleGroupItem value="pending" className={SEGMENT}>
              {m.grading_pass_fail_pending()}
            </ToggleGroupItem>
            <ToggleGroupItem value="pass" className={SEGMENT}>
              {m.grading_pass()}
            </ToggleGroupItem>
            <ToggleGroupItem value="fail" className={SEGMENT}>
              {m.grading_fail()}
            </ToggleGroupItem>
          </ToggleGroup>
        ) : (
          <div className="mt-1 flex items-center gap-4">
            <span className="flex items-center gap-1 text-2xl font-semibold">
              <InlineInput
                key={`m-${result.manual_percentage ?? ''}`}
                label={label}
                placeholder="—"
                value={result.manual_percentage === null ? '' : String(result.manual_percentage)}
                onCommit={(text) => {
                  if (text.trim() === '') {
                    patch({ manual_percentage: null })
                    return true
                  }
                  const value = parseDecimal(text)
                  if (value === null || value > 1000) return false
                  patch({ manual_percentage: value })
                  return true
                }}
                className="-ml-3 h-10 w-24 border-input text-left text-2xl font-semibold md:text-2xl"
              />
              %
            </span>
            {s.final_points === null ? null : (
              <span className="flex items-baseline gap-1.5 text-sm text-muted-foreground">
                {m.grading_gpa()}
                <GpaValue
                  value={s.final_points}
                  letter={s.final_letter}
                  className="text-base font-semibold text-foreground tabular-nums"
                  letterClassName="text-sm font-semibold text-foreground"
                  animated
                />
              </span>
            )}
          </div>
        )}
        <p className="mt-3 flex flex-wrap items-center gap-x-1 border-t border-border pt-3 text-xs text-muted-foreground">
          {m.grading_no_gradebook()}
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0 text-xs"
            onClick={() => patch({ gradebook_enabled: true })}
          >
            {m.grading_use_gradebook()}
          </Button>
        </p>
      </section>
    </div>
  )
}
