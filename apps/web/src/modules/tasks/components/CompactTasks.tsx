import type { ReactNode } from 'react'
import type { Course, Task } from '@semestra/api-client'
import { CircleCheck } from 'lucide-react'
import { CARD_DOT, CARD_ROW_HOVER } from '@/app/board/card-ui'
import { cn } from '@/lib/utils'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { m } from '@/paraglide/messages'
import { Checkbox } from '@/ui/checkbox'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import type { TaskActions } from '../actions'
import { useCompleting } from '../completion'
import { dueLabel } from '../due'
import { useProgramToday } from '../queries'
import { MotionLi, TaskListPresence, useRowPresence } from './presence'
import { TaskPriority } from './priority'
import { RepeatMark } from './RepeatMark'
import { useJustAdded } from '../just-added'

/**
 * The tasks of a board card, and of the desktop app's menu bar panel: check them off; `newRow`
 * (the card's new task) goes at the end.
 */
export function CompactTasks({
  programId,
  tasks,
  actions,
  emptyTitle,
  empty,
  newRow,
  courses,
  onOpen,
  hints = true,
}: {
  programId: string
  tasks: readonly Task[]
  actions: TaskActions
  emptyTitle: string
  /** Shown instead of the card's empty state where there is no room for it. */
  empty?: ReactNode
  newRow?: ReactNode
  /** Marks each task of a course with the course's dot. */
  courses?: readonly Course[]
  /** Makes each title open its task. */
  onOpen?: (task: Task) => void
  /** `false` where nothing shows tooltips. */
  hints?: boolean
}) {
  const today = useProgramToday(programId)
  if (tasks.length === 0 && !newRow) {
    return (
      empty ?? (
        <Empty className="border-0 p-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CircleCheck aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{emptyTitle}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )
    )
  }
  return (
    // On a card: rows just added keep their gap in the card's colour.
    <ul className="[--just-added-gap:var(--card)]">
      <TaskListPresence>
        {tasks.map((task) => (
          <CompactTask
            key={task.id}
            task={task}
            course={courses?.find((course) => course.id === task.course_id)}
            today={today}
            actions={actions}
            onOpen={onOpen}
            hints={hints}
          />
        ))}
      </TaskListPresence>
      {newRow}
    </ul>
  )
}

function CompactTask({
  task,
  course,
  today,
  actions,
  onOpen,
  hints,
}: {
  task: Task
  course: Course | undefined
  today: string
  actions: TaskActions
  onOpen: ((task: Task) => void) | undefined
  hints: boolean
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
      className={cn('flex items-center gap-2 px-2 py-1.5', onOpen && 'relative', CARD_ROW_HOVER)}
    >
      <Checkbox
        checked={done}
        aria-label={m.tasks_complete({ title: task.title })}
        // Above the title's button, which is stretched over the row.
        className={cn('task-check size-4.5 rounded-full', onOpen && 'z-10')}
        onCheckedChange={(checked) => void actions.complete(task.id, checked)}
      />
      {course ? (
        <span className={CARD_DOT} style={{ backgroundColor: courseColor(course) }}>
          <span className="sr-only">{courseLabel(course)}</span>
        </span>
      ) : null}
      <span className={cn('min-w-0 flex-1 truncate text-sm', done && 'text-muted-foreground')}>
        {onOpen ? (
          <button
            type="button"
            // The whole row opens the task, and shows the focus.
            className="block w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
            onClick={() => onOpen(task)}
          >
            <span className="task-title">{task.title}</span>
          </button>
        ) : (
          <span className="task-title">{task.title}</span>
        )}
      </span>
      <TaskPriority priority={task.priority} />
      {task.due_date ? (
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 text-xs tabular-nums',
            task.overdue && !done ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {dueLabel(task, today)}
          {task.repeat ? <RepeatMark repeat={task.repeat} hint={hints} /> : null}
        </span>
      ) : null}
    </MotionLi>
  )
}
