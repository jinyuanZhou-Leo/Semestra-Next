import type { ImportItem, ImportSessionDetail, Issue } from '@semestra/api-client'
import { importsItemDecideManyMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CalendarDays,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  Clock2,
  type LucideIcon,
  MapPin,
  PieChart,
  RefreshCw,
  CalendarX2,
  Ellipsis,
  ScanSearch,
  User,
  GraduationCap,
} from 'lucide-react'
import { createContext, Fragment, type ReactNode, use, useState } from 'react'
import { toastError } from '@/lib/errors'
import { FRAMED_SCROLLBAR } from '@/lib/scroll-area'
import { cn } from '@/lib/utils'
import { courseColor } from '@/modules/academics/color'
import { useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { ScrollArea } from '@/ui/scroll-area'
import { Checkbox } from '@/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { useTargetCategories } from '../categories'
import {
  type Change,
  type ChipKind,
  issueText,
  itemChanges,
  itemChips,
  itemTitle,
  chipPlaceholder,
  titleFields,
  unsureFields,
  type ValueChip,
} from '../labels'
import { storeSession, useItemUpdate } from '../queries'
import { CHIP, UNSURE_CHIP } from './Evidence'
import { PatchEditor, useFieldSave } from './ItemEditor'
import { FIELDS } from '../fields'
import { ValuePopover } from './ValuePopover'

/** Items of an open session can be edited; after a commit only the ones that failed. */
export function isEditable(session: ImportSessionDetail, item: ImportItem): boolean {
  if (session.status === 'ready') return true
  return session.status === 'committed' && Boolean(item.result?.error_code)
}

/** Where a course's items are listed, in this order (M08 §6.2). */
type Section = 'course' | 'grades' | 'meetings' | 'events' | 'tasks'
const SECTION_OF: Record<string, Section> = {
  course: 'course',
  course_patch: 'course',
  category: 'grades',
  assessment: 'grades',
  assessment_patch: 'grades',
  meeting: 'meetings',
  class_change: 'meetings',
  event: 'events',
  event_patch: 'events',
  task: 'tasks',
  task_patch: 'tasks',
}
const SECTIONS: readonly Section[] = ['course', 'grades', 'meetings', 'events', 'tasks']
const SECTION_LABELS: Record<Section, () => string> = {
  course: m.imports_type_course_patch,
  grades: m.imports_section_grades,
  meetings: m.imports_section_meetings,
  events: m.imports_section_events,
  tasks: m.imports_dest_tasks,
}

/** Within a section: categories before assessments, new things before changes. */
const TYPE_ORDER = [
  'course',
  'course_patch',
  'category',
  'assessment',
  'assessment_patch',
  'meeting',
  'class_change',
  'event',
  'event_patch',
  'task',
  'task_patch',
]

/** The issues that belong on a chip of this kind; the rest go on the title. */
const ISSUE_CHIP: Record<string, ChipKind | 'result'> = {
  'import.date_unresolved': 'date',
  'import.date_outside_term': 'date',
  'import.term_unresolved': 'date',
  'import.outside_term': 'date',
  'import.no_teaching_weeks': 'date',
  'import.weight_missing': 'weight',
  'import.duplicate_course': 'result',
  'import.duplicate_assessment': 'result',
  'import.binds_assessment': 'result',
}

/** The open issues of an accepted item on a chip of this kind (null: on the title). */
function issuesOn(item: ImportItem, kind: ChipKind | 'result' | null): Issue[] {
  if (item.decision !== 'accept') return []
  return item.issues.filter((issue) => (ISSUE_CHIP[issue.code] ?? null) === kind)
}

type Group = {
  key: string
  label: string
  color: string | null
  items: ImportItem[]
  sections: { section: Section; items: ImportItem[] }[]
  /** Each category item with the assessments listed under it. */
  families: [string, ImportItem[]][]
}

/**
 * A course's items by section; in its grades, each category heads its assessments, which are
 * indented under it (owner's pick 2026-11-10).
 */
function sectionsOf(members: ImportItem[]): Pick<Group, 'sections' | 'families'> {
  const categories = members.filter((i) => i.type === 'category')
  const under = new Map(categories.map((c) => [`item:${c.id}`, [] as ImportItem[]]))
  for (const item of members) {
    if (item.type === 'assessment') under.get(String(item.data.category_ref))?.push(item)
  }
  const placed = new Set([...under.values()].flat().map((i) => i.id))
  const families = categories.map((c): [string, ImportItem[]] => [
    c.id,
    [c, ...(under.get(`item:${c.id}`) ?? [])],
  ])
  const sections = SECTIONS.map((section) => {
    const own = members.filter((i) => SECTION_OF[i.type] === section && !placed.has(i.id))
    const items =
      section === 'grades'
        ? own.flatMap((i) =>
            i.type === 'category' ? (families.find(([id]) => id === i.id)?.[1] ?? [i]) : [i],
          )
        : own
    return { section, items }
  }).filter((s) => s.items.length > 0)
  return { sections, families }
}

function groupKey(item: ImportItem, targetCourse: string | null | undefined): string {
  if (item.type === 'course') return `item:${item.id}`
  if (item.type === 'course_patch') return `course:${String(item.data.course_id)}`
  const ref = item.data.course_ref
  if (typeof ref === 'string' && ref) return ref
  // Changes to what the course has (M09) belong to the session's course.
  const change = item.type.endsWith('_patch') || item.type === 'class_change'
  return change && targetCourse ? `course:${targetCourse}` : 'none'
}

type CourseInfo = { id: string; code?: string | null; title: string; resolved_color?: unknown }

/** Courses first, each with its course info, grades, class times, events and to-dos. */
function groupItems(
  items: readonly ImportItem[],
  courses: readonly CourseInfo[],
  targetCourse: string | null | undefined,
): Group[] {
  const groups = new Map<string, ImportItem[]>()
  const sorted = items.toSorted(
    (a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.position - b.position,
  )
  for (const item of sorted) {
    const key = groupKey(item, targetCourse)
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  const byId = new Map(items.map((item) => [item.id, item]))
  return [...groups].map(([key, members]) => {
    const [kind, id = ''] = key.split(':')
    const own = kind === 'item' ? byId.get(id) : undefined
    const course = kind === 'course' ? courses.find((c) => c.id === id) : undefined
    const label = own
      ? itemTitle(own)
      : course
        ? course.code
          ? `${course.code} · ${course.title}`
          : course.title
        : kind === 'course'
          ? '…'
          : m.imports_group_other()
    const color = course ? courseColor(course as Parameters<typeof courseColor>[0]) : null
    return { key, label, color, items: members, ...sectionsOf(members) }
  })
}

/** What the module-level parts read (the React Compiler keeps a row whose item is unchanged). */
type ReviewState = {
  session: ImportSessionDetail
  expanded: string | null
  busy: boolean
  /** Opens a row's first value to check ("N to check"), or none. */
  open: (item: ImportItem | null) => void
  decide: (item: ImportItem, accept: boolean) => void
  /** Each category item with the assessments under it: its box decides them all. */
  families: Map<string, ImportItem[]>
  /** Items shown indented under a category. */
  nested: Set<string>
  decideMany: (items: ImportItem[], accept: boolean) => void
  /** Binds an assessment item to the gradebook's one of the same title, or (null) creates it. */
  bind: (item: ImportItem, assessmentId: string | null) => void
  /** Imports an assessment as a to-do or the other way round (M09 assignments). */
  retype: (item: ImportItem, type: 'assessment' | 'task') => void
  /** A category item's target: a course category's key, or null for a new one. */
  setCategory: (item: ImportItem, key: string | null) => void
}

const ReviewContext = createContext<ReviewState | null>(null)

function useReview() {
  const state = use(ReviewContext)
  if (!state) throw new Error('review rows render inside ImportReview')
  return state
}

/** A value marked by an issue: the issue on hover and for screen readers. */
function Marked({
  issues,
  className,
  children,
}: {
  issues: Issue[]
  className?: string
  children: ReactNode
}) {
  if (issues.length === 0) return children
  const text = issues.map(issueText).join('; ')
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn('inline-flex max-w-full items-center gap-1 text-destructive', className)}
          />
        }
      >
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{children}</span>
        <span className="sr-only">{text}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{text}</TooltipContent>
    </Tooltip>
  )
}

