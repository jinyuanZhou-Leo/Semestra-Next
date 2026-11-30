import type { TriggerItem } from '@semestra/api-client'
import { useNavigate } from '@tanstack/react-router'
import {
  AlarmClock,
  Award,
  CalendarClock,
  FileText,
  type LucideIcon,
  Megaphone,
  NotebookPen,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import type { EventKind } from './trigger'

const ICONS: Record<EventKind, LucideIcon> = {
  announcement: Megaphone,
  assignment: NotebookPen,
  grade: Award,
  due_changed: CalendarClock,
  file: FileText,
  due_soon: AlarmClock,
}

/** "ECE201: Tutorial 9 moved online": one thing a run ran on. */
export function triggerItemText(item: Pick<TriggerItem, 'course' | 'title'>): string {
  return item.course ? `${item.course}: ${item.title}` : item.title
}

/**
 * What a routine's run on events ran on (M12 自动任务), in its message under the prompt: each
 * opens where it is in the app (the announcement, the assignment, the file, the to-do).
 */
export function TriggerChips({
  items,
  className,
}: {
  items: readonly TriggerItem[]
  className?: string
}) {
  const navigate = useNavigate()
  return (
    <div className={cn('flex flex-wrap gap-1.5 whitespace-normal', className)}>
      {items.map((item) => {
        const Icon = ICONS[item.event as EventKind] ?? Megaphone
        return (
          <button
            key={item.ref}
            type="button"
            className="inline-flex max-w-full items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-sm text-primary outline-none hover:bg-primary/15 focus-visible:ring-3 focus-visible:ring-ring/30"
            onClick={() => void navigate({ href: item.url })}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{triggerItemText(item)}</span>
          </button>
        )
      })}
    </div>
  )
}
