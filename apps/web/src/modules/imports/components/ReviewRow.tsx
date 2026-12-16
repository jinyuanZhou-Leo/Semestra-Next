import type { CategoryWeights, ImportSessionDetail, Issue } from '@semestra/api-client'
import type { ImportItem } from '../types'
import {
  CalendarDays,
  CalendarX2,
  CircleAlert,
  Clock2,
  Ellipsis,
  GraduationCap,
  Info,
  type LucideIcon,
  MapPin,
  PieChart,
  ScanSearch,
  User,
} from 'lucide-react'
import { Fragment, type ReactNode, useState } from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Checkbox } from '@/ui/checkbox'
import { Input } from '@/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { maxLengthOf } from '../limits'
import { ITEM_TYPES, typeFields } from '../fields'
import {
  type Change,
  type ChipKind,
  chipPlaceholder,
  issueText,
  draftValues,
  itemChanges,
  itemChips,
  itemTitle,
  meetingNames,
  titleFields,
  unsureFields,
  type ValueChip,
} from '../labels'
import { CHIP, UNSURE_CHIP } from './Evidence'
import { PatchEditor, useFieldSave } from './ItemEditor'
import { ValuePopover } from './ValuePopover'

/** Where the session is: what a row needs of it (not the session, which every change replaces). */
export type SessionStatus = ImportSessionDetail['status']

/** Items of an open session can be edited; after a commit only the ones that failed. */
export function isEditable(status: SessionStatus, item: ImportItem): boolean {
  if (status === 'ready') return true
  return status === 'committed' && Boolean(item.result?.error_code)
}

/** What each of a row's values gets: whether it opens first ("N to check"), and its closing. */
type SpotProps = {
  status: SessionStatus
  item: ImportItem
  opened: boolean
  onChecked?: () => void
}

