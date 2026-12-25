import type { Course, Occurrence } from '@semestra/api-client'
import { Link, useRouter } from '@tanstack/react-router'
import { CalendarCheck, Settings } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { CARD_LABEL, CARD_ROW } from '@/app/board/card-ui'
import { useWindowTitle } from '@/app/host/window-bar'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { RetryAlert } from '@/components/RetryAlert'
import { desktopApp } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import { useCourses } from '@/modules/academics/queries'
import { SOON } from '@/modules/schedule/countdown'
import { OccurrenceRow } from '@/modules/schedule/components/OccurrenceRow'
import { dayLabel } from '@/modules/schedule/labels'
import { useOpenOccurrence } from '@/modules/schedule/open'
import { useTaskActions } from '@/modules/tasks/actions'
import { CompactTasks } from '@/modules/tasks/components/CompactTasks'
import { taskHref } from '@/modules/tasks/linked'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { Separator } from '@/ui/separator'
import { Skeleton } from '@/ui/skeleton'
import { type Agenda, nextLabel, nextWhen, useAgenda } from './agenda'

/** Tasks shown; the others are one click away. */
const TASKS = 5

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
      <Separator className="mt-2" />
      <footer className="flex items-center justify-between py-1.5 pr-2 pl-0.5">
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
  const row = (o: Occurrence) => (
    <OccurrenceRow occurrence={o} timezone={timezone} hints={false} onClick={openOccurrence(o)} />
  )
  return (
    <>
      <header className="flex items-baseline justify-between px-3.5 pt-3">
        <h1 className="font-heading text-base font-semibold">{dayLabel(today)}</h1>
        <span className="text-xs text-muted-foreground">{week}</span>
      </header>
      {next ? (
        <Section
          title={nextLabel(next, now)}
          aside={nextWhen(next, agenda)}
          soon={new Date(next.start_at).getTime() - now < SOON}
        >
          {row(next)}
        </Section>
      ) : (
        <Section title={m.schedule_card_next()}>
          <Empty className="border-0 p-0 py-2">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarCheck aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.schedule_next_none()}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </Section>
      )}
      {later.length > 0 ? (
        <Section title={m.desktop_today_later()}>
          <ul>
            {later.map((o) => (
              <li key={o.id}>{row(o)}</li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Separator className="mt-2" />
      <Section title={m.tasks_name()}>
        <CompactTasks
          programId={programId}
          tasks={shown}
          actions={actions}
          emptyTitle={m.mobile_today_no_tasks()}
          courses={courses}
          onOpen={(task) => router.history.push(taskHref(task))}
          hints={false}
        />
        {more > 0 ? (
          <Link
            to="/p/$programId/$page"
            params={{ programId, page: 'tasks' }}
            className={cn(CARD_ROW, 'text-muted-foreground')}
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
  children,
}: {
  title: string
  aside?: string | null
  /** The aside is worth a glance. */
  soon?: boolean
  children: ReactNode
}) {
  return (
    // Rows bring their own `px-2`, so their text lines up with the heading.
    <section aria-label={title} className="px-1.5 pt-2.5">
      <div className="flex justify-between gap-2 px-2 pb-0.5">
        <h2 className={CARD_LABEL}>{title}</h2>
        {aside ? (
          <span className={cn(CARD_LABEL, soon && 'font-medium text-primary')}>{aside}</span>
        ) : null}
      </div>
      {children}
    </section>
  )
}
