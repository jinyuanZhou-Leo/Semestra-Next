import type { Term } from '@semestra/api-client'
import type { Scope } from '@/app/extensions'
import { PluginBoundary } from '@/app/host/PluginBoundary'
import { ScopePage } from '@/app/host/ScopePage'
import { usePages } from '@/app/registry'
import { SearchX } from 'lucide-react'
import { AsyncBoundary, Loading } from '@/components/AsyncBoundary'
import { formatDate } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { courseTermId, useCourse, useCourses, useProgram, useTerms } from '../queries'
import { useRememberViewedTerm } from '../viewing-term'
import { useCourseSwitchHotkey } from './hotkeys'
import { ScopeHeader } from './ScopeHeader'

const OVERVIEW = 'overview'

/** A term or course that does not exist (any more) or is not in this Program. */
export function NotFound() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchX aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.academics_not_found()}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}

export function ProgramView({
  programId,
  pageId = OVERVIEW,
}: {
  programId: string
  pageId?: string
}) {
  const program = useProgram(programId)
  const terms = useTerms(programId)
  const scope: Scope = { kind: 'program', programId }
  const page = usePages(scope).find((candidate) => candidate.id === pageId)
  const Subtitle = page?.headerSubtitle
  return (
    <AsyncBoundary query={program}>
      {(p) => (
        <>
          <ScopeHeader
            scope={scope}
            activePageId={pageId}
            program={p}
            terms={terms.data?.items ?? []}
            title={page?.title()}
            subtitle={
              Subtitle ? (
                <PluginBoundary key={`${pageId}:${programId}`} silent>
                  <Subtitle scope={scope} />
                </PluginBoundary>
              ) : (
                [
                  p.institution,
                  m.academics_term_count({ count: p.term_count }),
                  m.academics_course_count({ count: p.course_count }),
                ]
                  .filter(Boolean)
                  .join(' · ')
              )
            }
          />
          <div className="flex flex-1 flex-col px-6 pt-4 pb-6 *:not-data-[slot=skeleton]:flex-1">
            <ScopePage scope={scope} pageId={pageId} />
          </div>
        </>
      )}
    </AsyncBoundary>
  )
}

/** " · Week 3" (or the break's name) for the week today falls in; nothing outside the term. */
export function TermWeekLine({ term }: { term: Term }) {
  const week = term.this_week
  if (week?.break_info && week.number == null) return <> · {week.break_info.name}</>
  if (week?.number == null) return null
  return <> · {m.academics_week_number({ number: week.number })}</>
}

export function TermView({
  programId,
  termId,
  pageId = OVERVIEW,
}: {
  programId: string
  termId: string
  pageId?: string
}) {
  const program = useProgram(programId)
  const terms = useTerms(programId)
  const scope: Scope = { kind: 'term', programId, termId }
  const page = usePages(scope).find((candidate) => candidate.id === pageId)
  // The sidebar stays on this term until the user goes back to the current one (M02 §5.1).
  useRememberViewedTerm(programId, termId)
  return (
    <AsyncBoundary query={program}>
      {(p) => (
        <AsyncBoundary query={terms}>
          {(list) => {
            const term = list.items.find((t) => t.id === termId)
            if (!term) return <NotFound />
            return (
              <>
                <ScopeHeader
                  scope={scope}
                  activePageId={pageId}
                  program={p}
                  terms={list.items}
                  term={term}
                  title={page?.title()}
                  subtitle={
                    <>
                      {term.name} · {formatDate(`${term.start_date}T00:00`)} –{' '}
                      {formatDate(`${term.end_date}T00:00`)}
                      {term.is_current ? <TermWeekLine term={term} /> : null}
                    </>
                  }
                />
                <div className="flex flex-1 flex-col px-6 pt-4 pb-6 *:not-data-[slot=skeleton]:flex-1">
                  <ScopePage scope={scope} pageId={pageId} />
                </div>
              </>
            )
          }}
        </AsyncBoundary>
      )}
    </AsyncBoundary>
  )
}

export function CourseView({
  programId,
  courseId,
  pageId = OVERVIEW,
  fromTerm,
}: {
  programId: string
  courseId: string
  pageId?: string
  fromTerm?: string
}) {
  const program = useProgram(programId)
  const terms = useTerms(programId)
  // Cold, the course's header comes from a list in the cache while its own answer is out.
  const course = useCourse(courseId, { listed: true })
  const standIn = course.isPlaceholderData
  const termId = course.data ? courseTermId(course.data, terms.data?.items, fromTerm) : undefined
  // The sidebar follows the course's term, as on that term's own pages (M02 §5.1).
  useRememberViewedTerm(programId, terms.data && !standIn ? termId : undefined)
  // Waits for the term: without one the list would be the whole Program's.
  const termCourses =
    useCourses(programId, termId, { enabled: termId !== undefined }).data?.items ?? []
  useCourseSwitchHotkey({
    programId,
    courseId,
    termId,
    pageId,
    courses: termId ? termCourses : [],
  })
  const scope: Scope = { kind: 'course', programId, courseId }
  return (
    <AsyncBoundary query={program}>
      {(p) => (
        <AsyncBoundary query={course}>
          {(c) => {
            // Only the course's own answer says it is not in this Program.
            if (c.program_id !== programId) return standIn ? <Loading /> : <NotFound />
            const list = terms.data?.items ?? []
            return (
              <>
                <ScopeHeader
                  scope={scope}
                  activePageId={pageId}
                  program={p}
                  terms={list}
                  term={list.find((t) => t.id === termId)}
                  course={c}
                  termCourses={termCourses}
                  subtitle={c.code && c.title !== c.code ? c.title : null}
                />
                {standIn ? (
                  <Loading />
                ) : (
                  <div className="flex flex-1 flex-col px-6 pt-4 pb-6 *:not-data-[slot=skeleton]:flex-1">
                    <ScopePage scope={scope} pageId={pageId} />
                  </div>
                )}
              </>
            )
          }}
        </AsyncBoundary>
      )}
    </AsyncBoundary>
  )
}
