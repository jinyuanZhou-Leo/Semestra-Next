import type { ImportItem, ImportSessionDetail, Issue } from '@semestra/api-client'
import { importsItemDecideManyMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  type CellContext,
  createColumnHelper,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { ChevronDown, ChevronRight, ChevronsUpDown, CircleAlert, CircleCheck } from 'lucide-react'
import { createContext, Fragment, type ReactNode, use } from 'react'
import { toastError } from '@/lib/errors'
import { FRAMED_SCROLLBAR } from '@/lib/scroll-area'
import { cn } from '@/lib/utils'
import { useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { useTargetCategories } from '../categories'
import {
  CHANGE_TYPES,
  type Change,
  issueText,
  itemChanges,
  itemTitle,
  itemWeight,
  itemWhen,
  unsureFields,
} from '../labels'
import { storeSession, useItemUpdate } from '../queries'
import { UnsureMark } from './Evidence'
import { ItemEditor } from './ItemEditor'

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

/** Items of an open session can be edited; after a commit only the ones that failed. */
export function isEditable(session: ImportSessionDetail, item: ImportItem): boolean {
  if (session.status === 'ready') return true
  return session.status === 'committed' && Boolean(item.result?.error_code)
}

type Column = 'name' | 'when' | 'weight' | 'result'

/** The cell an issue is marked on; the rest go on the name. */
const ISSUE_COLUMN: Record<string, Column> = {
  'import.date_unresolved': 'when',
  'import.date_outside_term': 'when',
  'import.term_unresolved': 'when',
  'import.outside_term': 'when',
  'import.no_teaching_weeks': 'when',
  'import.weight_missing': 'weight',
  'import.duplicate_course': 'result',
  'import.duplicate_assessment': 'result',
  'import.binds_assessment': 'result',
}

/** The values each cell shows, to mark the ones read uncertainly. */
const FIELDS: Record<'name' | 'when' | 'weight', readonly string[]> = {
  name: ['title', 'code', 'name'],
  when: [
    'due_date',
    'due_time',
    'date',
    'end_date',
    'start_time',
    'end_time',
    'all_day',
    'weekday',
    'planned_terms',
    'original_date',
    'new_date',
    'cancelled',
    'location',
  ],
  weight: ['weight', 'weight_total'],
}

/** The open issues of an accepted item that belong in one cell. */
function issuesIn(item: ImportItem, column: Column): Issue[] {
  if (item.decision !== 'accept') return []
  return item.issues.filter((issue) => (ISSUE_COLUMN[issue.code] ?? 'name') === column)
}

type Group = {
  key: string
  label: string
  /** Each category followed by its assessments, then the rest; the to-dos last. */
  items: ImportItem[]
  /** The group's to-dos, under a heading of their own when other items come first. */
  tasks: ImportItem[]
}

/**
 * A course's items as a hierarchy (owner's pick 2026-11-10): each category heads its
 * assessments, which are indented under it, and to-dos come last under their own heading.
 */
function nest(members: ImportItem[]): {
  items: ImportItem[]
  tasks: ImportItem[]
  families: [string, ImportItem[]][]
} {
  const categories = members.filter((i) => i.type === 'category')
  const under = new Map(categories.map((c) => [`item:${c.id}`, [] as ImportItem[]]))
  const rest: ImportItem[] = []
  for (const item of members) {
    const children = item.type === 'assessment' ? under.get(String(item.data.category_ref)) : null
    if (children) children.push(item)
    else if (item.type !== 'category') rest.push(item)
  }
  const families = categories.map((c): [string, ImportItem[]] => [
    c.id,
    [c, ...(under.get(`item:${c.id}`) ?? [])],
  ])
  return {
    items: [...families.flatMap(([, family]) => family), ...rest],
    tasks: rest.filter((i) => i.type === 'task'),
    families,
  }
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

/** Courses first, each with its categories, assessments, meetings and events (M08 §6.2). */
function groupItems(
  items: readonly ImportItem[],
  courseName: (id: string) => string,
  targetCourse: string | null | undefined,
): (Group & { families: [string, ImportItem[]][] })[] {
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
    const label =
      key === 'none'
        ? m.imports_group_other()
        : own
          ? itemTitle(own)
          : kind === 'course'
            ? courseName(id)
            : m.imports_group_other()
    return { key, label, ...nest(members) }
  })
}

const features = tableFeatures({})
const column = createColumnHelper<typeof features, ImportItem>()
type CellProps = CellContext<typeof features, ImportItem>

/** What the module-level cells read (the React Compiler keeps a cell whose row is unchanged). */
type ReviewState = {
  session: ImportSessionDetail
  expanded: string | null
  busy: boolean
  /** How many columns the table shows. */
  span: number
  toggle: (item: ImportItem) => void
  open: (item: ImportItem) => void
  decide: (item: ImportItem, accept: boolean) => void
  /** Each category item with the assessments under it: its box decides them all. */
  families: Map<string, ImportItem[]>
  /** Items shown indented under a category or the to-dos heading. */
  nested: Set<string>
  decideMany: (items: ImportItem[], accept: boolean) => void
  /** Binds an assessment item to the gradebook's one of the same title, or (null) creates it. */
  bind: (item: ImportItem, assessmentId: string | null) => void
  /** Imports an assessment as a to-do or the other way round (M09 assignments). */
  retype: (item: ImportItem, type: 'assessment' | 'task') => void
  /** A category item's target: a course category's key, or null for a new one. */
  setCategory: (item: ImportItem, key: string | null) => void
}

/** A cell's value: an issue marks it in red; else a value read uncertainly is underlined. */
function CellValue({
  item,
  column: cell,
  issues,
  children,
}: {
  item: ImportItem
  column: keyof typeof FIELDS
  issues: Issue[]
  children: ReactNode
}) {
  const { session, expanded, open } = useReview()
  if (issues.length > 0) return <Marked issues={issues}>{children}</Marked>
  return (
    <UnsureMark
      item={item}
      fields={FIELDS[cell]}
      editable={isEditable(session, item)}
      onEdit={() => {
        if (expanded !== item.id) open(item)
      }}
    >
      {children}
    </UnsureMark>
  )
}
const ReviewContext = createContext<ReviewState | null>(null)

function useReview() {
  const state = use(ReviewContext)
  if (!state) throw new Error('review cells render inside ImportReview')
  return state
}

/** A cell's value, marked when an issue belongs to it: the issue on hover and for screen readers. */
function Marked({ issues, children }: { issues: Issue[]; children: ReactNode }) {
  if (issues.length === 0) return children
  const text = issues.map(issueText).join('; ')
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="inline-flex max-w-full items-center gap-1 text-destructive" />}
      >
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{children}</span>
        <span className="sr-only">{text}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{text}</TooltipContent>
    </Tooltip>
  )
}

