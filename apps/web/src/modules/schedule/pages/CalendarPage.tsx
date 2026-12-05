import FullCalendar, {
  type CalendarRef,
  type DayHeaderInfo,
  type EventChangeInfo,
  type EventDisplayInfo,
  type EventInput,
  type FormatterInput,
  type ListDayHeaderInnerInfo,
  type SlotHeaderInfo,
} from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/react/daygrid'
import interactionPlugin from '@fullcalendar/react/interaction'
import listPlugin from '@fullcalendar/react/list'
import zhCnLocale from '@fullcalendar/react/locales/zh-cn'
import '@fullcalendar/react/skeleton.css'
import classicThemePlugin from '@fullcalendar/react/themes/classic'
import '@fullcalendar/react/themes/classic/theme.css'
import timeGridPlugin from '@fullcalendar/react/timegrid'
import type { Course, EventType, OneOffEvent, Occurrence, Term } from '@semestra/api-client'
import {
  scheduleEventGetOptions,
  scheduleEventUpdateMutation,
  scheduleExceptionUpsertMutation,
  scheduleSectionListOptions,
  scheduleMeetingUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ChevronDown,
  ListFilter,
  Plus,
  TriangleAlert,
} from 'lucide-react'
import { createContext, use, useCallback, useRef, useState } from 'react'
import { type CalendarSourceContribution, type PageProps, preload } from '@/app/extensions'
import { useCalendarSources } from '@/app/registry'
import { useUiPref } from '@/app/ui-pref'
import { useDialogTarget } from '@/lib/dialog-target'
import { PAGE_HEADING, PAGE_SIDE, PAGE_TOOLBAR } from '@/lib/page'
import { toastError } from '@/lib/errors'
import { firstDayOfWeek, getFormatPreferences, intl } from '@/lib/format'
import { cn } from '@/lib/utils'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { useCourses, useTerms } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import '../calendar.css'
import { DragChoiceDialog } from '../components/DragChoiceDialog'
import { EventDialog, type EventSlot } from '../components/EventDialog'
import { SHARE_KINDS, ShareDialog, type ShareKind } from '../components/ExportDialog'
import { FilterPanel } from '../components/FilterPanel'
import { MeetingDialog } from '../components/MeetingDialog'
import { MoveDialog, type MoveTarget } from '../components/MoveDialog'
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
import { useProgramTimezone } from '../hooks'
import { weekLabel } from '../labels'
import { isMeeting, isOneOff, occurrenceColor, weekOf } from '../occurrence'
import { type SectionTime, sectionTimes } from '../sections'
import {
  type CalendarNav,
  type CalendarView,
  calendarAnchor,
  invalidateSchedule,
  occurrenceOptions,
  occurrenceRange,
  patchOccurrence,
  stepPeriod,
  useCalendarInfo,
  useCalendarSettings,
  useCalendarSettingsState,
  useOccurrences,
  useEventTypes,
  useTermSections,
} from '../queries'
import { dayDate, isoDay, isoWeekday, plusDays } from '@/lib/day'
import { hhmm, toWall, todayIn, wall } from '../time'

const FC_VIEW: Record<Exclude<CalendarView, 'timetable'>, string> = {
  week: 'timeGridWeek',
  month: 'dayGridMonth',
  list: 'listWeek',
}

// Module constants: FullCalendar resets its view (and reports the dates again) when these change.
const PLUGINS = [classicThemePlugin, dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]
const LOCALES = [zhCnLocale]
const DAY_HEADER_FORMAT = { weekday: 'short' } as const
// Times follow the user's clock preference (M11), like `formatTime` elsewhere.
const TIME_FORMATS = {
  auto: { hour: '2-digit', minute: '2-digit' },
  '12h': { hour: 'numeric', minute: '2-digit', hour12: true },
  '24h': { hour: '2-digit', minute: '2-digit', hour12: false },
} as const satisfies Record<string, FormatterInput>
// Within a day, to-dos in the all-day row follow their due time (`dueAt`), then their titles.
const EVENT_ORDER = 'start,-duration,allDay,dueAt,title'
const FRAME = 'rounded-2xl overflow-clip'
// Course blocks are the course color mixed into the page (the theme fills them solid).
const TINTED =
  'text-[0.85em] border-0! bg-[color-mix(in_oklab,var(--fc-event-color)_18%,var(--background))]! shadow-none!'
