import type { ExternalCourse } from '@semestra/api-client'
import { lmsCourseLinkSetMutation, lmsCourseListOptions } from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link2 } from 'lucide-react'
import { useId, useState } from 'react'
import { refreshed } from '@/app/refreshed'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { SearchInput } from '@/components/SearchInput'
import type { DialogTargetProps } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { FRAMED_SCROLLBAR } from '@/lib/scroll-area'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import { ScrollArea } from '@/ui/scroll-area'
import { Spinner } from '@/ui/spinner'
import { groupByTerm } from '../external'
import { courseLinkTargets, targetsFilter } from '../queries'

/**
 * Links a course, then refetches what its link changes; its own event then fetches nothing more.
 */
export function useLinkCourse(programId: string) {
  const queryClient = useQueryClient()
  const link = useMutation({
    ...lmsCourseLinkSetMutation(),
    onError: toastError,
    // Pending until the Program's lists show the link (1 s at most), so its button stays busy and
    // cannot link the course twice.
    onSuccess: (_data, { path }) =>
      refreshed(queryClient, targetsFilter(courseLinkTargets(path.course_id, programId))),
  })
  return {
    link: (courseId: string, external: ExternalCourse, replace = false) =>
      link.mutateAsync({
        path: { course_id: courseId },
        body: { external_course_id: external.external_id, replace },
      }),
    pending: link.isPending,
  }
}

type PickerGroup = { id: string; label: string; items: ExternalCourse[] }

/**
 * The list's groups (M09 §7.1): the courses whose code matches this course's, whatever their
 * term, then the others by term, then the ones another course links to, which cannot be picked
 * and come last. A course is listed once.
 */
export function pickerGroups(
  items: readonly ExternalCourse[],
  courseId: string,
  currentId?: string,
): PickerGroup[] {
  const elsewhere = (c: ExternalCourse) =>
    Boolean(c.linked_course_id && c.linked_course_id !== courseId)
  const isSuggested = (c: ExternalCourse) =>
    c.matching_course_ids.includes(courseId) && c.external_id !== currentId && !elsewhere(c)
  const suggested = items.filter(isSuggested)
  const taken = items.filter(elsewhere)
  const rest = items.filter((c) => !isSuggested(c) && !elsewhere(c))
  return [
    { id: 'suggested', label: m.lms_course_suggested(), items: suggested },
    ...groupByTerm(rest).map((g) => ({ id: `term:${g.term}`, label: g.term, items: g.courses })),
    { id: 'taken', label: m.lms_course_taken(), items: taken },
  ].filter((group) => group.items.length > 0)
}

/**
 * The course to link: `course` names it where the page is not its own, `current` is what it is
 * linked to when it moves to another.
 */
export type LinkTarget = {
  courseId: string
  course?: string
  current?: { label: string; id: string }
}

/**
 * Picks the platform course a course is linked to, for the first time or in place of the one it
 * has: every course of the platform in one list, and a button that links the chosen one. Moving
 * says what it drops, so the button is the confirmation too.
 */
