import type { Task } from '@semestra/api-client'
import { Repeat2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { fullRepeat, repeatText } from '../repeat'

/**
 * A repeating task's mark after its due date, wherever it can be checked off: completing it makes
 * the next one (M05 §5.1). The repeat in words on hover.
 */
export function RepeatMark({ repeat }: { repeat: NonNullable<Task['repeat']> }) {
  const text = repeatText(fullRepeat(repeat))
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