const CHIP_ICONS: Record<ChipKind, LucideIcon> = {
  date: CalendarDays,
  time: Clock2,
  place: MapPin,
  person: User,
  weight: PieChart,
  credits: GraduationCap,
  note: CalendarX2,
}

/** Bound to the gradebook's assessment (M09): nothing of the item is written, so nothing to edit. */
function isBound(item: ImportItem): boolean {
  return Boolean((item.data as { existing_assessment_id?: string }).existing_assessment_id)
}

/**
 * One value under a row's title; clicking it opens its words and fields (the one way to check
 * and change it). An issue tints it red, a value read uncertainly yellow, an empty one is dashed.
 */
function Chip({ item, chip, opened }: { item: ImportItem; chip: ValueChip; opened: boolean }) {
  const { session, open } = useReview()
  const Icon = CHIP_ICONS[chip.kind]
  const issues = issuesOn(item, chip.kind)
  const unsure = item.decision === 'accept' && !item.result ? unsureFields(item, chip.fields) : []
  // A category whose assessments here add up to something else: often only part of it is
  // imported (M08 §6.2), so this is said on hover, not an issue.
  const short =
    item.type === 'category' && chip.kind === 'weight'
      ? session.summary.category_weights?.find((c) => c.item_id === item.id && !c.ok)
      : undefined
  const label = (
    <>
      {issues.length > 0 ? (
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <Icon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      )}
      <span className="truncate">{chip.text ?? chipPlaceholder(chip.kind)}</span>
    </>
  )
  const className = cn(
    CHIP,
    chip.text === null && 'border border-dashed border-border bg-transparent text-muted-foreground',
    short && 'text-warning',
    unsure.length > 0 && UNSURE_CHIP,
    issues.length > 0 && 'border-transparent bg-destructive/10 text-destructive',
  )
  const editable = isEditable(session, item) && !isBound(item)
  if (chip.fields.length === 0 || !editable) {
    return <span className={className}>{label}</span>
  }
  const popover = (
    <ValuePopover
      key={String(opened)}
      item={item}
      fields={chip.fields}
      editable={editable}
      issues={issues}
      defaultOpen={opened}
      onOpenChange={(next) => {
        if (!next && opened) open(null)
      }}
      label={label}
      trigger={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- PopoverTrigger renders the label inside it
        <button
          type="button"
          className={cn(
            className,
            'outline-none hover:brightness-95 focus-visible:ring-3 focus-visible:ring-ring/50 dark:hover:brightness-110',
          )}
        />
      }
    />
  )
  if (!short) return popover
  const total = m.imports_category_total({ total: short.total })
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        {popover}
        <span className="sr-only">{total}</span>
      </TooltipTrigger>
      <TooltipContent>{total}</TooltipContent>
    </Tooltip>
  )
}

