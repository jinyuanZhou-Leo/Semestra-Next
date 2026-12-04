import { CalendarCheck } from 'lucide-react'
import { CardSkeleton } from '@/app/board/CardSkeleton'
import type { CardProps } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { ScrollArea } from '@/ui/scroll-area'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { OccurrenceRow } from '../components/OccurrenceRow'
import { countdown } from '../countdown'
import { endOf, nowLine } from '../now-line'
import { useNow } from '@/hooks/use-now'
import { useOpenOccurrence } from '../open'
import { useToday } from '../queries'

/**
 * Today's classes and events (M04 §5.5): a timeline with a "now" line and a countdown to the next
 * class. On a term board only that term's classes are listed.
 */
export default function TodayCard({ scope, size }: CardProps) {
  const today = useToday(scope.programId).data
  const now = useNow()
  const openOccurrence = useOpenOccurrence(scope.programId)
  if (!today) return <CardSkeleton />
  const termId = scope.kind === 'term' ? scope.termId : undefined
  const items = today.items.filter((o) => !termId || !o.meta?.term_id || o.meta.term_id === termId)
  if (items.length === 0) {
    return (
      <Empty className="border-0 p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarCheck aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.schedule_today_empty()}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  const next = items.find(
    (o) => o.kind === 'class' && o.status !== 'cancelled' && new Date(o.start_at).getTime() > now,
  )
  const lines = nowLine(items, now)
  const compact = size !== 'xl'
  return (
    <div className="flex h-full flex-col gap-2">
      {next ? (
        <p className="flex min-w-0 gap-1.5 text-sm">
          <span className="shrink-0 text-muted-foreground">{m.schedule_next_class()}</span>
          <span className="truncate font-medium">{next.title}</span>
          <span className="shrink-0 text-muted-foreground">{countdown(next.start_at, now)}</span>
        </p>
      ) : null}
      <ScrollArea className="scroll-area-fade min-h-0 flex-1">
        <ol className="py-2">
          {items.map((o, i) => (
            <li key={o.id} className="relative">
              <OccurrenceRow
                occurrence={o}
                timezone={today.timezone}
                compact={compact}
                past={!o.all_day && endOf(o) <= now}
                onClick={openOccurrence(o)}
              />
              {lines.map((line) =>
                line.index === i ? <NowLine key={line.at} at={line.at} /> : null,
              )}
            </li>
          ))}
        </ol>
      </ScrollArea>
    </div>
  )
}

/**
 * The "now" mark. Between items (before the next class, after the last) a red line across the
 * gap; inside a class in progress a red dot on its color bar, so the mark never crosses the time
 * or the title (the row is `px-2`, the time column `w-16`, then `gap-3`, the bar `w-1`).
 */
function NowLine({ at }: { at: number }) {
  if (at > 0 && at < 1) {
    return (
      <hr
        aria-label={m.schedule_now()}
        className="pointer-events-none absolute left-[5.125rem] m-0 size-2.5 -translate-y-1/2 rounded-full border-0 bg-destructive ring-2 ring-card transition-[top] duration-500"
        style={{ top: `${at * 100}%` }}
      />
    )
  }
  return (
    <div
      className="pointer-events-none absolute inset-x-1 flex -translate-y-1/2 items-center"
      style={{ top: `${at * 100}%` }}
    >
      <span aria-hidden className="size-2 rounded-full bg-destructive" />
      <hr aria-label={m.schedule_now()} className="h-px flex-1 border-0 bg-destructive" />
    </div>
  )
}
