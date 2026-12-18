import type { GradingScale, ScaleBand } from '@semestra/api-client'
import { gradingScaleUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createColumnHelper } from '@tanstack/react-table'
import { Plus } from 'lucide-react'
import { createContext, use, useId, useState } from 'react'
import { RowMenu, SettingsTable, settingsTableFeatures } from '@/app/settings'
import { ConfirmDialog } from '@/components/ConfirmDialog'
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
import { Field, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { invalidateGrading, putScale } from '../queries'

type BandValues = { min: string; max: string; points: string; letter: string }
type BandField = keyof BandValues
/** A row being edited, with the cells the user has left so a mistake shows only after leaving it. */
type BandRow = BandValues & { touched: Partial<Record<BandField, true>> }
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
      touched: {},
    }))

const EMPTY_ROW: BandRow = { min: '', max: '', points: '', letter: '', touched: {} }

/** Bounds and points must be numbers; the grade is optional. */
const cellInvalid = (row: BandRow, field: BandField) =>
  field !== 'letter' && (row[field].trim() === '' || !Number.isFinite(Number(row[field])))

const values = (rows: readonly BandRow[]) =>
  JSON.stringify(rows.map(({ min, max, points, letter }) => [min, max, points, letter.trim()]))

const BAND_HEADERS: Record<BandField, () => string> = {
  min: () => m.grading_band_min(),
  max: () => m.grading_band_max(),
  points: () => m.grading_band_points(),
  letter: () => m.grading_band_letter(),
}

const BandsContext = createContext<{
  edit: (index: number, patch: Partial<BandRow>) => void
  leave: (index: number, field: BandField) => void
  remove: (index: number) => void
} | null>(null)

function useBands() {
  const state = use(BandsContext)
  if (!state) throw new Error('band cells must render inside the conversion table')
  return state
}

function BandInput({ line, field }: { line: BandLine; field: BandField }) {
  const { edit, leave } = useBands()
  return (
    <Input
      aria-invalid={line.row.touched[field] && cellInvalid(line.row, field) ? true : undefined}
      onBlur={() => leave(line.index, field)}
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
      {/* Saving the dialog is the confirmation (M00 §4.8), and leaving it with changes asks first. */}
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
  const [maxPointsLeft, setMaxPointsLeft] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  // Every opening starts from the saved table.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setRows(toRows(scale.bands))
      setMaxPoints(String(scale.max_points))
      setMaxPointsLeft(false)
    }
  }
  const save = useMutation({
    ...gradingScaleUpdateMutation(),
    onError: toastError,
    onSuccess: (saved) => {
      onOpenChange(false)
      putScale(queryClient, saved)
      invalidateGrading(queryClient)
    },
  })
  const bands: ScaleBand[] = rows.map((r) => ({
    min: Number(r.min),
    max: Number(r.max),
    points: Number(r.points),
    letter: r.letter.trim() || null,
  }))
  const maxPointsInvalid = !(Number(maxPoints) > 0)
  const cellsInvalid = rows.some((r) =>
    (['min', 'max', 'points'] as const).some((f) => cellInvalid(r, f)),
  )
  const valid = !maxPointsInvalid && rows.length > 0 && !cellsInvalid
  const changed =
    values(rows) !== values(toRows(scale.bands)) || Number(maxPoints) !== scale.max_points
  const shownCellError = rows.some((r) =>
    (['min', 'max', 'points'] as const).some((f) => r.touched[f] && cellInvalid(r, f)),
  )
  const edit = (i: number, patch: Partial<BandRow>) =>
    setRows(rows.map((r, index) => (index === i ? { ...r, ...patch } : r)))
  const leave = (i: number, field: BandField) =>
    setRows(
      rows.map((r, index) =>
        index === i ? { ...r, touched: { ...r.touched, [field]: true } } : r,
      ),
    )
  const remove = (i: number) => setRows(rows.filter((_, index) => index !== i))
  // Closing with unsaved changes asks first, so a stray click outside does not lose them.
  const requestClose = (next: boolean) => {
    if (!next && changed && !save.isPending) setDiscarding(true)
    else onOpenChange(next)
  }

  return (
    <>
      <Dialog open={open} onOpenChange={requestClose}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{m.grading_scale_edit()}</DialogTitle>
            <DialogDescription>{m.grading_scale_hint()}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[60svh] space-y-3 overflow-y-auto">
            <BandsContext value={{ edit, leave, remove }}>
              <SettingsTable
                label={m.grading_scale()}
                data={rows.map((row, index) => ({ index, row }))}
                columns={columns}
                getRowId={(line) => String(line.index)}
                fill={null}
                columnClassName={COLUMN_CLASS}
              />
            </BandsContext>
            {shownCellError ? <FieldError>{m.grading_band_invalid()}</FieldError> : null}
            <div className="flex flex-wrap items-start justify-between gap-2">
              <Button size="sm" onClick={() => setRows([...rows, EMPTY_ROW])}>
                <Plus aria-hidden />
                {m.grading_band_add()}
              </Button>
              <Field
                orientation="horizontal"
                className="w-auto"
                data-invalid={maxPointsLeft && maxPointsInvalid ? true : undefined}
              >
                <FieldLabel htmlFor={maxPointsId} className="font-normal text-muted-foreground">
                  {m.grading_max_points()}
                </FieldLabel>
                <Input
                  id={maxPointsId}
                  inputMode="decimal"
                  value={maxPoints}
                  aria-invalid={maxPointsLeft && maxPointsInvalid ? true : undefined}
                  onChange={(event) => setMaxPoints(event.target.value)}
                  onBlur={() => setMaxPointsLeft(true)}
                  className="h-8 w-20 tabular-nums"
                />
              </Field>
            </div>
            {maxPointsLeft && maxPointsInvalid ? (
              <FieldError className="text-right">{m.grading_max_points_invalid()}</FieldError>
            ) : null}
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{m.common_cancel()}</DialogClose>
            <Button
              disabled={!valid || !changed || save.isPending}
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
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={m.grading_scale_discard_title()}
        description={m.grading_scale_discard_description()}
        confirmLabel={m.grading_scale_discard()}
        onConfirm={() => {
          setDiscarding(false)
          onOpenChange(false)
        }}
      />
    </>
  )
}
