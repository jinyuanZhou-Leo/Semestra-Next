import type { CourseGrade, TermGrades } from '@semestra/api-client'
import { useState } from 'react'
import { formatCredits, formatGpa } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { percentText } from '../display'
import { CompositionRing, type RingSlice } from './CompositionRing'
import { GpaValue, PercentValue } from './GradeValue'

type Slice = RingSlice & { name: string; course: CourseGrade }

/** A course that can take a share of the term GPA: graded by percentage, with credits here. */
const countsTowardGpa = (c: CourseGrade) =>
  c.include_in_gpa && c.basis === 'percentage' && (c.attributed_credits ?? 0) > 0

const FALLBACK_COLOR = 'var(--muted-foreground)'

const STATUS_LABEL = {
  completed: () => m.grading_status_completed(),
  in_progress: () => m.grading_status_in_progress(),
  passed: () => m.grading_status_passed(),
  failed: () => m.grading_status_failed(),
} as const

export const courseStatusLabel = (status: CourseGrade['status']) => STATUS_LABEL[status]()

function SliceDetails({ slice }: { slice: Slice }) {
  const c = slice.course
  const rows: [string, string][] = [
    // A year-long course puts part of its credits in this term, like the table's credits column.
    [
      m.grading_credits(),
      c.year_long
        ? `${formatCredits(slice.weight)} / ${formatCredits(c.credits)}`
        : formatCredits(c.credits),
    ],
    [m.grading_status(), courseStatusLabel(c.status)],
    // An unfinished course has a current average, not a final percentage.
    c.status === 'in_progress'
      ? [m.grading_current(), percentText(c.current_percentage)]
      : [m.grading_percentage(), percentText(c.percentage)],
    [m.grading_gpa(), c.points === null ? '—' : formatGpa(c.points)],
  ]
  return (
    <div className="grid min-w-40 gap-1.5">
      <div className="flex items-center gap-1.5 font-medium">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: slice.color }}
        />
        {slice.name}
      </div>
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-4">
          <span className="text-muted-foreground">{label}</span>
          <span className="font-medium tabular-nums">{value}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * How the term GPA is made up (M03 §5.2), in the same card as a course's grade breakdown: a ring
 * with each course's credits, solid once the course counts, the average in its middle and the
 * GPA beside it. It shows real grades only; plan results live in other cards.
 */
export function TermComposition({
  term,
  colors,
  label,
}: {
  term: TermGrades
  /** Display color per course id. */
  colors: ReadonlyMap<string, string>
  /** How a course is named. */
  label: (c: CourseGrade) => string
}) {
  const [hovered, setHovered] = useState<string | null>(null)
  const data: Slice[] = term.courses.filter(countsTowardGpa).map((c) => {
    const weight = c.attributed_credits ?? 0
    return {
      key: c.course_id,
      name: label(c),
      color: colors.get(c.course_id) ?? FALLBACK_COLOR,
      weight,
      graded: c.counts_in_gpa ? weight : 0,
      course: c,
    }
  })
  const counted = term.credits_counted

  return (
    <section aria-label={m.grading_composition()} className="rounded-2xl border border-border p-4">
      <div className="flex items-center gap-4">
        <CompositionRing
          data={data}
          hovered={hovered}
          onHoveredChange={setHovered}
          renderDetails={(slice) => <SliceDetails slice={slice} />}
        >
          <span className="text-xl font-semibold tabular-nums">
            <PercentValue value={term.average_percentage} animated />
          </span>
          <span className="text-xs text-muted-foreground">{m.grading_average()}</span>
        </CompositionRing>
        <dl className="grid min-w-0 gap-3">
          <div>
            <dt className="text-xs text-muted-foreground">{m.grading_term_gpa()}</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              <GpaValue value={term.gpa} animated />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{m.grading_credits_counted()}</dt>
            <dd className="text-base font-semibold tabular-nums">
              {counted === null ? '—' : formatCredits(counted)}{' '}
              <span className="text-xs font-normal text-muted-foreground">
                {m.grading_credits_of({ total: formatCredits(term.credits_total) })}
              </span>
            </dd>
          </div>
        </dl>
      </div>
      {term.excluded_count > 0 || term.in_progress_count > 0 ? (
        <div className="mt-3 grid gap-1 border-t border-border pt-3 text-xs">
          {term.excluded_count > 0 ? (
            <dl className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{m.grading_excluded()}</dt>
              <dd className="font-medium tabular-nums">{term.excluded_count}</dd>
            </dl>
          ) : null}
          {term.in_progress_count > 0 ? (
            <dl className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{m.grading_waiting()}</dt>
              <dd className="font-medium tabular-nums">{term.in_progress_count}</dd>
            </dl>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
