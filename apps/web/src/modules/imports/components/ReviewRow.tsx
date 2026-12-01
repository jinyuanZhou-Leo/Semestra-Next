import type { ImportItem, ImportSessionDetail, Issue } from '@semestra/api-client'
import {
  CalendarDays,
  CalendarX2,
  CircleAlert,
  Clock2,
  GraduationCap,
  type LucideIcon,
  MapPin,
  PieChart,
  RefreshCw,
  User,
} from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Checkbox } from '@/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import {
  type Change,
  type ChipKind,
  issueText,
  itemChanges,
  itemChips,
  itemTitle,
  type ValueChip,
} from '../labels'
import { CHIP, UnsureMark } from './Evidence'
import { ItemEditor } from './ItemEditor'

/** Whether an item can still be changed: in review, or not written by a commit that ran. */
export function isEditable(session: ImportSessionDetail, item: ImportItem): boolean {
  if (session.status === 'ready') return true
  return session.status === 'committed' && Boolean(item.result?.error_code)
}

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
export function issuesOn(item: ImportItem, kind: ChipKind | 'result' | null): Issue[] {
  if (item.decision !== 'accept') return []
  return item.issues.filter((issue) => (ISSUE_CHIP[issue.code] ?? null) === kind)
}

/** A value marked by an issue: the issue on hover and for screen readers. */
export function Marked({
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

/** What a review row needs from the review it is in. */
type RowContext = {
  session: ImportSessionDetail
  item: ImportItem
  /** Opens the row (its editor), from a value's "Edit". */
  onOpen: () => void
}

/**
 * One value under a row's title. An issue tints it red (why, on hover); a value read uncertainly
 * is tinted yellow and opens the words it was read from, with "Looks right" and "Edit". `note` is
 * said on hover of a value that is fine but worth knowing about (a category's total).
 */
function Chip({
  session,
  item,
  onOpen,
  chip,
  note,
}: RowContext & { chip: ValueChip; note?: string }) {
  const Icon = CHIP_ICONS[chip.kind]
  const body = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      <span className="truncate">{chip.text}</span>
    </>
  )
  if (note) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span className={cn(CHIP, 'text-warning')} />}>
          {body}
          <span className="sr-only">{note}</span>
        </TooltipTrigger>
        <TooltipContent>{note}</TooltipContent>
      </Tooltip>
    )
  }
  const issues = issuesOn(item, chip.kind)
  if (issues.length > 0) {
    return (
      <Marked issues={issues} className={cn(CHIP, 'bg-destructive/10')}>
        {chip.text}
      </Marked>
    )
  }
  return (
    <UnsureMark
      item={item}
      fields={chip.fields}
      variant="chip"
      editable={isEditable(session, item)}
      onEdit={onOpen}
      fallback={<span className={CHIP}>{body}</span>}
    >
      {body}
    </UnsureMark>
  )
}

/** A date to pick: an item whose date could not be read has no date chip to mark. */
function MissingDate({ item }: { item: ImportItem }) {
  return (
    <Marked issues={issuesOn(item, 'date')} className={cn(CHIP, 'bg-destructive/10')}>
      {m.imports_pick_date()}
    </Marked>
  )
}