export function LinkCourseDialog({
  programId,
  provider,
  target,
  close,
  ...props
}: {
  programId: string
  provider: string
  target: LinkTarget | null
  close: () => void
} & DialogTargetProps) {
  const { link, pending } = useLinkCourse(programId)
  return (
    // While it links, it stays: closed, it could be opened again for another course.
    <Dialog {...props} onOpenChange={(open) => !pending && props.onOpenChange(open)}>
      <DialogContent className="sm:max-w-lg">
        {target ? (
          <PickCourse
            programId={programId}
            provider={provider}
            target={target}
            close={close}
            pending={pending}
            onLink={(external) =>
              void link(target.courseId, external, Boolean(target.current)).then(
                close,
                () => undefined, // toasted
              )
            }
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function PickCourse({
  programId,
  provider,
  target,
  close,
  pending,
  onLink,
}: {
  programId: string
  provider: string
  target: LinkTarget
  close: () => void
  pending: boolean
  onLink: (external: ExternalCourse) => void
}) {
  const { current, course } = target
  // Every term's courses: the match may be in a term that is over or has not begun.
  const courses = useQuery(
    lmsCourseListOptions({ path: { program_id: programId }, query: { include_past: true } }),
  )
  const [chosen, setChosen] = useState<ExternalCourse | null>(null)

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {current
            ? m.lms_links_change_title({ course: current.label })
            : m.lms_course_pick_title({ provider })}
        </DialogTitle>
        <DialogDescription>
          {current
            ? m.lms_course_change_desc()
            : course
              ? m.lms_course_pick_for({ course, provider })
              : m.lms_course_pick_description({ provider })}
        </DialogDescription>
      </DialogHeader>
      {/* One height whatever it shows, so the dialog does not jump while searching. */}
      <div className="flex h-96 max-h-[50dvh] min-h-0 flex-col gap-2">
        <AsyncBoundary
          query={courses}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <Empty className="border-0 p-0">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Link2 aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.lms_courses_empty({ provider })}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          }
        >
          {(data) => (
            <CourseList
              label={m.lms_course_pick({ provider })}
              items={data.items}
              target={target}
              chosen={chosen}
              onChoose={setChosen}
              disabled={pending}
            />
          )}
        </AsyncBoundary>
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={pending} onClick={close}>
          {m.common_cancel()}
        </Button>
        <Button disabled={!chosen || pending} onClick={() => chosen && onLink(chosen)}>
          {pending ? <Spinner aria-hidden /> : null}
          {current ? m.lms_course_change() : m.lms_course_link()}
        </Button>
      </DialogFooter>
    </>
  )
}

const matches = (c: ExternalCourse, needle: string) =>
  [c.code, c.name, c.term].some((text) => text?.toLowerCase().includes(needle))

function CourseList({
  label,
  items,
  target,
  chosen,
  onChoose,
  disabled,
}: {
  label: string
  items: readonly ExternalCourse[]
  target: LinkTarget
  chosen: ExternalCourse | null
  onChoose: (course: ExternalCourse | null) => void
  disabled: boolean
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const groups = pickerGroups(
    items.filter((c) => matches(c, needle)),
    target.courseId,
    target.current?.id,
  )
  return (
    <>
      <SearchInput
        className="shrink-0"
        label={m.lms_course_search()}
        value={search}
        onValueChange={(value) => {
          setSearch(value)
          // The button never acts on a course that is out of sight.
          if (chosen && !matches(chosen, value.trim().toLowerCase())) onChoose(null)
        }}
      />
      <div className="flex min-h-0 flex-1 flex-col rounded-2xl border p-1">
        {/* A search starts from the top, with a scroll bar measured for its own results. */}
        <ScrollArea key={needle} className={cn('min-h-0 flex-1 rounded-xl', FRAMED_SCROLLBAR)}>
          {groups.length === 0 ? (
            <p className="px-2.5 py-2 text-xs text-muted-foreground">
              {m.lms_course_search_empty()}
            </p>
          ) : (
            <RadioGroup
              aria-label={label}
              value={chosen?.external_id ?? null}
              onValueChange={(value) =>
                onChoose(items.find((c) => c.external_id === value) ?? null)
              }
              disabled={disabled}
              className="gap-2 pr-1.5"
            >
              {groups.map((group) => (
                <section key={group.id} aria-labelledby={`${id}-${group.id}`}>
                  <h3
                    id={`${id}-${group.id}`}
                    className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground"
                  >
                    {group.label}
                  </h3>
                  {group.items.map((course) => (
                    <CourseRow
                      key={course.external_id}
                      course={course}
                      target={target}
                      termShown={group.id.startsWith('term:')}
                    />
                  ))}
                </section>
              ))}
            </RadioGroup>
          )}
        </ScrollArea>
      </div>
    </>
  )
}

/** Code over name; the current one, or one linked by another course, is disabled and says so. */
function CourseRow({
  course,
  target,
  termShown,
}: {
  course: ExternalCourse
  target: LinkTarget
  /** The heading above it names its term. */
  termShown: boolean
}) {
  const id = useId()
  const isCurrent = course.external_id === target.current?.id
  const elsewhere = Boolean(course.linked_course_id && course.linked_course_id !== target.courseId)
  const off = isCurrent || elsewhere
  const detail = [
    course.code ? course.name : null,
    isCurrent
      ? m.lms_course_current()
      : elsewhere
        ? m.lms_course_linked_to({ course: course.linked_course_name ?? '' })
        : termShown
          ? null
          : course.term,
  ].filter(Boolean)
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex min-h-9 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-sm transition-colors duration-100',
        off
          ? 'text-muted-foreground'
          : 'cursor-pointer hover:bg-muted has-data-checked:bg-primary/5',
      )}
    >
      <RadioGroupItem id={id} value={course.external_id} disabled={off} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{course.code ?? course.name}</span>
        {detail.length > 0 ? (
          <span className="block truncate text-xs text-muted-foreground">{detail.join(' · ')}</span>
        ) : null}
      </span>
    </label>
  )
}
