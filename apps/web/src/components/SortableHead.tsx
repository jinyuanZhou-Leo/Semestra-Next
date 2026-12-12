import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import type { ComponentProps, MouseEventHandler, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '@/ui/button'
import { TableHead } from '@/ui/table'

/**
 * A table's column heading: the title, and when the column can be sorted a button that cycles
 * its sort, with an arrow for the direction (`showUnsorted` also marks a sortable column that is
 * not the sorted one). Every sortable table uses this one, so the heading reads the same
 * everywhere and tells screen readers the sort (`aria-sort`).
 */
export function SortableHead({
  column,
  children,
  showUnsorted = false,
  buttonClassName,
  className,
  ...props
}: {
  /** The column (from `header.column`); its sorting is read from here. */
  column: {
    getIsSorted: () => false | 'asc' | 'desc'
    getCanSort: () => boolean
    getToggleSortingHandler: () => MouseEventHandler<HTMLButtonElement> | undefined
  }
  /** The title: `<table.FlexRender header={header} />`. */
  children: ReactNode
  showUnsorted?: boolean
  /** Added to the sort button (not the heading cell), for headings that sit against the right. */
  buttonClassName?: string
} & Omit<ComponentProps<typeof TableHead>, 'children' | 'aria-sort'>) {
  const sorted = column.getIsSorted()
  return (
    <TableHead
      scope="col"
      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
      className={cn('text-muted-foreground', className)}
      {...props}
    >
      {column.getCanSort() ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn('-ml-2 h-auto px-2 text-muted-foreground', buttonClassName)}
          onClick={column.getToggleSortingHandler()}
        >
          {children}
          {sorted === 'asc' ? (
            <ArrowUp aria-hidden className="size-3" />
          ) : sorted === 'desc' ? (
            <ArrowDown aria-hidden className="size-3" />
          ) : showUnsorted ? (
            <ArrowUpDown aria-hidden className="size-3 opacity-50" />
          ) : null}
        </Button>
      ) : (
        children
      )}
    </TableHead>
  )
}
