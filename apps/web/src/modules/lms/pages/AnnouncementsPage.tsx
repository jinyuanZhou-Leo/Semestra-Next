import { type Course, lmsSyncRequest } from '@semestra/api-client'
import { lmsCourseLinkGetOptions } from '@semestra/api-client/react-query'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useCanGoBack, useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import {
  ArrowLeft,
  CircleAlert,
  Flag,
  Megaphone,
  MegaphoneOff,
  Search,
  SearchX,
  X,
} from 'lucide-react'
import { useId, useState } from 'react'
import type { PageProps } from '@/app/extensions'
import { useNow } from '@/hooks/use-now'
import { formatDateTime, formatStamp } from '@/lib/format'
import { toastError } from '@/lib/errors'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import { FRAMED_SCROLLBAR } from '@/lib/scroll-area'
import { PAGE_SEARCH, PAGE_TOOLBAR } from '@/lib/page'
import { cn } from '@/lib/utils'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { m } from '@/paraglide/messages'
import { Alert, AlertTitle } from '@/ui/alert'
import { Button } from '@/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { Label } from '@/ui/label'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/ui/item'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { ScrollArea } from '@/ui/scroll-area'
import { Skeleton } from '@/ui/skeleton'
import { Spinner } from '@/ui/spinner'
import { Switch } from '@/ui/switch'
import { postKey } from '../announcements'
import { AnnouncementFlag, AnnouncementTodo } from '../content/AnnouncementActions'
import { type LmsContent, LmsContentContext, type LmsDisplay } from '../content/context'
import { useLmsDisplay } from '../content/display'
import { useLmsLinkOpener } from '../content/link-opener'
import { Attachments } from '../content/Attachments'
import { LmsHtml, ViewHeader } from '../content/LmsContent'
import { type Post, useAnnouncements } from '../posts'
import { useProviderName } from '../providers'
import { useMarkRead } from '../read-state'

const ALL = '__all__'

/**
 * The list and the open announcement side by side once the content area has room for both (the
 * list narrower while it is tight); below that one at a time. The page itself doesn't scroll: it
 * fills the content area (size containment keeps it from growing it), and the list and the announcement each
 * scroll on their own, like a mail app.
 */
const SPLIT =
  'grid min-h-0 flex-1 contain-size grid-rows-[minmax(0,1fr)] gap-6 @page-lg/main:grid-cols-[17rem_minmax(0,1fr)] @page-xl/main:grid-cols-[22rem_minmax(0,1fr)]'

const keyOf = (p: Post) => postKey(p.course.id, p.item.external_id)

/**
 * The 公告 page (M09 §6): a course's LMS announcements, or on a term every linked course's
 * together, newest first. A list on the left and the open announcement on the right; on a narrow
 * page the announcement takes the list's place.
 */
