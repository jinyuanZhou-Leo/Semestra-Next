import { type CourseOverview, lmsCourseRefresh } from '@semestra/api-client'
import { lmsCourseOverviewOptions } from '@semestra/api-client/react-query'
import { keepPreviousData, useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { type PageProps, preload, preloadableNamed } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { formatTimeAgo } from '@/lib/format'
import { useNow } from '@/hooks/use-now'
import { cn } from '@/lib/utils'
import { useAssignmentDetails } from '@/modules/lms/assignment/target'
import { type LmsContent, LmsContentContext } from '@/modules/lms/content/context'
import { useLmsDisplay } from '@/modules/lms/content/display'
import { OpenOnPlatformIcon } from '@/modules/lms/content/LmsContent'
import { useProviderName } from '@/modules/lms/providers'
import { courseReadTargets, invalidateTargets, isCourseContent } from '@/modules/lms/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { Skeleton } from '@/ui/skeleton'
import { NAV_ICONS } from './icons'
import { CanvasBoundary, ListSkeleton } from './CanvasBoundary'
import { type CanvasPage, CanvasPageContext, useCanvasPage } from './context'
import { useCanvasLocation } from './location'
import { openExternal } from './open-in-canvas'
import {
  type CanvasLocation,
  type NativeView,
  type NavEntry,
  type Resolved,
  navEntries,
  refLocation,
  resolveLocation,
} from './navigation'
import { viewQueries } from './queries'
import { AnnouncementsView } from './views/AnnouncementsView'
import { AssignmentsView } from './views/AssignmentsView'
import { FilesView } from './views/FilesView'
import { HomeView } from './views/HomeView'
import { ModulesView } from './views/ModulesView'
import { OtherTabView } from './views/OtherTabView'
import { PagesView } from './views/PagesView'
import { SyllabusView } from './views/SyllabusView'
import { OnDemand } from '@/components/OnDemand'

// A file's preview (pdf.js, Markdown, KaTeX) opens on a click: it loads when the pointer or focus
// comes into the tab, and mounts while a file is open.
// In the desktop app a file opens in a window of its own (M19 §6).
const FilePreviewDialog = preloadableNamed(
  () => (desktopApp() ? import('./views/FilePreviewOpener') : import('./views/FilePreview')),
  'FilePreviewDialog',
)

/**
 * The Canvas tab of a linked course (M16): the course menu as Canvas has it on the left (a menu
 * on narrow screens), the chosen view on the right. Everything comes from the M09 reads.
 */
export default function CanvasCoursePage({ scope }: PageProps) {
  if (scope.kind !== 'course') return null
  return <CanvasCourse programId={scope.programId} courseId={scope.courseId} />
}

function CanvasCourse({ programId, courseId }: { programId: string; courseId: string }) {
  const queryClient = useQueryClient()
  const [location, goTo] = useCanvasLocation(courseId)
  const details = useAssignmentDetails()
  // An assignment or a quiz (a link in a page, an item of a module) opens its details over the
  // view that is on screen (M09 §7.3); the rest is a place in the tab.
  const go = (next: CanvasLocation) => {
    if (next.tab === 'assignments' && next.ref) details.open(courseId, next.ref)
    else goTo(next)
  }
  const [refreshing, setRefreshing] = useState(false)
  const file = useDialogTarget<string>()
  const overview = useQuery({
    ...lmsCourseOverviewOptions({ path: { course_id: courseId } }),
    placeholderData: keepPreviousData,
  })
  const fetching =
    useIsFetching({ predicate: isCourseContent(courseId) }) > 0 || overview.isFetching
  const { display, setDisplay } = useLmsDisplay()
  const provider = useProviderName('canvas') ?? 'Canvas'

  // "Refresh" drops this course's cached reads once on the server, then refetches them; later
  // reads use the cache again (M16 implementation notes).
  const reload = () => {
    setRefreshing(true)
    lmsCourseRefresh({ path: { course_id: courseId }, throwOnError: true })
      .then(() => invalidateTargets(queryClient, courseReadTargets(courseId)), toastError)
      .finally(() => setRefreshing(false))
  }

  const title = viewTitle(overview.data, location)
  const page: CanvasPage = {
    programId,
    courseId,
    go,
    openFile: file.show,
    title,
  }
  // Platform links in Canvas HTML stay in the tab: pages, modules and announcements switch the
  // view, assignments and quizzes open their details, files the preview; anything else is a
  // normal link.
  const content: LmsContent = {
    courseId,
    provider,
    display,
    setDisplay,
    openLink: (link) => {
      if (link.kind === 'file') {
        file.show(link.ref)
        return true
      }
      const target = refLocation(link)
      if (!target) return false
      go(target)
      return true
    },
  }

  return (
    <CanvasPageContext value={page}>
      <LmsContentContext value={content}>
        <div
          className="flex flex-col gap-4"
          onPointerEnter={() => void preload(FilePreviewDialog)}
          onFocus={() => void preload(FilePreviewDialog)}
        >
          <CanvasBoundary query={overview} skeleton={<PageSkeleton />}>
            {(data) => (
              <Body
                overview={data}
                location={location}
                fetching={fetching || refreshing}
                onRefresh={reload}
              />
            )}
          </CanvasBoundary>
        </div>
        {file.target ? (
          <OnDemand open={file.open} onFailed={file.close}>
            <FilePreviewDialog fileId={file.target} {...file.props} />
          </OnDemand>
        ) : null}
      </LmsContentContext>
    </CanvasPageContext>
  )
}

/** The open view's label in Canvas's menu, for the view's header. */
function viewTitle(overview: CourseOverview | undefined, location: CanvasLocation): string {
  if (!overview) return ''
  const entries = navEntries(overview.navigation)
  return resolveLocation(location, entries).entry?.label ?? m.canvas_tab_page_title()
}

function PageSkeleton() {
  return (
    <div className="gap-6 @page-xl/main:grid @page-xl/main:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="hidden space-y-2 @page-xl/main:block">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-7 w-full" />
        ))}
      </div>
      <ListSkeleton />
    </div>
  )
}

