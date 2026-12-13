import type { Gradebook, GradebookSummary } from '@semestra/api-client'
import type { ReactNode } from 'react'
import { formatCredits } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { categoryColor, percentText } from '../display'
import type { WhatIf } from '../whatif'
import { ConcealedChart, GpaValue, PercentValue, useHideGrades } from './GradeValue'
import { PassOutlook } from './PassFailResult'

type Row = {
  id: string
  title: string
  weight: number
  value: number
  color: string
  /** Typed in plan mode rather than predicted. */
  assumed: boolean
}

/** A share of the 0–100 track, kept inside it. */
const share = (value: number) => `${Math.min(Math.max(value, 0), 100)}%`

/**
 * Where the course is heading on one 0–100% track: the part already earned (solid), what the
 * remaining work is predicted to add (light), and the target as a mark with its own label, so no
 * number on the card reads as the value at the mark.
 */
function Track({
  earned,
  predicted,
  target,
  targetLabel,
}: {
  earned: number
  predicted: number | null
  target: number | null
  targetLabel: string
}) {
  return (
    <div className="grid gap-1.5">
      {/* The label sits over the mark; a mark near an end keeps its label inside the card. */}
      <div className="relative h-4 text-xs text-muted-foreground">
        {target === null ? null : (
          <span
            className="absolute top-0 whitespace-nowrap tabular-nums"
            style={{
              left: share(target),
              transform: `translateX(-${Math.min(Math.max(target, 15), 85)}%)`,
            }}
          >
            {targetLabel}
          </span>
        )}
      </div>
      <div className="relative h-2.5 rounded-full bg-muted">
        {predicted === null ? null : (
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-primary/35 transition-[width] duration-500 dark:bg-primary/70 ease-out"
            style={{ width: share(predicted) }}
          />
        )}
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width] duration-500 ease-out"
          style={{ width: share(earned) }}
        />
        {target === null ? null : (
          <span
            aria-hidden
            className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={{ left: share(target) }}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full bg-primary" />
          {m.grading_track_earned({ value: percentText(earned) })}
        </span>
        {predicted === null ? null : (
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-full bg-primary/35 dark:bg-primary/70" />
            {m.grading_track_predicted({ value: percentText(Math.max(predicted - earned, 0)) })}
          </span>
        )}
      </div>
    </div>
  )
}

/**
 * The predicted final grade, how it is made up on one track against the target, and each
 * remaining assessment's predicted score. In plan mode the same card shows the plan: assumed
 * scores replace the predictions they cover. A pass/fail course aims at its pass line.
 */
export function ForecastCard({
  gradebook,
  planning,
  planned,
  whatIf,
  footer,
}: {
  gradebook: Gradebook
  planning: boolean
  planned: GradebookSummary | null
  whatIf: WhatIf
  /** The target below the list. */
  footer?: ReactNode
}) {
  const { summary: real } = gradebook
  const hideGrades = useHideGrades()
  const s = planning ? (planned ?? real) : real
  const passFail = gradebook.result.basis === 'pass_fail'
  const categories = new Map(gradebook.categories.map((c) => [c.id, c]))
  const rows: Row[] = gradebook.assessments
    .filter((a) => a.score_percentage === null && !a.dropped && a.weight > 0)
    .toSorted((a, b) => a.position - b.position)
    .flatMap((a) => {
      const assumed = planning ? whatIf.scores[a.id] : undefined
      const value = assumed ?? s.predictions[a.id]
      if (value === undefined) return []
      const category = a.category_id ? categories.get(a.category_id) : undefined
      return [
        {
          id: a.id,
          title: a.title,
          weight: a.weight,
          value: Math.round(value * 10) / 10,
          color: categoryColor(category?.color ?? 'subject-12'),
          assumed: assumed !== undefined,
        },
      ]
    })
  const value = s.final_percentage ?? s.forecast_percentage
  // The target as the track shows it: the pass line, or the chosen grade's threshold.
  // With rounding a band's threshold sits just under its whole number (79.45 for 80%), which is
  // shown as the whole number it stands for.
  const threshold = passFail ? s.pass_threshold : s.target_percentage
  const target =
    threshold !== null && gradebook.scale.round_before_lookup && !passFail
      ? Math.ceil(threshold)
      : threshold
  const targetLabel = passFail
    ? m.grading_track_pass_line({ value: percentText(target) })
    : m.grading_track_target({ value: percentText(target) })
  const title = planning ? m.grading_planned_grade() : m.grading_forecast()

  return (
    <section aria-label={title} className="rounded-2xl border border-border p-4">
      <p className="text-xs text-muted-foreground">{title}</p>
      <div className="mt-1 flex items-baseline gap-2">
        <PercentValue value={value} animated className="text-2xl font-semibold tabular-nums" />
        {passFail ? (
          <span className="text-sm text-muted-foreground">
            <PassOutlook passes={s.forecast_passes} />
          </span>
        ) : (
          <span className="flex items-baseline gap-1 text-sm font-semibold tabular-nums">
            {hideGrades ? (
              <span className="text-xs font-normal text-muted-foreground">{m.grading_gpa()}</span>
            ) : null}
            <GpaValue
              value={s.final_points ?? s.forecast_points}
              letter={s.final_letter ?? s.forecast_letter}
              letterClassName="text-sm font-semibold"
              animated
            />
          </span>
        )}
      </div>
      <ConcealedChart className="mt-3">
        <Track
          // Earned is what the real scores already give: the plan treats its assumptions as
          // marks, so its own figure would count them as earned and leave nothing expected.
          earned={real.locked_contribution ?? 0}
          predicted={value}
          target={target}
          targetLabel={targetLabel}
        />
        {rows.length > 0 ? (
          <table className="mt-3 w-full text-sm">
            <caption className="sr-only">{m.grading_forecast_rows()}</caption>
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="pb-1 text-left font-normal">
                  {m.grading_forecast_rows()}
                </th>
                <th scope="col" className="pb-1 text-right font-normal">
                  {m.grading_weight_short()}
                </th>
                <th scope="col" className="w-16 pb-1 text-right font-normal">
                  {planning ? m.grading_assumed_short() : m.grading_forecast()}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="h-7">
                  <th scope="row" className="max-w-0 truncate pr-2 text-left font-normal">
                    <span
                      aria-hidden
                      className="mr-2 inline-block size-2 rounded-full align-[0.0625rem]"
                      style={{ backgroundColor: r.color }}
                    />
                    {r.title}
                  </th>
                  <td className="text-right text-xs text-muted-foreground tabular-nums">
                    {formatCredits(r.weight)}%
                  </td>
                  <td
                    className={cn(
                      'text-right font-medium tabular-nums',
                      r.assumed ? 'text-primary' : undefined,
                    )}
                  >
                    {percentText(r.value)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </ConcealedChart>
      {footer}
    </section>
  )
}