/** The issues that belong on a chip of this kind; the rest go on the title. */
export const ISSUE_CHIP: Record<string, ChipKind | 'result'> = {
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

/** Bound to the gradebook's assessment (M09): nothing of the item is written, so nothing to edit. */
function isBound(item: ImportItem): boolean {
  return Boolean((item.data as { existing_assessment_id?: string }).existing_assessment_id)
}

/**
 * One value under a row's title; clicking it opens its words and fields (the one way to check
 * and change it). An issue tints it red, a value read uncertainly yellow, an empty one is dashed.
 */
function Chip({
  status,
  item,
  chip,
  opened,
  onChecked,
  categoryTotal,
}: SpotProps & { chip: ValueChip; categoryTotal?: CategoryWeights }) {
  const Icon = CHIP_ICONS[chip.kind]
  const issues = issuesOn(item, chip.kind)
  const unsure = item.decision === 'accept' && !item.result ? unsureFields(item, chip.fields) : []
  // A category whose assessments here add up to something else: often only part of it is
  // imported (M08 §6.2), so this is said on hover, not an issue.
  const short = item.type === 'category' && chip.kind === 'weight' ? categoryTotal : undefined
  const label = (
    <>
      {issues.length > 0 ? (
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <Icon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      )}
      <span className="truncate">{chip.text ?? chipPlaceholder(chip.kind)}</span>
      {/* Not a problem and not a value to check (those are red and yellow): said on hover. */}
      {short ? <Info aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : null}
    </>
  )
  const className = cn(
    CHIP,
    chip.text === null && 'border border-dashed border-border bg-transparent text-muted-foreground',
    unsure.length > 0 && UNSURE_CHIP,
    issues.length > 0 && 'border-transparent bg-destructive/10 text-destructive',
  )
  const editable = isEditable(status, item) && !isBound(item)
  const chipEl =
    chip.fields.length === 0 || !editable ? (
      <span className={className}>{label}</span>
    ) : (
      <ValuePopover
        item={item}
        fields={chip.fields}
        editable={editable}
        issues={issues}
        opened={opened}
        onOpenChange={(next) => {
          if (!next && opened) onChecked?.()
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
  // Its ⓘ is said on hover wherever the chip is, read-only too.
  if (!short) return chipEl
  const total = m.imports_category_total({ total: short.total })
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        {chipEl}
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

/**
 * Beside the title: a class cancelled. (A change says itself, old → new, under its title.)
 */
function CancelledMark({ item }: { item: ImportItem }) {
  if (item.type !== 'class_change' || !item.data.cancelled) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <CalendarX2 aria-hidden className="size-3.5" />
      {m.imports_change_cancelled()}
    </span>
  )
}

function isChange(item: ImportItem): boolean {
  return item.type.endsWith('_patch') || item.type === 'class_change'
}

/** Its name's fields when they can be edited (a category going into an existing one keeps its). */
function nameFields(item: ImportItem): readonly string[] {
  if (isBound(item) || (item.type === 'category' && item.data.key)) return []
  if (item.type === 'meeting') return meetingNames(item.data)
  return ITEM_TYPES[item.type].name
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

/** The name's box: its text, then (the row pointed at) the field it is. */
const NAME_BOX = 'col-start-1 row-start-1 h-7 px-2 text-sm font-medium'
const NAME_INPUT =
  'w-full min-w-0 rounded-lg border-transparent bg-transparent shadow-none group-hover/row:border-border focus-visible:bg-background dark:bg-transparent dark:focus-visible:bg-input/30'

/** The item's name, edited in place (a course's code and title side by side). */
function Name({ status, item }: { status: SessionStatus; item: ImportItem }) {
  const fields = nameFields(item)
  const issues = nameIssues(item)
  if (fields.length === 0 || !isEditable(status, item)) {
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
  const specs = typeFields(item.type)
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
  const stored = String(draftValues(item)[field] ?? '')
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
        maxLength={maxLengthOf(item.type, field)}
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
function NameMark({ status, item, opened, onChecked }: SpotProps) {
  const names = nameFields(item)
  const issues = nameIssues(item)
  const unsure = unsureOf(item, names)
  if (issues.length === 0 && unsure.length === 0) return null
  const Icon = issues.length > 0 ? CircleAlert : ScanSearch
  return (
    <ValuePopover
      item={item}
      fields={[]}
      also={names}
      editable={isEditable(status, item)}
      issues={issues}
      opened={opened}
      onOpenChange={(next) => {
        if (!next && opened) onChecked?.()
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
function More({ status, item, opened, onChecked, retype }: SpotProps & { retype: boolean }) {
  const fields = moreFields(item)
  const destination =
    retype && !isBound(item) && (item.type === 'assessment' || item.type === 'task')
  const editable = isEditable(status, item)
  if (!editable || (fields.length === 0 && !destination)) return null
  const unsure = unsureOf(item, fields)
  return (
    <ValuePopover
      item={item}
      fields={fields}
      editable={editable}
      destination={destination}
      opened={opened}
      onOpenChange={(next) => {
        if (!next && opened) onChecked?.()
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
function ChangeLine({ status, item, opened, onChecked }: SpotProps) {
  const editable = isEditable(status, item)
  const patch = item.type.endsWith('_patch')
  return (
    <ValuePopover
      item={item}
      fields={patch ? [] : titleFields(item)}
      editable={editable}
      issues={nameIssues(item)}
      opened={opened}
      onOpenChange={(next) => {
        if (!next && opened) onChecked?.()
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
/** A row's box: whether the item is imported. */
export function ItemCheckbox({
  status,
  item,
  disabled,
  onCheckedChange,
}: {
  status: SessionStatus
  item: ImportItem
  disabled?: boolean
  onCheckedChange: (accept: boolean) => void
}) {
  const done = Boolean(item.result && !item.result.error_code)
  return (
    <Checkbox
      aria-label={m.imports_accept_item({ item: itemTitle(item) })}
      checked={item.decision === 'accept'}
      disabled={!isEditable(status, item) || done || disabled}
      onCheckedChange={onCheckedChange}
    />
  )
}

/**
 * One item of an import's review (M08 §6.2), laid out like a task: its box, its name (edited in
 * place), then its values as chips (or, for a change, old → new), and on the right where it goes
 * when that is a choice. Each value opens where it is checked and changed. The import dialog and
 * text pasted into the to-do list (M05 §5.1) both list items with it.
 *
 * Its props are the item and plain values (no session, which every change replaces), so a list
 * that memoizes its rows renders only the row whose item changed.
 */
export function ReviewRow({
  status,
  item,
  categoryTotal,
  checkbox,
  aside,
  indented = false,
  checking = false,
  onChecked,
  retype = false,
}: {
  status: SessionStatus
  item: ImportItem
  /** A category whose assessments here add up to another weight (`summary.category_weights`). */
  categoryTotal?: CategoryWeights
  /** Its box: `ItemCheckbox`, or one deciding a whole family. */
  checkbox: ReactNode
  /** Where it goes, when that is a choice. */
  aside?: ReactNode
  /** Under a category, or a course's other item. */
  indented?: boolean
  /** Opens its first value that needs a look ("N to check"). */
  checking?: boolean
  /** Called when that value is closed. */
  onChecked?: () => void
  /** Offers "Import to" (gradebook or to-do) where the list shows both. */
  retype?: boolean
}) {
  const accepted = item.decision === 'accept'
  const change = isChange(item)
  const chips = change ? [] : itemChips(item)
  const flagged = checking ? firstFlagged(item) : undefined
  const spot = (at: Spot) => ({ status, item, opened: flagged === at, onChecked })
  return (
    <div
      data-import-item={item.id}
      className={cn(
        'group/row flex items-start gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted/50',
        indented && 'pl-10',
      )}
    >
      <span className="flex h-7 items-center">{checkbox}</span>
      <div className={cn('min-w-0 flex-1 space-y-1', !accepted && 'opacity-55')}>
        <div className="flex min-w-0 items-center gap-2">
          <Name status={status} item={item} />
          {change ? null : <NameMark {...spot('name')} />}
          <CancelledMark item={item} />
        </div>
        {change ? <ChangeLine {...spot('change')} /> : null}
        {chips.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => (
              <Chip
                key={chip.kind}
                {...spot(chip.kind)}
                chip={chip}
                categoryTotal={categoryTotal}
              />
            ))}
            <More {...spot('more')} retype={retype} />
          </div>
        ) : null}
      </div>
      {aside ? <div className="flex h-7 shrink-0 items-center text-sm">{aside}</div> : null}
    </div>
  )
}
