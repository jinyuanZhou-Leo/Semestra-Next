import type { Gradebook, GradebookSummary, ScaleBand } from '@semestra/api-client'
import {
  gradingCourseResultUpdateMutation,
  gradingScoreSuggestMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import { useId } from 'react'
import { toastError } from '@/lib/errors'
import { formatCredits, formatGpa } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Field, FieldLabel } from '@/ui/field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { GRADE_MASK, percentText } from '../display'
import { parseDecimal } from '../score'
import { InlineInput } from './InlineInput'
import { invalidateGrading, putInGradebook, useGradingScale } from '../queries'
import type { WhatIf } from '../whatif'
import { Concealed, useHideGrades } from './GradeValue'
import { requiredText } from './Stat'

/** One choice of the target picker: a grade point value and the band(s) that give it. */
type TargetOption = { value: string; points: number; letter: string | null; min: number | null }

/**
 * The scale's grade point values from high to low, each with the lowest percentage that earns it;
 * a saved target off the scale (typed before, or on another scale) stays as its own choice.
 */
function targetOptions(bands: readonly ScaleBand[], current: number): TargetOption[] {
  const byPoints = new Map<number, TargetOption>()
  for (const band of bands.toSorted((a, b) => a.min - b.min)) {
    const seen = byPoints.get(band.points)
    // The lowest band of a value sets the threshold; the highest names it (A+ over A).
    if (seen) seen.letter = band.letter ?? seen.letter
    else
      byPoints.set(band.points, {
        value: String(band.points),
        points: band.points,
        letter: band.letter ?? null,
        min: band.min,
      })
  }
  if (!byPoints.has(current))
    byPoints.set(current, { value: String(current), points: current, letter: null, min: null })
  return [...byPoints.values()].filter((o) => o.points > 0).toSorted((a, b) => b.points - a.points)
}

/** A choice as text: "3.7 · A− (≥ 80%)"; with GPA hidden only the threshold shows. */
function optionLabel(option: TargetOption, hideGrades: boolean): string {
  const threshold = option.min === null ? '' : `≥ ${percentText(option.min)}`
  if (hideGrades) return threshold || GRADE_MASK
  const grade = [formatGpa(option.points, 1), option.letter].filter(Boolean).join(' · ')
  return threshold ? `${grade} (${threshold})` : grade
}

/**
 * The course's goal (saved) picked from the scale, and what the remaining work has to average to
 * reach it. In plan mode the same goal drives the assumptions: the figures count them, and
 * "fill in" writes the assumptions that reach it.
 */
export function CourseTarget({
  gradebook,
  planning,
  planned,
  whatIf,
  onChange,
}: {
  gradebook: Gradebook
  planning: boolean
  planned: GradebookSummary | null
  whatIf: WhatIf
  onChange: (next: WhatIf) => void
}) {
  const queryClient = useQueryClient()
  const hideGrades = useHideGrades()
  const { summary: s, course_id: courseId, program_id: programId } = gradebook
  const bands = useGradingScale(programId).data?.bands ?? []
  const items = targetOptions(bands, s.target_points).map((o) => ({
    value: o.value,
    label: optionLabel(o, hideGrades),
  }))
  const update = useMutation({
    ...gradingCourseResultUpdateMutation(),
    onError: toastError,
    onSuccess: (saved) => {
      putInGradebook(queryClient, saved.course_id, { result: saved })
      invalidateGrading(queryClient)
    },
  })
  const suggest = useMutation({ ...gradingScoreSuggestMutation(), onError: toastError })
  const pick = (value: string | null) => {
    if (value === null) return
    // "Out of reach" was the answer for the old target.
    suggest.reset()
    update.mutate({ path: { course_id: courseId }, body: { target_points: Number(value) } })
  }
  const autoFill = () =>
    suggest.mutate(
      { path: { course_id: courseId }, body: { target: null } },
      {
        onSuccess: (result) =>
          onChange({
            ...whatIf,
            scores: Object.fromEntries(result.items.map((i) => [i.assessment_id, i.score])),
          }),
      },
    )
  const figures = planning ? planned : s
  const selectId = useId()
  if (gradebook.result.basis === 'pass_fail')
    return (
      <PassLine
        gradebook={gradebook}
        figures={figures}
        onChange={(pass_threshold) =>
          update.mutate({ path: { course_id: courseId }, body: { pass_threshold } })
        }
      />
    )
  // With GPA hidden the choices are only thresholds, so the picker is named after the grade.
  const label = hideGrades ? m.grading_target_grade() : m.grading_target_gpa()
  return (
    <section aria-label={label} className="mt-3 space-y-2 border-t border-border pt-3">
      <Field>
        <FieldLabel htmlFor={selectId}>{label}</FieldLabel>
        <Select value={String(s.target_points)} onValueChange={pick} items={items}>
          <SelectTrigger id={selectId} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <Needed figures={figures} fallback={s} />
      {planning ? (
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          disabled={suggest.isPending}
          onClick={autoFill}
        >
          <Sparkles aria-hidden />
          {m.grading_autofill()}
        </Button>
      ) : null}
      {planning && suggest.data && !suggest.data.reachable ? (
        <output className="block text-xs text-destructive">
          <Concealed>
            {m.grading_autofill_unreachable({
              best: percentText(suggest.data.resulting_percentage),
            })}
          </Concealed>
        </output>
      ) : null}
    </section>
  )
}

/** What the remaining work has to average to reach the goal, or that it is settled. */
function Needed({
  figures,
  fallback,
}: {
  figures: GradebookSummary | null
  fallback: GradebookSummary
}) {
  return (
    <p className="text-sm">
      {figures && figures.remaining_weight === 0 ? (
        <span className="font-medium">
          <Concealed>{requiredText(figures)}</Concealed>
        </span>
      ) : (
        <>
          <span className="text-muted-foreground">
            {m.grading_target_needed_rest({
              remaining: formatCredits((figures ?? fallback).remaining_weight),
            })}
          </span>{' '}
          <span className="font-medium tabular-nums">
            {figures ? <Concealed>{requiredText(figures)}</Concealed> : '—'}
          </span>
        </>
      )}
    </p>
  )
}

/**
 * A pass/fail course's goal is its pass line: the scale's (where it starts giving grade points)
 * until the course sets its own.
 */
function PassLine({
  gradebook,
  figures,
  onChange,
}: {
  gradebook: Gradebook
  figures: GradebookSummary | null
  onChange: (value: number | null) => void
}) {
  const { summary: s, result, scale } = gradebook
  // Empty while the course follows the scale, whose line is the placeholder.
  const shown = result.pass_threshold === null ? '' : formatCredits(result.pass_threshold)
  return (
    <section
      aria-label={m.grading_pass_line()}
      className="mt-3 space-y-2 border-t border-border pt-3"
    >
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex-1 text-sm font-medium">
          {m.grading_pass_line()}
        </span>
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <InlineInput
            key={shown}
            label={m.grading_pass_line()}
            value={shown}
            placeholder={formatCredits(scale.pass_line)}
            className="w-16 border-input"
            onCommit={(text) => {
              if (text.trim() === '') {
                onChange(null)
                return true
              }
              const value = parseDecimal(text)
              if (value === null || value > 100) return false
              onChange(value)
              return true
            }}
          />
          %
        </span>
      </div>
      <Needed figures={figures} fallback={s} />
    </section>
  )
}