/** "~~Jan 23~~ → Jan 19", each change after the other. */
function ChangeText({ changes }: { changes: Change[] }) {
  if (changes.length === 0) return null
  return (
    <p className="text-sm text-muted-foreground">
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
    </p>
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

/** The title, marked when it has an issue or was read uncertainly. */
function TitleText({ session, item, onOpen, children }: RowContext & { children: ReactNode }) {
  const issues = issuesOn(item, null)
  if (issues.length > 0) return <Marked issues={issues}>{children}</Marked>
  return (
    <UnsureMark
      item={item}
      fields={['title', 'code', 'name']}
      variant="text"
      editable={isEditable(session, item)}
      onEdit={onOpen}
      fallback={children}
    >
      {children}
    </UnsureMark>
  )
}

/** A row's box: whether the item is imported. */
export function ItemCheckbox({
  session,
  item,
  disabled,
  onCheckedChange,
}: {
  session: ImportSessionDetail
  item: ImportItem
  disabled?: boolean
  onCheckedChange: (accept: boolean) => void
}) {
  const done = Boolean(item.result && !item.result.error_code)
  return (
    <Checkbox
      aria-label={m.imports_accept_item({ item: itemTitle(item) })}
      checked={item.decision === 'accept'}
      disabled={!isEditable(session, item) || done || disabled}
      onCheckedChange={onCheckedChange}
      onClick={(event) => event.stopPropagation()}
    />
  )
}

/**
 * One item of an import's review (M08 §6.2), laid out like a task: its box, its title, then its
 * values as chips (or, for a change, old → new); on the right, where it goes when that is a
 * choice. Clicking it opens its editor in place. The import dialog and text pasted into the to-do
 * list (M05 §5.1) both list items with it.
 */
export function ReviewRow({
  session,
  item,
  open,
  onToggle,
  checkbox,
  aside,
  indented = false,
  chipNote,
}: {
  session: ImportSessionDetail
  item: ImportItem
  open: boolean
  /** Opens or closes the row; `force` only opens it (from a value's "Edit"). */
  onToggle: (force?: boolean) => void
  /** Its box: `ItemCheckbox`, or one deciding a whole family. */
  checkbox: ReactNode
  /** Where it goes, when that is a choice. */
  aside?: ReactNode
  /** Under a category, or a course's other item. */
  indented?: boolean
  /** Said on hover of a chip that is fine but worth knowing about. */
  chipNote?: (chip: ValueChip) => string | undefined
}) {
  const context: RowContext = { session, item, onOpen: () => onToggle(true) }
  const accepted = item.decision === 'accept'
  const changes =
    item.type.endsWith('_patch') || item.type === 'class_change' ? itemChanges(item) : null
  const chips = changes ? [] : itemChips(item)
  const dated = item.type === 'assessment' || item.type === 'task' || item.type === 'event'
  const noDate = dated && !chips.some((c) => c.kind === 'date') && issuesOn(item, 'date').length > 0
  const title = itemTitle(item) || '—'
  const failed = item.result?.error_code
  return (
    <div data-import-item={item.id}>
      {/* Clicking anywhere on the row opens it; from the keyboard, its title is the button. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        className={cn(
          'flex cursor-pointer items-start gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted/60',
          open && 'bg-muted/60',
          indented && 'pl-10',
        )}
        onClick={() => onToggle()}
      >
        <span className="flex h-5 items-center">{checkbox}</span>
        <div className={cn('min-w-0 flex-1 space-y-1', !accepted && 'opacity-55')}>
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-expanded={open}
              className="min-w-0 truncate rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={(event) => {
                event.stopPropagation()
                onToggle()
              }}
            >
              <TitleText {...context}>{title}</TitleText>
            </button>
            <KindMark item={item} />
          </div>
          {changes ? <ChangeText changes={changes} /> : null}
          {chips.length > 0 || noDate ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {noDate ? <MissingDate item={item} /> : null}
              {chips.map((chip) => (
                <Chip key={chip.kind} {...context} chip={chip} note={chipNote?.(chip)} />
              ))}
            </div>
          ) : null}
          {failed && !open ? (
            <p className="flex items-center gap-1.5 text-xs text-destructive">
              <CircleAlert aria-hidden className="size-3.5 shrink-0" />
              {issueText({ code: failed, params: item.result?.error_params ?? {} })}
            </p>
          ) : null}
        </div>
        {aside ? (
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- keeps its own clicks from opening the row
          <div
            className="flex h-5 shrink-0 items-center text-sm"
            onClick={(event) => event.stopPropagation()}
          >
            {aside}
          </div>
        ) : null}
      </div>
      {open ? (
        <div className={cn('mt-1 mr-3 mb-3 ml-10', indented && 'ml-17')}>
          <ItemEditor key={item.id} item={item} editable={isEditable(session, item)} />
        </div>
      ) : null}
    </div>
  )
}
