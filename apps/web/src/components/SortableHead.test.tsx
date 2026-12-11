import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Table, TableHeader, TableRow } from '@/ui/table'
import { SortableHead } from './SortableHead'

function head(column: Partial<Parameters<typeof SortableHead>[0]['column']>) {
  const toggle = vi.fn<() => void>()
  render(
    <Table>
      <TableHeader>
        <TableRow>
          <SortableHead
            column={{
              getIsSorted: () => false,
              getCanSort: () => true,
              getToggleSortingHandler: () => toggle,
              ...column,
            }}
          >
            Due
          </SortableHead>
        </TableRow>
      </TableHeader>
    </Table>,
  )
  return toggle
}

test('a sortable heading is a button that toggles the sort and says the direction', async () => {
  const toggle = head({ getIsSorted: () => 'desc' })
  expect(screen.getByRole('columnheader', { name: 'Due' })).toHaveAttribute(
    'aria-sort',
    'descending',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Due' }))
  expect(toggle).toHaveBeenCalledTimes(1)
})

test('a column that cannot be sorted is plain text', () => {
  head({ getCanSort: () => false })
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(screen.getByRole('columnheader')).not.toHaveAttribute('aria-sort')
})
