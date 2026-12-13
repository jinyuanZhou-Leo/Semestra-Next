import { CalendarPlus } from 'lucide-react'
import type { CardProps } from '@/app/extensions'
import { Button } from '@/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { useNewTerm } from '../new-term'

/** "New term" in the Terms card's header, so the card body is all timeline. */
export default function TermsActions({ scope }: CardProps) {
  const newTerm = useNewTerm(scope.programId)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={newTerm.label}
            className="text-muted-foreground"
            {...newTerm.props}
          />
        }
      >
        <CalendarPlus aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{newTerm.label}</TooltipContent>
    </Tooltip>
  )
}
