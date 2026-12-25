import {
  type Active,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  type Over,
  PointerSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  type ColumnDef,
  type Row,
  type RowData,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { ArrowDown, ArrowUp, GripVertical, MoreHorizontal } from 'lucide-react'
import { createContext, type ReactNode, use } from 'react'
import { usePendingOrder } from '@/lib/pending-order'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'

// The list tables of the settings dialog (providers, connections, tokens, sessions, event types,
// subject colors, grade categories) share one look: a rounded, full-width table like a
// `SettingsGroup`, an optional drag handle in front of each row, the row's rare actions in a
// trailing "⋯" menu. New entries are added with a button in the heading above the table
// (`SectionAction` or `SettingsBlock`'s `action`), not from a row of the table.

/** The features every settings table uses; build columns with `createColumnHelper<typeof …, T>()`. */
export const settingsTableFeatures = tableFeatures({})

type Features = typeof settingsTableFeatures

type Reorder = {
  ids: string[]
  move: (id: string, by: -1 | 1) => void
}

/**
 * A table lists the user's own things (providers, devices, categories): settings search finds the
 * section or block it sits in, not its rows one by one (M11 §5.2).
 */
const LISTED = { 'data-search-skip': '' }

const ReorderContext = createContext<Reorder | null>(null)

type Props<T extends RowData> = {
  /** Names the table for screen readers. */
  label: string
  data: readonly T[]
  // oxlint-disable-next-line typescript/no-explicit-any -- each column has its own value type
  columns: Array<ColumnDef<Features, T, any>>
  getRowId: (row: T) => string
  /**
   * The column that takes the width the others leave (usually the name), or `null` when every
   * column already shrinks (a table of inputs). Its cell is held to that width, so its content
   * must truncate or wrap; the other columns keep their text on one line (shadcn's cells do not
   * wrap). Without it a long value widens the table past its rounded frame and the trailing
   * columns are cut off.
   */
  fill: string | null
  /** For rows that read by themselves: the column names are kept for screen readers only. */
  hideHeader?: boolean
  /** Classes per column id, applied to the header and every cell of that column. */
  columnClassName?: Partial<Record<string, string>>
  /**
   * Makes the rows sortable: a drag handle in front of each row and "Move up / down" in
   * `RowMenu` (through `MoveMenuItems`). Gets the new order of every row id; the table shows
   * that order until the returned promise settles, so a row does not jump back while saving.
   */
  onReorder?: (ids: string[]) => Promise<unknown>
  /** The row's name for the drag handle and the drag announcements, e.g. "Quiz". */
  rowName?: (row: T) => string
  /** Under the last row: an action on the whole list, e.g. "Sign out other devices". */
  footer?: ReactNode
  /**
   * Merges cells: the span of a column's cell in a row, or `null` to leave the cell out because
   * a cell above or to its left spans over it. Unset or `undefined` is a plain cell; `className`
   * is added to that one cell.
   */
  /** Classes of a row, e.g. the meetings shown under an expanded section. */
  rowClassName?: (row: T) => string | undefined
  cellSpan?: (
    columnId: string,
    row: T,
  ) => { rowSpan?: number; colSpan?: number; className?: string } | null | undefined
}

/** A settings list as a table (see the comment at the top of this file). */
export function SettingsTable<T extends RowData>({
  label,
  data,
  columns,
  getRowId,
  fill,
  columnClassName: classes = {},
  hideHeader,
  onReorder,
  rowName,
  footer,
  rowClassName,
  cellSpan,
}: Props<T>) {
  const columnClassName = fill
    ? { ...classes, [fill]: cn('w-full max-w-0', classes[fill]) }
    : classes
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const { shown, reorder: showOrder } = usePendingOrder(data, getRowId)
  const rows = [...shown]
  const ids = rows.map(getRowId)
  const table = useTable({ features: settingsTableFeatures, columns, data: rows, getRowId })
  if (import.meta.env.DEV && fill && !table.getAllLeafColumns().some((c) => c.id === fill)) {
    console.warn(`SettingsTable "${label}": no column "${fill}" to fill the width`)
  }

  const reorder = (next: string[]) => {
    // A failed save is already reported by the caller's `onError`; the rows go back to the
    // server's order.
    if (onReorder) showOrder(next, onReorder)
  }
  const move = (id: string, by: -1 | 1) => {
    const from = ids.indexOf(id)
    const to = from + by
    if (from < 0 || to < 0 || to >= ids.length) return
    reorder(arrayMove(ids, from, to))
  }
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    reorder(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))))
  }

  const sortable = onReorder !== undefined
  const body = (
    <TableBody>
      {table.getRowModel().rows.map((row) =>
        sortable ? (
          <SortableRow
            key={row.id}
            row={row}
            dragLabel={
              rowName
                ? m.common_drag_row({ name: rowName(row.original) })
                : m.common_drag_to_reorder()
            }
            columnClassName={columnClassName}
            table={table}
          />
        ) : (
          <TableRow
            key={row.id}
            data-settings-row
            {...LISTED}
            className={cn('hover:bg-transparent', rowClassName?.(row.original))}
          >
            <Cells row={row} columnClassName={columnClassName} table={table} cellSpan={cellSpan} />
          </TableRow>
        ),
      )}
    </TableBody>
  )

  const frame = (
    <div data-settings-rows className="w-full overflow-hidden rounded-2xl border">
      <Table aria-label={label}>
        <TableHeader className={hideHeader ? 'sr-only' : undefined}>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id} className="hover:bg-transparent">
              {sortable ? (
                <TableHead className="w-8 pr-0 pl-2">
                  <span className="sr-only">{m.common_order()}</span>
                </TableHead>
              ) : null}
              {group.headers.map((header) => (
                <TableHead
                  key={header.id}
                  scope="col"
                  className={cn(
                    'h-9 text-xs font-normal text-muted-foreground first:pl-4 last:pr-3',
                    columnClassName[header.column.id],
                  )}
                >
                  <table.FlexRender header={header} />
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        {sortable ? (
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            {body}
          </SortableContext>
        ) : (
          body
        )}
      </Table>
      {footer ? <div className="border-t">{footer}</div> : null}
    </div>
  )
  if (!sortable) return frame
  const nameOf = (id: UniqueIdentifier) => {
    const row = rows.find((r) => getRowId(r) === String(id))
    return row && rowName ? rowName(row) : String(ids.indexOf(String(id)) + 1)
  }
  const place = (id: UniqueIdentifier | undefined) => ({
    position: id === undefined ? 0 : ids.indexOf(String(id)) + 1,
    total: ids.length,
  })
  const accessibility = {
    screenReaderInstructions: { draggable: m.common_drag_instructions() },
    announcements: {
      onDragStart: ({ active }: { active: Active }) =>
        m.common_drag_picked({ name: nameOf(active.id) }),
      onDragOver: ({ active, over }: { active: Active; over: Over | null }) =>
        over ? m.common_drag_moved({ name: nameOf(active.id), ...place(over.id) }) : undefined,
      onDragEnd: ({ active, over }: { active: Active; over: Over | null }) =>
        over
          ? m.common_drag_dropped({ name: nameOf(active.id), ...place(over.id) })
          : m.common_drag_cancelled({ name: nameOf(active.id) }),
      onDragCancel: ({ active }: { active: Active }) =>
        m.common_drag_cancelled({ name: nameOf(active.id) }),
    },
  }
  return (
    <ReorderContext value={{ ids, move }}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={accessibility}
        onDragEnd={onDragEnd}
      >
        {frame}
      </DndContext>
    </ReorderContext>
  )
}

type TableInstance<T extends RowData> = ReturnType<typeof useTable<Features, T>>

function Cells<T extends RowData>({
  row,
  table,
  columnClassName,
  cellSpan,
}: {
  row: Row<Features, T>
  table: TableInstance<T>
  columnClassName: Partial<Record<string, string>>
  cellSpan?: Props<T>['cellSpan']
}) {
  return row.getAllCells().map((cell) => {
    const span = cellSpan?.(cell.column.id, row.original)
    if (span === null) return null
    return (
      <TableCell
        key={cell.id}
        rowSpan={span?.rowSpan}
        colSpan={span?.colSpan}
        className={cn(
          'h-14 py-2 first:pl-4 last:pr-3',
          columnClassName[cell.column.id],
          span?.className,
        )}
      >
        <table.FlexRender cell={cell} />
      </TableCell>
    )
  })
}

function SortableRow<T extends RowData>({
  row,
  table,
  dragLabel,
  columnClassName,
}: {
  row: Row<Features, T>
  table: TableInstance<T>
  dragLabel: string
  columnClassName: Partial<Record<string, string>>
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: row.id })
  return (
    <TableRow
      ref={setNodeRef}
      data-settings-row
      {...LISTED}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'hover:bg-transparent',
        isDragging && 'relative z-10 bg-background shadow-md ring-1 ring-foreground/10',
      )}
    >
      <TableCell className="w-8 pr-0 pl-2">
        <Button
          ref={setActivatorNodeRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={dragLabel}
          className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical aria-hidden />
        </Button>
      </TableCell>
      <Cells row={row} table={table} columnClassName={columnClassName} />
    </TableRow>
  )
}

/**
 * The trailing "⋯" menu of a settings table row. Put destructive items last, after a
 * `DropdownMenuSeparator`, with `variant="destructive"` and a `ConfirmDialog`.
 */
export function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-end">
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={label}
                    className="text-muted-foreground"
                  />
                }
              />
            }
          >
            <MoreHorizontal aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{m.common_more_actions()}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-44">
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** "Move up" and "Move down" for a row of a sortable `SettingsTable`, inside its `RowMenu`. */
export function MoveMenuItems({ id }: { id: string }) {
  const reorder = use(ReorderContext)
  if (!reorder) return null
  const index = reorder.ids.indexOf(id)
  return (
    <>
      <DropdownMenuItem disabled={index <= 0} onClick={() => reorder.move(id, -1)}>
        <ArrowUp aria-hidden />
        {m.common_move_up()}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={index < 0 || index >= reorder.ids.length - 1}
        onClick={() => reorder.move(id, 1)}
      >
        <ArrowDown aria-hidden />
        {m.common_move_down()}
      </DropdownMenuItem>
    </>
  )
}
