import { CalendarRange } from 'lucide-react'
import { CardSkeleton } from '@/app/board/CardSkeleton'
import type { CardProps } from '@/app/extensions'
import { HistoryLink } from '@/components/HistoryLink'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { CARD_META } from '@/app/board/card-ui'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { termPath } from '../paths'
import { useTerms } from '../queries'

const day = (iso: string) => formatDate(`${iso}T00:00`)

/** The Program's terms as a timeline, newest first, the current one highlighted (M02 §5.2). */
export default function TermsCard({ scope }: CardProps) {
  const programId = scope.programId
  const terms = useTerms(programId).data?.items
  if (!terms) return <CardSkeleton />
  return (
    <div className="flex h-full flex-col">
      <ol className="-mx-2 flex min-h-0 flex-1 scroll-fade flex-col gap-0.5 overflow-y-auto px-2">
        {terms.length === 0 ? (
          <li className="flex flex-1 flex-col">
            <Empty className="border-0 p-0">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarRange aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.academics_terms_empty()}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          </li>
        ) : null}
        {terms.toReversed().map((term) => (
          <li key={term.id}>
            <HistoryLink
              href={termPath(programId, term.id)}
              className={cn(
                '-mx-2 flex items-stretch gap-3 rounded-lg px-2 transition-colors',
                term.is_current ? 'bg-primary/10 hover:bg-primary/15' : 'hover:bg-muted/50',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'my-2 w-1 shrink-0 rounded-full',
                  term.is_current ? 'bg-primary' : 'bg-border',
                )}
              />
              <span className="min-w-0 flex-1 py-2">
                <span className="block truncate text-sm font-medium">{term.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {day(term.start_date)} – {day(term.end_date)}
                </span>
              </span>
              <span className={cn('self-center', CARD_META)}>
                {m.academics_course_count({ count: term.course_count })}
              </span>
            </HistoryLink>
          </li>
        ))}
      </ol>
    </div>
  )
}