/*
 * The week view drawn like the timetable (WeekGrid, M04 §5.2): no outer frame, columns split by
 * a single line, one line per hour with its label sitting on the line, rounded blocks with a
 * straight course-colored bar (drawn by the event content). The theme's own classes still apply;
 * these are added to them, `!` where they must win.
 */
const VIEWS = {
  timeGridWeek: {
    borderless: true,
    slotMinHeight: 48,
    dayHeaderContent: (arg: DayHeaderInfo) => <WeekDayHeader arg={arg} />,
    dayHeaderClass: 'border-0!',
    dayHeaderInnerClass: 'font-medium',
    weekNumberHeaderClass: 'text-muted-foreground font-medium',
    allDayHeaderClass: 'text-muted-foreground',
    slotHeaderClass: 'border-0! items-start!',
    // Each label sits on its hour line; the first one hangs below it, so nothing is cut off and
    // the columns run on unbroken from the all-day row.
    slotHeaderInnerClass: (arg: SlotHeaderInfo) =>
      cn(
        'px-1.5 text-[0.7rem]! text-muted-foreground tabular-nums',
        !arg.isFirst && '-translate-y-1/2',
      ),
    columnEventClass: `${TINTED} m-px rounded-[calc(var(--radius)-2px)]!`,
    columnEventInnerClass: 'p-0!',
    allDayDividerClass: 'border-t-0! pb-0! bg-transparent!',
  },
  // The framed views take the rounded frame of the app's other tables (SettingsTable, M11).
  dayGridMonth: {
    viewClass: FRAME,
    // "Week 3" as plain secondary text in the corner, like the week view's header.
    inlineWeekNumberClass: 'bg-transparent! px-1.5! pt-1! text-muted-foreground',
  },
  listWeek: {
    viewClass: FRAME,
    listDayHeaderInnerClass: (arg: ListDayHeaderInnerInfo) =>
      cn('font-medium! text-muted-foreground', arg.isToday && 'text-primary!'),
  },
}
// All-day and multi-day blocks: the tint with a course-colored bar on the left, as in the week view
// and the timetable. The bar takes the block's corners itself: clipping the block would cut off
// half of FullCalendar's resize handles, which stick out past its edges.
const ROW_EVENT_CLASS = `${TINTED} relative rounded-[calc(var(--radius)-6px)]! pl-[3px]! before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:rounded-l-[inherit] before:bg-(--fc-event-color)`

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

/** A week row or column is named after the term week holding most of its days. */
const midWeek = (firstDay: string) => plusDays(firstDay, 3)

