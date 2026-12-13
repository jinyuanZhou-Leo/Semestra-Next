import type { Term } from '@semestra/api-client'
import {
  BookOpen,
  CalendarCheck,
  CalendarPlus,
  CalendarSync,
  ChevronDown,
  Ellipsis,
  ArrowRight,
  Pin,
  PinOff,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useSettingsDialog } from '@/app/settings'
import { PageHeader } from '@/app/host/PageHeader'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { HistoryLink } from '@/components/HistoryLink'
import { formatDate } from '@/lib/format'
import { PAGE_HEADING } from '@/lib/page'
import { cn } from '@/lib/utils'

import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/ui/item'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { AddCoursesMenu } from '../components/AddCoursesMenu'
import { CoursesTable } from '../components/CoursesTable'
import { DeleteTermDialog } from '../components/DeleteTermDialog'
import { type TermPhase, termsByPhase, useCurrentTerm } from '../current-term'
import { ALL_COURSES, newTermPath, termPath } from '../paths'
import { usePins } from '../pins'
import { useCourses, useTerms } from '../queries'
import { TermWeekLine } from '../shell/ScopeView'

const PHASE_LABEL = {
  upcoming: m.terms_courses_group_upcoming,
  ongoing: m.terms_courses_group_ongoing,
  ended: m.terms_courses_group_ended,
} satisfies Record<TermPhase, () => string>

/**
 * Terms & courses (M02 §5.3): a list on the left (all courses, then the terms grouped by date)
 * and, on the right, either the table of every course or one term with its courses; `?term=`
 * is the term shown or `ALL_COURSES`. The sidebar only shows
 * the current term and what is pinned; everything that manages terms and courses lives here.
 */
export function TermsAndCoursesPage({
  programId,
  selected: selection,
  onSelect,
}: {
  programId: string
  /** A term id, `ALL_COURSES`, or undefined for the current term. */
  selected: string | undefined
  onSelect: (selection: string) => void
}) {
  const terms = useTerms(programId)
  const courses = useCourses(programId)
  const current = useCurrentTerm(programId)

  const list = terms.data?.items.toSorted((a, b) => b.start_date.localeCompare(a.start_date)) ?? []
  const picked = list.find((t) => t.id === selection)
  const selected = selection === ALL_COURSES ? undefined : (picked ?? current.term ?? list[0])
  // New courses go to the term being looked at, or the current term from "All courses".
  const addTarget = selected ?? current.term ?? list[0]

  return (
    <>
      <PageHeader
        title={m.academics_nav_terms_and_courses()}
        subtitle={
          terms.data && courses.data
            ? [
                m.academics_term_count({ count: terms.data.items.length }),
                m.academics_course_count({ count: courses.data.items.length }),
              ].join(' · ')
            : null
        }
        actions={
          <AddCoursesMenu
            programId={programId}
            termId={addTarget?.id ?? ''}
            align="end"
            trigger={
              <Button size="sm" disabled={!addTarget}>
                <Plus aria-hidden data-icon="inline-start" />
                {m.academics_course_add()}
                <ChevronDown aria-hidden data-icon="inline-end" />
              </Button>
            }
          />
        }
      />
      <div className="px-6 pt-2 pb-6">
        <AsyncBoundary
          query={terms}
          isEmpty={(page) => page.items.length === 0}
          empty={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarPlus aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.terms_courses_terms_empty()}</EmptyTitle>
                <EmptyDescription>{m.terms_courses_terms_empty_description()}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button nativeButton={false} render={<HistoryLink href={newTermPath(programId)} />}>
                  {m.academics_term_new()}
                </Button>
              </EmptyContent>
            </Empty>
          }
        >
          {() => (
            <AsyncBoundary query={courses}>
              {(page) => (
                <div className="grid gap-6 @page-lg/main:grid-cols-[var(--spacing-page-side)_minmax(0,1fr)]">
                  <TermList
                    programId={programId}
                    terms={list}
                    selectedId={selected?.id}
                    onSelect={onSelect}
                  />
                  {selected ? (
                    <TermPane
                      key={selected.id}
                      programId={programId}
                      term={selected}
                      courses={page.items}
                      isCurrent={selected.id === current.term?.id}
                      isManual={current.isManual}
                      onSetCurrent={() => current.setCurrentTerm(selected.id)}
                      onFollowCalendar={() => current.setCurrentTerm(null)}
                    />
                  ) : (
                    <section
                      aria-label={m.terms_courses_all_courses()}
                      className="min-w-0 space-y-4"
                    >
                      <div className="flex min-h-9 items-center">
                        <div className="min-w-0">
                          <h2 className={PAGE_HEADING}>{m.terms_courses_all_courses()}</h2>
                          <p className="text-sm text-muted-foreground">
                            {m.academics_course_count({ count: page.items.length })}
                          </p>
                        </div>
                      </div>
                      {page.items.length === 0 ? (
                        <Empty>
                          <EmptyHeader>
                            <EmptyMedia variant="icon">
                              <BookOpen aria-hidden />
                            </EmptyMedia>
                            <EmptyTitle>{m.academics_courses_empty()}</EmptyTitle>
                            <EmptyDescription>
                              {m.academics_courses_empty_description()}
                            </EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <CoursesTable programId={programId} courses={page.items} />
                      )}
                    </section>
                  )}
                </div>
              )}
            </AsyncBoundary>
          )}
        </AsyncBoundary>
      </div>
    </>
  )
}