/** "~~Jan 23~~ → Jan 19", each change after the other. */
function ChangeText({ changes }: { changes: Change[] }) {
  if (changes.length === 0) return null
  return (
    <span className="block text-sm text-muted-foreground">
      {changes.map((change, i) => (
        <Fragment key={change.field ?? i}>
          {i > 0 ? ' · ' : null}
          {change.field ? `${change.field} ` : null}
          {change.from ? (
            <>
              <s>{change.from}</s>
              {' → '}
            </>
          ) : null}
          <span className="text-foreground">{change.to || '—'}</span>
        </Fragment>
      ))}
    </span>
  )
}

/** Beside the title: a change to something the user has, or a class cancelled. */
function KindMark({ item }: { item: ImportItem }) {
  const cancelled = item.type === 'class_change' && Boolean(item.data.cancelled)
  const change = item.type.endsWith('_patch') || item.type === 'class_change'
  if (!change) return null
  const Icon = cancelled ? CalendarX2 : RefreshCw
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <Icon aria-hidden className="size-3.5" />
      {cancelled ? m.imports_change_cancelled() : m.imports_dest_update()}
    </span>
  )
}

function AcceptBox({ item }: { item: ImportItem }) {
  const { session, busy, decide, families, decideMany } = useReview()
  const done = Boolean(item.result && !item.result.error_code)
  const family = families.get(item.id)
  if (family && family.length > 1) {
    const accepted = family.filter((i) => i.decision === 'accept').length
    return (
      <Checkbox
        aria-label={m.imports_group_accept({ group: itemTitle(item) })}
        checked={accepted === family.length}
        indeterminate={accepted > 0 && accepted < family.length}
        disabled={!isEditable(session, item) || done || busy}
        onCheckedChange={(on) => decideMany(family, on)}
        onClick={(event) => event.stopPropagation()}
      />
    )
  }
  return (
    <Checkbox
      aria-label={m.imports_accept_item({ item: itemTitle(item) })}
      checked={item.decision === 'accept'}
      disabled={!isEditable(session, item) || done || busy}
      onCheckedChange={(on) => decide(item, on)}
      onClick={(event) => event.stopPropagation()}
    />
  )
}

