import type { GradebookSummary } from '@semestra/api-client'
import { CircleCheck, CircleDashed, CircleX } from 'lucide-react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Concealed } from './GradeValue'

/** Whether the final or forecast percentage passes, in words (the server reads it as the scale
 * does); empty without one. */
export function passOutlook(passes: boolean | null): string {
  if (passes === null) return ''
  return passes ? m.grading_pass_likely() : m.grading_fail_likely()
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
    <span className={cn('inline-flex items-center gap-1.5', tone, className)}>
      <Concealed before={<Icon aria-hidden className="mr-1.5 inline size-[0.9em]" />}>
        {label}
      </Concealed>
    </span>
  )
}
