import type { Course, Occurrence, Task } from '@semestra/api-client'
import { Link, useRouter } from '@tanstack/react-router'
import { CalendarCheck, CircleCheck, MapPin, Settings } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { useWindowTitle } from '@/app/host/window-bar'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { RetryAlert } from '@/components/RetryAlert'
import { desktopApp } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { useCourses } from '@/modules/academics/queries'
import { SOON } from '@/modules/schedule/countdown'
import { dayLabel, timeRange } from '@/modules/schedule/labels'
import { occurrenceColor } from '@/modules/schedule/occurrence'
import { useOpenOccurrence } from '@/modules/schedule/open'
import { type TaskActions, useTaskActions } from '@/modules/tasks/actions'
import { useCompleting } from '@/modules/tasks/completion'
import { MotionLi, TaskListPresence, useRowPresence } from '@/modules/tasks/components/presence'
import { dueLabel } from '@/modules/tasks/due'
import { taskHref } from '@/modules/tasks/linked'
import { m } from '@/paraglide/messages'
import { Checkbox } from '@/ui/checkbox'
import { Skeleton } from '@/ui/skeleton'
import { Button } from '@/ui/button'
import { type Agenda, nextLabel, nextWhen, occurrenceTitle, useAgenda } from './agenda'

/** Tasks shown; the others are one click away. */
const TASKS = 5

const ROW = 'relative flex items-center gap-2.5 px-3.5 hover:bg-muted/50'
/** A row's own button, over all of it but the check. */
const ROW_BUTTON =
  'block w-full truncate text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset'

/**
 * The desktop app's panel at its icon in the menu bar or tray (M19 §6): what is next, what else
 * there is today, and the tasks due soon, to check off. Anything chosen opens in the main window.
 */