/**
 * "All courses" and the terms grouped by date; a dropdown when the content area is narrow. New
 * terms start from the list's own heading: the page's one primary button adds courses.
 */
function TermList({
  programId,
  terms,
  selectedId,
  onSelect,
}: {
  programId: string
  terms: Term[]
  selectedId: string | undefined
  onSelect: (selection: string) => void
}) {
  const current = useCurrentTerm(programId)
  const pins = usePins(programId)
  const groups = termsByPhase(terms, current.today)
  const items = [
    { value: ALL_COURSES, label: m.terms_courses_all_courses() },
    ...terms.map((t) => ({ value: t.id, label: t.name })),
  ]
  return (
    <>
      <div className="flex items-center gap-2 @page-lg/main:hidden">
        <Select
          value={selectedId ?? ALL_COURSES}
          items={items}
          onValueChange={(next) => next && onSelect(String(next))}
        >
          <SelectTrigger aria-label={m.terms_courses_choose_term()} className="min-w-0 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <NewTermButton programId={programId} />
      </div>
      <nav
        aria-label={m.academics_terms()}
        className="-mx-3 hidden flex-col gap-4 @page-lg/main:flex"
      >
        <ItemGroup className="gap-1">
          <ListRow
            title={m.terms_courses_all_courses()}
            selected={selectedId === undefined}
            onSelect={() => onSelect(ALL_COURSES)}
          />
        </ItemGroup>
        <div className="flex flex-col gap-1">
          <div className="flex h-8 items-center justify-between px-3">
            <h3 className="text-sm font-medium">{m.academics_terms()}</h3>
            <NewTermButton programId={programId} />
          </div>
          {groups.map((group) => (
            <div key={group.phase} className="flex flex-col gap-1">
              <h4 className="px-3 pt-2 text-xs text-muted-foreground">
                {PHASE_LABEL[group.phase]()}
              </h4>
              <ItemGroup aria-label={PHASE_LABEL[group.phase]()} className="gap-1">
                {group.terms.map((term) => (
                  <ListRow
                    key={term.id}
                    title={term.name}
                    description={m.academics_course_count({ count: term.course_count })}
                    badge={
                      term.id === current.term?.id ? (
                        <Badge variant="secondary">{m.academics_term_current_badge()}</Badge>
                      ) : null
                    }
                    pinned={pins.isPinned({ kind: 'term', id: term.id })}
                    selected={term.id === selectedId}
                    onSelect={() => onSelect(term.id)}
                  />
                ))}
              </ItemGroup>
            </div>
          ))}
        </div>
      </nav>
    </>
  )
}