/** The term calendar (M04 §5.2). */
export default function CalendarPage({ scope }: PageProps) {
  const termId = scope.kind === 'term' ? scope.termId : ''
  const timezone = useProgramTimezone(scope.programId)
  const term = useTerms(scope.programId).data?.items.find((t) => t.id === termId)
  // What decides the view, its days and so the toolbar: drawn before them, the toolbar would
  // change and wrap when they arrive (the page's prefetch has them unless the page is reloaded).
  const settings = useCalendarSettingsState(termId)
  const [, , navReady] = useUiPref<CalendarNav | null>('calendar.nav', null, { scope: termId })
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
  const courses = useCourses(programId, term.id).data?.items ?? []
  const types = useEventTypes(programId).data?.items ?? []
  const loadedWeeks = useCalendarInfo(term.id).data?.weeks
  const weeks = loadedWeeks ?? []
  const [nav, setNav] = useUiPref<CalendarNav | null>('calendar.nav', null, { scope: term.id })
  const [filters, setFilters] = useUiPref<CalendarFilters>('calendar.filters', DEFAULT_FILTERS, {
    scope: term.id,
  })
  const hidden = hiddenNow(filters, courses, types)
  const today = todayIn(timezone)
  // FullCalendar gets Program wall-clock times, so its "now" (today, the now line) must be too.
  const now = useCallback(() => toWall(new Date().toISOString(), timezone), [timezone])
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
  // Checking an item off shows at once; a failure puts it back.
  const toggle = (o: Occurrence, completed: boolean) => {
    const complete = sourceOf(o)?.complete
    if (!complete) return
    const undo = patchOccurrence(queryClient, o.id, { status: completed ? 'done' : null })
    complete(o, completed, queryClient)
      .catch((error: unknown) => {
        undo()
        toastError(error)
      })
      .finally(() => void invalidateSchedule(queryClient))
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

  const fcEvents = toCalendarEvents(occurrences?.items ?? [], {
    show: wanted.length > 0,
    hidden: { filters, courses, types },
    showCancelled,
    view,
    timezone,
    timeFormat: getFormatPreferences().timeFormat,
    breaks: term.breaks,
    sources,
  })

  const onChange = (info: EventChangeInfo) => {
    const o = info.event.extendedProps.occurrence as Occurrence | undefined
    const start = info.event.start
    if (!o || !start) return info.revert()
    const end = info.event.end ?? start
    const reschedule = sourceOf(o)?.reschedule
    if (reschedule?.allowed(o)) {
      // Dropped on the all-day row a to-do keeps its time (the week view lists timed ones there).
      const kept = o.all_day ? null : toWall(o.start_at, timezone).slice(11, 16)
      const due = { date: isoDay(start), time: info.event.allDay ? kept : hhmm(start) }
      reschedule
        .save(o, due, queryClient)
        .catch((error: unknown) => {
          info.revert()
          toastError(error)
        })
        .finally(() => void invalidateSchedule(queryClient))
      return
    }
    if (isOneOff(o)) {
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
          onError: (error) => {
            info.revert()
            toastError(error)
          },
          onSettled: () => invalidateSchedule(queryClient),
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
      drag.close()
    } catch (error) {
      drag.target.revert()
      drag.close()
      toastError(error)
    }
    await invalidateSchedule(queryClient)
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
      drag.close()
    } catch (error) {
      drag.target.revert()
      drag.close()
      toastError(error)
    }
    await invalidateSchedule(queryClient)
  }

  const weekNumberLabel = (day: string) => {
    const week = weekOf(weeks, day)
    return week ? weekLabel(week.number, week.break_info?.name) : ''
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
    <div className="flex gap-6">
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
                    {currentWeek
                      ? weekLabel(currentWeek.number, currentWeek.break_info?.name)
                      : null}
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
                {SHARE_KINDS.map((item) => (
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
              className={cn('semestra-calendar', sizedView !== view && 'invisible')}
              style={{ minWidth }}
            >
              {loadedWeeks ? (
                <CalendarActionsContext value={{ programId, toggle }}>
                  <FullCalendar
                    // A new view (the toggle, or the stored one arriving) starts a fresh calendar.
                    key={view}
                    ref={calendarRef}
                    plugins={PLUGINS}
                    initialView={FC_VIEW[view]}
                    initialDate={anchor}
                    height="auto"
                    locales={LOCALES}
                    locale={getLocale().startsWith('zh') ? 'zh-cn' : 'en'}
                    firstDay={firstDayOfWeek() % 7}
                    weekends={settings.show_weekends}
                    slotMinTime={settings.day_start}
                    slotMaxTime={settings.day_end === '24:00' ? '24:00:00' : settings.day_end}
                    scrollTime={settings.day_start}
                    nowIndicator
                    now={now}
                    weekNumbers
                    weekNumberHeaderContent={(arg) =>
                      arg.date ? weekNumberLabel(midWeek(isoDay(arg.date))) : ''
                    }
                    inlineWeekNumberContent={(arg) => weekNumberLabel(midWeek(isoDay(arg.date)))}
                    dayHeaderFormat={DAY_HEADER_FORMAT}
                    views={VIEWS}
                    rowEventClass={ROW_EVENT_CLASS}
                    eventOrder={EVENT_ORDER}
                    // Items without an end (a to-do due at a time) are points: one due at 23:59 must
                    // not run into the next day.
                    defaultTimedEventDuration="00:01"
                    slotDuration="01:00:00"
                    snapDuration="00:15:00"
                    slotHeaderFormat={TIME_FORMATS[getFormatPreferences().timeFormat]}
                    eventTimeFormat={TIME_FORMATS[getFormatPreferences().timeFormat]}
                    allDayText={m.schedule_all_day()}
                    noEventsText={m.schedule_no_events()}
                    events={fcEvents}
                    selectable
                    selectMirror
                    editable
                    eventStartEditable
                    select={(arg) => {
                      const end = arg.allDay ? plusDays(isoDay(arg.end), -1) : wall(arg.end)
                      openNew({
                        start: arg.allDay
                          ? `${isoDay(arg.start)}T00:00`
                          : wall(arg.start).slice(0, 16),
                        end: arg.allDay ? `${end}T00:00` : end.slice(0, 16),
                        allDay: arg.allDay,
                      })
                      arg.view.calendar.unselect()
                    }}
                    eventClick={(arg) => {
                      // The item's checkbox checks it off without opening its details.
                      if (
                        (arg.jsEvent.target as Element | null)?.closest('[data-calendar-check]')
                      ) {
                        return
                      }
                      const o = arg.event.extendedProps.occurrence as Occurrence | undefined
                      if (o) showDetails(o, arg.el)
                    }}
                    eventDrop={onChange}
                    eventResize={onChange}
                    eventContent={renderEventContent}
                    datesSet={(arg) => {
                      const type = arg.view.type
                      const nextView =
                        type === 'dayGridMonth' ? 'month' : type === 'listWeek' ? 'list' : 'week'
                      const date = isoDay(arg.view.calendar.getDate())
                      setShownDate(date)
                      if (sizedView !== nextView)
                        requestAnimationFrame(() =>
                          requestAnimationFrame(() => setSizedView(nextView)),
                        )
                      saveNav({ view: nextView, date })
                      loadNeighbours(nextView, date)
                    }}
                  />
                </CalendarActionsContext>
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

      {move.target ? <MoveDialog target={move.target} {...move.props} /> : null}
      {meetingEdit.target && editingCourse ? (
        <MeetingDialog
          key={meetingEdit.target.meeting.id}
          section={meetingEdit.target.section}
          meeting={meetingEdit.target.meeting}
          {...meetingEdit.props}
        />
      ) : null}
      {eventEdit.target ? (
        <EventDialog
          programId={programId}
          timezone={timezone}
          termId={term.id}
          event={eventEdit.target.event}
          slot={eventEdit.target.slot}
          creators={sources}
          {...eventEdit.props}
        />
      ) : null}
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
      {share.target ? (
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
      ) : null}
    </div>
  )
}

type CalendarActions = {
  programId: string
  toggle: (o: Occurrence, completed: boolean) => void
}
/** What an item's content needs from the page; kept out of the events so they stay unchanged. */
const CalendarActionsContext = createContext<CalendarActions | null>(null)

type EventsInput = {
  show: boolean
  hidden: { filters: CalendarFilters; courses: readonly Course[]; types: readonly EventType[] }
  showCancelled: boolean
  view: CalendarView
  timezone: string
  timeFormat: keyof typeof TIME_FORMATS
  breaks: Term['breaks']
  sources: CalendarSourceContribution[]
}

/**
 * The calendar's events from its inputs alone. FullCalendar compares events one by one, so the
 * array must not change unless an input does (opening details must not redraw the calendar):
 * nothing here may close over the page's state.
 */
function toCalendarEvents(
  occurrences: readonly Occurrence[],
  { show, hidden, showCancelled, view, timezone, timeFormat, breaks, sources }: EventsInput,
): EventInput[] {
  const format = intl(Intl.DateTimeFormat, TIME_FORMATS[timeFormat])
  const hiddenItems = hiddenNow(hidden.filters, hidden.courses, hidden.types)
  const items = show
    ? occurrences.filter(
        (o) => passesFilters(hiddenItems, o) && (showCancelled || o.status !== 'cancelled'),
      )
    : []
  return [
    ...items.map((o): EventInput => {
      const source = sources.find((s) => s.source === o.source)
      const resizable = isOneOff(o) || (isMeeting(o) && o.status !== 'cancelled')
      const editable = resizable || (source?.reschedule?.allowed(o) ?? false)
      const start = toWall(o.start_at, timezone)
      // A to-do is a deadline, not a block of time: the week view lists them all in the all-day
      // row, a timed one with its time in front (one due at 23:59 would otherwise fall below
      // the hours shown).
      const dueRow = view === 'week' && o.kind === 'task'
      return {
        id: o.id,
        title: o.title,
        start: o.all_day || dueRow ? start.slice(0, 10) : start,
        end:
          o.end_at && !dueRow
            ? o.all_day
              ? toWall(o.end_at, timezone).slice(0, 10)
              : toWall(o.end_at, timezone)
            : undefined,
        allDay: dueRow || (o.all_day ?? false),
        editable,
        durationEditable: resizable,
        // A finished to-do fades but stays readable; a cancelled class is struck through.
        className:
          o.status === 'cancelled'
            ? 'line-through opacity-60'
            : o.status === 'done'
              ? 'opacity-55'
              : undefined,
        color: occurrenceColor(o),
        contrastColor: 'var(--foreground)',
        extendedProps: {
          occurrence: o,
          dueAt: o.kind === 'task' ? o.start_at : undefined,
          dueTime: dueRow && !o.all_day ? format.format(new Date(start)) : undefined,
        },
      }
    }),
    ...breaks.map((b): EventInput => ({
      id: `break:${b.id}`,
      title: b.name,
      start: b.start_date,
      end: plusDays(b.end_date, 1),
      allDay: true,
      display: 'background',
    })),
  ]
}

const renderEventContent = (arg: EventDisplayInfo) => <EventContent arg={arg} />

/** A week view's day header as in the timetable (WeekGrid): the weekday, the date under it. */
function WeekDayHeader({ arg }: { arg: DayHeaderInfo }) {
  return (
    <span className={cn('block text-center', arg.isToday && 'text-primary')}>
      {arg.text}
      <span
        className={cn('block font-normal text-muted-foreground', arg.isToday && 'text-primary')}
      >
        {arg.date.getDate()}
      </span>
    </span>
  )
}

// A round check like a reminder's: a primary ring, filled with a dot once done.
// The to-do list's round check (`task-check`), sized for a calendar line.
// An opaque circle, so the course color under it doesn't tint the empty check.
const CHECK = 'task-check size-3.5 rounded-full bg-background [&_svg]:size-2.5!'

/** Checks an item off in place; clicks on it do not open the details (see `eventClick`). */
function Check({ o, onToggle }: { o: Occurrence; onToggle: (completed: boolean) => void }) {
  // Checking it off pops the circle as on the to-do list (`data-completing` in theme.css).
  const [popped, setPopped] = useState(false)
  return (
    <span
      data-calendar-check
      data-completing={popped ? 'checking' : undefined}
      className="flex shrink-0"
    >
      <Checkbox
        aria-label={m.schedule_check_item({ title: o.title })}
        checked={o.status === 'done'}
        onCheckedChange={(checked) => {
          setPopped(checked)
          onToggle(checked)
        }}
        className={CHECK}
      />
    </span>
  )
}

function EventContent({ arg }: { arg: EventDisplayInfo }) {
  const actions = use(CalendarActionsContext)
  const sources = useCalendarSources()
  const o = arg.event.extendedProps.occurrence as Occurrence | undefined
  if (!o) return <span className="fc-event-title">{arg.event.title}</span>
  const conflict = (o.meta?.conflicts_with?.length ?? 0) > 0
  const source = sources.find((s) => s.source === o.source)
  const toggle = actions?.toggle
  const check =
    toggle && source?.complete ? (
      <Check o={o} onToggle={(completed) => toggle(o, completed)} />
    ) : null
  const dueTime = arg.event.extendedProps.dueTime as string | undefined
  const Mark = source?.Mark
  const mark = Mark && actions ? <Mark programId={actions.programId} /> : null
  if (arg.view.type === 'timeGridWeek' && !arg.event.allDay) {
    // The timetable's block (WeekGrid): a straight-edged course-colored bar, title, place. The
    // content takes the block's corners and clips the bar to them (a 4px bar cannot round a
    // larger corner itself); FullCalendar's resize handles sit outside it, so they stay whole.
    return (
      <div className="flex h-full min-w-0 overflow-hidden rounded-[calc(var(--radius)-2px)] leading-tight">
        <span
          aria-hidden
          className="w-1 shrink-0"
          style={{ backgroundColor: occurrenceColor(o) }}
        />
        <span className="min-w-0 flex-1 px-1 py-0.5">
          <span className="flex items-center gap-1 font-medium">
            {check}
            {conflict ? (
              <TriangleAlert
                aria-label={m.schedule_conflict()}
                className="size-3 shrink-0 text-destructive"
              />
            ) : null}
            <span className="truncate">{o.title}</span>
            {mark}
          </span>
          {o.location ? (
            <span className="block truncate text-muted-foreground">{o.location}</span>
          ) : null}
        </span>
      </div>
    )
  }
  if (arg.view.type === 'listWeek') {
    // The custom content stands in for FullCalendar's time and title, so it draws both.
    return (
      <span className="flex min-w-0 items-center gap-1">
        <span className="w-28 shrink-0 text-muted-foreground tabular-nums">
          {arg.timeText || m.schedule_all_day()}
        </span>
        {check}
        {conflict ? (
          <TriangleAlert
            aria-label={m.schedule_conflict()}
            className="size-3 shrink-0 text-destructive"
          />
        ) : null}
        <span className="truncate font-medium">{o.title}</span>
        {mark}
      </span>
    )
  }
  return (
    <div className="flex min-w-0 flex-col overflow-hidden px-1 leading-tight">
      <span className="flex items-center gap-1 truncate font-medium">
        {check}
        {conflict ? (
          <TriangleAlert
            aria-label={m.schedule_conflict()}
            className="size-3 shrink-0 text-destructive"
          />
        ) : null}
        {arg.timeText && arg.view.type === 'dayGridMonth' ? (
          <span className="text-muted-foreground">{arg.timeText}</span>
        ) : null}
        {/* The week's all-day row lists the day's deadlines; their times are in the details. */}
        {dueTime && arg.view.type !== 'timeGridWeek' ? (
          <span className="text-muted-foreground tabular-nums">{dueTime}</span>
        ) : null}
        <span className="truncate">{o.title}</span>
        {mark}
      </span>
      {arg.view.type === 'timeGridWeek' && o.location ? (
        <span className="truncate text-muted-foreground">{o.location}</span>
      ) : null}
    </div>
  )
}