export default function AnnouncementsPage({ scope }: PageProps) {
  const search = useSearch({ strict: false }) as { post?: string; course?: string }
  const navigate = useNavigate()
  const router = useRouter()
  const term = scope.kind === 'term'
  const posts = useAnnouncements(scope)
  const filter = term ? (search.course ?? ALL) : ALL
  // Typed and toggled here, not in the address: going back keeps them as they were.
  const [query, setQuery] = useState('')
  const [onlyFlagged, setOnlyFlagged] = useState(false)
  const flaggedId = useId()
  const needle = query.trim().toLocaleLowerCase()
  const shown = posts.rows.filter(
    (p) =>
      (filter === ALL || p.course.id === filter) &&
      (!onlyFlagged || p.item.flagged) &&
      (!needle || `${p.item.title} ${p.item.text}`.toLocaleLowerCase().includes(needle)),
  )
  const open = posts.rows.find((p) => keyOf(p) === search.post)
  // A link to one that is not here any more (deleted on the platform): said so, not ignored.
  const gone = search.post !== undefined && !open
  // Opening an announcement is a step Back returns from; the course filter is not.
  const go = (next: { post?: string; course?: string }, replace = false) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, ...next }),
      replace,
    })
  const canGoBack = useCanGoBack()
  const back = () => (canGoBack ? router.history.back() : go({ post: undefined }, true))
  useMarkRead(open?.course.id, open?.item.external_id, open?.item.unread ?? false)
  // Kept here, not in the reading view: a display picked stays for the next announcement.
  const { display, setDisplay } = useLmsDisplay()
  const now = useNow()

  if (posts.failed && posts.rows.length === 0) {
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden />
        <AlertTitle>{m.common_load_failed()}</AlertTitle>
      </Alert>
    )
  }
  if (posts.loading) return <ListSkeleton />
  if (posts.rows.length === 0 && gone && !posts.notRead)
    return <Deleted courseId={search.post?.split(':')[0] ?? ''} />
  if (posts.rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Megaphone aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            {posts.notRead ? m.lms_announcements_not_read() : m.lms_announcements_empty()}
          </EmptyTitle>
          {posts.notRead === 'ended' ? (
            <EmptyDescription>
              {term
                ? m.lms_announcements_not_read_ended_term()
                : m.lms_announcements_not_read_ended()}
            </EmptyDescription>
          ) : posts.notRead === 'paused' ? (
            <EmptyDescription>
              {term
                ? m.lms_announcements_not_read_paused_term()
                : m.lms_announcements_not_read_paused()}
            </EmptyDescription>
          ) : null}
        </EmptyHeader>
        {posts.notRead === 'ended' && scope.kind === 'course' ? (
          <EmptyContent>
            <SyncCourseButton programId={scope.programId} courseId={scope.courseId} />
          </EmptyContent>
        ) : null}
      </Empty>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className={cn(PAGE_TOOLBAR, (open || gone) && 'hidden @page-lg/main:flex')}>
        <InputGroup className={PAGE_SEARCH}>
          <InputGroupInput
            type="search"
            placeholder={m.lms_announcements_search()}
            aria-label={m.lms_announcements_search()}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={clearOnEscape(query, () => setQuery(''))}
          />
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupAddon align="inline-end">
            {query ? (
              <InputGroupButton
                size="icon-xs"
                aria-label={m.common_search_clear()}
                onClick={(event) => clearSearch(event, () => setQuery(''))}
              >
                <X aria-hidden />
              </InputGroupButton>
            ) : null}
          </InputGroupAddon>
        </InputGroup>
        {term ? (
          <CourseFilter
            courses={posts.courses}
            value={filter}
            onChange={(course) => go({ course: course === ALL ? undefined : course }, true)}
          />
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Switch id={flaggedId} checked={onlyFlagged} onCheckedChange={setOnlyFlagged} />
          <Label htmlFor={flaggedId} className="font-normal whitespace-nowrap">
            {m.lms_announcements_only_flagged()}
          </Label>
        </div>
      </div>
      <div className={SPLIT}>
        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-col gap-3',
            (open || gone) && 'hidden @page-lg/main:flex',
          )}
        >
          {shown.length === 0 ? (
            <Empty className="rounded-2xl border border-solid border-border p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchX aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.lms_announcements_no_match()}</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery('')
                    setOnlyFlagged(false)
                    go({ course: undefined }, true)
                  }}
                >
                  {m.common_clear_filters()}
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            // The rounded frame clips the rows; the scrollbar floats inside it, off the corners.
            <ScrollArea
              className={cn('min-h-0 rounded-2xl border border-border', FRAMED_SCROLLBAR)}
            >
              <ItemGroup className="gap-0 has-data-[size=sm]:gap-0">
                {shown.map((p) => (
                  <PostRow
                    key={keyOf(p)}
                    post={p}
                    withCourse={term}
                    unread={p.item.unread}
                    flagged={p.item.flagged ?? false}
                    selected={p === open}
                    now={now}
                    onOpen={() => go({ post: keyOf(p) })}
                  />
                ))}
              </ItemGroup>
            </ScrollArea>
          )}
        </div>
        {open ? (
          <Reading
            key={keyOf(open)}
            post={open}
            withCourse={term}
            onBack={back}
            onOpenPost={(key) => go({ post: key })}
            display={display}
            setDisplay={setDisplay}
          />
        ) : gone ? (
          <div className="flex min-h-0 flex-col gap-4">
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 self-start @page-lg/main:hidden"
              onClick={back}
            >
              <ArrowLeft aria-hidden />
              {m.lms_announcements_back()}
            </Button>
            <Deleted
              courseId={search.post?.split(':')[0] ?? ''}
              className="rounded-2xl border border-solid border-border"
            />
          </div>
        ) : (
          <Empty className="hidden rounded-2xl border border-solid border-border @page-lg/main:flex">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Megaphone aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.lms_announcements_pick()}</EmptyTitle>
              <EmptyDescription>{m.lms_announcements_pick_description()}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </div>
  )
}