function AcceptCell({ row }: CellProps) {
  const { session, busy, decide, families, decideMany } = useReview()
  const item = row.original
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

function NameCell({ row }: CellProps) {
  const { expanded, nested } = useReview()
  const item = row.original
  const open = expanded === item.id
  const indented = nested.has(item.id)
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', indented && 'pl-5')}>
      {open ? (
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <CellValue item={item} column="name" issues={issuesIn(item, 'name')}>
        <span className={cn('truncate', !indented && 'font-medium')}>{itemTitle(item) || '—'}</span>
      </CellValue>
    </span>
  )
}

function WhenCell({ row }: CellProps) {
  const { session } = useReview()
  const item = row.original
  const issues = issuesIn(item, 'when')
  // A review of changes shows each one (its "Change" column); others count a change's fields.
  if (changesOnly(session) && CHANGE_TYPES.has(item.type) && issues.length === 0) {
    return (
      <CellValue item={item} column="when" issues={issues}>
        <ChangeText changes={itemChanges(item)} />
      </CellValue>
    )
  }
  const when = itemWhen(item)
  return (
    <CellValue item={item} column="when" issues={issues}>
      {when || (issues.length > 0 ? m.imports_pick_date() : '—')}
    </CellValue>
  )
}

/** "~~Jan 23 23:59~~ → Jan 19 23:59", each change after the other. */
function ChangeText({ changes }: { changes: Change[] }) {
  if (changes.length === 0) return '—'
  return (
    <span className="truncate">
      {changes.map((change, i) => (
        <Fragment key={change.field ?? i}>
          {i > 0 ? ' · ' : null}
          {change.field ? `${change.field} ` : null}
          {change.from ? (
            <>
              <s className="text-muted-foreground">{change.from || '—'}</s>
              {' → '}
            </>
          ) : null}
          {change.to || '—'}
        </Fragment>
      ))}
    </span>
  )
}

function WeightCell({ row }: CellProps) {
  const { session } = useReview()
  const weight = itemWeight(row.original)
  const text = <span className="tabular-nums">{weight == null ? '—' : `${weight}%`}</span>
  const issues = issuesIn(row.original, 'weight')
  if (issues.length > 0) return <Marked issues={issues}>{text}</Marked>
  if (unsureFields(row.original, FIELDS.weight).length > 0) {
    return (
      <CellValue item={row.original} column="weight" issues={[]}>
        {text}
      </CellValue>
    )
  }
  // A category whose assessments here add up to something else: often only part of it is
  // imported (M08 §6.2), so this is shown, not an issue.
  const short = session.summary.category_weights?.find(
    (c) => c.item_id === row.original.id && !c.ok,
  )
  if (!short) return text
  const total = m.imports_category_total({ total: short.total })
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="text-warning" />}>
        {text}
        <span className="sr-only">{total}</span>
      </TooltipTrigger>
      <TooltipContent>{total}</TooltipContent>
    </Tooltip>
  )
}