type Sync = {
  fetching: boolean
  onRefresh: () => void
  /** When what the open view shows was read: the course's read, or the assignments as kept. */
  at?: string | null
}

function Body({
  overview,
  location,
  fetching,
  onRefresh,
}: { overview: CourseOverview; location: CanvasLocation } & Sync) {
  const entries = navEntries(overview.navigation)
  const resolved = resolveLocation(location, entries)
  const activeKey = resolved.kind === 'native' ? resolved.view : resolved.entry.key
  // The assignments view shows what the sync kept (M09 §3.1): its age is the list's, not the
  // course read's. The same query as the view's, so nothing more is asked.
  const { courseId } = useCanvasPage()
  const assignments = useQuery({
    ...viewQueries.assignments(courseId),
    enabled: activeKey === 'assignments',
  }).data
  const at = activeKey === 'assignments' ? (assignments?.as_of ?? null) : overview.fetched_at
  return (
    <div className="flex flex-1 flex-col gap-4 @page-xl/main:grid @page-xl/main:grid-cols-[12rem_minmax(0,1fr)] @page-xl/main:gap-6">
      <CourseNav
        overview={overview}
        entries={entries}
        activeKey={activeKey}
        fetching={fetching}
        onRefresh={onRefresh}
        at={at}
      />
      <section
        aria-label={resolved.entry?.label ?? m.canvas_tab_page_title()}
        className="flex min-w-0 flex-1 flex-col"
      >
        <View overview={overview} resolved={resolved} />
      </section>
    </div>
  )
}

function View({ overview, resolved }: { overview: CourseOverview; resolved: Resolved }) {
  if (resolved.kind !== 'native') return <OtherTabView entry={resolved.entry} />
  switch (resolved.view) {
    case 'home':
      return <HomeView defaultView={overview.default_view ?? overview.course.default_view} />
    case 'announcements':
      return <AnnouncementsView selected={resolved.ref} />
    case 'assignments':
      return <AssignmentsView />
    case 'files':
      return <FilesView selected={resolved.ref} />
    case 'modules':
      return <ModulesView selected={resolved.ref} />
    case 'pages':
      return <PagesView selected={resolved.ref} />
    case 'syllabus':
      return <SyllabusView />
  }
}

/** When the course was read from Canvas: "Updated just now", "Updated 3 minutes ago". */
function fetchedLabel(at: string, now: number): string {
  return now - new Date(at).getTime() < 60_000
    ? m.canvas_tab_fetched_just_now()
    : m.canvas_tab_fetched_at({ time: formatTimeAgo(at, now) })
}

/** "Updated 3 minutes ago" (kept current while the page stays open), refresh and "Open in
 * Canvas" (M16 §3). */
