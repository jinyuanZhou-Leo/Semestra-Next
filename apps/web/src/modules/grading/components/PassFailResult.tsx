import type { GradebookSummary } from '@semestra/api-client'
import { CircleCheck, CircleDashed, CircleX } from 'lucide-react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Concealed } from './GradeValue'

/** Whether a predicted or planned percentage would pass, in words; empty without one. */
export function passOutlook(
  s: Pick<GradebookSummary, 'pass_threshold'>,
  value: number | null,
): string {
  if (value === null || s.pass_threshold === null) return ''
  return value >= s.pass_threshold ? m.grading_pass_likely() : m.grading_fail_likely()
}

/**
 * A pass/fail course's result: passed or failed once it is settled (the official result, or the
 * gradebook complete), otherwise pending.
 */
export function PassFailResult({
  status,
  className,
}: {
  status: GradebookSummary['status']
  className?: string
}) {
  const [Icon, label, tone] =
    status === 'passed'
      ? [CircleCheck, m.grading_pass(), 'text-primary']
      : status === 'failed'
        ? [CircleX, m.grading_fail(), 'text-destructive']
        : [CircleDashed, m.grading_pass_fail_pending(), 'text-muted-foreground']
  return (
    <Concealed className={className}>
      <span className={cn('inline-flex items-center gap-1.5', tone, className)}>
        <Icon aria-hidden className="size-[0.9em]" />
        {label}
      </span>
    </Concealed>
  )
}