/** Where an item goes once imported; a dated assessment brings its to-do along unsaid. */
function destination(item: ImportItem): string {
  switch (item.type) {
    case 'course':
      return m.imports_dest_course()
    case 'assessment': {
      if (!(item.data as { existing_assessment_id?: string | null }).existing_assessment_id) {
        return m.imports_dest_gradebook()
      }
      const target = bindable(item)
      return target ? m.imports_bind_to({ title: target.title }) : m.imports_dest_bind()
    }
    case 'meeting':
      return m.imports_dest_timetable()
    case 'event':
      return m.imports_dest_calendar()
    case 'task':
      return m.imports_dest_tasks()
    case 'task_patch':
      return m.imports_dest_update_task()
    case 'event_patch':
      return m.imports_dest_update_event()
    case 'assessment_patch':
      return m.imports_dest_update_assessment()
    case 'class_change':
      return m.imports_dest_timetable()
    default:
      return m.imports_dest_update()
  }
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
              '-ml-2 h-7 max-w-full gap-1 px-2 font-normal text-muted-foreground',
              warn && 'text-destructive',
            )}
          />
        }
      >
        {warn ? <CircleAlert aria-hidden className="size-3.5 shrink-0" /> : null}
        <span className="truncate">{label}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto" onClick={(e) => e.stopPropagation()}>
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