function SyncControls({ overview, fetching, onRefresh, at }: { overview: CourseOverview } & Sync) {
  const url = overview.link.web_url ?? overview.course.web_url
  const now = useNow(30_000)
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <span className="line-clamp-2 min-w-0 flex-1 text-xs text-muted-foreground">
        {at ? <time dateTime={at}>{fetchedLabel(at, now)}</time> : null}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.canvas_tab_refresh()}
        disabled={fetching}
        onClick={onRefresh}
      >
        <RefreshCw
          aria-hidden
          className={cn(fetching && 'animate-spin motion-reduce:animate-none')}
        />
      </Button>
      {url ? <OpenOnPlatformIcon href={url} /> : null}
    </div>
  )
}

/**
 * Canvas's course menu (M16 §3): on wide screens a sticky column with the course on top, the
 * app's own views, the tabs that only open in Canvas, and the refresh controls at the bottom; on
 * narrow screens a select with the controls next to it.
 */
function CourseNav({
  overview,
  entries,
  activeKey,
  fetching,
  onRefresh,
  at,
}: {
  overview: CourseOverview
  entries: NavEntry[]
  activeKey: string
} & Sync) {
  const { go } = useCanvasPage()
  const native = entries.filter((e) => e.kind === 'native')
  // Tabs the app can't show open straight in Canvas; without an address they show a note here.
  const elsewhere = entries.filter((e) => e.kind !== 'native')
  const items = entries.map((e) => ({ value: e.key, label: e.label }))
  const pick = (key: string) => {
    const entry = entries.find((e) => e.key === key)
    if (entry && entry.kind !== 'native' && entry.tab.web_url) openExternal(entry.tab.web_url)
    else go({ tab: key })
  }
  return (
    <>
      <div className="flex items-center gap-2 @page-xl/main:hidden">
        <Select
          value={activeKey}
          items={items}
          onValueChange={(next) => {
            if (typeof next === 'string') pick(next)
          }}
        >
          <SelectTrigger
            aria-label={m.canvas_tab_nav_label()}
            className="w-full @page-sm/main:w-64"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {native.map((e) => (
                <SelectItem key={e.key} value={e.key}>
                  {e.label}
                </SelectItem>
              ))}
            </SelectGroup>
            {elsewhere.length > 0 ? (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>{m.canvas_tab_open_in_canvas()}</SelectLabel>
                  {elsewhere.map((e) => (
                    <SelectItem key={e.key} value={e.key}>
                      {e.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            ) : null}
          </SelectContent>
        </Select>
        <div className="ml-auto shrink-0 @page-sm/main:min-w-48">
          <SyncControls overview={overview} fetching={fetching} onRefresh={onRefresh} at={at} />
        </div>
      </div>
      <nav
        aria-label={m.canvas_tab_nav_label()}
        className="hidden flex-col gap-3 self-start @page-xl/main:sticky @page-xl/main:top-4 @page-xl/main:flex"
      >
        <ul className="space-y-0.5">
          {native.map((e) => {
            const Icon = NAV_ICONS[e.key as NativeView]
            return (
              <li key={e.key}>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-current={e.key === activeKey ? 'page' : undefined}
                  className={NAV_ROW}
                  onClick={() => go({ tab: e.key })}
                >
                  <Icon aria-hidden className="text-muted-foreground" />
                  <span className="truncate">{e.label}</span>
                </Button>
              </li>
            )
          })}
        </ul>
        {elsewhere.length > 0 ? (
          <div className="space-y-1 border-t pt-3">
            <p className="px-2 text-xs text-muted-foreground">{m.canvas_tab_open_in_canvas()}</p>
            <ul className="space-y-0.5">
              {elsewhere.map((e) => (
                <li key={e.key}>
                  {e.tab.web_url ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={NAV_ROW}
                      nativeButton={false}
                      // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
                      render={<a href={e.tab.web_url} target="_blank" rel="noopener noreferrer" />}
                    >
                      <ArrowUpRight aria-hidden className="text-muted-foreground" />
                      <span className="truncate">{e.label}</span>
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-current={e.key === activeKey ? 'page' : undefined}
                      className={NAV_ROW}
                      onClick={() => go({ tab: e.key })}
                    >
                      <ArrowUpRight aria-hidden className="text-muted-foreground" />
                      <span className="truncate">{e.label}</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="border-t px-2 pt-2">
          <SyncControls overview={overview} fetching={fetching} onRefresh={onRefresh} at={at} />
        </div>
      </nav>
    </>
  )
}

const NAV_ROW =
  'w-full justify-start font-normal aria-[current=page]:bg-muted aria-[current=page]:font-medium'