export function TodayPanel({ programId }: { programId: string }) {
  const { agenda, ...reads } = useAgenda(programId)
  const list = useCourses(programId)
  const courses = list.data?.items
  const error = reads.error ?? (courses ? undefined : (list.error ?? undefined))
  const retry = () => {
    reads.retry()
    if (list.isError) void list.refetch()
  }
  const settings = useSettingsDialog()
  const frame = useRef<HTMLDivElement>(null)
  useWindowTitle(m.schedule_today())
  // It opens once there is something to see, as high as that is.
  const complete = (agenda !== undefined && courses !== undefined) || error !== undefined
  // Said at once as the content comes: before the panel is first seen hardly anything is drawn, and
  // an observer hears of it only then.
  const said = useRef(0)
  useLayoutEffect(() => {
    const height = frame.current?.offsetHeight
    if (!complete || !height || height === said.current) return
    said.current = height
    void desktopApp()?.fitPanel?.(height)
  })
  // And as rows open and close.
  useEffect(() => {
    const element = frame.current
    if (!complete || !element) return
    const observer = new ResizeObserver(() => {
      said.current = element.offsetHeight
      void desktopApp()?.fitPanel?.(element.offsetHeight)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [complete])
  return (
    <div ref={frame} className="flex flex-col bg-popover text-sm text-popover-foreground">
      {agenda && courses ? (
        <Content programId={programId} agenda={agenda} courses={courses} />
      ) : error !== undefined ? (
        <RetryAlert className="m-3 w-auto" error={error} onRetry={retry} />
      ) : (
        <div className="flex flex-col gap-3 p-3.5" aria-hidden>
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      )}
      <footer className="mt-2 flex items-center justify-between border-t py-1.5 pr-2 pl-0.5">
        <Button variant="ghost" size="sm" onClick={() => void desktopApp()?.openInMain()}>
          {m.desktop_today_open()}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.settings_title()}
          onClick={() => settings.open({ level: 'account' })}
        >
          <Settings aria-hidden />
        </Button>
      </footer>
    </div>
  )
}

function Content({
  programId,
  agenda,
  courses,
}: {
  programId: string
  agenda: Agenda
  courses: readonly Course[]
}) {
  const router = useRouter()
  const openOccurrence = useOpenOccurrence(programId)
  const { actions } = useTaskActions()
  const { now, today, timezone, week, next, later, tasks, taskCount } = agenda
  const shown = tasks.slice(0, TASKS)
  const more = taskCount - shown.length
  return (
    <>
      <header className="flex items-baseline justify-between px-3.5 pt-3">
        <h1 className="font-heading text-base font-semibold">{dayLabel(today)}</h1>
        <span className="text-xs text-muted-foreground">{week}</span>
      </header>
      {next ? (
        // The one thing to see at a glance, set apart from the lists under it.
        <Section
          className="mx-2 mt-2.5 rounded-lg bg-muted/60 pt-2 pb-0.5"
          title={nextLabel(next, now)}
          aside={nextWhen(next, agenda)}
          soon={new Date(next.start_at).getTime() - now < SOON}
          inset="px-2.5"
        >
          <NextLine occurrence={next} timezone={timezone} open={openOccurrence(next)} />
        </Section>
      ) : (
        <Section title={m.schedule_card_next()}>
          <Nothing icon={<CalendarCheck aria-hidden />}>{m.schedule_next_none()}</Nothing>
        </Section>
      )}
      {later.length > 0 ? (
        <Section title={m.desktop_today_later()}>
          {later.map((o) => (
            <LaterLine key={o.id} occurrence={o} timezone={timezone} open={openOccurrence(o)} />
          ))}
        </Section>
      ) : null}
      <div className="mx-3.5 mt-2 border-t" />
      <Section title={m.tasks_name()}>
        {tasks.length === 0 ? (
          <Nothing icon={<CircleCheck aria-hidden />}>{m.mobile_today_no_tasks()}</Nothing>
        ) : (
          <ul>
            <TaskListPresence>
              {shown.map((task) => (
                <TaskLine
                  key={task.id}
                  task={task}
                  course={courses.find((course) => course.id === task.course_id)}
                  today={today}
                  actions={actions}
                  onOpen={() => router.history.push(taskHref(task))}
                />
              ))}
            </TaskListPresence>
          </ul>
        )}
        {more > 0 ? (
          <Link
            to="/p/$programId/$page"
            params={{ programId, page: 'tasks' }}
            className={cn(ROW, 'py-1.5 text-xs text-muted-foreground')}
          >
            {m.desktop_today_more_tasks({ count: more })}
          </Link>
        ) : null}
      </Section>
    </>
  )
}

function Section({
  title,
  aside,
  soon = false,
  inset = 'px-3.5',
  className,
  children,
}: {
  title: string
  aside?: string | null
  /** The aside is worth a glance. */
  soon?: boolean
  inset?: string
  className?: string
  children: ReactNode
}) {
  return (
    <section aria-label={title} className={cn('pt-2.5', className)}>
      <div className={cn('flex justify-between gap-2 pb-0.5 text-xs text-muted-foreground', inset)}>
        <h2 className="font-medium">{title}</h2>
        {aside ? <span className={cn(soon && 'font-medium text-primary')}>{aside}</span> : null}
      </div>
      {children}
    </section>
  )
}

function Nothing({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 px-3.5 py-2 text-muted-foreground [&>svg]:size-4">
      {icon}
      {children}
    </p>
  )
}

type LineProps = {
  occurrence: Occurrence
  timezone: string
  open: (() => void) | undefined
}

function ColorBar({ occurrence }: { occurrence: Occurrence }) {
  return (
    <span
      aria-hidden
      className="w-1 shrink-0 self-stretch rounded-full"
      style={{ backgroundColor: occurrenceColor(occurrence) }}
    />
  )
}

/** A row's title, a button over the whole row when there is something to open. */
function Title({ occurrence, open }: Pick<LineProps, 'occurrence' | 'open'>) {
  const title = occurrenceTitle(occurrence)
  return open ? (
    <button type="button" className={ROW_BUTTON} onClick={open}>
      {title}
    </button>
  ) : (
    title
  )
}

function Location({ name }: { name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <MapPin aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  )
}

function NextLine({ occurrence: o, timezone, open }: LineProps) {
  return (
    <div className={cn(ROW, 'rounded-b-lg px-2.5 py-1.5', !open && 'hover:bg-transparent')}>
      <ColorBar occurrence={o} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-base font-semibold">
          <Title occurrence={o} open={open} />
        </div>
        <div className="flex items-center gap-3 tabular-nums">
          <span className="shrink-0">{timeRange(o, timezone)}</span>
          {o.location ? <Location name={o.location} /> : null}
        </div>
      </div>
    </div>
  )
}

/** The rest of the day, one line each. */
function LaterLine({ occurrence: o, timezone, open }: LineProps) {
  return (
    <div className={cn(ROW, 'py-1', !open && 'hover:bg-transparent')}>
      <ColorBar occurrence={o} />
      <div className="min-w-0 flex-1 truncate">
        <Title occurrence={o} open={open} />
      </div>
      {o.location ? (
        <span className="max-w-24 shrink-0 truncate text-xs text-muted-foreground">
          {o.location}
        </span>
      ) : null}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {timeRange(o, timezone)}
      </span>
    </div>
  )
}

function TaskLine({
  task,
  course,
  today,
  actions,
  onOpen,
}: {
  task: Task
  course: Course | undefined
  today: string
  actions: TaskActions
  onOpen: () => void
}) {
  // Just checked off: shown done, still in its place until it is saved (`completion.ts`).
  const completing = useCompleting(task.id)
  const done = task.completed_at !== null || completing !== null
  const presence = useRowPresence(task.id, { padY: 6 })
  return (
    <MotionLi {...presence} data-completing={completing ?? undefined} className={cn(ROW, 'py-1.5')}>
      <Checkbox
        checked={done}
        aria-label={m.tasks_complete({ title: task.title })}
        // A ring in the course's color, so it reads as something to tick and names the course.
        className={cn(
          'task-check relative z-10 size-4.5 rounded-full border-[1.5px]',
          !done && 'border-muted-foreground/50 bg-transparent dark:bg-transparent',
        )}
        style={!done && course ? { borderColor: courseColor(course) } : undefined}
        onCheckedChange={(checked) => void actions.complete(task.id, checked)}
      />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className={cn(ROW_BUTTON, done && 'text-muted-foreground')}
          onClick={onOpen}
        >
          <span className="task-title">{task.title}</span>
        </button>
        {course ? (
          <div className="truncate text-xs text-muted-foreground">{courseLabel(course)}</div>
        ) : null}
      </div>
      <span
        className={cn(
          'shrink-0 text-xs tabular-nums',
          task.overdue && !done ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {dueLabel(task, today)}
      </span>
    </MotionLi>
  )
}