function ResultCell({ row }: CellProps) {
  const { session } = useReview()
  const item = row.original
  const failed = item.result?.error_code
  if (failed) {
    const reason = issueText({ code: failed, params: item.result?.error_params ?? {} })
    return (
      <Marked issues={[{ code: failed, params: item.result?.error_params ?? {} }]}>{reason}</Marked>
    )
  }
  const duplicate = item.issues.filter((i) => ISSUE_COLUMN[i.code] === 'result')
  const exists = duplicate.some((i) => i.code === 'import.duplicate_course')
    ? m.imports_dest_exists_course()
    : m.imports_dest_exists_assessment()
  if (item.decision !== 'accept') {
    // A duplicate starts unticked (M08 §5): why it is skipped, marked once it is ticked. Any
    // other unticked row says nothing; its empty box does.
    return duplicate.length > 0 ? <span className="text-muted-foreground">{exists}</span> : null
  }
  const movable = item.type === 'assessment' || item.type === 'task'
  if (movable && !item.result && isEditable(session, item)) {
    const target = bindable(item)
    return (
      <AssessmentDestination item={item} target={target} exists={!target && duplicate.length > 0} />
    )
  }
  if (duplicate.length > 0) return <Marked issues={duplicate}>{exists}</Marked>
  const done = Boolean(item.result)
  return (
    <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
      {done ? (
        <CircleCheck aria-label={m.imports_row_done()} className="size-4 shrink-0 text-success" />
      ) : null}
      {item.type === 'category' ? (
        <CategoryDestination item={item} />
      ) : changesOnly(session) && !CHANGE_TYPES.has(item.type) ? (
        m.imports_dest_new({ destination: destination(item) })
      ) : (
        destination(item)
      )}
    </span>
  )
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

const columns = column.columns([
  column.display({ id: 'accept', header: () => null, cell: AcceptCell }),
  column.display({ id: 'name', header: () => m.imports_column_name(), cell: NameCell }),
  column.display({ id: 'when', header: () => m.imports_column_when(), cell: WhenCell }),
  column.display({ id: 'weight', header: () => m.imports_column_weight(), cell: WeightCell }),
  column.display({ id: 'result', header: () => m.imports_column_result(), cell: ResultCell }),
])

/** A review of changes (an announcement's, M09 §4.3): what changes instead of when and weight. */
const changeColumns = column.columns([
  column.display({ id: 'accept', header: () => null, cell: AcceptCell }),
  column.display({ id: 'name', header: () => m.imports_column_name(), cell: NameCell }),
  column.display({ id: 'when', header: () => m.imports_column_change(), cell: WhenCell }),
  column.display({ id: 'result', header: () => m.imports_column_result(), cell: ResultCell }),
])

/** An import of changes to what the user has, with at most a few new events among them. */
function changesOnly(session: ImportSessionDetail): boolean {
  return session.source_kind === 'lms_announcement'
}

/** Fixed widths (with `table-fixed`): opening an item never moves the columns. */
const WIDTHS: Record<string, string> = {
  accept: 'w-10',
  when: 'w-48',
  weight: 'w-20',
  result: 'w-52',
}
const CHANGE_WIDTHS: Record<string, string> = { ...WIDTHS, when: 'w-80', result: 'w-36' }

/** "Weights total 100% (incl. 6 already in the gradebook)" on a course's heading. */
/** The heading of a group's to-dos, whose box decides them all. */
function SubHeading({ label, items }: { label: string; items: ImportItem[] }) {
  const { session, busy, decideMany, span } = useReview()
  const accepted = items.filter((i) => i.decision === 'accept').length
  return (
    <TableRow className="h-10 bg-muted/20 hover:bg-muted/20">
      <TableCell className="py-1.5">
        <Checkbox
          aria-label={m.imports_group_accept({ group: label })}
          checked={accepted === items.length}
          indeterminate={accepted > 0 && accepted < items.length}
          disabled={session.status !== 'ready' || busy}
          onCheckedChange={(on) => decideMany(items, on)}
        />
      </TableCell>
      <TableCell colSpan={span - 1} className="py-1.5 font-medium">
        {label}
      </TableCell>
    </TableRow>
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
  const className = cn(
    'shrink-0 text-xs font-normal tabular-nums',
    total.ok ? 'text-muted-foreground' : 'text-warning',
  )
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
 * The review of an import session (M08 §6.2): one table, by course, showing for each item where
 * it goes; a problem is marked on the cell it concerns, and an item opens in place to be
 * changed. A course's heading has its weight total, the gradebook's assessments included.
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
  const courseName = (id: string) => {
    const course = courses.find((c) => c.id === id)
    return course ? (course.code ? `${course.code} · ${course.title}` : course.title) : '…'
  }
  const update = useItemUpdate({ onError: toastError })
  const bulk = useMutation({
    ...importsItemDecideManyMutation(),
    onError: toastError,
    onSuccess: (result) => storeSession(queryClient, result.session),
  })
  const changes = changesOnly(session)
  const shown = changes ? changeColumns : columns
  const widths = changes ? CHANGE_WIDTHS : WIDTHS
  const table = useTable({
    features,
    columns: shown,
    data: session.items,
    getRowId: (item) => item.id,
  })
  const rows = new Map(table.getRowModel().rows.map((row) => [row.id, row]))
  const groups = groupItems(session.items, courseName, session.target.course_id)
  const families = new Map(groups.flatMap((g) => g.families))
  const nested = new Set(
    groups.flatMap((g) => [
      ...g.families.flatMap(([, family]) => family.slice(1).map((i) => i.id)),
      ...(g.tasks.length < g.items.length ? g.tasks.map((i) => i.id) : []),
    ]),
  )
  const open = session.status === 'ready'
  const busy = update.isPending || bulk.isPending

  const state: ReviewState = {
    session,
    expanded,
    busy,
    span: shown.length,
    toggle: (item) => setExpanded(expanded === item.id ? null : item.id),
    open: (item) => setExpanded(item.id),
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
        className={cn(
          'min-h-0 rounded-2xl border border-border **:data-[slot=table-container]:overflow-visible',
          FRAMED_SCROLLBAR,
          className,
        )}
      >
        <Table className="table-fixed">
          <TableHeader className="sticky top-0 z-10 bg-muted">
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="hover:bg-transparent">
                {headerGroup.headers.map((h) => (
                  <TableHead
                    key={h.id}
                    scope="col"
                    className={cn('h-auto py-2 text-muted-foreground', widths[h.column.id])}
                  >
                    <table.FlexRender header={h} />
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {groups.map((group) => {
              const accepted = group.items.filter((i) => i.decision === 'accept').length
              return (
                <Fragment key={group.key}>
                  <TableRow className="h-10 bg-muted/40 hover:bg-muted/40">
                    <TableCell className="py-1.5">
                      <Checkbox
                        aria-label={m.imports_group_accept({ group: group.label })}
                        checked={accepted === group.items.length}
                        indeterminate={accepted > 0 && accepted < group.items.length}
                        disabled={!open || busy}
                        onCheckedChange={(on) => state.decideMany(group.items, on)}
                      />
                    </TableCell>
                    <TableCell colSpan={shown.length - 1} className="py-1.5">
                      <span className="flex items-center gap-3">
                        <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
                        <WeightTotal session={session} groupKey={group.key} />
                      </span>
                    </TableCell>
                  </TableRow>
                  {group.items.map((item) => {
                    const row = rows.get(item.id)
                    if (!row) return null
                    const isOpen = expanded === item.id
                    const tasksStart = nested.has(item.id) && item === group.tasks[0]
                    return (
                      <Fragment key={item.id}>
                        {tasksStart ? (
                          <SubHeading label={m.imports_dest_tasks()} items={group.tasks} />
                        ) : null}
                        <TableRow
                          data-import-item={item.id}
                          aria-expanded={isOpen}
                          data-state={isOpen ? 'selected' : undefined}
                          className={cn(
                            'h-10 cursor-pointer',
                            families.has(item.id) && 'bg-muted/20',
                            item.decision !== 'accept' && 'text-muted-foreground',
                          )}
                          onClick={() => state.toggle(item)}
                        >
                          {row.getAllCells().map((cell) => (
                            <TableCell key={cell.id} className="py-2">
                              <table.FlexRender cell={cell} />
                            </TableCell>
                          ))}
                        </TableRow>
                        {isOpen ? (
                          <TableRow className="hover:bg-transparent">
                            <TableCell
                              colSpan={shown.length}
                              className="bg-muted/20 whitespace-normal"
                            >
                              <div className="py-2 pr-2 pl-10">
                                <ItemEditor
                                  key={item.id}
                                  item={item}
                                  editable={isEditable(session, item)}
                                />
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </ScrollArea>
    </ReviewContext>
  )
}