function CourseFilter({
  courses,
  value,
  onChange,
}: {
  courses: readonly Course[]
  value: string
  onChange: (course: string) => void
}) {
  const items = [
    { value: ALL, label: m.lms_announcements_all_courses() },
    ...courses.map((c) => ({ value: c.id, label: courseLabel(c) })),
  ]
  const picked = courses.find((c) => c.id === value)
  return (
    <Select items={items} value={value} onValueChange={(v) => onChange(v ?? ALL)}>
      <SelectTrigger size="sm" className="w-44" aria-label={m.lms_announcements_course_filter()}>
        <SelectValue>
          {picked ? <CourseName course={picked} /> : m.lms_announcements_all_courses()}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value={ALL}>{m.lms_announcements_all_courses()}</SelectItem>
        </SelectGroup>
        <SelectSeparator />
        <SelectGroup>
          {courses.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              <CourseName course={c} />
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function CourseName({ course, className }: { course: Course; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: courseColor(course) }}
      />
      <span className="truncate">{courseLabel(course)}</span>
    </span>
  )
}

function PostRow({
  post: { item: a, course },
  withCourse,
  unread,
  flagged,
  selected,
  now,
  onOpen,
}: {
  post: Post
  withCourse: boolean
  unread: boolean
  flagged: boolean
  selected: boolean
  now: number
  onOpen: () => void
}) {
  return (
    <Item
      size="sm"
      className="rounded-none border-0 border-b border-border last:border-b-0"
      render={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
        <button
          type="button"
          aria-current={selected || undefined}
          className={cn(
            'w-full text-left hover:bg-muted/50',
            selected && 'bg-muted hover:bg-muted',
          )}
          onClick={onOpen}
        />
      }
    >
      <span className="flex h-5 w-2 shrink-0 items-center self-start">
        {unread ? (
          <span className="size-2 rounded-full bg-primary">
            <span className="sr-only">{m.lms_announcements_unread()}</span>
          </span>
        ) : null}
      </span>
      <ItemContent className="min-w-0 gap-0.5">
        <div className="flex items-baseline gap-2">
          <ItemTitle className={cn('line-clamp-1 flex-1', unread && 'font-semibold')}>
            {a.title}
          </ItemTitle>
          {flagged ? (
            <Flag
              aria-label={m.lms_announcement_flagged()}
              className="size-3.5 shrink-0 self-center fill-current text-primary"
            />
          ) : null}
          {a.posted_at ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatStamp(a.posted_at, now)}
            </span>
          ) : null}
        </div>
        {a.text ? <p className="line-clamp-2 text-sm text-muted-foreground">{a.text}</p> : null}
        {withCourse ? (
          <ItemDescription className="text-xs">
            <CourseName course={course} />
          </ItemDescription>
        ) : null}
      </ItemContent>
    </Item>
  )
}

