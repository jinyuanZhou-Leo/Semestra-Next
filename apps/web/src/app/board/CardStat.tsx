import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { CARD_LABEL, CARD_VALUE } from './card-ui'

/**
 * The layout of a number card (term GPA, course grade, open tasks): a label, the number, and
 * details pinned to the bottom, at the same places on every such card so cards side by side line
 * up. On a small card the label is the card's name (the host hides the title row there).
 */
export function CardStat({
  label,
  value,
  detail,
  footer,
  className,
}: {
  label?: ReactNode
  value: ReactNode
  /** One line right under the value (what the value is about), before the bottom details. */
  detail?: ReactNode
  footer?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex h-full min-w-0 flex-col', className)}>
      {label ? <p className={CARD_LABEL}>{label}</p> : null}
      <div className={cn('mt-1', CARD_VALUE)}>{value}</div>
      {detail ? <p className="truncate text-sm">{detail}</p> : null}
      {footer ? (
        <div className="mt-auto space-y-0.5 pt-2 text-xs text-muted-foreground">{footer}</div>
      ) : null}
    </div>
  )
}
