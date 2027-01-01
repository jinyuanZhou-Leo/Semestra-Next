import FullCalendar, {
  type CalendarRef,
  type DayHeaderInfo,
  type EventChangeInfo,
  type EventDisplayInfo,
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
import type { Course, EventType, Occurrence, Term, TermWeek } from '@semestra/api-client'
import { TriangleAlert } from 'lucide-react'
import { createContext, type Ref, use, useInsertionEffect, useRef, useState } from 'react'
import type { CalendarSourceContribution } from '@/app/extensions'
import { isoDay, plusDays } from '@/lib/day'
import { firstDayOfWeek, intl } from '@/lib/format'
import { getFormatPreferences } from '@/lib/format-preferences'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'
import { Checkbox } from '@/ui/checkbox'
import '../calendar.css'
import { shownHours, toCalendarEvents } from '../calendar-events'
import { type CalendarFilters, hiddenNow } from '../filters'
import { weekLabel } from '../labels'
import { occurrenceColor, weekOf } from '../occurrence'
import type { CalendarView } from '../queries'
import { toWall, wall } from '../time'
import type { EventSlot } from './EventDialog'

type GridView = Exclude<CalendarView, 'timetable'>

const FC_VIEW: Record<GridView, string> = {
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

/** A week row or column is named after the term week holding most of its days. */
export const midWeek = (firstDay: string) => plusDays(firstDay, 3)

/**
 * The term calendar's FullCalendar (M04 §5.2), apart from the page around it. FullCalendar redraws
 * every item whenever one of its options or content callbacks changes, so this component gets only
 * what changes what it draws, works out the items itself, and is not redrawn when the page's own
 * state (the details, the dialogs, the toolbar) changes. The page's callbacks (`on*`) never reach
 * FullCalendar: it gets functions of this component that call the page's latest ones, so a page
 * callback may read any state and be new on every render. `schedule.test.tsx` checks that opening
 * and closing the details leaves FullCalendar alone.
 */
export function CalendarGrid({
  ref,
  view,
  anchor,
  programId,
  timezone,
  weeks,
  breaks,
  showWeekends,
  dayStart,
  dayEnd,
  items,
  show,
  filters,
  courses,
  types,
  showCancelled,
  sources,
  onSelect,
  onOpen,
  onChange,
  onDatesSet,
  onToggle,
}: {
  ref: Ref<CalendarRef>
  view: GridView
  anchor: string
  programId: string
  timezone: string
  weeks: readonly TermWeek[]
  breaks: Term['breaks']
  showWeekends: boolean
  dayStart: string
  dayEnd: string
  /** The occurrences of the days shown (the last ones while new ones load). */
  items: readonly Occurrence[]
  /** False when the filters hide every source: nothing is drawn. */
  show: boolean
  filters: CalendarFilters
  courses: readonly Pick<Course, 'id'>[]
  types: readonly Pick<EventType, 'id' | 'code'>[]
  showCancelled: boolean
  sources: CalendarSourceContribution[]
  /** A time range was selected: a new item for it. */
  onSelect: (slot: EventSlot) => void
  /** An item was clicked (not its check): its details, placed against `item`. */
  onOpen: (occurrence: Occurrence, item: HTMLElement) => void
  /** An item was dragged or resized; `info.revert()` puts it back. */
  onChange: (info: EventChangeInfo) => void
  /** The calendar shows other days (or another view). */
  onDatesSet: (view: GridView, date: string) => void
  onToggle: (occurrence: Occurrence, completed: boolean) => void
}) {
  // The page's latest callbacks, called from FullCalendar's handlers (never while rendering).
  // Updated in an insertion effect: FullCalendar reports `datesSet` from its own
  // componentDidMount/DidUpdate (a remount on a view change included), which run in the same
  // commit before this component's layout effects, and must see this render's callbacks.
  const page = useRef({ onSelect, onOpen, onChange, onDatesSet, onToggle })
  useInsertionEffect(() => {
    page.current = { onSelect, onOpen, onChange, onDatesSet, onToggle }
  })
  const change = (info: EventChangeInfo) => page.current.onChange(info)
  const timeFormat = TIME_FORMATS[getFormatPreferences().timeFormat]
  const events = toCalendarEvents(items, {
    show,
    hidden: hiddenNow(filters, courses, types),
    showCancelled,
    view,
    timezone,
    timeFormat: intl(Intl.DateTimeFormat, timeFormat),
    breaks,
    weekStart: firstDayOfWeek() % 7,
    showWeekends,
    sources,
  })
  const hours = shownHours(events, dayStart, dayEnd, showWeekends)
  const actions = {
    programId,
    sources,
    toggle: (o: Occurrence, completed: boolean) => page.current.onToggle(o, completed),
  }
  // FullCalendar gets Program wall-clock times, so its "now" (today, the now line) must be too.
  const now = () => toWall(new Date().toISOString(), timezone)
  // Only numbered weeks get a label. A break week's name is already on the shaded break band, so
  // naming it here too drew the same text twice.
  const weekNumberLabel = (day: string) => {
    const week = weekOf(weeks, day)
    return week?.number != null ? weekLabel(week.number) : ''
  }

  return (
    <CalendarActionsContext value={actions}>
      <FullCalendar
        // A new view (the toggle, or the stored one arriving) starts a fresh calendar.
        key={view}
        ref={ref}
        plugins={PLUGINS}
        initialView={FC_VIEW[view]}
        initialDate={anchor}
        height="auto"
        locales={LOCALES}
        locale={getLocale().startsWith('zh') ? 'zh-cn' : 'en'}
        firstDay={firstDayOfWeek() % 7}
        weekends={showWeekends}
        slotMinTime={hours.from}
        slotMaxTime={hours.to}
        scrollTime={hours.from}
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
        // Items without an end (a to-do due at a time) are points: one due at 23:59 must not run
        // into the next day.
        defaultTimedEventDuration="00:01"
        slotDuration="01:00:00"
        snapDuration="00:15:00"
        slotHeaderFormat={timeFormat}
        eventTimeFormat={timeFormat}
        allDayText={m.schedule_all_day()}
        noEventsText={m.schedule_no_events()}
        events={events}
        selectable
        selectMirror
        editable
        eventStartEditable
        select={(arg) => {
          const end = arg.allDay ? plusDays(isoDay(arg.end), -1) : wall(arg.end)
          page.current.onSelect({
            start: arg.allDay ? `${isoDay(arg.start)}T00:00` : wall(arg.start).slice(0, 16),
            end: arg.allDay ? `${end}T00:00` : end.slice(0, 16),
            allDay: arg.allDay,
          })
          arg.view.calendar.unselect()
        }}
        eventClick={(arg) => {
          // The item's checkbox checks it off without opening its details.
          if ((arg.jsEvent.target as Element | null)?.closest('[data-calendar-check]')) return
          const o = arg.event.extendedProps.occurrence as Occurrence | undefined
          if (o) page.current.onOpen(o, arg.el)
        }}
        eventDrop={change}
        eventResize={change}
        eventContent={renderEventContent}
        backgroundEventContent={renderBreakName}
        datesSet={(arg) => {
          const type = arg.view.type
          page.current.onDatesSet(
            type === 'dayGridMonth' ? 'month' : type === 'listWeek' ? 'list' : 'week',
            isoDay(arg.view.calendar.getDate()),
          )
        }}
      />
    </CalendarActionsContext>
  )
}

type CalendarActions = {
  programId: string
  sources: CalendarSourceContribution[]
  toggle: (o: Occurrence, completed: boolean) => void
}
/** What an item's content needs from the page; kept out of the events so they stay unchanged. */
const CalendarActionsContext = createContext<CalendarActions | null>(null)

const renderBreakName = (arg: EventDisplayInfo) => <BreakName arg={arg} />
const renderEventContent = (arg: EventDisplayInfo) => <EventContent arg={arg} />

/**
 * A break's name. FullCalendar draws a break once per day, so only the day that `named` marks
 * prints it (see `toCalendarEvents`). The week view draws each day twice, in the all-day row and in
 * the time grid; the all-day copy of a one-day event starts and ends in it, the time grid's does
 * not, and only the time grid's carries the name (the all-day row's would sit behind its items).
 */
function BreakName({ arg }: { arg: EventDisplayInfo }) {
  if (!arg.event.extendedProps.named) return null
  if (arg.view.type === 'timeGridWeek' && arg.isStart) return null
  return <div className={cn(arg.titleClass, 'truncate')}>{arg.event.title}</div>
}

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
  const o = arg.event.extendedProps.occurrence as Occurrence | undefined
  if (!o) return <span className="fc-event-title">{arg.event.title}</span>
  const conflict = (o.meta?.conflicts_with?.length ?? 0) > 0
  const source = actions?.sources.find((s) => s.source === o.source)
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
