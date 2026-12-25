import type { Task } from '@semestra/api-client'
import { Repeat2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { fullRepeat, repeatText } from '../repeat'

/**
 * A repeating task's mark after its due date, wherever it can be checked off: completing it makes
 * the next one (M05 §5.1). The repeat in words on hover, unless `hint` is false (the desktop app's
 * menu bar panel shows no tooltips).
 */
export function RepeatMark({
  repeat,
  hint = true,
}: {
  repeat: NonNullable<Task['repeat']>
  hint?: boolean
}) {
  const text = repeatText(fullRepeat(repeat))
  if (!hint) {
    return (
      <span className="inline-flex">
        <Repeat2 aria-hidden className="size-3.5" />
        <span className="sr-only">{text}</span>
      </span>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Repeat2 aria-hidden className="size-3.5" />
        <span className="sr-only">{text}</span>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  )
}