function Reading({
  post: { item: a, course },
  withCourse,
  onBack,
  onOpenPost,
  display,
  setDisplay,
}: {
  post: Post
  withCourse: boolean
  onBack: () => void
  onOpenPost: (key: string) => void
  display: LmsDisplay
  setDisplay: (display: LmsDisplay) => void
}) {
  const link = useQuery(lmsCourseLinkGetOptions({ path: { course_id: course.id } })).data?.link
  const provider = useProviderName(link?.provider) ?? link?.provider ?? ''
  const meta = [a.author, a.posted_at ? formatDateTime(a.posted_at) : null]
    .filter(Boolean)
    .join(' · ')
  const openLink = useLmsLinkOpener({
    programId: course.program_id,
    courseId: course.id,
    targets: a.targets,
    onAnnouncement: (ref) => onOpenPost(postKey(course.id, ref)),
  })
  const content: LmsContent = { courseId: course.id, provider, display, setDisplay, openLink }
  return (
    <LmsContentContext value={content}>
      {/* The back button and the header stay put; only the text and the attachments scroll. */}
      <article className="flex min-h-0 min-w-0 flex-col @page-lg/main:rounded-2xl @page-lg/main:border @page-lg/main:border-border">
        <div className="flex flex-col gap-4 pb-4 @page-lg/main:px-6 @page-lg/main:pt-6">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 self-start @page-lg/main:hidden"
            onClick={onBack}
          >
            <ArrowLeft aria-hidden />
            {m.lms_announcements_back()}
          </Button>
          <ViewHeader
            title={a.title}
            meta={
              <span className="flex flex-wrap items-center gap-x-2">
                {withCourse ? <CourseName course={course} className="text-foreground" /> : null}
                {withCourse && meta ? <span aria-hidden>·</span> : null}
                <span>{meta}</span>
              </span>
            }
            withDisplay={Boolean(a.html)}
            webUrl={a.web_url}
            tools={
              <>
                <AnnouncementFlag courseId={course.id} item={a} />
                <AnnouncementTodo programId={course.program_id} courseId={course.id} item={a} />
              </>
            }
          />
        </div>
        <ScrollArea className={cn('min-h-0 flex-1', FRAMED_SCROLLBAR)}>
          <div className="flex flex-col gap-4 @page-lg/main:px-6 @page-lg/main:pb-6">
            {a.html ? <LmsHtml html={a.html} /> : null}
            <Attachments
              files={a.attachments ?? []}
              programId={course.program_id}
              courseId={course.id}
            />
          </div>
        </ScrollArea>
      </article>
    </LmsContentContext>
  )
}

/**
 * Where a link to an announcement no longer kept leads (deleted on the platform): said so, with
 * the platform the course is linked to by name.
 */
function Deleted({ courseId, className }: { courseId: string; className?: string }) {
  const link = useQuery({
    ...lmsCourseLinkGetOptions({ path: { course_id: courseId } }),
    enabled: courseId !== '',
  }).data?.link
  const provider = useProviderName(link?.provider) ?? link?.provider
  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MegaphoneOff aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.lms_announcements_deleted()}</EmptyTitle>
        <EmptyDescription>
          {provider
            ? m.lms_announcements_deleted_on({ provider })
            : m.lms_announcements_deleted_description()}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

/** The page's shape while it loads: the toolbar row, then the list, so neither moves after. */
function ListSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className={PAGE_TOOLBAR}>
        <Skeleton className={PAGE_SEARCH} />
      </div>
      <div className={SPLIT}>
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      </div>
    </div>
  )
}

/** Reads an ended term's course now: the sync no longer does on its own (M09 §4.3). */
function SyncCourseButton({ programId, courseId }: { programId: string; courseId: string }) {
  const sync = useMutation({
    mutationFn: () =>
      lmsSyncRequest({
        path: { program_id: programId },
        body: { course_id: courseId, force: true },
        throwOnError: true,
      }),
    onError: toastError,
  })
  return (
    // Queued is all it waits for: the sync's status line shows the rest, and the list replaces
    // this once the course is read.
    <Button size="sm" disabled={sync.isPending} onClick={() => sync.mutate()}>
      {sync.isPending ? <Spinner aria-hidden /> : null}
      {m.lms_announcements_sync_now()}
    </Button>
  )
}
