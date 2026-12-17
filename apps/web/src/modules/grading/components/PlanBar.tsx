import { X } from 'lucide-react'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'

/**
 * What the header bar shows in plan mode, in place of the usual title and actions, the way a
 * table's selection actions replace its filters; its height never changes.
 */
export function PlanBar({
  hint,
  hasAssumptions,
  onClearAssumptions,
  onExit,
}: {
  hint: string
  hasAssumptions: boolean
  onClearAssumptions: () => void
  onExit: () => void
}) {
  return (
    <div className="flex h-8 items-center gap-2">
      <h2 className="text-sm font-medium">{m.grading_planning()}</h2>
      <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{hint}</p>
      <Button
        variant="destructive"
        size="sm"
        disabled={!hasAssumptions}
        onClick={onClearAssumptions}
      >
        {m.grading_plan_clear()}
      </Button>
      <Button variant="destructive" size="sm" onClick={onExit}>
        <X aria-hidden />
        {m.grading_plan_exit()}
      </Button>
    </div>
  )
}