function NewTermButton({ programId }: { programId: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            nativeButton={false}
            variant="ghost"
            size="icon-sm"
            aria-label={m.academics_term_new()}
            className="-mr-2"
            render={<HistoryLink href={newTermPath(programId)} />}
          />
        }
      >
        <Plus aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{m.academics_term_new()}</TooltipContent>
    </Tooltip>
  )
}

function termDates(term: Term): string {
  return `${formatDate(`${term.start_date}T00:00`)} – ${formatDate(`${term.end_date}T00:00`)}`
}

function ListRow({
  title,
  description = undefined,
  badge = null,
  pinned = false,
  selected,
  onSelect,
}: {
  title: string
  description?: string
  badge?: ReactNode
  pinned?: boolean
  selected: boolean
  onSelect: () => void
}) {
  return (
    <Item
      size="xs"
      variant={selected ? 'muted' : 'default'}
      className="rounded-xl px-3 py-2 text-left hover:bg-muted/50"
      render={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
        <button type="button" aria-current={selected ? 'true' : undefined} onClick={onSelect} />
      }
    >
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="w-full">
          <span className="truncate font-medium">{title}</span>
          {badge}
          {pinned ? (
            <Tooltip>
              <TooltipTrigger render={<span className="shrink-0 text-muted-foreground" />}>
                <Pin aria-hidden className="size-3" />
                <span className="sr-only">{m.academics_pinned()}</span>
              </TooltipTrigger>
              <TooltipContent>{m.academics_pinned()}</TooltipContent>
            </Tooltip>
          ) : null}
        </ItemTitle>
        {description ? (
          <ItemDescription className="truncate text-xs">{description}</ItemDescription>
        ) : null}
      </ItemContent>
    </Item>
  )
}

function TermPane({
  programId,
  term,
  courses,
  isCurrent,
  isManual,
  onSetCurrent,
  onFollowCalendar,
}: {
  programId: string
  term: Term
  courses: Parameters<typeof CoursesTable>[0]['courses']
  isCurrent: boolean
  isManual: boolean
  onSetCurrent: () => void
  onFollowCalendar: () => void
}) {
  const [deleting, setDeleting] = useState(false)
  const settings = useSettingsDialog()
  const pins = usePins(programId)
  const pinned = pins.isPinned({ kind: 'term', id: term.id })
  const onTogglePin = () => pins.toggle({ kind: 'term', id: term.id })
  return (
    <section aria-label={term.name} className="min-w-0 space-y-4">
      <div className="flex min-h-9 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 shrink-0 @page-sm/main:shrink">
          <h2 className={cn(PAGE_HEADING, 'truncate')}>{term.name}</h2>
          <p className="text-sm text-muted-foreground">
            {termDates(term)}
            {term.is_current ? <TermWeekLine term={term} /> : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            nativeButton={false}
            size="sm"
            variant="outline"
            render={<HistoryLink href={termPath(programId, term.id)} />}
          >
            {m.terms_courses_open_term()}
            <ArrowRight aria-hidden data-icon="inline-end" />
          </Button>
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <DropdownMenuTrigger
                    render={
                      <Button variant="ghost" size="icon-sm" aria-label={m.terms_courses_more()} />
                    }
                  />
                }
              >
                <Ellipsis aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{m.terms_courses_more()}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              {isCurrent && !isManual ? null : isCurrent ? (
                <DropdownMenuItem onClick={onFollowCalendar}>
                  <CalendarSync aria-hidden />
                  {m.terms_courses_follow_calendar()}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={onSetCurrent}>
                  <CalendarCheck aria-hidden />
                  {m.terms_courses_set_current()}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onTogglePin}>
                {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
                {pinned ? m.academics_unpin() : m.academics_pin()}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => settings.open({ level: 'term', scope: term.id })}>
                <Settings aria-hidden />
                {m.academics_term_settings()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
                <Trash2 aria-hidden />
                {m.academics_term_delete()}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <CoursesTable programId={programId} courses={courses} termId={term.id} />
      <DeleteTermDialog term={term} open={deleting} onOpenChange={setDeleting} />
    </section>
  )
}

export default TermsAndCoursesPage
