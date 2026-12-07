import type { BreakIn } from '@semestra/api-client'
import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import { CalendarOff, Plus, Trash2 } from 'lucide-react'
import { createContext, type ReactNode, use, useState } from 'react'
import { SettingsBlock, SettingsTable, settingsTableFeatures } from '@/app/settings'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { Input } from '@/ui/input'
import { DateRangeField } from './DateRangeField'

/**
 * A break with its position. Breaks have no id until saved, so each row gets a key here that
 * stays with it when an earlier row is removed (a half-picked range must not move rows).
 */
type Row = { index: number; key: string; value: BreakIn }
type CellProps = CellContext<typeof settingsTableFeatures, Row>

/**
 * The cells live at module level and read the callbacks from this context: a cell defined inside
 * the component would be a new function on every render, and the table would remount it, which
 * drops focus from the name being typed.
 */
type BreaksState = {
  min?: string
  max?: string
  update: (index: number, patch: Partial<BreakIn>) => void
  remove: (index: number) => void
}

const BreaksContext = createContext<BreaksState | null>(null)

function useBreaks(): BreaksState {
  const state = use(BreaksContext)
  if (!state) throw new Error('BreaksTable cells must render inside BreaksTable')
  return state
}

function NameCell({ row }: CellProps) {
  const { update } = useBreaks()
  return (
    <Input
      aria-label={m.academics_break_name()}
      placeholder={m.academics_break_name_placeholder()}
      className="w-full"
      value={row.original.value.name}
      onChange={(event) => update(row.original.index, { name: event.target.value })}
    />
  )
}

function DatesCell({ row }: CellProps) {
  const { min, max, update } = useBreaks()
  const b = row.original.value
  return (
    <DateRangeField
      label={m.academics_break_dates({ name: b.name || m.academics_break_name() })}
      className="w-full"
      start={b.start_date}
      end={b.end_date}
      min={min}
      max={max}
      short
      align="end"
      onChange={(start_date, end_date) => update(row.original.index, { start_date, end_date })}
    />
  )
}

function RemoveCell({ row }: CellProps) {
  const { remove } = useBreaks()
  return (
    <Button
      variant="destructive"
      size="icon-sm"
      aria-label={m.academics_break_remove({
        name: row.original.value.name || m.academics_break_name(),
      })}
      onClick={() => remove(row.original.index)}
    >
      <Trash2 aria-hidden />
    </Button>
  )
}

const RemoveHeader = () => <span className="sr-only">{m.common_remove()}</span>

let lastKey = 0
const newKey = () => `break-${++lastKey}`

const column = createColumnHelper<typeof settingsTableFeatures, Row>()
const columns = column.columns([
  column.display({ id: 'name', header: () => m.academics_break_name_header(), cell: NameCell }),
  column.display({ id: 'dates', header: () => m.academics_break_dates_header(), cell: DatesCell }),
  column.display({ id: 'remove', header: RemoveHeader, cell: RemoveCell }),
])

// Fixed widths, so the header sits in the same place with or without breaks.
const COLUMN_CLASS = {
  name: 'pl-2',
  dates: 'w-64 min-w-64',
  remove: 'w-14 min-w-14',
}

/**
 * Reading weeks and holidays of a term (M02 §2): a name and an inclusive date range each, in a
 * settings table. Removing an unsaved row needs no confirmation (it is part of the form).
 */
export function BreaksTable({
  value,
  onChange,
  min,
  max,
  children,
}: {
  value: readonly BreakIn[]
  onChange: (value: BreakIn[]) => void
  /** The term's dates; days outside them cannot be picked. */
  min?: string
  max?: string
  /** Under the table, e.g. a validation message. */
  children?: ReactNode
}) {
  const [keys, setKeys] = useState(() => value.map(newKey))
  // Breaks the table did not add itself (a reset draft) get keys by position.
  const keyOf = (index: number) => keys[index] ?? `break-at-${index}`
  const state: BreaksState = {
    min,
    max,
    update: (index, patch) => onChange(value.map((b, i) => (i === index ? { ...b, ...patch } : b))),
    remove: (index) => {
      setKeys(value.map((_, i) => keyOf(i)).filter((_, i) => i !== index))
      onChange(value.filter((_, i) => i !== index))
    },
  }
  const add = () => {
    setKeys([...value.map((_, i) => keyOf(i)), newKey()])
    onChange([...value, { name: '', start_date: '', end_date: '' }])
  }
  return (
    <SettingsBlock
      title={m.academics_term_breaks()}
      action={
        <Button type="button" size="sm" onClick={add}>
          <Plus aria-hidden />
          {m.academics_break_add()}
        </Button>
      }
    >
      {value.length > 0 ? (
        <BreaksContext value={state}>
          <SettingsTable
            fill="name"
            label={m.academics_term_breaks()}
            data={value.map((b, index) => ({ index, key: keyOf(index), value: b }))}
            columns={columns}
            getRowId={(row) => row.key}
            columnClassName={COLUMN_CLASS}
            rowClassName={() => 'animate-in fade-in duration-200'}
          />
        </BreaksContext>
      ) : (
        <Empty className="rounded-2xl border border-solid border-border p-6">
          <EmptyHeader>
            <EmptyMedia>
              <CalendarOff aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{m.academics_breaks_empty()}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
      {children}
    </SettingsBlock>
  )
}

/** Breaks the API accepts: named, with both dates. Half-filled rows stay out of a save. */
export function completeBreaks(breaks: readonly BreakIn[]): BreakIn[] {
  return breaks.filter((b) => b.name.trim() && b.start_date && b.end_date)
}
