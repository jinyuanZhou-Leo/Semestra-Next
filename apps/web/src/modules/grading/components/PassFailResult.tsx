import type { CourseGrade, GradebookSummary } from '@semestra/api-client'
import { CircleCheck, CircleDashed, CircleX } from 'lucide-react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import { GRADE_MASK } from '../display'
import { Concealed, useHideGrades } from './GradeValue'

// A pass/fail course's result, settled or forecast, is a grade: while the Program hides grades it
// hides like a percentage (M03 §5.3), wherever it shows. Everything that shows one goes through
// this file.

const STATUS_LABEL = {
  completed: () => m.grading_status_completed(),
  in_progress: () => m.grading_status_in_progress(),
  passed: () => m.grading_status_passed(),
  failed: () => m.grading_status_failed(),
} as const

/** Whether a course status is a pass/fail result. */
const isResult = (status: CourseGrade['status']) => status === 'passed' || status === 'failed'

/** A course's status in the term table: the result of a pass/fail course hides with the grades,
 * and so does the red of a fail. */
export function CourseStatusBadge({ status }: { status: CourseGrade['status'] }) {
  const hidden = useHideGrades()
  const label = STATUS_LABEL[status]()
  return (
    <Badge variant={status === 'failed' && !hidden ? 'destructive' : 'secondary'}>
      {isResult(status) ? <Concealed>{label}</Concealed> : label}
    </Badge>
  )
}

/** A course's status as plain text (a tooltip's row): masked like a grade when it is a result. */
export function courseStatusText(status: CourseGrade['status'], hidden: boolean): string {
  return hidden && isResult(status) ? GRADE_MASK : STATUS_LABEL[status]()
}

/** Whether the final or forecast percentage passes, in words (the server reads it as the scale
 * does); nothing without one. */
export function PassOutlook({ passes }: { passes: boolean | null }) {
  if (passes === null) return null
  return <Concealed>{passes ? m.grading_pass_likely() : m.grading_fail_likely()}</Concealed>
}

/** A settled result in a word ("Pass"), for a headline figure. */
export function ResultText({ status }: { status: 'passed' | 'failed' }) {
  return <Concealed>{status === 'passed' ? m.grading_pass() : m.grading_fail()}</Concealed>
}

/**
 * A pass/fail course's result: passed or failed once it is settled (the official result, or the
 * gradebook complete), otherwise pending. A settled one hides with its color; pending is no grade.
 */
export function PassFailResult({
  status,
  className,
}: {
  status: GradebookSummary['status']
  className?: string
}) {
  const hidden = useHideGrades()
  const [Icon, label, tone] =
    status === 'passed'
      ? [CircleCheck, m.grading_pass(), 'text-primary']
      : status === 'failed'
        ? [CircleX, m.grading_fail(), 'text-destructive']
        : [CircleDashed, m.grading_pass_fail_pending(), 'text-muted-foreground']
  const icon = <Icon aria-hidden className="mr-1.5 inline size-[0.9em]" />
  if (!isResult(status)) {
    return (
      <span className={cn('inline-flex items-center', tone, className)}>
        {icon}
        {label}
      </span>
    )
  }
  return (
    <span className={cn('inline-flex items-center', !hidden && tone, className)}>
      <Concealed before={icon}>{label}</Concealed>
    </span>
  )
}