/** The fields an item's name is, edited in place on its row. */
const NAME_FIELDS: Partial<Record<string, readonly string[]>> = {
  course: ['code', 'title'],
  meeting: ['section_code'],
  category: ['name'],
  assessment: ['title'],
  task: ['title'],
  event: ['title'],
}

function isChange(item: ImportItem): boolean {
  return item.type.endsWith('_patch') || item.type === 'class_change'
}

/** Its name's fields when they can be edited (a category going into an existing one keeps its). */
function nameFields(item: ImportItem): readonly string[] {
  if (isBound(item) || (item.type === 'category' && item.data.key)) return []
  return NAME_FIELDS[item.type] ?? []
}

/** What no chip and no name shows: an item's other fields, and an assessment's "Import to". */
function moreFields(item: ImportItem): string[] {
  const names = nameFields(item)
  // A category going into an existing one keeps that one's name.
  return titleFields(item).filter(
    (field) => !names.includes(field) && !(item.type === 'category' && field === 'name'),
  )
}

/** The name's issues (and a write that failed), said where the name is. */
function nameIssues(item: ImportItem): Issue[] {
  const failed = item.result?.error_code
  return [
    ...issuesOn(item, null),
    ...(failed ? [{ code: failed, params: item.result?.error_params ?? {} }] : []),
  ]
}

function unsureOf(item: ImportItem, fields: readonly string[]): string[] {
  return item.decision === 'accept' && !item.result ? unsureFields(item, fields) : []
}

/** Where a row's values open: a chip's kind, its name's mark, its "more", or a change's line. */
type Spot = ChipKind | 'name' | 'more' | 'change'

/** The spot "N to check" opens on a row: its first one with an issue or read uncertainly. */
function firstFlagged(item: ImportItem): Spot | undefined {
  if (isChange(item)) return 'change'
  if (nameIssues(item).length > 0 || unsureOf(item, nameFields(item)).length > 0) return 'name'
  if (unsureOf(item, moreFields(item)).length > 0) return 'more'
  return itemChips(item).find(
    (chip) => issuesOn(item, chip.kind).length > 0 || unsureOf(item, chip.fields).length > 0,
  )?.kind
}

/**
 * One item, laid out like a task: its name (edited in place), then its values as chips (or, for
 * a change, old → new), and on the right where it goes when that is a choice. Each value opens
 * where it is checked and changed.
 */
function ItemRow({ item }: { item: ImportItem }) {
  const { expanded, nested } = useReview()
  const accepted = item.decision === 'accept'
  const change = isChange(item)
  const chips = change ? [] : itemChips(item)
  const flagged = expanded === item.id ? firstFlagged(item) : undefined
  return (
    <div
      data-import-item={item.id}
      className={cn(
        'group/row flex items-start gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted/50',
        nested.has(item.id) && 'pl-10',
      )}
    >
      <span className="flex h-7 items-center">
        <AcceptBox item={item} />
      </span>
      <div className={cn('min-w-0 flex-1 space-y-1', !accepted && 'opacity-55')}>
        <div className="flex min-w-0 items-center gap-2">
          <Name item={item} />
          {change ? null : <NameMark item={item} opened={flagged === 'name'} />}
          <KindMark item={item} />
        </div>
        {change ? <ChangeLine item={item} opened={flagged === 'change'} /> : null}
        {chips.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => (
              <Chip key={chip.kind} item={item} chip={chip} opened={flagged === chip.kind} />
            ))}
            <More item={item} opened={flagged === 'more'} />
          </div>
        ) : null}
      </div>
      <div className="flex h-7 shrink-0 items-center text-sm">
        <ResultSlot item={item} />
      </div>
    </div>
  )
}

