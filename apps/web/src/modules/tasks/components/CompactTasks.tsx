import type { ReactNode } from 'react'
import type { Task } from '@semestra/api-client'
import { CircleCheck } from 'lucide-react'
import { CARD_ROW_HOVER } from '@/app/board/card-ui'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Checkbox } from '@/ui/checkbox'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import type { TaskActions } from '../actions'
import { useCompleting } from '../completion'
import { dueLabel, isOverdue } from '../due'
import { useProgramToday } from '../queries'
import { MotionLi, TaskListPresence, useRowPresence } from './presence'
import { TaskPriority } from './priority'
import { RepeatMark } from './RepeatMark'
import { useJustAdded } from '../just-added'

/** The tasks of a board card: check them off; `newRow` (the card's new task) goes at the end. */
export function CompactTasks({
  programId,
  tasks,
  actions,
  emptyTitle,
  newRow,
}: {
  programId: string
  tasks: readonly Task[]
  actions: TaskActions
  emptyTitle: string
  newRow?: ReactNode
}) {
  const today = useProgramToday(programId)
  if (tasks.length === 0 && !newRow) {
    return (
      <Empty className="border-0 p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleCheck aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{emptyTitle}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    // On a card: rows just added keep their gap in the card's colour.
    <ul className="[--just-added-gap:var(--card)]">
      <TaskListPresence>
        {tasks.map((task) => (
          <CompactTask key={task.id} task={task} today={today} actions={actions} />
        ))}
      </TaskListPresence>
      {newRow}
    </ul>
  )
}

function CompactTask({
  task,
  today,
  actions,
}: {
  task: Task
  today: string
  actions: TaskActions
}) {
  // Just checked off: shown done, still in its place until it is saved (`completion.ts`).
  const completing = useCompleting(task.id)
  const justAdded = useJustAdded(task.id)
  const done = task.completed_at !== null || completing !== null
  const presence = useRowPresence(task.id, { padY: 6 })
  return (
    <MotionLi
      {...presence}
      data-completing={completing ?? undefined}
      data-just-added={justAdded || undefined}
      className={cn('flex items-center gap-2 px-2 py-1.5', CARD_ROW_HOVER)}
    >
      <Checkbox
        checked={done}
        aria-label={m.tasks_complete({ title: task.title })}
        className="task-check size-4.5 rounded-full"
        onCheckedChange={(checked) => void actions.complete(task.id, checked)}
      />
      <span className={cn('min-w-0 flex-1 truncate text-sm', done && 'text-muted-foreground')}>
        <span className="task-title">{task.title}</span>
      </span>
      <TaskPriority priority={task.priority} />
      {task.due_date ? (
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 text-xs tabular-nums',
            !done && isOverdue(task, today) ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {dueLabel(task, today)}
          {task.repeat ? <RepeatMark repeat={task.repeat} /> : null}
        </span>
      ) : null}
    </MotionLi>
  )
}
