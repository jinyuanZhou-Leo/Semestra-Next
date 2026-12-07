import type { GradingScale, ScaleBand } from '@semestra/api-client'
import { gradingScaleUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createColumnHelper } from '@tanstack/react-table'
import { Plus } from 'lucide-react'
import { createContext, use, useId, useState } from 'react'
import { RowMenu, SettingsTable, settingsTableFeatures } from '@/app/settings'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { DropdownMenuItem } from '@/ui/dropdown-menu'
import { Field, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { invalidateGrading } from '../queries'

type BandRow = { min: string; max: string; points: string; letter: string }
type BandField = keyof BandRow
/** A row of the table with its position; rows are edited in place and have no id. */
type BandLine = { index: number; row: BandRow }

const toRows = (bands: readonly ScaleBand[]): BandRow[] =>
  bands
    .toSorted((a, b) => a.min - b.min)
    .map((b) => ({
      min: String(b.min),
      max: String(b.max),
      points: String(b.points),
      letter: b.letter ?? '',
    }))

const BAND_HEADERS: Record<BandField, () => string> = {
  min: () => m.grading_band_min(),
  max: () => m.grading_band_max(),
  points: () => m.grading_band_points(),
  letter: () => m.grading_band_letter(),
}

const BandsContext = createContext<{
  edit: (index: number, patch: Partial<BandRow>) => void
  remove: (index: number) => void
} | null>(null)

function useBands() {
  const state = use(BandsContext)
  if (!state) throw new Error('band cells must render inside the conversion table')
  return state
}

function BandInput({ line, field }: { line: BandLine; field: BandField }) {
  const { edit } = useBands()
  return (
    <Input
      aria-label={`${m.grading_band()} ${line.index + 1}: ${BAND_HEADERS[field]()}`}
      inputMode={field === 'letter' ? 'text' : 'decimal'}
      value={line.row[field]}
      maxLength={field === 'letter' ? 8 : undefined}
      onChange={(event) => edit(line.index, { [field]: event.target.value })}
      className="h-8 w-24 tabular-nums"
    />
  )
}

function BandMenu({ line }: { line: BandLine }) {
  const { remove } = useBands()
  return (
    <RowMenu label={`${m.grading_band()} ${line.index + 1}`}>
      {/* Nothing changes until the table is saved, so the row goes without a confirmation. */}
      <DropdownMenuItem variant="destructive" onClick={() => remove(line.index)}>
        {m.grading_band_remove()}
      </DropdownMenuItem>
    </RowMenu>
  )
}

const column = createColumnHelper<typeof settingsTableFeatures, BandLine>()
const columns = column.columns([
  ...(Object.keys(BAND_HEADERS) as BandField[]).map((field) =>
    column.display({
      id: field,
      header: BAND_HEADERS[field],
      cell: ({ row }) => <BandInput line={row.original} field={field} />,
    }),
  ),
  column.display({
    id: 'menu',
    header: () => <span className="sr-only">{m.common_actions()}</span>,
    cell: ({ row }) => <BandMenu line={row.original} />,
  }),
])
const COLUMN_CLASS = { menu: 'w-12' }

/**
 * Edits the conversion table of a Program (M03 §5.4) in a dialog: the table in the settings stays
 * read-only, and nothing changes until Save, so the rows can be reworked freely.
 */
export function ScaleEditDialog({
  scale,
  open,
  onOpenChange,
}: {
  scale: GradingScale
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const maxPointsId = useId()
  const queryClient = useQueryClient()
  const [rows, setRows] = useState(() => toRows(scale.bands))
  const [maxPoints, setMaxPoints] = useState(String(scale.max_points))
  // Every opening starts from the saved table.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setRows(toRows(scale.bands))
      setMaxPoints(String(scale.max_points))
    }
  }
  const save = useMutation({
    ...gradingScaleUpdateMutation(),
    onError: toastError,
    onSuccess: async () => {
      onOpenChange(false)
      await invalidateGrading(queryClient)
    },
  })
  const bands: ScaleBand[] = rows.map((r) => ({
    min: Number(r.min),
    max: Number(r.max),
    points: Number(r.points),
    letter: r.letter.trim() || null,
  }))
  const valid =
    Number(maxPoints) > 0 &&
    rows.length > 0 &&
    rows.every((r) => r.min !== '' && r.max !== '' && r.points !== '') &&
    bands.every((b) => [b.min, b.max, b.points].every(Number.isFinite))
  const edit = (i: number, patch: Partial<BandRow>) =>
    setRows(rows.map((r, index) => (index === i ? { ...r, ...patch } : r)))
  const remove = (i: number) => setRows(rows.filter((_, index) => index !== i))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{m.grading_scale_edit()}</DialogTitle>
          <DialogDescription>{m.grading_scale_hint()}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60svh] space-y-3 overflow-y-auto">
          <BandsContext value={{ edit, remove }}>
            <SettingsTable
              label={m.grading_scale()}
              data={rows.map((row, index) => ({ index, row }))}
              columns={columns}
              getRowId={(line) => String(line.index)}
              fill={null}
              columnClassName={COLUMN_CLASS}
            />
          </BandsContext>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              onClick={() => setRows([...rows, { min: '', max: '', points: '', letter: '' }])}
            >
              <Plus aria-hidden />
              {m.grading_band_add()}
            </Button>
            <Field orientation="horizontal" className="w-auto">
              <FieldLabel htmlFor={maxPointsId} className="font-normal text-muted-foreground">
                {m.grading_max_points()}
              </FieldLabel>
              <Input
                id={maxPointsId}
                inputMode="decimal"
                value={maxPoints}
                onChange={(event) => setMaxPoints(event.target.value)}
                className="h-8 w-20 tabular-nums"
              />
            </Field>
          </div>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{m.common_cancel()}</DialogClose>
          <Button
            disabled={!valid || save.isPending}
            onClick={() =>
              save.mutate({
                path: { program_id: scale.program_id },
                body: { bands, max_points: Number(maxPoints) },
              })
            }
          >
            {save.isPending ? m.common_saving() : m.common_save()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