/** The name's box: its text, then (the row pointed at) the field it is. */
const NAME_BOX = 'col-start-1 row-start-1 h-7 px-2 text-sm font-medium'
const NAME_INPUT =
  'w-full min-w-0 rounded-lg border-transparent bg-transparent shadow-none group-hover/row:border-border group-hover/row:bg-background focus-visible:bg-background dark:bg-transparent dark:group-hover/row:bg-background dark:focus-visible:bg-background'

/** The item's name, edited in place (a course's code and title side by side). */
function Name({ item }: { item: ImportItem }) {
  const { session } = useReview()
  const fields = nameFields(item)
  const issues = nameIssues(item)
  if (fields.length === 0 || !isEditable(session, item)) {
    return (
      <span
        className={cn(
          'flex h-7 min-w-0 items-center truncate text-sm font-medium',
          issues.length > 0 && 'text-destructive',
        )}
      >
        <span className="truncate">{itemTitle(item) || '—'}</span>
      </span>
    )
  }
  const specs = FIELDS[item.type as keyof typeof FIELDS] ?? []
  return (
    <span className="flex min-w-0 items-center">
      {fields.map((field, i) => (
        <Fragment key={field}>
          {i > 0 ? <span className="pr-3 text-sm text-muted-foreground">·</span> : null}
          <NameInput
            item={item}
            field={field}
            label={specs.find((spec) => spec.key === field)?.label() ?? field}
            className={cn(issues.length > 0 && 'text-destructive')}
          />
        </Fragment>
      ))}
    </span>
  )
}

function NameInput({
  item,
  field,
  label,
  className,
}: {
  item: ImportItem
  field: string
  label: string
  className?: string
}) {
  const save = useFieldSave(item)
  const stored = String(item.data[field] ?? '')
  const [value, setValue] = useState(stored)
  // A saved value (or another edit) replaces what is shown.
  const [seen, setSeen] = useState(stored)
  if (seen !== stored) {
    setSeen(stored)
    setValue(stored)
  }
  const unsure = unsureOf(item, [field]).length > 0
  return (
    // Sized by an invisible copy of its text, so it is as wide as the name (a field draws the
    // same text a little wider than a span does, hence the copy's wider right side).
    <span className="-ml-2 inline-grid max-w-full min-w-16">
      <span aria-hidden className={cn(NAME_BOX, 'invisible truncate border pr-4 whitespace-pre')}>
        {value || label}
      </span>
      <Input
        aria-label={label}
        placeholder={label}
        size={1}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => save(field, value.trim() || null, () => setValue(stored))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
        className={cn(
          NAME_BOX,
          NAME_INPUT,
          unsure &&
            'underline decoration-warning decoration-dotted decoration-2 underline-offset-4',
          className,
        )}
      />
    </span>
  )
}

/**
 * Beside the name, only when it needs a look: its issues (red) or the words it was read from
 * with "Looks right" (yellow). The name itself is edited in place.
 */
function NameMark({ item, opened }: { item: ImportItem; opened: boolean }) {
  const { session, open } = useReview()
  const names = nameFields(item)
  const issues = nameIssues(item)
  const unsure = unsureOf(item, names)
  if (issues.length === 0 && unsure.length === 0) return null
  const Icon = issues.length > 0 ? CircleAlert : ScanSearch
  return (
    <ValuePopover
      key={String(opened)}
      item={item}
      fields={[]}
      also={names}
      editable={isEditable(session, item)}
      issues={issues}
      defaultOpen={opened}
      onOpenChange={(next) => {
        if (!next && opened) open(null)
      }}
      label={<Icon aria-hidden className="size-3.5" />}
      trigger={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- PopoverTrigger renders the label inside it
        <button
          type="button"
          className={cn(
            CHIP,
            'px-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            issues.length > 0 ? 'bg-destructive/10 text-destructive' : UNSURE_CHIP,
          )}
        />
      }
    >
      {issues.length > 0 ? null : <span className="sr-only">{m.imports_unsure()}</span>}
    </ValuePopover>
  )
}

