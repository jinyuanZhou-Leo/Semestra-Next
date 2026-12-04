import { CalendarCheck, MapPin } from 'lucide-react'
import { CardSkeleton } from '@/app/board/CardSkeleton'
import { CardStat } from '@/app/board/CardStat'
import type { CardProps } from '@/app/extensions'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { countdown } from '../countdown'
import { useNow } from '@/hooks/use-now'
import { useProgramTimezone } from '../hooks'
import { dayLabel, timeParts } from '../labels'
import { useOpenOccurrence } from '../open'
import { useOccurrences } from '../queries'
import { todayIn, wallDate } from '../time'
import { plusDays } from '@/lib/day'

const SOON = 60 * 60_000

/**
 * When and where this course meets next (M04 §5.5), looking two weeks ahead. The start time is
 * the headline; the day, type and countdown frame it, the room sits at the bottom.
 */
export default function NextCard({ scope }: CardProps) {
  const tz = useProgramTimezone(scope.programId)
  const now = useNow()
  const openOccurrence = useOpenOccurrence(scope.programId)
  const start = tz ? todayIn(tz) : ''
  const data = useOccurrences(
    scope.programId,
    {
      start,
      end: start ? plusDays(start, 14) : '',
      sources: ['schedule.meetings'],
      course_ids: scope.kind === 'course' ? [scope.courseId] : [],
    },
    Boolean(tz) && scope.kind === 'course',
  ).data
  if (!data || !tz) return <CardSkeleton />
  const next = data.items.find(
    (o) => o.status !== 'cancelled' && new Date(o.end_at ?? o.start_at).getTime() > now,
  )
  if (!next) {
    return (
      <Empty className="border-0 p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarCheck aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.schedule_next_none()}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  const day = wallDate(next.start_at, tz)
  const until = new Date(next.start_at).getTime() - now
  const [from, to] = timeParts(next, tz)
  const open = openOccurrence(next)
  return (
    // The whole card opens the class: a button laid over the stat, since a button can't hold its
    // blocks.
    <div className="relative -mx-2 -my-1 h-full min-w-0 rounded-lg px-2 py-1 transition-colors has-[button:enabled:hover]:bg-muted/50">
      <CardStat
        label={
          <span className="flex justify-between gap-2">
            <span className="truncate">
              {until <= 0 ? m.schedule_next_in_progress() : m.schedule_card_next()}
            </span>
            {until <= 0 ? null : (
              <span className={cn('shrink-0', until < SOON && 'font-medium text-primary')}>
                {countdown(next.start_at, now)}
              </span>
            )}
          </span>
        }
        value={
          <span className="flex items-baseline gap-1.5 whitespace-nowrap">
            {from}
            {to ? (
              <span className="truncate font-sans text-xs font-normal text-muted-foreground">
                – {to}
              </span>
            ) : null}
          </span>
        }
        detail={
          <>
            {day === todayIn(tz) ? m.schedule_today() : dayLabel(day)}
            {next.type_code ? (
              <span className="text-muted-foreground"> · {next.type_code}</span>
            ) : null}
          </>
        }
        footer={
          next.location ? (
            <span className="flex min-w-0 items-center gap-1">
              <MapPin aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{next.location}</span>
            </span>
          ) : null
        }
      />
      <button
        type="button"
        onClick={open}
        disabled={!open}
        aria-label={next.title}
        className="absolute inset-0 rounded-lg focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none"
      />
    </div>
  )
}
