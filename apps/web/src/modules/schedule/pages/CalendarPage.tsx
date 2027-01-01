import type { CalendarRef, EventChangeInfo } from '@fullcalendar/react'
import type { OneOffEvent, Occurrence, Term } from '@semestra/api-client'
import {
  scheduleEventGetOptions,
  scheduleEventUpdateMutation,
  scheduleExceptionUpsertMutation,
  scheduleSectionListOptions,
  scheduleMeetingUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, Download, ChevronDown, ListFilter, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { type PageProps, preload } from '@/app/extensions'
import { useCalendarSources } from '@/app/registry'
import { useUiPref } from '@/app/ui-pref'
import { useDialogTarget } from '@/lib/dialog-target'
import { PAGE_HEADING, PAGE_SIDE, PAGE_TOOLBAR } from '@/lib/page'
import { toastError } from '@/lib/errors'
import { firstDayOfWeek, intl } from '@/lib/format'
import { cn } from '@/lib/utils'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { useCourses, useProgramTimezone, useTerms } from '@/modules/academics/queries'
import { useUser } from '@/modules/auth/useAuth'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { CalendarGrid, midWeek } from '../components/CalendarGrid'
import type { EventSlot } from '../components/EventDialog'
import { SHARE_KINDS, type ShareKind } from '../share'
import { FilterPanel } from '../components/FilterPanel'
import type { MoveTarget } from '../components/MoveDialog'
import {
  DragChoiceDialog,
  EventDialog,
  MeetingDialog,
  MoveDialog,
  preloadCalendarDialogs,
  ShareDialog,
} from '../on-demand'
import { type DetailsAnchor, OccurrenceDetails } from '../components/OccurrenceDetails'
import { TimetableView } from '../components/TimetableView'
import {
  type CalendarFilters,
  DEFAULT_FILTERS,
  hiddenNow,
  hidesSomething,
  passesFilters,
  visibleSources,
} from '../filters'
import { markFullCalendar } from '../fullcalendar-page'
import { weekLabel } from '../labels'
import { isMeeting, isOneOff, weekOf } from '../occurrence'
import { type SectionTime, sectionTimes } from '../sections'
import {
  type CalendarNav,
  type CalendarView,
  calendarAnchor,
  EVENT_QUERIES,
  invalidateCalendar,
  occurrenceOptions,
  occurrenceRange,
  patchOccurrence,
  SECTION_QUERIES,
  stepPeriod,
  useCalendarInfo,
  useCalendarSettings,
  useCalendarSettingsState,
  useOccurrences,
  useEventTypes,
  useTermSections,
} from '../queries'
import { dayDate, isoDay, isoWeekday, plusDays } from '@/lib/day'
import { hhmm, toWall, useTodayIn, wall } from '../time'
import { OnDemand } from '@/components/OnDemand'

// One empty list for every "not loaded yet", so the calendar's inputs keep their identity.
const NONE: never[] = []

/** An all-day event dragged into the time grid has no length yet: it gets an hour. */
const TIMED_FROM_ALL_DAY_MS = 60 * 60 * 1000

const LONG_DATE = { year: 'numeric', month: 'long', day: 'numeric' } as const
const MONTH_TITLE = { year: 'numeric', month: 'long' } as const
/**
 * A week's days, "November 2 – 8, 2026". ICU has no Chinese range pattern and falls back to
 * "2026/11/2 – 2026/11/8", unlike the long dates around it, so Chinese drops from the end what
 * it shares with the start: "2026年11月2日 – 8日".
 */
const rangeTitle = (start: Date, end: Date) => {
  if (!getLocale().startsWith('zh'))
    return intl(Intl.DateTimeFormat, LONG_DATE).formatRange(start, end)
  const sameYear = start.getFullYear() === end.getFullYear()
  const endFormat =
    sameYear && start.getMonth() === end.getMonth()
      ? ({ day: 'numeric' } as const)
      : sameYear
        ? ({ month: 'long', day: 'numeric' } as const)
        : LONG_DATE
  return `${intl(Intl.DateTimeFormat, LONG_DATE).format(start)} – ${intl(Intl.DateTimeFormat, endFormat).format(end)}`
}

/** The term calendar (M04 §5.2). */
export default function CalendarPage({ scope }: PageProps) {
  const termId = scope.kind === 'term' ? scope.termId : ''
  const timezone = useProgramTimezone(scope.programId)
  const term = useTerms(scope.programId).data?.items.find((t) => t.id === termId)
  // What decides the view, its days and so the toolbar: drawn before them, the toolbar would
  // change and wrap when they arrive (the page's prefetch has them unless the page is reloaded).
  const settings = useCalendarSettingsState(termId)
  const [, , navReady] = useUiPref<CalendarNav | null>('calendar.nav', null, {
    scope: termId,
    displayOnly: true,
  })
  if (!timezone || !term || settings.isPending || !navReady) return null
  return <TermCalendar programId={scope.programId} term={term} timezone={timezone} />
}

type DragState = {
  occurrence: Occurrence
  start: Date
  end: Date
  revert: () => void
}

function TermCalendar({
  programId,
  term,
  timezone,
}: {
  programId: string
  term: Term
  timezone: string
}) {
  const queryClient = useQueryClient()
  const calendarRef = useRef<CalendarRef>(null)
  const settings = useCalendarSettings(term.id)
  const sources = useCalendarSources()
  const courses = useCourses(programId, term.id).data?.items ?? NONE
  const types = useEventTypes(programId).data?.items ?? NONE
  const loadedWeeks = useCalendarInfo(term.id).data?.weeks
  const weeks = loadedWeeks ?? []
  const [nav, setNav] = useUiPref<CalendarNav | null>('calendar.nav', null, { scope: term.id })
  const [filters, setFilters] = useUiPref<CalendarFilters>('calendar.filters', DEFAULT_FILTERS, {
    scope: term.id,
  })
  const hidden = hiddenNow(filters, courses, types)
  const today = useTodayIn(timezone)
  const view: CalendarView = nav?.view ?? settings.default_view
  const anchor = calendarAnchor(nav, term, today)
  // The day the calendar reports showing; until it has drawn, the one it opens on.
  const [shownDate, setShownDate] = useState<string | null>(null)
  // The view FullCalendar has measured and sized, in the frame after it reports its dates; each
  // view is a new calendar (its `key`), drawn once before it is measured.
  const [sizedView, setSizedView] = useState<CalendarView | null>(null)
  // The toolbar's title comes from the days shown, not from FullCalendar once it has drawn: a
  // title arriving after the first paint would widen the toolbar and wrap it onto a second row.
  const shownView = view === 'timetable' ? 'week' : view
  const shownRange = occurrenceRange(shownView, shownDate ?? anchor, firstDayOfWeek())
  // Without weekends, the days FullCalendar draws: the week less its Saturday and Sunday.
  const shownDays = Array.from({ length: 7 }, (_, i) => plusDays(shownRange.start, i)).filter(
    (day) => settings.show_weekends || isoWeekday(dayDate(day)) < 6,
  )
  const title =
    shownView === 'month'
      ? intl(Intl.DateTimeFormat, MONTH_TITLE).format(dayDate(shownDate ?? anchor))
      : rangeTitle(
          dayDate(shownDays[0] ?? shownRange.start),
          dayDate(shownDays.at(-1) ?? shownRange.start),
        )

  const details = useDialogTarget<{ occurrence: Occurrence; anchor: DetailsAnchor }>()
  // The details are placed against the clicked item, measured within this box.
  const frameRef = useRef<HTMLDivElement>(null)
  const move = useDialogTarget<MoveTarget>()
  const meetingEdit = useDialogTarget<SectionTime>()
  const eventEdit = useDialogTarget<{ event?: OneOffEvent; slot?: EventSlot }>()
  const drag = useDialogTarget<DragState>()
  const share = useDialogTarget<ShareKind>()
  const { reachable } = useUser()
  // Only the timetable and the export show sections; the other views show occurrences, and
  // editing one fetches its section or event when asked.
  const termSections = useTermSections(term.id, view === 'timetable' || share.target === 'image')
  const times = sectionTimes(termSections.items)

  // The section or event behind an occurrence, for its editor: fetched when its details open,
  // so "Edit" usually finds it cached.
  const sectionsOf = (o: Occurrence) =>
    queryClient.fetchQuery(
      scheduleSectionListOptions({
        path: { course_id: o.course_id ?? '' },
        query: { term_id: term.id },
      }),
    )
  const eventOf = (o: Occurrence) =>
    queryClient.fetchQuery(scheduleEventGetOptions({ path: { event_id: o.ref.id } }))
  const sourceOf = (o: Occurrence) => sources.find((s) => s.source === o.source)
  // A change made here that went through reads again what it changed (`invalidateCalendar`:
  // every period and the today page, and the sections or event it moved; M00 §4.7), so the item
  // stays where it was put in other weeks too, whether or not its echo (`calendar.changed`)
  // arrives; nothing else the page shows (event types) is refetched. One that failed is put back,
  // and the days shown are read again in case the item changed meanwhile.
  const failed = (error: unknown, putBack: () => void) => {
    putBack()
    toastError(error)
    void queryClient.invalidateQueries({ queryKey: [{ _id: 'calendarOccurrenceList' }] })
  }
  // Checking an item off shows at once; a failure puts it back.
  const toggle = (o: Occurrence, completed: boolean) => {
    const complete = sourceOf(o)?.complete
    if (!complete) return
    const undo = patchOccurrence(queryClient, o.id, { status: completed ? 'done' : null })
    complete(o, completed, queryClient).then(
      () => invalidateCalendar(queryClient),
      (error: unknown) => failed(error, undo),
    )
  }
  // A new item may be another source's (a to-do): its form starts loading with the dialog.
  const openNew = (slot: EventSlot) => {
    for (const source of sources) if (source.create) void preload(source.create.form)
    eventEdit.show({ slot })
  }
  const showDetails = (o: Occurrence, item: HTMLElement) => {
    const box = item.getBoundingClientRect()
    const frame = frameRef.current
    const origin = frame?.getBoundingClientRect()
    details.show({
      occurrence: o,
      anchor: {
        left: box.left - (origin?.left ?? 0) + (frame?.scrollLeft ?? 0),
        top: box.top - (origin?.top ?? 0) + (frame?.scrollTop ?? 0),
        width: box.width,
        height: box.height,
        side: view === 'list' ? 'bottom' : 'right',
        item,
      },
    })
    if (isMeeting(o) && o.course_id) void sectionsOf(o).catch(() => undefined)
    else if (isOneOff(o)) void eventOf(o).catch(() => undefined)
  }

  const wanted = visibleSources(filters, sources)
  // Worked out from the day shown rather than waiting for the calendar to report its dates, so
  // the first request starts with the page (and matches the page's prefetch).
  const params = (shown: Exclude<CalendarView, 'timetable'>, date: string) => ({
    ...occurrenceRange(shown, date, firstDayOfWeek()),
    term_id: term.id,
    sources: wanted,
  })
  const occurrences = useOccurrences(
    programId,
    params(view === 'timetable' ? 'week' : view, shownDate ?? anchor),
    view !== 'timetable' && wanted.length > 0,
  ).data
  // Once the days shown have loaded, the periods either side load too, so an arrow shows its
  // days at once instead of an empty week first.
  const loadNeighbours = (shown: Exclude<CalendarView, 'timetable'>, date: string) => {
    if (wanted.length === 0) return
    queryClient
      .fetchQuery(occurrenceOptions(programId, params(shown, date)))
      .then(() => {
        for (const step of [-1, 1] as const) {
          void queryClient.prefetchQuery(
            occurrenceOptions(programId, params(shown, stepPeriod(shown, date, step))),
          )
        }
      })
      // The calendar's own query reports errors.
      .catch(() => undefined)
  }
  const showCancelled = filters.showCancelled ?? settings.cancelled_display === 'strike'

  const updateEvent = useMutation({ ...scheduleEventUpdateMutation() })
  const upsertException = useMutation({ ...scheduleExceptionUpsertMutation() })
  const updateMeeting = useMutation({ ...scheduleMeetingUpdateMutation() })

  const saveNav = (next: CalendarNav) => {
    if (next.view !== nav?.view || next.date !== nav?.date) setNav(next)
  }
  // The calendar is keyed by its view, so storing the new one is the switch (one mount).
  const changeView = (next: CalendarView) => {
    const date = calendarRef.current?.getApi().getDate()
    saveNav({ view: next, date: date ? isoDay(date) : anchor })
  }

  // The calendar reports the days it shows: the toolbar's title, the stored place, the next loads.
  const datesShown = (next: Exclude<CalendarView, 'timetable'>, date: string) => {
    setShownDate(date)
    // Shown once FullCalendar has sized the new view (setting the same view again changes nothing).
    requestAnimationFrame(() => requestAnimationFrame(() => setSizedView(next)))
    saveNav({ view: next, date })
    loadNeighbours(next, date)
  }

  const onChange = (info: EventChangeInfo) => {
    const o = info.event.extendedProps.occurrence as Occurrence | undefined
    const start = info.event.start
    if (!o || !start) return info.revert()
    let end = info.event.end ?? start
    const reschedule = sourceOf(o)?.reschedule
    if (reschedule?.allowed(o)) {
      // Dropped on the all-day row a to-do keeps its time (the week view lists timed ones there).
      const kept = o.all_day ? null : toWall(o.start_at, timezone).slice(11, 16)
      const due = { date: isoDay(start), time: info.event.allDay ? kept : hhmm(start) }
      reschedule.save(o, due, queryClient).then(
        () => invalidateCalendar(queryClient),
        (error: unknown) => failed(error, info.revert),
      )
      return
    }
    if (isOneOff(o)) {
      // FullCalendar gives no end to an all-day event dropped on a time: it gets a length, and
      // shows it now rather than as a sliver until the refetch.
      if (o.all_day && !info.event.allDay && !info.event.end) {
        end = new Date(start.getTime() + TIMED_FROM_ALL_DAY_MS)
        info.event.setEnd(end)
      }
      updateEvent.mutate(
        {
          path: { event_id: o.ref.id },
          // Whole days on the all-day row (FullCalendar's end is the day after the last one).
          body: info.event.allDay
            ? {
                all_day: true,
                start_date: isoDay(start),
                end_date: info.event.end ? plusDays(isoDay(info.event.end), -1) : isoDay(start),
              }
            : { start_at: wall(start), end_at: wall(end), all_day: false },
        },
        {
          onSuccess: () => invalidateCalendar(queryClient, EVENT_QUERIES),
          onError: (error) => failed(error, info.revert),
        },
      )
      return
    }
    if (info.event.allDay || isoDay(start) !== isoDay(new Date(end.getTime() - 1))) {
      return info.revert()
    }
    drag.show({ occurrence: o, start, end, revert: info.revert })
  }

  const dragOnlyThis = async () => {
    if (!drag.target) return
    const { occurrence: o, start, end } = drag.target
    const request = {
      path: {
        meeting_id: o.meta?.meeting_id ?? o.ref.id,
        original_date: o.meta?.original_date ?? '',
      },
      body: {
        kind: 'moved' as const,
        new_date: isoDay(start),
        new_start_time: hhmm(start),
        new_end_time: hhmm(end),
        new_location: o.location ?? null,
        note: o.meta?.note ?? null,
      },
    }
    try {
      await upsertException.mutateAsync(request)
      void invalidateCalendar(queryClient, SECTION_QUERIES)
    } catch (error) {
      failed(error, drag.target.revert)
    }
    drag.close()
  }
  const dragAll = async () => {
    if (!drag.target) return
    const { occurrence: o, start, end } = drag.target
    const request = {
      path: { meeting_id: o.meta?.meeting_id ?? o.ref.id },
      body: { weekday: isoWeekday(start), start_time: hhmm(start), end_time: hhmm(end) },
    }
    try {
      await updateMeeting.mutateAsync(request)
      void invalidateCalendar(queryClient, SECTION_QUERIES)
    } catch (error) {
      failed(error, drag.target.revert)
    }
    drag.close()
  }

  // Named after the week holding most of the days shown, as the week-number column is.
  const currentWeek = weekOf(weeks, midWeek(shownRange.start))
  const shownDetails = details.target?.occurrence
  const shownAnchor = details.target?.anchor
  const detailsCourse = shownDetails
    ? courses.find((c) => c.id === shownDetails.course_id)
    : undefined
  const shownMeeting = meetingEdit.target
  const editingCourse = shownMeeting
    ? courses.find((c) => c.id === shownMeeting.section.course_id)
    : undefined
  const minWidth =
    settings.min_column_width > 0
      ? settings.min_column_width * (settings.show_weekends ? 7 : 5) + 56
      : undefined

  // Beside a narrow calendar the panel is in a sheet: the button says when it hides something.
  const filtered = hidesSomething(filters, sources, hidden)
  const filterPanel = (
    <FilterPanel
      programId={programId}
      filters={filters}
      onChange={setFilters}
      sources={sources}
      courses={courses}
      types={types}
      showCancelled={showCancelled}
    />
  )

  return (
    <div
      className="flex gap-6"
      // Its dialogs open from the calendar and the toolbar: they load as the pointer or focus
      // comes here.
      onPointerEnter={preloadCalendarDialogs}
      onFocus={preloadCalendarDialogs}
    >
      <aside className={cn(PAGE_SIDE, 'hidden @page-lg/main:block')}>{filterPanel}</aside>
      <div className="min-w-0 flex-1 space-y-3">
        <div className={PAGE_TOOLBAR}>
          <Sheet>
            <SheetTrigger
              render={
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="relative @page-lg/main:hidden"
                  aria-label={filtered ? m.schedule_filters_active() : m.schedule_filters()}
                />
              }
            >
              <ListFilter aria-hidden />
              {filtered ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
                />
              ) : null}
            </SheetTrigger>
            <SheetContent className="p-6">
              <SheetTitle className="mb-4">{m.schedule_filters()}</SheetTitle>
              {filterPanel}
            </SheetContent>
          </Sheet>
          {view !== 'timetable' ? (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => calendarRef.current?.getApi().gotoDate(today)}
              >
                {m.schedule_today()}
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.schedule_previous()}
                onClick={() => calendarRef.current?.getApi().prev()}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.schedule_next()}
                onClick={() => calendarRef.current?.getApi().next()}
              >
                <ChevronRight aria-hidden />
              </Button>
              <h2 className={PAGE_HEADING}>
                {title}
                {/* Its room is kept while the weeks load, so the toolbar does not widen and wrap. */}
                {view !== 'month' ? (
                  <span className="ml-2 inline-block w-24 truncate align-bottom text-sm font-normal text-muted-foreground">
                    {currentWeek?.number != null ? weekLabel(currentWeek.number) : null}
                  </span>
                ) : null}
              </h2>
            </>
          ) : (
            <h2 className={PAGE_HEADING}>{term.name}</h2>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ToggleGroup
              aria-label={m.schedule_view()}
              size="sm"
              className={SEGMENTED}
              value={[view]}
              onValueChange={(value) => value[0] && changeView(value[0] as CalendarView)}
            >
              <ToggleGroupItem value="week" className={SEGMENT}>
                {m.settings_calendar_default_view_option_week()}
              </ToggleGroupItem>
              <ToggleGroupItem value="month" className={SEGMENT}>
                {m.settings_calendar_default_view_option_month()}
              </ToggleGroupItem>
              <ToggleGroupItem value="list" className={SEGMENT}>
                {m.settings_calendar_default_view_option_list()}
              </ToggleGroupItem>
              <ToggleGroupItem value="timetable" className={SEGMENT}>
                {m.settings_calendar_default_view_option_timetable()}
              </ToggleGroupItem>
            </ToggleGroup>
            <Button
              size="sm"
              onClick={() => {
                openNew({ start: `${anchor}T09:00`, end: `${anchor}T10:00`, allDay: false })
              }}
            >
              <Plus aria-hidden />
              {m.schedule_new()}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="secondary" size="sm">
                    <Download aria-hidden />
                    {m.schedule_share()}
                    <ChevronDown aria-hidden />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-72">
                {SHARE_KINDS.filter(({ kind }) => kind !== 'feed' || reachable).map((item) => (
                  <DropdownMenuItem key={item.kind} onClick={() => share.show(item.kind)}>
                    <item.icon aria-hidden />
                    <span className="min-w-0">
                      <span className="block">{item.label()}</span>
                      <span className="block text-xs text-muted-foreground">
                        {item.description()}
                      </span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {view === 'timetable' ? (
          <TimetableView
            termId={term.id}
            times={times.filter(({ section }) =>
              passesFilters(hidden, {
                course_id: section.course_id,
                type_code: section.type_code,
              }),
            )}
            courses={courses}
            dayStart={settings.day_start}
            dayEnd={settings.day_end}
            showWeekends={settings.show_weekends}
            onEditMeeting={meetingEdit.show}
          />
        ) : (
          <div ref={frameRef} className="relative overflow-x-auto">
            {/* Hidden until FullCalendar has sized it: it draws the header and rows once before
                measuring them, and they would jump into place. Drawn once the weeks are in, as
                its week-number column sizes to them. */}
            <div
              ref={markFullCalendar}
              className={cn('semestra-calendar', sizedView !== view && 'invisible')}
              style={{ minWidth }}
            >
              {loadedWeeks ? (
                <CalendarGrid
                  ref={calendarRef}
                  view={view}
                  anchor={anchor}
                  programId={programId}
                  timezone={timezone}
                  weeks={loadedWeeks}
                  breaks={term.breaks}
                  showWeekends={settings.show_weekends}
                  dayStart={settings.day_start}
                  dayEnd={settings.day_end}
                  items={occurrences?.items ?? NONE}
                  show={wanted.length > 0}
                  filters={filters}
                  courses={courses}
                  types={types}
                  showCancelled={showCancelled}
                  sources={sources}
                  onSelect={openNew}
                  onOpen={showDetails}
                  onChange={onChange}
                  onDatesSet={datesShown}
                  onToggle={toggle}
                />
              ) : null}
            </div>
            {shownDetails && shownAnchor ? (
              <OccurrenceDetails
                occurrence={shownDetails}
                anchor={shownAnchor}
                timezone={timezone}
                programId={programId}
                course={detailsCourse}
                {...details.props}
                onToggle={
                  sourceOf(shownDetails)?.complete
                    ? (completed) => {
                        details.close()
                        toggle(shownDetails, completed)
                      }
                    : undefined
                }
                onMove={(o) => {
                  details.close()
                  move.show({
                    meetingId: o.meta?.meeting_id ?? o.ref.id,
                    originalDate: o.meta?.original_date ?? '',
                    date: toWall(o.start_at, timezone).slice(0, 10),
                    start: toWall(o.start_at, timezone).slice(11, 16),
                    end: toWall(o.end_at ?? o.start_at, timezone).slice(11, 16),
                    location: o.location ?? '',
                    note: o.meta?.note ?? '',
                  })
                }}
                onEditMeeting={(o) => {
                  if (!o.course_id) return
                  // The details stay open until the meeting is here, then give way to its editor.
                  sectionsOf(o)
                    .then((list) => {
                      const time = sectionTimes(list.items).find(
                        (t) => t.meeting.id === o.meta?.meeting_id,
                      )
                      details.close()
                      if (time) meetingEdit.show(time)
                      else toast.error(m.error_common_not_found())
                    })
                    .catch(toastError)
                }}
                onEditEvent={(o) => {
                  eventOf(o)
                    .then((event) => {
                      details.close()
                      eventEdit.show({ event })
                    })
                    .catch(toastError)
                }}
              />
            ) : null}
          </div>
        )}
      </div>

      {move.target ? (
        <OnDemand open={move.open} onFailed={move.close}>
          <MoveDialog target={move.target} {...move.props} />
        </OnDemand>
      ) : null}
      {meetingEdit.target && editingCourse ? (
        <OnDemand open={meetingEdit.open} onFailed={meetingEdit.close}>
          <MeetingDialog
            key={meetingEdit.target.meeting.id}
            section={meetingEdit.target.section}
            meeting={meetingEdit.target.meeting}
            {...meetingEdit.props}
          />
        </OnDemand>
      ) : null}
      {eventEdit.target ? (
        <OnDemand open={eventEdit.open} onFailed={eventEdit.close}>
          <EventDialog
            programId={programId}
            timezone={timezone}
            termId={term.id}
            event={eventEdit.target.event}
            slot={eventEdit.target.slot}
            creators={sources}
            {...eventEdit.props}
          />
        </OnDemand>
      ) : null}
      {drag.target ? (
        <OnDemand open={drag.open} onFailed={drag.close}>
          <DragChoiceDialog
            open={drag.open}
            onOpenChangeComplete={drag.props.onOpenChangeComplete}
            allowAll={drag.target?.occurrence.status !== 'moved'}
            pending={upsertException.isPending || updateMeeting.isPending}
            onOnlyThis={() => void dragOnlyThis()}
            onAll={() => void dragAll()}
            onCancel={() => {
              drag.target?.revert()
              drag.close()
            }}
          />
        </OnDemand>
      ) : null}
      {share.target ? (
        <OnDemand open={share.open} onFailed={share.close}>
          <ShareDialog
            kind={share.target}
            onKindChange={share.show}
            programId={programId}
            termId={term.id}
            termName={term.name}
            timezone={timezone}
            weeks={weeks}
            currentWeekStart={anchor}
            courses={courses}
            times={times}
            timesPending={termSections.isPending}
            sources={sources}
            defaultSources={wanted}
            hidden={hidden}
            settings={settings}
            {...share.props}
          />
        </OnDemand>
      ) : null}
    </div>
  )
}