/** After the chips: what else an item has (an assessment's "Import to", a class's type). */
function More({ item, opened }: { item: ImportItem; opened: boolean }) {
  const { session, open } = useReview()
  const fields = moreFields(item)
  const destination = !isBound(item) && (item.type === 'assessment' || item.type === 'task')
  const editable = isEditable(session, item)
  if (!editable || (fields.length === 0 && !destination)) return null
  const unsure = unsureOf(item, fields)
  return (
    <ValuePopover
      key={String(opened)}
      item={item}
      fields={fields}
      editable={editable}
      destination={destination}
      defaultOpen={opened}
      onOpenChange={(next) => {
        if (!next && opened) open(null)
      }}
      label={
        <>
          <Ellipsis aria-hidden className="size-3.5" />
          <span className="sr-only">{m.imports_more()}</span>
        </>
      }
      trigger={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- PopoverTrigger renders the label inside it
        <button
          type="button"
          className={cn(
            CHIP,
            'px-1.5 outline-none hover:brightness-95 focus-visible:ring-3 focus-visible:ring-ring/50 dark:hover:brightness-110',
            // Shown with the row's other controls when pointed at, and always when it needs a look.
            unsure.length > 0
              ? UNSURE_CHIP
              : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100',
          )}
        />
      }
    />
  )
}

/** A change's old → new, which opens its words and what of it to keep. */
function ChangeLine({ item, opened }: { item: ImportItem; opened: boolean }) {
  const { session, open } = useReview()
  const editable = isEditable(session, item)
  const patch = item.type.endsWith('_patch')
  return (
    <ValuePopover
      key={String(opened)}
      item={item}
      fields={patch ? [] : titleFields(item)}
      editable={editable}
      issues={nameIssues(item)}
      defaultOpen={opened}
      onOpenChange={(next) => {
        if (!next && opened) open(null)
      }}
      label={<ChangeText changes={itemChanges(item)} />}
      trigger={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- PopoverTrigger renders the label inside it
        <button
          type="button"
          className="-mx-1.5 block max-w-full rounded-lg px-1.5 py-0.5 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      }
    >
      {patch ? <PatchEditor item={item} editable={editable} /> : null}
    </ValuePopover>
  )
}

/** The gradebook's assessment of the same title an item from a source can be bound to (M09). */
function bindable(item: ImportItem): { id: string; title: string } | null {
  for (const issue of item.issues) {
    const { assessment_id: id, title } = issue.params ?? {}
    if (typeof id === 'string' && typeof title === 'string') return { id, title }
  }
  return null
}

type MenuOption = { value: string; label: string; separated?: boolean }

/**
 * Where a row goes, as a menu in its cell (owner's pick 2026-11-10): the trigger names the
 * current choice, so a row is only opened to edit its fields; choosing does not open the row.
 */
function DestinationMenu({
  label,
  warn,
  value,
  options,
  onChange,
}: {
  label: string
  /** The current choice has an issue (a same-titled assessment exists). */
  warn?: boolean
  value: string
  options: MenuOption[]
  onChange: (value: string) => void
}) {
  const { busy } = useReview()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={busy}
        onClick={(event) => event.stopPropagation()}
        render={
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              '-mr-2 h-7 max-w-56 gap-1 px-2 font-normal text-muted-foreground',
              warn && 'text-destructive',
            )}
          />
        }
      >
        {warn ? <CircleAlert aria-hidden className="size-3.5 shrink-0" /> : null}
        <span className="truncate">{label}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next !== value) onChange(next as string)
          }}
        >
          {options.map((option) => (
            <Fragment key={option.value}>
              {option.separated ? <DropdownMenuSeparator /> : null}
              <DropdownMenuRadioItem value={option.value}>{option.label}</DropdownMenuRadioItem>
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * An assessment or to-do goes to the gradebook or the to-dos (M08 §6.2); an assignment named
 * like an assessment of the gradebook can be bound to that one instead (M09).
 */
function AssessmentDestination({
  item,
  target,
  exists,
}: {
  item: ImportItem
  target: { id: string; title: string } | null
  /** A same-titled assessment it can't be bound to: the trigger warns. */
  exists: boolean
}) {
  const { bind, retype } = useReview()
  const bound = (item.data as { existing_assessment_id?: string | null }).existing_assessment_id
  const value = bound ? 'bind' : item.type === 'task' ? 'task' : 'assessment'
  const label =
    value === 'bind' && target
      ? m.imports_bind_to({ title: target.title })
      : value === 'task'
        ? m.imports_dest_tasks()
        : exists
          ? m.imports_dest_exists_assessment()
          : m.imports_dest_gradebook()
  const options: MenuOption[] = [
    ...(target ? [{ value: 'bind', label: m.imports_bind_to({ title: target.title }) }] : []),
    { value: 'assessment', label: target ? m.imports_bind_new() : m.imports_dest_gradebook() },
    { value: 'task', label: target ? m.imports_bind_task() : m.imports_dest_tasks() },
  ]
  return (
    <DestinationMenu
      label={label}
      warn={exists && value === 'assessment'}
      value={value}
      options={options}
      onChange={(next) => {
        if (next === 'bind' && target) bind(item, target.id)
        else if (next === 'assessment' && item.type === 'assessment') bind(item, null)
        else retype(item, next === 'task' ? 'task' : 'assessment')
      }}
    />
  )
}

/** The right of a row: where it goes when that is a choice, a duplicate, or how it went. */
function ResultSlot({ item }: { item: ImportItem }) {
  const { session } = useReview()
  const failed = item.result?.error_code
  if (failed) {
    const issue = { code: failed, params: item.result?.error_params ?? {} }
    return <Marked issues={[issue]}>{issueText(issue)}</Marked>
  }
  const duplicate = item.issues.filter((i) => ISSUE_CHIP[i.code] === 'result')
  const exists = duplicate.some((i) => i.code === 'import.duplicate_course')
    ? m.imports_dest_exists_course()
    : m.imports_dest_exists_assessment()
  if (item.decision !== 'accept') {
    // A duplicate starts unticked (M08 §5): why it is skipped. Any other unticked row says
    // nothing; its empty box does.
    return duplicate.length > 0 ? <span className="text-muted-foreground">{exists}</span> : null
  }
  if (item.result) {
    return <CircleCheck aria-label={m.imports_row_done()} className="size-4 text-success" />
  }
  // Binding to the gradebook's assessment of the same title is a choice worth showing on the row;
  // moving between the gradebook and the to-dos alone is in the opened item.
  const movable = item.type === 'assessment' || item.type === 'task'
  const target = movable ? bindable(item) : null
  if (movable && isEditable(session, item) && (target || duplicate.length > 0)) {
    return (
      <AssessmentDestination item={item} target={target} exists={!target && duplicate.length > 0} />
    )
  }
  if (duplicate.length > 0) return <Marked issues={duplicate}>{exists}</Marked>
  if (item.type === 'category') return <CategoryDestination item={item} />
  return null
}

/**
 * A category item goes into the course's category with its key, or makes a new one; while the
 * review is open the cell is a menu to pick another (it does not open the row).
 */
function CategoryDestination({ item }: { item: ImportItem }) {
  const { session, setCategory } = useReview()
  const categories = useTargetCategories(session.program_id, item.data.course_ref)
  if (!categories) return null
  const key = typeof item.data.key === 'string' ? item.data.key : ''
  const into = categories.find((c) => c.key === key)
  const label = into ? m.imports_dest_into({ category: into.name }) : m.imports_dest_category()
  if (item.result || !isEditable(session, item)) return <span className="truncate">{label}</span>
  return (
    <DestinationMenu
      label={label}
      value={into ? key : ''}
      options={[
        ...categories.map((c) => ({ value: c.key, label: c.name })),
        { value: '', label: m.imports_dest_category(), separated: true },
      ]}
      onChange={(value) => setCategory(item, value || null)}
    />
  )
}

function WeightTotal({
  session,
  groupKey: key,
}: {
  session: ImportSessionDetail
  groupKey: string
}) {
  const total = session.summary.weights?.find((w) => w.course_ref === key)
  if (!total) return null
  const className = cn('shrink-0 tabular-nums', total.ok ? 'text-muted-foreground' : 'text-warning')
  const text = m.imports_weights_total({ total: total.total })
  if (total.existing === 0) return <span className={className}>{text}</span>
  // The gradebook's own assessments count too: said on hover.
  const existing = m.imports_weights_existing({ count: total.existing })
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={className} />}>
        {text}
        <span className="sr-only">{existing}</span>
      </TooltipTrigger>
      <TooltipContent>{existing}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The review of an import session (M08 §6.2): by course, each course's items in sections (course
 * info, grades, class times, events, to-dos), each item a row like a task with its values as
 * chips. A problem is marked on the value it concerns, a value read uncertainly opens the words
 * it was read from, and an item opens in place to be changed.
 */
export function ImportReview({
  session,
  expanded,
  onExpandedChange: setExpanded,
  className,
}: {
  session: ImportSessionDetail
  /** The item opened in place (the dialog's "N to check" opens them too). */
  expanded: string | null
  onExpandedChange: (id: string | null) => void
  className?: string
}) {
  const queryClient = useQueryClient()
  const courses = useCourses(session.program_id).data?.items ?? []
  const update = useItemUpdate({ onError: toastError })
  const bulk = useMutation({
    ...importsItemDecideManyMutation(),
    onError: toastError,
    onSuccess: (result) => storeSession(queryClient, result.session),
  })
  const groups = groupItems(session.items, courses, session.target.course_id)
  const families = new Map(groups.flatMap((g) => g.families))
  const nested = new Set(
    groups.flatMap((g) => g.families.flatMap(([, family]) => family.slice(1).map((i) => i.id))),
  )
  const open = session.status === 'ready'
  const busy = update.isPending || bulk.isPending

  const state: ReviewState = {
    session,
    expanded,
    busy,
    open: (item) => setExpanded(item?.id ?? null),
    decide: (item, accept) =>
      update.mutate({
        path: { session_id: session.id, item_id: item.id },
        body: { decision: accept ? 'accept' : 'reject' },
      }),
    families,
    nested,
    decideMany: (items, accept) =>
      bulk.mutate({
        path: { session_id: session.id },
        body: { decision: accept ? 'accept' : 'reject', item_ids: items.map((i) => i.id) },
      }),
    bind: (item, assessmentId) =>
      update.mutate({
        path: { session_id: session.id, item_id: item.id },
        body: { data: { existing_assessment_id: assessmentId } },
      }),
    retype: (item, type) =>
      update.mutate({ path: { session_id: session.id, item_id: item.id }, body: { type } }),
    setCategory: (item, key) =>
      update.mutate({
        path: { session_id: session.id, item_id: item.id },
        body: { data: { key } },
      }),
  }

  return (
    <ReviewContext value={state}>
      <ScrollArea
        className={cn('min-h-0 rounded-2xl border border-border', FRAMED_SCROLLBAR, className)}
      >
        {groups.map((group) => {
          const accepted = group.items.filter((i) => i.decision === 'accept').length
          return (
            <section key={group.key} aria-label={group.label} className="pb-2">
              <div className="sticky top-0 z-10 flex h-11 items-center gap-3 border-b bg-background/95 px-3 backdrop-blur">
                <Checkbox
                  aria-label={m.imports_group_accept({ group: group.label })}
                  checked={accepted === group.items.length}
                  indeterminate={accepted > 0 && accepted < group.items.length}
                  disabled={!open || busy}
                  onCheckedChange={(on) => state.decideMany(group.items, on)}
                />
                {group.color ? (
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: group.color }}
                  />
                ) : null}
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.label}</span>
              </div>
              {group.sections.map(({ section, items }) => (
                <div key={section} className="px-2 pt-2">
                  <div className="flex h-7 items-center gap-3 px-3 text-xs text-muted-foreground">
                    <span className="flex-1">{SECTION_LABELS[section]()}</span>
                    {section === 'grades' ? (
                      <WeightTotal session={session} groupKey={group.key} />
                    ) : null}
                  </div>
                  {items.map((item) => (
                    <ItemRow key={item.id} item={item} />
                  ))}
                </div>
              ))}
            </section>
          )
        })}
      </ScrollArea>
    </ReviewContext>
  )
}
